import { one, query } from '../db';
import { sha256Hex } from '../lib/crypto';

export interface ResolvedItem {
  id: string; // video id
  title: string;
  sha256: string;
  size: number;
  duration: number | null;
  url: string;
}

export interface ResolvedPlaylist {
  id: string;
  name: string;
  source: 'device' | 'group';
  hash: string;
  items: ResolvedItem[];
}

/** Playlist efetiva do dispositivo: a individual tem prioridade sobre a do grupo. */
export async function resolveDevicePlaylist(deviceId: string): Promise<ResolvedPlaylist | null> {
  const ref = await one<{ playlist_id: string | null; source: 'device' | 'group' }>(
    `SELECT COALESCE(d.playlist_id, g.playlist_id) AS playlist_id,
            CASE WHEN d.playlist_id IS NOT NULL THEN 'device' ELSE 'group' END AS source
       FROM devices d LEFT JOIN device_groups g ON g.id = d.group_id
      WHERE d.id = $1`,
    [deviceId],
  );
  if (!ref?.playlist_id) return null;

  const playlist = await one<{ id: string; name: string }>('SELECT id, name FROM playlists WHERE id = $1', [
    ref.playlist_id,
  ]);
  if (!playlist) return null;

  const rows = await query<{
    id: string;
    title: string;
    sha256: string;
    size_bytes: number;
    duration_sec: number | null;
  }>(
    `SELECT v.id, v.title, v.sha256, v.size_bytes, v.duration_sec
       FROM playlist_items pi JOIN videos v ON v.id = pi.video_id
      WHERE pi.playlist_id = $1 AND v.status = 'ready'
      ORDER BY pi.position, pi.created_at`,
    [playlist.id],
  );

  const items: ResolvedItem[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    sha256: r.sha256,
    size: r.size_bytes,
    duration: r.duration_sec,
    url: `/api/device/media/${r.id}`,
  }));
  const hash = sha256Hex(JSON.stringify([playlist.id, items.map((i) => [i.id, i.sha256])])).slice(0, 32);
  return { id: playlist.id, name: playlist.name, source: ref.source, hash, items };
}

/** O dispositivo só pode baixar vídeos que estejam na sua playlist efetiva. */
export async function deviceCanAccessVideo(deviceId: string, videoId: string): Promise<boolean> {
  const row = await one(
    `SELECT 1 FROM devices d
       LEFT JOIN device_groups g ON g.id = d.group_id
       JOIN playlist_items pi ON pi.playlist_id = COALESCE(d.playlist_id, g.playlist_id)
      WHERE d.id = $1 AND d.status = 'approved' AND pi.video_id = $2
      LIMIT 1`,
    [deviceId, videoId],
  );
  return !!row;
}
