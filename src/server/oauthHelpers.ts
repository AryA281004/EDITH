/**
 * Server-side 3P OAuth 2.0 Helpers (browser-bound CSRF state + PKCE + server sessions).
 * Anchored on globalThis with bounded TTL maps per oauth-integration guidelines.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING_STATES = 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const MAX_SESSIONS = 5000;
const SESSIONS_FILE = path.resolve(process.cwd(), '.edith-data', 'spotify-sessions.json');

export interface PendingOAuthState {
  nonceHash: string;
  codeVerifier: string;
  expiresAt: number;
}

export interface SpotifySessionRecord {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number; // Access token expiry epoch ms
  sessionExpiresAt: number; // Cookie/session entry expiry epoch ms
  userDisplayName?: string;
  userId?: string;
  product?: string;
}

const globalStore = globalThis as typeof globalThis & {
  __edithOAuthPendingStates?: Map<string, PendingOAuthState>;
  __edithSpotifySessions?: Map<string, SpotifySessionRecord>;
};

const pendingStates = (globalStore.__edithOAuthPendingStates ??= new Map());
const spotifySessions = (globalStore.__edithSpotifySessions ??= new Map());

function loadPersistedSpotifySessions(): void {
  try {
    if (!fs.existsSync(SESSIONS_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(SESSIONS_FILE, 'utf8')) as Record<string, SpotifySessionRecord>;
    if (!raw || typeof raw !== 'object') return;
    const now = Date.now();
    for (const [id, rec] of Object.entries(raw)) {
      if (rec && typeof rec.accessToken === 'string' && typeof rec.sessionExpiresAt === 'number' && rec.sessionExpiresAt > now) {
        spotifySessions.set(id, rec);
      }
    }
  } catch {
    // Ignore corrupt or missing session cache
  }
}

function persistSpotifySessions(): void {
  try {
    fs.mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true });
    const serialized: Record<string, SpotifySessionRecord> = {};
    for (const [id, rec] of spotifySessions.entries()) {
      serialized[id] = rec;
    }
    const tmp = `${SESSIONS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(serialized), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, SESSIONS_FILE);
  } catch {
    // Non-fatal if filesystem is read-only
  }
}

if (spotifySessions.size === 0) {
  loadPersistedSpotifySessions();
}

export const SPOTIFY_STATE_COOKIE = 'spotify_oauth_nonce';
export const SPOTIFY_SESSION_COOKIE = 'spotify_oauth_session';

export function getAppUrl(): string {
  const raw = (process.env['APP_URL'] || '').trim();
  if (!raw || (!raw.startsWith('http://') && !raw.startsWith('https://'))) {
    return 'http://localhost:3000';
  }
  return raw.replace(/\/+$/, '');
}

export function getExpectedOrigin(): string {
  try {
    return new URL(getAppUrl()).origin;
  } catch {
    return 'http://localhost:3000';
  }
}

export function isAllowedRequestOrigin(originHeader: string | undefined): boolean {
  if (!originHeader) return false;
  return originHeader === getExpectedOrigin();
}

export function getSpotifyRedirectUri(callbackPath = '/auth/callback'): string {
  return `${getAppUrl()}${callbackPath}`;
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

function base64UrlEncode(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function createSpotifyOAuthState(): {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
} {
  const now = Date.now();
  for (const [key, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(key);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }

  const state = crypto.randomBytes(32).toString('hex');
  const nonce = crypto.randomBytes(32).toString('hex');
  const codeVerifier = base64UrlEncode(crypto.randomBytes(48));
  const codeChallenge = base64UrlEncode(crypto.createHash('sha256').update(codeVerifier).digest());

  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    codeVerifier,
    expiresAt: now + STATE_TTL_MS,
  });

  return { state, nonce, codeVerifier, codeChallenge };
}

export function consumeSpotifyOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined,
): { valid: boolean; codeVerifier?: string } {
  if (!incomingState || !cookieNonce) return { valid: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { valid: false };
  pendingStates.delete(incomingState); // Single-use
  if (entry.expiresAt <= Date.now()) return { valid: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  const ok =
    expectedBuf.length === actualBuf.length && crypto.timingSafeEqual(expectedBuf, actualBuf);
  if (!ok) return { valid: false };
  return { valid: true, codeVerifier: entry.codeVerifier };
}

export function saveSpotifySession(
  sessionId: string,
  record: Omit<SpotifySessionRecord, 'sessionExpiresAt'>,
): void {
  const now = Date.now();
  for (const [key, entry] of spotifySessions.entries()) {
    if (entry.sessionExpiresAt <= now) spotifySessions.delete(key);
  }
  while (spotifySessions.size >= MAX_SESSIONS) {
    const oldest = spotifySessions.keys().next().value;
    if (!oldest) break;
    spotifySessions.delete(oldest);
  }
  spotifySessions.set(sessionId, {
    ...record,
    sessionExpiresAt: now + SESSION_TTL_MS,
  });
  persistSpotifySessions();
}

export function getSpotifySession(sessionId: string | undefined): SpotifySessionRecord | null {
  if (!sessionId) return null;
  const entry = spotifySessions.get(sessionId);
  if (!entry) return null;
  if (entry.sessionExpiresAt <= Date.now()) {
    spotifySessions.delete(sessionId);
    persistSpotifySessions();
    return null;
  }
  return entry;
}

export function deleteSpotifySession(sessionId: string | undefined): void {
  if (sessionId) {
    spotifySessions.delete(sessionId);
    persistSpotifySessions();
  }
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const payload = success
    ? { type: 'OAUTH_AUTH_SUCCESS', provider: 'spotify' }
    : { type: 'OAUTH_AUTH_ERROR', provider: 'spotify', error: errorMessage || 'Authentication failed' };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = success
    ? 'Spotify connected successfully. This window will close automatically.'
    : 'Spotify authentication failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Spotify OAuth Callback</title></head>
  <body style="font-family:system-ui,sans-serif;background:#090d14;color:#e5eef7;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center;">
    <script>
      (function () {
        var msg = ${safeJson};
        if (window.opener) {
          window.opener.postMessage(msg, window.location.origin);
          window.close();
        } else {
          window.location.href = '/spotify';
        }
      })();
    </script>
    <p>${statusText}</p>
  </body>
</html>`;
}
