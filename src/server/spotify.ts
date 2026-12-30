/**
 * Server-side Spotify Web API client.
 * Supports:
 *   1) Per-browser OAuth session cookie (auto-refreshed via refresh_token)
 *   2) Server env SPOTIFY_REFRESH_TOKEN (auto-refreshed via SPOTIFY_CLIENT_ID + SECRET)
 *   3) Server env SPOTIFY_ACCESS_TOKEN (direct token fallback)
 *
 * All secrets remain strictly server-side; zero raw tokens or secrets are returned to clients.
 */
import {
  buildSpotifySearchCandidates,
  clampSeekMs,
  clampVolume,
  formatSpotifyApiError,
  mapSpotifyPlaybackState,
  mapSpotifyTrack,
  parseSpotifyUriOrUrl,
  sanitizeExternalSpotifyUrl,
  validateSpotifyId,
  type SpotifyAlbumSummary,
  type SpotifyArtistSummary,
  type SpotifyDeviceSummary,
  type SpotifyPlaybackState,
  type SpotifyPlaylistSummary,
  type SpotifyRepeatMode,
  type SpotifyTrackSummary,
  type SpotifyVoiceIntent,
} from '../lib/spotify';
import {
  getSpotifyRedirectUri,
  getSpotifySession,
  saveSpotifySession,
} from './oauthHelpers';

const SPOTIFY_API_BASE = 'https://api.spotify.com/v1';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';

export interface SpotifyAuthContext {
  sessionId?: string;
}

export type SpotifyAuthSource = 'oauth_session' | 'env_refresh_token' | 'env_access_token' | 'none';

export interface SpotifyStatusResponse {
  connected: boolean;
  authSource: SpotifyAuthSource;
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasEnvAccessToken: boolean;
  hasEnvRefreshToken: boolean;
  canStartOAuth: boolean;
  redirectUri: string;
  profile?: {
    displayName?: string;
    id?: string;
    product?: string;
  };
  error?: string;
}

interface EnvRefreshCache {
  accessToken: string;
  expiresAt: number;
}

const globalSpotify = globalThis as typeof globalThis & {
  __edithSpotifyEnvTokenCache?: EnvRefreshCache;
};

export function hasSpotifyClientCredentials(): boolean {
  return Boolean(process.env['SPOTIFY_CLIENT_ID']?.trim() && process.env['SPOTIFY_CLIENT_SECRET']?.trim());
}

function getBasicAuthHeader(): string | null {
  const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
  const clientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim();
  if (!clientId || !clientSecret) return null;
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
}

export async function exchangeSpotifyAuthorizationCode(params: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
}): Promise<{ accessToken: string; refreshToken?: string; expiresIn: number }> {
  const basic = getBasicAuthHeader();
  if (!basic) {
    throw new Error('SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET must be set in Settings > Secrets.');
  }

  const resp = await fetch(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: basic,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: params.redirectUri,
      code_verifier: params.codeVerifier,
    }),
  });

  const text = await resp.text();
  let data: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  } = {};
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Spotify token endpoint returned an invalid response.');
  }

  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Spotify authorization exchange failed.');
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: typeof data.expires_in === 'number' ? data.expires_in : 3600,
  };
}

async function refreshSpotifyAccessToken(refreshToken: string): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
}> {
  const basic = getBasicAuthHeader();
  if (!basic) {
    throw new Error('SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET are required to refresh the Spotify token.');
  }

  const resp = await fetch(SPOTIFY_TOKEN_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: basic,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  });

  const text = await resp.text();
  let data: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  } = {};
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Spotify refresh endpoint returned an invalid response.');
  }

  if (!resp.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || 'Spotify token refresh failed.');
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token,
    expiresIn: typeof data.expires_in === 'number' ? data.expires_in : 3600,
  };
}

