/**
 * Pure Spotify helpers: validation, intent parsing, URL sanitization, playback mapping,
 * PKCE OAuth URL builder, and safe human-readable error formatting.
 * Zero side effects — safe in server, browser, and node:test.
 */

export const SPOTIFY_SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'user-read-currently-playing',
  'user-read-recently-played',
  'user-top-read',
  'playlist-read-private',
  'playlist-read-collaborative',
  'playlist-modify-private',
  'playlist-modify-public',
  'user-library-read',
  'user-library-modify',
  'user-read-private',
  'user-read-email',
] as const;

export type SpotifyRepeatMode = 'off' | 'track' | 'context';
export type SpotifyEntityType = 'track' | 'album' | 'artist' | 'playlist' | 'show' | 'episode';

export interface SpotifyTrackSummary {
  id: string;
  uri: string;
  name: string;
  artists: string[];
  album: string;
  albumArtUrl: string | null;
  durationMs: number;
  externalUrl: string | null;
  explicit?: boolean;
}

export interface SpotifyDeviceSummary {
  id: string | null;
  name: string;
  type: string;
  isActive: boolean;
  isRestricted: boolean;
  volumePercent: number | null;
}

export interface SpotifyPlaybackState {
  isPlaying: boolean;
  progressMs: number;
  shuffleState: boolean;
  repeatState: SpotifyRepeatMode;
  track: SpotifyTrackSummary | null;
  device: SpotifyDeviceSummary | null;
  contextUri: string | null;
  updatedAt: number;
}

export interface SpotifyPlaylistSummary {
  id: string;
  uri: string;
  name: string;
  description: string;
  imageUrl: string | null;
  owner: string;
  trackCount: number;
  isPublic: boolean;
  externalUrl: string | null;
}

export interface SpotifyArtistSummary {
  id: string;
  uri: string;
  name: string;
  genres: string[];
  imageUrl: string | null;
  followers: number;
  externalUrl: string | null;
}

export interface SpotifyAlbumSummary {
  id: string;
  uri: string;
  name: string;
  artists: string[];
  releaseDate: string;
  totalTracks: number;
  imageUrl: string | null;
  externalUrl: string | null;
}

export type SpotifyVoiceIntent =
  | { action: 'now_playing' }
  | { action: 'pause' }
  | { action: 'resume' }
  | { action: 'next' }
  | { action: 'previous' }
  | { action: 'volume_set'; percent: number }
  | { action: 'volume_delta'; delta: number }
  | { action: 'mute' }
  | { action: 'shuffle'; state: boolean }
  | { action: 'repeat'; state: SpotifyRepeatMode }
  | { action: 'like_current' }
  | { action: 'play_query'; query: string }
  | { action: 'queue_query'; query: string };

const SPOTIFY_ID_RE = /^[A-Za-z0-9]{10,40}$/;
const SPOTIFY_URI_RE = /^spotify:(track|album|artist|playlist|show|episode):([A-Za-z0-9]{10,40})$/;

export function validateSpotifyId(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  return SPOTIFY_ID_RE.test(trimmed) ? trimmed : null;
}

export function parseSpotifyUriOrUrl(
  raw: string,
): { type: SpotifyEntityType; id: string; uri: string } | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;

  const uriMatch = SPOTIFY_URI_RE.exec(trimmed);
  if (uriMatch) {
    const type = uriMatch[1] as SpotifyEntityType;
    const id = uriMatch[2];
    return { type, id, uri: `spotify:${type}:${id}` };
  }

  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'open.spotify.com') {
      return null;
    }
    const parts = url.pathname
      .split('/')
      .filter(Boolean)
      .filter((p) => !/^intl-[a-z]{2}$/i.test(p));
    if (parts.length < 2) return null;
    const [typeRaw, idRaw] = parts;
    const allowed: SpotifyEntityType[] = ['track', 'album', 'artist', 'playlist', 'show', 'episode'];
    if (!allowed.includes(typeRaw as SpotifyEntityType)) return null;
    const id = validateSpotifyId(idRaw);
    if (!id) return null;
    const type = typeRaw as SpotifyEntityType;
    return { type, id, uri: `spotify:${type}:${id}` };
  } catch {
    return null;
  }
}

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function clampSeekMs(positionMs: number, durationMs?: number): number {
  const clean = Number.isFinite(positionMs) ? Math.max(0, Math.round(positionMs)) : 0;
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0) {
    return Math.min(clean, Math.max(0, Math.round(durationMs)));
  }
  return clean;
}

