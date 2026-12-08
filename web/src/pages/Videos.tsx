import { DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ChevronRight, Film, Pencil, Play, RefreshCw, Search, Trash2, UploadCloud } from 'lucide-react';
import { del, get, patch, post } from '../api';
import { LogoDraw } from '../components/LogoDraw';
import { useUploads } from '../components/UploadManager';
import { Empty, Modal, PageHeader, Spinner, useConfirm, usePolling, useToast } from '../components/ui';
import { bytes, date, dateTime, duration, monthKey, monthLabel, resolution } from '../format';
import type { Video } from '../types';

const ACCEPT = '.mp4,.m4v,.mov,.mkv,.webm,.avi,.wmv,.flv,.mpg,.mpeg,.ts,.mts,.m2ts,.3gp,video/*';
const titleFrom = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim().slice(0, 200) || 'Vídeo';

export function VideosPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const { enqueue, version } = useUploads();
  const [videos, setVideos] = useState<Video[] | null>(null);
  const [q, setQ] = useState('');
  const [drag, setDrag] = useState(false);
  const [preview, setPreview] = useState<Video | null>(null);
  const [editing, setEditing] = useState<Video | null>(null);
  // Meses que o usuário abriu; todos começam fechados.
  const [openMonths, setOpenMonths] = useState<Set<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);

  const load = () => get<Video[]>('/api/videos').then(setVideos).catch(() => undefined);
  const hasProcessing = videos?.some((v) => v.status === 'processing') ?? false;
  usePolling(load, hasProcessing ? 3000 : 15000, [hasProcessing]);
  useEffect(() => {
    load();
  }, [version]);

  function addFiles(list: FileList | File[]) {
    const files = Array.from(list).filter((f) => f.size > 0);
    if (!files.length) return;
    enqueue(files.map((file) => ({ file, title: titleFrom(file.name) })));
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDrag(false);
    addFiles(e.dataTransfer.files);
  }

  async function remove(v: Video) {
    const ok = await confirm({
      title: 'Excluir vídeo',
      message:
        v.playlistCount > 0 ? (
          <>
            <strong>{v.title}</strong> está em {v.playlistCount} playlist(s) e será removido delas. Os aparelhos deixarão de exibi-lo.
          </>
        ) : (
          <>
            Excluir <strong>{v.title}</strong> permanentemente?
          </>
        ),
      danger: true,
      confirmText: 'Excluir',
    });
    if (!ok) return;
    try {
      await del(`/api/videos/${v.id}`);
      toast.success('Vídeo excluído');
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  async function retry(v: Video) {
    try {
      await post(`/api/videos/${v.id}/retry`);
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  const visible = useMemo(
    () => (videos ?? []).filter((v) => v.status !== 'uploading' && (!q || v.title.toLowerCase().includes(q.toLowerCase()))),
    [videos, q],
  );

  // Agrupa por mês de envio, do mais recente para o mais antigo.
  const months = useMemo(() => {
    const map = new Map<string, Video[]>();
    for (const v of visible) {
      const k = monthKey(v.createdAt);
      const list = map.get(k);
      if (list) list.push(v);
      else map.set(k, [v]);
    }
    return [...map.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([key, list]) => ({
        key,
        videos: [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
        size: list.reduce((t, v) => t + (v.sizeBytes ?? 0), 0),
        processing: list.filter((v) => v.status === 'processing').length,
        failed: list.filter((v) => v.status === 'failed').length,
      }));
  }, [visible]);

  // Com busca ativa, os meses com resultado abrem sozinhos.
  const searching = q.trim() !== '';
  const toggleMonth = (key: string) =>
    setOpenMonths((cur) => {
      const next = new Set(cur);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (!videos) return <Spinner />;

  return (
    <div
      className={`page ${drag ? 'drag-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDrag(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDrag(false)}
      onDrop={onDrop}
    >
      <PageHeader
        title="Vídeos"
        subtitle="Os vídeos são otimizados automaticamente para tocar com qualidade e estabilidade nos TV Box."
        actions={
          <button className="btn btn-primary" onClick={() => inputRef.current?.click()}>
            <UploadCloud size={16} /> Enviar vídeos
          </button>
        }
      />
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT}
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files) addFiles(e.target.files);
          e.target.value = '';
        }}
      />

      <div className="dropzone" onClick={() => inputRef.current?.click()} role="button" tabIndex={0}>
        <LogoDraw progress={drag ? 1 : 0.35} size={56} />
        <div>
          <strong>Arraste vídeos para cá</strong> ou clique para escolher
          <div className="muted small">MP4, MOV, MKV, WEBM, AVI… · envio com retomada automática se a conexão cair</div>
        </div>
      </div>

      {videos.length > 0 && (
        <div className="toolbar">
          <div className="search">
            <Search size={16} />
            <input placeholder="Buscar vídeo…" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <span className="muted small">{visible.length} vídeo(s)</span>
        </div>
      )}

      {visible.length === 0 ? (
        <Empty icon={<Film size={32} />} title={videos.length ? 'Nada encontrado' : 'Nenhum vídeo ainda'}>
          {videos.length ? 'Tente outro termo de busca.' : 'Envie o primeiro vídeo para começar a montar playlists.'}
        </Empty>
      ) : (
        <div className="month-list">
          {months.map((m) => {
            const open = searching || openMonths.has(m.key);
            return (
              <section key={m.key} className={`month-group ${open ? 'open' : ''}`}>
                <button
                  type="button"
                  className="month-head"
                  aria-expanded={open}
                  onClick={() => toggleMonth(m.key)}
                  disabled={searching}
                  title={searching ? 'Aberto porque há uma busca ativa' : undefined}
                >
                  <ChevronRight size={18} className="month-chevron" />
                  <span className="month-title">{monthLabel(m.key)}</span>
                  <span className="muted small">
                    {m.videos.length} vídeo(s) · {bytes(m.size)}
                  </span>
                  {m.processing > 0 && <span className="badge">{m.processing} processando</span>}
                  {m.failed > 0 && <span className="badge badge-crit">{m.failed} com falha</span>}
                </button>
                {open && (
                  <div className="video-grid">
                    {m.videos.map((v) => (
                      <VideoCard
                        key={v.id}
                        v={v}
                        onPreview={() => setPreview(v)}
                        onEdit={() => setEditing(v)}
                        onRetry={() => void retry(v)}
                        onRemove={() => void remove(v)}
                      />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {preview && (
        <Modal title={preview.title} onClose={() => setPreview(null)} wide>
          <video className="preview-video" src={`/api/videos/${preview.id}/file`} controls autoPlay preload="metadata" />
          <p className="muted small">
            {resolution(preview.width, preview.height)} · {duration(preview.durationSec)} · {bytes(preview.sizeBytes)} ·{' '}
            {preview.transcoded ? 'otimizado pelo servidor' : 'arquivo original (já compatível)'} · enviado por {preview.createdByName ?? '—'}
          </p>
        </Modal>
      )}
      {editing && <RenameModal video={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />}
    </div>
  );
}

function RenameModal({ video, onClose, onSaved }: { video: Video; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [title, setTitle] = useState(video.title);
  return (
    <Modal
      title="Renomear vídeo"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn-primary" form="rename-form" disabled={!title.trim()}>
            Salvar
          </button>
        </>
      }
    >
      <form
        id="rename-form"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await patch(`/api/videos/${video.id}`, { title: title.trim() });
            toast.success('Vídeo renomeado');
            onSaved();
          } catch (err) {
            toast.error(err);
          }
        }}
      >
        <label className="field">
          <span>Título</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} required />
        </label>
        <p className="muted small">Arquivo original: {video.originalName}</p>
      </form>
    </Modal>
  );
}

function VideoCard({
  v,
  onPreview,
  onEdit,
  onRetry,
  onRemove,
}: {
  v: Video;
  onPreview: () => void;
  onEdit: () => void;
  onRetry: () => void;
  onRemove: () => void;
}) {
  return (
    <div className={`video-card status-${v.status}`}>
      <button className="video-thumb" onClick={() => v.status === 'ready' && onPreview()} disabled={v.status !== 'ready'}>
        {v.hasThumbnail ? <img src={`/api/videos/${v.id}/thumbnail`} alt="" loading="lazy" /> : <Film size={30} />}
        {v.status === 'ready' && (
          <>
            <span className="play-overlay">
              <Play size={26} />
            </span>
            <span className="duration-badge">{duration(v.durationSec)}</span>
          </>
        )}
        {v.status === 'processing' && (
          <span className="thumb-overlay">
            <LogoDraw mode="indeterminate" size={54} />
            <span>Otimizando {Math.floor(v.processingProgress)}%</span>
          </span>
        )}
        {v.status === 'failed' && (
          <span className="thumb-overlay danger">
            <AlertTriangle size={26} />
            <span>Falhou</span>
          </span>
        )}
      </button>
      <div className="video-body">
        <div className="video-title ellipsis" title={v.title}>
          {v.title}
        </div>
        <div className="muted small">
          {v.status === 'ready' ? (
            <>
              {resolution(v.width, v.height)} · {bytes(v.sizeBytes)}
            </>
          ) : v.status === 'failed' ? (
            <span className="text-danger" title={v.error ?? ''}>
              {v.error?.slice(0, 90)}
            </span>
          ) : (
            'Processando no servidor…'
          )}
        </div>
        <div className="muted small">
          {v.playlistCount > 0 ? `Em ${v.playlistCount} playlist(s)` : 'Sem playlist'} ·{' '}
          <span title={`Enviado em ${dateTime(v.createdAt)}`}>enviado em {date(v.createdAt)}</span>
        </div>
      </div>
      <div className="video-actions">
        {v.status === 'failed' && (
          <button className="icon-btn" onClick={onRetry} title="Tentar novamente" aria-label="Tentar novamente">
            <RefreshCw size={15} />
          </button>
        )}
        <button className="icon-btn" onClick={onEdit} title="Renomear" aria-label="Renomear">
          <Pencil size={15} />
        </button>
        <button className="icon-btn" onClick={onRemove} title="Excluir" aria-label="Excluir" disabled={v.status === 'processing'}>
          <Trash2 size={15} />
        </button>
      </div>
    </div>
  );
}
