package com.playplus.player.player

import android.content.Context
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.DefaultLoadControl
import androidx.media3.exoplayer.DefaultRenderersFactory
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.playplus.player.net.LocalItem

/**
 * Reprodução contínua e "à prova de travamento":
 *  - um único ExoPlayer reutilizado (sem vazamento de memória/decoders);
 *  - playlist em loop sem intervalo entre vídeos;
 *  - vídeo com erro é pulado; se falhar repetidamente sai da rotação;
 *  - watchdog: se a imagem congelar, o player é recriado sozinho.
 */
@OptIn(UnstableApi::class)
class PlaybackController(
    private val ctx: Context,
    private val view: PlayerView,
    private val listener: Listener,
) {
    interface Listener {
        fun onPlayerState(state: String, videoId: String?)
        fun onPlaybackError(message: String)
    }

    private var player: ExoPlayer? = null
    private val handler = Handler(Looper.getMainLooper())
    private var applied: List<LocalItem> = emptyList()
    private val failures = HashMap<String, Int>()
    private val excluded = HashSet<String>()
    private var consecutiveErrors = 0
    private var lastPosition = -1L
    private var lastIndex = -1
    private var stuckChecks = 0
    private var volume = 1f
    private var released = false

    private val playerListener = object : Player.Listener {
        override fun onPlaybackStateChanged(playbackState: Int) = notifyState()
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            if (isPlaying) consecutiveErrors = 0
            notifyState()
        }

        override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) = notifyState()

        override fun onPlayerError(error: PlaybackException) {
            val p = player ?: return
            val id = p.currentMediaItem?.mediaId
            consecutiveErrors++
            Log.w(TAG, "erro de reprodução em $id: ${error.errorCodeName}", error)
            listener.onPlaybackError("Erro ao reproduzir: ${error.errorCodeName}")
            if (id != null) {
                val n = (failures[id] ?: 0) + 1
                failures[id] = n
                if (n >= 3 && p.mediaItemCount > 1) {
                    // Vídeo problemático: tira da rotação até a playlist mudar.
                    excluded.add(id)
                    handler.post { rebuild(keepPosition = false) }
                    return
                }
            }
            if (consecutiveErrors >= maxOf(4, p.mediaItemCount * 2)) {
                handler.postDelayed({ recreate() }, 10_000)
                return
            }
            handler.postDelayed({
                val pl = player ?: return@postDelayed
                if (pl.mediaItemCount > 1) pl.seekToNextMediaItem() else pl.seekTo(0, 0)
                pl.prepare()
                pl.play()
            }, 1_500)
        }
    }

    private val watchdog = object : Runnable {
        override fun run() {
            checkStuck()
            handler.postDelayed(this, WATCHDOG_MS)
        }
    }

    fun create() {
        released = false
        val renderers = DefaultRenderersFactory(ctx)
            .setEnableDecoderFallback(true)
            .setExtensionRendererMode(DefaultRenderersFactory.EXTENSION_RENDERER_MODE_OFF)
        val loadControl = DefaultLoadControl.Builder()
            .setBufferDurationsMs(10_000, 30_000, 1_000, 2_000)
            .build()
        val p = ExoPlayer.Builder(ctx, renderers)
            .setLoadControl(loadControl)
            .build()
        p.repeatMode = Player.REPEAT_MODE_ALL
        p.playWhenReady = true
        p.videoScalingMode = C.VIDEO_SCALING_MODE_SCALE_TO_FIT
        p.setAudioAttributes(
            AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(),
            false, // quiosque: não disputa foco de áudio
        )
        p.volume = volume
        p.addListener(playerListener)
        player = p
        view.player = p
        view.useController = false
        view.keepScreenOn = true
        view.setShutterBackgroundColor(Color.BLACK)
        view.resizeMode = AspectRatioFrameLayout.RESIZE_MODE_FIT
        handler.removeCallbacks(watchdog)
        handler.postDelayed(watchdog, WATCHDOG_MS)
    }

    /** Aplica a lista pronta para tocar. Ignora se nada mudou. */
    fun setItems(items: List<LocalItem>) {
        if (items.map { it.key } == applied.map { it.key }) return
        applied = items
        failures.clear()
        excluded.clear()
        consecutiveErrors = 0
        rebuild(keepPosition = true)
    }

    private fun rebuild(keepPosition: Boolean) {
        val p = player ?: return
        val playable = applied.filter { it.id !in excluded && it.file.isFile }
        if (playable.isEmpty()) {
            p.stop()
            p.clearMediaItems()
            notifyState()
            return
        }
        val media = playable.map {
            MediaItem.Builder().setUri(Uri.fromFile(it.file)).setMediaId(it.id).build()
        }
        val currentId = p.currentMediaItem?.mediaId
        val idx = if (keepPosition && currentId != null) playable.indexOfFirst { it.id == currentId } else -1
        if (idx >= 0 && p.playbackState != Player.STATE_IDLE) {
            // O vídeo atual continua na nova lista: segue de onde estava.
            p.setMediaItems(media, idx, p.currentPosition)
        } else {
            p.setMediaItems(media, true)
        }
        p.prepare()
        p.play()
        lastPosition = -1
        stuckChecks = 0
    }

    fun reload() {
        val items = applied
        applied = emptyList()
        player?.stop()
        player?.clearMediaItems()
        setItems(items)
    }

    fun setVolume(percent: Int) {
        volume = (percent.coerceIn(0, 100) / 100f)
        player?.volume = volume
    }

    fun pause() {
        player?.pause()
    }

    fun resume() {
        val p = player ?: return
        if (p.mediaItemCount > 0) {
            if (p.playbackState == Player.STATE_IDLE) p.prepare()
            p.play()
        }
    }

    fun isEmpty() = applied.isEmpty()

    private fun recreate() {
        if (released) return
        Log.w(TAG, "recriando o player")
        val items = applied
        player?.removeListener(playerListener)
        player?.release()
        player = null
        create()
        applied = emptyList()
        setItems(items)
    }

    /** Detecta vídeo congelado (posição não avança enquanto deveria estar tocando). */
    private fun checkStuck() {
        val p = player ?: return
        if (p.mediaItemCount == 0 || !p.playWhenReady) {
            stuckChecks = 0
            return
        }
        val pos = p.currentPosition
        val idx = p.currentMediaItemIndex
        val state = p.playbackState
        val frozen = (state == Player.STATE_READY || state == Player.STATE_BUFFERING) && pos == lastPosition && idx == lastIndex
        stuckChecks = if (frozen) stuckChecks + 1 else 0
        lastPosition = pos
        lastIndex = idx
        if (stuckChecks * WATCHDOG_MS >= 30_000) {
            stuckChecks = 0
            listener.onPlaybackError("Reprodução travada; player reiniciado automaticamente")
            recreate()
        } else if (state == Player.STATE_IDLE && p.mediaItemCount > 0) {
            p.prepare()
            p.play()
        }
    }

    private fun notifyState() {
        val p = player ?: return
        val state = when {
            p.mediaItemCount == 0 -> "idle"
            p.isPlaying -> "playing"
            p.playbackState == Player.STATE_BUFFERING -> "buffering"
            p.playerError != null -> "error"
            else -> "paused"
        }
        listener.onPlayerState(state, p.currentMediaItem?.mediaId)
    }

    fun release() {
        released = true
        handler.removeCallbacksAndMessages(null)
        player?.removeListener(playerListener)
        player?.release()
        player = null
        view.player = null
    }

    companion object {
        private const val TAG = "PlayPlusPlayer"
        private const val WATCHDOG_MS = 10_000L
    }
}