async function resolveAccessToken(
  ctx?: SpotifyAuthContext,
): Promise<{ token: string; source: SpotifyAuthSource } | null> {
  const now = Date.now();

  // 1) Browser OAuth session cookie (auto-refreshes when expiring within 60s)
  if (ctx?.sessionId) {
    const sess = getSpotifySession(ctx.sessionId);
    if (sess) {
      if (sess.expiresAt > now + 60_000) {
        return { token: sess.accessToken, source: 'oauth_session' };
      }
      if (sess.refreshToken && hasSpotifyClientCredentials()) {
        try {
          const refreshed = await refreshSpotifyAccessToken(sess.refreshToken);
          saveSpotifySession(ctx.sessionId, {
            ...sess,
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken || sess.refreshToken,
            expiresAt: now + refreshed.expiresIn * 1000,
          });
          return { token: refreshed.accessToken, source: 'oauth_session' };
        } catch {
          // Fall through cleanly if refresh fails
        }
      }
    }
  }

  // 2) Server env SPOTIFY_REFRESH_TOKEN + Client ID/Secret (cached in memory)
  const envRefresh = process.env['SPOTIFY_REFRESH_TOKEN']?.trim();
  if (envRefresh && hasSpotifyClientCredentials()) {
    const cached = globalSpotify.__edithSpotifyEnvTokenCache;
    if (cached && cached.expiresAt > now + 60_000) {
      return { token: cached.accessToken, source: 'env_refresh_token' };
    }
    try {
      const refreshed = await refreshSpotifyAccessToken(envRefresh);
      globalSpotify.__edithSpotifyEnvTokenCache = {
        accessToken: refreshed.accessToken,
        expiresAt: now + refreshed.expiresIn * 1000,
      };
      return { token: refreshed.accessToken, source: 'env_refresh_token' };
    } catch {
      // Fall through to SPOTIFY_ACCESS_TOKEN if provided
    }
  }

  // 3) Direct server env SPOTIFY_ACCESS_TOKEN
  const envAccess = process.env['SPOTIFY_ACCESS_TOKEN']?.trim();
  if (envAccess) {
    return { token: envAccess, source: 'env_access_token' };
  }

  return null;
}

export class SpotifyApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'SpotifyApiError';
    this.status = status;
  }
}

