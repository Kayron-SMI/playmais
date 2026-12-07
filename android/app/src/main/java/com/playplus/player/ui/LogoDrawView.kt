package com.playplus.player.ui

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.util.AttributeSet
import android.view.View
import android.view.animation.LinearInterpolator
import com.playplus.player.R
import org.xmlpull.v1.XmlPullParser
import kotlin.math.min

/**
 * O logo "se desenhando", igual ao do painel (envio de vídeos):
 *  - [Mode.TRACE]: contornos traçados em loop (conectando / sincronizando com a nuvem);
 *  - [Mode.PROGRESS]: contornos e depois cores acompanham o progresso do download;
 *  - [Mode.DONE]: logo cheio; [Mode.ERROR]: logo cinza e apagado.
 * Os caminhos vêm de res/drawable/logo.xml, para não haver duas cópias do desenho.
 */
class LogoDrawView @JvmOverloads constructor(ctx: Context, attrs: AttributeSet? = null) : View(ctx, attrs) {
    enum class Mode { TRACE, PROGRESS, DONE, ERROR }

    private data class Contour(val path: Path, val length: Float, val measure: PathMeasure)

    private class Layer(val source: Path, val fill: Int, val stroke: Int) {
        val scaled = Path()
        val contours = ArrayList<Contour>()
        var length = 0f
    }

    private val layers = ArrayList<Layer>()
    private var viewportW = 1f
    private var viewportH = 1f
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.FILL }
    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeJoin = Paint.Join.ROUND
        strokeCap = Paint.Cap.ROUND
    }
    private val grey = ColorMatrixColorFilter(ColorMatrix().apply { setSaturation(0f) })
    private val segment = Path()

    private var mode = Mode.DONE
    private var shown = 0f // progresso desenhado (anima até o alvo)
    private var target = 0f
    private var phase = 0f

    private val traceAnim = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 2400
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            phase = it.animatedValue as Float
            invalidate()
        }
    }
    private var progressAnim: ValueAnimator? = null

    init {
        runCatching { loadLayers() }
    }

    fun setMode(m: Mode, progress: Float = 0f) {
        val p = progress.coerceIn(0f, 1f)
        if (m == mode && (m != Mode.PROGRESS || p == target)) return
        val wasProgress = mode == Mode.PROGRESS
        mode = m
        if (m == Mode.PROGRESS) {
            target = p
            if (!wasProgress) shown = 0f
            progressAnim?.cancel()
            progressAnim = ValueAnimator.ofFloat(shown, p).apply {
                duration = 600
                addUpdateListener {
                    shown = it.animatedValue as Float
                    invalidate()
                }
                start()
            }
        }
        updateAnimation()
        invalidate()
    }

    private fun loadLayers() {
        val ns = "http://schemas.android.com/apk/res/android"
        resources.getXml(R.drawable.logo).use { xml ->
            while (xml.next() != XmlPullParser.END_DOCUMENT) {
                if (xml.eventType != XmlPullParser.START_TAG) continue
                when (xml.name) {
                    "vector" -> {
                        viewportW = xml.getAttributeValue(ns, "viewportWidth")?.toFloatOrNull() ?: 1f
                        viewportH = xml.getAttributeValue(ns, "viewportHeight")?.toFloatOrNull() ?: 1f
                    }
                    "path" -> {
                        val data = xml.getAttributeValue(ns, "pathData") ?: continue
                        val fill = runCatching { Color.parseColor(xml.getAttributeValue(ns, "fillColor")) }.getOrDefault(Color.WHITE)
                        val path = SimplePathParser.parse(data).apply { fillType = Path.FillType.EVEN_ODD }
                        layers.add(Layer(path, fill, lighten(fill)))
                    }
                }
            }
        }
    }

    /** Traço mais claro que o preenchimento, para aparecer sobre o fundo azul-escuro da TV. */
    private fun lighten(c: Int): Int {
        fun mix(v: Int) = (v + (255 - v) * 0.45f).toInt()
        return Color.rgb(mix(Color.red(c)), mix(Color.green(c)), mix(Color.blue(c)))
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        val pad = min(w, h) * 0.04f
        val scale = min((w - 2 * pad) / viewportW, (h - 2 * pad) / viewportH)
        val m = Matrix().apply {
            setScale(scale, scale)
            postTranslate((w - viewportW * scale) / 2f, (h - viewportH * scale) / 2f)
        }
        strokePaint.strokeWidth = 2.2f * scale
        for (l in layers) {
            l.source.transform(m, l.scaled)
            l.contours.clear()
            l.length = 0f
            val pm = PathMeasure(l.scaled, false)
            do {
                val len = pm.length
                if (len > 0f) {
                    val c = Path()
                    pm.getSegment(0f, len, c, true)
                    l.contours.add(Contour(c, len, PathMeasure(c, false)))
                    l.length += len
                }
            } while (pm.nextContour())
        }
    }

    override fun onDraw(canvas: Canvas) {
        val n = layers.size
        layers.forEachIndexed { i, l ->
            when (mode) {
                Mode.DONE, Mode.ERROR -> {
                    fillPaint.color = l.fill
                    fillPaint.colorFilter = if (mode == Mode.ERROR) grey else null
                    fillPaint.alpha = if (mode == Mode.ERROR) 150 else 255
                    canvas.drawPath(l.scaled, fillPaint)
                }
                Mode.PROGRESS -> {
                    val draw = clamp((shown - i * 0.1f) / (0.6f + i * 0.06f - i * 0.1f))
                    val fill = clamp((shown - (0.55f + i * 0.3f / n)) / 0.18f)
                    // Silhueta fraca desde o início: com 1% o logo já é reconhecível e vai "se completando".
                    drawFill(canvas, l, GHOST + (1f - GHOST) * fill)
                    drawStroke(canvas, l, 0f, draw)
                }
                Mode.TRACE -> {
                    // Como o painel: o traço cresce do início ao fim e depois se apaga na mesma direção.
                    val t = ((phase - i * 0.075f) % 1f + 1f) % 1f
                    drawFill(canvas, l, GHOST)
                    if (t < 0.5f) drawStroke(canvas, l, 0f, t * 2f) else drawStroke(canvas, l, t * 2f - 1f, 1f)
                }
            }
        }
    }

    private fun drawFill(canvas: Canvas, l: Layer, amount: Float) {
        if (amount <= 0f) return
        fillPaint.colorFilter = null
        fillPaint.color = l.fill
        fillPaint.alpha = (amount * 255).toInt()
        canvas.drawPath(l.scaled, fillPaint)
    }

    /** Desenha o trecho [from, to] (frações do comprimento total) atravessando todos os contornos da camada. */
    private fun drawStroke(canvas: Canvas, l: Layer, from: Float, to: Float) {
        if (to <= from || l.length <= 0f) return
        strokePaint.color = l.stroke
        val start = from * l.length
        val end = to * l.length
        var offset = 0f
        for ((path, len, measure) in l.contours) {
            val a = start - offset
            val b = end - offset
            offset += len
            if (b <= 0f) break
            if (a >= len) continue
            if (a <= 0f && b >= len) {
                canvas.drawPath(path, strokePaint)
            } else {
                segment.reset()
                measure.getSegment(maxOf(0f, a), minOf(len, b), segment, true)
                canvas.drawPath(segment, strokePaint)
            }
        }
    }

    private fun clamp(v: Float) = v.coerceIn(0f, 1f)

    private companion object {
        /** Opacidade da silhueta de fundo nos modos animados. */
        const val GHOST = 0.2f
    }

    // A animação contínua só roda com a tela visível: com vídeo tocando ela fica parada (sem gastar CPU).
    private fun updateAnimation() {
        val run = mode == Mode.TRACE && isAttachedToWindow && isShown
        if (run && !traceAnim.isStarted) traceAnim.start() else if (!run && traceAnim.isStarted) traceAnim.cancel()
    }

    override fun onVisibilityChanged(changedView: View, visibility: Int) {
        super.onVisibilityChanged(changedView, visibility)
        updateAnimation()
    }

    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(visibility)
        updateAnimation()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        updateAnimation()
    }

    override fun onDetachedFromWindow() {
        traceAnim.cancel()
        progressAnim?.cancel()
        super.onDetachedFromWindow()
    }
}

