package com.playplus.player.net

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import java.io.FileNotFoundException
import java.net.ConnectException
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLException

/** Traduz uma falha em texto para quem olha a TV (e para o painel), dizendo o tipo do problema. */
object ErrorText {
    fun describe(ctx: Context, e: Throwable): String {
        val msg = e.message.orEmpty()
        return when {
            !hasNetwork(ctx) -> "Sem rede: o aparelho não está conectado ao Wi-Fi nem ao cabo"
            e is UnknownHostException -> "Erro de rede: servidor não encontrado. Confira o endereço e a internet (DNS)"
            e is NoRouteToHostException -> "Erro de rede: sem caminho até o servidor. Confira o roteador e a rede"
            e is ConnectException -> "Erro de rede: o servidor recusou a conexão (desligado ou porta bloqueada)"
            e is SocketTimeoutException -> "Erro de rede: o servidor demorou demais para responder"
            e is SSLException -> "Erro de segurança (HTTPS): certificado inválido ou data/hora do aparelho errada"
            msg.contains("ENOSPC") || msg.contains("No space", ignoreCase = true) ->
                "Erro de armazenamento: o aparelho está sem espaço livre"
            e is FileNotFoundException || msg.contains("EACCES") || msg.contains("EROFS") ->
                "Erro de armazenamento: não foi possível gravar no aparelho"
            msg.startsWith("HTTP 5") -> "Erro no servidor ($msg). Tentando de novo"
            msg.startsWith("HTTP 4") -> "O servidor recusou o pedido ($msg)"
            msg.contains("checksum") -> "Erro no download: arquivo chegou corrompido e será baixado de novo"
            e is SocketException || msg.contains("unexpected end of stream", ignoreCase = true) ->
                "Erro de rede: a conexão caiu no meio da transferência"
            e is java.io.IOException -> "Erro de rede: ${msg.ifBlank { e.javaClass.simpleName }}"
            else -> "Erro: ${msg.ifBlank { e.javaClass.simpleName }}"
        }
    }

    private fun hasNetwork(ctx: Context): Boolean = runCatching {
        val cm = ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        if (Build.VERSION.SDK_INT >= 23) {
            val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return@runCatching false
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
        } else {
            @Suppress("DEPRECATION")
            cm.activeNetworkInfo?.isConnected == true
        }
    }.getOrDefault(true)
}