async function spotifyRequest<T = unknown>(
  ctx: SpotifyAuthContext | undefined,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  endpointPath: string,
  opts?: { query?: Record<string, string | number | boolean | undefined>; body?: unknown },
): Promise<{ status: number; data: T | null; authSource: SpotifyAuthSource }> {
  const auth = await resolveAccessToken(ctx);
  if (!auth) {
    throw new SpotifyApiError(
      401,
      'Spotify is not connected yet. Add SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET (or SPOTIFY_ACCESS_TOKEN) in Settings > Secrets and connect in /spotify.',
    );
  }

  const cleanPath = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  const url = new URL(`${SPOTIFY_API_BASE}${cleanPath}`);
  if (opts?.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const resp = await fetch(url.toString(), {
    method,
    signal: AbortSignal.timeout(8_000),
    headers: {
      Authorization: `Bearer ${auth.token}`,
      Accept: 'application/json',
      ...(opts?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });

  if (resp.status === 204 || resp.status === 202) {
    return { status: resp.status, data: null, authSource: auth.source };
  }

  const text = await resp.text();
  if (!resp.ok) {
    throw new SpotifyApiError(resp.status, formatSpotifyApiError(resp.status, text));
  }

  if (!text.trim()) {
    return { status: resp.status, data: null, authSource: auth.source };
  }

  try {
    return { status: resp.status, data: JSON.parse(text) as T, authSource: auth.source };
  } catch {
    return { status: resp.status, data: null, authSource: auth.source };
  }
}

export async function getSpotifyProfile(accessToken: string): Promise<{
  displayName?: string;
  id?: string;
  product?: string;
}> {
  const resp = await fetch(`${SPOTIFY_API_BASE}/me`, {
    signal: AbortSignal.timeout(6_000),
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
  });
  if (!resp.ok) {
    const text = await resp.text();
    throw new SpotifyApiError(resp.status, formatSpotifyApiError(resp.status, text));
  }
  const d = (await resp.json()) as { display_name?: string; id?: string; product?: string };
  return { displayName: d.display_name || d.id, id: d.id, product: d.product };
}

export async function getSpotifyStatus(ctx?: SpotifyAuthContext): Promise<SpotifyStatusResponse> {
  const hasClientId = Boolean(process.env['SPOTIFY_CLIENT_ID']?.trim());
  const hasClientSecret = Boolean(process.env['SPOTIFY_CLIENT_SECRET']?.trim());
  const hasEnvAccessToken = Boolean(process.env['SPOTIFY_ACCESS_TOKEN']?.trim());
  const hasEnvRefreshToken = Boolean(process.env['SPOTIFY_REFRESH_TOKEN']?.trim());

  const base: SpotifyStatusResponse = {
    connected: false,
    authSource: 'none',
    hasClientId,
    hasClientSecret,
    hasEnvAccessToken,
    hasEnvRefreshToken,
    canStartOAuth: hasClientId && hasClientSecret,
    redirectUri: getSpotifyRedirectUri('/auth/callback'),
  };

  const auth = await resolveAccessToken(ctx);
  if (!auth) return base;

  if (auth.source === 'oauth_session' && ctx?.sessionId) {
    const sess = getSpotifySession(ctx.sessionId);
    if (sess?.userDisplayName || sess?.userId) {
      return {
        ...base,
        connected: true,
        authSource: auth.source,
        profile: {
          displayName: sess.userDisplayName,
          id: sess.userId,
          product: sess.product,
        },
      };
    }
  }

  try {
    const me = await getSpotifyProfile(auth.token);
    return {
      ...base,
      connected: true,
      authSource: auth.source,
      profile: me,
    };
  } catch (err) {
    return {
      ...base,
      connected: false,
      authSource: auth.source,
      error: (err as Error).message,
    };
  }
}

export async function getPlaybackState(ctx?: SpotifyAuthContext): Promise<SpotifyPlaybackState | null> {
  const res = await spotifyRequest<Record<string, unknown>>(ctx, 'GET', '/me/player');
  if (!res.data) return null;
  return mapSpotifyPlaybackState(res.data);
}

export async function getDevicesSpotify(ctx?: SpotifyAuthContext): Promise<SpotifyDeviceSummary[]> {
  const res = await spotifyRequest<{ devices?: Array<Record<string, unknown>> }>(ctx, 'GET', '/me/player/devices');
  return (res.data?.devices ?? []).map((d) => ({
    id: typeof d.id === 'string' ? d.id : null,
    name: typeof d.name === 'string' ? d.name : 'Unknown Device',
    type: typeof d.type === 'string' ? d.type : 'Speaker',
    isActive: Boolean(d.is_active),
    isRestricted: Boolean(d.is_restricted),
    volumePercent: typeof d.volume_percent === 'number' ? clampVolume(d.volume_percent) : null,
  }));
}

async function resolveFallbackDeviceId(ctx: SpotifyAuthContext | undefined, deviceId?: string): Promise<string | undefined> {
  if (deviceId) return deviceId;
  try {
    const devices = await getDevicesSpotify(ctx);
    const active = devices.find((d) => d.isActive && d.id);
    if (active?.id) return active.id;
    const first = devices.find((d) => !d.isRestricted && d.id);
    return first?.id ?? undefined;
  } catch {
    return undefined;
  }
}

export async function transferPlaybackSpotify(
  ctx: SpotifyAuthContext | undefined,
  deviceId: string,
  play = true,
): Promise<{ ok: boolean; deviceId: string }> {
  const cleanId = String(deviceId || '').trim();
  if (!cleanId) throw new SpotifyApiError(400, 'Device ID is required.');
  await spotifyRequest(ctx, 'PUT', '/me/player', {
    body: { device_ids: [cleanId], play: Boolean(play) },
  });
  return { ok: true, deviceId: cleanId };
}

export async function playSpotify(
  ctx: SpotifyAuthContext | undefined,
  opts?: {
    uri?: string;
    contextUri?: string;
    uris?: string[];
    deviceId?: string;
    positionMs?: number;
  },
): Promise<{ ok: boolean; uri?: string }> {
  const body: Record<string, unknown> = {};
  if (opts?.contextUri) {
    body.context_uri = opts.contextUri;
  } else if (opts?.uris && opts.uris.length > 0) {
    body.uris = opts.uris;
  } else if (opts?.uri) {
    const parsed = parseSpotifyUriOrUrl(opts.uri);
    if (parsed) {
      if (parsed.type === 'track' || parsed.type === 'episode') {
        body.uris = [parsed.uri];
      } else {
        body.context_uri = parsed.uri;
      }
    }
  }
  if (typeof opts?.positionMs === 'number' && Number.isFinite(opts.positionMs)) {
    body.position_ms = clampSeekMs(opts.positionMs);
  }

  try {
    await spotifyRequest(ctx, 'PUT', '/me/player/play', {
      query: opts?.deviceId ? { device_id: opts.deviceId } : undefined,
      body: Object.keys(body).length > 0 ? body : undefined,
    });
  } catch (err) {
    // If no active device, attempt playing on the first available device
    if (err instanceof SpotifyApiError && err.status === 404 && !opts?.deviceId) {
      const fallbackDevice = await resolveFallbackDeviceId(ctx);
      if (fallbackDevice) {
        await spotifyRequest(ctx, 'PUT', '/me/player/play', {
          query: { device_id: fallbackDevice },
          body: Object.keys(body).length > 0 ? body : undefined,
        });
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }
  return { ok: true, uri: opts?.uri || opts?.contextUri || opts?.uris?.[0] };
}

export async function pauseSpotify(ctx?: SpotifyAuthContext, deviceId?: string): Promise<{ ok: boolean }> {
  await spotifyRequest(ctx, 'PUT', '/me/player/pause', {
    query: deviceId ? { device_id: deviceId } : undefined,
  });
  return { ok: true };
}

export async function nextTrack(ctx?: SpotifyAuthContext, deviceId?: string): Promise<{ ok: boolean }> {
  await spotifyRequest(ctx, 'POST', '/me/player/next', {
    query: deviceId ? { device_id: deviceId } : undefined,
  });
  return { ok: true };
}

export async function previousTrack(ctx?: SpotifyAuthContext, deviceId?: string): Promise<{ ok: boolean }> {
  await spotifyRequest(ctx, 'POST', '/me/player/previous', {
    query: deviceId ? { device_id: deviceId } : undefined,
  });
  return { ok: true };
}

export async function seekSpotify(
  ctx: SpotifyAuthContext | undefined,
  positionMs: number,
  deviceId?: string,
): Promise<{ ok: boolean; positionMs: number }> {
  const cleanMs = clampSeekMs(positionMs);
  await spotifyRequest(ctx, 'PUT', '/me/player/seek', {
    query: { position_ms: cleanMs, ...(deviceId ? { device_id: deviceId } : {}) },
  });
  return { ok: true, positionMs: cleanMs };
}

export async function setVolumeSpotify(
  ctx: SpotifyAuthContext | undefined,
  volumePercent: number,
  deviceId?: string,
): Promise<{ ok: boolean; volumePercent: number }> {
  const clamped = clampVolume(volumePercent);
  await spotifyRequest(ctx, 'PUT', '/me/player/volume', {
    query: { volume_percent: clamped, ...(deviceId ? { device_id: deviceId } : {}) },
  });
  return { ok: true, volumePercent: clamped };
}

export async function setShuffleSpotify(
  ctx: SpotifyAuthContext | undefined,
  state: boolean,
  deviceId?: string,
): Promise<{ ok: boolean; shuffleState: boolean }> {
  await spotifyRequest(ctx, 'PUT', '/me/player/shuffle', {
    query: { state: Boolean(state), ...(deviceId ? { device_id: deviceId } : {}) },
  });
  return { ok: true, shuffleState: Boolean(state) };
}

export async function setRepeatSpotify(
  ctx: SpotifyAuthContext | undefined,
  state: SpotifyRepeatMode,
  deviceId?: string,
): Promise<{ ok: boolean; repeatState: SpotifyRepeatMode }> {
  const valid: SpotifyRepeatMode = state === 'track' || state === 'context' ? state : 'off';
  await spotifyRequest(ctx, 'PUT', '/me/player/repeat', {
    query: { state: valid, ...(deviceId ? { device_id: deviceId } : {}) },
  });
  return { ok: true, repeatState: valid };
}

function mapPlaylistItem(raw: unknown): SpotifyPlaylistSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '';
  const name = typeof r.name === 'string' ? r.name : '';
  if (!id || !name) return null;
  const imgs = Array.isArray(r.images) ? r.images : [];
  const imgUrl =
    imgs[0] && typeof imgs[0] === 'object'
      ? sanitizeExternalSpotifyUrl(String((imgs[0] as Record<string, unknown>).url || ''))
      : null;
  const ownerObj = r.owner && typeof r.owner === 'object' ? (r.owner as Record<string, unknown>) : null;
  const tracksObj = r.tracks && typeof r.tracks === 'object' ? (r.tracks as Record<string, unknown>) : null;
  const extObj = r.external_urls && typeof r.external_urls === 'object' ? (r.external_urls as Record<string, unknown>) : null;
  return {
    id,
    uri: typeof r.uri === 'string' ? r.uri : `spotify:playlist:${id}`,
    name,
    description: typeof r.description === 'string' ? r.description : '',
    imageUrl: imgUrl,
    owner: ownerObj ? String(ownerObj.display_name || ownerObj.id || '') : '',
    trackCount: typeof tracksObj?.total === 'number' ? tracksObj.total : 0,
    isPublic: Boolean(r.public),
    externalUrl: extObj ? sanitizeExternalSpotifyUrl(String(extObj.spotify || '')) : null,
  };
}

function mapArtistItem(raw: unknown): SpotifyArtistSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '';
  const name = typeof r.name === 'string' ? r.name : '';
  if (!id || !name) return null;
  const imgs = Array.isArray(r.images) ? r.images : [];
  const imgUrl =
    imgs[0] && typeof imgs[0] === 'object'
      ? sanitizeExternalSpotifyUrl(String((imgs[0] as Record<string, unknown>).url || ''))
      : null;
  const followersObj = r.followers && typeof r.followers === 'object' ? (r.followers as Record<string, unknown>) : null;
  const extObj = r.external_urls && typeof r.external_urls === 'object' ? (r.external_urls as Record<string, unknown>) : null;
  return {
    id,
    uri: typeof r.uri === 'string' ? r.uri : `spotify:artist:${id}`,
    name,
    genres: Array.isArray(r.genres) ? r.genres.slice(0, 4).map(String) : [],
    imageUrl: imgUrl,
    followers: typeof followersObj?.total === 'number' ? followersObj.total : 0,
    externalUrl: extObj ? sanitizeExternalSpotifyUrl(String(extObj.spotify || '')) : null,
  };
}

function mapAlbumItem(raw: unknown): SpotifyAlbumSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '';
  const name = typeof r.name === 'string' ? r.name : '';
  if (!id || !name) return null;
  const imgs = Array.isArray(r.images) ? r.images : [];
  const imgUrl =
    imgs[0] && typeof imgs[0] === 'object'
      ? sanitizeExternalSpotifyUrl(String((imgs[0] as Record<string, unknown>).url || ''))
      : null;
  const artists = Array.isArray(r.artists)
    ? r.artists
        .map((a) => (a && typeof a === 'object' ? String((a as Record<string, unknown>).name || '') : ''))
        .filter(Boolean)
    : [];
  const extObj = r.external_urls && typeof r.external_urls === 'object' ? (r.external_urls as Record<string, unknown>) : null;
  return {
    id,
    uri: typeof r.uri === 'string' ? r.uri : `spotify:album:${id}`,
    name,
    artists,
    releaseDate: typeof r.release_date === 'string' ? r.release_date : '',
    totalTracks: typeof r.total_tracks === 'number' ? r.total_tracks : 0,
    imageUrl: imgUrl,
    externalUrl: extObj ? sanitizeExternalSpotifyUrl(String(extObj.spotify || '')) : null,
  };
}

export async function searchSpotify(
  ctx: SpotifyAuthContext | undefined,
  query: string,
  types: Array<'track' | 'artist' | 'album' | 'playlist'> = ['track', 'artist', 'album', 'playlist'],
  limit = 10,
): Promise<{
  tracks: SpotifyTrackSummary[];
  artists: SpotifyArtistSummary[];
  albums: SpotifyAlbumSummary[];
  playlists: SpotifyPlaylistSummary[];
}> {
  const cleanQuery = String(query || '').trim().slice(0, 120);
  if (!cleanQuery) {
    return { tracks: [], artists: [], albums: [], playlists: [] };
  }
  const safeLimit = Math.max(1, Math.min(25, Math.round(limit)));
  const res = await spotifyRequest<{
    tracks?: { items?: unknown[] };
    artists?: { items?: unknown[] };
    albums?: { items?: unknown[] };
    playlists?: { items?: unknown[] };
  }>(ctx, 'GET', '/search', {
    query: { q: cleanQuery, type: types.join(','), limit: safeLimit },
  });

  return {
    tracks: (res.data?.tracks?.items ?? []).map(mapSpotifyTrack).filter((x): x is SpotifyTrackSummary => Boolean(x)),
    artists: (res.data?.artists?.items ?? []).map(mapArtistItem).filter((x): x is SpotifyArtistSummary => Boolean(x)),
    albums: (res.data?.albums?.items ?? []).map(mapAlbumItem).filter((x): x is SpotifyAlbumSummary => Boolean(x)),
    playlists: (res.data?.playlists?.items ?? []).map(mapPlaylistItem).filter((x): x is SpotifyPlaylistSummary => Boolean(x)),
  };
}

export async function playBySearchQuery(
  ctx: SpotifyAuthContext | undefined,
  query: string,
  preferredType: 'track' | 'artist' | 'album' | 'playlist' = 'track',
  deviceId?: string,
): Promise<{ ok: boolean; playing: string; uri: string }> {
  const direct = parseSpotifyUriOrUrl(query);
  if (direct) {
    await playSpotify(ctx, { uri: direct.uri, deviceId });
    return { ok: true, playing: direct.uri, uri: direct.uri };
  }

  const searchTypes = Array.from(
    new Set<'track' | 'artist' | 'album' | 'playlist'>([
      preferredType,
      'track',
      'playlist',
      'artist',
      'album',
    ]),
  );
  const candidates = buildSpotifySearchCandidates(query);
  let picked:
    | SpotifyTrackSummary
    | SpotifyPlaylistSummary
    | SpotifyArtistSummary
    | SpotifyAlbumSummary
    | undefined;

  for (const candidate of candidates.length > 0 ? candidates : [query]) {
    const hits = await searchSpotify(ctx, candidate, searchTypes, 5);
    const trackHit = preferredType === 'track' ? hits.tracks[0] : undefined;
    const playlistHit = preferredType === 'playlist' ? hits.playlists[0] : undefined;
    const artistHit = preferredType === 'artist' ? hits.artists[0] : undefined;
    const albumHit = preferredType === 'album' ? hits.albums[0] : undefined;

    picked =
      trackHit ||
      playlistHit ||
      artistHit ||
      albumHit ||
      hits.tracks[0] ||
      hits.playlists[0] ||
      hits.albums[0] ||
      hits.artists[0];
    if (picked) break;
  }

  if (!picked) {
    throw new SpotifyApiError(404, `No Spotify match found for "${query}".`);
  }

  if ('artists' in picked && 'durationMs' in picked) {
    await playSpotify(ctx, { uris: [picked.uri], deviceId });
    return { ok: true, playing: `${picked.name} by ${picked.artists.join(', ')}`, uri: picked.uri };
  }
  await playSpotify(ctx, { contextUri: picked.uri, deviceId });
  return { ok: true, playing: picked.name, uri: picked.uri };
}

export async function getQueueSpotify(ctx?: SpotifyAuthContext): Promise<{
  currentlyPlaying: SpotifyTrackSummary | null;
  queue: SpotifyTrackSummary[];
}> {
  const res = await spotifyRequest<{ currently_playing?: unknown; queue?: unknown[] }>(ctx, 'GET', '/me/player/queue');
  return {
    currentlyPlaying: mapSpotifyTrack(res.data?.currently_playing),
    queue: (res.data?.queue ?? []).map(mapSpotifyTrack).filter((x): x is SpotifyTrackSummary => Boolean(x)),
  };
}

export async function addToQueueSpotify(
  ctx: SpotifyAuthContext | undefined,
  uriOrQuery: string,
  deviceId?: string,
): Promise<{ ok: boolean; queued: string; uri: string }> {
  let uri = '';
  let label = '';
  const direct = parseSpotifyUriOrUrl(uriOrQuery);
  if (direct && (direct.type === 'track' || direct.type === 'episode')) {
    uri = direct.uri;
    label = direct.uri;
  } else {
    const res = await searchSpotify(ctx, uriOrQuery, ['track'], 1);
    const first = res.tracks[0];
    if (!first) {
      throw new SpotifyApiError(404, `No Spotify track found to queue for "${uriOrQuery}".`);
    }
    uri = first.uri;
    label = `${first.name} by ${first.artists.join(', ')}`;
  }

  await spotifyRequest(ctx, 'POST', '/me/player/queue', {
    query: { uri, ...(deviceId ? { device_id: deviceId } : {}) },
  });
  return { ok: true, queued: label, uri };
}

export async function getUserPlaylists(ctx?: SpotifyAuthContext, limit = 30): Promise<SpotifyPlaylistSummary[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.round(limit)));
  const res = await spotifyRequest<{ items?: unknown[] }>(ctx, 'GET', '/me/playlists', {
    query: { limit: safeLimit },
  });
  return (res.data?.items ?? []).map(mapPlaylistItem).filter((x): x is SpotifyPlaylistSummary => Boolean(x));
}

