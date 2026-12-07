package com.playplus.player.sync

import android.content.Context
import android.os.Build
import android.util.Log
import com.playplus.player.BuildConfig
import com.playplus.player.DeviceInfoCache
import com.playplus.player.Prefs
import com.playplus.player.device.AppUpdater
import com.playplus.player.device.Kiosk
import com.playplus.player.device.Telemetry
import com.playplus.player.net.ApiClient
import com.playplus.player.net.AppUpdateInfo
import com.playplus.player.net.Command
import com.playplus.player.net.ErrorText
import com.playplus.player.net.LocalItem
import com.playplus.player.net.ServerFinder
import com.playplus.player.net.PlayItem
import com.playplus.player.net.PlaylistSpec
import com.playplus.player.net.UnauthorizedException
import com.playplus.player.net.WsClient
import com.playplus.player.system.CrashHandler
import com.playplus.player.ui.MainActivity
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentLinkedQueue
import kotlin.random.Random

sealed class Screen {
    data object Setup : Screen()
    data class Connecting(val detail: String) : Screen()
    data class Pairing(val code: String) : Screen()
    data object Active : Screen()
}

sealed class UiEvent {
    data class Identify(val name: String) : UiEvent()
    data object Reload : UiEvent()
    data object OpenSettings : UiEvent()
}

/** [error]: última falha, já classificada (rede, servidor, armazenamento…); some quando a operação volta a dar certo. */
data class SyncStatus(val text: String, val progress: Float?, val error: String? = null)

/**
 * Cérebro do player: conversa com a nuvem (heartbeat), baixa o conteúdo da playlist
 * atribuída, executa comandos remotos e entrega à tela a lista pronta para tocar.
 *
 * Regras de proteção:
 *  - Toca sempre a partir de arquivos locais verificados (nunca streaming): a rede pode cair à vontade.
 *  - Troca de playlist só acontece quando o conteúdo novo terminou de baixar (sem tela preta).
 *  - Downloads limitados em velocidade enquanto há vídeo tocando (não engasga o TV Box).
 *  - Mantém uma reserva de armazenamento livre para o sistema.
 */
class SyncEngine(private val app: Context, private val prefs: Prefs) {
    val api = ApiClient(prefs)
    val cache = MediaCache(app, prefs)
    private val downloader = Downloader(api.downloadHttp)
    private val telemetry = Telemetry(app)
    private val updater = AppUpdater(app, prefs, api, Downloader(api.downloadHttp))
    private val ws = WsClient(api, prefs) { pokeFromServer() }

    private val scope = CoroutineScope(
        SupervisorJob() + Dispatchers.Default + CoroutineExceptionHandler { _, e ->
            Log.e(TAG, "erro em segundo plano", e)
            lastError = "Erro interno: ${e.message}"
        },
    )

    val screen = MutableStateFlow<Screen>(if (prefs.serverUrl.isBlank()) Screen.Setup else Screen.Connecting(""))
    val playlist = MutableStateFlow<List<LocalItem>>(emptyList())
    val volume = MutableStateFlow(prefs.volume)
    val kiosk = MutableStateFlow(prefs.kioskEnabled)
    val status = MutableStateFlow(SyncStatus("", null))
    val events = MutableSharedFlow<UiEvent>(extraBufferCapacity = 8)

    // Informados pelo player
    @Volatile
    var playerState = "idle"

    @Volatile
    var currentVideoId: String? = null

    private val wake = Channel<Unit>(Channel.CONFLATED)
    private val acks = ConcurrentLinkedQueue<JSONObject>()
    private val executed = LinkedHashSet<String>()
    private var started = false

    @Volatile
    private var targetHash: String? = null

    @Volatile
    private var completeHash: String? = null
    private var syncJob: Job? = null

    @Volatile
    private var progress: JSONObject? = null

    @Volatile
    var lastError: String? = null

