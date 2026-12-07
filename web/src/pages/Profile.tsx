import { FormEvent, useState } from 'react';
import { KeyRound } from 'lucide-react';
import { post } from '../api';
import { useAuth } from '../auth';
import { LogoDraw } from '../components/LogoDraw';
import { PageHeader, useToast } from '../components/ui';

function PasswordForm({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (next !== confirm) return setError('As senhas não conferem');
    setBusy(true);
    try {
      await post('/api/auth/password', { currentPassword: current, newPassword: next });
      toast.success('Senha alterada');
      setCurrent('');
      setNext('');
      setConfirm('');
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="stack">
      <label className="field">
        <span>Senha atual</span>
        <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
      </label>
      <label className="field">
        <span>Nova senha</span>
        <input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required />
      </label>
      <label className="field">
        <span>Confirmar nova senha</span>
        <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
      </label>
      {error && <div className="alert alert-error">{error}</div>}
      <button className="btn btn-primary" disabled={busy}>
        <KeyRound size={16} /> {busy ? 'Salvando…' : 'Alterar senha'}
      </button>
    </form>
  );
}

export function ProfilePage() {
  const { me, refresh } = useAuth();
  return (
    <div className="page narrow">
      <PageHeader title="Meu perfil" subtitle={`${me?.name} · ${me?.email}`} />
      <div className="card">
        <h3 className="card-title">Alterar senha</h3>
        <PasswordForm onDone={() => void refresh()} />
      </div>
    </div>
  );
}

export function ForcePasswordChange() {
  const { refresh, logout, me } = useAuth();
  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-logo">
          <LogoDraw progress={1} mode="done" size={72} />
        </div>
        <h2>Defina uma nova senha</h2>
        <p className="muted">Olá, {me?.name}. Por segurança, troque a senha provisória antes de continuar.</p>
        <PasswordForm onDone={() => void refresh()} />
        <button className="btn btn-ghost btn-block" onClick={() => void logout()}>
          Sair
        </button>
      </div>
    </div>
  );
}
