import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Disc3,
  ExternalLink,
  Heart,
  Laptop2,
  ListMusic,
  LogOut,
  Music2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  formatTrackDuration,
  type SpotifyAlbumSummary,
  type SpotifyArtistSummary,
  type SpotifyDeviceSummary,
  type SpotifyPlaybackState,
  type SpotifyPlaylistSummary,
  type SpotifyRepeatMode,
  type SpotifyTrackSummary,
} from '../lib/spotify';

interface SpotifyStatus {
  connected: boolean;
  authSource: 'oauth_session' | 'env_refresh_token' | 'env_access_token' | 'none';
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasEnvAccessToken: boolean;
  hasEnvRefreshToken: boolean;
  canStartOAuth: boolean;
  redirectUri: string;
  profile?: { displayName?: string; id?: string; product?: string };
  error?: string;
}

type TabKey = 'search' | 'queue' | 'playlists' | 'insights';

const AUTH_SOURCE_LABELS: Record<SpotifyStatus['authSource'], string> = {
  oauth_session: 'OAuth Session (Auto-Refreshing)',
  env_refresh_token: 'Server Refresh Token (Auto-Refreshing)',
  env_access_token: 'Server Access Token',
  none: 'Not Connected',
};

const QUICK_COMMANDS = [
  { label: 'What is playing?', action: 'now_playing' as const },
  { label: 'Next song', action: 'next' as const },
  { label: 'Previous song', action: 'previous' as const },
  { label: 'Pause', action: 'pause' as const },
  { label: 'Resume', action: 'resume' as const },
  { label: 'Volume 50%', action: 'vol50' as const },
  { label: 'Like this song', action: 'like' as const },
];

