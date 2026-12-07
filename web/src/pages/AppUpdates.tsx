import { FormEvent, useEffect, useState } from 'react';
import { Download, PackageOpen, Trash2, UploadCloud } from 'lucide-react';
import { del, get, sendBinary } from '../api';
import { LogoDraw } from '../components/LogoDraw';
import { Empty, PageHeader, Spinner, useConfirm, useToast } from '../components/ui';
import { bytes, dateTime } from '../format';

interface Release {
  id: string;
  versionCode: number;
  versionName: string;
  notes: string;
  sizeBytes: number;
  sha256: string;
  createdAt: string;
  createdByName: string | null;
  deviceCount: number;
}
interface Data {
  releases: Release[];
  versions: { versionCode: number | null; versionName: string | null; count: number }[];
  publicDownload: boolean;
}

export function AppUpdatesPage() {
  const toast = useToast();
  const confirm = useConfirm();
  const [data, setData] = useState<Data | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [versionCode, setVersionCode] = useState('');
  const [versionName, setVersionName] = useState('');
  const [notes, setNotes] = useState('');
  const [progress, setProgress] = useState<number | null>(null);

  const load = () =>
    get<Data>('/api/app-releases')
      .then((d) => {
        setData(d);
        const next = (d.releases[0]?.versionCode ?? 0) + 1;
        setVersionCode((v) => v || String(next));
      })
      .catch((e) => toast.error(e));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function upload(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setProgress(0);
    try {
      const qs = new URLSearchParams({ versionCode, versionName, notes });
      await sendBinary('POST', `/api/app-releases?${qs}`, file, { 'Content-Type': 'application/vnd.android.package-archive' }, (l) =>
        setProgress(l / file.size),
      );
      toast.success(`Versão ${versionName} publicada. Os aparelhos vão se atualizar no próximo contato.`);
      setFile(null);
      setVersionName('');
      setVersionCode('');
      setNotes('');
      load();
    } catch (err) {
      toast.error(err);
    } finally {
      setProgress(null);
    }
  }

  async function remove(r: Release) {
    if (!(await confirm({ title: 'Remover versão', message: `Remover a versão ${r.versionName} (${r.versionCode})?`, danger: true }))) return;
    try {
      await del(`/api/app-releases/${r.id}`);
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  if (!data) return <Spinner />;

  return (
    <div className="page">
      <PageHeader
        title="Atualizações do app"
        subtitle="Publique uma nova versão do APK e todos os TV Box aprovados se atualizam sozinhos."
        actions={
          data.publicDownload &&
          data.releases.length > 0 && (
            <a className="btn" href="/apk">
              <Download size={16} /> Baixar APK mais recente
            </a>
          )
        }
      />

      <div className="grid-2">
        <form className="card stack" onSubmit={upload}>
          <h3 className="card-title">Publicar nova versão</h3>
          <label className="field">
            <span>Arquivo APK</span>
            <input type="file" accept=".apk,application/vnd.android.package-archive" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required />
          </label>
          <div className="grid-2 gap-s">
            <label className="field">
              <span>versionCode</span>
              <input type="number" min={1} value={versionCode} onChange={(e) => setVersionCode(e.target.value)} required />
            </label>
            <label className="field">
              <span>versionName</span>
              <input value={versionName} onChange={(e) => setVersionName(e.target.value)} placeholder="1.0.1" maxLength={40} required />
            </label>
          </div>
          <small className="muted">
            Use os mesmos valores do build (o GitHub Actions mostra no nome do artefato). O APK precisa ser assinado com a mesma chave das
            versões anteriores.
          </small>
          <label className="field">
            <span>Notas (opcional)</span>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
          </label>
          {progress != null ? (
            <div className="row gap-s">
              <LogoDraw progress={progress} size={48} />
              <div className="grow">
                <div className="progress">
                  <div className="progress-fill" style={{ width: `${progress * 100}%` }} />
                </div>
                <div className="small muted">{Math.floor(progress * 100)}%</div>
              </div>
            </div>
          ) : (
            <button className="btn btn-primary" disabled={!file}>
              <UploadCloud size={16} /> Publicar
            </button>
          )}
        </form>

        <div className="card">
          <h3 className="card-title">Versões em uso nos aparelhos</h3>
          {data.versions.length === 0 ? (
            <p className="muted">Nenhum aparelho aprovado.</p>
          ) : (
            <ul className="list">
              {data.versions.map((v) => (
                <li key={`${v.versionCode}`}>
                  <span>
                    {v.versionName ?? 'desconhecida'} <span className="muted">({v.versionCode ?? '?'})</span>
                  </span>
                  <span className="badge">{v.count} aparelho(s)</span>
                </li>
              ))}
            </ul>
          )}
          {data.publicDownload && (
            <p className="muted small" style={{ marginTop: 12 }}>
              Para instalar em um TV Box novo, abra <code>{window.location.origin}/apk</code> no navegador do aparelho (ou no app
              Downloader).
            </p>
          )}
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h3 className="card-title">Versões publicadas</h3>
        {data.releases.length === 0 ? (
          <Empty icon={<PackageOpen size={28} />} title="Nenhuma versão publicada" />
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Versão</th>
                <th>Tamanho</th>
                <th>SHA-256</th>
                <th>Publicada</th>
                <th>Aparelhos</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.releases.map((r) => (
                <tr key={r.id}>
                  <td>
                    <strong>{r.versionName}</strong> <span className="muted">({r.versionCode})</span>
                    {r.notes && <div className="muted small">{r.notes}</div>}
                  </td>
                  <td>{bytes(r.sizeBytes)}</td>
                  <td className="mono small" title={r.sha256}>
                    {r.sha256.slice(0, 16)}…
                  </td>
                  <td className="small">
                    {dateTime(r.createdAt)}
                    <div className="muted">{r.createdByName}</div>
                  </td>
                  <td>{r.deviceCount}</td>
                  <td className="actions-cell">
                    <button className="icon-btn" onClick={() => void remove(r)} aria-label="Remover">
                      <Trash2 size={15} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
