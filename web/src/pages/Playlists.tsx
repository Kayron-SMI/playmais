import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Copy, ListVideo, Play, Plus, Trash2 } from 'lucide-react';
import { del, get, post } from '../api';
import { Empty, Modal, PageHeader, Spinner, useConfirm, useToast } from '../components/ui';
import { bytes, duration, relative } from '../format';
import type { Device, Group, Playlist } from '../types';

export function PlaylistsPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [list, setList] = useState<Playlist[] | null>(null);
  const [assigning, setAssigning] = useState<Playlist | null>(null);

  const load = () => get<Playlist[]>('/api/playlists').then(setList).catch((e) => toast.error(e));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function duplicate(p: Playlist) {
    try {
      const n = await post<Playlist>(`/api/playlists/${p.id}/duplicate`);
      toast.success('Playlist duplicada');
      navigate(`/playlists/${n.id}`);
    } catch (err) {
      toast.error(err);
    }
  }

  async function remove(p: Playlist) {
    const inUse = p.groupCount + p.deviceCount;
    if (
      !(await confirm({
        title: 'Excluir playlist',
        message: inUse
          ? `"${p.name}" está em play em ${p.groupCount} grupo(s) e ${p.deviceCount} dispositivo(s). Eles ficarão sem conteúdo. Excluir mesmo assim?`
          : `Excluir "${p.name}"? Os vídeos não serão apagados.`,
        danger: true,
        confirmText: 'Excluir',
      }))
    )
      return;
    try {
      await del(`/api/playlists/${p.id}`);
      toast.success('Playlist excluída');
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  if (!list) return <Spinner />;

  return (
    <div className="page">
      <PageHeader
        title="Playlists"
        subtitle="Monte a sequência de vídeos e coloque em play para grupos ou dispositivos."
        actions={
          <Link to="/playlists/nova" className="btn btn-primary">
            <Plus size={16} /> Nova playlist
          </Link>
        }
      />
      {list.length === 0 ? (
        <Empty icon={<ListVideo size={32} />} title="Nenhuma playlist">
          Envie vídeos e crie sua primeira playlist.
        </Empty>
      ) : (
        <div className="cards">
          {list.map((p) => (
            <div key={p.id} className="card playlist-card">
              <Link to={`/playlists/${p.id}`} className="playlist-cover">
                {p.coverVideoId ? (
                  <img src={`/api/videos/${p.coverVideoId}/thumbnail`} alt="" loading="lazy" onError={(e) => (e.currentTarget.style.display = 'none')} />
                ) : (
                  <ListVideo size={36} />
                )}
                <span className="cover-badge">{p.itemCount} vídeo(s)</span>
              </Link>
              <div className="playlist-body">
                <Link to={`/playlists/${p.id}`} className="playlist-name">
                  {p.name}
                </Link>
                <div className="muted small">
                  {duration(p.totalDuration)} · {bytes(p.totalBytes)} · editada {relative(p.updatedAt)}
                </div>
                <div className="small" style={{ marginTop: 6 }}>
                  {p.groupCount + p.deviceCount > 0 ? (
                    <span className="badge badge-ok">
                      <Play size={11} /> Em play: {p.groupCount} grupo(s), {p.deviceCount} aparelho(s)
                    </span>
                  ) : (
                    <span className="badge">Fora do ar</span>
                  )}
                </div>
              </div>
              <div className="playlist-actions">
                <button className="btn btn-primary btn-sm" onClick={() => setAssigning(p)} disabled={p.itemCount === 0}>
                  <Play size={14} /> Colocar em play
                </button>
                <button className="icon-btn" onClick={() => void duplicate(p)} title="Duplicar" aria-label="Duplicar">
                  <Copy size={16} />
                </button>
                <button className="icon-btn" onClick={() => void remove(p)} title="Excluir" aria-label="Excluir">
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      {assigning && (
        <AssignModal
          playlist={assigning}
          onClose={() => setAssigning(null)}
          onDone={() => {
            setAssigning(null);
            load();
          }}
        />
      )}
    </div>
  );
}

export function AssignModal({ playlist, onClose, onDone }: { playlist: { id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [groups, setGroups] = useState<Group[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [gSel, setGSel] = useState<Set<string>>(new Set());
  const [dSel, setDSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get<Group[]>('/api/groups').then((gs) => {
      setGroups(gs);
      setGSel(new Set(gs.filter((g) => g.playlistId === playlist.id).map((g) => g.id)));
    });
    get<Device[]>('/api/devices').then((ds) => {
      const approved = ds.filter((d) => d.status === 'approved');
      setDevices(approved);
      setDSel(new Set(approved.filter((d) => d.playlistId === playlist.id).map((d) => d.id)));
    });
  }, [playlist.id]);

  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const n = new Set(set);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setter(n);
  };

  async function submit() {
    setBusy(true);
    try {
      const newGroups = [...gSel].filter((id) => groups.find((g) => g.id === id)?.playlistId !== playlist.id);
      const newDevices = [...dSel].filter((id) => devices.find((d) => d.id === id)?.playlistId !== playlist.id);
      const r = await post<{ affectedDevices: number }>(`/api/playlists/${playlist.id}/assign`, { groupIds: newGroups, deviceIds: newDevices });
      toast.success(`"${playlist.name}" em play · ${r.affectedDevices} aparelho(s) atualizando`);
      onDone();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={`Colocar "${playlist.name}" em play`}
      onClose={onClose}
      wide
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy}>
            <Play size={14} /> Aplicar
          </button>
        </>
      }
    >
      <p className="muted small">
        A playlist individual de um dispositivo tem prioridade sobre a do grupo. Os aparelhos baixam os vídeos novos e trocam a programação
        assim que tudo estiver pronto, sem tela preta.
      </p>
      <div className="grid-2 gap-s">
        <div className="field">
          <span>Grupos</span>
          <div className="check-list">
            {groups.length === 0 && <div className="muted small">Nenhum grupo.</div>}
            {groups.map((g) => (
              <label key={g.id} className="check-item">
                <input type="checkbox" checked={gSel.has(g.id)} disabled={g.playlistId === playlist.id} onChange={() => toggle(gSel, setGSel, g.id)} />
                <span className="grow">{g.name}</span>
                <span className="muted small">{g.playlistId === playlist.id ? 'já em play' : g.playlistName ?? 'sem playlist'}</span>
              </label>
            ))}
          </div>
        </div>
        <div className="field">
          <span>Dispositivos (individual)</span>
          <div className="check-list">
            {devices.length === 0 && <div className="muted small">Nenhum dispositivo aprovado.</div>}
            {devices.map((d) => (
              <label key={d.id} className="check-item">
                <input type="checkbox" checked={dSel.has(d.id)} disabled={d.playlistId === playlist.id} onChange={() => toggle(dSel, setDSel, d.id)} />
                <span className={`dot ${d.online ? 'dot-on' : 'dot-off'}`} aria-label={d.online ? 'online' : 'offline'} />
                <span className="grow">{d.name}</span>
                <span className="muted small">{d.playlistId === playlist.id ? 'já em play' : d.playlistName ?? (d.groupName ? `grupo ${d.groupName}` : '')}</span>
              </label>
            ))}
          </div>
        </div>
      </div>
    </Modal>
  );
}
