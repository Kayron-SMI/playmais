package com.playplus.player.sync

import android.content.Context
import android.os.Environment
import android.os.StatFs
import com.playplus.player.Prefs
import com.playplus.player.net.PlayItem
import java.io.File

/**
 * Armazena os vídeos pelo SHA-256 do conteúdo: um vídeo já baixado nunca é baixado de novo,
 * mesmo que apareça em outra playlist ou que uma playlist antiga volte a ser atribuída.
 * Vídeos fora da playlist atual ficam guardados e só são apagados (os usados há mais tempo primeiro)
 * quando o espaço livre do TV Box fica baixo.
 */
class MediaCache(ctx: Context, prefs: Prefs) {
    val dir: File

    init {
        val saved = prefs.mediaDir?.let { File(it) }
        dir = if (saved != null && (saved.isDirectory || saved.mkdirs())) {
            saved
        } else {
            // Escolhe o local com mais espaço livre (alguns TV Box têm "armazenamento externo" maior).
            val internal = File(ctx.filesDir, "media")
            val external = try {
                if (Environment.getExternalStorageState() == Environment.MEDIA_MOUNTED) ctx.getExternalFilesDir("media") else null
            } catch (_: Exception) {
                null
            }
            internal.mkdirs()
            external?.mkdirs()
            val chosen = listOfNotNull(internal, external)
                .filter { it.isDirectory && it.canWrite() }
                .maxByOrNull { free(it) } ?: internal
            prefs.mediaDir = chosen.absolutePath
            chosen
        }
    }

    fun file(sha: String) = File(dir, "$sha.mp4")
    fun part(sha: String) = File(dir, "$sha.part")

    fun isReady(item: PlayItem): Boolean {
        val f = file(item.sha256)
        return f.isFile && f.length() == item.size
    }

    fun freeBytes(): Long = free(dir)

    fun totalBytes(): Long = try {
        StatFs(dir.path).totalBytes
    } catch (_: Exception) {
        0L
    }

    fun usedBytes(): Long = dir.listFiles()?.sumOf { it.length() } ?: 0L

    /** Margem que nunca é ocupada, para não sufocar o sistema do TV Box. */
    fun reserveBytes(): Long = maxOf(400L * 1024 * 1024, (totalBytes() * 0.08).toLong())

    fun hasSpaceFor(bytes: Long): Boolean = freeBytes() - bytes > reserveBytes()

    /** Marca o vídeo como usado agora (critério para apagar primeiro os usados há mais tempo). */
    fun touch(sha: String) {
        runCatching { file(sha).setLastModified(System.currentTimeMillis()) }
    }

    /**
     * Preserva tudo que está em [keep] (inclusive downloads parciais, para retomada). Parciais fora de [keep]
     * são descartados; vídeos completos fora de [keep] só são apagados, do uso mais antigo ao mais recente,
     * enquanto o espaço livre estiver abaixo de [minFree] (padrão: o dobro da reserva do sistema).
     */
    fun cleanup(keep: Set<String>, minFree: Long = reserveBytes() * 2) {
        val stale = dir.listFiles()?.filter { it.name.substringBefore('.') !in keep } ?: return
        val (videos, other) = stale.partition { it.isFile && it.name.endsWith(".mp4") }
        other.forEach { it.delete() }
        for (f in videos.sortedBy { it.lastModified() }) {
            if (freeBytes() >= minFree) break
            f.delete()
        }
    }

    fun clearAll() {
        dir.listFiles()?.forEach { it.delete() }
    }

    private fun free(d: File): Long = try {
        StatFs(d.path).availableBytes
    } catch (_: Exception) {
        0L
    }
}