    /** O erro mostrado veio do heartbeat (e não de um download), então some no próximo heartbeat bem-sucedido. */
    @Volatile
    private var connectionError = false

    fun start() {
        if (started) return
        started = true
        restoreCachedPlaylist()
        scope.launch { loop() }
        ws.start()
    }

    fun setServer(url: String) {
        prefs.serverUrl = url
        prefs.clearRegistration()
        stopContent()
        screen.value = Screen.Connecting("")
        ws.restart()
        wakeNow()
    }

    fun wakeNow() {
        wake.trySend(Unit)
    }

    private fun pokeFromServer() {
        scope.launch {
            delay(Random.nextLong(0, 1500)) // espalha os pedidos quando muitos aparelhos são avisados juntos
            wake.trySend(Unit)
        }
    }

    fun reportPlaybackError(message: String) {
        lastError = message.take(300)
    }

    // ------------------------------------------------------------------ ciclo principal

    private suspend fun loop() {
        var backoff = 5_000L
        while (true) {
            var waitMs: Long
            try {
                if (prefs.serverUrl.isBlank()) {
                    screen.value = Screen.Setup
                    wake.receive()
                    continue
                }
                if (prefs.token.isNullOrBlank()) register()
                val (body, sent) = buildHeartbeat()
                val resp = try {
                    api.heartbeat(body)
                } catch (e: Exception) {
                    sent.forEach { acks.add(it) }
                    throw e
                }
                handle(resp)
                status.value.takeIf { it.error != null && connectionError }?.let { status.value = it.copy(error = null) }
                connectionError = false
                failures = 0
                backoff = 5_000L
                waitMs = resp.optLong("heartbeatSec", 30).coerceIn(5, 600) * 1000
            } catch (e: CancellationException) {
                throw e
            } catch (e: UnauthorizedException) {
                // Aparelho removido no painel ou token substituído: volta ao pareamento.
                Log.w(TAG, "não autorizado: refazendo registro")
                prefs.clearRegistration()
                stopContent()
                screen.value = Screen.Connecting("Registrando aparelho…")
                ws.restart()
                waitMs = 2_000
            } catch (e: Exception) {
                onConnectionError(e)
                failures++
                // O IP do servidor pode ter mudado (DHCP): depois de algumas falhas seguidas, procura de novo na rede.
                // Na 3ª falha (~35 s) e depois a cada 10, para não varrer a rede o tempo todo com o servidor desligado.
                if (failures == 3 || failures % 10 == 0) rescanServer()
                waitMs = backoff + Random.nextLong(0, 2_000)
                backoff = (backoff * 2).coerceAtMost(60_000)
            }
            withTimeoutOrNull(waitMs) { wake.receive() }
        }
    }

    private var failures = 0

    private suspend fun rescanServer() {
        val port = prefs.serverUrl.toHttpUrlOrNull()?.port ?: ServerFinder.DEFAULT_PORT
        val found = ServerFinder.find(port) ?: return
        if (found != prefs.serverUrl) {
            Log.i(TAG, "servidor mudou de endereço: $found")
            prefs.serverUrl = found
            wakeNow()
        }
    }

    private suspend fun register() {
        screen.value = Screen.Connecting("Registrando aparelho…")
        DeviceInfoCache.macForId = withContext(Dispatchers.IO) { runCatching { telemetry.mac() }.getOrNull() }
        val body = JSONObject()
            .put("hardwareId", prefs.hardwareId)
            .put("model", Build.MODEL)
            .put("manufacturer", Build.MANUFACTURER)
            .put("androidVersion", Build.VERSION.RELEASE)
            .put("appVersionCode", BuildConfig.VERSION_CODE)
        DeviceInfoCache.macForId?.let { body.put("mac", it) }
        val r = api.register(body)
        prefs.token = r.getString("token")
        prefs.deviceId = r.optString("deviceId")
        val code = r.optString("pairingCode")
        prefs.pairingCode = code
        ws.restart()
        screen.value = Screen.Pairing(code)
    }