export async function createPlaylist(
  ctx: SpotifyAuthContext | undefined,
  params: { name: string; description?: string; isPublic?: boolean },
): Promise<SpotifyPlaylistSummary> {
  const name = String(params.name || '').trim().slice(0, 100);
  if (!name) throw new SpotifyApiError(400, 'Playlist name is required.');

  const meRes = await spotifyRequest<{ id?: string }>(ctx, 'GET', '/me');
  const userId = meRes.data?.id;
  if (!userId) throw new SpotifyApiError(400, 'Could not determine Spotify user profile.');

  const res = await spotifyRequest<Record<string, unknown>>(
    ctx,
    'POST',
    `/users/${encodeURIComponent(userId)}/playlists`,
    {
      body: {
        name,
        description: String(params.description || 'Created by E.D.I.T.H.').slice(0, 300),
        public: Boolean(params.isPublic),
      },
    },
  );
  const mapped = mapPlaylistItem(res.data);
  if (!mapped) throw new SpotifyApiError(500, 'Playlist created, but response could not be parsed.');
  return mapped;
}

export async function addTracksToPlaylist(
  ctx: SpotifyAuthContext | undefined,
  playlistId: string,
  trackUris: string[],
): Promise<{ ok: boolean; added: number }> {
  const cleanId = validateSpotifyId(playlistId);
  if (!cleanId) throw new SpotifyApiError(400, 'Invalid Spotify playlist ID.');
  const validUris = trackUris
    .map((u) => parseSpotifyUriOrUrl(u)?.uri)
    .filter((u): u is string => Boolean(u && (u.startsWith('spotify:track:') || u.startsWith('spotify:episode:'))))
    .slice(0, 100);
  if (validUris.length === 0) throw new SpotifyApiError(400, 'At least one valid Spotify track URI is required.');

  await spotifyRequest(ctx, 'POST', `/playlists/${cleanId}/tracks`, {
    body: { uris: validUris },
  });
  return { ok: true, added: validUris.length };
}

