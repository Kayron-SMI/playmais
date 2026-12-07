import { ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth';
import { Layout } from './components/Layout';
import { Spinner } from './components/ui';
import { UploadProvider } from './components/UploadManager';
import { AppUpdatesPage } from './pages/AppUpdates';
import { AuditPage } from './pages/Audit';
import { DashboardPage } from './pages/Dashboard';
import { DevicesPage } from './pages/Devices';
import { GroupsPage } from './pages/Groups';
import { LoginPage } from './pages/Login';
import { PlaylistEditorPage } from './pages/PlaylistEditor';
import { PlaylistsPage } from './pages/Playlists';
import { ForcePasswordChange, ProfilePage } from './pages/Profile';
import { UsersPage } from './pages/Users';
import { VideosPage } from './pages/Videos';

function AdminOnly({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  return me?.role === 'admin' ? <>{children}</> : <Navigate to="/" replace />;
}

export function App() {
  const { me, loading } = useAuth();

  if (loading) {
    return (
      <div className="center-screen">
        <Spinner label="Carregando…" />
      </div>
    );
  }
  if (!me) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }
  if (me.mustChangePassword) return <ForcePasswordChange />;

  return (
    <UploadProvider>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<DashboardPage />} />
          <Route path="dispositivos" element={<DevicesPage />} />
          <Route path="grupos" element={<GroupsPage />} />
          <Route path="playlists" element={<PlaylistsPage />} />
          <Route path="playlists/:id" element={<PlaylistEditorPage />} />
          <Route path="videos" element={<VideosPage />} />
          <Route path="perfil" element={<ProfilePage />} />
          <Route path="app" element={<AdminOnly><AppUpdatesPage /></AdminOnly>} />
          <Route path="usuarios" element={<AdminOnly><UsersPage /></AdminOnly>} />
          <Route path="auditoria" element={<AdminOnly><AuditPage /></AdminOnly>} />
        </Route>
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </UploadProvider>
  );
}
