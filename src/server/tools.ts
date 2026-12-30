import fs from 'fs';
import os from 'os';
import { isSafePublicUrl, stripHtmlToText } from '../lib/appsCatalog';
import { evaluateToolRisk, redactSecrets } from '../lib/edithSafety';
import {
  buildApprovalScopeKey,
  evaluateInstancePermission,
  isInstanceTool,
} from '../lib/instanceGuard';
import { computeBrainSpeedScore, computeSystemHealthScore } from '../lib/localContext';
import { COMPUTER_LIVE_TOOL_SPECS, mapLiveToolCallToAction } from '../lib/computerLive';
import type { ComputerAdapterKind, ExecutionMode } from '../lib/computerUse';
import { computerEngine } from './computerEngine';
import { loadState, recordAction, saveState, type ReconFinding } from './db';
import { eventBus } from './eventBus';
import {
  executeInstanceDeleteFile,
  executeInstanceExec,
  executeInstanceFindFiles,
  executeInstanceListDir,
  executeInstanceProcesses,
  executeInstanceReadFile,
  executeInstanceWriteFile,
} from './instanceOps';
import { ingestContentIntoSource, searchKnowledge } from './knowledgeStore';
import { callNvidiaSystemOne, hasNvidiaKey } from './nvidia';
import {
  addToQueueSpotify,
  addTracksToPlaylist,
  createPlaylist,
  getDevicesSpotify,
  getLikedTracks,
  getPlaybackState,
  getQueueSpotify,
  getRecentlyPlayed,
  getTopItems,
  getUserPlaylists,
  nextTrack,
  pauseSpotify,
  playBySearchQuery,
  playSpotify,
  previousTrack,
  saveTrackToLibrary,
  searchSpotify,
  seekSpotify,
  setRepeatSpotify,
  setShuffleSpotify,
  setVolumeSpotify,
  transferPlaybackSpotify,
  type SpotifyAuthContext,
} from './spotify';