export async function getLikedTracks(ctx?: SpotifyAuthContext, limit = 25): Promise<SpotifyTrackSummary[]> {
  const safeLimit = Math.max(1, Math.min(50, Math.round(limit)));
  const res = await spotifyRequest<{ items?: Array<{ track?: unknown }> }>(ctx, 'GET', '/me/tracks', {
    query: { limit: safeLimit },
  });
  return (res.data?.items ?? [])
    .map((it) => mapSpotifyTrack(it.track))
    .filter((x): x is SpotifyTrackSummary => Boolean(x));
}

export async function saveTrackToLibrary(
  ctx: SpotifyAuthContext | undefined,
  trackIdOrCurrent?: string,
): Promise<{ ok: boolean; savedTrack: string; id: string }> {
  let trackId = trackIdOrCurrent ? validateSpotifyId(trackIdOrCurrent) : null;
  let label = '';
  if (!trackId && trackIdOrCurrent) {
    const parsed = parseSpotifyUriOrUrl(trackIdOrCurrent);
    if (parsed?.type === 'track') trackId = parsed.id;
  }
  if (!trackId) {
    const current = await getPlaybackState(ctx);
    if (!current?.track?.id) {
      throw new SpotifyApiError(404, 'No song is currently playing to save to Liked Songs.');
    }
    trackId = current.track.id;
    label = `${current.track.name} by ${current.track.artists.join(', ')}`;
  }
  await spotifyRequest(ctx, 'PUT', '/me/tracks', { body: { ids: [trackId] } });
  return { ok: true, savedTrack: label || trackId, id: trackId };
}

