package com.playplus.player.device

import android.app.Activity
import android.app.ActivityManager
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.os.BatteryManager
import android.os.Build
import android.provider.Settings
import android.util.Log
import com.playplus.player.system.AdminReceiver
import com.playplus.player.ui.MainActivity

/**
 * Recursos de quiosque. Os mais fortes (travar a tela no app, reiniciar o aparelho,
 * atualizar sem confirmação, ler o MAC) exigem que o app seja "Device Owner":
 *   adb shell dpm set-device-owner com.playplus.player/.system.AdminReceiver
 */
object Kiosk {
    private const val TAG = "PlayPlusKiosk"

    fun admin(ctx: Context) = ComponentName(ctx, AdminReceiver::class.java)
    private fun dpm(ctx: Context) = ctx.getSystemService(Context.DEVICE_POLICY_SERVICE) as DevicePolicyManager

    fun isDeviceOwner(ctx: Context): Boolean = runCatching { dpm(ctx).isDeviceOwnerApp(ctx.packageName) }.getOrDefault(false)

    /** Aplica as políticas de quiosque (somente como Device Owner). */
    fun configure(ctx: Context) {
        if (!isDeviceOwner(ctx)) return
        val dpm = dpm(ctx)
        val admin = admin(ctx)
        runCatching { dpm.setLockTaskPackages(admin, arrayOf(ctx.packageName)) }
        runCatching {
            // Tira a preferência que [relax] deu ao launcher do sistema, senão haveria duas para o HOME.
            homeApps(ctx).map { it.activityInfo.packageName }.filter { it != ctx.packageName }.distinct()
                .forEach { dpm.clearPackagePersistentPreferredActivities(admin, it) }
            dpm.addPersistentPreferredActivity(admin, homeFilter(), ComponentName(ctx, MainActivity::class.java))
        }
        runCatching {
            val plugged = BatteryManager.BATTERY_PLUGGED_AC or BatteryManager.BATTERY_PLUGGED_USB or BatteryManager.BATTERY_PLUGGED_WIRELESS
            dpm.setGlobalSetting(admin, Settings.Global.STAY_ON_WHILE_PLUGGED_IN, plugged.toString())
        }
        if (Build.VERSION.SDK_INT >= 23) {
            runCatching { dpm.setKeyguardDisabled(admin, true) }
            runCatching { dpm.setStatusBarDisabled(admin, true) }
        }
        if (Build.VERSION.SDK_INT >= 28) {
            runCatching { dpm.setLockTaskFeatures(admin, DevicePolicyManager.LOCK_TASK_FEATURE_NONE) }
        }
    }

    /**
     * Desfaz [configure] sem abrir mão do Device Owner, para o painel poder religar o quiosque
     * remotamente (limpar o Device Owner só teria volta via adb).
     */
    fun relax(ctx: Context) {
        if (!isDeviceOwner(ctx)) return
        val dpm = dpm(ctx)
        val admin = admin(ctx)
        // Fora da lista, o Android encerra o lock task e o manifesto (if_whitelisted) deixa de prender o app.
        runCatching { dpm.setLockTaskPackages(admin, emptyArray()) }
        runCatching { dpm.clearPackagePersistentPreferredActivities(admin, ctx.packageName) }
        // Só limpar não basta: o Android 10+ mantém o Play+ com o papel de tela inicial. Entrega o HOME ao launcher.
        systemLauncher(ctx)?.let { runCatching { dpm.addPersistentPreferredActivity(admin, homeFilter(), it) } }
        if (Build.VERSION.SDK_INT >= 23) {
            runCatching { dpm.setKeyguardDisabled(admin, false) }
            runCatching { dpm.setStatusBarDisabled(admin, false) }
        }
    }

    private fun homeFilter() = IntentFilter(Intent.ACTION_MAIN).apply {
        addCategory(Intent.CATEGORY_HOME)
        addCategory(Intent.CATEGORY_DEFAULT)
    }

    private fun homeApps(ctx: Context): List<ResolveInfo> = runCatching {
        ctx.packageManager.queryIntentActivities(
            Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME),
            PackageManager.MATCH_DEFAULT_ONLY,
        )
    }.getOrDefault(emptyList())

    /** Launcher do aparelho, ignorando o Play+ e o FallbackHome das Configurações (prioridade negativa). */
    private fun systemLauncher(ctx: Context): ComponentName? = homeApps(ctx)
        .filter { it.activityInfo.packageName != ctx.packageName && it.priority >= 0 }
        .sortedByDescending { (it.activityInfo.applicationInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0 }
        .firstOrNull()
        ?.let { ComponentName(it.activityInfo.packageName, it.activityInfo.name) }

    fun enterLockTask(activity: Activity) {
        if (!isDeviceOwner(activity)) return
        if (isInLockTask(activity)) return
        runCatching { activity.startLockTask() }.onFailure { Log.w(TAG, "startLockTask falhou", it) }
    }

    fun exitLockTask(activity: Activity) {
        if (!isInLockTask(activity)) return
        runCatching { activity.stopLockTask() }
    }

    private fun isInLockTask(ctx: Context): Boolean = runCatching {
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        if (Build.VERSION.SDK_INT >= 23) {
            am.lockTaskModeState != ActivityManager.LOCK_TASK_MODE_NONE
        } else {
            @Suppress("DEPRECATION")
            am.isInLockTaskMode
        }
    }.getOrDefault(false)

    fun reboot(ctx: Context): Boolean {
        if (Build.VERSION.SDK_INT < 24 || !isDeviceOwner(ctx)) return false
        return runCatching {
            dpm(ctx).reboot(admin(ctx))
            true
        }.getOrDefault(false)
    }

    fun wifiMac(ctx: Context): String? {
        if (Build.VERSION.SDK_INT < 24 || !isDeviceOwner(ctx)) return null
        return runCatching { dpm(ctx).getWifiMacAddress(admin(ctx)) }.getOrNull()
    }
}
