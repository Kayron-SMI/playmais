package com.playplus.player.net

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.IOException

class UnauthorizedException : IOException("Dispositivo não autorizado")

data class PlayItem(
    val id: String,
    val title: String,
    val sha256: String,
    val size: Long,
    val duration: Double?,
    val url: String,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id).put("title", title).put("sha256", sha256)
        .put("size", size).put("duration", duration ?: JSONObject.NULL).put("url", url)

    companion object {
        fun fromJson(o: JSONObject) = PlayItem(
            id = o.getString("id"),
            title = o.optString("title"),
            sha256 = o.getString("sha256").lowercase(),
            size = o.getLong("size"),
            duration = if (o.isNull("duration")) null else o.optDouble("duration"),
            url = o.getString("url"),
        )
    }
}

data class PlaylistSpec(
    val id: String,
    val name: String,
    val hash: String,
    val items: List<PlayItem>,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id).put("name", name).put("hash", hash)
        .put("items", JSONArray().apply { items.forEach { put(it.toJson()) } })

    companion object {
        fun fromJson(o: JSONObject): PlaylistSpec {
            val arr = o.optJSONArray("items") ?: JSONArray()
            val items = (0 until arr.length()).map { PlayItem.fromJson(arr.getJSONObject(it)) }
                // Defesa: só aceita hashes no formato esperado (o nome do arquivo deriva dele)
                .filter { it.sha256.matches(Regex("^[a-f0-9]{64}$")) && it.size > 0 }
            return PlaylistSpec(o.getString("id"), o.optString("name"), o.getString("hash"), items)
        }
    }
}

/** Item pronto para tocar (arquivo já baixado e verificado). */
data class LocalItem(val id: String, val sha256: String, val title: String, val file: File) {
    val key get() = "$id:$sha256"
}

data class Command(val id: String, val type: String, val payload: JSONObject)

data class AppUpdateInfo(
    val versionCode: Int,
    val versionName: String,
    val sha256: String,
    val size: Long,
    val url: String,
)
