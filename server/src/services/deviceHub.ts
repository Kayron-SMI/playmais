import type { WebSocket } from 'ws';
import { query } from '../db';

/**
 * Conexões WebSocket abertas pelos TV Box. Usadas apenas para "cutucar" o
 * dispositivo (sync/comando) — o conteúdo em si sempre trafega pelo heartbeat HTTP,
 * então se o WebSocket cair nada se perde: o próximo heartbeat resolve.
 */
class DeviceHub {
  private sockets = new Map<string, Set<WebSocket>>();

  add(deviceId: string, socket: WebSocket) {
    let set = this.sockets.get(deviceId);
    if (!set) this.sockets.set(deviceId, (set = new Set()));
    // Limita conexões simultâneas por dispositivo (reconexões agressivas, clones etc.)
    if (set.size >= 3) {
      const oldest = set.values().next().value;
      oldest?.close(4000, 'replaced');
      if (oldest) set.delete(oldest);
    }
    set.add(socket);
  }

  remove(deviceId: string, socket: WebSocket) {
    const set = this.sockets.get(deviceId);
    if (!set) return;
    set.delete(socket);
    if (set.size === 0) this.sockets.delete(deviceId);
  }

  isConnected(deviceId: string) {
    return (this.sockets.get(deviceId)?.size ?? 0) > 0;
  }

  connectedCount() {
    return this.sockets.size;
  }

  send(deviceId: string, message: object) {
    const set = this.sockets.get(deviceId);
    if (!set) return;
    const data = JSON.stringify(message);
    for (const s of set) {
      if (s.readyState === s.OPEN) s.send(data);
    }
  }

  notify(deviceIds: Iterable<string>, type: 'sync' | 'command' = 'sync') {
    for (const id of deviceIds) this.send(id, { type });
  }

  notifyAll(type: 'sync' | 'command' = 'sync') {
    this.notify([...this.sockets.keys()], type);
  }

  disconnect(deviceId: string) {
    const set = this.sockets.get(deviceId);
    if (!set) return;
    for (const s of set) s.close(4001, 'removed');
    this.sockets.delete(deviceId);
  }
}

export const deviceHub = new DeviceHub();

/** Notifica todos os dispositivos que tocam (direta ou via grupo) a playlist. */
export async function notifyPlaylistDevices(playlistId: string) {
  const rows = await query<{ id: string }>(
    `SELECT d.id FROM devices d LEFT JOIN device_groups g ON g.id = d.group_id
      WHERE d.status = 'approved'
        AND (d.playlist_id = $1 OR (d.playlist_id IS NULL AND g.playlist_id = $1))`,
    [playlistId],
  );
  deviceHub.notify(rows.map((r) => r.id));
}

export async function notifyGroupDevices(groupId: string) {
  const rows = await query<{ id: string }>('SELECT id FROM devices WHERE group_id = $1', [groupId]);
  deviceHub.notify(rows.map((r) => r.id));
}
