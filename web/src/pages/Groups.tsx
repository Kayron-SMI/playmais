import { FormEvent, useEffect, useState } from 'react';
import { Boxes, ListVideo, Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { del, get, patch, post } from '../api';
import { useIsAdmin } from '../auth';
import { COMMANDS, type CommandDef } from '../commands';
import { Empty, Modal, PageHeader, Spinner, useConfirm, useToast } from '../components/ui';
import type { Device, Group, Playlist } from '../types';

export function GroupsPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [editing, setEditing] = useState<Group | 'new' | null>(null);
  const [commanding, setCommanding] = useState<Group | null>(null);

  const load = () => {
    get<Group[]>('/api/groups').then(setGroups).catch((e) => toast.error(e));
    get<Device[]>('/api/devices').then(setDevices).catch(() => undefined);
  };
  useEffect(() => {
    load();
    get<Playlist[]>('/api/playlists').then(setPlaylists).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function setPlaylist(g: Group, playlistId: string) {
    try {
      await patch(`/api/groups/${g.id}`, { playlistId: playlistId || null });
      toast.success(playlistId ? `Playlist em play no grupo ${g.name}` : `Grupo ${g.name} sem playlist`);
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  async function remove(g: Group) {
    if (
      !(await confirm({
        title: 'Excluir grupo',
        message: `Excluir "${g.name}"? Os ${g.deviceCount} dispositivo(s) do grupo ficarão sem grupo (e sem playlist, se não tiverem uma individual).`,
        danger: true,
        confirmText: 'Excluir',
      }))
    )
      return;
    try {
      await del(`/api/groups/${g.id}`);
      toast.success('Grupo excluído');
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  if (!groups) return <Spinner />;

  return (
    <div className="page">
      <PageHeader
        title="Grupos"
        subtitle="Agrupe aparelhos (por loja, setor, andar…) e troque a playlist de todos de uma vez."
        actions={
          <button className="btn btn-primary" onClick={() => setEditing('new')}>
            <Plus size={16} /> Novo grupo
          </button>
        }
      />
      {groups.length === 0 ? (
        <Empty icon={<Boxes size={32} />} title="Nenhum grupo criado">
          Crie grupos para enviar a mesma playlist para vários dispositivos ao mesmo tempo.
        </Empty>
      ) : (
        <div className="cards">
          {groups.map((g) => {
            const online = devices.filter((d) => d.groupId === g.id && d.online).length;
            return (
              <div className="card group-card" key={g.id}>
                <div className="group-head">
                  <div>
                    <h3>{g.name}</h3>
                    {g.description && <p className="muted small">{g.description}</p>}
                  </div>
                  <div className="row gap-xs">
                    <button
                      className="btn btn-sm"
                      onClick={() => setCommanding(g)}
                      disabled={g.deviceCount === 0}
                      title={g.deviceCount === 0 ? 'O grupo não tem aparelhos' : 'Enviar um comando para todos os aparelhos do grupo'}
                    >
                      <Zap size={14} /> Comandos
                    </button>
                    <button className="icon-btn" onClick={() => setEditing(g)} aria-label="Editar">
                      <Pencil size={16} />
                    </button>
                    <button className="icon-btn" onClick={() => void remove(g)} aria-label="Excluir">
                      <Trash2 size={16} />
                    </button>
                  </div>
                </div>
                <label className="field">
                  <span className="row gap-xs">
                    <ListVideo size={14} /> Playlist em play
                  </span>
                  <select value={g.playlistId ?? ''} onChange={(e) => void setPlaylist(g, e.target.value)}>
                    <option value="">— Nenhuma —</option>
                    {playlists.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="group-devices">
                  <div className="muted small">
                    {g.deviceCount} dispositivo(s) · {online} online
                  </div>
                  <div className="chips">
                    {g.devices.slice(0, 8).map((d) => (
                      <span key={d.id} className="chip">
                        {d.name}
                      </span>
                    ))}
                    {g.devices.length > 8 && <span className="chip">+{g.devices.length - 8}</span>}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {commanding && (
        <GroupCommandsModal
          group={commanding}
          online={devices.filter((d) => d.groupId === commanding.id && d.status === 'approved' && d.online).length}
          approved={devices.filter((d) => d.groupId === commanding.id && d.status === 'approved').length}
          onClose={() => setCommanding(null)}
        />
      )}
      {editing && (
        <GroupModal
          group={editing === 'new' ? null : editing}
          playlists={playlists}
          devices={devices.filter((d) => d.status === 'approved')}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function GroupModal({
  group,
  playlists,
  devices,
  onClose,
  onSaved,
}: {
  group: Group | null;
  playlists: Playlist[];
  devices: Device[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(group?.name ?? '');
  const [description, setDescription] = useState(group?.description ?? '');
  const [playlistId, setPlaylistId] = useState(group?.playlistId ?? '');
  const [members, setMembers] = useState<Set<string>>(new Set(group?.devices.map((d) => d.id) ?? []));
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const body = { name, description, playlistId: playlistId || null, deviceIds: [...members] };
    try {
      if (group) await patch(`/api/groups/${group.id}`, body);
      else await post('/api/groups', body);
      toast.success(group ? 'Grupo atualizado' : 'Grupo criado');
      onSaved();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) =>
    setMembers((m) => {
      const n = new Set(m);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const visible = devices.filter((d) => !filter || d.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <Modal
      title={group ? `Editar grupo` : 'Novo grupo'}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn-primary" form="group-form" disabled={busy || !name.trim()}>
            Salvar
          </button>
        </>
      }
    >
      <form id="group-form" onSubmit={submit} className="stack">
        <div className="grid-2 gap-s">
          <label className="field">
            <span>Nome</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
          </label>
          <label className="field">
            <span>Playlist em play</span>
            <select value={playlistId} onChange={(e) => setPlaylistId(e.target.value)}>
              <option value="">— Nenhuma —</option>
              {playlists.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="field">
          <span>Descrição</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} maxLength={500} />
        </label>
        <div className="field">
          <span>
            Dispositivos do grupo ({members.size}) <small className="muted">— um aparelho pertence a um grupo por vez</small>
          </span>
          <input placeholder="Filtrar…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <div className="check-list">
            {visible.length === 0 && <div className="muted small">Nenhum dispositivo aprovado.</div>}
            {visible.map((d) => (
              <label key={d.id} className="check-item">
                <input type="checkbox" checked={members.has(d.id)} onChange={() => toggle(d.id)} />
                <span className={`dot ${d.online ? 'dot-on' : 'dot-off'}`} aria-label={d.online ? 'online' : 'offline'} />
                <span className="grow">{d.name}</span>
                {d.groupName && d.groupId !== group?.id && <span className="muted small">em {d.groupName}</span>}
              </label>
            ))}
          </div>
        </div>
      </form>
    </Modal>
  );
}

function GroupCommandsModal({
  group,
  approved,
  online,
  onClose,
}: {
  group: Group;
  approved: number;
  online: number;
  onClose: () => void;
}) {
  const isAdmin = useIsAdmin();
  const toast = useToast();
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const available = COMMANDS.filter((c) => c.group && (!c.admin || isAdmin));

  async function send(c: CommandDef) {
    const who = `${approved} aparelho(s) do grupo "${group.name}"`;
    const message = (
      <>
        <p>
          O comando <strong>{c.label}</strong> será enviado para {who}.
        </p>
        {c.confirm && <p>{c.confirm}</p>}
        {c.needsOwner && <p className="muted small">Aparelhos sem Device Owner vão recusar este comando.</p>}
        {approved > online && (
          <p className="muted small">{approved - online} offline: executam quando voltarem a ficar online.</p>
        )}
      </>
    );
    if (!(await confirm({ title: `${c.label} — ${group.name}`, message, danger: c.danger, confirmText: 'Enviar' }))) return;
    setBusy(c.type);
    try {
      const r = await post<{ sent: number; online: number }>(`/api/groups/${group.id}/commands`, { type: c.type });
      const offline = r.sent - r.online;
      toast.success(
        `${c.label}: enviado para ${r.sent} aparelho(s)` + (offline > 0 ? ` · ${offline} offline (executam ao voltar)` : ''),
      );
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <Modal title={`Comandos — ${group.name}`} onClose={onClose}>
      <div className="stack">
        <p className="muted small">
          O comando vai para os <strong>{approved}</strong> aparelho(s) aprovados do grupo ({online} online agora). Quem estiver
          offline executa assim que voltar.
        </p>
        {approved === 0 ? (
          <div className="muted">Nenhum aparelho aprovado neste grupo.</div>
        ) : (
          <div className="cmd-grid">
            {available.map((c) => (
              <button key={c.type} className="btn btn-sm" disabled={busy !== null} onClick={() => void send(c)}>
                <c.icon size={14} /> {c.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
