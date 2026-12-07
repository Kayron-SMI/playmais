package com.playplus.player.net

import android.os.Handler
import android.os.Looper
import com.playplus.player.Prefs
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONObject
import kotlin.math.min
import kotlin.random.Random

/**
 * Canal em tempo real com o servidor. Só serve para "acordar" o aparelho
 * (sincronizar/executar comandos na hora). Se cair, o heartbeat periódico cobre.
 */
class WsClient(
    private val api: ApiClient,
    private val prefs: Prefs,
    private val onPoke: () -> Unit,
) {
    private val handler = Handler(Looper.getMainLooper())
    private var socket: WebSocket? = null
    private var attempts = 0
    private var generation = 0
    private var started = false

    @Volatile
    var connected = false
        private set

    fun start() {
        if (started) return
        started = true
        connect()
    }

    /** Reconecta (ex.: mudou o token ou o servidor). */
    fun restart() {
        generation++
        socket?.cancel()
        socket = null
        connected = false
        attempts = 0
        handler.removeCallbacksAndMessages(null)
        if (started) handler.postDelayed({ connect() }, 500)
    }

    private fun connect() {
        val token = prefs.token
        val base = prefs.serverUrl
        if (token.isNullOrBlank() || base.isBlank()) {
            scheduleReconnect()
            return
        }
        val wsUrl = base.replaceFirst(Regex("^http", RegexOption.IGNORE_CASE), "ws") + "/api/device/ws"
        val req = try {
            Request.Builder().url(wsUrl).header("Authorization", "Bearer $token").build()
        } catch (_: IllegalArgumentException) {
            scheduleReconnect()
            return
        }
        val gen = generation
        socket = api.wsHttp.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (gen != generation) return
                connected = true
                attempts = 0
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (gen != generation) return
                val type = runCatching { JSONObject(text).optString("type") }.getOrNull()
                if (type == "sync" || type == "command") onPoke()
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (gen != generation) return
                connected = false
                scheduleReconnect()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (gen != generation) return
                connected = false
                scheduleReconnect()
            }
        })
    }

    private fun scheduleReconnect() {
        if (!started) return
        val gen = generation
        attempts++
        val base = min(60_000L, 3_000L * (1L shl min(attempts, 5)))
        val delay = base + Random.nextLong(0, 3_000) // jitter: evita todos os aparelhos reconectando juntos
        handler.postDelayed({ if (gen == generation) connect() }, delay)
    }
}
