package com.playplus.player.device

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import com.playplus.player.BuildConfig
import com.playplus.player.Prefs
import com.playplus.player.net.ApiClient
import com.playplus.player.net.AppUpdateInfo
import com.playplus.player.sync.Downloader
import com.playplus.player.system.InstallResultReceiver
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File

/**
 * Atualização remota do app. O APK é baixado, conferido (SHA-256) e instalado pelo PackageInstaller.
 * Como Device Owner a instalação é silenciosa; senão o Android pede confirmação na tela.
 * O próprio Android só aceita a atualização se o APK tiver a mesma assinatura do instalado.
 */
class AppUpdater(
    private val ctx: Context,
    private val prefs: Prefs,
    private val api: ApiClient,
    private val downloader: Downloader,
) {
    @Volatile
    private var running = false

    suspend fun maybeUpdate(info: AppUpdateInfo) {
        if (running || info.versionCode <= BuildConfig.VERSION_CODE) return
        if (!info.sha256.matches(Regex("^[a-fA-F0-9]{64}$"))) return
        // Protege contra loop: no máximo 3 tentativas por versão a cada 6 horas.
        if (prefs.updateSha == info.sha256) {
            val since = System.currentTimeMillis() - prefs.updateAttemptAt
            if (prefs.updateAttempts >= 3 && since < 6 * 3600_000L) return
            if (since >= 6 * 3600_000L) prefs.updateAttempts = 0
        } else {
            prefs.updateSha = info.sha256
            prefs.updateAttempts = 0
        }
        prefs.updateAttempts = prefs.updateAttempts + 1
        prefs.updateAttemptAt = System.currentTimeMillis()

        running = true
        try {
            val dir = File(ctx.cacheDir, "update").apply { mkdirs() }
            val part = File(dir, "update.part")
            val apk = File(dir, "update.apk")
            dir.listFiles()?.filter { it != part }?.forEach { it.delete() }
            val ok = downloader.download(
                api.url(info.url), api.authHeader(), part, apk, info.size, info.sha256,
            ) { }
            if (!ok) return
            install(apk)
        } catch (e: Exception) {
            Log.w("PlayPlusUpdate", "falha ao atualizar", e)
            prefs.lastError = "Atualização ${info.versionName} falhou: ${e.message}"
        } finally {
            running = false
        }
    }

    private suspend fun install(apk: File) = withContext(Dispatchers.IO) {
        val installer = ctx.packageManager.packageInstaller
        val params = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
            setAppPackageName(ctx.packageName)
            if (Build.VERSION.SDK_INT >= 31) setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
        }
        val sessionId = installer.createSession(params)
        installer.openSession(sessionId).use { session ->
            apk.inputStream().use { input ->
                session.openWrite("playplus.apk", 0, apk.length()).use { out ->
                    input.copyTo(out, 256 * 1024)
                    session.fsync(out)
                }
            }
            val intent = Intent(ctx, InstallResultReceiver::class.java)
            val flags = PendingIntent.FLAG_UPDATE_CURRENT or (if (Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE else 0)
            val pending = PendingIntent.getBroadcast(ctx, sessionId, intent, flags)
            session.commit(pending.intentSender)
        }
    }
}
