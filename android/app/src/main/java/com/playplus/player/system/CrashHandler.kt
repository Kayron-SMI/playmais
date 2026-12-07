package com.playplus.player.system

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Process
import android.util.Log
import com.playplus.player.Prefs
import com.playplus.player.ui.MainActivity
import kotlin.system.exitProcess

/**
 * Se o app travar por qualquer motivo, registra o erro (vai para o painel) e
 * reabre o player sozinho. Se travar muitas vezes seguidas, espera mais antes de reabrir.
 */
object CrashHandler {
    fun install(ctx: Context, prefs: Prefs) {
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                Log.e("PlayPlusCrash", "falha não tratada", error)
                prefs.lastError = "Falha: ${error.javaClass.simpleName}: ${error.message}".take(400)
                val now = System.currentTimeMillis()
                val recent = prefs.crashTimes.split(',').mapNotNull { it.toLongOrNull() }.filter { now - it < 10 * 60_000 }
                prefs.crashTimes = (recent + now).takeLast(10).joinToString(",")
                val delay = if (recent.size >= 4) 60_000L else 3_000L
                scheduleRestart(ctx, delay)
            } catch (_: Throwable) {
                previous?.uncaughtException(thread, error)
            }
            Process.killProcess(Process.myPid())
            exitProcess(10)
        }
    }

    fun scheduleRestart(ctx: Context, delayMs: Long) {
        val intent = Intent(ctx, MainActivity::class.java).addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK,
        )
        val flags = PendingIntent.FLAG_CANCEL_CURRENT or (if (Build.VERSION.SDK_INT >= 23) PendingIntent.FLAG_IMMUTABLE else 0)
        val pi = PendingIntent.getActivity(ctx, 7, intent, flags)
        val am = ctx.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        am.set(AlarmManager.RTC, System.currentTimeMillis() + delayMs, pi)
    }

    /** Reinício voluntário (comando "restart_app" do painel). */
    fun restartNow(ctx: Context) {
        scheduleRestart(ctx, 1500)
        Process.killProcess(Process.myPid())
        exitProcess(0)
    }
}
