import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  ChevronDown,
  Disc3,
  ExternalLink,
  Heart,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { computeProgressPercent, formatTrackDuration } from '../lib/spotify';
import { spotifyMiniActions, useSpotifyPlayer } from '../lib/useSpotifyPlayer';

interface SpotifyMiniPlayerProps {
  variant: 'bar' | 'hud';
  folded?: boolean;
  onToggleFold?: () => void;
}

export function SpotifyMiniPlayer({ variant, folded = false, onToggleFold }: SpotifyMiniPlayerProps) {
  const navigate = useNavigate();
  const { status, playback, busy } = useSpotifyPlayer();
  const [volDraft, setVolDraft] = useState<number>(50);
  const [draggingVol, setDraggingVol] = useState(false);

  useEffect(() => {
    if (!draggingVol && typeof playback?.device?.volumePercent === 'number') {
      setVolDraft(playback.device.volumePercent);
    }
  }, [playback?.device?.volumePercent, draggingVol]);

  const connected = Boolean(status?.connected);
  const track = playback?.track ?? null;
  const isPlaying = Boolean(playback?.isPlaying);
  const progressPct = track ? computeProgressPercent(playback?.progressMs ?? 0, track.durationMs) : 0;

  if (variant === 'hud') {
    return (
      <aside className={`jv-panel jv-spotify ${folded ? 'jv-folded' : ''}`} aria-label="Spotify player">
        <div className="jv-panel-head gap-2">
          <button type="button" className="jv-fold min-w-0 flex-1 overflow-hidden" onClick={onToggleFold} aria-expanded={!folded}>
            <span className="inline-flex items-center gap-1.5 shrink-0">
              <Disc3 size={13} style={{ color: connected ? '#1DB954' : 'currentColor' }} aria-hidden="true" />
              <h2>Spotify</h2>
            </span>
            <span className="jv-sum truncate min-w-0 flex-1 text-right">
              {track ? track.name : connected ? 'Ready' : 'Standby'}
            </span>
            <ChevronDown className="jv-chev shrink-0" size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="jv-tiny-btn shrink-0"
            onClick={() => navigate('/spotify')}
            title="Open Spotify Control Center"
          >
            Open
          </button>
        </div>

        <div className="jv-body">
          <div className="mt-2 space-y-2">
            {!connected ? (
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs leading-snug" style={{ color: 'var(--muted)' }}>
                  Connect Spotify to see &amp; control tracks here.
                </span>
                <button
                  type="button"
                  onClick={() => navigate('/spotify')}
                  className="shrink-0 px-2.5 py-1 rounded-lg text-[11px] font-semibold cursor-pointer"
                  style={{ background: '#1DB954', color: '#06130b' }}
                >
                  Setup
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center gap-2 min-w-0">
                  <div
                    className="w-9 h-9 rounded-lg overflow-hidden shrink-0 border flex items-center justify-center"
                    style={{ borderColor: 'var(--line)', background: 'rgba(0,0,0,0.28)' }}
                  >
                    {track?.albumArtUrl ? (
                      <img src={track.albumArtUrl} alt={track.album || track.name} className="w-full h-full object-cover" />
                    ) : (
                      <Disc3 size={15} style={{ color: '#1DB954' }} />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold truncate leading-tight" title={track?.name || 'No active track'}>
                      {track?.name || 'No active track'}
                    </div>
                    <div className="text-[11px] truncate leading-tight mt-0.5" style={{ color: 'var(--muted)' }}>
                      {track ? track.artists.join(', ') : 'Open Spotify on a device'}
                    </div>
                  </div>
                  {track?.externalUrl && (
                    <a
                      href={track.externalUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Open track in Spotify"
                      className="p-1 opacity-75 hover:opacity-100"
                      style={{ color: '#1DB954' }}
                    >
                      <ExternalLink size={12} />
                    </a>
                  )}
                </div>

                <div className="space-y-0.5">
                  <div className="h-1 rounded-full overflow-hidden" style={{ background: 'var(--line)' }}>
                    <div className="h-full transition-all" style={{ width: `${progressPct}%`, background: '#1DB954' }} />
                  </div>
                  <div className="flex items-center justify-between text-[10px] hud-mono" style={{ color: 'var(--muted)' }}>
                    <span>{formatTrackDuration(playback?.progressMs ?? 0)}</span>
                    <span>{formatTrackDuration(track?.durationMs ?? 0)}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void spotifyMiniActions.previous()}
                      aria-label="Previous Spotify track"
                      className="w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer disabled:opacity-40"
                      style={{ borderColor: 'var(--line)', color: 'var(--text)' }}
                    >
                      <SkipBack size={13} />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void spotifyMiniActions.togglePlay()}
                      aria-label={isPlaying ? 'Pause Spotify' : 'Play Spotify'}
                      className="w-8 h-7 rounded-lg flex items-center justify-center cursor-pointer disabled:opacity-40"
                      style={{ background: '#1DB954', color: '#06130b' }}
                    >
                      {isPlaying ? <Pause size={13} /> : <Play size={13} />}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void spotifyMiniActions.next()}
                      aria-label="Next Spotify track"
                      className="w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer disabled:opacity-40"
                      style={{ borderColor: 'var(--line)', color: 'var(--text)' }}
                    >
                      <SkipForward size={13} />
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={busy || !track}
                      onClick={() => void spotifyMiniActions.likeCurrent()}
                      aria-label="Save track to Liked Songs"
                      className="w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer disabled:opacity-40"
                      style={{ borderColor: 'var(--line)', color: 'var(--muted)' }}
                    >
                      <Heart size={12} />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        const next = volDraft === 0 ? 50 : 0;
                        setVolDraft(next);
                        void spotifyMiniActions.setVolume(next);
                      }}
                      aria-label={volDraft === 0 ? 'Unmute Spotify' : 'Mute Spotify'}
                      className="w-7 h-7 rounded-lg border flex items-center justify-center cursor-pointer disabled:opacity-40"
                      style={{ borderColor: 'var(--line)', color: 'var(--muted)' }}
                    >
                      {volDraft === 0 ? <VolumeX size={12} /> : <Volume2 size={12} />}
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </aside>
    );
  }

  // Docked horizontal bar shown across every Workspace tab (except /spotify)
  return (
    <div
      role="region"
      aria-label="Spotify Mini Player"
      className="relative shrink-0 h-14 px-3 sm:px-4 flex items-center justify-between gap-3 border-t backdrop-blur-md"
      style={{
        background: 'var(--color-bg-secondary)',
        borderColor: 'var(--color-border)',
      }}
    >
      {/* Thin top playback progress line */}
      <div className="absolute left-0 right-0 top-0 h-[2px]" style={{ background: 'transparent' }}>
        <div
          className="h-full transition-all"
          style={{ width: `${connected ? progressPct : 0}%`, background: '#1DB954' }}
        />
      </div>

      {/* Left: Art + Track / Standby */}
      <div className="flex items-center gap-2.5 min-w-0 flex-1 max-w-xs">
        <div
          className="w-9 h-9 rounded-lg overflow-hidden shrink-0 border flex items-center justify-center"
          style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg)' }}
        >
          {track?.albumArtUrl ? (
            <img src={track.albumArtUrl} alt={track.album || track.name} className="w-full h-full object-cover" />
          ) : (
            <Disc3 size={16} style={{ color: connected ? '#1DB954' : 'var(--color-text-tertiary)' }} />
          )}
        </div>
        <div className="min-w-0">
          <div className="text-xs font-semibold truncate" style={{ color: 'var(--color-text)' }}>
            {track ? track.name : connected ? 'Spotify · Idle' : 'Spotify · Standby'}
          </div>
          <div className="text-[11px] truncate" style={{ color: 'var(--color-text-secondary)' }}>
            {track
              ? track.artists.join(', ')
              : connected
                ? 'Open Spotify on a device to play'
                : 'Connect to play & switch tracks everywhere'}
          </div>
        </div>
      </div>

      {/* Center: Transport */}
      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <button
          type="button"
          disabled={!connected || busy}
          onClick={() => void spotifyMiniActions.previous()}
          aria-label="Previous Spotify track"
          className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer disabled:opacity-40"
          style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
        >
          <SkipBack size={14} />
        </button>
        <button
          type="button"
          disabled={!connected || busy}
          onClick={() => void spotifyMiniActions.togglePlay()}
          aria-label={isPlaying ? 'Pause Spotify playback' : 'Resume Spotify playback'}
          className="w-9 h-9 rounded-xl flex items-center justify-center cursor-pointer transition-transform hover:scale-105 disabled:opacity-40"
          style={{ background: '#1DB954', color: '#06130b' }}
        >
          {isPlaying ? <Pause size={15} /> : <Play size={15} />}
        </button>
        <button
          type="button"
          disabled={!connected || busy}
          onClick={() => void spotifyMiniActions.next()}
          aria-label="Next Spotify track"
          className="w-8 h-8 rounded-lg border flex items-center justify-center cursor-pointer disabled:opacity-40"
          style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
        >
          <SkipForward size={14} />
        </button>
        {track && (
          <span className="hidden md:inline text-[11px] hud-mono pl-1.5" style={{ color: 'var(--color-text-tertiary)' }}>
            {formatTrackDuration(playback?.progressMs ?? 0)} / {formatTrackDuration(track.durationMs)}
          </span>
        )}
      </div>

      {/* Right: Volume + Like + Open Spotify */}
      <div className="flex items-center justify-end gap-2 flex-1 max-w-xs">
        {connected && (
          <>
            <button
              type="button"
              disabled={busy || !track}
              onClick={() => void spotifyMiniActions.likeCurrent()}
              aria-label="Like current track"
              className="hidden sm:flex w-8 h-8 rounded-lg border items-center justify-center cursor-pointer disabled:opacity-40"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
            >
              <Heart size={13} />
            </button>

            <div className="hidden md:flex items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const next = volDraft === 0 ? 50 : 0;
                  setVolDraft(next);
                  void spotifyMiniActions.setVolume(next);
                }}
                aria-label={volDraft === 0 ? 'Unmute Spotify' : 'Mute Spotify'}
                className="cursor-pointer disabled:opacity-40"
                style={{ color: 'var(--color-text-secondary)' }}
              >
                {volDraft === 0 ? <VolumeX size={14} /> : <Volume2 size={14} />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                value={volDraft}
                aria-label="Spotify mini player volume"
                onChange={(e) => {
                  setDraggingVol(true);
                  setVolDraft(Number(e.target.value));
                }}
                onMouseUp={() => {
                  setDraggingVol(false);
                  void spotifyMiniActions.setVolume(volDraft);
                }}
                onTouchEnd={() => {
                  setDraggingVol(false);
                  void spotifyMiniActions.setVolume(volDraft);
                }}
                onKeyUp={() => {
                  setDraggingVol(false);
                  void spotifyMiniActions.setVolume(volDraft);
                }}
                className="w-20 accent-[#1DB954]"
              />
            </div>
          </>
        )}

        <button
          type="button"
          onClick={() => navigate('/spotify')}
          className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer border shrink-0 transition-opacity hover:opacity-90"
          style={
            connected
              ? {
                  borderColor: 'var(--color-border)',
                  background: 'var(--color-surface)',
                  color: 'var(--color-text-secondary)',
                }
              : {
                  borderColor: '#1DB954',
                  background: 'rgba(29,185,84,0.14)',
                  color: '#1DB954',
                }
          }
        >
          {connected ? 'Spotify' : 'Connect'}
        </button>
      </div>
    </div>
  );
}
