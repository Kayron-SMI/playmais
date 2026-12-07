import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, X, XCircle } from 'lucide-react';
import { ApiError, del, get, post, sendBinary } from '../api';
import { bytes } from '../format';
import { LogoDraw } from './LogoDraw';

type Phase = 'queued' | 'uploading' | 'processing' | 'done' | 'error' | 'canceled';

interface Task {
  key: string;
  file: File;
  title: string;
  videoId?: string;
  phase: Phase;
  sent: number;
  total: number;
  speed: number;
  processing: number;
  error?: string;
}

interface UploadApi {
  enqueue: (files: { file: File; title: string }[]) => void;
  /** Incrementa sempre que um vídeo termina (ou falha) — as páginas usam para recarregar. */
  version: number;
  busy: boolean;
}

const Ctx = createContext<UploadApi>({ enqueue: () => undefined, version: 0, busy: false });
export const useUploads = () => useContext(Ctx);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function UploadProvider({ children }: { children: ReactNode }) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [version, setVersion] = useState(0);
  const [collapsed, setCollapsed] = useState(false);
  const controllers = useRef(new Map<string, AbortController>());
  const running = useRef(false);
  const tasksRef = useRef<Task[]>([]);
  tasksRef.current = tasks;

  const update = useCallback((key: string, patch: Partial<Task>) => {
    setTasks((ts) => ts.map((t) => (t.key === key ? { ...t, ...patch } : t)));
  }, []);

  const watchProcessing = useCallback(
    async (key: string, videoId: string) => {
      for (let misses = 0; misses < 30; ) {
        await sleep(2000);
        const v = await get<{ status: string; processingProgress: number; error: string | null }>(`/api/videos/${videoId}`).catch(
          () => null,
        );
        if (!v) {
          misses++;
          continue;
        }
        if (v.status === 'ready') {
          update(key, { phase: 'done', processing: 100 });
          break;
        }
        if (v.status === 'failed') {
          update(key, { phase: 'error', error: v.error ?? 'Falha ao processar o vídeo' });
          break;
        }
        update(key, { processing: v.processingProgress });
      }
      setVersion((x) => x + 1);
    },
    [update],
  );

  const runOne = useCallback(
    async (task: Task) => {
      const ctrl = new AbortController();
      controllers.current.set(task.key, ctrl);
      let videoId: string | undefined;
      try {
        update(task.key, { phase: 'uploading' });
        const init = await post<{ id: string; chunkSize: number }>('/api/videos/uploads', {
          title: task.title,
          fileName: task.file.name,
          size: task.file.size,
        });
        videoId = init.id;
        update(task.key, { videoId });

        let offset = 0;
        let lastT = performance.now();
        let lastBytes = 0;
        let speed = 0;
        const size = task.file.size;
        while (offset < size) {
          const start = offset;
          const blob = task.file.slice(start, Math.min(start + init.chunkSize, size));
          let attempt = 0;
          for (;;) {
            try {
              const r = await sendBinary(
                'PUT',
                `/api/videos/uploads/${videoId}`,
                blob,
                { 'Content-Type': 'application/octet-stream', 'Upload-Offset': String(start) },
                (loaded) => {
                  const now = performance.now();
                  const sent = start + loaded;
                  if (now - lastT > 400) {
                    const inst = ((sent - lastBytes) / (now - lastT)) * 1000;
                    speed = speed ? speed * 0.7 + inst * 0.3 : inst;
                    lastT = now;
                    lastBytes = sent;
                  }
                  update(task.key, { sent, speed });
                },
                ctrl.signal,
              );
              offset = r.received;
              break;
            } catch (err) {
              if (ctrl.signal.aborted) throw err;
              attempt++;
              if (attempt > 6) throw err;
              await sleep(Math.min(15000, 800 * 2 ** attempt));
              // Retoma de onde o servidor parou.
              const st = await get<{ received: number }>(`/api/videos/uploads/${videoId}`).catch(() => null);
              if (st && st.received !== start) {
                offset = st.received;
                break;
              }
            }
          }
          update(task.key, { sent: offset });
        }

        await post(`/api/videos/uploads/${videoId}/complete`);
        update(task.key, { phase: 'processing', sent: size, processing: 0 });
        // A otimização no servidor é acompanhada em paralelo; o próximo envio já pode começar.
        void watchProcessing(task.key, videoId);
      } catch (err) {
        if (ctrl.signal.aborted) {
          update(task.key, { phase: 'canceled' });
          if (videoId) await del(`/api/videos/${videoId}`).catch(() => undefined);
        } else {
          update(task.key, { phase: 'error', error: err instanceof ApiError ? err.message : 'Falha no envio' });
        }
      } finally {
        controllers.current.delete(task.key);
        setVersion((v) => v + 1);
      }
    },
    [update, watchProcessing],
  );

  // Processa a fila: um envio por vez (melhor para conexões de upload limitadas).
  useEffect(() => {
    if (running.current) return;
    const next = tasks.find((t) => t.phase === 'queued');
    if (!next) return;
    running.current = true;
    runOne(next).finally(() => {
      running.current = false;
      setTasks((ts) => [...ts]); // reavalia a fila
    });
  }, [tasks, runOne]);

  const busy = tasks.some((t) => t.phase === 'queued' || t.phase === 'uploading');
  useEffect(() => {
    if (!busy) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [busy]);

  const enqueue = useCallback((files: { file: File; title: string }[]) => {
    setCollapsed(false);
    setTasks((ts) => [
      ...ts.filter((t) => !['done', 'canceled'].includes(t.phase)),
      ...files.map((f) => ({
        key: `${Date.now()}-${Math.random()}`,
        file: f.file,
        title: f.title,
        phase: 'queued' as Phase,
        sent: 0,
        total: f.file.size,
        speed: 0,
        processing: 0,
      })),
    ]);
  }, []);

  const cancel = (t: Task) => {
    const c = controllers.current.get(t.key);
    if (c) c.abort();
    else update(t.key, { phase: 'canceled' });
  };

  const active =
    tasks.find((t) => t.phase === 'uploading') ??
    tasks.find((t) => t.phase === 'processing') ??
    tasks.find((t) => t.phase === 'queued') ??
    tasks[tasks.length - 1];
  const finished = tasks.length > 0 && tasks.every((t) => ['done', 'error', 'canceled'].includes(t.phase));

  return (
    <Ctx.Provider value={{ enqueue, version, busy }}>
      {children}
      {tasks.length > 0 && active && (
        <div className={`upload-panel ${collapsed ? 'collapsed' : ''}`}>
          <div className="upload-panel-head">
            <strong>
              {finished
                ? 'Envios concluídos'
                : `Enviando ${tasks.filter((t) => !['done', 'error', 'canceled'].includes(t.phase)).length} vídeo(s)`}
            </strong>
            <div className="row gap-xs">
              <button className="icon-btn" onClick={() => setCollapsed((c) => !c)} aria-label={collapsed ? 'Expandir' : 'Recolher'}>
                {collapsed ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
              </button>
              {finished && (
                <button className="icon-btn" onClick={() => setTasks([])} aria-label="Fechar">
                  <X size={18} />
                </button>
              )}
            </div>
          </div>
          {!collapsed && (
            <>
              <ActiveUpload task={active} onCancel={() => cancel(active)} />
              {tasks.length > 1 && (
                <ul className="upload-list">
                  {tasks
                    .filter((t) => t !== active)
                    .map((t) => (
                      <li key={t.key}>
                        <span className="ellipsis">{t.title}</span>
                        <span className="upload-list-status">
                          {t.phase === 'done' && <CheckCircle2 size={14} className="text-ok" />}
                          {t.phase === 'error' && <XCircle size={14} className="text-danger" />}
                          {phaseLabel(t)}
                        </span>
                        {['queued', 'uploading'].includes(t.phase) && (
                          <button className="icon-btn sm" onClick={() => cancel(t)} aria-label="Cancelar">
                            <X size={14} />
                          </button>
                        )}
                      </li>
                    ))}
                </ul>
              )}
            </>
          )}
          {collapsed && <div className="progress thin"><div className="progress-fill" style={{ width: `${overall(active)}%` }} /></div>}
        </div>
      )}
    </Ctx.Provider>
  );
}

function overall(t: Task) {
  if (t.phase === 'processing') return t.processing;
  if (t.phase === 'done') return 100;
  return t.total ? (t.sent / t.total) * 100 : 0;
}

function phaseLabel(t: Task) {
  switch (t.phase) {
    case 'queued':
      return 'Na fila';
    case 'uploading':
      return `${Math.floor((t.sent / t.total) * 100)}%`;
    case 'processing':
      return `Otimizando ${Math.floor(t.processing)}%`;
    case 'done':
      return 'Pronto';
    case 'error':
      return 'Falhou';
    case 'canceled':
      return 'Cancelado';
  }
}

function eta(t: Task) {
  if (!t.speed || t.speed < 1) return '';
  const s = (t.total - t.sent) / t.speed;
  if (s < 60) return `restam ${Math.ceil(s)} s`;
  if (s < 3600) return `restam ${Math.ceil(s / 60)} min`;
  return `restam ${(s / 3600).toFixed(1).replace('.', ',')} h`;
}

function ActiveUpload({ task, onCancel }: { task: Task; onCancel: () => void }) {
  const uploadP = task.total ? task.sent / task.total : 0;
  const mode =
    task.phase === 'done' ? 'done' : task.phase === 'error' || task.phase === 'canceled' ? 'error' : task.phase === 'processing' ? 'indeterminate' : 'determinate';
  const barP = task.phase === 'processing' ? task.processing / 100 : task.phase === 'done' ? 1 : uploadP;

  return (
    <div className="upload-active">
      <LogoDraw progress={uploadP} mode={mode} size={132} />
      <div className="upload-title ellipsis" title={task.title}>
        {task.title}
      </div>
      <div className={`progress ${task.phase === 'processing' ? 'progress-processing' : ''} ${task.phase === 'error' ? 'progress-error' : ''}`}>
        <div className="progress-fill" style={{ width: `${Math.max(2, barP * 100)}%` }} />
      </div>
      <div className="upload-meta">
        {task.phase === 'queued' && <span>Aguardando na fila…</span>}
        {task.phase === 'uploading' && (
          <>
            <span className="strong">{Math.floor(uploadP * 100)}%</span>
            <span>
              {bytes(task.sent)} de {bytes(task.total)}
            </span>
            <span>{task.speed ? `${bytes(task.speed)}/s` : ''}</span>
            <span>{eta(task)}</span>
          </>
        )}
        {task.phase === 'processing' && (
          <span>
            Otimizando para TV Box… <span className="strong">{Math.floor(task.processing)}%</span>
          </span>
        )}
        {task.phase === 'done' && (
          <span className="text-ok row gap-xs">
            <CheckCircle2 size={14} /> Pronto para usar nas playlists
          </span>
        )}
        {task.phase === 'error' && (
          <span className="text-danger row gap-xs">
            <XCircle size={14} /> {task.error}
          </span>
        )}
        {task.phase === 'canceled' && <span className="muted">Envio cancelado</span>}
      </div>
      {['queued', 'uploading'].includes(task.phase) && (
        <button className="btn btn-ghost btn-sm" onClick={onCancel}>
          Cancelar envio
        </button>
      )}
    </div>
  );
}
