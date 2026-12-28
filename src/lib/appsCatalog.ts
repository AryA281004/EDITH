/**
 * E.D.I.T.H. Built-in Apps Catalog, SSRF URL Validator & Intent Routing Helpers.
 * Pure module — zero side effects, runnable in Node unit tests and browser.
 */

export type AppCategory = 'intel' | 'productivity' | 'comms' | 'developer' | 'tactical' | 'custom';
export type AppActionKind = 'builtin' | 'webhook' | 'launcher';

export interface InstalledApp {
  id: string;
  name: string;
  category: AppCategory;
  kind: AppActionKind;
  description: string;
  enabled: boolean;
  requiresApproval?: boolean;
  toolName?: string;
  /** Webhook or Launcher URL template (e.g. https://... or https://youtube.com/results?search_query={{query}}) */
  endpointUrl?: string;
  httpMethod?: 'POST' | 'GET';
  samplePrompt: string;
  usageCount: number;
  lastUsedAt: number | null;
}

export const BUILTIN_APPS: InstalledApp[] = [
  {
    id: 'app-weather',
    name: 'Weather & Atmospheric Telemetry',
    category: 'intel',
    kind: 'builtin',
    toolName: 'get_weather',
    description: 'Live temperature, wind speed, humidity, and forecast for any city via Open-Meteo.',
    enabled: true,
    samplePrompt: 'Tokyo',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-web-reader',
    name: 'Webpage & Intel Reader',
    category: 'intel',
    kind: 'builtin',
    toolName: 'fetch_webpage',
    description: 'Reads and summarizes live public webpages, documentation, and news links.',
    enabled: true,
    samplePrompt: 'https://example.com',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-wiki',
    name: 'Wikipedia Knowledge Grid',
    category: 'intel',
    kind: 'builtin',
    toolName: 'wiki_lookup',
    description: 'Instant verified encyclopedia briefings on science, tech, history, and entities.',
    enabled: true,
    samplePrompt: 'Artificial intelligence',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-github',
    name: 'GitHub Code Intelligence',
    category: 'developer',
    kind: 'builtin',
    toolName: 'github_lookup',
    description: 'Inspects public GitHub repositories, star counts, languages, issues, and releases.',
    enabled: true,
    samplePrompt: 'facebook/react',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-markets',
    name: 'Live Crypto & FX Markets',
    category: 'intel',
    kind: 'builtin',
    toolName: 'get_market_price',
    description: 'Real-time cryptocurrency and currency exchange telemetry via CoinGecko & FX feeds.',
    enabled: true,
    samplePrompt: 'bitcoin',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-search',
    name: 'Google Search Grounding',
    category: 'intel',
    kind: 'builtin',
    description: 'Live web search citations and deep research synthesis across breaking topics.',
    enabled: true,
    samplePrompt: 'Latest orbital launch schedule',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-mail',
    name: 'Mail Composer & Approval Gate',
    category: 'comms',
    kind: 'builtin',
    toolName: 'draft_email',
    description: 'Drafts crisp messages, opens instant mailto compose links, and gates outbound sends.',
    enabled: true,
    requiresApproval: true,
    samplePrompt: 'Draft brief to team@stark.io',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-calendar',
    name: 'Tactical Calendar & Reminders',
    category: 'productivity',
    kind: 'builtin',
    toolName: 'get_calendar_events',
    description: 'Schedules briefings, fires timed countdown reminders, and exports .ics invites.',
    enabled: true,
    samplePrompt: 'Show upcoming schedule',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-memory',
    name: 'Long-Term Memory Vault',
    category: 'productivity',
    kind: 'builtin',
    toolName: 'recall_memories',
    description: 'Remembers personal preferences, facts, and mission details across sessions.',
    enabled: true,
    samplePrompt: 'Recall saved workspace facts',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-calc',
    name: 'Precision Tactical Calculator',
    category: 'developer',
    kind: 'builtin',
    toolName: 'calculate',
    description: 'Evaluates multi-step mathematical, financial, and orbital trajectory formulas.',
    enabled: true,
    samplePrompt: '(299792458 / 1000) * 60',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-recon',
    name: 'Authorized Security Recon',
    category: 'tactical',
    kind: 'builtin',
    toolName: 'security_recon_scan',
    description: 'Approval-gated passive audit of TLS, HSTS, CSP, and response headers.',
    enabled: true,
    requiresApproval: true,
    samplePrompt: 'example.com',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-spotify',
    name: 'Spotify Music Control',
    category: 'custom',
    kind: 'builtin',
    toolName: 'spotify_now_playing',
    description: 'Controls playback, song changes, volume, queue, search, playlists, and Liked Songs on Spotify.',
    enabled: true,
    samplePrompt: 'What is playing on Spotify?',
    usageCount: 0,
    lastUsedAt: null,
  },
  {
    id: 'app-youtube-launcher',
    name: 'YouTube Media Launcher',
    category: 'custom',
    kind: 'launcher',
    endpointUrl: 'https://www.youtube.com/results?search_query={{query}}',
    description: 'Generates instant launch cards to open any tutorial, music, or video search on YouTube.',
    enabled: true,
    samplePrompt: 'Iron Man suit up scenes',
    usageCount: 0,
    lastUsedAt: null,
  },
];

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h === 'localhost.localdomain' ||
    h === '0.0.0.0' ||
    h === '::' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 private / loopback / link-local / CGNAT checks
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4Match) {
    const [, aStr, bStr, cStr, dStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    const c = Number(cStr);
    const d = Number(dStr);
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true; // Cloud metadata 169.254.169.254
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // IPv6 ULA (fc00::/7) & link-local (fe80::/10)
  if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) {
    return true;
  }

  return false;
}

