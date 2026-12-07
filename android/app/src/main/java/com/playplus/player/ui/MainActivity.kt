package com.playplus.player.ui

import android.annotation.SuppressLint
import android.app.Activity
import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.KeyEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.media3.ui.PlayerView
import com.playplus.player.App
import com.playplus.player.BuildConfig
import com.playplus.player.R
import com.playplus.player.device.Kiosk
import com.playplus.player.net.ApiClient
import com.playplus.player.net.ServerFinder
import com.playplus.player.player.PlaybackController
import com.playplus.player.sync.Screen
import com.playplus.player.sync.SyncEngine
import com.playplus.player.sync.SyncStatus
import com.playplus.player.sync.UiEvent
import com.playplus.player.system.KeepAliveService
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.launch
import java.lang.ref.WeakReference

/**
 * Única tela do app. Sem menus nem controles: quem manda é o painel na nuvem.
 * As teclas do controle remoto são ignoradas (exceto na configuração inicial).
 */
class MainActivity : Activity(), PlaybackController.Listener {
    private lateinit var engine: SyncEngine
    private lateinit var playback: PlaybackController
    private val ui = MainScope()
    private var identifyJob: Job? = null
    private var searchJob: Job? = null
    private var resumed = false

    private lateinit var playerView: PlayerView
    private lateinit var overlay: LinearLayout
    private lateinit var overlayTitle: TextView
    private lateinit var overlayCode: TextView
    private lateinit var overlayHint: TextView
    private lateinit var overlayStatus: TextView
    private lateinit var overlayError: TextView
    private lateinit var logo: LogoDrawView
    private lateinit var progress: ProgressBar
    private lateinit var setup: LinearLayout
    private lateinit var serverInput: EditText
    private lateinit var setupError: TextView
    private lateinit var identify: TextView
    private lateinit var footer: TextView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val running = current?.get()
        if (running != null && running !== this && !running.isFinishing && !running.isDestroyed) {
            // Com o Play+ como tela inicial, o HOME (ou um atalho) abre uma segunda instância em outra tarefa.
            // Fica só a que já está tocando: sem tela piscando e sem um segundo player segurando o decodificador.
            finish()
            runCatching { (getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager).moveTaskToFront(running.taskId, 0) }
            return
        }
        current = WeakReference(this)
        window.addFlags(
            WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON or
                WindowManager.LayoutParams.FLAG_FULLSCREEN,
        )
        // Desenha na tela inteira (sem faixa preta da barra de status/recorte), aproveitando todo o painel.
        if (Build.VERSION.SDK_INT >= 28) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode = if (Build.VERSION.SDK_INT >= 30) {
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                } else {
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                }
            }
        }
        if (Build.VERSION.SDK_INT >= 30) window.setDecorFitsSystemWindows(false)
        setContentView(R.layout.activity_main)
        bindViews()

        val app = application as App
        engine = app.engine
        playback = PlaybackController(this, playerView, this)
        playback.create()

        footer.text = "Play+ ${BuildConfig.VERSION_NAME}"
        setupForm()

        ui.launch {
            combine(engine.screen, engine.playlist, engine.status) { s, p, st -> Triple(s, p, st) }
                .collect { (screen, items, status) ->
                    playback.setItems(if (screen is Screen.Active) items else emptyList())
                    render(screen, items.isNotEmpty(), status)
                }
        }
        ui.launch { engine.volume.collect { playback.setVolume(it) } }
        ui.launch {
            engine.events.collect { ev ->
                when (ev) {
                    is UiEvent.Identify -> showIdentify(ev.name)
                    UiEvent.Reload -> playback.reload()
                    UiEvent.OpenSettings -> openSettings()
                }
            }
        }

        engine.start()
        KeepAliveService.start(this)
        ui.launch { engine.kiosk.collect { applyKiosk(it) } }
        maybeAskOverlayPermission()
    }

    private fun applyKiosk(enabled: Boolean) {
        if (enabled) {
            Kiosk.configure(this)
            if (resumed) Kiosk.enterLockTask(this)
        } else {
            Kiosk.exitLockTask(this)
            Kiosk.relax(this)
        }
    }

    private fun bindViews() {
        playerView = findViewById(R.id.player)
        overlay = findViewById(R.id.overlay)
        overlayTitle = findViewById(R.id.overlayTitle)
        overlayCode = findViewById(R.id.overlayCode)
        overlayHint = findViewById(R.id.overlayHint)
        overlayStatus = findViewById(R.id.overlayStatus)
        overlayError = findViewById(R.id.overlayError)
        logo = findViewById(R.id.logo)
        progress = findViewById(R.id.progress)
        setup = findViewById(R.id.setup)
        serverInput = findViewById(R.id.serverInput)
        setupError = findViewById(R.id.setupError)
        identify = findViewById(R.id.identify)
        footer = findViewById(R.id.footer)
    }

    /**
     * Procura o Play+ na rede sozinho; se achar, conecta sem o usuário digitar nada.
     * Sem resposta, tenta de novo a cada 20 s (o servidor pode estar ligando) enquanto a tela estiver aberta.
     */
    private fun autoFindServer() {
        searchJob?.cancel()
        searchJob = ui.launch {
            while (setup.visibility == View.VISIBLE) {
                setupError.setTextColor(SEARCHING_COLOR)
                setupError.setText(R.string.setup_searching)
                val url = ServerFinder.find()
                if (url != null) {
                    setupError.text = ""
                    engine.setServer(url)
                    return@launch
                }
                setupError.setTextColor(ERROR_COLOR)
                setupError.setText(R.string.setup_not_found)
                delay(20_000)
            }
        }
    }

    private fun setupForm() {
        val save = findViewById<Button>(R.id.serverSave)
        serverInput.setText(BuildConfig.DEFAULT_SERVER_URL.ifBlank { "http://" })
        val submit = {
            val url = serverInput.text.toString().trim().trimEnd('/')
            if (ApiClient.isValidServerUrl(url)) {
                searchJob?.cancel()
                setupError.setTextColor(ERROR_COLOR)
                setupError.text = ""
                hideKeyboard()
                serverInput.clearFocus()
                engine.setServer(url)
            } else {
                setupError.setText(R.string.setup_invalid)
            }
        }
        save.setOnClickListener { submit() }
        serverInput.setOnEditorActionListener { _, actionId, event ->
            val enter = event != null && event.action == KeyEvent.ACTION_DOWN &&
                (event.keyCode == KeyEvent.KEYCODE_ENTER || event.keyCode == KeyEvent.KEYCODE_DPAD_CENTER)
            if (actionId == EditorInfo.IME_ACTION_DONE || actionId == EditorInfo.IME_ACTION_GO || enter) {
                submit()
                true
            } else {
                false
            }
        }
    }

    private fun hideKeyboard() {
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
        imm?.hideSoftInputFromWindow(serverInput.windowToken, 0)
    }

    private fun render(screen: Screen, hasContent: Boolean, status: SyncStatus) {
        val statusProgress = status.progress
        val error = status.error
        val server = (application as App).prefs.serverUrl
        val wasSetup = setup.visibility == View.VISIBLE
        setup.visibility = if (screen is Screen.Setup) View.VISIBLE else View.GONE
        if (screen is Screen.Setup) {
            overlay.visibility = View.GONE
            playerView.visibility = View.GONE
            // Foco só ao entrar na tela (não a cada atualização de status, que reabriria o teclado).
            if (!wasSetup) {
                serverInput.requestFocus()
                autoFindServer()
            }
            return
        }
        if (wasSetup) hideKeyboard()
        val playing = screen is Screen.Active && hasContent
        playerView.visibility = if (playing) View.VISIBLE else View.GONE
        overlay.visibility = if (playing) View.GONE else View.VISIBLE
        footer.visibility = if (playing) View.GONE else View.VISIBLE
        overlayCode.visibility = View.GONE
        progress.visibility = View.GONE
        overlayStatus.text = status.text
        overlayError.text = error.orEmpty()
        overlayError.visibility = if (error != null) View.VISIBLE else View.GONE

        when (screen) {
            is Screen.Connecting -> {
                overlayTitle.setText(if (error != null) R.string.connect_failed else R.string.connecting)
                val detail = if (error != null) getString(R.string.retrying) else screen.detail
                overlayHint.text = listOf(detail, server).filter { it.isNotBlank() }.joinToString("\n")
                logo.setMode(if (error != null) LogoDrawView.Mode.ERROR else LogoDrawView.Mode.TRACE)
            }
            is Screen.Pairing -> {
                overlayTitle.setText(R.string.pairing_title)
                overlayCode.text = screen.code
                overlayCode.visibility = if (screen.code.isNotBlank()) View.VISIBLE else View.GONE
                overlayHint.text = getString(R.string.pairing_hint) + "\n\n$server · ${Build.MANUFACTURER} ${Build.MODEL}"
                logo.setMode(if (error != null) LogoDrawView.Mode.ERROR else LogoDrawView.Mode.DONE)
            }
            Screen.Active -> {
                if (statusProgress != null) {
                    // Baixando a playlist: o logo se desenha acompanhando o progresso, com a barra embaixo.
                    overlayTitle.setText(R.string.syncing_title)
                    overlayHint.text = (application as App).prefs.deviceName ?: ""
                    progress.visibility = View.VISIBLE
                    progress.progress = (statusProgress * 1000).toInt()
                    logo.setMode(LogoDrawView.Mode.PROGRESS, statusProgress)
                } else {
                    overlayTitle.setText(R.string.waiting_content)
                    overlayHint.setText(R.string.waiting_content_hint)
                    logo.setMode(if (error != null) LogoDrawView.Mode.ERROR else LogoDrawView.Mode.DONE)
                }
            }
            Screen.Setup -> Unit
        }
    }

    private fun showIdentify(name: String) {
        identifyJob?.cancel()
        identify.text = name
        identify.visibility = View.VISIBLE
        identifyJob = ui.launch {
            delay(15_000)
            identify.visibility = View.GONE
        }
    }

    private fun openSettings() {
        Kiosk.exitLockTask(this)
        runCatching {
            startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
    }

    /** Sem Device Owner, o Android 10+ só deixa o app reabrir sozinho com esta permissão. */
    private fun maybeAskOverlayPermission() {
        val prefs = (application as App).prefs
        if (Build.VERSION.SDK_INT < 29 || prefs.overlayPermissionAsked || Kiosk.isDeviceOwner(this)) return
        if (Settings.canDrawOverlays(this)) return
        prefs.overlayPermissionAsked = true
        runCatching {
            startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
        }
    }

    // ------------------------------------------------------------------ PlaybackController.Listener

    override fun onPlayerState(state: String, videoId: String?) {
        engine.playerState = state
        engine.currentVideoId = videoId
    }

    override fun onPlaybackError(message: String) {
        engine.reportPlaybackError(message)
    }

    // ------------------------------------------------------------------ quiosque

    override fun onResume() {
        super.onResume()
        resumed = true
        hideSystemUi()
        if (engine.kiosk.value) Kiosk.enterLockTask(this)
        engine.wakeNow()
    }

    override fun onPause() {
        resumed = false
        super.onPause()
    }

    override fun onStart() {
        super.onStart()
        playback.resume()
    }

    override fun onStop() {
        super.onStop()
        // Saiu da tela (ex.: configurações abertas pelo painel): pausa para não tocar áudio por trás.
        playback.pause()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemUi()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        // Na configuração inicial (ou com o quiosque desligado) o controle funciona; no resto do tempo, nada faz efeito.
        if (setup.visibility == View.VISIBLE || !engine.kiosk.value) return super.dispatchKeyEvent(event)
        return true
    }

    @Deprecated("Bloqueado no modo player")
    @SuppressLint("MissingSuperCall")
    override fun onBackPressed() {
        // Com o quiosque ligado o app não pode ser fechado pelo controle remoto.
        @Suppress("DEPRECATION")
        if (!engine.kiosk.value) super.onBackPressed()
    }

    private fun hideSystemUi() {
        if (Build.VERSION.SDK_INT >= 30) {
            window.insetsController?.let {
                it.hide(WindowInsets.Type.statusBars() or WindowInsets.Type.navigationBars())
                it.systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            @Suppress("DEPRECATION")
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                    View.SYSTEM_UI_FLAG_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                )
        }
    }

    override fun onDestroy() {
        if (current?.get() === this) current = null
        ui.cancel()
        if (::playback.isInitialized) playback.release()
        super.onDestroy()
    }

    companion object {
        private var current: WeakReference<MainActivity>? = null
        private val SEARCHING_COLOR = android.graphics.Color.parseColor("#FFD5E1EF")
        private val ERROR_COLOR = android.graphics.Color.parseColor("#FFFF8A80")

        fun launch(ctx: Context) {
            val i = Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            runCatching { ctx.startActivity(i) }
        }
    }
}
