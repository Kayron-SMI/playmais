import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  KeyRound,
  ListVideo,
  MemoryStick,
  MonitorSmartphone,
  Plus,
  Search,
  Server,
  ShieldCheck,
  Trash2,
  Unlink,
  Zap,
} from 'lucide-react';
import { del, get, patch, post } from '../api';
import { useIsAdmin } from '../auth';
import { COMMAND_STATUS, COMMANDS, commandLabel } from '../commands';
import { Empty, Meter, Modal, PageHeader, Spinner, useConfirm, usePolling, useToast } from '../components/ui';
import { bytes, dateTime, pct, relative, uptime } from '../format';
import type { Device, Group, Playlist } from '../types';

function StatusDot({ d }: { d: Device }) {
  if (d.status === 'pending') return <span className="status status-pending">Pendente</span>;
  return d.online ? (
    <span className="status status-online" title={d.realtime ? 'Conectado em tempo real' : 'Online'}>
      Online{d.realtime && <Zap size={11} />}
    </span>
  ) : (
    <span className="status status-offline">Offline</span>
  );
}

function playerLabel(d: Device) {
  if (!d.online) return '—';
  switch (d.playerState) {
    case 'playing':
      return d.currentVideoTitle ?? 'Reproduzindo';
    case 'buffering':
      return 'Carregando…';
    case 'downloading':
      return 'Baixando conteúdo…';
    case 'idle':
      return 'Sem conteúdo';
    case 'error':
      return 'Erro na reprodução';
    default:
      return d.playerState ?? '—';
  }
}

function effectivePlaylist(d: Device) {
  if (d.playlistName) return { name: d.playlistName, source: 'Individual' };
  if (d.groupPlaylistName) return { name: d.groupPlaylistName, source: `via ${d.groupName}` };
  return null;
}

function kioskNote(d: Device) {
  if (d.kioskActive === null) return 'Atualize o app deste aparelho para usar esta opção.';
  if (d.kioskActive !== d.kioskEnabled) {
    return d.online ? 'Aplicando no aparelho…' : 'Será aplicado quando o aparelho voltar a ficar online.';
  }
  if (!d.kioskEnabled) return 'HOME, VOLTAR e as configurações do Android estão liberados.';
  return d.isDeviceOwner
    ? 'Tela presa no Play+ (Device Owner).'
    : 'Bloqueio parcial: sem Device Owner, o botão HOME ainda funciona.';
}

function syncLabel(d: Device) {
  const p = d.syncProgress;
  if (!p || !p.total || p.done === p.total) return null;
  const pc = p.totalBytes ? ((p.bytes ?? 0) / p.totalBytes) * 100 : ((p.done ?? 0) / p.total) * 100;
  return `Sincronizando ${p.done}/${p.total} (${pc.toFixed(0)}%)`;
}