/**
 * Validates that a user-supplied URL is strictly public http(s) and does not target
 * internal hosts, loopback addresses, or cloud metadata services.
 */
export function isSafePublicUrl(rawUrl: string): { valid: boolean; normalized?: string; reason?: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { valid: false, reason: 'URL is empty' };
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1].toLowerCase();
    if (scheme !== 'http' && scheme !== 'https') {
      return { valid: false, reason: 'Only http and https URLs are permitted' };
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith('http://') || trimmed.startsWith('https://') ? trimmed : `https://${trimmed}`);
  } catch {
    return { valid: false, reason: 'Malformed URL' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Only http and https URLs are permitted' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Embedded URL credentials are not allowed' };
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    return { valid: false, reason: 'Private, loopback, and metadata addresses are blocked' };
  }
  return { valid: true, normalized: parsed.toString() };
}

/** Strips HTML script/style tags and collapses whitespace into clean readable text. */
export function stripHtmlToText(html: string, maxChars = 4000): string {
  if (!html) return '';
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ');
  const text = withoutScripts
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/** Determines whether a message should arm E.D.I.T.H.'s actionable tool suite. */
export function shouldEnableActionTools(message: string, apps: InstalledApp[] = []): boolean {
  const text = message.toLowerCase();
  if (
    /\b(remember|recall|forget|memory|memories|remind|reminder|alarm|timer|email|mail|draft|send|calendar|schedule|event|meeting|system|cpu|ram|health|status|uptime|self[- ]?test|diagnostics|recon|scan|security|calculate|math|percent|weather|forecast|temperature|rain|wind|github|repo|stars|bitcoin|btc|eth|ethereum|crypto|price|stock|usd|eur|inr|wiki|wikipedia|read|summarize|fetch|url|http|https|open|launch|youtube|play|run|trigger|webhook|app|apps|knowledge|source|sources|document|docs|indexed|search notes|agent|workflow|file|files|folder|directory|dir|ls|cat|pwd|git|npm|node|tsx|script|command|shell|terminal|bash|exec|execute|process|processes|ports|ps|instance|workspace|skydive|create|write|edit|patch|modify|delete|remove|list|find|grep|inspect|spotify|song|songs|music|track|tracks|playlist|playlists|album|albums|artist|artists|skip|next|previous|prev|pause|resume|volume|shuffle|repeat|queue|like|liked|recent|playing|mute|unmute|louder|quieter|speaker|device|devices|screen|screenshot|browser|webpage|website|navigate|click|scroll|fill|form|download|aws|ec2|computer|tab|tabs|notepad|dry[- ]?run|guide|desktop|freefall)\b/i.test(
      text,
    )
  ) {
    return true;
  }
  return apps.some((a) => a.enabled && text.includes(a.name.toLowerCase()));
}