/** Interpreta o subconjunto de path data usado no logo (M, L, C, H, V, Z; absolutos e relativos). */
internal object SimplePathParser {
    fun parse(d: String): Path {
        val path = Path()
        val tokens = Regex("[MmLlCcHhVvZz]|-?\\d*\\.?\\d+(?:[eE][-+]?\\d+)?").findAll(d).map { it.value }.toList()
        var i = 0
        var cmd = 'M'
        var x = 0f
        var y = 0f
        var sx = 0f
        var sy = 0f
        fun num() = tokens[i++].toFloat()
        while (i < tokens.size) {
            val t = tokens[i]
            if (t[0].isLetter()) {
                cmd = t[0]
                i++
                if (cmd == 'Z' || cmd == 'z') {
                    path.close()
                    x = sx
                    y = sy
                    continue
                }
            }
            val rel = cmd.isLowerCase()
            val ox = if (rel) x else 0f
            val oy = if (rel) y else 0f
            when (cmd.uppercaseChar()) {
                'M' -> {
                    x = ox + num(); y = oy + num()
                    path.moveTo(x, y)
                    sx = x; sy = y
                    cmd = if (rel) 'l' else 'L' // pares seguintes são "line to"
                }
                'L' -> { x = ox + num(); y = oy + num(); path.lineTo(x, y) }
                'H' -> { x = ox + num(); path.lineTo(x, y) }
                'V' -> { y = oy + num(); path.lineTo(x, y) }
                'C' -> {
                    val x1 = ox + num(); val y1 = oy + num()
                    val x2 = ox + num(); val y2 = oy + num()
                    x = ox + num(); y = oy + num()
                    path.cubicTo(x1, y1, x2, y2, x, y)
                }
                else -> i++ // comando não suportado: ignora o número
            }
        }
        return path
    }
}
