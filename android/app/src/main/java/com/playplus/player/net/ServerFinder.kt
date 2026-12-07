package com.playplus.player.net

import kotlinx.coroutines.async
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.Inet4Address
import java.net.NetworkInterface
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Acha o servidor Play+ na rede local, sem precisar digitar o endereço.
 *
 * Testa /api/health em cada IP e aceita só quem responde com "service":"playplus", para não confundir
 * com outro site na porta 8080. Começa pela faixa do próprio aparelho (ex.: 172.20.102.x) e depois
 * passa para as faixas vizinhas (172.20.101.x, 172.20.103.x, …): redes divididas em várias faixas /24
 * (por andar, setor, Wi-Fi × cabo) continuam sendo a mesma rede local. Para na primeira resposta.
 */
object ServerFinder {
    const val DEFAULT_PORT = 8080

    /** Quantas faixas /24 vizinhas testar para cada lado da faixa do aparelho. */
    private const val NEIGHBOR_BLOCKS = 10
    private const val PARALLEL = 96
    private const val MARK = "\"service\":\"playplus\""

    private val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(400, TimeUnit.MILLISECONDS)
        .readTimeout(800, TimeUnit.MILLISECONDS)
        .callTimeout(1200, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(false)
        .build()

    /** Devolve a URL do servidor (ex.: http://172.20.101.237:8080) ou null se não achar. */
    suspend fun find(port: Int = DEFAULT_PORT): String? {
        val ip = localIpv4() ?: return null
        val octets = ip.split('.').mapNotNull { it.toIntOrNull() }
        if (octets.size != 4) return null
        val pool = Executors.newFixedThreadPool(PARALLEL)
        val io = pool.asCoroutineDispatcher()
        try {
            for (third in blockOrder(octets[2])) {
                val base = "${octets[0]}.${octets[1]}.$third"
                val host = coroutineScope {
                    (1..254).map { n ->
                        async(io) {
                            val h = "$base.$n"
                            if (h != ip && isPlayPlus(h, port)) h else null
                        }
                    }.awaitAll().firstOrNull { it != null }
                }
                if (host != null) return "http://$host:$port"
            }
            return null
        } finally {
            io.close()
        }
    }

    /** Ordem das faixas: a do aparelho, depois as vizinhas alternando (−1, +1, −2, +2, …). */
    internal fun blockOrder(own: Int): List<Int> = buildList {
        add(own)
        for (d in 1..NEIGHBOR_BLOCKS) {
            if (own - d >= 0) add(own - d)
            if (own + d <= 255) add(own + d)
        }
    }

    private fun isPlayPlus(host: String, port: Int): Boolean = runCatching {
        http.newCall(Request.Builder().url("http://$host:$port/api/health").build()).execute().use { r ->
            r.isSuccessful && r.body?.string()?.contains(MARK) == true
        }
    }.getOrDefault(false)

    /** IPv4 do aparelho na rede ativa; prefere Wi-Fi/Ethernet a outras interfaces (docker, túneis…). */
    internal fun localIpv4(): String? {
        val candidates = runCatching { NetworkInterface.getNetworkInterfaces()?.toList() }.getOrNull().orEmpty()
            .filter { it.isUp && !it.isLoopback && !it.isVirtual }
            .flatMap { nif ->
                nif.inetAddresses.toList().filter { it is Inet4Address && !it.isLoopbackAddress }
                    .map { nif.name to it.hostAddress }
            }
        val preferred = candidates.firstOrNull { (name, _) -> name.startsWith("wlan") || name.startsWith("eth") }
        return (preferred ?: candidates.firstOrNull())?.second
    }
}
