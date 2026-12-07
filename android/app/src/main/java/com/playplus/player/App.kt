package com.playplus.player

import android.app.Application
import com.playplus.player.sync.SyncEngine
import com.playplus.player.system.CrashHandler

class App : Application() {
    lateinit var prefs: Prefs
        private set
    lateinit var engine: SyncEngine
        private set

    override fun onCreate() {
        super.onCreate()
        prefs = Prefs(this)
        CrashHandler.install(this, prefs)
        if (prefs.serverUrl.isBlank() && BuildConfig.DEFAULT_SERVER_URL.isNotBlank()) {
            prefs.serverUrl = BuildConfig.DEFAULT_SERVER_URL
        }
        engine = SyncEngine(this, prefs)
    }
}
