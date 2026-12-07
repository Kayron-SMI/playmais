import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowDown, ArrowLeft, ArrowUp, Film, GripVertical, Play, Plus, Save, Search, X } from 'lucide-react';
import { get, post, put } from '../api';
import { Empty, Spinner, useToast } from '../components/ui';
import { bytes, duration } from '../format';
import type { PlaylistDetail, Video } from '../types';
import { AssignModal } from './Playlists';

interface Row {
  key: string;
  videoId: string;
  title: string;
  durationSec: number | null;
  sizeBytes: number | null;
  hasThumbnail: boolean;
}

let keySeq = 0;
const rowFrom = (v: { videoId?: string; id?: string; title: string; durationSec: number | null; sizeBytes: number | null; hasThumbnail: boolean }): Row => ({
  key: `r${++keySeq}`,
  videoId: (v.videoId ?? v.id)!,
  title: v.title,
  durationSec: v.durationSec,
  sizeBytes: v.sizeBytes,
  hasThumbnail: v.hasThumbnail,
});

export function PlaylistEditorPage() {
  const { id } = useParams();
  const isNew = id === 'nova';
  const navigate = useNavigate();
  const toast = useToast();
  const [loaded, setLoaded] = useState(isNew);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [library, setLibrary] = useState<Video[]>([]);
  const [q, setQ] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [usage, setUsage] = useState<{ groups: number; devices: number }>({ groups: 0, devices: 0 });

  useEffect(() => {
    get<Video[]>('/api/videos').then((vs) => setLibrary(vs.filter((v) => v.status === 'ready')));
    if (!isNew) {
      get<PlaylistDetail>(`/api/playlists/${id}`)
        .then((p) => {
          setName(p.name);
          setDescription(p.description);
          setRows(p.items.map(rowFrom));
          setUsage({ groups: p.groups.length, devices: p.devices.length });
          setLoaded(true);
        })
        .catch((err) => {
          toast.error(err);
          navigate('/playlists');
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  const change = (fn: (r: Row[]) => Row[]) => {
    setRows(fn);
    setDirty(true);
  };
  const move = (from: number, to: number) =>
    change((r) => {
      if (to < 0 || to >= r.length) return r;
      const n = [...r];
      const [x] = n.splice(from, 1);
      n.splice(to, 0, x);
      return n;
    });

  const total = rows.reduce((s, r) => s + (r.durationSec ?? 0), 0);
  const totalBytes = rows.reduce((s, r) => s + (r.sizeBytes ?? 0), 0);
  const filtered = useMemo(
    () => library.filter((v) => !q || v.title.toLowerCase().includes(q.toLowerCase())),
    [library, q],
  );

  async function save() {
    if (!name.trim()) return toast.error('Dê um nome à playlist');
    setSaving(true);
    try {
      const body = { name: name.trim(), description: description.trim(), items: rows.map((r) => r.videoId) };
      if (isNew) {
        const p = await post<{ id: string }>('/api/playlists', body);
        setDirty(false);
        toast.success('Playlist criada');
        navigate(`/playlists/${p.id}`, { replace: true });
      } else {
        await put(`/api/playlists/${id}`, body);
        setDirty(false);
        toast.success(usage.groups + usage.devices > 0 ? 'Playlist salva — os aparelhos já estão atualizando' : 'Playlist salva');
      }
    } catch (err) {
      toast.error(err);
    } finally {
      setSaving(false);
    }
  }

  if (!loaded) return <Spinner />;

  return (
    <div className="page">
      <div className="editor-head">
        <Link to="/playlists" className="icon-btn" aria-label="Voltar">
          <ArrowLeft size={18} />
        </Link>
        <input
          className="title-input"
          placeholder="Nome da playlist"
          value={name}
          maxLength={120}
          onChange={(e) => {
            setName(e.target.value);
            setDirty(true);
          }}
        />
        <div className="row gap-xs">
          {!isNew && (
            <button className="btn" onClick={() => setAssignOpen(true)} disabled={dirty || rows.length === 0} title={dirty ? 'Salve antes' : ''}>
              <Play size={16} /> Colocar em play
            </button>
          )}
          <button className="btn btn-primary" onClick={() => void save()} disabled={saving || (!dirty && !isNew)}>
            <Save size={16} /> {saving ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      </div>
      <input
        className="desc-input"
        placeholder="Descrição (opcional)"
        value={description}
        maxLength={500}
        onChange={(e) => {
          setDescription(e.target.value);
          setDirty(true);
        }}
      />

      <div className="editor">
        <div className="card editor-items">
          <div className="editor-col-head">
            <h3>Sequência</h3>
            <span className="muted small">
              {rows.length} vídeo(s) · {duration(total)} · {bytes(totalBytes)}
            </span>
          </div>
          {rows.length === 0 ? (
            <Empty icon={<Film size={28} />} title="Playlist vazia">
              Adicione vídeos da biblioteca ao lado. Depois arraste para ordenar.
            </Empty>
          ) : (
            <ol className="seq">
              {rows.map((r, i) => (
                <li
                  key={r.key}
                  draggable
                  onDragStart={() => setDragKey(r.key)}
                  onDragEnd={() => setDragKey(null)}
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!dragKey || dragKey === r.key) return;
                    const from = rows.findIndex((x) => x.key === dragKey);
                    if (from >= 0) move(from, i);
                  }}
                  className={dragKey === r.key ? 'dragging' : ''}
                >
                  <GripVertical size={16} className="grip" />
                  <span className="seq-n">{i + 1}</span>
                  <Thumb videoId={r.videoId} has={r.hasThumbnail} />
                  <div className="grow ellipsis">
                    <div className="ellipsis">{r.title}</div>
                    <div className="muted small">{duration(r.durationSec)}</div>
                  </div>
                  <button className="icon-btn sm" onClick={() => move(i, i - 1)} disabled={i === 0} aria-label="Subir">
                    <ArrowUp size={14} />
                  </button>
                  <button className="icon-btn sm" onClick={() => move(i, i + 1)} disabled={i === rows.length - 1} aria-label="Descer">
                    <ArrowDown size={14} />
                  </button>
                  <button className="icon-btn sm" onClick={() => change((x) => x.filter((y) => y.key !== r.key))} aria-label="Remover">
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="card editor-library">
          <div className="editor-col-head">
            <h3>Biblioteca</h3>
            <Link to="/videos" className="small">
              Enviar vídeos
            </Link>
          </div>
          <div className="search">
            <Search size={16} />
            <input placeholder="Buscar vídeo…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <ul className="lib">
            {filtered.length === 0 && <li className="muted small">Nenhum vídeo pronto.</li>}
            {filtered.map((v) => (
              <li key={v.id}>
                <Thumb videoId={v.id} has={v.hasThumbnail} />
                <div className="grow ellipsis">
                  <div className="ellipsis">{v.title}</div>
                  <div className="muted small">
                    {duration(v.durationSec)} · {v.height ? `${v.height}p` : ''}
                  </div>
                </div>
                <button
                  className="icon-btn"
                  onClick={() => change((x) => [...x, rowFrom(v)])}
                  aria-label={`Adicionar ${v.title}`}
                  disabled={rows.length >= 500}
                >
                  <Plus size={16} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      {assignOpen && !isNew && (
        <AssignModal playlist={{ id: id!, name }} onClose={() => setAssignOpen(false)} onDone={() => setAssignOpen(false)} />
      )}
    </div>
  );
}

function Thumb({ videoId, has }: { videoId: string; has: boolean }) {
  return (
    <div className="thumb-sm">
      {has ? <img src={`/api/videos/${videoId}/thumbnail`} alt="" loading="lazy" /> : <Film size={16} />}
    </div>
  );
}
