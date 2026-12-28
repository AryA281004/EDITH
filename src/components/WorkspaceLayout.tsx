import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import {
  AudioLines,
  Blocks,
  Bot,
  Box,
  ChevronDown,
  Database,
  Disc3,
  Hash,
  LayoutDashboard,
  Menu,
  MessageSquare,
  Monitor,
  Moon,
  PanelLeft,
  PanelLeftClose,
  Plus,
  ScrollText,
  Search,
  Settings,
  Shield,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import { ApprovalBell } from './ApprovalBell';
import { SpotifyMiniPlayer } from './SpotifyMiniPlayer';
import { SystemPulse } from './SystemPulse';
import { shouldShowSpotifyMiniBar } from '../lib/spotify';
import { useAppStore } from '../lib/store';

const NAV_ITEMS = [
  { to: '/', label: 'Voice HUD', icon: AudioLines },
  { to: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { to: '/sentinel', label: 'Sentinel 3D', icon: Box },
  { to: '/chat', label: 'Chat', icon: MessageSquare },
  { to: '/agents', label: 'Agents', icon: Bot },
  { to: '/data-sources', label: 'Data Sources', icon: Database },
  { to: '/apps', label: 'Apps', icon: Blocks },
  { to: '/instance', label: 'Instance Access', icon: Shield },
  { to: '/computer', label: 'Computer Use', icon: Monitor },
  { to: '/spotify', label: 'Spotify', icon: Disc3 },
  { to: '/slack', label: 'Slack & Telegram', icon: Hash },
  { to: '/logs', label: 'Logs', icon: ScrollText },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function WorkspaceLayout() {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    conversations,
    activeId,
    selectedModel,
    sidebarOpen,
    settings,
    toggleSidebar,
    setCommandPaletteOpen,
    createConversation,
    selectConversation,
    deleteConversation,
    updateSettings,
  } = useAppStore();

  const [chatQuery, setChatQuery] = useState('');
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  const filteredConversations = conversations.filter((c) =>
    c.title.toLowerCase().includes(chatQuery.toLowerCase().trim()),
  );

  const cycleTheme = () => {
    const next = settings.theme === 'dark' ? 'light' : 'dark';
    updateSettings({ theme: next });
  };

  const handleNewChat = () => {
    createConversation();
    if (location.pathname !== '/chat') navigate('/chat');
  };

  const SidebarContent = (
    <div className="flex flex-col h-full">
      {/* Brand header */}
      <div
        className="flex items-center justify-between px-4 py-3.5 shrink-0"
        style={{ borderBottom: '1px solid var(--color-border)' }}
      >
        <button
          type="button"
          onClick={() => navigate('/')}
          className="flex items-center gap-2.5 text-left cursor-pointer group"
        >
          <span
            className="w-2.5 h-2.5 rounded-full shrink-0 transition-transform group-hover:scale-110"
            style={{ background: 'var(--color-accent)', boxShadow: '0 0 12px var(--color-accent-glow)' }}
          />
          <div>
            <div className="font-display font-bold tracking-[0.22em] text-sm">E·D·I·T·H</div>
            <div className="text-[11px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
              Neural Workspace
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          className="lg:hidden p-1.5 rounded-lg cursor-pointer"
          aria-label="Close navigation drawer"
        >
          <X size={16} />
        </button>
      </div>

      {/* New chat + Model switcher */}
      <div className="p-3 space-y-2 shrink-0">
        <button
          type="button"
          onClick={handleNewChat}
          className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-sm font-semibold transition-colors cursor-pointer"
          style={{
            background: 'var(--color-accent)',
            color: 'var(--color-text-inverse)',
          }}
        >
          <Plus size={15} />
          <span>New Briefing</span>
        </button>

        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs border cursor-pointer transition-colors hover:opacity-90"
          style={{
            background: 'var(--color-surface)',
            borderColor: 'var(--color-border)',
            color: 'var(--color-text-secondary)',
          }}
        >
          <span className="truncate hud-mono font-medium" style={{ color: 'var(--color-text)' }}>
            {selectedModel}
          </span>
          <span className="flex items-center gap-1 text-[11px]">
            <span>⌘K</span>
            <ChevronDown size={13} />
          </span>
        </button>
      </div>

      {/* Chat search & history */}
      <div className="px-3 pb-2 shrink-0">
        <div
          className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border"
          style={{
            background: 'var(--color-bg)',
            borderColor: 'var(--color-border)',
          }}
        >
          <Search size={13} style={{ color: 'var(--color-text-tertiary)' }} />
          <input
            type="text"
            value={chatQuery}
            onChange={(e) => setChatQuery(e.target.value)}
            placeholder="Filter briefings…"
            className="w-full bg-transparent outline-none text-xs"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-1 space-y-1">
        <div className="hud-label px-2 py-1">Recent Briefings</div>
        {filteredConversations.map((c) => {
          const isActive = c.id === activeId && location.pathname === '/chat';
          return (
            <div
              key={c.id}
              className="group flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs transition-colors"
              style={{
                background: isActive ? 'var(--color-accent-subtle)' : 'transparent',
                color: isActive ? 'var(--color-text)' : 'var(--color-text-secondary)',
              }}
            >
              <button
                type="button"
                onClick={() => {
                  selectConversation(c.id);
                  if (location.pathname !== '/chat') navigate('/chat');
                }}
                className="flex-1 text-left truncate cursor-pointer font-medium"
              >
                {c.title}
              </button>
              <button
                type="button"
                onClick={() => deleteConversation(c.id)}
                className="opacity-0 group-hover:opacity-100 p-1 rounded hover:text-red-400 cursor-pointer transition-opacity"
                aria-label={`Delete ${c.title}`}
              >
                <Trash2 size={12} />
              </button>
            </div>
          );
        })}
      </div>

      {/* Primary Workspace Navigation */}
      <nav
        aria-label="Workspace modules"
        className="p-2.5 space-y-0.5 shrink-0"
        style={{ borderTop: '1px solid var(--color-border)' }}
      >
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) =>
              `flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-medium transition-colors ${
                isActive ? 'font-semibold' : 'hover:bg-black/5 dark:hover:bg-white/5'
              }`
            }
            style={({ isActive }) => ({
              background: isActive ? 'var(--color-accent-subtle)' : undefined,
              color: isActive ? 'var(--color-accent)' : 'var(--color-text-secondary)',
            })}
          >
            <item.icon size={15} />
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );

  const currentNav = NAV_ITEMS.find((n) => n.to === location.pathname);

  return (
    <div
      className="relative flex h-screen w-screen overflow-hidden"
      style={{ background: 'var(--color-bg)', color: 'var(--color-text)' }}
    >
      <SystemPulse />
      <div className="hud-backdrop" aria-hidden="true" />

      {/* Desktop sidebar */}
      {sidebarOpen && (
        <aside
          className="relative z-10 hidden lg:flex w-[260px] shrink-0 flex-col h-full backdrop-blur-xl"
          style={{
            background: 'var(--color-sidebar)',
            borderRight: '1px solid var(--color-border)',
          }}
        >
          {SidebarContent}
        </aside>
      )}

      {/* Mobile sidebar drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/55" onClick={() => setMobileOpen(false)} />
          <aside
            className="relative w-[268px] max-w-[85vw] h-full flex flex-col z-10 backdrop-blur-xl"
            style={{
              background: 'var(--color-bg-secondary)',
              borderRight: '1px solid var(--color-border)',
            }}
          >
            {SidebarContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="relative z-10 flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Top bar */}
        <header
          className="h-14 px-4 flex items-center justify-between gap-3 shrink-0"
          style={{
            background: 'var(--color-bg)',
            borderBottom: '1px solid var(--color-border)',
          }}
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 rounded-xl border cursor-pointer"
              style={{ borderColor: 'var(--color-border)' }}
              aria-label="Open menu"
            >
              <Menu size={16} />
            </button>
            <button
              type="button"
              onClick={toggleSidebar}
              className="hidden lg:flex p-2 rounded-xl border cursor-pointer hover:opacity-85"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
              aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
              title="Toggle Sidebar"
            >
              {sidebarOpen ? <PanelLeftClose size={16} /> : <PanelLeft size={16} />}
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="font-display font-semibold text-sm sm:text-base truncate">
                {currentNav?.label || 'E.D.I.T.H. Workspace'}
              </h1>
              <span className="hidden sm:inline text-xs hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                · {selectedModel}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer transition-colors hover:opacity-90"
              style={{
                borderColor: 'var(--color-accent)',
                background: 'var(--color-accent-subtle)',
                color: 'var(--color-accent)',
              }}
            >
              <AudioLines size={14} />
              <span>Voice HUD</span>
            </button>

            <button
              type="button"
              onClick={cycleTheme}
              className="w-9 h-9 flex items-center justify-center rounded-xl border cursor-pointer"
              style={{
                borderColor: 'var(--color-border)',
                background: 'var(--color-bg-secondary)',
                color: 'var(--color-text-secondary)',
              }}
              aria-label="Toggle color theme"
              title="Toggle Light / Dark theme"
            >
              {settings.theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>

            <ApprovalBell inline />
          </div>
        </header>

        <main className="flex-1 min-h-0 overflow-y-auto">
          <Outlet />
        </main>

        {shouldShowSpotifyMiniBar(location.pathname) && <SpotifyMiniPlayer variant="bar" />}
      </div>
    </div>
  );
}
