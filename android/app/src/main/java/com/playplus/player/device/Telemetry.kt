package com.playplus.player.device

import android.annotation.SuppressLint
import android.app.ActivityManager
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import android.os.SystemClock
import android.system.Os
import android.system.OsConstants
import android.util.DisplayMetrics
import android.view.WindowManager
import com.playplus.player.BuildConfig
import org.json.JSONObject
import java.io.File
import java.net.Inet4Address
import java.net.NetworkInterface

/** Coleta informações do aparelho para o painel (RAM, CPU, temperatura, disco, rede, MAC). */
class Telemetry(private val ctx: Context) {
    private val cpu = CpuSampler()

    @Volatile
    private var cachedMac: String? = null
    private var macReadAt = 0L

    fun collect(storageDir: File, cacheBytes: Long): JSONObject {
        val o = JSONObject()
        o.put("appVersionCode", BuildConfig.VERSION_CODE)
        o.put("appVersionName", BuildConfig.VERSION_NAME)
        o.put("model", Build.MODEL)
        o.put("manufacturer", Build.MANUFACTURER)
        o.put("androidVersion", Build.VERSION.RELEASE)
        o.put("sdkInt", Build.VERSION.SDK_INT)
        o.put("cpuCores", Runtime.getRuntime().availableProcessors())
        o.put("uptimeSec", SystemClock.elapsedRealtime() / 1000)
        o.put("isDeviceOwner", Kiosk.isDeviceOwner(ctx))

        runCatching {
            val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
            val mi = ActivityManager.MemoryInfo()
            am.getMemoryInfo(mi)
            o.put("ramTotal", mi.totalMem)
            o.put("ramUsed", mi.totalMem - mi.availMem)
        }
        cpu.sample()?.let {
            o.put("cpuUsage", it)
            o.put("cpuSource", cpu.source)
        }
        readTemperature()?.let { o.put("cpuTemp", it) }
        runCatching {
            val st = android.os.StatFs(storageDir.path)
            o.put("storageTotal", st.totalBytes)
            o.put("storageFree", st.availableBytes)
        }
        o.put("cacheBytes", cacheBytes)
        screenSize()?.let { o.put("screen", it) }
        network()?.let { o.put("network", it) }
        val (iface, ip) = localIp()
        ip?.let { o.put("localIp", it) }
        mac(iface)?.let { o.put("mac", it) }
        return o
    }

    // ---------------------------------------------------------------- MAC

    /**
     * MAC do aparelho. A partir do Android 6/11 o sistema esconde o MAC de apps comuns;
     * por isso tentamos várias fontes. Como "Device Owner" (modo quiosque) o Wi-Fi MAC é sempre liberado.
     */
    fun mac(preferredIface: String? = null): String? {
        val now = SystemClock.elapsedRealtime()
        if (cachedMac != null && now - macReadAt < 10 * 60_000) return cachedMac
        val found = readMac(preferredIface)
        if (found != null) {
            cachedMac = found
            macReadAt = now
        }
        return found
    }

    @SuppressLint("HardwareIds")
    private fun readMac(preferredIface: String?): String? {
        val ifaces = listOfNotNull(preferredIface, "eth0", "wlan0", "eth1", "wlan1").distinct()
        // 1) NetworkInterface (funciona até Android 10 / targetSdk < 30 em muitos TV Box)
        for (name in ifaces) {
            runCatching {
                NetworkInterface.getByName(name)?.hardwareAddress?.let { fmt(it) }
            }.getOrNull()?.let { if (valid(it)) return it }
        }
        // 2) sysfs
        for (name in ifaces) {
            runCatching { File("/sys/class/net/$name/address").readText().trim().uppercase() }
                .getOrNull()?.let { if (valid(it)) return it }
        }
        // 3) Device Owner
        Kiosk.wifiMac(ctx)?.uppercase()?.let { if (valid(it)) return it }
        // 4) API antiga do Wi-Fi (Android < 6)
        runCatching {
            @Suppress("DEPRECATION")
            (ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager).connectionInfo?.macAddress?.uppercase()
        }.getOrNull()?.let { if (valid(it)) return it }
        return null
    }

    private fun fmt(bytes: ByteArray) = bytes.joinToString(":") { "%02X".format(it) }
    private fun valid(mac: String) =
        mac.matches(Regex("^([0-9A-F]{2}:){5}[0-9A-F]{2}$")) && mac != "02:00:00:00:00:00" && mac != "00:00:00:00:00:00"

    // ---------------------------------------------------------------- rede

