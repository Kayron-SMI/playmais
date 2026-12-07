package com.playplus.player.net

import com.playplus.player.BuildConfig
import com.playplus.player.Prefs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiClient(private val prefs: Prefs) {
    private val userAgent = "PlayPlus/${BuildConfig.VERSION_NAME} (Android)"

    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .callTimeout(60, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .followRedirects(false)
        .build()

    /** Downloads longos: sem callTimeout (o vídeo pode ser grande), mas com timeout de leitura. */
    val downloadHttp: OkHttpClient = http.newBuilder()
        .callTimeout(0, TimeUnit.MILLISECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .build()

    val wsHttp: OkHttpClient = http.newBuilder()
        .callTimeout(0, TimeUnit.MILLISECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    private val jsonType = "application/json; charset=utf-8".toMediaType()

    fun url(path: String): HttpUrl =
        (prefs.serverUrl + path).toHttpUrlOrNull() ?: throw IOException("Endereço do servidor inválido")

    fun authHeader(): String = "Bearer ${prefs.token ?: ""}"

    suspend fun register(body: JSONObject): JSONObject = postJson("/api/device/register", body, auth = false)

    suspend fun heartbeat(body: JSONObject): JSONObject = postJson("/api/device/heartbeat", body, auth = true)

    private suspend fun postJson(path: String, body: JSONObject, auth: Boolean): JSONObject =
        withContext(Dispatchers.IO) {
            val req = Request.Builder()
                .url(url(path))
                .header("User-Agent", userAgent)
                .post(body.toString().toRequestBody(jsonType))
            if (auth) req.header("Authorization", authHeader())
            http.newCall(req.build()).execute().use { resp ->
                if (resp.code == 401) throw UnauthorizedException()
                val text = resp.body?.string().orEmpty()
                if (!resp.isSuccessful) {
                    val msg = runCatching { JSONObject(text).optString("error") }.getOrNull()
                    throw IOException("HTTP ${resp.code}${if (!msg.isNullOrBlank()) ": $msg" else ""}")
                }
                JSONObject(text)
            }
        }

    companion object {
        fun isValidServerUrl(url: String): Boolean {
            val u = url.trim().toHttpUrlOrNull() ?: return false
            return (u.scheme == "http" || u.scheme == "https") && u.host.isNotBlank()
        }
    }
}
