package com.playplus.player.system

import android.app.admin.DeviceAdminReceiver
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.os.Build
import android.util.Log
import com.playplus.player.App
import com.playplus.player.ui.MainActivity

/** Abre o player quando o aparelho liga ou quando o app é atualizado. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            Intent.ACTION_BOOT_COMPLETED,
            "android.intent.action.QUICKBOOT_POWERON",
            "com.htc.intent.action.QUICKBOOT_POWERON",
            Intent.ACTION_MY_PACKAGE_REPLACED -> MainActivity.launch(context)
        }
    }
}

/** Necessário para o modo quiosque (Device Owner). */
class AdminReceiver : DeviceAdminReceiver()

/** Resultado da instalação de uma atualização. */
class InstallResultReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                // Sem Device Owner o Android exige confirmação: mostra a tela do instalador.
                val confirm: Intent? = if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                confirm?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                runCatching { if (confirm != null) context.startActivity(confirm) }
            }
            PackageInstaller.STATUS_SUCCESS -> Log.i("PlayPlusUpdate", "atualização instalada")
            else -> {
                val msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE)
                Log.w("PlayPlusUpdate", "instalação falhou: $status $msg")
                (context.applicationContext as? App)?.prefs?.lastError = "Atualização recusada pelo Android ($status): $msg"
            }
        }
    }
}