export async function removeTrackFromLibrary(
  ctx: SpotifyAuthContext | undefined,
  trackId: string,
): Promise<{ ok: boolean; id: string }> {
  const cleanId = validateSpotifyId(trackId);
  if (!cleanId) throw new SpotifyApiError(400, 'Invalid Spotify track ID.');
  await spotifyRequest(ctx, 'DELETE', '/me/tracks', { body: { ids: [cleanId] } });
  return { ok: true, id: cleanId };
}

export async function getRecentlyPlayed(ctx?: SpotifyAuthContext, limit = 20): Promise<Array<SpotifyTrackSummary & { playedAt: string }>> {
  const safeLimit = Math.max(1, Math.min(50, Math.round(limit)));
  const res = await spotifyRequest<{ items?: Array<{ track?: unknown; played_at?: string }> }>(
    ctx,
    'GET',
    '/me/player/recently-played',
    { query: { limit: safeLimit } },
  );
  const out: Array<SpotifyTrackSummary & { playedAt: string }> = [];
  for (const it of res.data?.items ?? []) {
    const mapped = mapSpotifyTrack(it.track);
    if (mapped) out.push({ ...mapped, playedAt: it.played_at || '' });
  }
  return out;
}

export async function getTopItems(
  ctx: SpotifyAuthContext | undefined,
  type: 'tracks' | 'artists',
  timeRange: 'short_term' | 'medium_term' | 'long_term' = 'short_term',
  limit = 15,
): Promise<{ tracks?: SpotifyTrackSummary[]; artists?: SpotifyArtistSummary[] }> {
  const safeLimit = Math.max(1, Math.min(50, Math.round(limit)));
  const res = await spotifyRequest<{ items?: unknown[] }>(ctx, 'GET', `/me/top/${type}`, {
    query: { time_range: timeRange, limit: safeLimit },
  });
  if (type === 'tracks') {
    return {
      tracks: (res.data?.items ?? []).map(mapSpotifyTrack).filter((x): x is SpotifyTrackSummary => Boolean(x)),
    };
  }
  return {
    artists: (res.data?.items ?? []).map(mapArtistItem).filter((x): x is SpotifyArtistSummary => Boolean(x)),
  };
}

