import { FormEvent, useEffect, useState } from 'react';
import { KeyRound, Pencil, Plus, Trash2, UserCheck, UserX } from 'lucide-react';
import { del, get, patch, post } from '../api';
import { useAuth } from '../auth';
import { Modal, PageHeader, Spinner, useConfirm, useToast } from '../components/ui';
import { relative } from '../format';
import type { Role, User } from '../types';

export function UsersPage() {
  const { me } = useAuth();
  const toast = useToast();
  const confirm = useConfirm();
  const [users, setUsers] = useState<User[] | null>(null);
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  const [resetting, setResetting] = useState<User | null>(null);

  const load = () => get<User[]>('/api/users').then(setUsers).catch((e) => toast.error(e));
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function toggleActive(u: User) {
    try {
      await patch(`/api/users/${u.id}`, { active: !u.active });
      toast.success(u.active ? 'Usuário desativado' : 'Usuário reativado');
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  async function remove(u: User) {
    if (!(await confirm({ title: 'Excluir usuário', message: `Excluir ${u.name} (${u.email})?`, danger: true, confirmText: 'Excluir' }))) return;
    try {
      await del(`/api/users/${u.id}`);
      toast.success('Usuário excluído');
      load();
    } catch (err) {
      toast.error(err);
    }
  }

  if (!users) return <Spinner />;

  return (
    <div className="page">
      <PageHeader
        title="Usuários"
        subtitle="Administradores gerenciam tudo; editores gerenciam vídeos, playlists, grupos e o que cada tela exibe."
        actions={
          <button className="btn btn-primary" onClick={() => setEditing('new')}>
            <Plus size={16} /> Novo usuário
          </button>
        }
      />
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Nome</th>
              <th>E-mail</th>
              <th>Perfil</th>
              <th>Situação</th>
              <th>Último acesso</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className={!u.active ? 'row-dim' : ''}>
                <td className="strong">
                  {u.name} {u.id === me?.id && <span className="chip">você</span>}
                </td>
                <td>{u.email}</td>
                <td>
                  <span className={`badge ${u.role === 'admin' ? 'badge-accent' : ''}`}>{u.role === 'admin' ? 'Administrador' : 'Editor'}</span>
                </td>
                <td>
                  {u.active ? (
                    u.mustChangePassword ? (
                      <span className="badge badge-warn">Troca de senha pendente</span>
                    ) : (
                      <span className="badge badge-ok">Ativo</span>
                    )
                  ) : (
                    <span className="badge">Desativado</span>
                  )}
                </td>
                <td className="muted small">{relative(u.lastLoginAt)}</td>
                <td className="actions-cell">
                  <button className="icon-btn" onClick={() => setEditing(u)} title="Editar" aria-label="Editar">
                    <Pencil size={15} />
                  </button>
                  <button className="icon-btn" onClick={() => setResetting(u)} title="Redefinir senha" aria-label="Redefinir senha">
                    <KeyRound size={15} />
                  </button>
                  {u.id !== me?.id && (
                    <>
                      <button
                        className="icon-btn"
                        onClick={() => void toggleActive(u)}
                        title={u.active ? 'Desativar' : 'Reativar'}
                        aria-label={u.active ? 'Desativar' : 'Reativar'}
                      >
                        {u.active ? <UserX size={15} /> : <UserCheck size={15} />}
                      </button>
                      <button className="icon-btn" onClick={() => void remove(u)} title="Excluir" aria-label="Excluir">
                        <Trash2 size={15} />
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <UserModal
          user={editing === 'new' ? null : editing}
          isSelf={editing !== 'new' && editing.id === me?.id}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            load();
          }}
        />
      )}
      {resetting && <ResetModal user={resetting} onClose={() => setResetting(null)} />}
    </div>
  );
}

function UserModal({ user, isSelf, onClose, onSaved }: { user: User | null; isSelf: boolean; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [role, setRole] = useState<Role>(user?.role ?? 'editor');
  const [password, setPassword] = useState('');
  const [mustChange, setMustChange] = useState(true);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (user) await patch(`/api/users/${user.id}`, { name, email, role });
      else await post('/api/users', { name, email, role, password, mustChangePassword: mustChange });
      toast.success(
        user ? 'Usuário atualizado' : mustChange ? 'Usuário criado — trocará a senha no primeiro acesso' : 'Usuário criado',
      );
      onSaved();
    } catch (err) {
      toast.error(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={user ? 'Editar usuário' : 'Novo usuário'}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn-primary" form="user-form" disabled={busy}>
            Salvar
          </button>
        </>
      }
    >
      <form id="user-form" className="stack" onSubmit={submit}>
        <label className="field">
          <span>Nome</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required />
        </label>
        <label className="field">
          <span>E-mail</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} required />
        </label>
        <label className="field">
          <span>Perfil</span>
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} disabled={isSelf}>
            <option value="editor">Editor — vídeos, playlists, grupos e telas</option>
            <option value="admin">Administrador — acesso total</option>
          </select>
        </label>
        {!user && (
          <>
            <label className="field">
              <span>Senha</span>
              <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </label>
            <label className="check">
              <input type="checkbox" checked={mustChange} onChange={(e) => setMustChange(e.target.checked)} />
              <span>Exigir troca de senha no primeiro acesso</span>
            </label>
          </>
        )}
      </form>
    </Modal>
  );
}

function ResetModal({ user, onClose }: { user: User; onClose: () => void }) {
  const toast = useToast();
  const [password, setPassword] = useState('');
  const [mustChange, setMustChange] = useState(true);
  return (
    <Modal
      title={`Redefinir senha de ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancelar
          </button>
          <button className="btn btn-primary" form="reset-form">
            Redefinir
          </button>
        </>
      }
    >
      <form
        id="reset-form"
        className="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await post(`/api/users/${user.id}/password`, { password, mustChangePassword: mustChange });
            toast.success('Senha redefinida. As sessões abertas desse usuário foram encerradas.');
            onClose();
          } catch (err) {
            toast.error(err);
          }
        }}
      >
        <label className="field">
          <span>Nova senha</span>
          <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </label>
        <label className="check">
          <input type="checkbox" checked={mustChange} onChange={(e) => setMustChange(e.target.checked)} />
          <span>Exigir troca de senha no próximo acesso</span>
        </label>
      </form>
    </Modal>
  );
}