export function formatTrackDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function computeProgressPercent(progressMs: number, durationMs: number): number {
  if (!Number.isFinite(progressMs) || !Number.isFinite(durationMs) || durationMs <= 0) return 0;
  return Math.max(0, Math.min(100, (progressMs / durationMs) * 100));
}

export function shouldShowSpotifyMiniBar(pathname: string): boolean {
  const clean = String(pathname || '/').replace(/\/+$/, '') || '/';
  return clean !== '/spotify';
}

/** Restricts external Spotify links and album art URLs strictly to trusted HTTPS Spotify hosts. */
export function sanitizeExternalSpotifyUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    const allowed =
      host === 'open.spotify.com' ||
      host === 'i.scdn.co' ||
      host.endsWith('.scdn.co') ||
      host.endsWith('.spotifycdn.com') ||
      host === 'image-cdn-ak.spotifycdn.com' ||
      host === 'image-cdn-fa.spotifycdn.com';
    return allowed ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function mapSpotifyTrack(raw: unknown): SpotifyTrackSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '';
  const name = typeof r.name === 'string' ? r.name : '';
  if (!name) return null;

  const artistsArr = Array.isArray(r.artists)
    ? r.artists
        .map((a) => (a && typeof a === 'object' ? String((a as Record<string, unknown>).name || '') : ''))
        .filter(Boolean)
    : [];

  const albumObj = r.album && typeof r.album === 'object' ? (r.album as Record<string, unknown>) : null;
  const images = albumObj && Array.isArray(albumObj.images) ? albumObj.images : [];
  const firstImg =
    images[0] && typeof images[0] === 'object'
      ? sanitizeExternalSpotifyUrl(String((images[0] as Record<string, unknown>).url || ''))
      : null;

  const extUrls =
    r.external_urls && typeof r.external_urls === 'object'
      ? (r.external_urls as Record<string, unknown>)
      : null;

  return {
    id,
    uri: typeof r.uri === 'string' ? r.uri : id ? `spotify:track:${id}` : '',
    name,
    artists: artistsArr.length > 0 ? artistsArr : ['Unknown Artist'],
    album: albumObj && typeof albumObj.name === 'string' ? albumObj.name : '',
    albumArtUrl: firstImg,
    durationMs: typeof r.duration_ms === 'number' ? r.duration_ms : 0,
    externalUrl: extUrls ? sanitizeExternalSpotifyUrl(String(extUrls.spotify || '')) : null,
    explicit: Boolean(r.explicit),
  };
}

export function mapSpotifyPlaybackState(raw: unknown): SpotifyPlaybackState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const deviceObj = r.device && typeof r.device === 'object' ? (r.device as Record<string, unknown>) : null;
  const contextObj = r.context && typeof r.context === 'object' ? (r.context as Record<string, unknown>) : null;
  const repeatRaw = String(r.repeat_state || 'off');
  const repeatState: SpotifyRepeatMode =
    repeatRaw === 'track' || repeatRaw === 'context' ? repeatRaw : 'off';

  return {
    isPlaying: Boolean(r.is_playing),
    progressMs: typeof r.progress_ms === 'number' ? Math.max(0, r.progress_ms) : 0,
    shuffleState: Boolean(r.shuffle_state),
    repeatState,
    track: mapSpotifyTrack(r.item),
    device: deviceObj
      ? {
          id: typeof deviceObj.id === 'string' ? deviceObj.id : null,
          name: typeof deviceObj.name === 'string' ? deviceObj.name : 'Unknown Device',
          type: typeof deviceObj.type === 'string' ? deviceObj.type : 'Speaker',
          isActive: Boolean(deviceObj.is_active),
          isRestricted: Boolean(deviceObj.is_restricted),
          volumePercent:
            typeof deviceObj.volume_percent === 'number' ? clampVolume(deviceObj.volume_percent) : null,
        }
      : null,
    contextUri: contextObj && typeof contextObj.uri === 'string' ? contextObj.uri : null,
    updatedAt: Date.now(),
  };
}

export function buildSpotifyAuthorizeUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scopes?: readonly string[];
  showDialog?: boolean;
}): string {
  const qs = new URLSearchParams({
    client_id: params.clientId,
    response_type: 'code',
    redirect_uri: params.redirectUri,
    state: params.state,
    scope: (params.scopes ?? SPOTIFY_SCOPES).join(' '),
    code_challenge_method: 'S256',
    code_challenge: params.codeChallenge,
    ...(params.showDialog ? { show_dialog: 'true' } : {}),
  });
  return `https://accounts.spotify.com/authorize?${qs.toString()}`;
}

/**
 * Deterministic voice command parser for ultra-fast Spotify reflexes.
 * Returns null for ambiguous or conversational requests so the LLM can handle them with tools.
 */
export function parseSpotifyVoiceIntent(rawText: string): SpotifyVoiceIntent | null {
  const cleaned = String(rawText || '')
    .toLowerCase()
    .replace(/^(?:hey|ok|okay|please)\s+/i, '')
    .replace(/^(?:edith|e\.d\.i\.t\.h\.?)[,\s]+/i, '')
    .replace(/^spotify[,\s]+/i, '')
    .replace(/\bplease\b/gi, '')
    .replace(/[?!.]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  if (
    /^(?:what(?:'s| is)(?: (?:this|the))?(?: (?:song|track|music))? playing(?: on spotify)?|what(?:'s| is)(?: this| the) (?:song|track|music)|what am i listening to|current (?:song|track)|now playing(?: on spotify)?)$/.test(
      cleaned,
    )
  ) {
    return { action: 'now_playing' };
  }

  if (/^(?:pause|stop)(?: the| this)?(?: music| song| track| spotify| playback)?$/.test(cleaned)) {
    return { action: 'pause' };
  }

  if (/^(?:resume|unpause|continue)(?: the| this)?(?: music| song| track| spotify| playback)?$/.test(cleaned)) {
    return { action: 'resume' };
  }

  if (/^(?:next|skip)(?: the| this)?(?: song| track| music)?$/.test(cleaned) || /^change(?: the| this)? song$/.test(cleaned)) {
    return { action: 'next' };
  }

  if (/^(?:previous|prev|back|last)(?: the| this)?(?: song| track)?$/.test(cleaned) || /^go back(?: a)? (?:song|track)$/.test(cleaned)) {
    return { action: 'previous' };
  }

  if (/^(?:mute)(?: spotify| music| volume| the music)?$/.test(cleaned)) {
    return { action: 'mute' };
  }

  const volMatch = /^(?:set )?(?:spotify )?volume(?: to)? (\d{1,3})\s*%?$/.exec(cleaned);
  if (volMatch) {
    return { action: 'volume_set', percent: clampVolume(Number(volMatch[1])) };
  }

  if (/^(?:volume up|turn up(?: the)?(?: music| volume| spotify)?|louder)$/.test(cleaned)) {
    return { action: 'volume_delta', delta: 15 };
  }
  if (/^(?:volume down|turn down(?: the)?(?: music| volume| spotify)?|quieter|softer)$/.test(cleaned)) {
    return { action: 'volume_delta', delta: -15 };
  }

  const shuffleMatch =
    /^(?:turn )?shuffle (on|off)$/.exec(cleaned) ||
    /^(?:turn )?(on|off) shuffle$/.exec(cleaned) ||
    /^(enable|disable) shuffle$/.exec(cleaned);
  if (shuffleMatch) {
    const val = shuffleMatch[1];
    return { action: 'shuffle', state: val === 'on' || val === 'enable' };
  }

  const repeatMatch = /^(?:set )?repeat (?:to )?(off|track|song|one|context|playlist|all)$/.exec(cleaned);
  if (repeatMatch) {
    const v = repeatMatch[1];
    if (v === 'track' || v === 'song' || v === 'one') return { action: 'repeat', state: 'track' };
    if (v === 'context' || v === 'playlist' || v === 'all') return { action: 'repeat', state: 'context' };
    return { action: 'repeat', state: 'off' };
  }

  if (/^(?:like|save|heart|favorite)(?: this| the)?(?: song| track)$/.test(cleaned)) {
    return { action: 'like_current' };
  }

  const queueDirect = /^queue (.+?)(?: to(?: the| my)? queue)?$/.exec(cleaned);
  const queueAdd = /^add (.+?) to(?: the| my)?(?: spotify)? queue$/.exec(cleaned);
  const rawQueueTarget = queueDirect?.[1] || queueAdd?.[1];
  if (rawQueueTarget) {
    const query = rawQueueTarget.replace(/\s+(?:on|in|from)\s+spotify$/i, '').trim();
    if (query.length >= 2) return { action: 'queue_query', query };
  }

  const playMatch = /^play (.+)$/.exec(cleaned);
  if (playMatch) {
    const rawTarget = playMatch[1]
      .replace(/\s+(?:on|from|in)\s+spotify$/i, '')
      .replace(/\b(?:music|spotify)\b$/i, '')
      .trim();
    if (!rawTarget || rawTarget === 'the' || rawTarget === 'my') {
      return { action: 'resume' };
    }
    return { action: 'play_query', query: rawTarget };
  }

  return null;
}

export function formatSpotifyApiError(status: number, bodyText: string): string {
  let apiMessage = '';
  let reason = '';
  try {
    const parsed = JSON.parse(bodyText) as { error?: { message?: string; reason?: string } | string };
    if (typeof parsed.error === 'string') {
      apiMessage = parsed.error;
    } else if (parsed.error && typeof parsed.error === 'object') {
      apiMessage = parsed.error.message || '';
      reason = parsed.error.reason || '';
    }
  } catch {
    // Non-JSON response body
  }

  if (status === 401) {
    return 'Spotify access token expired or invalid. Reconnect Spotify or update SPOTIFY_ACCESS_TOKEN in Secrets.';
  }
  if (status === 403) {
    if (reason === 'PREMIUM_REQUIRED' || /premium/i.test(apiMessage)) {
      return 'Spotify Premium is required by Spotify for playback control commands.';
    }
    return apiMessage || 'Spotify permission denied. Reconnect Spotify to grant required playback scopes.';
  }
  if (status === 404) {
    if (reason === 'NO_ACTIVE_DEVICE' || /no active device/i.test(apiMessage)) {
      return 'No active Spotify device found. Open Spotify on your phone, desktop, or web player first.';
    }
    return apiMessage || 'Spotify resource or active device not found.';
  }
  if (status === 429) {
    return 'Spotify API rate limit reached. Wait a few seconds and try again.';
  }
  return apiMessage || `Spotify API returned HTTP ${status}.`;
}

/**
 * Normalizes natural-language Spotify queries (e.g. "Tu Hai Maya from Ithaa")
 * into ranked search candidates: connector-stripped full query first, then
 * title-only fallback before "from"/"by".
 */
export function buildSpotifySearchCandidates(rawQuery: string): string[] {
  const base = String(rawQuery || '')
    .replace(/\s+(?:on|from|in)\s+spotify$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return [];

  const candidates: string[] = [];
  const pushUnique = (val: string) => {
    const clean = val.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    if (!candidates.some((c) => c.toLowerCase() === clean.toLowerCase())) {
      candidates.push(clean);
    }
  };

  // Strip natural connectors like "Tu Hai Maya from Ithaa" -> "Tu Hai Maya Ithaa"
  const splitMatch = /^(.+?)\s+(?:from|by)\s+(.+)$/i.exec(base);
  if (splitMatch) {
    const title = splitMatch[1].trim();
    const source = splitMatch[2].trim();
    pushUnique(`${title} ${source}`);
    pushUnique(title);
  } else {
    pushUnique(base);
  }

  return candidates;
}
