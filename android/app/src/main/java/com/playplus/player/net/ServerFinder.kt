package com.playplus.player.net

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.TimeUnit

/**
 * Acha o servidor Play+ na rede local, sem precisar digitar o endereço.
 * Testa /api/health em todos os IPs da mesma sub-rede (/24) do aparelho e aceita só quem responde
 * com "service":"playplus", para não confundir com outro site na porta 8080.
 */
object ServerFinder {
    const val DEFAULT_PORT = 8080
    private const val MARK = "\"service\":\"playplus\""

    private val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(400, TimeUnit.MILLISECONDS)
        .readTimeout(800, TimeUnit.MILLISECONDS)
        .callTimeout(1200, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(false)
        .build()

    /** Devolve a URL do servidor (ex.: http://192.168.0.10:8080) ou null se não achar. */
    suspend fun find(port: Int = DEFAULT_PORT): String? = withContext(Dispatchers.IO) {
        val ip = localIpv4() ?: return@withContext null
        val base = ip.substringBeforeLast('.')
        coroutineScope {
            val probes = (1..254).map { n ->
                val host = "$base.$n"
                async { if (host != ip && isPlayPlus(host, port)) "http://$host:$port" else null }
            }
            probes.awaitAll().firstOrNull { it != null }
        }
    }

    private fun isPlayPlus(host: String, port: Int): Boolean = runCatching {
        http.newCall(Request.Builder().url("http://$host:$port/api/health").build()).execute().use { r ->
            r.isSuccessful && r.body?.string()?.contains(MARK) == true
        }
    }.getOrDefault(false)

    /** IPv4 do aparelho na rede ativa; prefere Wi-Fi/Ethernet a outras interfaces (docker, túneis…). */
    internal fun localIpv4(): String? {
        val candidates = runCatching { NetworkInterface.getNetworkInterfaces()?.toList() }.getOrNull().orEmpty()
            .filter { it.isUp && !it.isLoopback && !it.isVirtual }
            .flatMap { nif ->
                nif.inetAddresses.toList().filter { it is Inet4Address && !it.isLoopbackAddress }
                    .map { nif.name to it.hostAddress }
            }
        val preferred = candidates.firstOrNull { (name, _) -> name.startsWith("wlan") || name.startsWith("eth") }
        return (preferred ?: candidates.firstOrNull())?.second
    }
}