export function SpotifyPage() {
  const [status, setStatus] = useState<SpotifyStatus | null>(null);
  const [playback, setPlayback] = useState<SpotifyPlaybackState | null>(null);
  const [devices, setDevices] = useState<SpotifyDeviceSummary[]>([]);
  const [tab, setTab] = useState<TabKey>('search');
  const [connecting, setConnecting] = useState(false);
  const [oauthError, setOauthError] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);
  const [busy, setBusy] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);

  // Volume local slider state
  const [volumeDraft, setVolumeDraft] = useState<number>(50);
  const [draggingVolume, setDraggingVolume] = useState(false);

  // Search tab state
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<{
    tracks: SpotifyTrackSummary[];
    artists: SpotifyArtistSummary[];
    albums: SpotifyAlbumSummary[];
    playlists: SpotifyPlaylistSummary[];
  }>({ tracks: [], artists: [], albums: [], playlists: [] });

  // Queue tab state
  const [queueInput, setQueueInput] = useState('');
  const [queueData, setQueueData] = useState<{
    currentlyPlaying: SpotifyTrackSummary | null;
    queue: SpotifyTrackSummary[];
  }>({ currentlyPlaying: null, queue: [] });

  // Playlists tab state
  const [playlists, setPlaylists] = useState<SpotifyPlaylistSummary[]>([]);
  const [newPlName, setNewPlName] = useState('');
  const [newPlDesc, setNewPlDesc] = useState('');
  const [newPlPublic, setNewPlPublic] = useState(false);
  const [creatingPl, setCreatingPl] = useState(false);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState('');

  // Insights tab state
  const [likedTracks, setLikedTracks] = useState<SpotifyTrackSummary[]>([]);
  const [recentTracks, setRecentTracks] = useState<Array<SpotifyTrackSummary & { playedAt: string }>>([]);
  const [topTracks, setTopTracks] = useState<SpotifyTrackSummary[]>([]);
  const [topArtists, setTopArtists] = useState<SpotifyArtistSummary[]>([]);
  const [timeRange, setTimeRange] = useState<'short_term' | 'medium_term' | 'long_term'>('short_term');

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const callbackUrlDisplay =
    typeof window !== 'undefined'
      ? `${window.location.origin}/auth/callback`
      : status?.redirectUri || '/auth/callback';

  const stopPopupPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const loadPlayerAndDevices = useCallback(async () => {
    try {
      const [playerRes, devRes] = await Promise.all([
        fetch('/api/spotify/player', { credentials: 'include' }),
        fetch('/api/spotify/devices', { credentials: 'include' }),
      ]);
      if (playerRes.ok) {
        const d = (await playerRes.json()) as { playback: SpotifyPlaybackState | null };
        setPlayback(d.playback);
        setPlayerError(null);
        if (d.playback?.device?.volumePercent !== null && d.playback?.device?.volumePercent !== undefined && !draggingVolume) {
          setVolumeDraft(d.playback.device.volumePercent);
        }
      } else {
        const err = (await playerRes.json().catch(() => ({}))) as { error?: string };
        setPlayerError(err.error || null);
      }
      if (devRes.ok) {
        const d = (await devRes.json()) as { devices: SpotifyDeviceSummary[] };
        setDevices(d.devices || []);
      }
    } catch {
      // Ignore transient poll failure
    }
  }, [draggingVolume]);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/spotify/status', { credentials: 'include' });
      if (!res.ok) return;
      const data = (await res.json()) as SpotifyStatus;
      setStatus(data);
      if (data.connected) {
        await loadPlayerAndDevices();
      } else {
        setPlayback(null);
        setDevices([]);
      }
    } catch {
      // Ignore transient network errors
    }
  }, [loadPlayerAndDevices]);

  const loadQueue = useCallback(async () => {
    if (!status?.connected) return;
    const res = await fetch('/api/spotify/queue', { credentials: 'include' });
    if (res.ok) {
      setQueueData((await res.json()) as { currentlyPlaying: SpotifyTrackSummary | null; queue: SpotifyTrackSummary[] });
    }
  }, [status?.connected]);

  const loadPlaylists = useCallback(async () => {
    if (!status?.connected) return;
    const res = await fetch('/api/spotify/playlists?limit=30', { credentials: 'include' });
    if (res.ok) {
      const d = (await res.json()) as { playlists: SpotifyPlaylistSummary[] };
      setPlaylists(d.playlists || []);
      if (!selectedPlaylistId && d.playlists?.[0]?.id) {
        setSelectedPlaylistId(d.playlists[0].id);
      }
    }
  }, [status?.connected, selectedPlaylistId]);

  const loadInsights = useCallback(async (range = timeRange) => {
    if (!status?.connected) return;
    const [libRes, histRes] = await Promise.all([
      fetch('/api/spotify/library?limit=25', { credentials: 'include' }),
      fetch(`/api/spotify/history?range=${encodeURIComponent(range)}`, { credentials: 'include' }),
    ]);
    if (libRes.ok) {
      const d = (await libRes.json()) as { tracks: SpotifyTrackSummary[] };
      setLikedTracks(d.tracks || []);
    }
    if (histRes.ok) {
      const d = (await histRes.json()) as {
        recent: Array<SpotifyTrackSummary & { playedAt: string }>;
        topTracks: SpotifyTrackSummary[];
        topArtists: SpotifyArtistSummary[];
      };
      setRecentTracks(d.recent || []);
      setTopTracks(d.topTracks || []);
      setTopArtists(d.topArtists || []);
    }
  }, [status?.connected, timeRange]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Poll live playback every 5s when connected
  useEffect(() => {
    if (!status?.connected) return;
    const id = window.setInterval(() => {
      void loadPlayerAndDevices();
    }, 5000);
    return () => window.clearInterval(id);
  }, [status?.connected, loadPlayerAndDevices]);

  useEffect(() => {
    if (!status?.connected) return;
    if (tab === 'queue') void loadQueue();
    if (tab === 'playlists') void loadPlaylists();
    if (tab === 'insights') void loadInsights(timeRange);
  }, [tab, status?.connected, loadQueue, loadPlaylists, loadInsights, timeRange]);

  // OAuth popup message listener — strict exact same-origin check
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        setOauthError(null);
        toast.success('Spotify connected! E.D.I.T.H. can now control your playback.');
        void loadStatus();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        const msg = String(event.data?.error || 'Spotify authentication failed.');
        setOauthError(msg);
        toast.error(msg);
      }
    };
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      stopPopupPolling();
    };
  }, [loadStatus]);

  const handleConnect = async () => {
    setOauthError(null);
    setConnecting(true);
    try {
      const resp = await fetch('/api/auth/spotify/url', { credentials: 'include' });
      const data = (await resp.json()) as { url?: string; error?: string };
      if (!resp.ok || !data.url) {
        setConnecting(false);
        setOauthError(data.error || 'Could not start Spotify sign-in.');
        toast.error(data.error || 'Could not start Spotify sign-in.');
        return;
      }

      const popup = window.open(data.url, 'spotify_oauth_popup', 'width=520,height=720');
      if (!popup) {
        setConnecting(false);
        setOauthError('Popup blocked. Allow popups for this site to connect Spotify.');
        toast.error('Please allow popups to connect Spotify.');
        return;
      }

      popupRef.current = popup;
      stopPopupPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPopupPolling();
        popupRef.current = null;
        setConnecting(false);
        await loadStatus();
      }, 500);
    } catch (err) {
      setConnecting(false);
      setOauthError((err as Error).message);
    }
  };

  const handleDisconnect = async () => {
    try {
      const resp = await fetch('/api/auth/spotify/logout', { method: 'POST', credentials: 'include' });
      if (resp.ok) {
        toast.success('Spotify session disconnected.');
        await loadStatus();
      } else {
        const d = (await resp.json().catch(() => ({}))) as { error?: string };
        toast.error(d.error || 'Disconnect failed');
      }
    } catch (err) {
      toast.error((err as Error).message);
    }
  };

  const copyCallbackUrl = async () => {
    try {
      await navigator.clipboard.writeText(callbackUrlDisplay);
      setCopiedUri(true);
      toast.success('Callback URL copied');
      window.setTimeout(() => setCopiedUri(false), 1800);
    } catch {
      toast.error('Clipboard unavailable');
    }
  };

  const callSpotifyMutation = async (path: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown, successMsg?: string) => {
    setBusy(true);
    try {
      const resp = await fetch(path, {
        method,
        credentials: 'include',
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const data = (await resp.json().catch(() => ({}))) as { error?: string; playing?: string; queued?: string; savedTrack?: string };
      if (!resp.ok) {
        toast.error(data.error || `Spotify action failed (${resp.status})`);
        setPlayerError(data.error || null);
        return null;
      }
      setPlayerError(null);
      if (successMsg) toast.success(successMsg);
      window.setTimeout(() => {
        void loadPlayerAndDevices();
      }, 350);
      return data;
    } catch (err) {
      toast.error((err as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!searchQuery.trim()) return;
    setSearching(true);
    try {
      const resp = await fetch(`/api/spotify/search?q=${encodeURIComponent(searchQuery.trim())}&limit=10`, {
        credentials: 'include',
      });
      const data = (await resp.json()) as {
        tracks?: SpotifyTrackSummary[];
        artists?: SpotifyArtistSummary[];
        albums?: SpotifyAlbumSummary[];
        playlists?: SpotifyPlaylistSummary[];
        error?: string;
      };
      if (!resp.ok) {
        toast.error(data.error || 'Spotify search failed');
        return;
      }
      setSearchResults({
        tracks: data.tracks || [],
        artists: data.artists || [],
        albums: data.albums || [],
        playlists: data.playlists || [],
      });
    } finally {
      setSearching(false);
    }
  };

  const handleAddQueue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!queueInput.trim()) return;
    const res = await callSpotifyMutation('/api/spotify/queue', 'POST', { query: queueInput.trim() });
    if (res) {
      toast.success(`Queued: ${res.queued || queueInput.trim()}`);
      setQueueInput('');
      void loadQueue();
    }
  };

  const handleCreatePlaylist = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPlName.trim()) return;
    setCreatingPl(true);
    try {
      const resp = await fetch('/api/spotify/playlists', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newPlName.trim(),
          description: newPlDesc.trim() || 'Created by E.D.I.T.H.',
          isPublic: newPlPublic,
        }),
      });
      const data = (await resp.json()) as { playlist?: SpotifyPlaylistSummary; error?: string };
      if (!resp.ok || !data.playlist) {
        toast.error(data.error || 'Failed to create playlist');
        return;
      }
      toast.success(`Created playlist "${data.playlist.name}"`);
      setNewPlName('');
      setNewPlDesc('');
      setNewPlPublic(false);
      await loadPlaylists();
    } finally {
      setCreatingPl(false);
    }
  };

  const handleAddTrackToSelectedPlaylist = async (trackUri: string, trackName: string) => {
    if (!selectedPlaylistId) {
      toast.error('Select or create a playlist in the Playlists tab first.');
      return;
    }
    const res = await callSpotifyMutation(
      `/api/spotify/playlists/${encodeURIComponent(selectedPlaylistId)}/tracks`,
      'POST',
      { uris: [trackUri] },
      `Added "${trackName}" to playlist`,
    );
    if (res && tab === 'playlists') void loadPlaylists();
  };

  const runQuickAction = async (action: (typeof QUICK_COMMANDS)[number]['action']) => {
    if (action === 'now_playing') {
      await loadPlayerAndDevices();
      if (playback?.track) toast.info(`Now playing: ${playback.track.name} — ${playback.track.artists.join(', ')}`);
      else toast.info('Nothing playing on Spotify right now.');
    } else if (action === 'next') {
      await callSpotifyMutation('/api/spotify/next', 'POST', {}, 'Skipped to next track');
    } else if (action === 'previous') {
      await callSpotifyMutation('/api/spotify/previous', 'POST', {}, 'Returned to previous track');
    } else if (action === 'pause') {
      await callSpotifyMutation('/api/spotify/pause', 'POST', {}, 'Paused Spotify');
    } else if (action === 'resume') {
      await callSpotifyMutation('/api/spotify/play', 'POST', {}, 'Resumed Spotify');
    } else if (action === 'vol50') {
      setVolumeDraft(50);
      await callSpotifyMutation('/api/spotify/volume', 'POST', { volumePercent: 50 }, 'Volume set to 50%');
    } else if (action === 'like') {
      const res = await callSpotifyMutation('/api/spotify/library/tracks', 'PUT', {});
      if (res) toast.success(`Saved to Liked Songs: ${res.savedTrack || 'Current track'}`);
    }
  };

  const cycleRepeat = () => {
    const next: SpotifyRepeatMode =
      playback?.repeatState === 'off'
        ? 'context'
        : playback?.repeatState === 'context'
          ? 'track'
          : 'off';
    void callSpotifyMutation('/api/spotify/repeat', 'POST', { state: next }, `Repeat: ${next}`);
  };

  const progressPct =
    playback?.track?.durationMs && playback.track.durationMs > 0
      ? Math.min(100, (playback.progressMs / playback.track.durationMs) * 100)
      : 0;

  return (
    <div className="p-4 sm:p-6 max-w-6xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <Disc3 size={22} style={{ color: '#1DB954' }} />
            <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight">Spotify Control Center</h2>
          </div>
          <p className="text-sm max-w-2xl" style={{ color: 'var(--color-text-secondary)' }}>
            Let E.D.I.T.H. change songs, search and play tracks, adjust volume, manage queues, create playlists, and save Liked Songs by voice or click.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium border cursor-pointer hover:opacity-85"
            style={{
              background: 'var(--color-surface)',
              borderColor: 'var(--color-border)',
              color: 'var(--color-text-secondary)',
            }}
          >
            <RefreshCw size={14} />
            <span>Refresh</span>
          </button>

          {status?.authSource === 'oauth_session' ? (
            <button
              type="button"
              onClick={() => void handleDisconnect()}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer hover:opacity-90"
              style={{
                borderColor: 'rgba(255,107,107,0.4)',
                color: '#ff6b6b',
                background: 'rgba(255,107,107,0.08)',
              }}
            >
              <LogOut size={14} />
              <span>Disconnect</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleConnect()}
              disabled={connecting || !status?.canStartOAuth}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer transition-opacity disabled:opacity-50"
              style={{ background: '#1DB954', color: '#06130b' }}
            >
              <Music2 size={14} />
              <span>{connecting ? 'Connecting…' : 'Connect Spotify'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Connection & Setup Card */}
      <section
        className="rounded-2xl border p-4 sm:p-5 space-y-3"
        style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {status?.connected ? (
              <CheckCircle2 size={18} style={{ color: '#1DB954' }} />
            ) : (
              <Music2 size={18} style={{ color: 'var(--color-text-tertiary)' }} />
            )}
            <div>
              <div className="text-sm font-semibold">
                {status?.connected
                  ? `Connected${status.profile?.displayName ? ` as ${status.profile.displayName}` : ''}`
                  : 'Spotify Not Connected'}
              </div>
              <div className="text-xs hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                {status ? AUTH_SOURCE_LABELS[status.authSource] : 'Checking server configuration…'}
                {status?.profile?.product ? ` · ${status.profile.product.toUpperCase()}` : ''}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] hud-mono">
            <span style={{ color: status?.hasClientId ? '#1DB954' : 'var(--color-text-tertiary)' }}>
              {status?.hasClientId ? '●' : '○'} CLIENT_ID
            </span>
            <span style={{ color: status?.hasClientSecret ? '#1DB954' : 'var(--color-text-tertiary)' }}>
              {status?.hasClientSecret ? '●' : '○'} CLIENT_SECRET
            </span>
            <span style={{ color: status?.hasEnvAccessToken || status?.hasEnvRefreshToken ? '#1DB954' : 'var(--color-text-tertiary)' }}>
              {status?.hasEnvAccessToken || status?.hasEnvRefreshToken ? '●' : '○'} TOKEN
            </span>
          </div>
        </div>

        {(oauthError || status?.error) && (
          <div
            role="alert"
            className="text-xs rounded-xl px-3 py-2 border"
            style={{ borderColor: 'rgba(255,107,107,0.35)', background: 'rgba(255,107,107,0.08)', color: '#ff8a8a' }}
          >
            {oauthError || status?.error}
          </div>
        )}

        {!status?.connected && (
          <div
            className="rounded-xl p-3.5 text-xs space-y-2 border"
            style={{ background: 'var(--color-bg)', borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
          >
            <div className="font-semibold" style={{ color: 'var(--color-text)' }}>
              Secure Server Setup (Settings → Secrets)
            </div>
            <p>
              Add <code className="hud-mono">SPOTIFY_CLIENT_ID</code>, <code className="hud-mono">SPOTIFY_CLIENT_SECRET</code>, and optionally your current <code className="hud-mono">SPOTIFY_ACCESS_TOKEN</code> (or <code className="hud-mono">SPOTIFY_REFRESH_TOKEN</code>) in <strong>Settings → Secrets</strong>. Credentials remain strictly on the server and are never stored in the browser.
            </p>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="hud-mono text-[11px]" style={{ color: 'var(--color-text-tertiary)' }}>
                Redirect URI:
              </span>
              <code
                className="px-2 py-1 rounded-lg border text-[11px] hud-mono break-all"
                style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text)' }}
              >
                {callbackUrlDisplay}
              </code>
              <button
                type="button"
                onClick={() => void copyCallbackUrl()}
                className="flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-medium cursor-pointer"
                style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
              >
                {copiedUri ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedUri ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Now Playing Control Deck */}
      <section
        className="rounded-2xl border p-4 sm:p-5 space-y-4"
        style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
      >
        <div className="flex flex-col md:flex-row md:items-center gap-5">
          {/* Album Art & Metadata */}
          <div className="flex items-center gap-4 flex-1 min-w-0">
            <div
              className="w-20 h-20 rounded-xl overflow-hidden shrink-0 border flex items-center justify-center"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)' }}
            >
              {playback?.track?.albumArtUrl ? (
                <img
                  src={playback.track.albumArtUrl}
                  alt={playback.track.album || playback.track.name}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Disc3 size={30} style={{ color: 'var(--color-text-tertiary)' }} />
              )}
            </div>
            <div className="min-w-0 space-y-1">
              <div className="text-[11px] uppercase tracking-wider hud-mono" style={{ color: playback?.isPlaying ? '#1DB954' : 'var(--color-text-tertiary)' }}>
                {playback?.isPlaying ? 'Now Playing' : playback?.track ? 'Paused' : 'Standby'}
              </div>
              <div className="text-base sm:text-lg font-display font-bold truncate">
                {playback?.track?.name || (status?.connected ? 'No active track' : 'Connect Spotify to control playback')}
              </div>
              <div className="text-xs sm:text-sm truncate" style={{ color: 'var(--color-text-secondary)' }}>
                {playback?.track
                  ? `${playback.track.artists.join(', ')}${playback.track.album ? ` · ${playback.track.album}` : ''}`
                  : status?.connected
                    ? 'Open Spotify on any device or search below to start music.'
                    : 'Voice commands like "skip song", "pause", and "play Starboy" work instantly once connected.'}
              </div>
              {playback?.track?.externalUrl && (
                <a
                  href={playback.track.externalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] hover:underline"
                  style={{ color: '#1DB954' }}
                >
                  <span>Open in Spotify</span>
                  <ExternalLink size={11} />
                </a>
              )}
            </div>
          </div>

          {/* Transport Buttons */}
          <div className="flex items-center justify-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => void callSpotifyMutation('/api/spotify/shuffle', 'POST', { state: !playback?.shuffleState }, `Shuffle ${!playback?.shuffleState ? 'on' : 'off'}`)}
              disabled={!status?.connected || busy}
              aria-label="Toggle shuffle"
              className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-40"
              style={{
                borderColor: playback?.shuffleState ? '#1DB954' : 'var(--color-border)',
                color: playback?.shuffleState ? '#1DB954' : 'var(--color-text-secondary)',
              }}
            >
              <Shuffle size={15} />
            </button>

            <button
              type="button"
              onClick={() => void callSpotifyMutation('/api/spotify/previous', 'POST', {}, 'Previous track')}
              disabled={!status?.connected || busy}
              aria-label="Previous track"
              className="w-10 h-10 rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-40"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
            >
              <SkipBack size={18} />
            </button>

            <button
              type="button"
              onClick={() =>
                void callSpotifyMutation(playback?.isPlaying ? '/api/spotify/pause' : '/api/spotify/play', 'POST', {})
              }
              disabled={!status?.connected || busy}
              aria-label={playback?.isPlaying ? 'Pause playback' : 'Resume playback'}
              className="w-12 h-12 rounded-2xl flex items-center justify-center cursor-pointer transition-transform hover:scale-105 disabled:opacity-40"
              style={{ background: '#1DB954', color: '#06130b' }}
            >
              {playback?.isPlaying ? <Pause size={22} /> : <Play size={22} />}
            </button>

            <button
              type="button"
              onClick={() => void callSpotifyMutation('/api/spotify/next', 'POST', {}, 'Skipped track')}
              disabled={!status?.connected || busy}
              aria-label="Next track"
              className="w-10 h-10 rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-40"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
            >
              <SkipForward size={18} />
            </button>

            <button
              type="button"
              onClick={cycleRepeat}
              disabled={!status?.connected || busy}
              aria-label={`Cycle repeat mode (currently ${playback?.repeatState || 'off'})`}
              className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-40"
              style={{
                borderColor: playback?.repeatState && playback.repeatState !== 'off' ? '#1DB954' : 'var(--color-border)',
                color: playback?.repeatState && playback.repeatState !== 'off' ? '#1DB954' : 'var(--color-text-secondary)',
              }}
            >
              {playback?.repeatState === 'track' ? <Repeat1 size={15} /> : <Repeat size={15} />}
            </button>

            <button
              type="button"
              onClick={() => {
                const tid = playback?.track?.id;
                void callSpotifyMutation('/api/spotify/library/tracks', 'PUT', tid ? { trackId: tid } : {}, 'Saved to Liked Songs');
              }}
              disabled={!status?.connected || !playback?.track || busy}
              aria-label="Like current track"
              className="w-9 h-9 rounded-xl border flex items-center justify-center cursor-pointer disabled:opacity-40"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
            >
              <Heart size={15} />
            </button>
          </div>
        </div>

        {/* Seek bar + Volume + Device Switcher */}
        <div className="space-y-3">
          <div className="flex items-center gap-3 text-xs hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
            <span>{formatTrackDuration(playback?.progressMs || 0)}</span>
            <button
              type="button"
              disabled={!status?.connected || !playback?.track?.durationMs}
              onClick={(e) => {
                if (!playback?.track?.durationMs) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                void callSpotifyMutation('/api/spotify/seek', 'POST', {
                  positionMs: Math.round(ratio * playback.track.durationMs),
                });
              }}
              aria-label="Seek track position"
              className="flex-1 h-2 rounded-full overflow-hidden cursor-pointer disabled:cursor-default relative"
              style={{ background: 'var(--color-bg)', border: '1px solid var(--color-border)' }}
            >
              <span
                className="block h-full transition-all"
                style={{ width: `${progressPct}%`, background: '#1DB954' }}
              />
            </button>
            <span>{formatTrackDuration(playback?.track?.durationMs || 0)}</span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
            {/* Volume slider */}
            <div className="flex items-center gap-2.5 min-w-[200px]">
              <button
                type="button"
                onClick={() => {
                  const next = volumeDraft === 0 ? 50 : 0;
                  setVolumeDraft(next);
                  void callSpotifyMutation('/api/spotify/volume', 'POST', { volumePercent: next });
                }}
                disabled={!status?.connected}
                aria-label={volumeDraft === 0 ? 'Unmute Spotify' : 'Mute Spotify'}
                className="cursor-pointer disabled:opacity-40"
                style={{ color: 'var(--color-text-secondary)' }}
              >
                {volumeDraft === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={volumeDraft}
                disabled={!status?.connected}
                aria-label="Spotify volume"
                onChange={(e) => {
                  setDraggingVolume(true);
                  setVolumeDraft(Number(e.target.value));
                }}
                onMouseUp={() => {
                  setDraggingVolume(false);
                  void callSpotifyMutation('/api/spotify/volume', 'POST', { volumePercent: volumeDraft });
                }}
                onTouchEnd={() => {
                  setDraggingVolume(false);
                  void callSpotifyMutation('/api/spotify/volume', 'POST', { volumePercent: volumeDraft });
                }}
                onKeyUp={() => {
                  setDraggingVolume(false);
                  void callSpotifyMutation('/api/spotify/volume', 'POST', { volumePercent: volumeDraft });
                }}
                className="w-36 accent-[#1DB954]"
              />
              <span className="text-xs hud-mono w-9" style={{ color: 'var(--color-text-tertiary)' }}>
                {volumeDraft}%
              </span>
            </div>

            {/* Active Device Switcher */}
            <div className="flex items-center gap-2">
              <Laptop2 size={15} style={{ color: 'var(--color-text-tertiary)' }} />
              <label htmlFor="spotify-device-select" className="sr-only">
                Spotify Playback Device
              </label>
              <select
                id="spotify-device-select"
                value={devices.find((d) => d.isActive)?.id || ''}
                disabled={!status?.connected || devices.length === 0}
                onChange={(e) => {
                  if (e.target.value) {
                    void callSpotifyMutation('/api/spotify/transfer', 'POST', { deviceId: e.target.value, play: true }, 'Transferred playback');
                  }
                }}
                className="px-2.5 py-1.5 rounded-lg border text-xs bg-transparent disabled:opacity-50"
                style={{ borderColor: 'var(--color-border)', color: 'var(--color-text)' }}
              >
                {devices.length === 0 ? (
                  <option value="">No active devices</option>
                ) : (
                  devices.map((d) => (
                    <option key={d.id || d.name} value={d.id || ''} style={{ background: '#0e141f' }}>
                      {d.name} ({d.type}){d.isActive ? ' · Active' : ''}
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          {playerError && (
            <div className="text-xs" style={{ color: '#f5a524' }}>
              {playerError}
            </div>
          )}
        </div>

        {/* Quick Voice Action Bar */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2" style={{ borderTop: '1px solid var(--color-border)' }}>
          <span className="inline-flex items-center gap-1 text-[11px] hud-mono mr-1" style={{ color: 'var(--color-text-tertiary)' }}>
            <Sparkles size={12} /> Quick actions:
          </span>
          {QUICK_COMMANDS.map((cmd) => (
            <button
              key={cmd.action}
              type="button"
              disabled={!status?.connected || busy}
              onClick={() => void runQuickAction(cmd.action)}
              className="px-2.5 py-1 rounded-lg border text-xs cursor-pointer transition-colors hover:opacity-90 disabled:opacity-40"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text-secondary)' }}
            >
              {cmd.label}
            </button>
          ))}
        </div>
      </section>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b pb-2" style={{ borderColor: 'var(--color-border)' }}>
        {(
          [
            { id: 'search', label: 'Search & Play', icon: Search },
            { id: 'queue', label: 'Queue', icon: ListMusic },
            { id: 'playlists', label: 'Playlists', icon: Disc3 },
            { id: 'insights', label: 'Liked & Insights', icon: Heart },
          ] as const
        ).map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer border transition-colors"
              style={{
                borderColor: active ? '#1DB954' : 'transparent',
                background: active ? 'rgba(29,185,84,0.12)' : 'transparent',
                color: active ? '#1DB954' : 'var(--color-text-secondary)',
              }}
            >
              <t.icon size={14} />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab Content */}
      {tab === 'search' && (
        <section className="space-y-4">
          <form onSubmit={handleSearch} className="flex gap-2">
            <div
              className="flex-1 flex items-center gap-2 px-3 py-2.5 rounded-xl border"
              style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
            >
              <Search size={15} style={{ color: 'var(--color-text-tertiary)' }} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search songs, artists, albums, or playlists on Spotify…"
                className="w-full bg-transparent outline-none text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={!status?.connected || searching || !searchQuery.trim()}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45"
              style={{ background: '#1DB954', color: '#06130b' }}
            >
              {searching ? 'Searching…' : 'Search'}
            </button>
          </form>

          {searchResults.tracks.length === 0 && searchResults.playlists.length === 0 ? (
            <div
              className="rounded-2xl border p-8 text-center text-sm"
              style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
            >
              {status?.connected
                ? 'Search any song, artist, album, or playlist to play immediately or add to your queue.'
                : 'Connect Spotify above to search your catalog and launch playback directly.'}
            </div>
          ) : (
            <div className="space-y-4">
              {searchResults.tracks.length > 0 && (
                <div
                  className="rounded-2xl border overflow-hidden"
                  style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
                >
                  <div className="px-4 py-2.5 text-xs font-semibold hud-mono border-b" style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-tertiary)' }}>
                    Tracks
                  </div>
                  <div className="divide-y" style={{ borderColor: 'var(--color-border)' }}>
                    {searchResults.tracks.map((tr) => (
                      <div key={tr.id} className="flex items-center gap-3 px-4 py-2.5">
                        <div className="w-10 h-10 rounded-lg overflow-hidden shrink-0 bg-black/20 flex items-center justify-center">
                          {tr.albumArtUrl ? (
                            <img src={tr.albumArtUrl} alt={tr.album} className="w-full h-full object-cover" />
                          ) : (
                            <Music2 size={14} style={{ color: 'var(--color-text-tertiary)' }} />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-sm font-medium truncate">{tr.name}</div>
                          <div className="text-xs truncate" style={{ color: 'var(--color-text-secondary)' }}>
                            {tr.artists.join(', ')} · {formatTrackDuration(tr.durationMs)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => void callSpotifyMutation('/api/spotify/play', 'POST', { uris: [tr.uri] }, `Playing ${tr.name}`)}
                            className="p-2 rounded-lg cursor-pointer"
                            style={{ background: '#1DB954', color: '#06130b' }}
                            aria-label={`Play ${tr.name}`}
                          >
                            <Play size={13} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void callSpotifyMutation('/api/spotify/queue', 'POST', { uri: tr.uri }, `Queued ${tr.name}`)}
                            className="p-2 rounded-lg border cursor-pointer"
                            style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
                            aria-label={`Queue ${tr.name}`}
                            title="Add to queue"
                          >
                            <Plus size={13} />
                          </button>
                          {selectedPlaylistId && (
                            <button
                              type="button"
                              onClick={() => void handleAddTrackToSelectedPlaylist(tr.uri, tr.name)}
                              className="px-2 py-1.5 rounded-lg border text-[11px] cursor-pointer"
                              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
                            >
                              + Playlist
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {searchResults.playlists.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {searchResults.playlists.map((pl) => (
                    <div
                      key={pl.id}
                      className="rounded-xl border p-3 flex items-center gap-3"
                      style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
                    >
                      <div className="w-12 h-12 rounded-lg overflow-hidden shrink-0 bg-black/20 flex items-center justify-center">
                        {pl.imageUrl ? (
                          <img src={pl.imageUrl} alt={pl.name} className="w-full h-full object-cover" />
                        ) : (
                          <Disc3 size={18} style={{ color: 'var(--color-text-tertiary)' }} />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-sm font-medium truncate">{pl.name}</div>
                        <div className="text-xs truncate" style={{ color: 'var(--color-text-secondary)' }}>
                          {pl.owner} · {pl.trackCount} tracks
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void callSpotifyMutation('/api/spotify/play', 'POST', { contextUri: pl.uri }, `Playing ${pl.name}`)}
                        className="p-2 rounded-lg cursor-pointer shrink-0"
                        style={{ background: '#1DB954', color: '#06130b' }}
                        aria-label={`Play playlist ${pl.name}`}
                      >
                        <Play size={13} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {tab === 'queue' && (
        <section className="space-y-4">
          <form onSubmit={handleAddQueue} className="flex gap-2">
            <input
              type="text"
              value={queueInput}
              onChange={(e) => setQueueInput(e.target.value)}
              placeholder="Song name or Spotify URL to add to queue…"
              className="flex-1 px-3 py-2.5 rounded-xl border text-sm bg-transparent outline-none"
              style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
            />
            <button
              type="submit"
              disabled={!status?.connected || !queueInput.trim()}
              className="px-4 py-2.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45"
              style={{ background: '#1DB954', color: '#06130b' }}
            >
              Add to Queue
            </button>
          </form>

          <div
            className="rounded-2xl border overflow-hidden"
            style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
          >
            <div className="px-4 py-2.5 flex items-center justify-between border-b" style={{ borderColor: 'var(--color-border)' }}>
              <span className="text-xs font-semibold hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                Upcoming Queue ({queueData.queue.length})
              </span>
              <button
                type="button"
                onClick={() => void loadQueue()}
                disabled={!status?.connected}
                className="text-xs cursor-pointer disabled:opacity-40"
                style={{ color: '#1DB954' }}
              >
                Refresh Queue
              </button>
            </div>
            {queueData.queue.length === 0 ? (
              <div className="p-8 text-center text-sm" style={{ color: 'var(--color-text-secondary)' }}>
                {status?.connected ? 'Your upcoming Spotify queue is empty.' : 'Connect Spotify to view and manage your queue.'}
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--color-border)' }}>
                {queueData.queue.slice(0, 20).map((tr, i) => (
                  <div key={`${tr.id}-${i}`} className="flex items-center gap-3 px-4 py-2.5">
                    <span className="text-xs hud-mono w-6" style={{ color: 'var(--color-text-tertiary)' }}>
                      {i + 1}
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate">{tr.name}</div>
                      <div className="text-xs truncate" style={{ color: 'var(--color-text-secondary)' }}>
                        {tr.artists.join(', ')}
                      </div>
                    </div>
                    <span className="text-xs hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                      {formatTrackDuration(tr.durationMs)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}

      {tab === 'playlists' && (
        <section className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Create Playlist Form */}
          <form
            onSubmit={handleCreatePlaylist}
            className="rounded-2xl border p-4 space-y-3 h-fit"
            style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
          >
            <div className="text-sm font-display font-semibold">Create Playlist</div>
            <input
              type="text"
              value={newPlName}
              onChange={(e) => setNewPlName(e.target.value)}
              placeholder="Playlist name"
              className="w-full px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
              style={{ borderColor: 'var(--color-border)' }}
            />
            <textarea
              rows={2}
              value={newPlDesc}
              onChange={(e) => setNewPlDesc(e.target.value)}
              placeholder="Description (optional)"
              className="w-full px-3 py-2 rounded-xl border text-sm bg-transparent outline-none resize-none"
              style={{ borderColor: 'var(--color-border)' }}
            />
            <label className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--color-text-secondary)' }}>
              <input type="checkbox" checked={newPlPublic} onChange={(e) => setNewPlPublic(e.target.checked)} />
              <span>Make playlist public</span>
            </label>
            <button
              type="submit"
              disabled={!status?.connected || creatingPl || !newPlName.trim()}
              className="w-full py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45"
              style={{ background: '#1DB954', color: '#06130b' }}
            >
              {creatingPl ? 'Creating…' : 'Create on Spotify'}
            </button>
          </form>

          {/* Playlist Grid */}
          <div className="lg:col-span-2 space-y-3">
            {playlists.length === 0 ? (
              <div
                className="rounded-2xl border p-8 text-center text-sm"
                style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
              >
                {status?.connected ? 'No playlists found on your account.' : 'Connect Spotify to browse and play your playlists.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {playlists.map((pl) => {
                  const selected = selectedPlaylistId === pl.id;
                  return (
                    <div
                      key={pl.id}
                      className="rounded-xl border p-3 flex items-center gap-3"
                      style={{
                        background: 'var(--color-surface)',
                        borderColor: selected ? '#1DB954' : 'var(--color-border)',
                      }}
                    >
                      <div className="w-12 h-12 rounded-lg overflow-hidden shrink-0 bg-black/20 flex items-center justify-center">
                        {pl.imageUrl ? (
                          <img src={pl.imageUrl} alt={pl.name} className="w-full h-full object-cover" />
                        ) : (
                          <Disc3 size={18} style={{ color: 'var(--color-text-tertiary)' }} />
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedPlaylistId(pl.id)}
                        className="flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <div className="text-sm font-semibold truncate">{pl.name}</div>
                        <div className="text-xs truncate" style={{ color: 'var(--color-text-secondary)' }}>
                          {pl.trackCount} tracks · {pl.isPublic ? 'Public' : 'Private'}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => void callSpotifyMutation('/api/spotify/play', 'POST', { contextUri: pl.uri }, `Playing ${pl.name}`)}
                        className="p-2 rounded-lg cursor-pointer shrink-0"
                        style={{ background: '#1DB954', color: '#06130b' }}
                        aria-label={`Play ${pl.name}`}
                      >
                        <Play size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      )}

      {tab === 'insights' && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            {(
              [
                { id: 'short_term', label: 'Last 4 Weeks' },
                { id: 'medium_term', label: 'Last 6 Months' },
                { id: 'long_term', label: 'All Time' },
              ] as const
            ).map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setTimeRange(r.id)}
                className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                style={{
                  borderColor: timeRange === r.id ? '#1DB954' : 'var(--color-border)',
                  color: timeRange === r.id ? '#1DB954' : 'var(--color-text-secondary)',
                }}
              >
                {r.label}
              </button>
            ))}
          </div>

          {!status?.connected ? (
            <div
              className="rounded-2xl border p-8 text-center text-sm"
              style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
            >
              Connect Spotify to inspect your Liked Songs, recently played history, and top artists/tracks.
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-2xl border p-4 space-y-2.5" style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}>
                <div className="text-sm font-display font-semibold">Liked Songs ({likedTracks.length})</div>
                <div className="space-y-1.5 max-h-72 overflow-y-auto">
                  {likedTracks.map((tr) => (
                    <div key={tr.id} className="flex items-center justify-between gap-2 text-xs py-1">
                      <div className="min-w-0">
                        <div className="font-medium truncate">{tr.name}</div>
                        <div className="truncate" style={{ color: 'var(--color-text-secondary)' }}>
                          {tr.artists.join(', ')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void callSpotifyMutation('/api/spotify/play', 'POST', { uris: [tr.uri] }, `Playing ${tr.name}`)}
                        className="p-1.5 rounded-lg cursor-pointer shrink-0"
                        style={{ background: 'rgba(29,185,84,0.16)', color: '#1DB954' }}
                        aria-label={`Play ${tr.name}`}
                      >
                        <Play size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border p-4 space-y-2.5" style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}>
                <div className="text-sm font-display font-semibold">Top Tracks</div>
                <div className="space-y-1.5 max-h-72 overflow-y-auto">
                  {topTracks.map((tr, i) => (
                    <div key={tr.id} className="flex items-center justify-between gap-2 text-xs py-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="hud-mono w-5" style={{ color: 'var(--color-text-tertiary)' }}>{i + 1}</span>
                        <div className="min-w-0">
                          <div className="font-medium truncate">{tr.name}</div>
                          <div className="truncate" style={{ color: 'var(--color-text-secondary)' }}>
                            {tr.artists.join(', ')}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void callSpotifyMutation('/api/spotify/play', 'POST', { uris: [tr.uri] }, `Playing ${tr.name}`)}
                        className="p-1.5 rounded-lg cursor-pointer shrink-0"
                        style={{ background: 'rgba(29,185,84,0.16)', color: '#1DB954' }}
                        aria-label={`Play ${tr.name}`}
                      >
                        <Play size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border p-4 space-y-2.5" style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}>
                <div className="text-sm font-display font-semibold">Top Artists</div>
                <div className="flex flex-wrap gap-2">
                  {topArtists.map((ar) => (
                    <button
                      key={ar.id}
                      type="button"
                      onClick={() => void callSpotifyMutation('/api/spotify/play', 'POST', { contextUri: ar.uri }, `Playing ${ar.name}`)}
                      className="px-3 py-1.5 rounded-xl border text-xs cursor-pointer hover:opacity-90"
                      style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)', color: 'var(--color-text)' }}
                    >
                      {ar.name}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded-2xl border p-4 space-y-2.5" style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}>
                <div className="text-sm font-display font-semibold">Recently Played</div>
                <div className="space-y-1.5 max-h-56 overflow-y-auto">
                  {recentTracks.map((tr, i) => (
                    <div key={`${tr.id}-${tr.playedAt}-${i}`} className="flex items-center justify-between gap-2 text-xs py-1">
                      <div className="min-w-0">
                        <div className="font-medium truncate">{tr.name}</div>
                        <div className="truncate" style={{ color: 'var(--color-text-secondary)' }}>
                          {tr.artists.join(', ')}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void callSpotifyMutation('/api/spotify/play', 'POST', { uris: [tr.uri] }, `Playing ${tr.name}`)}
                        className="p-1.5 rounded-lg cursor-pointer shrink-0"
                        style={{ background: 'rgba(29,185,84,0.16)', color: '#1DB954' }}
                        aria-label={`Play ${tr.name}`}
                      >
                        <Play size={12} />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
