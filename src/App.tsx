import { useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router';
import { Toaster } from 'sonner';
import { CommandPalette } from './components/CommandPalette';
import { ComputerOverlay } from './components/ComputerOverlay';
import { WorkspaceLayout } from './components/WorkspaceLayout';
import { useAppStore } from './lib/store';
import { AgentsPage } from './pages/AgentsPage';
import { AppsPage } from './pages/AppsPage';
import { ChatPage } from './pages/ChatPage';
import { ComputerUsePage } from './pages/ComputerUsePage';
import { DashboardPage } from './pages/DashboardPage';
import { DataSourcesPage } from './pages/DataSourcesPage';
import { DesktopLauncherPage } from './pages/DesktopLauncherPage';
import { EdithHudPage } from './pages/EdithHudPage';
import { FloatingOrbPage } from './pages/FloatingOrbPage';
import { InstanceAccessPage } from './pages/InstanceAccessPage';
import { LogsPage } from './pages/LogsPage';
import { Sentinel3DPage } from './pages/Sentinel3DPage';
import { SettingsPage } from './pages/SettingsPage';
import { SlackBotPage } from './pages/SlackBotPage';
import { SpotifyPage } from './pages/SpotifyPage';

export default function App() {
  const location = useLocation();
  const isFloatingSurface = location.pathname === '/launcher' || location.pathname === '/orb';
  const theme = useAppStore((s) => s.settings.theme);
  const commandPaletteOpen = useAppStore((s) => s.commandPaletteOpen);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);

  useEffect(() => {
    const root = document.documentElement;
    const apply = (dark: boolean) => {
      root.classList.toggle('dark', dark);
    };
    if (theme === 'system') {
      if (typeof window.matchMedia !== 'function') {
        apply(true);
        return;
      }
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      apply(mq.matches);
      const onChange = (e: MediaQueryListEvent) => apply(e.matches);
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    apply(theme === 'dark');
  }, [theme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen(!useAppStore.getState().commandPaletteOpen);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setCommandPaletteOpen]);

  return (
    <>
      <Routes>
        <Route path="/" element={<EdithHudPage />} />
        <Route path="/edith" element={<EdithHudPage />} />
        <Route path="/launcher" element={<DesktopLauncherPage />} />
        <Route path="/orb" element={<FloatingOrbPage />} />

        <Route element={<WorkspaceLayout />}>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/sentinel" element={<Sentinel3DPage />} />
          <Route path="/chat" element={<ChatPage />} />
          <Route path="/agents" element={<AgentsPage />} />
          <Route path="/data-sources" element={<DataSourcesPage />} />
          <Route path="/apps" element={<AppsPage />} />
          <Route path="/instance" element={<InstanceAccessPage />} />
          <Route path="/computer" element={<ComputerUsePage />} />
          <Route path="/spotify" element={<SpotifyPage />} />
          <Route path="/slack" element={<SlackBotPage />} />
          <Route path="/logs" element={<LogsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>

      {!isFloatingSurface && <ComputerOverlay />}
      {!isFloatingSurface && commandPaletteOpen && <CommandPalette />}
      {!isFloatingSurface && <Toaster position="bottom-right" richColors theme={theme === 'light' ? 'light' : 'dark'} />}
    </>
  );
}
