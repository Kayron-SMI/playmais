import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, Boxes, Film, HardDrive, ListVideo, MonitorSmartphone, Thermometer, WifiOff } from 'lucide-react';
import { get } from '../api';
import { bytes, duration, relative } from '../format';
import { Meter, PageHeader, Spinner, usePolling } from '../components/ui';

interface Dash {
  devices: { total: number; pending: number; online: number };
  videos: { ready: number; processing: number; failed: number; bytes: number; seconds: number };
  playlists: number;
  groups: number;
  disk: { total: number; free: number } | null;
  queue: number;
  realtimeConnections: number;
  attention: {
    id: string;
    name: string;
    lastSeenAt: string | null;
    lastError: string | null;
    storageFree: number | null;
    cpuTemp: number | null;
    online: boolean;
  }[];
  recent: { id: number; userName: string | null; action: string; createdAt: string }[];
}

const ACTIONS: Record<string, string> = {
  'auth.login': 'entrou no painel',
  'auth.locked': 'conta bloqueada por tentativas',
  'auth.password_changed': 'alterou a senha',
  'video.upload': 'enviou um vídeo',
  'video.update': 'editou um vídeo',
  'video.delete': 'excluiu um vídeo',
  'playlist.create': 'criou uma playlist',
  'playlist.update': 'editou uma playlist',
  'playlist.assign': 'colocou uma playlist em play',
  'playlist.duplicate': 'duplicou uma playlist',
  'playlist.delete': 'excluiu uma playlist',
  'group.create': 'criou um grupo',
  'group.update': 'editou um grupo',
  'group.delete': 'excluiu um grupo',
  'device.approve': 'aprovou um dispositivo',
  'device.update': 'editou um dispositivo',
  'device.command': 'enviou um comando',
  'device.delete': 'removeu um dispositivo',
  'user.create': 'criou um usuário',
  'user.update': 'editou um usuário',
  'user.delete': 'excluiu um usuário',
  'user.password_reset': 'redefiniu uma senha',
  'app_release.create': 'publicou versão do app',
  'app_release.delete': 'removeu versão do app',
};
export const actionLabel = (a: string) => ACTIONS[a] ?? a;

export function DashboardPage() {
  const [d, setD] = useState<Dash | null>(null);
  usePolling(() => {
    get<Dash>('/api/dashboard').then(setD).catch(() => undefined);
  }, 10000);

  if (!d) return <Spinner label="Carregando…" />;
  const offline = d.devices.total - d.devices.online;
  const diskUsed = d.disk ? d.disk.total - d.disk.free : null;

  return (
    <div className="page">
      <PageHeader title="Visão geral" subtitle="Situação da rede de telas em tempo real" />

      <div className="stats">
        <Link to="/dispositivos" className="stat">
          <div className="stat-icon">
            <MonitorSmartphone size={20} />
          </div>
          <div className="stat-label">Dispositivos online</div>
          <div className="stat-value">
            {d.devices.online}
            <small> / {d.devices.total}</small>
          </div>
          <div className="stat-foot">
            {d.devices.total === 0 ? (
              <span className="muted">Nenhum aparelho aprovado</span>
            ) : offline > 0 ? (
              <span className="text-warn row gap-xs">
                <WifiOff size={13} /> {offline} offline
              </span>
            ) : (
              <span className="muted">Todos conectados</span>
            )}
            {d.devices.pending > 0 && <span className="badge badge-warn">{d.devices.pending} aguardando aprovação</span>}
          </div>
        </Link>
        <Link to="/videos" className="stat">
          <div className="stat-icon">
            <Film size={20} />
          </div>
          <div className="stat-label">Vídeos prontos</div>
          <div className="stat-value">{d.videos.ready}</div>
          <div className="stat-foot muted">
            {duration(d.videos.seconds)} de conteúdo · {bytes(d.videos.bytes)}
            {d.videos.processing > 0 && <span className="badge">{d.videos.processing} processando</span>}
          </div>
        </Link>
        <Link to="/playlists" className="stat">
          <div className="stat-icon">
            <ListVideo size={20} />
          </div>
          <div className="stat-label">Playlists</div>
          <div className="stat-value">{d.playlists}</div>
          <div className="stat-foot muted">
            <Boxes size={13} /> {d.groups} grupo(s)
          </div>
        </Link>
        <div className="stat">
          <div className="stat-icon">
            <HardDrive size={20} />
          </div>
          <div className="stat-label">Armazenamento do servidor</div>
          <div className="stat-value">
            {d.disk ? bytes(d.disk.free, 0) : '—'}
            <small> livres</small>
          </div>
          <div className="stat-foot">
            {d.disk && diskUsed != null && (
              <Meter value={diskUsed} max={d.disk.total} warn={80} crit={92} label={`${bytes(diskUsed, 0)} de ${bytes(d.disk.total, 0)}`} />
            )}
          </div>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h3 className="card-title">Precisa de atenção</h3>
          {d.attention.length === 0 ? (
            <p className="muted">Nenhum problema detectado. 🎉</p>
          ) : (
            <ul className="list">
              {d.attention.map((a) => (
                <li key={a.id}>
                  <Link to={`/dispositivos?d=${a.id}`} className="list-main">
                    <strong>{a.name}</strong>
                    <span className="muted small">
                      {!a.online
                        ? `Offline · visto ${relative(a.lastSeenAt)}`
                        : a.lastError
                          ? a.lastError
                          : a.cpuTemp != null && a.cpuTemp >= 80
                            ? `Temperatura alta: ${a.cpuTemp.toFixed(0)} °C`
                            : `Pouco espaço: ${bytes(a.storageFree)} livres`}
                    </span>
                  </Link>
                  {!a.online ? (
                    <span className="badge badge-crit">
                      <WifiOff size={12} /> Offline
                    </span>
                  ) : a.cpuTemp != null && a.cpuTemp >= 80 ? (
                    <span className="badge badge-warn">
                      <Thermometer size={12} /> Quente
                    </span>
                  ) : (
                    <span className="badge badge-warn">
                      <AlertTriangle size={12} /> Atenção
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="card">
          <h3 className="card-title">Atividade recente</h3>
          {d.recent.length === 0 ? (
            <p className="muted">Sem atividade registrada.</p>
          ) : (
            <ul className="list">
              {d.recent.map((r) => (
                <li key={r.id}>
                  <div className="list-main">
                    <span>
                      <strong>{r.userName ?? 'Sistema'}</strong> {actionLabel(r.action)}
                    </span>
                  </div>
                  <span className="muted small">{relative(r.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted small" style={{ marginTop: 12 }}>
            {d.realtimeConnections} aparelho(s) com canal em tempo real · fila de processamento: {d.queue}
          </p>
        </div>
      </div>
    </div>
  );
}
