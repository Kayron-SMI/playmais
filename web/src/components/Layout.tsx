import { useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  Boxes,
  FileClock,
  Film,
  LayoutDashboard,
  ListVideo,
  LogOut,
  Menu,
  MonitorSmartphone,
  PackageOpen,
  UserCircle,
  Users,
} from 'lucide-react';
import { useAuth } from '../auth';
import { Logo } from './LogoDraw';

const NAV: { to: string; label: string; icon: typeof Boxes; end?: boolean }[] = [
  { to: '/', label: 'Visão geral', icon: LayoutDashboard, end: true },
  { to: '/dispositivos', label: 'Dispositivos', icon: MonitorSmartphone },
  { to: '/grupos', label: 'Grupos', icon: Boxes },
  { to: '/playlists', label: 'Playlists', icon: ListVideo },
  { to: '/videos', label: 'Vídeos', icon: Film },
];
const ADMIN_NAV: typeof NAV = [
  { to: '/app', label: 'Atualizações do app', icon: PackageOpen },
  { to: '/usuarios', label: 'Usuários', icon: Users },
  { to: '/auditoria', label: 'Auditoria', icon: FileClock },
];

export function Layout() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const items = me?.role === 'admin' ? [...NAV, ...ADMIN_NAV] : NAV;

  return (
    <div className={`shell ${open ? 'nav-open' : ''}`}>
      <aside className="sidebar">
        <div className="brand">
          <Logo size={34} />
          <div>
            <div className="brand-name">
              Play<span>+</span>
            </div>
            <div className="brand-sub">Sinalização digital</div>
          </div>
        </div>
        <nav onClick={() => setOpen(false)}>
          {items.map((n, i) => (
            <div key={n.to}>
              {i === NAV.length && <div className="nav-section">Administração</div>}
              <NavLink to={n.to} end={n.end} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
                <n.icon size={18} />
                <span>{n.label}</span>
              </NavLink>
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <NavLink to="/perfil" className="user-chip" onClick={() => setOpen(false)}>
            <UserCircle size={30} strokeWidth={1.5} />
            <div className="ellipsis">
              <div className="user-name ellipsis">{me?.name}</div>
              <div className="user-role">{me?.role === 'admin' ? 'Administrador' : 'Editor'}</div>
            </div>
          </NavLink>
          <button
            className="icon-btn on-dark"
            title="Sair"
            aria-label="Sair"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
          >
            <LogOut size={18} />
          </button>
        </div>
      </aside>
      <div className="scrim" onClick={() => setOpen(false)} />
      <main className="main">
        <button className="icon-btn mobile-menu" onClick={() => setOpen(true)} aria-label="Menu">
          <Menu size={20} />
        </button>
        <Outlet />
      </main>
    </div>
  );
}