    private suspend fun buildHeartbeat(): Pair<JSONObject, List<JSONObject>> = withContext(Dispatchers.IO) {
        val o = runCatching { telemetry.collect(cache.dir, cache.usedBytes()) }.getOrElse { JSONObject() }
        o.put("playerState", playerState)
        o.put("kioskActive", kiosk.value)
        currentVideoId?.let { o.put("currentVideoId", it) }
        completeHash?.let { o.put("syncedHash", it.take(64)) }
        progress?.let { o.put("syncProgress", it) }
        val err = lastError ?: prefs.recentError()
        if (err != null) o.put("lastError", err.take(480))
        val sent = mutableListOf<JSONObject>()
        while (sent.size < 50) sent.add(acks.poll() ?: break)
        if (sent.isNotEmpty()) o.put("commandAcks", JSONArray(sent))
        o to sent
    }

    private suspend fun handle(r: JSONObject) {
        when (r.optString("status")) {
            "pending" -> {
                val code = r.optString("pairingCode").ifBlank { prefs.pairingCode ?: "" }
                prefs.pairingCode = code
                stopContent()
                screen.value = Screen.Pairing(code)
            }
            "approved" -> {
                prefs.pairingCode = null
                r.optString("name").takeIf { it.isNotBlank() && it != "null" }?.let { prefs.deviceName = it }
                r.optJSONObject("settings")?.let { s ->
                    val v = s.optInt("volume", 100).coerceIn(0, 100)
                    if (v != volume.value) {
                        volume.value = v
                        prefs.volume = v
                    }
                    val k = s.optBoolean("kiosk", true)
                    if (k != kiosk.value) {
                        prefs.kioskEnabled = k
                        kiosk.value = k
                        // Religado com o player fechado (ex.: alguém apertou VOLTAR): traz de volta para prender a tela.
                        if (k) MainActivity.launch(app)
                    }
                }
                screen.value = Screen.Active
                val spec = r.optJSONObject("playlist")?.let { runCatching { PlaylistSpec.fromJson(it) }.getOrNull() }
                applyTarget(spec)
                r.optJSONArray("commands")?.let { arr ->
                    for (i in 0 until arr.length()) {
                        val c = arr.optJSONObject(i) ?: continue
                        execute(Command(c.optString("id"), c.optString("type"), c.optJSONObject("payload") ?: JSONObject()))
                    }
                }
                r.optJSONObject("appUpdate")?.let { u ->
                    val info = runCatching {
                        AppUpdateInfo(u.getInt("versionCode"), u.optString("versionName"), u.getString("sha256"), u.getLong("size"), u.getString("url"))
                    }.getOrNull()
                    if (info != null) scope.launch(Dispatchers.IO) { updater.maybeUpdate(info) }
                }
            }
        }
    }

    private fun onConnectionError(e: Exception) {
        val msg = ErrorText.describe(app, e)
        Log.w(TAG, "falha de conexão: $msg", e)
        connectionError = true
        status.value = status.value.copy(error = msg)
        if (screen.value !is Screen.Active && screen.value !is Screen.Pairing) screen.value = Screen.Connecting("")
    }

    // ------------------------------------------------------------------ conteúdo

    private fun restoreCachedPlaylist() {
        if (prefs.token.isNullOrBlank()) return
        val json = prefs.lastPlaylistJson ?: return
        val spec = runCatching { PlaylistSpec.fromJson(JSONObject(json)) }.getOrNull() ?: return
        val ready = spec.items.filter { cache.isReady(it) }
        if (ready.isNotEmpty()) {
            // Começa a tocar imediatamente, mesmo sem internet.
            publish(ready)
            screen.value = Screen.Active
        }
    }

