package com.playplus.player.system

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import com.playplus.player.App
import com.playplus.player.R

/**
 * Mantém o processo fora da lista de "apps em cache". Sem isto, o Android 12+ congela o app quando ele sai
 * da frente (quiosque desligado, configurações abertas pelo painel) e o aparelho para de falar com o painel,
 * que então não consegue mais religar o quiosque nem enviar comandos.
 */
class KeepAliveService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        val ok = runCatching {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(ID, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
            } else {
                startForeground(ID, notification())
            }
        }.onFailure { Log.w(TAG, "serviço em primeiro plano recusado", it) }.isSuccess
        if (!ok) {
            stopSelf()
            return
        }
        (application as App).engine.start()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    private fun notification(): Notification {
        val builder = if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, getString(R.string.keepalive_channel), NotificationManager.IMPORTANCE_MIN).apply {
                    setShowBadge(false)
                },
            )
            Notification.Builder(this, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this).setPriority(Notification.PRIORITY_MIN)
        }
        return builder
            .setSmallIcon(R.drawable.ic_stat_playplus)
            .setContentTitle(getString(R.string.app_name))
            .setContentText(getString(R.string.keepalive_text))
            .setOngoing(true)
            .build()
    }

    companion object {
        private const val TAG = "PlayPlusKeepAlive"
        private const val CHANNEL = "keepalive"
        private const val ID = 1

        fun start(ctx: Context) {
            val i = Intent(ctx, KeepAliveService::class.java)
            runCatching { if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i) }
                .onFailure { Log.w(TAG, "não foi possível iniciar o serviço", it) }
        }
    }
}