export const EDITH_FUNCTION_TOOLS = [
  {
    type: 'function' as const,
    name: 'remember_fact',
    description: 'Store an important personal fact, preference, or project detail in E.D.I.T.H. long-term memory.',
    parameters: {
      type: 'object',
      properties: {
        fact: { type: 'string', description: 'The fact or note to remember.' },
        category: { type: 'string', description: 'Category such as personal, project, preference, or note.' },
      },
      required: ['fact'],
    },
  },
  {
    type: 'function' as const,
    name: 'recall_memories',
    description: 'Search stored E.D.I.T.H. memories matching a query or return recent memories.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keyword or topic to search in memory.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'forget_memory',
    description: 'Delete a stored memory matching a keyword or phrase.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Phrase or keyword identifying the memory to remove.' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'set_reminder',
    description: 'Set a timed reminder for the user.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'What to remind the user about.' },
        in_minutes: { type: 'number', description: 'Minutes from now when the reminder should fire.' },
      },
      required: ['title'],
    },
  },
  {
    type: 'function' as const,
    name: 'list_reminders',
    description: 'List active or upcoming reminders.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'get_calendar_events',
    description: 'Read upcoming calendar events from the workspace schedule.',
    parameters: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Optional YYYY-MM-DD date filter.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'create_calendar_event',
    description: 'Add a new event to the workspace calendar.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title of the event.' },
        start_time: { type: 'string', description: 'Start time in HH:MM 24h format.' },
        end_time: { type: 'string', description: 'End time in HH:MM 24h format.' },
        location: { type: 'string', description: 'Optional location or link.' },
      },
      required: ['title', 'start_time'],
    },
  },
  {
    type: 'function' as const,
    name: 'draft_email',
    description: 'Create an email draft. Never sends automatically without explicit send_email approval.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address.' },
        subject: { type: 'string', description: 'Email subject.' },
        body: { type: 'string', description: 'Email message body.' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    type: 'function' as const,
    name: 'send_email',
    description: 'Request approval to send an outbound email. Always enters the Approval Gate before dispatch.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'Recipient email address.' },
        subject: { type: 'string', description: 'Email subject.' },
        body: { type: 'string', description: 'Email message body.' },
      },
      required: ['to', 'subject', 'body'],
    },
  },
  {
    type: 'function' as const,
    name: 'run_system_check',
    description: 'Check live CPU, RAM, uptime, voiceprint, and armed apps status.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'security_recon_scan',
    description: 'Request approval to inspect HTTP security headers and posture for an authorized target domain.',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'Authorized hostname or URL to inspect (e.g. example.com).' },
      },
      required: ['target'],
    },
  },
  {
    type: 'function' as const,
    name: 'calculate',
    description: 'Evaluate a numeric mathematical expression accurately.',
    parameters: {
      type: 'object',
      properties: {
        expression: { type: 'string', description: 'Arithmetic expression such as (42 * 1.18) + 15.' },
      },
      required: ['expression'],
    },
  },
  {
    type: 'function' as const,
    name: 'get_weather',
    description: 'Fetch real-time weather telemetry (temperature, wind, humidity, forecast) for any city.',
    parameters: {
      type: 'object',
      properties: {
        location: { type: 'string', description: 'City name such as Tokyo, London, New York, or Mumbai.' },
      },
      required: ['location'],
    },
  },
  {
    type: 'function' as const,
    name: 'fetch_webpage',
    description: 'Fetch and read plain-text contents from a public https webpage URL.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public https:// URL to fetch and read.' },
      },
      required: ['url'],
    },
  },
  {
    type: 'function' as const,
    name: 'github_lookup',
    description: 'Look up live GitHub repository telemetry (stars, description, language, issues) or search repos.',
    parameters: {
      type: 'object',
      properties: {
        repo_or_query: { type: 'string', description: 'Repo slug like owner/name or a search term.' },
      },
      required: ['repo_or_query'],
    },
  },
  {
    type: 'function' as const,
    name: 'get_market_price',
    description: 'Get live cryptocurrency or currency exchange market rates.',
    parameters: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'Asset symbol or name like bitcoin, ethereum, solana, or usd/inr.' },
        vs_currency: { type: 'string', description: 'Quote currency such as usd, eur, or inr (defaults to usd).' },
      },
      required: ['symbol'],
    },
  },
  {
    type: 'function' as const,
    name: 'wiki_lookup',
    description: 'Fetch a concise factual summary from Wikipedia for a topic or entity.',
    parameters: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Topic, person, technology, or place to look up.' },
      },
      required: ['topic'],
    },
  },
  {
    type: 'function' as const,
    name: 'run_custom_app',
    description: 'Execute or launch an installed custom Webhook or Web App Launcher installed in E.D.I.T.H. Apps.',
    parameters: {
      type: 'object',
      properties: {
        app_id_or_name: { type: 'string', description: 'Installed app ID or app name (e.g. YouTube Media Launcher).' },
        query: { type: 'string', description: 'Payload text or search query to send to the app.' },
      },
      required: ['app_id_or_name'],
    },
  },
  {
    type: 'function' as const,
    name: 'search_knowledge',
    description: 'Search indexed Data Sources & Knowledge Store chunks for documents, notes, crawled web pages, or GitHub READMEs.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query to match against indexed Knowledge Store chunks.' },
        top_k: { type: 'number', description: 'Maximum matching chunks to return (default 4).' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'ingest_knowledge',
    description: 'Index a new note or document snippet into the E.D.I.T.H. Knowledge Store for future semantic retrieval.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Descriptive title for this knowledge entry.' },
        content: { type: 'string', description: 'Document or note text to chunk and index.' },
      },
      required: ['title', 'content'],
    },
  },
  {
    type: 'function' as const,
    name: 'instance_list_dir',
    description: 'List files and subdirectories inside the authorized E.D.I.T.H. instance workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative workspace path (e.g. "." or "src/components").' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'instance_find_files',
    description: 'Find files inside the instance workspace matching a filename or path pattern.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Substring to match against file paths (e.g. ".ts", "server", "hud").' },
        directory: { type: 'string', description: 'Optional relative starting directory (default ".").' },
        limit: { type: 'number', description: 'Max files to return (default 40).' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'instance_read_file',
    description: 'Read text contents from a file inside the instance workspace (secrets are automatically protected/redacted).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path to the file inside the workspace.' },
        startLine: { type: 'number', description: 'Optional 1-indexed start line.' },
        endLine: { type: 'number', description: 'Optional 1-indexed end line.' },
      },
      required: ['path'],
    },
  },
  {
    type: 'function' as const,
    name: 'instance_write_file',
    description: 'Create, overwrite, or append to a file inside the instance workspace. Requires operator approval before writing.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative target file path inside workspace.' },
        content: { type: 'string', description: 'Text content to write.' },
        mode: { type: 'string', description: 'Write mode: "overwrite" (default) or "append".' },
      },
      required: ['path', 'content'],
    },
  },
  {
    type: 'function' as const,
    name: 'instance_delete_file',
    description: 'Delete a non-critical file inside the instance workspace. Always requires critical operator approval.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path to remove.' },
      },
      required: ['path'],
    },
  },
  {
    type: 'function' as const,
    name: 'instance_processes',
    description: 'Inspect running OS processes, memory usage, load average, Node PID, and runtime details on the instance.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function' as const,
    name: 'instance_exec',
    description: 'Execute a single direct binary command inside the instance workspace (e.g. "git status", "ls -la", "npm test", "node -v"). Always requires operator permission before running unless session-granted.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Single direct command string without pipes or chaining (e.g. "git status").' },
        cwd: { type: 'string', description: 'Optional relative working directory inside workspace (default ".").' },
      },
      required: ['command'],
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_now_playing',
    description: 'Check what song is currently playing on Spotify (title, artist, album, progress, volume, shuffle, repeat, device).',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function' as const,
    name: 'spotify_play',
    description: 'Resume Spotify playback or search and play a specific song, artist, album, or playlist.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional song, artist, album, playlist name, or Spotify URI/URL to play. Omit to resume current playback.' },
        type: { type: 'string', description: 'Optional entity hint: track, artist, album, or playlist.' },
        device_id: { type: 'string', description: 'Optional Spotify device ID.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_pause',
    description: 'Pause the currently playing Spotify track.',
    parameters: {
      type: 'object',
      properties: { device_id: { type: 'string', description: 'Optional Spotify device ID.' } },
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_skip',
    description: 'Skip to the next song or go back to the previous song on Spotify.',
    parameters: {
      type: 'object',
      properties: {
        direction: { type: 'string', description: '"next" or "previous" (default "next").' },
        device_id: { type: 'string', description: 'Optional Spotify device ID.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_volume',
    description: 'Set Spotify playback volume (0 to 100 percent).',
    parameters: {
      type: 'object',
      properties: {
        volume_percent: { type: 'number', description: 'Target volume from 0 to 100.' },
        device_id: { type: 'string', description: 'Optional Spotify device ID.' },
      },
      required: ['volume_percent'],
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_seek',
    description: 'Seek to a specific timestamp (in seconds) in the currently playing Spotify song.',
    parameters: {
      type: 'object',
      properties: {
        position_seconds: { type: 'number', description: 'Target playback position in seconds.' },
        device_id: { type: 'string', description: 'Optional Spotify device ID.' },
      },
      required: ['position_seconds'],
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_playback_mode',
    description: 'Toggle Spotify shuffle mode or set repeat mode (off, track, or context).',
    parameters: {
      type: 'object',
      properties: {
        shuffle: { type: 'boolean', description: 'True to enable shuffle, false to disable.' },
        repeat: { type: 'string', description: 'Repeat mode: "off", "track", or "context".' },
        device_id: { type: 'string', description: 'Optional Spotify device ID.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_queue',
    description: 'View the upcoming Spotify queue or add a song to the queue by name or Spotify URI.',
    parameters: {
      type: 'object',
      properties: {
        add_query: { type: 'string', description: 'Optional song name or Spotify URI to add to the queue.' },
        device_id: { type: 'string', description: 'Optional Spotify device ID.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_search',
    description: 'Search Spotify catalog for tracks, artists, albums, or playlists.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query.' },
        limit: { type: 'number', description: 'Max results per type (default 5).' },
      },
      required: ['query'],
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_devices',
    description: 'List connected Spotify Connect playback devices or transfer playback to a device.',
    parameters: {
      type: 'object',
      properties: {
        transfer_to_device_id: { type: 'string', description: 'Optional device ID to transfer playback to.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_playlists',
    description: 'List the user\'s Spotify playlists.',
    parameters: {
      type: 'object',
      properties: { limit: { type: 'number', description: 'Max playlists to return (default 20).' } },
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_create_playlist',
    description: 'Create a new Spotify playlist and optionally add tracks matching a list of search queries.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Playlist name.' },
        description: { type: 'string', description: 'Optional playlist description.' },
        is_public: { type: 'boolean', description: 'Whether the playlist should be public (default false).' },
        track_queries: { type: 'array', items: { type: 'string' }, description: 'Optional song names or Spotify URIs to add.' },
      },
      required: ['name'],
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_like_track',
    description: 'Save the currently playing song (or a specified track ID/URI) to Spotify Liked Songs.',
    parameters: {
      type: 'object',
      properties: {
        track_id_or_uri: { type: 'string', description: 'Optional Spotify track ID or URI. Omit to like the currently playing track.' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'spotify_library_stats',
    description: 'Fetch recently played tracks, Liked Songs, or top tracks/artists from Spotify.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', description: '"recent", "liked", "top_tracks", or "top_artists".' },
        time_range: { type: 'string', description: 'For top items: "short_term", "medium_term", or "long_term".' },
      },
    },
  },
  {
    type: 'function' as const,
    name: 'computer_start_task',
    description: 'Start an autonomous Freefall-parity Computer Use task session (Observe -> Plan -> Validate -> Execute -> Verify). Defaults to safe dry_run mode unless another mode is explicitly set.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Natural-language task description to execute or simulate on screen.' },
        mode: { type: 'string', description: 'Optional mode: "dry_run", "background", "drive", or "guide".' },
        start_url: { type: 'string', description: 'Optional public http/https URL to open first in Chromium.' },
        adapter: { type: 'string', description: 'Optional adapter: "browser", "windows_companion", or "screen_observer".' },
      },
      required: ['task'],
    },
  },
  {
    type: 'function' as const,
    name: 'computer_status',
    description: 'Check current Computer Use session state, execution mode, active app, and detected #N elements.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function' as const,
    name: 'computer_control',
    description: 'Pause, resume, or emergency-stop the active Computer Use session.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '"pause", "resume", or "stop".' },
        reason: { type: 'string', description: 'Optional reason for the state change.' },
      },
      required: ['command'],
    },
  },
  {
    type: 'function' as const,
    name: 'computer_observe_screen',
    description: 'Capture a fresh screen observation with interactive #N elements and active window details.',
    parameters: { type: 'object', properties: {} },
  },
  {
    type: 'function' as const,
    name: 'computer_command',
    description: 'Run a single Freefall command (e.g., "click #1", "scroll down", "open example.com", "point \'Click Save\'") through the safety engine.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Single Freefall command or instant phrase.' },
      },
      required: ['command'],
    },
  },
  {
    type: 'function' as const,
    name: 'computer_set_mode',
    description: 'Switch E.D.I.T.H. Computer Use execution mode between dry_run, background, drive, and guide.',
    parameters: {
      type: 'object',
      properties: {
        mode: { type: 'string', description: '"dry_run", "background", "drive", or "guide".' },
      },
      required: ['mode'],
    },
  },
  ...COMPUTER_LIVE_TOOL_SPECS.filter((spec) =>
    [
      'computer_open_app',
      'computer_open_url',
      'computer_list_apps',
      'computer_search_files',
      'computer_open_file',
      'computer_list_windows',
      'computer_focus_window',
      'computer_window_control',
      'computer_media',
      'computer_clipboard',
      'computer_system_info',
    ].includes(spec.name),
  ).map((spec) => ({
    type: 'function' as const,
    name: spec.name,
    description: spec.description,
    parameters: lowerSchemaTypes(spec.parameters as unknown as Record<string, unknown>),
  })),
];

const DIRECT_COMPUTER_OS_TOOL_NAMES = new Set([
  'computer_open_app',
  'computer_open_url',
  'computer_list_apps',
  'computer_search_files',
  'computer_open_file',
  'computer_list_windows',
  'computer_focus_window',
  'computer_window_control',
  'computer_media',
  'computer_clipboard',
  'computer_system_info',
]);

function lowerSchemaTypes(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'type' && typeof v === 'string') {
      out[k] = v.toLowerCase();
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = lowerSchemaTypes(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function computeMachineStats() {
  const s = loadState();
  const totalMem = os.totalmem() / (1024 * 1024 * 1024);
  const freeMem = os.freemem() / (1024 * 1024 * 1024);
  const usedMem = Math.max(0.2, totalMem - freeMem);
  const cpus = os.cpus();
  const cpuCount = cpus.length || 1;
  const load1 = os.loadavg()[0] ?? 0.25;
  const cpuPct = Math.min(98, Math.max(4, Math.round((load1 / cpuCount) * 100) || 14));
  const ramPct = Math.round((usedMem / totalMem) * 100);

  let diskFreePct = 72;
  try {
    const stat = fs.statfsSync(process.cwd());
    if (stat && stat.blocks > 0) {
      diskFreePct = Math.max(1, Math.min(99, Math.round((stat.bavail / stat.blocks) * 100)));
    }
  } catch {
    // Fallback cleanly if statfsSync is restricted
  }

  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasNvidia = hasNvidiaKey();
  const hasAiLink = hasNvidia || hasGemini;
  const enabledAppsCount = s.apps.filter((a) => a.enabled).length;
  const cpuHeadroom = Math.max(0, 100 - cpuPct);
  const memoryFree = Math.max(0, 100 - ramPct);
  const brainLink = hasAiLink ? 100 : 0;
  const brainSpeed = hasAiLink ? computeBrainSpeedScore(s.telemetry.lastReplyMs) : 0;
  const health = computeSystemHealthScore({
    cpuPct,
    ramPct,
    diskFreePct,
    hasAiLink,
  });

  return {
    cpu: cpuPct,
    cpuHeadroom,
    ram_used: Number(usedMem.toFixed(1)),
    ram_total: Number(totalMem.toFixed(1)),
    ram_pct: ramPct,
    memoryFree,
    diskFree: diskFreePct,
    brainLink,
    brainSpeed,
    health,
    uptime_s: Math.floor((Date.now() - s.bootedAt) / 1000),
    reply_ms: s.telemetry.lastReplyMs,
    totalCalls: s.telemetry.totalCalls,
    hostArch: `${os.platform()} · ${os.arch()}`,
    cpuModel: (cpus[0]?.model || 'Neural Compute Unit').trim(),
    model: hasNvidia ? 'nvidia/nemotron-3.5-lightning-30b-a3b' : 'gemini-3.5-flash-lite',
    providers: { nvidia: hasNvidia, gemini: hasGemini },
    appsArmed: enabledAppsCount,
    appsTotal: s.apps.length,
    memoriesCount: s.memories.length,
    remindersPending: s.reminders.filter((r) => r.status === 'pending').length,
    actions: s.actions.slice(0, 8),
    voiceEnrolled: s.voiceprint.enrolled,
    pendingApprovals: s.approvals.filter((a) => a.status === 'pending').length,
  };
}

export async function runSafeReconScan(targetRaw: string): Promise<{ findings: ReconFinding[]; counts: Record<string, number> }> {
  const cleanHost = targetRaw.replace(/^https?:\/\//i, '').split('/')[0].trim() || 'example.com';
  const url = `https://${cleanHost}`;
  const findings: ReconFinding[] = [];

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(url, { method: 'HEAD', signal: controller.signal });
    clearTimeout(timer);

    const headers = res.headers;
    if (!headers.get('strict-transport-security')) {
      findings.push({
        severity: 'medium',
        title: 'Missing Strict-Transport-Security (HSTS) header',
        target: cleanHost,
        detail: 'HSTS header was not observed on HTTPS response.',
      });
    }
    if (!headers.get('content-security-policy')) {
      findings.push({
        severity: 'medium',
        title: 'Missing Content-Security-Policy header',
        target: cleanHost,
        detail: 'No CSP directive returned in response headers.',
      });
    }
    if (!headers.get('x-frame-options')) {
      findings.push({
        severity: 'low',
        title: 'Missing X-Frame-Options clickjacking defense',
        target: cleanHost,
        detail: 'Header X-Frame-Options not detected.',
      });
    }
    const serverHeader = headers.get('server');
    if (serverHeader) {
      findings.push({
        severity: 'info',
        title: `Server banner exposed: ${serverHeader}`,
        target: cleanHost,
        detail: 'HTTP Server header reveals platform fingerprint.',
      });
    }
    findings.push({
      severity: 'info',
      title: `HTTPS reachable (HTTP ${res.status})`,
      target: cleanHost,
      detail: 'TLS endpoint responded to passive header audit.',
    });
  } catch {
    findings.push({
      severity: 'info',
      title: `Passive posture audit queued (offline/unreachable: ${cleanHost})`,
      target: cleanHost,
      detail: 'Network probe timed out or target unreachable from container.',
    });
  }

  const counts: Record<string, number> = {};
  for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1;

  recordAction('security', 'security_recon_scan', { target: cleanHost }, `Found ${findings.length} posture items on ${cleanHost}`);
  return { findings, counts };
}

function safeMathEval(expr: string): number {
  const sanitized = expr.replace(/[^0-9+\-*/().%\s]/g, '');
  if (!sanitized.trim()) throw new Error('Invalid math expression');
  const fn = new Function(`"use strict"; return (${sanitized});`);
  const val = fn();
  if (typeof val !== 'number' || !Number.isFinite(val)) throw new Error('Non-finite result');
  return val;
}

function weatherCodeLabel(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code <= 3) return 'Partly cloudy';
  if (code <= 48) return 'Foggy';
  if (code <= 67) return 'Rain';
  if (code <= 77) return 'Snow';
  if (code <= 82) return 'Rain showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Variable conditions';
}

export async function runCustomAppExecution(appIdOrName: string, query: string): Promise<Record<string, unknown>> {
  const s = loadState();
  const needle = appIdOrName.toLowerCase().trim();
  const app = s.apps.find(
    (a) => a.id.toLowerCase() === needle || a.name.toLowerCase().includes(needle),
  );
  if (!app) {
    return { error: `No installed app matched "${appIdOrName}"` };
  }
  if (!app.enabled) {
    return { error: `${app.name} is currently disabled. Enable it in Apps first.` };
  }

  app.usageCount += 1;
  app.lastUsedAt = Date.now();

  if (app.kind === 'launcher' && app.endpointUrl) {
    const targetUrl = app.endpointUrl.includes('{{query}}')
      ? app.endpointUrl.replace(/\{\{query\}\}/g, encodeURIComponent(query || app.samplePrompt))
      : app.endpointUrl;
    const check = isSafePublicUrl(targetUrl);
    if (!check.valid) return { error: check.reason };
    saveState();
    return {
      launched: true,
      appName: app.name,
      launchUrl: check.normalized,
      summary: `Ready to open ${app.name}: ${check.normalized}`,
    };
  }

  if (app.kind === 'webhook' && app.endpointUrl) {
    const check = isSafePublicUrl(app.endpointUrl);
    if (!check.valid || !check.normalized) return { error: check.reason || 'Unsafe endpoint URL' };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6000);
    try {
      const method = app.httpMethod || 'POST';
      const url = method === 'GET' && query
        ? `${check.normalized}${check.normalized.includes('?') ? '&' : '?'}q=${encodeURIComponent(query)}`
        : check.normalized;
      const res = await fetch(url, {
        method,
        signal: ac.signal,
        headers: method === 'POST' ? { 'Content-Type': 'application/json' } : undefined,
        body: method === 'POST' ? JSON.stringify({ source: 'E.D.I.T.H.', app: app.name, query, ts: Date.now() }) : undefined,
      });
      clearTimeout(timer);
      const bodyPreview = (await res.text()).slice(0, 400);
      saveState();
      return {
        executed: res.ok,
        status: res.status,
        appName: app.name,
        responsePreview: bodyPreview || `HTTP ${res.status}`,
      };
    } catch (err) {
      clearTimeout(timer);
      return { error: `Webhook request failed: ${(err as Error).message}` };
    }
  }

  saveState();
  return { ready: true, appName: app.name, note: 'Built-in tool ready' };
}

export async function runInstalledAppById(appId: string, input?: string): Promise<unknown> {
  const s = loadState();
  const app = s.apps.find((a) => a.id === appId);
  if (!app) throw new Error('App not found');
  const q = (input || app.samplePrompt || '').trim();

  if (app.kind === 'builtin' && app.toolName) {
    let args: Record<string, unknown> = {};
    switch (app.toolName) {
      case 'get_weather':
        args = { location: q || 'Tokyo' };
        break;
      case 'fetch_webpage':
        args = { url: q || 'https://example.com' };
        break;
      case 'wiki_lookup':
        args = { topic: q || 'Iron Man' };
        break;
      case 'github_lookup':
        args = { repo_or_query: q || 'facebook/react' };
        break;
      case 'get_market_price':
        args = { symbol: q || 'bitcoin', vs_currency: 'usd' };
        break;
      case 'calculate':
        args = { expression: q || '42 * 1.18' };
        break;
      case 'recall_memories':
        args = { query: '' };
        break;
      case 'get_calendar_events':
        args = {};
        break;
      case 'draft_email':
        args = { to: 'team@stark.io', subject: 'Briefing Update', body: q || 'Telemetry nominal.' };
        break;
      case 'security_recon_scan':
        return await runSafeReconScan(q || 'example.com');
      default:
        args = {};
    }
    const res = await executeToolCall(app.toolName, args, 'chat');
    app.usageCount += 1;
    app.lastUsedAt = Date.now();
    saveState();
    return res.output;
  }

  const res = await runCustomAppExecution(app.id, q);
  recordAction('apps', `app:${app.name}`, { query: q }, JSON.stringify(res));
  return res;
}

export async function executeToolCall(
  name: string,
  args: Record<string, unknown>,
  channel: 'hud' | 'chat' | 'agent' = 'hud',
  ctx?: SpotifyAuthContext,
): Promise<{ output: unknown; pendingApproval?: { id: string; description: string } }> {
  const s = loadState();
  const safeArgs = JSON.parse(redactSecrets(JSON.stringify(args)).redacted) as Record<string, unknown>;
  const toolT0 = Date.now();
  eventBus.publish('tool_call_start', { tool: name, channel, args: safeArgs }, channel);

  if (name === 'run_custom_app') {
    const needle = String(safeArgs.app_id_or_name || '').toLowerCase().trim();
    const matchedApp = s.apps.find((a) => a.id.toLowerCase() === needle || a.name.toLowerCase().includes(needle));
    if (matchedApp?.requiresApproval) {
      safeArgs._requireApproval = true;
      safeArgs.app_name = matchedApp.name;
      safeArgs.app_id = matchedApp.id;
    }
  }

  const instanceEval = isInstanceTool(name)
    ? evaluateInstancePermission(name, safeArgs, s.instancePolicy)
    : null;

  if (instanceEval?.blocked) {
    const blockedOut = { status: 'blocked', error: instanceEval.blockReason || 'Action blocked by operator policy' };
    recordAction(channel, name, safeArgs, JSON.stringify(blockedOut));
    return { output: blockedOut };
  }

  const risk = instanceEval
    ? {
        requiresApproval: instanceEval.requiresApproval,
        tier: instanceEval.tier,
        description: instanceEval.description,
      }
    : evaluateToolRisk(name, safeArgs);

  if (risk.requiresApproval) {
    let systemOneDecision: unknown = undefined;
    if (hasNvidiaKey()) {
      try {
        systemOneDecision = await callNvidiaSystemOne({
          state: `Task: ${channel} execution.\nProposed tool action: ${name} (${risk.description}).\nArguments: ${JSON.stringify(safeArgs)}`,
        });
      } catch {
        // Fallback gracefully to deterministic risk policy
      }
    }

    const scopeKey = instanceEval?.scopeKey || buildApprovalScopeKey(name, safeArgs);
    const approvalId = `apr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newApproval = {
      id: approvalId,
      action_type: name,
      tier: risk.tier,
      description: risk.description,
      payload: systemOneDecision ? { ...safeArgs, systemOneDecision } : safeArgs,
      scopeKey,
      created_at: Date.now() / 1000,
      status: 'pending' as const,
    };
    s.approvals.unshift(newApproval);
    if (name === 'send_email') {
      s.drafts.unshift({
        id: `draft-${Date.now()}`,
        to: String(safeArgs.to || ''),
        subject: String(safeArgs.subject || ''),
        body: String(safeArgs.body || ''),
        status: 'pending_approval',
        createdAt: Date.now(),
      });
    }
    saveState();
    eventBus.publish('approval_requested', {
      id: approvalId,
      action_type: name,
      tier: risk.tier,
      description: risk.description,
      channel,
    }, channel);
    recordAction(channel, name, safeArgs, `Paused for operator approval (${risk.tier}): ${risk.description}`);
    return {
      output: {
        status: 'awaiting_approval',
        approval_id: approvalId,
        scope_key: scopeKey,
        systemOneDecision,
        message: `Permission required: ${risk.description}. Ask the operator to approve or deny it (they can click Approve or say "Approve").`,
      },
      pendingApproval: { id: approvalId, description: risk.description },
    };
  }

  let output: unknown;

  switch (name) {
    case 'remember_fact': {
      const fact = redactSecrets(String(args.fact || '')).redacted.trim();
      const category = String(args.category || 'general').trim();
      const item = {
        id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        text: fact,
        category,
        createdAt: Date.now(),
      };
      s.memories.unshift(item);
      saveState();
      output = { saved: true, id: item.id, fact: item.text };
      break;
    }
    case 'recall_memories': {
      const q = String(args.query || '').toLowerCase().trim();
      const matches = q
        ? s.memories.filter((m) => m.text.toLowerCase().includes(q) || m.category.toLowerCase().includes(q))
        : s.memories.slice(0, 10);
      output = { count: matches.length, memories: matches.slice(0, 10).map((m) => m.text) };
      break;
    }
    case 'forget_memory': {
      const q = String(args.query || '').toLowerCase().trim();
      const before = s.memories.length;
      s.memories = s.memories.filter((m) => !m.text.toLowerCase().includes(q));
      saveState();
      output = { removed: before - s.memories.length, remaining: s.memories.length };
      break;
    }
    case 'set_reminder': {
      const title = redactSecrets(String(args.title || 'Reminder')).redacted;
      const mins = Math.max(1, Number(args.in_minutes || 10));
      const rem = {
        id: `rem-${Date.now()}`,
        title,
        dueAt: Date.now() + mins * 60_000,
        status: 'pending' as const,
        createdAt: Date.now(),
      };
      s.reminders.unshift(rem);
      saveState();
      output = { scheduled: true, title: rem.title, in_minutes: mins, due: new Date(rem.dueAt).toLocaleTimeString() };
      break;
    }
    case 'list_reminders': {
      const active = s.reminders.filter((r) => r.status === 'pending');
      output = {
        count: active.length,
        reminders: active.map((r) => ({ title: r.title, due: new Date(r.dueAt).toLocaleTimeString() })),
      };
      break;
    }
    case 'get_calendar_events': {
      const date = args.date ? String(args.date) : undefined;
      const events = date ? s.calendar.filter((e) => e.date === date) : s.calendar;
      output = { count: events.length, events };
      break;
    }
    case 'create_calendar_event': {
      const ev = {
        id: `cal-${Date.now()}`,
        title: String(args.title || 'Event'),
        startTime: String(args.start_time || '12:00'),
        endTime: String(args.end_time || '13:00'),
        date: new Date().toISOString().slice(0, 10),
        location: args.location ? String(args.location) : undefined,
      };
      s.calendar.push(ev);
      saveState();
      output = { created: true, event: ev };
      break;
    }
    case 'draft_email': {
      const draft = {
        id: `draft-${Date.now()}`,
        to: String(args.to || ''),
        subject: String(args.subject || ''),
        body: redactSecrets(String(args.body || '')).redacted,
        status: 'draft' as const,
        createdAt: Date.now(),
      };
      s.drafts.unshift(draft);
      saveState();
      output = { drafted: true, draft };
      break;
    }
    case 'run_system_check': {
      output = computeMachineStats();
      break;
    }
    case 'calculate': {
      try {
        const res = safeMathEval(String(args.expression || '0'));
        output = { expression: args.expression, result: res };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'get_weather': {
      const location = String(args.location || 'New York').trim();
      try {
        const geoRes = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1&language=en&format=json`,
        );
        const geoData = (await geoRes.json()) as {
          results?: Array<{ name: string; country: string; latitude: number; longitude: number; timezone?: string }>;
        };
        const place = geoData.results?.[0];
        if (!place) {
          output = { error: `Location not found: ${location}` };
          break;
        }
        const wxRes = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=2`,
        );
        const wx = (await wxRes.json()) as {
          current?: {
            temperature_2m: number;
            relative_humidity_2m: number;
            apparent_temperature: number;
            weather_code: number;
            wind_speed_10m: number;
          };
          daily?: { temperature_2m_max: number[]; temperature_2m_min: number[] };
        };
        output = {
          location: `${place.name}, ${place.country}`,
          temperatureC: wx.current?.temperature_2m,
          feelsLikeC: wx.current?.apparent_temperature,
          humidityPct: wx.current?.relative_humidity_2m,
          windKmh: wx.current?.wind_speed_10m,
          condition: weatherCodeLabel(wx.current?.weather_code ?? 0),
          todayHighC: wx.daily?.temperature_2m_max?.[0],
          todayLowC: wx.daily?.temperature_2m_min?.[0],
        };
      } catch (err) {
        output = { error: `Weather lookup failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'fetch_webpage': {
      const check = isSafePublicUrl(String(args.url || ''));
      if (!check.valid || !check.normalized) {
        output = { error: check.reason || 'Invalid or unsafe URL' };
        break;
      }
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 6000);
        const res = await fetch(check.normalized, {
          signal: ac.signal,
          headers: { 'User-Agent': 'EDITH-WebReader/1.0' },
        });
        clearTimeout(timer);
        const html = await res.text();
        const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
        output = {
          url: check.normalized,
          status: res.status,
          title: titleMatch ? stripHtmlToText(titleMatch[1], 140) : check.normalized,
          content: stripHtmlToText(html, 3500),
        };
      } catch (err) {
        output = { error: `Fetch failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'github_lookup': {
      const q = String(args.repo_or_query || '').trim();
      try {
        const headers = { 'User-Agent': 'EDITH-GitHub-Intel', Accept: 'application/vnd.github+json' };
        if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(q)) {
          const r = await fetch(`https://api.github.com/repos/${q}`, { headers });
          const d = (await r.json()) as Record<string, unknown>;
          output = r.ok
            ? {
                repo: d.full_name,
                description: d.description,
                stars: d.stargazers_count,
                forks: d.forks_count,
                openIssues: d.open_issues_count,
                language: d.language,
                url: d.html_url,
              }
            : { error: d.message || `GitHub HTTP ${r.status}` };
        } else {
          const r = await fetch(
            `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&per_page=3`,
            { headers },
          );
          const d = (await r.json()) as { items?: Array<Record<string, unknown>> };
          output = {
            results: (d.items ?? []).map((it) => ({
              repo: it.full_name,
              stars: it.stargazers_count,
              language: it.language,
              description: it.description,
              url: it.html_url,
            })),
          };
        }
      } catch (err) {
        output = { error: `GitHub lookup failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'get_market_price': {
      const rawSym = String(args.symbol || 'bitcoin').toLowerCase().trim();
      const vs = String(args.vs_currency || 'usd').toLowerCase().trim();
      const aliases: Record<string, string> = {
        btc: 'bitcoin',
        eth: 'ethereum',
        sol: 'solana',
        doge: 'dogecoin',
        ada: 'cardano',
        xrp: 'ripple',
      };
      const coinId = aliases[rawSym] || rawSym;
      try {
        const cgRes = await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(coinId)}&vs_currencies=${encodeURIComponent(vs)}&include_24hr_change=true`,
        );
        const cgData = (await cgRes.json()) as Record<string, Record<string, number>>;
        if (cgData[coinId]) {
          output = {
            asset: coinId,
            currency: vs.toUpperCase(),
            price: cgData[coinId][vs],
            change24hPct: Number((cgData[coinId][`${vs}_24h_change`] ?? 0).toFixed(2)),
          };
          break;
        }
        // Fallback: FX conversion rate
        const fxRes = await fetch('https://open.er-api.com/v6/latest/USD');
        const fx = (await fxRes.json()) as { rates?: Record<string, number> };
        const code = rawSym.toUpperCase();
        if (fx.rates?.[code]) {
          output = { base: 'USD', target: code, rate: fx.rates[code] };
        } else {
          output = { error: `No market quote found for "${rawSym}"` };
        }
      } catch (err) {
        output = { error: `Market lookup failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'wiki_lookup': {
      const topic = String(args.topic || '').trim();
      try {
        const r = await fetch(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topic.replace(/\s+/g, '_'))}`,
          { headers: { 'User-Agent': 'EDITH-KnowledgeGrid/1.0' } },
        );
        const d = (await r.json()) as { title?: string; extract?: string; content_urls?: { desktop?: { page?: string } } };
        output = r.ok
          ? {
              title: d.title,
              summary: d.extract,
              url: d.content_urls?.desktop?.page,
            }
          : { error: `No Wikipedia entry found for "${topic}"` };
      } catch (err) {
        output = { error: `Wikipedia lookup failed: ${(err as Error).message}` };
      }
      break;
    }
    case 'run_custom_app': {
      output = await runCustomAppExecution(
        String(args.app_id_or_name || ''),
        String(args.query || ''),
      );
      break;
    }
    case 'search_knowledge': {
      const q = String(args.query || '').trim();
      const topK = Math.min(8, Math.max(1, Number(args.top_k || 4)));
      const hits = searchKnowledge(q, topK);
      output = {
        query: q,
        count: hits.length,
        hits: hits.map((h) => ({
          source: h.chunk.sourceName,
          score: h.score,
          matchedTerms: h.matchedTerms,
          excerpt: h.chunk.text,
        })),
      };
      break;
    }
    case 'ingest_knowledge': {
      const title = String(args.title || 'E.D.I.T.H. Note').trim();
      const content = String(args.content || '').trim();
      try {
        const res = ingestContentIntoSource({
          name: title,
          kind: 'note',
          locator: `tool://note/${Date.now()}`,
          content,
        });
        output = { indexed: true, sourceId: res.source.id, chunksAdded: res.chunksAdded };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'instance_list_dir': {
      output = executeInstanceListDir({ path: args.path ? String(args.path) : '.' });
      break;
    }
    case 'instance_find_files': {
      output = executeInstanceFindFiles({
        query: args.query ? String(args.query) : '',
        directory: args.directory ? String(args.directory) : '.',
        limit: args.limit ? Number(args.limit) : undefined,
      });
      break;
    }
    case 'instance_read_file': {
      output = executeInstanceReadFile({
        path: String(args.path || ''),
        startLine: args.startLine ? Number(args.startLine) : undefined,
        endLine: args.endLine ? Number(args.endLine) : undefined,
      });
      break;
    }
    case 'instance_write_file': {
      output = executeInstanceWriteFile({
        path: String(args.path || ''),
        content: String(args.content ?? ''),
        mode: args.mode === 'append' ? 'append' : 'overwrite',
      });
      break;
    }
    case 'instance_delete_file': {
      output = executeInstanceDeleteFile({ path: String(args.path || '') });
      break;
    }
    case 'instance_processes': {
      output = await executeInstanceProcesses();
      break;
    }
    case 'instance_exec': {
      output = await executeInstanceExec({
        command: args.command ? String(args.command) : undefined,
        program: args.program ? String(args.program) : undefined,
        args: Array.isArray(args.args) ? args.args.map(String) : undefined,
        cwd: args.cwd ? String(args.cwd) : '.',
      });
      break;
    }
    case 'spotify_now_playing': {
      try {
        const state = await getPlaybackState(ctx);
        output = state ?? { isPlaying: false, note: 'Nothing is currently playing on Spotify.' };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_play': {
      const query = args.query ? String(args.query).trim() : '';
      try {
        const pref =
          args.type === 'artist' || args.type === 'album' || args.type === 'playlist'
            ? args.type
            : 'track';
        const deviceId = args.device_id ? String(args.device_id) : undefined;
        output = query
          ? await playBySearchQuery(ctx, query, pref, deviceId)
          : await playSpotify(ctx, { deviceId });
      } catch (err) {
        const msg = (err as Error).message || 'Spotify playback failed.';
        const status = (err as { status?: number })?.status;
        const notConnected = status === 401 || /not connected|expired or invalid/i.test(msg);
        const spotifyLauncher = s.apps.find(
          (a) =>
            a.enabled &&
            a.kind === 'launcher' &&
            /spotify/i.test(`${a.name} ${a.endpointUrl || ''}`),
        );
        const encodedQ = query ? encodeURIComponent(query) : '';
        const launcherUrl =
          spotifyLauncher?.endpointUrl && encodedQ
            ? spotifyLauncher.endpointUrl.replace(/\{\{query\}\}/g, encodedQ)
            : encodedQ
              ? `https://open.spotify.com/search/${encodedQ}`
              : 'https://open.spotify.com';
        output = {
          ok: false,
          spotifyConnected: !notConnected,
          reason: notConnected ? 'spotify_not_connected' : status === 404 ? 'no_active_device_or_match' : 'spotify_error',
          error: msg,
          ...(notConnected
            ? {
                nextStep:
                  'Open /spotify to reconnect your Spotify account (note: custom Spotify launcher apps only open search links and cannot start playback via API).',
              }
            : {}),
          ...(query
            ? {
                fallbackLauncher: {
                  appName: spotifyLauncher?.name || 'Spotify Web Search',
                  launchUrl: launcherUrl,
                },
              }
            : {}),
        };
      }
      break;
    }
    case 'spotify_pause': {
      try {
        output = await pauseSpotify(ctx, args.device_id ? String(args.device_id) : undefined);
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_skip': {
      try {
        const dir = String(args.direction || 'next').toLowerCase();
        const deviceId = args.device_id ? String(args.device_id) : undefined;
        output = dir === 'previous' || dir === 'prev'
          ? await previousTrack(ctx, deviceId)
          : await nextTrack(ctx, deviceId);
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_volume': {
      try {
        output = await setVolumeSpotify(
          ctx,
          Number(args.volume_percent ?? 50),
          args.device_id ? String(args.device_id) : undefined,
        );
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_seek': {
      try {
        const secs = Number(args.position_seconds ?? 0);
        output = await seekSpotify(
          ctx,
          Math.max(0, secs * 1000),
          args.device_id ? String(args.device_id) : undefined,
        );
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_playback_mode': {
      try {
        const deviceId = args.device_id ? String(args.device_id) : undefined;
        const result: Record<string, unknown> = { ok: true };
        if (typeof args.shuffle === 'boolean') {
          result.shuffle = await setShuffleSpotify(ctx, args.shuffle, deviceId);
        }
        if (args.repeat === 'off' || args.repeat === 'track' || args.repeat === 'context') {
          result.repeat = await setRepeatSpotify(ctx, args.repeat, deviceId);
        }
        output = result;
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_queue': {
      try {
        const addQ = args.add_query ? String(args.add_query).trim() : '';
        const deviceId = args.device_id ? String(args.device_id) : undefined;
        output = addQ
          ? await addToQueueSpotify(ctx, addQ, deviceId)
          : await getQueueSpotify(ctx);
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_search': {
      try {
        output = await searchSpotify(
          ctx,
          String(args.query || ''),
          ['track', 'artist', 'album', 'playlist'],
          args.limit ? Number(args.limit) : 5,
        );
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_devices': {
      try {
        const target = args.transfer_to_device_id ? String(args.transfer_to_device_id).trim() : '';
        output = target
          ? await transferPlaybackSpotify(ctx, target, true)
          : { devices: await getDevicesSpotify(ctx) };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_playlists': {
      try {
        output = { playlists: await getUserPlaylists(ctx, args.limit ? Number(args.limit) : 20) };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_create_playlist': {
      try {
        const pl = await createPlaylist(ctx, {
          name: String(args.name || ''),
          description: args.description ? String(args.description) : undefined,
          isPublic: Boolean(args.is_public),
        });
        let addedCount = 0;
        const rawQueries = Array.isArray(args.track_queries) ? args.track_queries.map(String).slice(0, 20) : [];
        if (rawQueries.length > 0) {
          const uris: string[] = [];
          for (const q of rawQueries) {
            if (q.startsWith('spotify:track:') || q.startsWith('https://open.spotify.com/track/')) {
              uris.push(q);
            } else {
              const sRes = await searchSpotify(ctx, q, ['track'], 1);
              if (sRes.tracks[0]?.uri) uris.push(sRes.tracks[0].uri);
            }
          }
          if (uris.length > 0) {
            const addRes = await addTracksToPlaylist(ctx, pl.id, uris);
            addedCount = addRes.added;
          }
        }
        output = { created: true, playlist: pl, tracksAdded: addedCount };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_like_track': {
      try {
        output = await saveTrackToLibrary(
          ctx,
          args.track_id_or_uri ? String(args.track_id_or_uri) : undefined,
        );
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'spotify_library_stats': {
      try {
        const kind = String(args.kind || 'recent').toLowerCase();
        const range =
          args.time_range === 'medium_term' || args.time_range === 'long_term'
            ? args.time_range
            : 'short_term';
        if (kind === 'liked') output = { tracks: await getLikedTracks(ctx, 20) };
        else if (kind === 'top_tracks') output = await getTopItems(ctx, 'tracks', range, 15);
        else if (kind === 'top_artists') output = await getTopItems(ctx, 'artists', range, 15);
        else output = { recent: await getRecentlyPlayed(ctx, 15) };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'computer_start_task': {
      try {
        const mode = args.mode && ['dry_run', 'background', 'drive', 'guide'].includes(String(args.mode))
          ? (String(args.mode) as ExecutionMode)
          : undefined;
        const adapter = args.adapter && ['browser', 'windows_companion', 'screen_observer'].includes(String(args.adapter))
          ? (String(args.adapter) as ComputerAdapterKind)
          : undefined;
        const sess = await computerEngine.startSession({
          task: String(args.task || '').trim(),
          mode,
          adapter,
          startUrl: args.start_url ? String(args.start_url) : undefined,
        });
        output = { started: true, sessionId: sess.id, mode: sess.mode, adapter: sess.adapter, status: sess.statusMessage };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'computer_status': {
      const sess = computerEngine.getSession();
      const obs = computerEngine.getLastObservation();
      output = {
        mode: computerEngine.getPolicy().mode,
        session: sess ? { id: sess.id, phase: sess.phase, mode: sess.mode, actionCount: sess.actionCount, statusMessage: sess.statusMessage, finalSummary: sess.finalSummary } : null,
        activeApp: obs?.activeApp || null,
        url: obs?.url || null,
        elementCount: obs?.elements.length || 0,
      };
      break;
    }
    case 'computer_control': {
      const cmd = String(args.command || '').toLowerCase();
      const reason = String(args.reason || 'Operator tool command');
      if (cmd === 'pause') {
        computerEngine.pauseSession(reason);
        output = { ok: true, state: 'paused' };
      } else if (cmd === 'resume') {
        computerEngine.resumeSession();
        output = { ok: true, state: 'resumed' };
      } else {
        const res = await computerEngine.emergencyStop(reason);
        output = { ok: true, state: 'stopped', released: res.released };
      }
      break;
    }
    case 'computer_observe_screen': {
      try {
        const obs = await computerEngine.observe({ includeScreenshot: false });
        output = {
          activeApp: obs.activeApp,
          url: obs.url,
          title: obs.title,
          summary: obs.summary,
          elements: obs.elements.slice(0, 20).map((e) => ({ handle: e.handle, role: e.role, label: e.label })),
        };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'computer_command': {
      try {
        const res = await computerEngine.runInstantOrCommand(String(args.command || ''));
        output = res.handled ? { ok: true, step: res.step } : { ok: false, reason: res.reason };
      } catch (err) {
        output = { error: (err as Error).message };
      }
      break;
    }
    case 'computer_set_mode': {
      const mode = String(args.mode || '') as ExecutionMode;
      if (!['dry_run', 'background', 'drive', 'guide'].includes(mode)) {
        output = { error: 'Invalid mode. Use dry_run, background, drive, or guide.' };
        break;
      }
      s.computerPolicy.mode = mode;
      s.computerPolicy.updatedAt = Date.now();
      saveState();
      output = { ok: true, mode };
      break;
    }
    default:
      if (DIRECT_COMPUTER_OS_TOOL_NAMES.has(name)) {
        const mapped = mapLiveToolCallToAction(name, args);
        if (!mapped.ok) {
          output = { ok: false, error: mapped.error };
          break;
        }
        try {
          const step = await computerEngine.executeSingleAction(mapped.value, { newTask: true });
          output = {
            ok: step.status !== 'error' && step.status !== 'blocked',
            status: step.status,
            mode: step.mode,
            summary: step.summary,
            errorCode: step.execution?.errorCode,
            data: step.execution?.data,
            extractedData: computerEngine.getSession()?.extractedData?.slice(0, 1200) || undefined,
          };
        } catch (err) {
          output = { ok: false, error: (err as Error).message };
        }
        break;
      }
      output = { error: `Unknown tool: ${name}` };
  }

  eventBus.publish('tool_call_end', {
    tool: name,
    channel,
    durationMs: Date.now() - toolT0,
  }, channel);
  recordAction(channel, name, safeArgs, JSON.stringify(output));
  return { output };
}

/**
 * Executes a previously queued ApprovalItem directly after explicit operator permission.
 */
export async function runApprovedToolExecution(
  actionType: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  switch (actionType) {
    case 'instance_list_dir':
      return executeInstanceListDir({ path: payload.path ? String(payload.path) : '.' });
    case 'instance_find_files':
      return executeInstanceFindFiles({
        query: payload.query ? String(payload.query) : '',
        directory: payload.directory ? String(payload.directory) : '.',
        limit: payload.limit ? Number(payload.limit) : undefined,
      });
    case 'instance_read_file':
      return executeInstanceReadFile({
        path: String(payload.path || ''),
        startLine: payload.startLine ? Number(payload.startLine) : undefined,
        endLine: payload.endLine ? Number(payload.endLine) : undefined,
      });
    case 'instance_write_file':
      return executeInstanceWriteFile({
        path: String(payload.path || ''),
        content: String(payload.content ?? ''),
        mode: payload.mode === 'append' ? 'append' : 'overwrite',
      });
    case 'instance_delete_file':
      return executeInstanceDeleteFile({ path: String(payload.path || '') });
    case 'instance_processes':
      return await executeInstanceProcesses();
    case 'instance_exec':
      return await executeInstanceExec({
        command: payload.command ? String(payload.command) : undefined,
        program: payload.program ? String(payload.program) : undefined,
        args: Array.isArray(payload.args) ? payload.args.map(String) : undefined,
        cwd: payload.cwd ? String(payload.cwd) : '.',
      });
    case 'security_recon_scan':
      return await runSafeReconScan(String(payload.target || 'example.com'));
    case 'run_custom_app':
      return await runCustomAppExecution(
        String(payload.app_id_or_name || payload.app_id || ''),
        String(payload.query || ''),
      );
    case 'send_email': {
      const s = loadState();
      const draft = s.drafts.find((d) => d.status === 'pending_approval' && d.to === payload.to);
      if (draft) draft.status = 'sent';
      saveState();
      return { dispatched: true, to: payload.to, subject: payload.subject };
    }
    case 'computer_action':
      return await computerEngine.handleApprovedAction(payload);
    default:
      return { approved: true, action: actionType, payload };
  }
}