    private fun applyTarget(pl: PlaylistSpec?) {
        val hash = pl?.hash ?: "none"
        if (hash == targetHash && (syncJob?.isActive == true || completeHash == hash)) return
        targetHash = hash
        syncJob?.cancel()
        if (pl == null || pl.items.isEmpty()) {
            prefs.lastPlaylistJson = pl?.toJson()?.toString()
            completeHash = hash
            progress = null
            status.value = SyncStatus("", null)
            publish(emptyList())
            return
        }
        prefs.lastPlaylistJson = pl.toJson().toString()
        syncJob = scope.launch(Dispatchers.IO) {
            try {
                syncPlaylist(pl)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "sincronização interrompida", e)
                lastError = "Sincronização interrompida. ${ErrorText.describe(app, e)}"
                status.value = status.value.copy(error = lastError)
            }
        }
    }

    private suspend fun syncPlaylist(pl: PlaylistSpec) {
        val unique = pl.items.distinctBy { it.sha256 }
        val totalBytes = unique.sumOf { it.size }
        val startedEmpty = playlist.value.isEmpty()

        fun readyItems() = pl.items.filter { cache.isReady(it) }
        fun report(currentBytes: Long = 0) {
            val doneList = unique.filter { cache.isReady(it) }
            val doneBytes = doneList.sumOf { it.size } + currentBytes
            progress = JSONObject()
                .put("done", doneList.size).put("total", unique.size)
                .put("bytes", doneBytes).put("totalBytes", totalBytes)
            val frac = if (totalBytes > 0) (doneBytes.toFloat() / totalBytes).coerceIn(0f, 1f) else 1f
            status.value = SyncStatus("Baixando conteúdo: ${doneList.size} de ${unique.size} vídeo(s) · ${(frac * 100).toInt()}%", frac)
        }

        if (startedEmpty) readyItems().takeIf { it.isNotEmpty() }?.let { publish(it) }
        val keep = pl.items.map { it.sha256 }.toSet() + playlist.value.map { it.sha256 }

        for (item in unique) {
            if (cache.isReady(item)) continue
            report()
            val partLen = cache.part(item.sha256).let { if (it.exists()) it.length() else 0L }
            if (!cache.hasSpaceFor(item.size - partLen)) {
                // Libera só o necessário, apagando primeiro os vídeos antigos usados há mais tempo.
                cache.cleanup(keep, minFree = cache.reserveBytes() + (item.size - partLen) + 64L * 1024 * 1024)
                if (!cache.hasSpaceFor(item.size - partLen)) {
                    lastError = "Erro de armazenamento: sem espaço para \"${item.title}\" (${item.size / 1_048_576} MB)"
                    status.value = status.value.copy(error = lastError)
                    continue
                }
            }
            var ok = false
            for (attempt in 1..3) {
                try {
                    // Enquanto há vídeo tocando, limita a ~6 MB/s para não disputar CPU/disco com a reprodução.
                    downloader.maxBytesPerSec = if (playlist.value.isNotEmpty()) 6L * 1024 * 1024 else 0L
                    ok = downloader.download(
                        api.url(item.url), api.authHeader(),
                        cache.part(item.sha256), cache.file(item.sha256),
                        item.size, item.sha256,
                    ) { bytes -> report(bytes) }
                    if (ok) break
                } catch (e: CancellationException) {
                    throw e
                } catch (e: UnauthorizedException) {
                    throw e
                } catch (e: Exception) {
                    Log.w(TAG, "download falhou (${item.title}) tentativa $attempt", e)
                    lastError = "Falha ao baixar \"${item.title}\". ${ErrorText.describe(app, e)}"
                    status.value = status.value.copy(error = lastError)
                    delay(5_000L * attempt)
                }
            }
            if (ok && startedEmpty) publish(readyItems()) // primeira carga: começa a tocar assim que possível
        }

        val ready = readyItems()
        if (ready.isNotEmpty()) publish(ready)
        if (ready.size == pl.items.size) {
            completeHash = pl.hash
            progress = null
            lastError = null
            status.value = SyncStatus("", null)
            cache.cleanup(pl.items.map { it.sha256 }.toSet())
        } else {
            report()
        }
    }

    private fun publish(items: List<PlayItem>) {
        items.distinctBy { it.sha256 }.forEach { cache.touch(it.sha256) }
        playlist.value = items.map { LocalItem(it.id, it.sha256, it.title, cache.file(it.sha256)) }
    }

    private fun stopContent() {
        syncJob?.cancel()
        targetHash = null
        completeHash = null
        progress = null
        status.value = SyncStatus("", null)
        playlist.value = emptyList()
    }

    // ------------------------------------------------------------------ comandos

    private suspend fun execute(c: Command) {
        if (c.id.isBlank()) return
        synchronized(executed) {
            if (!executed.add(c.id)) {
                ack(c.id, true, "já executado")
                return
            }
            if (executed.size > 100) executed.remove(executed.first())
        }
        Log.i(TAG, "comando: ${c.type}")
        try {
            when (c.type) {
                "sync" -> {
                    targetHash = null
                    completeHash = null
                    ack(c.id, true)
                    wakeNow()
                }
                "reload" -> {
                    events.tryEmit(UiEvent.Reload)
                    ack(c.id, true)
                }
                "identify" -> {
                    events.tryEmit(UiEvent.Identify(prefs.deviceName ?: "Play+"))
                    ack(c.id, true)
                }
                "open_settings" -> {
                    events.tryEmit(UiEvent.OpenSettings)
                    ack(c.id, true)
                }
                "clear_cache" -> {
                    stopContent()
                    withContext(Dispatchers.IO) { cache.clearAll() }
                    ack(c.id, true, "cache apagado")
                    wakeNow()
                }
                "restart_app" -> {
                    ack(c.id, true, "reiniciando app")
                    flushAcks()
                    CrashHandler.restartNow(app)
                }
                "reboot" -> {
                    if (Build.VERSION.SDK_INT >= 24 && Kiosk.isDeviceOwner(app)) {
                        ack(c.id, true, "reiniciando aparelho")
                        flushAcks()
                        if (!Kiosk.reboot(app)) ack(c.id, false, "o sistema recusou o reinício")
                    } else {
                        ack(c.id, false, "requer o app como Device Owner (Android 7+)")
                    }
                }
                "set_server_url" -> {
                    val url = c.payload.optString("url").trim()
                    if (ApiClient.isValidServerUrl(url)) {
                        ack(c.id, true, "migrando para $url")
                        flushAcks()
                        prefs.serverUrl = url
                        targetHash = null
                        completeHash = null
                        ws.restart()
                        wakeNow()
                    } else {
                        ack(c.id, false, "URL inválida")
                    }
                }
                "unpair" -> {
                    ack(c.id, true, "desvinculado")
                    flushAcks()
                    prefs.clearRegistration()
                    stopContent()
                    withContext(Dispatchers.IO) { cache.clearAll() }
                    screen.value = Screen.Connecting("")
                    ws.restart()
                    wakeNow()
                }
                else -> ack(c.id, false, "comando desconhecido")
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            ack(c.id, false, e.message ?: "erro")
        }
    }

    private fun ack(id: String, ok: Boolean, message: String? = null) {
        acks.add(JSONObject().put("id", id).put("ok", ok).apply { if (message != null) put("message", message.take(280)) })
    }

    /** Envia as confirmações imediatamente (antes de reiniciar/migrar). */
    private suspend fun flushAcks() {
        runCatching {
            val (body, sent) = buildHeartbeat()
            try {
                api.heartbeat(body)
            } catch (e: Exception) {
                sent.forEach { acks.add(it) }
                throw e
            }
        }
    }

    companion object {
        private const val TAG = "PlayPlusSync"
    }
}
