/**
 * Shared singleton Spotify playback store for mini-players across Voice HUD and all Workspace tabs.
 * Uses a single reference-counted polling loop so multiple mounted widgets never duplicate API traffic.
 */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import type { SpotifyPlaybackState } from './spotify';

export interface SpotifyMiniStatus {
  connected: boolean;
  authSource: 'oauth_session' | 'env_refresh_token' | 'env_access_token' | 'none';
  canStartOAuth: boolean;
  profile?: { displayName?: string; id?: string; product?: string };
  error?: string;
}

interface Snapshot {
  status: SpotifyMiniStatus | null;
  playback: SpotifyPlaybackState | null;
  busy: boolean;
  lastError: string | null;
  loaded: boolean;
}

let state: Snapshot = {
  status: null,
  playback: null,
  busy: false,
  lastError: null,
  loaded: false,
};

const listeners = new Set<() => void>();
let subscriberCount = 0;
let pollTimer: number | null = null;
let progressTimer: number | null = null;
let inflight = false;

function emit() {
  for (const fn of listeners) fn();
}

function updateState(patch: Partial<Snapshot>) {
  state = { ...state, ...patch };
  emit();
}

async function fetchPlayerOnly() {
  if (!state.status?.connected) return;
  try {
    const res = await fetch('/api/spotify/player', { credentials: 'include' });
    if (res.ok) {
      const data = (await res.json()) as { playback: SpotifyPlaybackState | null };
      updateState({ playback: data.playback, lastError: null });
    } else if (res.status === 401) {
      // Token expired or disconnected
      updateState({
        playback: null,
        status: state.status ? { ...state.status, connected: false, authSource: 'none' } : null,
      });
    } else {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      updateState({ lastError: d.error || null });
    }
  } catch {
    // Ignore transient poll errors
  }
}

export async function refreshSpotifyGlobal(): Promise<void> {
  if (inflight) return;
  inflight = true;
  try {
    const res = await fetch('/api/auth/spotify/status', { credentials: 'include' });
    if (!res.ok) {
      updateState({ loaded: true });
      return;
    }
    const status = (await res.json()) as SpotifyMiniStatus;
    updateState({ status, loaded: true, lastError: status.error || null });
    if (status.connected) {
      await fetchPlayerOnly();
    } else {
      updateState({ playback: null });
    }
  } catch {
    updateState({ loaded: true });
  } finally {
    inflight = false;
  }
}

function ensureTimers() {
  if (pollTimer === null) {
    pollTimer = window.setInterval(() => {
      if (state.status?.connected) {
        void fetchPlayerOnly();
      }
    }, 5000);
  }
  if (progressTimer === null) {
    progressTimer = window.setInterval(() => {
      const pb = state.playback;
      if (!pb?.isPlaying || !pb.track?.durationMs) return;
      const nextProgress = Math.min(pb.track.durationMs, pb.progressMs + 1000);
      if (nextProgress !== pb.progressMs) {
        updateState({ playback: { ...pb, progressMs: nextProgress } });
      }
    }, 1000);
  }
}

function clearTimers() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  if (progressTimer !== null) {
    window.clearInterval(progressTimer);
    progressTimer = null;
  }
}

async function runAction(
  path: string,
  method: 'POST' | 'PUT',
  body?: unknown,
  successMsg?: string,
) {
  updateState({ busy: true });
  try {
    const resp = await fetch(path, {
      method,
      credentials: 'include',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await resp.json().catch(() => ({}))) as { error?: string; savedTrack?: string };
    if (!resp.ok) {
      const msg = data.error || `Spotify action failed (${resp.status})`;
      toast.error(msg);
      updateState({ lastError: msg });
      return false;
    }
    updateState({ lastError: null });
    if (successMsg) toast.success(successMsg);
    window.setTimeout(() => {
      void fetchPlayerOnly();
    }, 350);
    return true;
  } catch (err) {
    toast.error((err as Error).message);
    return false;
  } finally {
    updateState({ busy: false });
  }
}

export const spotifyMiniActions = {
  refresh: () => refreshSpotifyGlobal(),
  togglePlay: () => {
    const playing = state.playback?.isPlaying;
    return runAction(playing ? '/api/spotify/pause' : '/api/spotify/play', 'POST', {});
  },
  next: () => runAction('/api/spotify/next', 'POST', {}, 'Skipped to next track'),
  previous: () => runAction('/api/spotify/previous', 'POST', {}, 'Previous track'),
  setVolume: (percent: number) =>
    runAction('/api/spotify/volume', 'POST', { volumePercent: Math.max(0, Math.min(100, Math.round(percent))) }),
  likeCurrent: () => {
    const tid = state.playback?.track?.id;
    return runAction('/api/spotify/library/tracks', 'PUT', tid ? { trackId: tid } : {}, 'Saved to Liked Songs');
  },
};

export function useSpotifyPlayer(): Snapshot {
  const [snap, setSnap] = useState<Snapshot>(state);

  useEffect(() => {
    const listener = () => setSnap(state);
    listeners.add(listener);
    subscriberCount += 1;

    if (subscriberCount === 1) {
      ensureTimers();
      void refreshSpotifyGlobal();
    } else {
      setSnap(state);
    }

    return () => {
      listeners.delete(listener);
      subscriberCount = Math.max(0, subscriberCount - 1);
      if (subscriberCount === 0) {
        clearTimers();
      }
    };
  }, []);

  return snap;
}