export function DevicesPage() {
  const isAdmin = useIsAdmin();
  const toast = useToast();
  const confirm = useConfirm();
  const [params, setParams] = useSearchParams();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [groups, setGroups] = useState<Group[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'all' | 'online' | 'offline'>('all');
  const [groupFilter, setGroupFilter] = useState('');
  const [claimOpen, setClaimOpen] = useState(false);
  const openId = params.get('d');

  const load = () => get<Device[]>('/api/devices').then(setDevices).catch(() => undefined);
  usePolling(load, 5000);
  useEffect(() => {
    get<Group[]>('/api/groups').then(setGroups).catch(() => undefined);
    get<Playlist[]>('/api/playlists').then(setPlaylists).catch(() => undefined);
  }, []);

  const pending = devices?.filter((d) => d.status === 'pending') ?? [];
  const approved = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (devices ?? [])
      .filter((d) => d.status === 'approved')
      .filter((d) => (filter === 'online' ? d.online : filter === 'offline' ? !d.online : true))
      .filter((d) => (groupFilter ? (groupFilter === 'none' ? !d.groupId : d.groupId === groupFilter) : true))
      .filter(
        (d) =>
          !term ||
          [d.name, d.mac, d.ip, d.localIp, d.model, d.groupName].some((v) => v?.toLowerCase().includes(term)),
      );
  }, [devices, q, filter, groupFilter]);

  async function approve(d: Device) {
    try {
      await post(`/api/devices/${d.id}/approve`, {});
      toast.success(`${d.name} aprovado`);
      load();
      setParams({ d: d.id });
    } catch (err) {
      toast.error(err);
    }
  }
  async function reject(d: Device) {
    if (!(await confirm({ title: 'Recusar dispositivo', message: `Remover "${d.name}" da lista de pendentes?`, danger: true, confirmText: 'Recusar' })))
      return;
    try {
      await del(`/api/devices/${d.id}`);
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  if (!devices) return <Spinner label="Carregando dispositivos…" />;
  const online = devices.filter((d) => d.status === 'approved' && d.online).length;

  return (
    <div className="page">
      <PageHeader
        title="Dispositivos"
        subtitle={`${online} online de ${devices.filter((d) => d.status === 'approved').length} · atualiza a cada 5 s`}
        actions={
          isAdmin && (
            <button className="btn btn-primary" onClick={() => setClaimOpen(true)}>
              <Plus size={16} /> Adicionar por código
            </button>
          )
        }
      />

      {pending.length > 0 && (
        <div className="card card-pending">
          <h3 className="card-title">
            <KeyRound size={16} /> Aguardando aprovação ({pending.length})
          </h3>
          <p className="muted small">
            Estes aparelhos instalaram o app e estão mostrando um código na tela. Confira o código antes de aprovar.
          </p>
          <div className="pending-grid">
            {pending.map((d) => (
              <div key={d.id} className="pending-item">
                <div className="pairing-code" title="Código exibido na tela do aparelho">
                  {d.pairingCode}
                </div>
                <div className="pending-info">
                  <strong className="ellipsis" title={d.name}>
                    {[d.manufacturer, d.model].filter(Boolean).join(' ') || 'Aparelho'}
                  </strong>
                  <div className="pending-meta">
                    <span>
                      <em>IP</em> {d.localIp || d.ip || '—'}
                    </span>
                    <span>
                      <em>MAC</em> {d.mac ?? '—'}
                    </span>
                    <span>
                      <em>Visto</em> {relative(d.lastSeenAt)}
                    </span>
                  </div>
                </div>
                {isAdmin && (
                  <div className="pending-actions">
                    <button className="btn btn-ghost btn-sm" onClick={() => reject(d)}>
                      Recusar
                    </button>
                    <button className="btn btn-primary btn-sm" onClick={() => approve(d)}>
                      <CheckCircle2 size={14} /> Aprovar
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="toolbar">
        <div className="search">
          <Search size={16} />
          <input placeholder="Buscar por nome, MAC, IP, modelo…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="segmented">
          {(['all', 'online', 'offline'] as const).map((f) => (
            <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
              {f === 'all' ? 'Todos' : f === 'online' ? 'Online' : 'Offline'}
            </button>
          ))}
        </div>
        <select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} aria-label="Filtrar por grupo">
          <option value="">Todos os grupos</option>
          <option value="none">Sem grupo</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
      </div>

      {approved.length === 0 ? (
        <Empty icon={<MonitorSmartphone size={32} />} title="Nenhum dispositivo encontrado">
          Instale o app Play+ no TV Box. Ele mostrará um código de pareamento — use <strong>Adicionar por código</strong>.
        </Empty>
      ) : (
        <div className="table-wrap">
          <table className="table table-click table-devices">
            <thead>
              <tr>
                <th>Status</th>
                <th>Dispositivo</th>
                <th>Conteúdo</th>
                <th>RAM</th>
                <th>CPU</th>
                <th className="col-storage">Armazenamento</th>
                <th>Rede</th>
              </tr>
            </thead>
            <tbody>
              {approved.map((d) => {
                const pl = effectivePlaylist(d);
                const sync = syncLabel(d);
                const model = [d.manufacturer, d.model].filter(Boolean).join(' ');
                return (
                  <tr key={d.id} onClick={() => setParams({ d: d.id })} className={!d.online ? 'row-dim' : ''}>
                    <td>
                      <StatusDot d={d} />
                      <div className="muted small nowrap" title={`Último contato: ${dateTime(d.lastSeenAt)}`}>
                        {relative(d.lastSeenAt)}
                      </div>
                    </td>
                    <td className="cell-device">
                      <div className="strong ellipsis" title={d.name}>
                        {d.name}
                      </div>
                      <div className="cell-sub">
                        {model && (
                          <span className="muted small ellipsis" title={model}>
                            {model}
                          </span>
                        )}
                        {d.groupName && (
                          <span className="chip" title={`Grupo: ${d.groupName}`}>
                            {d.groupName}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="cell-content">
                      {pl ? (
                        <div className="ellipsis" title={`${pl.name} (${pl.source})`}>
                          {pl.name} <span className="muted small">· {pl.source}</span>
                        </div>
                      ) : (
                        <div className="muted">Sem playlist</div>
                      )}
                      {sync && d.online ? (
                        <div className="small text-accent ellipsis">{sync}</div>
                      ) : (
                        <div className="small muted ellipsis" title={playerLabel(d)}>
                          {playerLabel(d)}
                        </div>
                      )}
                      {d.lastError && d.online && (
                        <div className="small text-danger ellipsis" title={d.lastError}>
                          {d.lastError}
                        </div>
                      )}
                    </td>
                    <td className="meter-cell">
                      <Meter value={d.ramUsed} max={d.ramTotal ?? 0} warn={80} crit={92} label={d.ramTotal ? `${bytes(d.ramUsed)} / ${bytes(d.ramTotal)}` : undefined} />
                    </td>
                    <td className="meter-cell">
                      <Meter
                        value={d.cpuUsage}
                        warn={80}
                        crit={95}
                        label={`${pct(d.cpuUsage)}${d.cpuTemp != null ? ` · ${d.cpuTemp.toFixed(0)} °C` : ''}`}
                      />
                    </td>
                    <td className="meter-cell col-storage">
                      <Meter
                        value={d.storageTotal != null && d.storageFree != null ? d.storageTotal - d.storageFree : null}
                        max={d.storageTotal ?? 0}
                        warn={85}
                        crit={95}
                        label={`${bytes(d.storageFree)} livres`}
                      />
                    </td>
                    <td className="small nowrap">
                      <div className="mono">{d.mac ?? '—'}</div>
                      <div className="muted mono">{d.localIp ?? d.ip ?? '—'}</div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {claimOpen && (
        <ClaimModal
          groups={groups}
          playlists={playlists}
          onClose={() => setClaimOpen(false)}
          onDone={(id) => {
            setClaimOpen(false);
            load();
            setParams({ d: id });
          }}
        />
      )}
      {openId && (
        <DeviceModal
          id={openId}
          groups={groups}
          playlists={playlists}
          onClose={() => setParams({})}
          onChanged={load}
        />
      )}
    </div>
  );
}

function ClaimModal({
  groups,
  playlists,
  onClose,
  onDone,
}: {
  groups: Group[];
  playlists: Playlist[];
  onClose: () => void;
  onDone: (id: string) => void;
}) {
  const toast = useToast();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [groupId, setGroupId] = useState('');
  const [playlistId, setPlaylistId] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const d = await post<Device>('/api/devices/claim', {
        code: code.trim().toUpperCase(),
        name: name.trim() || undefined,
        groupId: groupId || undefined,
        playlistId: playlistId || undefined,
      });
      toast.success(`${d.name} adicionado`);
      onDone(d.id);
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Adicionar dispositivo"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn-primary" form="claim-form" disabled={busy || code.trim().length !== 6}>
            Adicionar
          </button>
        </>
      }
    >
      <form id="claim-form" onSubmit={submit} className="stack">
        <p className="muted small">Digite o código de 6 caracteres que aparece na tela do TV Box.</p>
        <label className="field">
          <span>Código de pareamento</span>
          <input
            className="code-input"
            value={code}
            maxLength={6}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
            placeholder="ABC234"
            required
          />
        </label>
        <label className="field">
          <span>Nome (opcional)</span>
          <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Ex.: TV Recepção — Loja Centro" />
        </label>
        <div className="grid-2 gap-s">
          <label className="field">
            <span>Grupo</span>
            <select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
              <option value="">Nenhum</option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Playlist individual</span>
            <select value={playlistId} onChange={(e) => setPlaylistId(e.target.value)}>
              <option value="">Usar a do grupo</option>
              {playlists.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </form>
    </Modal>
  );
}

function DeviceModal({
  id,
  groups,
  playlists,
  onClose,
  onChanged,
}: {
  id: string;
  groups: Group[];
  playlists: Playlist[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const isAdmin = useIsAdmin();
  const toast = useToast();
  const confirm = useConfirm();
  const [d, setD] = useState<Device | null>(null);
  const [name, setName] = useState('');
  const [volume, setVolume] = useState(100);
  const [serverUrl, setServerUrl] = useState('');
  const [editingName, setEditingName] = useState(false);

  const load = () =>
    get<Device>(`/api/devices/${id}`)
      .then((x) => {
        setD(x);
        if (!editingName) setName(x.name);
      })
      .catch((err) => {
        toast.error(err);
        onClose();
      });
  usePolling(load, 5000, [id]);
  useEffect(() => {
    if (d) setVolume(d.volume);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.id]);

  async function save(body: Record<string, unknown>, msg = 'Salvo') {
    try {
      const x = await patch<Device>(`/api/devices/${id}`, body);
      setD((old) => ({ ...x, commands: old?.commands }));
      toast.success(msg);
      onChanged();
    } catch (err) {
      toast.error(err);
    }
  }

  async function command(type: string, payload?: Record<string, unknown>) {
    const c = COMMANDS.find((x) => x.type === type);
    if (c?.confirm && !(await confirm({ title: c.label, message: c.confirm, danger: c.danger }))) return;
    try {
      await post(`/api/devices/${id}/commands`, { type, payload });
      toast.info(d?.online ? 'Comando enviado' : 'Comando agendado: será executado quando o aparelho voltar a ficar online');
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  async function toggleKiosk() {
    if (!d) return;
    const enable = !d.kioskEnabled;
    if (
      !enable &&
      !(await confirm({
        title: 'Desativar modo quiosque',
        message:
          'O aparelho deixa de ficar preso no Play+: HOME, VOLTAR e as configurações do Android passam a funcionar. Você pode ativar de novo a qualquer momento por aqui.',
        confirmText: 'Desativar',
      }))
    )
      return;
    await save({ kioskEnabled: enable }, enable ? 'Modo quiosque ativado' : 'Modo quiosque desativado');
  }

  async function remove() {
    if (
      !(await confirm({
        title: 'Remover dispositivo',
        message: 'O aparelho será desvinculado e voltará a exibir um código de pareamento. Deseja continuar?',
        danger: true,
        confirmText: 'Remover',
      }))
    )
      return;
    try {
      await del(`/api/devices/${id}`);
      toast.success('Dispositivo removido');
      onChanged();
      onClose();
    } catch (err) {
      toast.error(err);
    }
  }

  if (!d)
    return (
      <Modal title="Dispositivo" onClose={onClose} wide className="modal-device">
        <Spinner />
      </Modal>
    );

  const pl = effectivePlaylist(d);
  const sync = syncLabel(d);
  const storageUsed = d.storageTotal != null && d.storageFree != null ? d.storageTotal - d.storageFree : null;

  return (
    <Modal
      wide
      className="modal-device"
      title={
        <span className="row gap-s">
          <StatusDot d={d} /> {d.name}
        </span>
      }
      onClose={onClose}
      footer={
        isAdmin ? (
          <div className="danger-zone">
            <button className="btn btn-ghost btn-sm" onClick={() => void command('unpair')}>
              <Unlink size={14} /> Desvincular aparelho
            </button>
            <button className="btn btn-danger btn-sm" onClick={() => void remove()}>
              <Trash2 size={14} /> Remover dispositivo
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="device-detail">
        <section className="dd-card dd-ident">
          <h4>
            <MonitorSmartphone size={15} /> Identificação
          </h4>
          <form
            className="row gap-xs"
            onSubmit={(e) => {
              e.preventDefault();
              setEditingName(false);
              if (name.trim() && name.trim() !== d.name) void save({ name: name.trim() }, 'Nome alterado');
            }}
          >
            <input
              value={name}
              maxLength={120}
              onFocus={() => setEditingName(true)}
              onChange={(e) => setName(e.target.value)}
              aria-label="Nome do dispositivo"
              className="grow"
            />
            <button className="btn btn-sm" disabled={!name.trim() || name.trim() === d.name}>
              Renomear
            </button>
          </form>
          <dl className="kv">
            <dt>MAC</dt>
            <dd className="mono">{d.mac ?? 'indisponível'}</dd>
            <dt>IP local</dt>
            <dd className="mono">{d.localIp ?? '—'}</dd>
            <dt>IP público</dt>
            <dd className="mono">{d.ip ?? '—'}</dd>
            <dt>Modelo</dt>
            <dd>{[d.manufacturer, d.model].filter(Boolean).join(' ') || '—'}</dd>
            <dt>Android</dt>
            <dd>
              {d.androidVersion ?? '—'} {d.sdkInt ? `(API ${d.sdkInt})` : ''}
            </dd>
            <dt>App</dt>
            <dd>
              {d.appVersionName ?? '—'} {d.appVersionCode ? `(${d.appVersionCode})` : ''}
            </dd>
            <dt>Tela</dt>
            <dd>{d.screen ?? '—'}</dd>
            <dt>Rede</dt>
            <dd>{d.network ?? '—'}</dd>
            <dt>Ligado há</dt>
            <dd>{uptime(d.uptimeSec)}</dd>
            <dt>Último contato</dt>
            <dd>{dateTime(d.lastSeenAt)}</dd>
          </dl>
          <div className="dd-sub">
            <div className="kiosk-row">
              <span className="dd-sub-title">Modo quiosque</span>
              {isAdmin && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={d.kioskEnabled}
                  aria-label="Modo quiosque"
                  className="switch"
                  onClick={() => void toggleKiosk()}
                />
              )}
              <span className={d.kioskEnabled ? 'text-ok row gap-xs' : 'muted'}>
                {d.kioskEnabled && <ShieldCheck size={14} />}
                {d.kioskEnabled ? 'Ativado' : 'Desativado'}
              </span>
            </div>
            <div className="muted small">{kioskNote(d)}</div>
          </div>
        </section>

        <div className="dd-col">
          <section className="dd-card">
            <h4>
              <ListVideo size={15} /> Conteúdo
            </h4>
            <div className="grid-2 gap-s">
              <label className="field">
                <span>Grupo</span>
                <select value={d.groupId ?? ''} onChange={(e) => void save({ groupId: e.target.value || null }, 'Grupo alterado')}>
                  <option value="">Nenhum</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Playlist individual</span>
                <select
                  value={d.playlistId ?? ''}
                  onChange={(e) => void save({ playlistId: e.target.value || null }, 'Playlist alterada')}
                  title="A playlist individual tem prioridade sobre a do grupo."
                >
                  <option value="">{d.groupPlaylistName ? `Do grupo (${d.groupPlaylistName})` : 'Usar a do grupo'}</option>
                  {playlists.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="info-box">
              <div className="ellipsis">
                Em play: <strong>{pl ? pl.name : 'nenhuma playlist'}</strong> {pl && <span className="muted">({pl.source})</span>}
              </div>
              <div className="ellipsis">
                Agora: <strong>{playerLabel(d)}</strong>
              </div>
              {sync && <div className="text-accent">{sync}</div>}
              {d.lastError && <div className="text-danger">Último erro: {d.lastError}</div>}
            </div>
            <label className="field">
              <span>Volume: {volume}%</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={volume}
                onChange={(e) => setVolume(Number(e.target.value))}
                onMouseUp={() => volume !== d.volume && void save({ volume }, 'Volume alterado')}
                onKeyUp={() => volume !== d.volume && void save({ volume }, 'Volume alterado')}
                onTouchEnd={() => volume !== d.volume && void save({ volume }, 'Volume alterado')}
              />
            </label>
          </section>

          <section className="dd-card">
            <h4>
              <Cpu size={15} /> Hardware
            </h4>
            <div className="hw">
              <div className="hw-row">
                <MemoryStick size={16} />
                <span>RAM</span>
                <Meter value={d.ramUsed} max={d.ramTotal ?? 0} warn={80} crit={92} label={d.ramTotal ? `${bytes(d.ramUsed)} de ${bytes(d.ramTotal)}` : undefined} />
              </div>
              <div className="hw-row">
                <Cpu size={16} />
                <span>CPU</span>
                <Meter
                  value={d.cpuUsage}
                  warn={80}
                  crit={95}
                  label={`${pct(d.cpuUsage)}${d.cpuCores ? ` · ${d.cpuCores} núcleos` : ''}${d.cpuSource === 'app' ? ' (só o app)' : ''}`}
                />
              </div>
              <div className="hw-row">
                <span className="hw-temp">°C</span>
                <span>Temp.</span>
                <Meter value={d.cpuTemp} max={100} warn={70} crit={80} label={d.cpuTemp != null ? `${d.cpuTemp.toFixed(0)} °C` : 'indisponível'} />
              </div>
              <div className="hw-row">
                <HardDrive size={16} />
                <span>Disco</span>
                <Meter value={storageUsed} max={d.storageTotal ?? 0} warn={85} crit={95} label={`${bytes(d.storageFree)} livres de ${bytes(d.storageTotal)}`} />
              </div>
              <div className="muted small">Vídeos em cache: {bytes(d.cacheBytes)}</div>
            </div>
          </section>
        </div>

        <section className="dd-card">
          <h4>
            <Zap size={15} /> Comandos
          </h4>
          <div className="cmd-grid">
            {COMMANDS.filter((c) => !c.hidden && (!c.admin || isAdmin)).map((c) => (
              <button
                key={c.type}
                className="btn btn-sm"
                onClick={() => void command(c.type)}
                disabled={c.needsOwner && !d.isDeviceOwner}
                title={c.needsOwner && !d.isDeviceOwner ? 'Requer o app configurado como Device Owner' : undefined}
              >
                <c.icon size={14} /> {c.label}
              </button>
            ))}
          </div>
          {isAdmin && (
            <form
              className="dd-sub"
              onSubmit={async (e) => {
                e.preventDefault();
                if (
                  await confirm({
                    title: 'Migrar para outro servidor',
                    message: `O aparelho passará a se conectar em ${serverUrl}. Confirme que o endereço está correto, senão ele ficará inacessível.`,
                    danger: true,
                  })
                ) {
                  await command('set_server_url', { url: serverUrl.trim() });
                  setServerUrl('');
                }
              }}
            >
              <span className="dd-sub-title">
                <Server size={13} /> Migrar para outro servidor
              </span>
              <div className="row gap-xs">
                <input
                  className="grow"
                  placeholder="https://novo-servidor.com.br"
                  value={serverUrl}
                  onChange={(e) => setServerUrl(e.target.value)}
                  type="url"
                />
                <button className="btn btn-sm" disabled={!serverUrl.trim()}>
                  Migrar
                </button>
              </div>
            </form>
          )}
          <div className="dd-sub dd-history">
            <span className="dd-sub-title">Últimos comandos</span>
            {d.commands && d.commands.length > 0 ? (
              <table className="table table-compact">
                <tbody>
                  {d.commands.slice(0, 4).map((c) => (
                    <tr key={c.id}>
                      <td className="ellipsis">{commandLabel(c.type)}</td>
                      <td>
                        <span
                          className={`badge ${c.status === 'done' ? 'badge-ok' : c.status === 'failed' ? 'badge-crit' : ''}`}
                          title={c.result ?? undefined}
                        >
                          {COMMAND_STATUS[c.status] ?? c.status}
                        </span>
                        {c.status === 'failed' && c.result && (
                          <div className="muted small ellipsis" title={c.result}>
                            {c.result}
                          </div>
                        )}
                      </td>
                      <td className="muted small nowrap">{relative(c.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="muted small">Nenhum comando enviado ainda.</div>
            )}
          </div>
        </section>
      </div>
    </Modal>
  );
}
