import { useEffect, useState } from 'react';
import { get } from '../api';
import { PageHeader, Spinner, useToast } from '../components/ui';
import { dateTime } from '../format';
import { actionLabel } from './Dashboard';

interface Row {
  id: number;
  userName: string | null;
  action: string;
  entity: string | null;
  entityId: string | null;
  details: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}

const PAGE = 50;

export function AuditPage() {
  const toast = useToast();
  const [data, setData] = useState<{ rows: Row[]; total: number } | null>(null);
  const [page, setPage] = useState(0);

  useEffect(() => {
    get<{ rows: Row[]; total: number }>(`/api/audit?limit=${PAGE}&offset=${page * PAGE}`)
      .then(setData)
      .catch((e) => toast.error(e));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);

  if (!data) return <Spinner />;
  const pages = Math.max(1, Math.ceil(data.total / PAGE));

  return (
    <div className="page">
      <PageHeader title="Auditoria" subtitle="Registro de quem fez o quê no painel (mantido por 12 meses)." />
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Data</th>
              <th>Usuário</th>
              <th>Ação</th>
              <th>Detalhes</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.id}>
                <td className="small nowrap">{dateTime(r.createdAt)}</td>
                <td>{r.userName ?? '—'}</td>
                <td>{actionLabel(r.action)}</td>
                <td className="small muted mono details-cell">{r.details ? JSON.stringify(r.details) : ''}</td>
                <td className="small mono">{r.ip}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="pager">
        <button className="btn btn-sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
          Anterior
        </button>
        <span className="muted small">
          Página {page + 1} de {pages}
        </span>
        <button className="btn btn-sm" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)}>
          Próxima
        </button>
      </div>
    </div>
  );
}