    private fun localIp(): Pair<String?, String?> = runCatching {
        val all = NetworkInterface.getNetworkInterfaces()?.toList().orEmpty()
            .filter { it.isUp && !it.isLoopback && !it.isVirtual }
        val sorted = all.sortedBy {
            when {
                it.name.startsWith("eth") -> 0
                it.name.startsWith("wlan") -> 1
                else -> 2
            }
        }
        for (ni in sorted) {
            val addr = ni.inetAddresses.toList().firstOrNull { it is Inet4Address && !it.isLoopbackAddress }
            if (addr != null) return@runCatching ni.name to addr.hostAddress
        }
        null to null
    }.getOrDefault(null to null)

    @SuppressLint("MissingPermission")
    private fun network(): String? = runCatching {
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        if (Build.VERSION.SDK_INT >= 23) {
            val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return@runCatching "sem rede"
            when {
                caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi${wifiRssi()}"
                caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "móvel"
                else -> "outra"
            }
        } else {
            @Suppress("DEPRECATION")
            when (cm.activeNetworkInfo?.type) {
                ConnectivityManager.TYPE_ETHERNET -> "ethernet"
                ConnectivityManager.TYPE_WIFI -> "wifi${wifiRssi()}"
                null -> "sem rede"
                else -> "outra"
            }
        }
    }.getOrNull()

    private fun wifiRssi(): String = runCatching {
        @Suppress("DEPRECATION")
        val rssi = (ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager).connectionInfo.rssi
        if (rssi in -120..-1) " ($rssi dBm)" else ""
    }.getOrDefault("")

    private fun screenSize(): String? = runCatching {
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dm = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(dm)
        "${dm.widthPixels}x${dm.heightPixels}"
    }.getOrNull()

    // ---------------------------------------------------------------- temperatura

    private fun readTemperature(): Double? {
        val zones = File("/sys/class/thermal").listFiles { f -> f.name.startsWith("thermal_zone") } ?: return null
        var best: Double? = null
        for (z in zones) {
            val raw = runCatching { File(z, "temp").readText().trim().toDouble() }.getOrNull() ?: continue
            val c = if (raw > 1000) raw / 1000.0 else raw
            if (c in 5.0..130.0) best = maxOf(best ?: c, c)
        }
        return best?.let { Math.round(it * 10) / 10.0 }
    }
}

/** Uso de CPU: do sistema (/proc/stat) quando permitido; senão, só do próprio app. */
class CpuSampler {
    var source = "system"
        private set
    private var lastTotal = 0L
    private var lastIdle = 0L
    private var lastAppTicks = 0L
    private var lastWall = 0L
    private val clkTck: Long = runCatching { Os.sysconf(OsConstants._SC_CLK_TCK) }.getOrDefault(100L).takeIf { it > 0 } ?: 100L
    private val cores = Runtime.getRuntime().availableProcessors().coerceAtLeast(1)

    fun sample(): Double? = systemUsage() ?: appUsage()

    private fun systemUsage(): Double? = runCatching {
        val line = File("/proc/stat").bufferedReader().use { it.readLine() } ?: return@runCatching null
        if (!line.startsWith("cpu ")) return@runCatching null
        val v = line.trim().split(Regex("\\s+")).drop(1).mapNotNull { it.toLongOrNull() }
        if (v.size < 4) return@runCatching null
        val idle = v[3] + (v.getOrNull(4) ?: 0L)
        val total = v.take(8).sum()
        val dt = total - lastTotal
        val di = idle - lastIdle
        val first = lastTotal == 0L
        lastTotal = total
        lastIdle = idle
        source = "system"
        if (first || dt <= 0) null else ((dt - di).toDouble() / dt * 100).coerceIn(0.0, 100.0).round1()
    }.getOrNull()

    private fun appUsage(): Double? = runCatching {
        val stat = File("/proc/self/stat").readText()
        val f = stat.substringAfterLast(')').trim().split(' ')
        val ticks = f[11].toLong() + f[12].toLong()
        val wall = SystemClock.elapsedRealtime()
        val first = lastWall == 0L
        val dTicks = ticks - lastAppTicks
        val dWall = wall - lastWall
        lastAppTicks = ticks
        lastWall = wall
        source = "app"
        if (first || dWall <= 0) null else ((dTicks * 1000.0 / clkTck) / dWall / cores * 100).coerceIn(0.0, 100.0).round1()
    }.getOrNull()

    private fun Double.round1() = Math.round(this * 10) / 10.0
}
