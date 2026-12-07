package com.playplus.player

import android.annotation.SuppressLint
import android.content.Context
import android.os.Build
import android.provider.Settings
import java.security.MessageDigest
import java.util.UUID

/** Estado persistente do player (armazenamento privado do app). */
class Prefs(private val ctx: Context) {
    private val sp = ctx.getSharedPreferences("playplus", Context.MODE_PRIVATE)

    var serverUrl: String
        get() = sp.getString("server_url", "") ?: ""
        set(v) {
            sp.edit().putString("server_url", v.trim().trimEnd('/')).commit()
        }

    var token: String?
        get() = sp.getString("token", null)
        set(v) {
            sp.edit().putString("token", v).commit()
        }

    var deviceId: String?
        get() = sp.getString("device_id", null)
        set(v) {
            sp.edit().putString("device_id", v).apply()
        }

    var pairingCode: String?
        get() = sp.getString("pairing_code", null)
        set(v) {
            sp.edit().putString("pairing_code", v).apply()
        }

    var deviceName: String?
        get() = sp.getString("device_name", null)
        set(v) {
            sp.edit().putString("device_name", v).apply()
        }

    var lastPlaylistJson: String?
        get() = sp.getString("last_playlist", null)
        set(v) {
            sp.edit().putString("last_playlist", v).apply()
        }

    var volume: Int
        get() = sp.getInt("volume", 100)
        set(v) {
            sp.edit().putInt("volume", v).apply()
        }

    var mediaDir: String?
        get() = sp.getString("media_dir", null)
        set(v) {
            sp.edit().putString("media_dir", v).apply()
        }

    /** Erros fora do ciclo normal (falha/atualização) — reportados ao painel por 30 minutos. */
    var lastError: String?
        get() = sp.getString("last_error", null)
        set(v) {
            sp.edit().putString("last_error", v?.take(480)).putLong("last_error_at", System.currentTimeMillis()).commit()
        }

    fun recentError(): String? {
        val at = sp.getLong("last_error_at", 0)
        return if (System.currentTimeMillis() - at < 30 * 60_000L) lastError else null
    }

    /** Definido pelo painel. Desligado: HOME/VOLTAR e as configurações do Android funcionam normalmente. */
    var kioskEnabled: Boolean
        get() = sp.getBoolean("kiosk_enabled", true)
        set(v) {
            sp.edit().putBoolean("kiosk_enabled", v).commit()
        }

    var overlayPermissionAsked: Boolean
        get() = sp.getBoolean("overlay_asked", false)
        set(v) {
            sp.edit().putBoolean("overlay_asked", v).apply()
        }

    // Controle de tentativas de atualização (evita loop de download se o APK publicado for inválido)
    var updateSha: String?
        get() = sp.getString("update_sha", null)
        set(v) {
            sp.edit().putString("update_sha", v).apply()
        }
    var updateAttempts: Int
        get() = sp.getInt("update_attempts", 0)
        set(v) {
            sp.edit().putInt("update_attempts", v).apply()
        }
    var updateAttemptAt: Long
        get() = sp.getLong("update_attempt_at", 0)
        set(v) {
            sp.edit().putLong("update_attempt_at", v).apply()
        }

    var crashTimes: String
        get() = sp.getString("crash_times", "") ?: ""
        set(v) {
            sp.edit().putString("crash_times", v).commit()
        }

    /**
     * Identificador estável do aparelho. Combina ANDROID_ID + dados de hardware, para que
     * TV Box "clonados" (mesma firmware/ANDROID_ID) não se confundam no servidor.
     */
    val hardwareId: String
        @SuppressLint("HardwareIds")
        get() {
            sp.getString("hardware_id", null)?.let { return it }
            val androidId = try {
                Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ANDROID_ID) ?: ""
            } catch (_: Exception) {
                ""
            }
            val mac = DeviceInfoCache.macForId ?: ""
            val raw = listOf(androidId, mac, Build.MANUFACTURER, Build.MODEL, Build.BOARD, Build.HARDWARE)
                .joinToString("|")
            val id = if (androidId.isBlank() && mac.isBlank()) {
                "rnd-" + UUID.randomUUID().toString()
            } else {
                "hw-" + MessageDigest.getInstance("SHA-256").digest(raw.toByteArray())
                    .joinToString("") { "%02x".format(it) }.take(40)
            }
            sp.edit().putString("hardware_id", id).commit()
            return id
        }

    fun clearRegistration() {
        sp.edit()
            .remove("token")
            .remove("device_id")
            .remove("pairing_code")
            .remove("last_playlist")
            .remove("device_name")
            .commit()
    }
}

/** Preenchido pela telemetria na inicialização (o MAC entra no cálculo do hardwareId). */
object DeviceInfoCache {
    @Volatile
    var macForId: String? = null
}
