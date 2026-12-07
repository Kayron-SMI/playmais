package com.playplus.player.sync

import android.os.SystemClock
import com.playplus.player.net.UnauthorizedException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.security.MessageDigest

/**
 * Download resiliente: retoma de onde parou (HTTP Range), grava em arquivo temporário,
 * confere tamanho e SHA-256 e só então "publica" o arquivo final (rename atômico).
 */
class Downloader(private val client: OkHttpClient) {

    /** Limite de velocidade (bytes/s) — usado enquanto um vídeo está tocando, para não engasgar o TV Box. 0 = sem limite. */
    @Volatile
    var maxBytesPerSec: Long = 0

    suspend fun download(
        url: HttpUrl,
        auth: String,
        part: File,
        dest: File,
        expectedSize: Long,
        expectedSha: String,
        onProgress: (Long) -> Unit,
    ): Boolean = withContext(Dispatchers.IO) {
        var existing = if (part.exists()) part.length() else 0L
        if (existing > expectedSize) {
            part.delete()
            existing = 0
        }
        if (existing < expectedSize) {
            val rb = Request.Builder().url(url).header("Authorization", auth)
            if (existing > 0) rb.header("Range", "bytes=$existing-")
            client.newCall(rb.build()).execute().use { resp ->
                if (resp.code == 401) throw UnauthorizedException()
                if (resp.code == 416) {
                    part.delete()
                    return@withContext false
                }
                if (!resp.isSuccessful) throw IOException("HTTP ${resp.code}")
                val append = resp.code == 206 && existing > 0
                if (!append) existing = 0
                val body = resp.body ?: throw IOException("Resposta sem conteúdo")
                FileOutputStream(part, append).use { out ->
                    val buf = ByteArray(128 * 1024)
                    var total = existing
                    var lastReport = 0L
                    var windowStart = SystemClock.elapsedRealtime()
                    var windowBytes = 0L
                    body.byteStream().use { input ->
                        while (true) {
                            ensureActive()
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            total += n
                            if (total > expectedSize) throw IOException("Arquivo maior que o esperado")
                            val now = SystemClock.elapsedRealtime()
                            if (now - lastReport > 700) {
                                onProgress(total)
                                lastReport = now
                            }
                            val limit = maxBytesPerSec
                            if (limit > 0) {
                                windowBytes += n
                                val elapsed = now - windowStart
                                val expectedMs = windowBytes * 1000 / limit
                                if (expectedMs > elapsed) Thread.sleep(minOf(1000L, expectedMs - elapsed))
                                if (elapsed > 2000) {
                                    windowStart = SystemClock.elapsedRealtime()
                                    windowBytes = 0
                                }
                            }
                        }
                    }
                    out.flush()
                    out.fd.sync()
                    onProgress(total)
                }
            }
        }
        if (part.length() != expectedSize) return@withContext false // incompleto: retoma depois
        val sha = sha256(part)
        if (!sha.equals(expectedSha, ignoreCase = true)) {
            part.delete()
            throw IOException("Arquivo corrompido (checksum não confere)")
        }
        if (dest.exists()) dest.delete()
        if (!part.renameTo(dest)) throw IOException("Não foi possível gravar o arquivo")
        true
    }

    companion object {
        fun sha256(file: File): String {
            val md = MessageDigest.getInstance("SHA-256")
            FileInputStream(file).use { input ->
                val buf = ByteArray(256 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    md.update(buf, 0, n)
                }
            }
            return md.digest().joinToString("") { "%02x".format(it) }
        }
    }
}