/** Executes a fast deterministic Spotify voice intent and returns a crisp spoken reply. */
export async function executeSpotifyVoiceIntent(
  intent: SpotifyVoiceIntent,
  ctx?: SpotifyAuthContext,
  callMe = 'sir',
): Promise<{ reply: string; toolName: string }> {
  switch (intent.action) {
    case 'now_playing': {
      const state = await getPlaybackState(ctx);
      if (!state?.track) return { reply: `Nothing is playing on Spotify right now, ${callMe}.`, toolName: 'spotify_now_playing' };
      const status = state.isPlaying ? 'Now playing' : 'Paused on';
      return {
        reply: `${status} ${state.track.name} by ${state.track.artists.join(' and ')}.`,
        toolName: 'spotify_now_playing',
      };
    }
    case 'pause':
      await pauseSpotify(ctx);
      return { reply: `Spotify paused, ${callMe}.`, toolName: 'spotify_pause' };
    case 'resume':
      await playSpotify(ctx);
      return { reply: `Resuming Spotify playback, ${callMe}.`, toolName: 'spotify_play' };
    case 'next': {
      await nextTrack(ctx);
      return { reply: `Skipped to the next track, ${callMe}.`, toolName: 'spotify_skip' };
    }
    case 'previous': {
      await previousTrack(ctx);
      return { reply: `Going back to the previous track, ${callMe}.`, toolName: 'spotify_skip' };
    }
    case 'mute':
      await setVolumeSpotify(ctx, 0);
      return { reply: `Spotify volume muted, ${callMe}.`, toolName: 'spotify_volume' };
    case 'volume_set':
      await setVolumeSpotify(ctx, intent.percent);
      return { reply: `Spotify volume set to ${intent.percent} percent, ${callMe}.`, toolName: 'spotify_volume' };
    case 'volume_delta': {
      const state = await getPlaybackState(ctx);
      const current = state?.device?.volumePercent ?? 50;
      const target = clampVolume(current + intent.delta);
      await setVolumeSpotify(ctx, target);
      return { reply: `Spotify volume adjusted to ${target} percent, ${callMe}.`, toolName: 'spotify_volume' };
    }
    case 'shuffle':
      await setShuffleSpotify(ctx, intent.state);
      return { reply: `Shuffle turned ${intent.state ? 'on' : 'off'}, ${callMe}.`, toolName: 'spotify_playback_mode' };
    case 'repeat':
      await setRepeatSpotify(ctx, intent.state);
      return {
        reply: `Repeat set to ${intent.state === 'off' ? 'off' : intent.state}, ${callMe}.`,
        toolName: 'spotify_playback_mode',
      };
    case 'like_current': {
      const res = await saveTrackToLibrary(ctx);
      return { reply: `Saved ${res.savedTrack} to your Liked Songs, ${callMe}.`, toolName: 'spotify_like_track' };
    }
    case 'queue_query': {
      const res = await addToQueueSpotify(ctx, intent.query);
      return { reply: `Added ${res.queued} to your Spotify queue, ${callMe}.`, toolName: 'spotify_queue' };
    }
    case 'play_query': {
      const res = await playBySearchQuery(ctx, intent.query);
      return { reply: `Playing ${res.playing} on Spotify, ${callMe}.`, toolName: 'spotify_play' };
    }
  }
}
