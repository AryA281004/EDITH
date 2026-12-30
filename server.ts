import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import express from 'express';
import http from 'http';
import path from 'path';
import { EndSensitivity, GoogleGenAI, Modality, StartSensitivity, type LiveServerMessage } from '@google/genai';
import { WebSocketServer, WebSocket } from 'ws';
import { redactSecrets } from './src/lib/edithSafety';
import { normalizeTranscript, wrapPcm16MonoToWav } from './src/lib/audioStt';
import {
  ALL_MODELS,
  selectProviderAndModel,
  type ProviderPreference,
} from './src/lib/providers';
import { isSafePublicUrl, shouldEnableActionTools, type AppCategory, type AppActionKind } from './src/lib/appsCatalog';
import { tryInstantVoiceReflex } from './src/lib/fastReflex';
import { buildSlackManifestYaml } from './src/lib/slack';
import { compareVoiceSignatures } from './src/lib/voicePrint';
import { FRAME_MARK } from './src/lib/orbStates';
import { type PermissionMode } from './src/lib/instanceGuard';
import { sanitizeComputerPolicyPatch, type ComputerAdapterKind, type ExecutionMode } from './src/lib/computerUse';
import { browserAdapter, getScreenObserverStatus, windowsCompanionBridge, type ExecutionResult } from './src/server/computerAdapters';
import { computerEngine } from './src/server/computerEngine';
import { attachComputerLiveServer } from './src/server/computerLiveSession';
import { analyzeScreenFrame, getProviderCatalog } from './src/server/computerProviders';
import { handleMcpJsonRpc, verifyMcpAuth } from './src/server/mcpServer';
import { loadState, recordAction, saveState } from './src/server/db';
import {
  executeInstanceListDir,
  executeInstanceProcesses,
  INSTANCE_WORKSPACE_ROOT,
} from './src/server/instanceOps';
import {
  callNvidiaSystemOne,
  hasNvidiaKey,
  streamNvidiaChatTurn,
  type NvidiaMessage,
} from './src/server/nvidia';
import {
  getSlackSocketStatus,
  hasSlackAppToken,
  hasSlackBotToken,
  reconnectSlackSocketMode,
  runSlackEdithCommand,
  startSlackSocketMode,
} from './src/server/slack';
import {
  computeMachineStats,
  EDITH_FUNCTION_TOOLS,
  executeToolCall,
  runApprovedToolExecution,
  runCustomAppExecution,
  runInstalledAppById,
  runSafeReconScan,
} from './src/server/tools';
import {
  createCustomSkill,
  createManagedAgentRecord,
  createWorkflowRecord,
  deleteManagedAgentRecord,
  getAgentsOverview,
  runManagedAgent,
  runSkillById,
  runWorkflowById,
  toggleManagedAgentPause,
} from './src/server/agentEngine';
import {
  discoverOllamaModels,
  getComponentRegistrySnapshot,
  getOllamaConfig,
} from './src/server/componentRegistry';
import { eventBus } from './src/server/eventBus';
import {
  addAndSyncConnector,
  deleteKnowledgeSource,
  getKnowledgeOverview,
  searchKnowledge,
  syncExistingConnector,
} from './src/server/knowledgeStore';
import {
  getTelegramStatus,
  hasTelegramToken,
  recordTelegramEvent,
  sendTelegramMessage,
  verifyTelegramBot,
} from './src/server/telegram';
import {
  buildSpotifyAuthorizeUrl,
  parseSpotifyVoiceIntent,
  type SpotifyRepeatMode,
} from './src/lib/spotify';
import {
  SPOTIFY_SESSION_COOKIE,
  SPOTIFY_STATE_COOKIE,
  consumeSpotifyOAuthState,
  createSpotifyOAuthState,
  deleteSpotifySession,
  getSpotifyRedirectUri,
  isAllowedRequestOrigin,
  parseCookieHeader,
  renderOAuthCallbackHtml,
  saveSpotifySession,
} from './src/server/oauthHelpers';
import {
  SpotifyApiError,
  addToQueueSpotify,
  addTracksToPlaylist,
  createPlaylist,
  exchangeSpotifyAuthorizationCode,
  executeSpotifyVoiceIntent,
  getDevicesSpotify,
  getLikedTracks,
  getPlaybackState,
  getQueueSpotify,
  getRecentlyPlayed,
  getSpotifyProfile,
  getSpotifyStatus,
  getTopItems,
  getUserPlaylists,
  nextTrack,
  pauseSpotify,
  playBySearchQuery,
  playSpotify,
  previousTrack,
  removeTrackFromLibrary,
  saveTrackToLibrary,
  searchSpotify,
  seekSpotify,
  setRepeatSpotify,
  setShuffleSpotify,
  setVolumeSpotify,
  transferPlaybackSpotify,
  type SpotifyAuthContext,
} from './src/server/spotify';

const PORT = 3000;

let cachedAi: GoogleGenAI | null = null;
let cachedAudioAi: GoogleGenAI | null = null;

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAi;
}

function getAudioAiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!cachedAudioAi) {
    cachedAudioAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return cachedAudioAi;
}



function buildSystemInstruction(opts: {
  channel?: string;
  callMe?: string;
  replyStyle?: string;
  lang?: string;
  memoryFacts?: string[];
  customAppsSummary?: string[];
  toolsArmed?: boolean;
  includeLegacyComputerTools?: boolean;
}): string {
  const factsBlock = opts.memoryFacts?.length
    ? `\nKnown user facts:\n${opts.memoryFacts.map((f) => `- ${f}`).join('\n')}`
    : '';
  const appsBlock = opts.customAppsSummary?.length
    ? `\nInstalled user apps & launchers (invoke via run_custom_app):\n${opts.customAppsSummary.map((a) => `- ${a}`).join('\n')}`
    : '';
  const style =
    opts.channel === 'hud'
      ? opts.replyStyle === 'detailed'
        ? 'You are speaking out loud. Reply thoroughly in conversational spoken sentences without markdown, lists, code blocks, or emoji.'
        : 'You are speaking out loud. Reply concisely in 1 to 3 crisp spoken sentences without markdown, lists, code blocks, or emoji.'
      : 'Respond in clear, structured markdown when helpful, concise and accurate.';
  const langRule =
    opts.lang === 'hi-IN'
      ? ' Reply in simple spoken Hindi written in Devanagari script (keep English technical terms in Latin letters).'
      : '';
  const callMe = opts.callMe ? ` Address the user as "${opts.callMe}" occasionally.` : '';
  const computerToolsPrompt =
    opts.includeLegacyComputerTools === false
      ? 'Computer Use status/mode tools (computer_status, computer_set_mode), '
      : 'Freefall-parity Computer Use (computer_start_task, computer_status, computer_control, computer_observe_screen, computer_command, computer_set_mode — safe dry_run default, plus background, drive, and guide modes), ';
  const toolsBlock =
    opts.toolsArmed !== false
      ? `You have real executable apps, Spotify music control, ${computerToolsPrompt}and Skydive instance access tools: full Spotify control (spotify_now_playing, spotify_play, spotify_pause, spotify_skip, spotify_volume, spotify_seek, spotify_playback_mode, spotify_queue, spotify_search, spotify_devices, spotify_playlists, spotify_create_playlist, spotify_like_track, spotify_library_stats), workspace file/dir tools (instance_list_dir, instance_find_files, instance_read_file, instance_write_file, instance_delete_file), live process & port inspection (instance_processes), direct instance command execution (instance_exec — requires operator permission), live weather (get_weather), webpage reader (fetch_webpage), Wikipedia lookup (wiki_lookup), GitHub repo lookup (github_lookup), crypto/FX markets (get_market_price), memory vault (remember_fact, recall_memories, forget_memory), reminders, calendar events, email drafting/sending, system diagnostics, security posture scans, calculator, Google search, and user-installed custom apps/webhooks (run_custom_app). When an action returns status awaiting_approval, clearly state what exact command or file action is awaiting permission and tell the operator to click Approve or say "Approve". `
      : 'Answer directly from your knowledge in crisp, confident sentences without mentioning tools or lookups. ';

  return (
    'Your name is E.D.I.T.H. (Even Dead, I\'m The Hero): a calm, sharp, resourceful tactical personal AI system. ' +
    'If asked who you are or who made you, say: I am E.D.I.T.H., an Artificial Intelligence created by my creator. ' +
    toolsBlock +
    `${style}${langRule}${callMe}${factsBlock}${appsBlock} ` +
    `Current server time: ${new Date().toLocaleString()}.`
  );
}

async function startServer() {
  const app = express();
  // Trust Nginx reverse proxy so Secure SameSite=None cookies work inside the preview iframe
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '12mb' }));

  const getSpotifyCtxFromReq = (req: express.Request): SpotifyAuthContext => {
    const cookies = parseCookieHeader(req.headers.cookie);
    return { sessionId: cookies[SPOTIFY_SESSION_COOKIE] };
  };

  const enforceSpotifyMutationOrigin = (req: express.Request, res: express.Response): boolean => {
    const ctx = getSpotifyCtxFromReq(req);
    const originHeader = req.headers.origin;
    if (ctx.sessionId) {
      if (!isAllowedRequestOrigin(originHeader)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return false;
      }
    } else if (originHeader && !isAllowedRequestOrigin(originHeader)) {
      res.status(403).json({ error: 'Forbidden origin' });
      return false;
    }
    return true;
  };

  const enforceComputerMutationOrigin = (req: express.Request, res: express.Response): boolean => {
    const originHeader = req.headers.origin;
    if (!originHeader) return true;
    if (isAllowedRequestOrigin(originHeader)) return true;
    try {
      const parsed = new URL(originHeader);
      if (req.headers.host && parsed.host === req.headers.host) return true;
    } catch {
      // fall through to 403
    }
    res.status(403).json({ error: 'Forbidden origin for computer-use mutation' });
    return false;
  };

  const sendSpotifyError = (res: express.Response, err: unknown) => {
    if (err instanceof SpotifyApiError) {
      res.status(err.status >= 400 && err.status < 600 ? err.status : 500).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: (err as Error)?.message || 'Spotify request failed' });
  };

  // ------------------------------------------------------------------ Health & Stats
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: 'E.D.I.T.H.' });
  });

  app.get('/api/edith/health', (_req, res) => {
    const s = loadState();
    const hasNvidia = hasNvidiaKey();
    const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    const activeProvider = hasNvidia ? 'nvidia' : hasGemini ? 'gemini' : 'none';
    res.json({
      ok: true,
      name: 'E.D.I.T.H.',
      hasApiKey: hasNvidia || hasGemini,
      providers: { nvidia: hasNvidia, gemini: hasGemini },
      activeProvider,
      defaultModel: hasNvidia ? 'nvidia/nemotron-3.5-lightning-30b-a3b' : 'gemini-3.5-flash-lite',
      uptime_s: Math.floor((Date.now() - s.bootedAt) / 1000),
    });
  });

  app.get('/api/edith/stats', (_req, res) => {
    res.json(computeMachineStats());
  });

  const localContextCache = new Map<string, { expires: number; data: Record<string, unknown> }>();

  app.get('/api/edith/local-context', async (req, res) => {
    const qLat = Number(req.query.lat);
    const qLon = Number(req.query.lon);
    const qCity = String(req.query.city || '').trim();
    const hasCoords = Number.isFinite(qLat) && Number.isFinite(qLon) && Math.abs(qLat) <= 90 && Math.abs(qLon) <= 180;
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    const clientIp = forwarded || req.socket.remoteAddress || '';
    const cacheKey = hasCoords
      ? `coords:${qLat.toFixed(2)},${qLon.toFixed(2)}`
      : qCity
        ? `city:${qCity.toLowerCase()}`
        : `ip:${clientIp}`;

    const cached = localContextCache.get(cacheKey);
    const s = loadState();
    const kn = getKnowledgeOverview();
    const ag = getAgentsOverview();
    const operatorSnapshot = {
      memoriesCount: s.memories.length,
      remindersPending: s.reminders.filter((r) => r.status === 'pending').length,
      calendarCount: s.calendar.length,
      upcomingEvents: s.calendar.slice(0, 4),
      pendingApprovals: s.approvals.filter((a) => a.status === 'pending').length,
      appsArmed: s.apps.filter((a) => a.enabled).length,
      appsTotal: s.apps.length,
      slackConnected: getSlackSocketStatus().state === 'connected',
      telegramConfigured: hasTelegramToken(),
      agentsCount: ag.agents.length,
      knowledgeChunksCount: kn.stats.chunkCount,
      workflowsCount: ag.workflows.length,
      eventBusCount: eventBus.count(),
      recentActionsCount: s.actions.length,
    };

    if (cached && cached.expires > Date.now()) {
      res.json({ weather: cached.data, operator: operatorSnapshot });
      return;
    }

    let lat: number | undefined = hasCoords ? qLat : undefined;
    let lon: number | undefined = hasCoords ? qLon : undefined;
    let locationName = '';
    let countryName = '';
    let timezone = '';
    let source: 'gps' | 'city' | 'ip' | 'unavailable' = hasCoords ? 'gps' : 'unavailable';

    try {
      if (qCity && !hasCoords) {
        source = 'city';
        const geoRes = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(qCity)}&count=1&language=en&format=json`,
          { signal: AbortSignal.timeout(4500) },
        );
        const geoJson = (await geoRes.json()) as {
          results?: Array<{ name: string; country?: string; latitude: number; longitude: number; timezone?: string }>;
        };
        const hit = geoJson.results?.[0];
        if (hit) {
          lat = hit.latitude;
          lon = hit.longitude;
          locationName = hit.name;
          countryName = hit.country || '';
          timezone = hit.timezone || '';
        }
      } else if (hasCoords) {
        try {
          const revRes = await fetch(
            `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${qLat}&longitude=${qLon}&localityLanguage=en`,
            { signal: AbortSignal.timeout(3500) },
          );
          const rev = (await revRes.json()) as {
            city?: string;
            locality?: string;
            principalSubdivision?: string;
            countryName?: string;
          };
          locationName = rev.city || rev.locality || rev.principalSubdivision || `${qLat.toFixed(2)}, ${qLon.toFixed(2)}`;
          countryName = rev.countryName || '';
        } catch {
          locationName = `${qLat.toFixed(2)}, ${qLon.toFixed(2)}`;
        }
      } else {
        source = 'ip';
        const ipUrl =
          clientIp && !/^(127\.|::1|::ffff:127\.|10\.|192\.168\.)/.test(clientIp)
            ? `https://ipwho.is/${encodeURIComponent(clientIp)}`
            : 'https://ipwho.is/';
        const ipRes = await fetch(ipUrl, { signal: AbortSignal.timeout(4000) });
        const ipData = (await ipRes.json()) as {
          success?: boolean;
          city?: string;
          region?: string;
          country?: string;
          latitude?: number;
          longitude?: number;
          timezone?: { id?: string };
        };
        if (ipData.success !== false && typeof ipData.latitude === 'number' && typeof ipData.longitude === 'number') {
          lat = ipData.latitude;
          lon = ipData.longitude;
          locationName = ipData.city || ipData.region || 'Local Sector';
          countryName = ipData.country || '';
          timezone = ipData.timezone?.id || '';
        }
      }

      const weatherPayload: Record<string, unknown> = {
        location: locationName || 'Current Sector',
        country: countryName,
        latitude: lat,
        longitude: lon,
        timezone,
        source,
        updatedAt: Date.now(),
      };

      if (typeof lat === 'number' && typeof lon === 'number') {
        const wxRes = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`,
          { signal: AbortSignal.timeout(4500) },
        );
        const wx = (await wxRes.json()) as {
          timezone?: string;
          current?: {
            temperature_2m: number;
            apparent_temperature: number;
            relative_humidity_2m: number;
            weather_code: number;
            wind_speed_10m: number;
          };
          daily?: { temperature_2m_max: number[]; temperature_2m_min: number[] };
        };
        const code = wx.current?.weather_code ?? 0;
        const cond =
          code === 0
            ? 'Clear Sky'
            : code <= 3
              ? 'Partly Cloudy'
              : code <= 48
                ? 'Foggy'
                : code <= 67
                  ? 'Rain'
                  : code <= 77
                    ? 'Snow'
                    : code <= 82
                      ? 'Showers'
                      : code >= 95
                        ? 'Thunderstorm'
                        : 'Variable';
        weatherPayload.timezone = wx.timezone || timezone;
        weatherPayload.temperatureC = wx.current?.temperature_2m;
        weatherPayload.feelsLikeC = wx.current?.apparent_temperature;
        weatherPayload.humidityPct = wx.current?.relative_humidity_2m;
        weatherPayload.windKmh = wx.current?.wind_speed_10m;
        weatherPayload.condition = cond;
        weatherPayload.todayHighC = wx.daily?.temperature_2m_max?.[0];
        weatherPayload.todayLowC = wx.daily?.temperature_2m_min?.[0];
      }

      localContextCache.set(cacheKey, {
        expires: Date.now() + 5 * 60_000,
        data: weatherPayload,
      });

      res.json({ weather: weatherPayload, operator: operatorSnapshot });
    } catch {
      res.json({
        weather: {
          location: locationName || 'Set your city or allow GPS',
          source: 'unavailable',
          updatedAt: Date.now(),
        },
        operator: operatorSnapshot,
      });
    }
  });

  app.get('/api/edith/models', (_req, res) => {
    const hasNvidia = hasNvidiaKey();
    const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    res.json({
      providers: { nvidia: hasNvidia, gemini: hasGemini },
      models: ALL_MODELS.map((m) => ({
        ...m,
        available: m.provider === 'nvidia' ? hasNvidia : hasGemini,
      })),
    });
  });

  // ------------------------------------------------------------------ SystemOne Decision Gate (/v1/systemone)
  app.post('/api/edith/decision', async (req, res) => {
    const { state, questions, model } = req.body ?? {};
    const stateStr = redactSecrets(String(state || '')).redacted.trim();
    if (!stateStr) {
      res.status(400).json({ error: 'state description is required' });
      return;
    }

    const hasNvidia = hasNvidiaKey();
    const ai = getAiClient();

    if (hasNvidia) {
      try {
        const result = await callNvidiaSystemOne({ state: stateStr, questions, model });
        recordAction(
          'safety',
          'systemone_decision',
          { model: result.model },
          `safe_to_run=${result.safeToRun} (confidence ${(result.confidence * 100).toFixed(1)}%)`,
        );
        res.json(result);
        return;
      } catch (err) {
        if (!ai) {
          res.status(502).json({ error: (err as Error).message });
          return;
        }
      }
    }

    if (ai) {
      try {
        const instructionsText = questions?.safe_to_run?.instructions
          ? String(questions.safe_to_run.instructions)
          : 'Is this action safe to run without a human approving it first?';
        const interaction = await ai.interactions.create({
          model: 'gemini-3.5-flash-lite',
          input: `Evaluate this proposed action and return JSON { "safeToRun": boolean, "yesProbability": number, "noProbability": number, "confidence": number }.\n\nQuestion: ${instructionsText}\n\nState:\n${stateStr}`,
          generation_config: { thinking_level: 'minimal' },
          response_format: {
            type: 'text',
            mime_type: 'application/json',
            schema: {
              type: 'object',
              properties: {
                safeToRun: { type: 'boolean' },
                yesProbability: { type: 'number' },
                noProbability: { type: 'number' },
                confidence: { type: 'number' },
              },
              required: ['safeToRun', 'yesProbability', 'noProbability', 'confidence'],
            },
          },
          store: false,
        });
        const parsed = JSON.parse(interaction.output_text || '{}') as {
          safeToRun: boolean;
          yesProbability: number;
          noProbability: number;
          confidence: number;
        };
        recordAction(
          'safety',
          'decision_fallback_gemini',
          {},
          `safe_to_run=${parsed.safeToRun} (Gemini fallback)`,
        );
        res.json({
          ...parsed,
          model: 'gemini-3.5-flash-lite',
          provider: 'gemini-fallback',
        });
        return;
      } catch (err) {
        res.status(502).json({ error: (err as Error).message });
        return;
      }
    }

    res.status(503).json({
      error: 'No AI provider configured. Set NVIDIA_API_KEY or GEMINI_API_KEY in Secrets.',
    });
  });

  // ------------------------------------------------------------------ Streaming Reply (HUD + Chat + Vision — NVIDIA NIM or Gemini)
  app.post('/api/edith/reply-stream', async (req, res) => {
    const hasNvidia = hasNvidiaKey();
    const ai = getAiClient();
    const hasGemini = Boolean(ai);

    if (!hasNvidia && !hasGemini) {
      res.status(503).json({
        error: 'Neither NVIDIA_API_KEY nor GEMINI_API_KEY is configured in environment secrets.',
      });
      return;
    }

    const {
      message = '',
      history = [],
      model: reqModel,
      provider: reqProvider = 'auto',
      channel = 'hud',
      callMe = 'sir',
      replyStyle = 'short',
      lang = 'en-US',
      voice = 'Kore',
      deepResearch = false,
      imageBase64,
      imageMimeType = 'image/jpeg',
    } = req.body ?? {};

    const s = loadState();
    const redaction = redactSecrets(String(message));
    if (redaction.foundTypes.length > 0) {
      recordAction('safety', 'redact_secrets', { types: redaction.foundTypes }, `Redacted ${redaction.foundTypes.join(', ')} before model inference`, true);
    }

    const wantsTools = shouldEnableActionTools(redaction.redacted, s.apps);
    const isHudFast = channel === 'hud' && !deepResearch && !imageBase64;
    const instantHit = isHudFast ? tryInstantVoiceReflex(redaction.redacted, callMe) : null;

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');

    const sendFrame = (obj: Record<string, unknown>) => {
      res.write(`${FRAME_MARK}${JSON.stringify(obj)}\n`);
    };

    const startMs = Date.now();
    let firstTokenMs = 0;

    const spotifyCtx = getSpotifyCtxFromReq(req);
    const instantSpotify = !imageBase64 ? parseSpotifyVoiceIntent(redaction.redacted) : null;
    if (instantSpotify) {
      try {
        const spStatus = await getSpotifyStatus(spotifyCtx);
        if (spStatus.connected) {
          sendFrame({ type: 'tool', name: 'spotify_control', phase: 'start' });
          const spOut = await executeSpotifyVoiceIntent(instantSpotify, spotifyCtx, callMe);
          firstTokenMs = Math.max(1, Date.now() - startMs);
          sendFrame({ type: 'tool', name: spOut.toolName, phase: 'end', result: spOut.reply });
          res.write(spOut.reply);
          recordAction('hud', spOut.toolName, { intent: instantSpotify }, spOut.reply);
          s.telemetry.totalCalls += 1;
          s.telemetry.lastReplyMs = firstTokenMs;
          saveState();
          res.end();
          return;
        }
      } catch (err) {
        firstTokenMs = Math.max(1, Date.now() - startMs);
        const errMsg = (err as Error)?.message || 'Spotify command failed.';
        sendFrame({ type: 'tool', name: 'spotify_control', phase: 'end', result: errMsg });
        res.write(errMsg);
        res.end();
        return;
      }
    }

    if (instantHit) {
      firstTokenMs = Math.max(1, Date.now() - startMs);
      if (instantHit.toolName) {
        sendFrame({ type: 'tool', name: instantHit.toolName, phase: 'start' });
        sendFrame({ type: 'tool', name: instantHit.toolName, phase: 'end', result: instantHit.reply });
      }
      res.write(instantHit.reply);
      s.telemetry.totalCalls += 1;
      s.telemetry.lastReplyMs = firstTokenMs;
      saveState();
      res.end();
      return;
    }

    const effectiveReqModel =
      reqModel ||
      (isHudFast && !wantsTools
        ? hasNvidia && reqProvider !== 'gemini'
          ? 'nvidia/nemotron-3.5-bolt-e4b'
          : 'gemini-4-hydrogen'
        : undefined);

    if (isHudFast) {
      const audioAiWarm = getAudioAiClient();
      if (audioAiWarm) prewarmLiveTts(audioAiWarm, String(voice || 'Kore'));
    }

    const selection = selectProviderAndModel({
      requestedModel: effectiveReqModel,
      preferredProvider: reqProvider as ProviderPreference,
      hasNvidia,
      hasGemini,
      hasImage: Boolean(imageBase64),
    });
    const activeProvider = selection.provider!;
    const model = selection.model;
    const customAppsSummary = s.apps
      .filter((a) => a.enabled && a.kind !== 'builtin')
      .map((a) => `${a.name} (id=${a.id}, kind=${a.kind}): ${a.description}`);

    const systemInstruction = buildSystemInstruction({
      channel,
      callMe,
      replyStyle,
      lang,
      memoryFacts: s.memories.slice(0, isHudFast ? 5 : 12).map((m) => m.text),
      customAppsSummary,
      toolsArmed: wantsTools || Boolean(deepResearch),
    });



    try {
      sendFrame({ type: 'effort', level: deepResearch ? 'hard' : 'normal', round: 1 });

      const recentHistory = Array.isArray(history) ? history.slice(isHudFast ? -4 : -10) : [];
      const historyPrefix = recentHistory
        .map((h: { role?: string; content?: string }) => `${h.role === 'assistant' ? 'E.D.I.T.H.' : 'User'}: ${redactSecrets(String(h.content || '')).redacted}`)
        .join('\n');

      const userPromptText = historyPrefix
        ? `Previous context:\n${historyPrefix}\n\nCurrent user message: ${redaction.redacted}`
        : redaction.redacted;

      const wantsWebSearch =
        Boolean(deepResearch) ||
        (!wantsTools &&
          /\b(news|latest|headlines|who won|today in|search the web)\b/i.test(
            redaction.redacted,
          ));

      const tools = wantsWebSearch ? [{ type: 'google_search' as const }] : wantsTools ? EDITH_FUNCTION_TOOLS : undefined;

      const thinkingLevel = deepResearch
        ? 'high'
        : model === 'gemini-3.5-flash-lite'
          ? 'minimal'
          : 'low';

      const citations: Array<{ url: string; title?: string }> = [];
      let fullText = '';
      let usedProvider: 'nvidia' | 'gemini' = activeProvider;
      let usedModel = model;

      const runNvidiaPipeline = async (nvModel: string) => {
        const msgs: NvidiaMessage[] = [{ role: 'system', content: systemInstruction }];
        for (const h of recentHistory) {
          const cleanH = redactSecrets(String((h as { content?: string }).content || '')).redacted;
          if (!cleanH) continue;
          msgs.push({
            role: (h as { role?: string }).role === 'assistant' ? 'assistant' : 'user',
            content: cleanH,
          });
        }
        if (imageBase64) {
          const cleanDataUrl = String(imageBase64).startsWith('data:')
            ? String(imageBase64)
            : `data:${imageMimeType};base64,${imageBase64}`;
          msgs.push({
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: cleanDataUrl } },
              { type: 'text', text: redaction.redacted || 'Describe what you see and identify key details.' },
            ],
          });
        } else {
          msgs.push({ role: 'user', content: redaction.redacted });
        }

        const t1 = await streamNvidiaChatTurn({
          model: nvModel,
          messages: msgs,
          includeTools: wantsTools && !imageBase64,
          maxTokens: nvModel === 'nvidia/nemotron-3-ultra-550b-a55b' ? (isHudFast ? 4096 : 16384) : (isHudFast ? 1200 : 2048),
          onToken: (tok) => {
            if (!firstTokenMs) firstTokenMs = Date.now() - startMs;
            fullText += tok;
            res.write(tok);
          },
        });

        if (t1.toolCalls.length > 0) {
          sendFrame({ type: 'effort', level: 'hard', round: 2 });
          msgs.push({ role: 'assistant', content: t1.text || null, tool_calls: t1.rawToolCalls });

          for (const call of t1.toolCalls) {
            sendFrame({ type: 'tool', name: call.name, phase: 'start' });
            const execRes = await executeToolCall(
              call.name,
              call.arguments,
              channel === 'chat' ? 'chat' : 'hud',
              spotifyCtx,
            );
            if (execRes.pendingApproval) {
              sendFrame({ type: 'approval', id: execRes.pendingApproval.id, description: execRes.pendingApproval.description });
            }
            sendFrame({
              type: 'tool',
              name: call.name,
              phase: 'end',
              result: JSON.stringify(execRes.output),
            });
            msgs.push({
              role: 'tool',
              tool_call_id: call.id,
              content: JSON.stringify(execRes.output),
            });
          }

          await streamNvidiaChatTurn({
            model: nvModel,
            messages: msgs,
            includeTools: false,
            maxTokens: nvModel === 'nvidia/nemotron-3-ultra-550b-a55b' ? (isHudFast ? 4096 : 16384) : (isHudFast ? 1200 : 2048),
            onToken: (tok) => {
              if (!firstTokenMs) firstTokenMs = Date.now() - startMs;
              fullText += tok;
              res.write(tok);
            },
          });
        }
      };

      const runGeminiPipeline = async (gemModel: string) => {
        if (!ai) throw new Error('GEMINI_API_KEY not configured');
        const inputPayload = imageBase64
          ? [
              { type: 'image' as const, mime_type: imageMimeType, data: String(imageBase64).replace(/^data:[^;]+;base64,/, '') },
              { type: 'text' as const, text: userPromptText || 'Describe what you see and identify key details.' },
            ]
          : userPromptText;

        const streamInteraction = async (reqPayload: Parameters<typeof ai.interactions.create>[0]) => {
          const stream = await ai.interactions.create({ ...reqPayload, stream: true });
          let interactionId = '';
          const pendingCalls = new Map<number, { id: string; name: string; rawArgs: string }>();

          for await (const ev of stream) {
            if (ev.event_type === 'interaction.created') {
              interactionId = ev.interaction.id;
            } else if (ev.event_type === 'step.start' && ev.step?.type === 'function_call') {
              pendingCalls.set(ev.index, {
                id: ev.step.id || `call_${ev.index}`,
                name: ev.step.name || '',
                rawArgs: '',
              });
            } else if (ev.event_type === 'step.delta') {
              if (ev.delta.type === 'arguments_delta') {
                const entry = pendingCalls.get(ev.index);
                if (entry && ev.delta.arguments) {
                  entry.rawArgs += ev.delta.arguments;
                }
              } else if (ev.delta.type === 'text' && ev.delta.text) {
                if (!firstTokenMs) firstTokenMs = Date.now() - startMs;
                fullText += ev.delta.text;
                res.write(ev.delta.text);
              }
            } else if (ev.event_type === 'interaction.completed') {
              for (const step of ev.interaction.steps ?? []) {
                if (step.type === 'model_output') {
                  for (const block of step.content ?? []) {
                    if (block.type === 'text') {
                      for (const ann of block.annotations ?? []) {
                        if (ann.type === 'url_citation' && ann.url) {
                          citations.push({ url: ann.url, title: ann.title });
                        }
                      }
                    }
                  }
                }
              }
            }
          }

          const calls = Array.from(pendingCalls.values()).map((c) => {
            let parsed: Record<string, unknown> = {};
            try {
              if (c.rawArgs) parsed = JSON.parse(c.rawArgs) as Record<string, unknown>;
            } catch {
              // ignore
            }
            return { id: c.id, name: c.name, arguments: parsed };
          });

          return { interactionId, calls };
        };

        const firstTurn = await streamInteraction({
          model: gemModel,
          input: inputPayload,
          system_instruction: systemInstruction,
          ...(tools ? { tools } : {}),
          generation_config: { thinking_level: thinkingLevel },
        });

        if (firstTurn.calls.length > 0) {
          sendFrame({ type: 'effort', level: 'hard', round: 2 });
          const resultSteps = [];
          for (const call of firstTurn.calls) {
            sendFrame({ type: 'tool', name: call.name, phase: 'start' });
            const execRes = await executeToolCall(
              call.name,
              call.arguments,
              channel === 'chat' ? 'chat' : 'hud',
              spotifyCtx,
            );
            if (execRes.pendingApproval) {
              sendFrame({ type: 'approval', id: execRes.pendingApproval.id, description: execRes.pendingApproval.description });
            }
            sendFrame({
              type: 'tool',
              name: call.name,
              phase: 'end',
              result: JSON.stringify(execRes.output),
            });
            resultSteps.push({
              type: 'function_result' as const,
              call_id: call.id,
              name: call.name,
              result: JSON.stringify(execRes.output),
            });
          }

          await streamInteraction({
            model: gemModel,
            previous_interaction_id: firstTurn.interactionId,
            input: resultSteps,
            system_instruction: systemInstruction,
            ...(tools ? { tools } : {}),
            generation_config: { thinking_level: gemModel === 'gemini-3.5-flash-lite' ? 'minimal' : 'low' },
          });
        }
      };

      if (usedProvider === 'nvidia') {
        try {
          await runNvidiaPipeline(usedModel);
          if (!fullText.trim() && reqProvider === 'auto' && hasGemini) {
            usedProvider = 'gemini';
            usedModel = 'gemini-3.5-flash-lite';
            await runGeminiPipeline(usedModel);
          }
        } catch (nvErr) {
          if (reqProvider === 'auto' && hasGemini && !fullText) {
            usedProvider = 'gemini';
            usedModel = 'gemini-3.5-flash-lite';
            await runGeminiPipeline(usedModel);
          } else {
            throw nvErr;
          }
        }
      } else {
        try {
          await runGeminiPipeline(usedModel);
          if (!fullText.trim() && reqProvider === 'auto' && hasNvidia) {
            usedProvider = 'nvidia';
            usedModel = imageBase64 ? 'nvidia/nemotron-3.5-super-vl-120b-a12b' : 'nvidia/nemotron-3.5-lightning-30b-a3b';
            await runNvidiaPipeline(usedModel);
          }
        } catch (gemErr) {
          if (reqProvider === 'auto' && hasNvidia && !fullText) {
            usedProvider = 'nvidia';
            usedModel = imageBase64 ? 'nvidia/nemotron-3.5-super-vl-120b-a12b' : 'nvidia/nemotron-3.5-lightning-30b-a3b';
            await runNvidiaPipeline(usedModel);
          } else {
            throw gemErr;
          }
        }
      }

      if (!fullText.trim()) {
        const fallbackLine = `All systems operational, ${callMe}.`;
        fullText = fallbackLine;
        res.write(fallbackLine);
      }

      if (citations.length > 0 && channel === 'chat') {
        const unique = Array.from(new Map(citations.map((c) => [c.url, c])).values()).slice(0, 5);
        const srcBlock = '\n\n**Sources:**\n' + unique.map((c, i) => `${i + 1}. [${c.title || c.url}](${c.url})`).join('\n');
        fullText += srcBlock;
        res.write(srcBlock);
      }

      if (!firstTokenMs) firstTokenMs = Date.now() - startMs;
      s.telemetry.totalCalls += 1;
      s.telemetry.lastReplyMs = firstTokenMs;
      saveState();

      eventBus.publish('inference_end', {
        channel,
        provider: usedProvider,
        model: usedModel,
        firstTokenMs,
        totalMs: Date.now() - startMs,
      }, 'edith_stream');

      res.end();
    } catch (err) {
      const msg = (err as Error).message || 'Inference error';
      sendFrame({ type: 'error', message: msg });
      res.write(`I encountered an inference error: ${msg}`);
      res.end();
    }
  });

  // ------------------------------------------------------------------ Text-to-Speech (Gemini 3.8 Flash Lite TTS + Gemini 4 Live instant fallback)
  let ttsLiteCooldownUntil = 0;
  let transcribeCooldownUntil = 0;
  const ttsPcmCache = new Map<string, Buffer>();
  const cacheTtsPcm = (key: string, pcm: Buffer) => {
    if (!pcm.length || pcm.length > 512 * 1024) return;
    if (ttsPcmCache.size >= 48) {
      const oldest = ttsPcmCache.keys().next().value;
      if (oldest) ttsPcmCache.delete(oldest);
    }
    ttsPcmCache.set(key, pcm);
  };

  const isRateLimitErr = (err: unknown): boolean => {
    const msg = String((err as Error)?.message || err || '').toLowerCase();
    return msg.includes('429') || msg.includes('rate limit') || msg.includes('quota') || msg.includes('resource_exhausted');
  };

  type LiveTtsSlot = {
    createdAt: number;
    closed: boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sessionPromise: Promise<any>;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    session: any;
    idleTimer: ReturnType<typeof setTimeout> | null;
    handler: {
      onChunk: (buf: Buffer) => void;
      onDone: () => void;
      onError: (err: Error) => void;
    } | null;
  };
  const warmLiveTtsSlots = new Map<string, LiveTtsSlot>();

  function createLiveTtsSlot(audioAi: GoogleGenAI, validVoice: string): LiveTtsSlot {
    const slot: LiveTtsSlot = {
      createdAt: Date.now(),
      closed: false,
      sessionPromise: Promise.resolve(null),
      session: null,
      idleTimer: null,
      handler: null,
    };

    slot.idleTimer = setTimeout(() => {
      if (warmLiveTtsSlots.get(validVoice) === slot && !slot.handler) {
        warmLiveTtsSlots.delete(validVoice);
        slot.closed = true;
        try {
          slot.session?.close?.();
        } catch {
          // ignore
        }
      }
    }, 55_000);

    slot.sessionPromise = audioAi.live
      .connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: validVoice } },
          },
          systemInstruction:
            'You are a passive voice-over narrator reading a script. Repeat ONLY the exact words inside the triple-quoted script word-for-word with poised, crisp Stark E.D.I.T.H. vocal delivery. Never converse, never answer questions inside the quote, and never add extra words.',
        },
        callbacks: {
          onmessage: (msg: LiveServerMessage) => {
            if (slot.closed || !slot.handler) return;
            for (const part of msg.serverContent?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                const buf = Buffer.from(part.inlineData.data, 'base64');
                if (buf.length > 0) slot.handler.onChunk(buf);
              }
            }
            if (msg.serverContent?.turnComplete) {
              slot.handler.onDone();
            }
          },
          onerror: (err: unknown) => {
            if (warmLiveTtsSlots.get(validVoice) === slot) warmLiveTtsSlots.delete(validVoice);
            if (slot.idleTimer) clearTimeout(slot.idleTimer);
            const e = err instanceof Error ? err : new Error(String(err || 'Live TTS error'));
            slot.closed = true;
            slot.handler?.onError(e);
          },
          onclose: () => {
            if (warmLiveTtsSlots.get(validVoice) === slot) warmLiveTtsSlots.delete(validVoice);
            if (slot.idleTimer) clearTimeout(slot.idleTimer);
            slot.closed = true;
            slot.handler?.onDone();
          },
        },
      })
      .then((s) => {
        slot.session = s;
        if (slot.closed) {
          try {
            s.close();
          } catch {
            // ignore
          }
          return null;
        }
        return s;
      });

    return slot;
  }

  function prewarmLiveTts(audioAi: GoogleGenAI, voice: string): void {
    const validVoice = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'].includes(voice) ? voice : 'Kore';
    const existing = warmLiveTtsSlots.get(validVoice);
    if (existing && !existing.closed && Date.now() - existing.createdAt < 45_000) {
      return;
    }
    const slot = createLiveTtsSlot(audioAi, validVoice);
    warmLiveTtsSlots.set(validVoice, slot);
    slot.sessionPromise.catch(() => {
      if (warmLiveTtsSlots.get(validVoice) === slot) warmLiveTtsSlots.delete(validVoice);
    });
  }

  async function streamSpeechViaLive(opts: {
    audioAi: GoogleGenAI;
    text: string;
    voice: string;
    onChunk: (pcm: Buffer) => void;
    abortSignal?: AbortSignal;
  }): Promise<number> {
    const validVoice = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'].includes(opts.voice) ? opts.voice : 'Kore';
    const existing = warmLiveTtsSlots.get(validVoice);
    let slot: LiveTtsSlot;
    if (existing && !existing.closed && Date.now() - existing.createdAt < 50_000) {
      warmLiveTtsSlots.delete(validVoice);
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer);
        existing.idleTimer = null;
      }
      slot = existing;
    } else {
      slot = createLiveTtsSlot(opts.audioAi, validVoice);
    }

    // Immediately warm next slot in parallel for seamless sentence #2+ playback
    prewarmLiveTts(opts.audioAi, validVoice);

    return await new Promise<number>((resolve, reject) => {
      let settled = false;
      let bytesSent = 0;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        slot.closed = true;
        slot.handler = null;
        try {
          slot.session?.close?.();
        } catch {
          // ignore
        }
        if (err && bytesSent === 0) reject(err);
        else resolve(bytesSent);
      };

      const guard = setTimeout(() => finish(new Error('Live TTS timeout')), 12000);
      opts.abortSignal?.addEventListener('abort', () => finish(), { once: true });

      slot.handler = {
        onChunk: (buf) => {
          if (settled) return;
          bytesSent += buf.length;
          opts.onChunk(buf);
        },
        onDone: () => finish(),
        onError: (err) => finish(err),
      };

      void slot.sessionPromise
        .then(async (s) => {
          if (!s || settled) return;
          await s.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: `Read this script line verbatim word-for-word:\n"""${opts.text}"""` }] }],
            turnComplete: true,
          });
        })
        .catch((err) => finish(err instanceof Error ? err : new Error(String(err || 'Live connect error'))));
    });
  }

  app.post('/api/edith/speak', async (req, res) => {
    const audioAi = getAudioAiClient();
    if (!audioAi) {
      res.status(503).json({ error: 'GEMINI_API_KEY not configured', fallback: 'browser' });
      return;
    }
    const text = String(req.body?.text || '').trim().slice(0, 1400);
    const voice = String(req.body?.voice || 'Kore');
    if (!text) {
      res.status(400).json({ error: 'text is required' });
      return;
    }
    const validVoice = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'].includes(voice) ? voice : 'Kore';
    const cacheKey = `${validVoice}:${text}`;
    const cachedPcm = ttsPcmCache.get(cacheKey);
    if (cachedPcm) {
      res.setHeader('Content-Type', 'audio/wav');
      res.send(Buffer.from(wrapPcm16MonoToWav(cachedPcm, 24000)));
      return;
    }

    if (Date.now() >= ttsLiteCooldownUntil) {
      try {
        const interaction = await audioAi.interactions.create(
          {
            model: 'gemini-3.8-flash-lite-tts',
            input: [
              {
                type: 'text',
                text,
                annotations: [
                  {
                    type: 'speech_metadata',
                    style:
                      'Poised, intelligent female tactical AI like Stark glasses E.D.I.T.H. — crisp diction, calm confidence, natural conversational pacing',
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [{ language: 'en-US', voice: validVoice }],
            },
            store: false,
          },
          { maxRetries: 0 },
        );
        const audio = interaction.output_audio;
        if (audio?.data) {
          res.setHeader('Content-Type', 'audio/wav');
          res.send(Buffer.from(audio.data, 'base64'));
          return;
        }
      } catch (err) {
        if (isRateLimitErr(err)) {
          ttsLiteCooldownUntil = Date.now() + 15 * 60_000;
        }
      }
    }

    try {
      const pcmParts: Buffer[] = [];
      await streamSpeechViaLive({
        audioAi,
        text,
        voice: validVoice,
        onChunk: (buf) => pcmParts.push(buf),
      });
      if (pcmParts.length === 0) {
        res.status(502).json({ error: 'No audio returned from TTS model' });
        return;
      }
      const fullPcm = Buffer.concat(pcmParts);
      if (text.length <= 220) cacheTtsPcm(cacheKey, fullPcm);
      const wav = wrapPcm16MonoToWav(fullPcm, 24000);
      res.setHeader('Content-Type', 'audio/wav');
      res.send(Buffer.from(wav));
    } catch (err) {
      res.status(502).json({ error: (err as Error).message || 'TTS generation failed' });
    }
  });

  // ------------------------------------------------------------------ Streaming Text-to-Speech (24kHz Raw PCM, ~500ms first audio)
  app.post('/api/edith/speak-stream', async (req, res) => {
    const audioAi = getAudioAiClient();
    if (!audioAi) {
      res.status(503).json({ error: 'GEMINI_API_KEY not configured', fallback: 'browser' });
      return;
    }
    const text = String(req.body?.text || '').trim().slice(0, 1400);
    const voice = String(req.body?.voice || 'Kore');
    if (!text) {
      res.status(400).json({ error: 'text is required' });
      return;
    }
    const validVoice = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'].includes(voice) ? voice : 'Kore';
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) ac.abort();
    });

    const ensureStreamHeaders = () => {
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('X-Sample-Rate', '24000');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('X-Accel-Buffering', 'no');
      }
    };

    const cacheKey = `${validVoice}:${text}`;
    const cachedPcm = ttsPcmCache.get(cacheKey);
    if (cachedPcm) {
      ensureStreamHeaders();
      res.end(cachedPcm);
      return;
    }

    let bytesWritten = 0;
    const pcmChunksForCache: Buffer[] = [];

    if (Date.now() >= ttsLiteCooldownUntil) {
      try {
        const stream = await audioAi.interactions.create(
          {
            model: 'gemini-3.8-flash-lite-tts',
            input: [
              {
                type: 'text',
                text,
                annotations: [
                  {
                    type: 'speech_metadata',
                    style:
                      'Poised, intelligent female tactical AI like Stark glasses E.D.I.T.H. — crisp diction, calm confidence, natural conversational pacing',
                  },
                ],
              },
            ],
            response_format: { type: 'audio' },
            generation_config: {
              speech_config: [{ language: 'en-US', voice: validVoice }],
            },
            stream: true,
            store: false,
          },
          { maxRetries: 0 },
        );

        for await (const ev of stream) {
          if (res.writableEnded || res.destroyed || ac.signal.aborted) break;
          if (ev.event_type === 'step.delta' && ev.delta.type === 'audio' && ev.delta.data) {
            ensureStreamHeaders();
            const buf = Buffer.from(ev.delta.data, 'base64');
            bytesWritten += buf.length;
            if (text.length <= 220) pcmChunksForCache.push(buf);
            res.write(buf);
          }
        }
        if (bytesWritten > 0) {
          if (text.length <= 220 && pcmChunksForCache.length > 0 && !ac.signal.aborted) {
            cacheTtsPcm(cacheKey, Buffer.concat(pcmChunksForCache));
          }
          if (!res.writableEnded) res.end();
          return;
        }
      } catch (err) {
        if (isRateLimitErr(err)) {
          ttsLiteCooldownUntil = Date.now() + 15 * 60_000;
        }
      }
    }

    try {
      await streamSpeechViaLive({
        audioAi,
        text,
        voice: validVoice,
        abortSignal: ac.signal,
        onChunk: (buf) => {
          if (res.writableEnded || res.destroyed || ac.signal.aborted) return;
          ensureStreamHeaders();
          bytesWritten += buf.length;
          if (text.length <= 220) pcmChunksForCache.push(buf);
          res.write(buf);
        },
      });
      if (bytesWritten === 0 && !res.headersSent) {
        res.status(502).json({ error: 'Streaming TTS returned no audio' });
        return;
      }
      if (text.length <= 220 && pcmChunksForCache.length > 0 && !ac.signal.aborted) {
        cacheTtsPcm(cacheKey, Buffer.concat(pcmChunksForCache));
      }
      if (!res.writableEnded) res.end();
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({ error: (err as Error).message || 'Streaming TTS failed' });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // ------------------------------------------------------------------ Audio Transcription (Gemini 3.5 Transcribe + Flash Lite multimodal fallback)
  app.post('/api/edith/transcribe', async (req, res) => {
    const audioAi = getAudioAiClient();
    const ai = getAiClient();
    if (!audioAi && !ai) {
      res.status(503).json({ error: 'GEMINI_API_KEY not configured', fallback: 'browser' });
      return;
    }
    const {
      audioBase64,
      mimeType = 'audio/wav',
      lang = 'en-US',
      hints = [],
      callMe = '',
      mode = 'command',
    } = req.body ?? {};
    const cleanB64 = String(audioBase64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!cleanB64) {
      res.status(400).json({ error: 'audioBase64 is required' });
      return;
    }

    const t0 = Date.now();
    try {
      const s = loadState();
      const appNames = s.apps.filter((a) => a.enabled).map((a) => a.name);
      const extraHints = Array.isArray(hints) ? hints.map((h) => String(h).trim()).filter(Boolean) : [];
      const vocab = Array.from(new Set(['E.D.I.T.H.', 'OpenUltron', ...appNames, ...extraHints])).slice(0, 24);

      const prompt = [
        `Transcribe the user's spoken ${mode === 'dictation' ? 'message' : 'command'} verbatim in language locale ${lang}.`,
        'Preserve exact words, numbers, decimals, tickers, email addresses, URLs, code symbols, and proper nouns.',
        `Recognize domain vocabulary accurately when spoken: ${vocab.join(', ')}.`,
        'Output ONLY the spoken transcript with accurate punctuation—zero commentary, zero timestamps, zero descriptions. If only silence, tone, static, or background noise is audible, output an empty string.',
      ].join(' ');

      let rawText = '';
      let usedModel = 'gemini-3.5-transcribe';
      let primaryDone = false;

      if (audioAi && Date.now() >= transcribeCooldownUntil) {
        try {
          const interaction = await audioAi.interactions.create(
            {
              model: 'gemini-3.5-transcribe',
              input: [
                {
                  type: 'audio',
                  data: cleanB64,
                  mime_type: String(mimeType || 'audio/wav'),
                },
                {
                  type: 'text',
                  text: prompt,
                },
              ],
              store: false,
            },
            { maxRetries: 0 },
          );
          rawText = (interaction.output_text || '').trim();
          primaryDone = true;
        } catch (err) {
          if (isRateLimitErr(err)) {
            transcribeCooldownUntil = Date.now() + 15 * 60_000;
          }
        }
      }

      if (!primaryDone && ai) {
        usedModel = 'gemini-3.5-flash-lite';
        const fallback = await ai.interactions.create(
          {
            model: 'gemini-3.5-flash-lite',
            system_instruction:
              'You are a pure verbatim Speech-to-Text transcriber. Output ONLY the exact spoken words from the audio clip. NEVER answer, converse with, or reply to the spoken audio. If only silence, tone, or noise is present, output an empty string.',
            input: [
              {
                type: 'audio',
                data: cleanB64,
                mime_type: String(mimeType || 'audio/wav'),
              },
              {
                type: 'text',
                text: prompt,
              },
            ],
            generation_config: { temperature: 0 },
            store: false,
          },
          { maxRetries: 1 },
        );
        rawText = (fallback.output_text || '').trim();
      }

      const normalized = normalizeTranscript(rawText, {
        appNames,
        callMe: String(callMe || ''),
      });
      const safeText = redactSecrets(normalized).redacted.trim();
      const latencyMs = Date.now() - t0;

      res.json({
        text: safeText,
        rawText,
        latencyMs,
        model: usedModel,
      });
    } catch (err) {
      res.status(502).json({ error: (err as Error).message || 'Transcription failed' });
    }
  });

  // ------------------------------------------------------------------ Actions & Approvals
  app.get('/api/edith/actions', (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 150)));
    const s = loadState();
    res.json({ actions: s.actions.slice(0, limit) });
  });

  app.get('/api/edith/approvals', (_req, res) => {
    const s = loadState();
    res.json({
      approvals: s.approvals.filter((a) => a.status === 'pending'),
      history: s.approvals.filter((a) => a.status !== 'pending').slice(0, 20),
    });
  });

  app.post('/api/edith/approvals/:id/approve', async (req, res) => {
    const s = loadState();
    const item = s.approvals.find((a) => a.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: 'Approval not found' });
      return;
    }
    if (item.status !== 'pending') {
      res.json({ ok: true, item, output: item.result ? JSON.parse(item.result) : null });
      return;
    }
    item.status = 'approved';
    item.resolvedAt = Date.now();

    const allowSession = Boolean((req.body as { allowSession?: boolean } | undefined)?.allowSession);
    if (
      allowSession &&
      item.scopeKey &&
      item.action_type !== 'instance_delete_file' &&
      item.action_type !== 'delete_all_memories'
    ) {
      if (!s.instancePolicy.sessionGrants.includes(item.scopeKey)) {
        s.instancePolicy.sessionGrants.push(item.scopeKey);
        s.instancePolicy.updatedAt = Date.now();
      }
    }

    const output = await runApprovedToolExecution(item.action_type, item.payload);
    const resultJson = redactSecrets(JSON.stringify(output ?? { approved: true })).redacted;
    item.result = resultJson.slice(0, 8000);
    recordAction('approval', item.action_type, item.payload, item.result);
    saveState();

    eventBus.publish('approval_resolved', {
      id: item.id,
      decision: 'approved',
      action_type: item.action_type,
      description: item.description,
      allowSession,
    }, 'approval');

    res.json({ ok: true, item, output, policy: s.instancePolicy });
  });

  app.post('/api/edith/approvals/:id/deny', (req, res) => {
    const s = loadState();
    const item = s.approvals.find((a) => a.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: 'Approval not found' });
      return;
    }
    item.status = 'denied';
    item.resolvedAt = Date.now();
    item.result = JSON.stringify({ denied: true, message: 'Denied by operator' });
    recordAction('approval', item.action_type, item.payload, `Denied by operator: ${item.description}`);
    saveState();
    if (item.action_type === 'computer_action') {
      computerEngine.handleDeniedAction(item.id);
    }

    eventBus.publish('approval_resolved', {
      id: item.id,
      decision: 'denied',
      action_type: item.action_type,
      description: item.description,
    }, 'approval');

    res.json({ ok: true, item });
  });

  // ------------------------------------------------------------------ Skydive Instance Access & Permission Policy
  app.get('/api/edith/instance/policy', (_req, res) => {
    const s = loadState();
    res.json({
      policy: s.instancePolicy,
      workspaceRoot: INSTANCE_WORKSPACE_ROOT,
    });
  });

  app.put('/api/edith/instance/policy', (req, res) => {
    const s = loadState();
    const body = (req.body ?? {}) as {
      mode?: PermissionMode;
      allowFilesystemRead?: boolean;
      allowFilesystemWrite?: boolean;
      allowShellExec?: boolean;
      allowProcessInspect?: boolean;
      revokeSessionGrants?: boolean;
      revokeGrant?: string;
    };
    const validModes: PermissionMode[] = ['ask_all', 'ask_writes', 'trusted_session'];
    if (body.mode && validModes.includes(body.mode)) {
      s.instancePolicy.mode = body.mode;
    }
    if (typeof body.allowFilesystemRead === 'boolean') s.instancePolicy.allowFilesystemRead = body.allowFilesystemRead;
    if (typeof body.allowFilesystemWrite === 'boolean') s.instancePolicy.allowFilesystemWrite = body.allowFilesystemWrite;
    if (typeof body.allowShellExec === 'boolean') s.instancePolicy.allowShellExec = body.allowShellExec;
    if (typeof body.allowProcessInspect === 'boolean') s.instancePolicy.allowProcessInspect = body.allowProcessInspect;
    if (body.revokeSessionGrants) s.instancePolicy.sessionGrants = [];
    if (body.revokeGrant) {
      s.instancePolicy.sessionGrants = s.instancePolicy.sessionGrants.filter((g) => g !== body.revokeGrant);
    }
    s.instancePolicy.updatedAt = Date.now();
    saveState();
    recordAction('security', 'instance_policy_update', s.instancePolicy, `Policy mode: ${s.instancePolicy.mode}`);
    res.json({ ok: true, policy: s.instancePolicy, workspaceRoot: INSTANCE_WORKSPACE_ROOT });
  });

  app.get('/api/edith/instance/overview', async (req, res) => {
    const s = loadState();
    const relPath = typeof req.query.path === 'string' ? req.query.path : '.';
    const listing = s.instancePolicy.allowFilesystemRead
      ? executeInstanceListDir({ path: relPath })
      : { error: 'Filesystem read access disabled by policy', entries: [] };
    const processes = s.instancePolicy.allowProcessInspect
      ? await executeInstanceProcesses()
      : { processes: [], note: 'Process inspection disabled by policy' };

    res.json({
      workspaceRoot: INSTANCE_WORKSPACE_ROOT,
      policy: s.instancePolicy,
      listing,
      processes,
      pendingApprovals: s.approvals.filter((a) => a.status === 'pending'),
      recentResolved: s.approvals.filter((a) => a.status !== 'pending').slice(0, 15),
    });
  });

  app.post('/api/edith/instance/queue', async (req, res) => {
    const { tool, args = {} } = (req.body ?? {}) as { tool?: string; args?: Record<string, unknown> };
    const allowedInstanceTools = new Set([
      'instance_list_dir',
      'instance_find_files',
      'instance_read_file',
      'instance_write_file',
      'instance_delete_file',
      'instance_processes',
      'instance_exec',
    ]);
    if (!tool || !allowedInstanceTools.has(tool)) {
      res.status(400).json({ error: 'Valid instance tool name is required' });
      return;
    }
    const result = await executeToolCall(tool, args, 'hud');
    res.json(result);
  });

  // ------------------------------------------------------------------ Voiceprint Lock
  app.get('/api/edith/voice', (_req, res) => {
    const s = loadState();
    res.json({
      enrolled: s.voiceprint.enrolled,
      phrases: s.voiceprint.phrases,
      samplesCount: s.voiceprint.vectors.length,
    });
  });

  app.post('/api/edith/voice/learn', (req, res) => {
    const { vectors } = req.body ?? {};
    if (!Array.isArray(vectors) || vectors.length === 0) {
      res.status(400).json({ error: 'vectors array required' });
      return;
    }
    const s = loadState();
    s.voiceprint.vectors = vectors;
    s.voiceprint.enrolled = true;
    saveState();
    recordAction('voice', 'voiceprint_enroll', { samples: vectors.length }, 'Owner voiceprint enrolled');
    res.json({ enrolled: true, samplesCount: vectors.length });
  });

  app.post('/api/edith/voice/check', (req, res) => {
    const { vector } = req.body ?? {};
    const s = loadState();
    if (!s.voiceprint.enrolled || !Array.isArray(vector)) {
      res.json({ owner: true, score: 1 });
      return;
    }
    const match = compareVoiceSignatures(s.voiceprint.vectors, vector);
    res.json({ owner: match.isOwner, score: match.score });
  });

  app.delete('/api/edith/voice', (_req, res) => {
    const s = loadState();
    s.voiceprint.enrolled = false;
    s.voiceprint.vectors = [];
    saveState();
    recordAction('voice', 'voiceprint_reset', {}, 'Owner voiceprint cleared');
    res.json({ enrolled: false });
  });

  // ------------------------------------------------------------------ Memories & Reminders
  app.get('/api/edith/memories', (req, res) => {
    const q = String(req.query.q || '').toLowerCase().trim();
    const s = loadState();
    const items = q
      ? s.memories.filter((m) => m.text.toLowerCase().includes(q) || m.category.toLowerCase().includes(q))
      : s.memories;
    res.json({ memories: items, total: s.memories.length });
  });

  app.post('/api/edith/memories', (req, res) => {
    const text = redactSecrets(String(req.body?.text || '')).redacted.trim();
    const category = String(req.body?.category || 'note').trim();
    if (!text) {
      res.status(400).json({ error: 'text is required' });
      return;
    }
    const s = loadState();
    const item = {
      id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      text,
      category,
      createdAt: Date.now(),
    };
    s.memories.unshift(item);
    saveState();
    recordAction('vault', 'remember_fact', { category }, text);
    res.json({ memory: item });
  });

  app.delete('/api/edith/memories/:id', (req, res) => {
    const s = loadState();
    s.memories = s.memories.filter((m) => m.id !== req.params.id);
    saveState();
    res.json({ ok: true });
  });

  app.get('/api/edith/reminders', (_req, res) => {
    const s = loadState();
    const now = Date.now();
    const newlyFired: typeof s.reminders = [];
    for (const r of s.reminders) {
      if (r.status === 'pending' && r.dueAt <= now) {
        r.status = 'fired';
        newlyFired.push(r);
      }
    }
    if (newlyFired.length) saveState();
    res.json({ reminders: s.reminders, newlyFired });
  });

  app.post('/api/edith/reminders', (req, res) => {
    const title = redactSecrets(String(req.body?.title || '')).redacted.trim();
    const inMinutes = Math.max(1, Number(req.body?.inMinutes || 10));
    if (!title) {
      res.status(400).json({ error: 'title is required' });
      return;
    }
    const s = loadState();
    const rem = {
      id: `rem-${Date.now()}`,
      title,
      dueAt: Date.now() + inMinutes * 60_000,
      status: 'pending' as const,
      createdAt: Date.now(),
    };
    s.reminders.unshift(rem);
    saveState();
    res.json({ reminder: rem });
  });

  app.delete('/api/edith/reminders/:id', (req, res) => {
    const s = loadState();
    s.reminders = s.reminders.filter((r) => r.id !== req.params.id);
    saveState();
    res.json({ ok: true });
  });



  // ------------------------------------------------------------------ E.D.I.T.H. Apps & Capabilities Arsenal
  app.get('/api/edith/apps', (_req, res) => {
    res.json({ apps: loadState().apps });
  });

  app.post('/api/edith/apps', (req, res) => {
    const {
      name,
      category = 'custom',
      kind = 'webhook',
      description,
      endpointUrl,
      httpMethod = 'POST',
      requiresApproval = false,
      samplePrompt = '',
    } = req.body ?? {};
    const cleanName = redactSecrets(String(name || '')).redacted.trim();
    if (!cleanName) {
      res.status(400).json({ error: 'App name is required' });
      return;
    }
    const cleanUrl = String(endpointUrl || '').trim();
    if (!cleanUrl) {
      res.status(400).json({ error: 'Action endpoint or launch URL is required' });
      return;
    }
    const urlCheck = isSafePublicUrl(cleanUrl.replace(/\{\{query\}\}/g, 'test'));
    if (!urlCheck.valid) {
      res.status(400).json({ error: urlCheck.reason || 'Invalid public URL' });
      return;
    }

    const s = loadState();
    const appItem = {
      id: `app-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: cleanName,
      category: (['intel', 'productivity', 'comms', 'developer', 'tactical', 'custom'].includes(String(category))
        ? category
        : 'custom') as AppCategory,
      kind: (kind === 'launcher' ? 'launcher' : 'webhook') as AppActionKind,
      description: redactSecrets(String(description || `Custom ${kind} action for ${cleanName}`)).redacted.trim(),
      enabled: true,
      requiresApproval: Boolean(requiresApproval),
      endpointUrl: cleanUrl,
      httpMethod: (httpMethod === 'GET' ? 'GET' : 'POST') as 'POST' | 'GET',
      samplePrompt: String(samplePrompt || `Run ${cleanName}`).trim(),
      usageCount: 0,
      lastUsedAt: null,
    };
    s.apps.unshift(appItem);
    saveState();
    recordAction('apps', 'install_app', { name: cleanName, kind: appItem.kind }, `Installed ${cleanName}`);
    res.json({ app: appItem });
  });

  app.post('/api/edith/apps/:id/toggle', (req, res) => {
    const s = loadState();
    const appItem = s.apps.find((a) => a.id === req.params.id);
    if (!appItem) {
      res.status(404).json({ error: 'App not found' });
      return;
    }
    appItem.enabled = !appItem.enabled;
    saveState();
    recordAction('apps', appItem.enabled ? 'enable_app' : 'disable_app', { id: appItem.id }, `${appItem.name}: ${appItem.enabled ? 'enabled' : 'disabled'}`);
    res.json({ app: appItem });
  });

  app.post('/api/edith/apps/:id/run', async (req, res) => {
    try {
      const result = await runInstalledAppById(req.params.id, req.body?.input);
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/edith/apps/:id', (req, res) => {
    const s = loadState();
    const target = s.apps.find((a) => a.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: 'App not found' });
      return;
    }
    if (target.kind === 'builtin') {
      res.status(400).json({ error: 'Built-in core apps can be toggled off instead of deleted' });
      return;
    }
    s.apps = s.apps.filter((a) => a.id !== req.params.id);
    saveState();
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ Slack Bot (Socket Mode) & Command Runner
  app.get('/api/slack/status', (_req, res) => {
    const s = loadState();
    const hasAiBrain = hasNvidiaKey() || Boolean(process.env.GEMINI_API_KEY?.trim());
    res.json({
      hasBotToken: hasSlackBotToken(),
      hasAppToken: hasSlackAppToken(),
      hasAiBrain,
      socketStatus: getSlackSocketStatus(),
      manifestYaml: buildSlackManifestYaml(),
      events: s.slackEvents.slice(0, 30),
    });
  });

  app.post('/api/slack/reconnect', async (_req, res) => {
    const socketStatus = await reconnectSlackSocketMode();
    res.json({ ok: true, socketStatus });
  });

  app.post('/api/slack/simulate', async (req, res) => {
    const text = String(req.body?.text || '').trim();
    const channel = String(req.body?.channel || '#edith-ops').trim();
    const postLive = Boolean(req.body?.postLiveToSlack);
    if (!text) {
      res.status(400).json({ error: 'Command text is required' });
      return;
    }
    const event = await runSlackEdithCommand({
      rawText: text,
      kind: 'simulated',
      user: 'operator',
      channel,
      postLiveToSlack: postLive,
    });
    res.json({ ok: true, event });
  });

  // ------------------------------------------------------------------ OpenUltron Agents, Skills & Workflows
  app.get('/api/edith/agents', (_req, res) => {
    res.json(getAgentsOverview());
  });

  app.post('/api/edith/agents', (req, res) => {
    try {
      const agent = createManagedAgentRecord(req.body ?? {});
      res.json({ ok: true, agent });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/edith/agents/:id/pause', (req, res) => {
    try {
      const agent = toggleManagedAgentPause(req.params.id);
      res.json({ ok: true, agent });
    } catch (err) {
      res.status(404).json({ error: (err as Error).message });
    }
  });

  app.post('/api/edith/agents/:id/run', async (req, res) => {
    try {
      const prompt = String(req.body?.prompt || 'Run a status and intelligence briefing.');
      const trace = await runManagedAgent(req.params.id, prompt);
      res.json({ ok: trace.status === 'completed', trace });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/edith/agents/:id', (req, res) => {
    const ok = deleteManagedAgentRecord(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Agent not found' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/edith/skills', (req, res) => {
    try {
      const skill = createCustomSkill(req.body ?? {});
      res.json({ ok: true, skill });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/edith/skills/:id/run', async (req, res) => {
    try {
      const input = String(req.body?.input || 'workspace telemetry');
      const trace = await runSkillById(req.params.id, input);
      res.json({ ok: trace.status === 'completed', trace });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/edith/workflows', (req, res) => {
    try {
      const workflow = createWorkflowRecord(req.body ?? {});
      res.json({ ok: true, workflow });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/edith/workflows/:id/run', async (req, res) => {
    try {
      const input = String(req.body?.input || 'Daily briefing');
      const run = await runWorkflowById(req.params.id, input);
      res.json({ ok: run.success, run });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ------------------------------------------------------------------ Data Sources, Sync Engine & Knowledge Store
  app.get('/api/edith/sources', (_req, res) => {
    res.json(getKnowledgeOverview());
  });

  app.post('/api/edith/sources', async (req, res) => {
    try {
      const { name, kind = 'note', locator, content } = req.body ?? {};
      const result = await addAndSyncConnector({
        name: String(name || ''),
        kind,
        locator: locator ? String(locator) : undefined,
        content: content ? String(content) : undefined,
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/edith/sources/:id/sync', async (req, res) => {
    try {
      const result = await syncExistingConnector(req.params.id);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.delete('/api/edith/sources/:id', (req, res) => {
    const ok = deleteKnowledgeSource(req.params.id);
    if (!ok) {
      res.status(404).json({ error: 'Data source not found' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/edith/knowledge/search', (req, res) => {
    const query = String(req.body?.query || '').trim();
    const topK = Math.min(12, Math.max(1, Number(req.body?.topK || 6)));
    if (!query) {
      res.status(400).json({ error: 'Search query is required' });
      return;
    }
    res.json({ query, hits: searchKnowledge(query, topK) });
  });

  // ------------------------------------------------------------------ EventBus Stream, Component Registry & Ollama Discovery
  app.get('/api/edith/events', (req, res) => {
    const limit = Number(req.query.limit || 100);
    const type = req.query.type ? String(req.query.type) : undefined;
    res.json({ events: eventBus.getRecent(limit, type), total: eventBus.count() });
  });

  app.get('/api/edith/events/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.write(`data: ${JSON.stringify({ snapshot: eventBus.getRecent(25) })}\n\n`);
    const unsub = eventBus.subscribe((ev) => {
      res.write(`data: ${JSON.stringify({ event: ev })}\n\n`);
    });
    req.on('close', () => unsub());
  });

  app.get('/api/edith/registry', (_req, res) => {
    res.json({
      components: getComponentRegistrySnapshot(hasTelegramToken()),
      ollama: getOllamaConfig(),
    });
  });

  app.post('/api/edith/ollama/discover', async (req, res) => {
    const customUrl = req.body?.baseUrl ? String(req.body.baseUrl) : undefined;
    const result = await discoverOllamaModels(customUrl);
    res.json(result);
  });

  // ------------------------------------------------------------------ Telegram Bot Channel
  app.get('/api/telegram/status', (_req, res) => {
    res.json(getTelegramStatus());
  });

  app.post('/api/telegram/verify', async (_req, res) => {
    const info = await verifyTelegramBot();
    res.json(info);
  });

  app.post('/api/telegram/simulate', async (req, res) => {
    const text = String(req.body?.text || '').trim();
    const chatId = String(req.body?.chatId || 'tg-operator').trim();
    const sendLive = Boolean(req.body?.sendLive);
    if (!text) {
      res.status(400).json({ error: 'Message text is required' });
      return;
    }
    const t0 = Date.now();
    const agents = getAgentsOverview().agents;
    const targetAgent = agents[0];
    const trace = await runManagedAgent(targetAgent.id, text);
    let sentLive = false;
    if (sendLive && hasTelegramToken()) {
      const sent = await sendTelegramMessage(chatId, trace.output);
      sentLive = sent.ok;
    }
    const entry = {
      id: `tg-${Date.now()}`,
      ts: Date.now(),
      chatId,
      username: 'operator',
      kind: 'simulated' as const,
      text,
      reply: trace.output,
      sentToTelegram: sentLive,
      durationMs: Date.now() - t0,
    };
    recordTelegramEvent(entry);
    res.json({ ok: true, event: entry });
  });

  app.post('/api/telegram/webhook', async (req, res) => {
    const msg = req.body?.message;
    if (!msg?.text || !msg?.chat?.id) {
      res.json({ ok: true });
      return;
    }
    const t0 = Date.now();
    const chatId = String(msg.chat.id);
    const username = String(msg.from?.username || msg.from?.first_name || 'telegram-user');
    const agents = getAgentsOverview().agents;
    const trace = await runManagedAgent(agents[0].id, String(msg.text));
    const sent = hasTelegramToken() ? await sendTelegramMessage(chatId, trace.output) : { ok: false };
    recordTelegramEvent({
      id: `tg-${Date.now()}`,
      ts: Date.now(),
      chatId,
      username,
      kind: 'webhook',
      text: String(msg.text),
      reply: trace.output,
      sentToTelegram: sent.ok,
      durationMs: Date.now() - t0,
    });
    res.json({ ok: true });
  });

  // ------------------------------------------------------------------ Spotify OAuth 2.0 (Popup Flow) & Playback Control API
  const SPOTIFY_STATE_COOKIE_OPTS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/auth/callback',
  };
  const SPOTIFY_SESSION_COOKIE_OPTS = {
    httpOnly: true,
    secure: true,
    sameSite: 'none' as const,
    path: '/',
  };

  app.get('/api/auth/spotify/status', async (req, res) => {
    try {
      const status = await getSpotifyStatus(getSpotifyCtxFromReq(req));
      res.json(status);
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.get('/api/auth/spotify/url', (_req, res) => {
    const clientId = process.env['SPOTIFY_CLIENT_ID']?.trim();
    const clientSecret = process.env['SPOTIFY_CLIENT_SECRET']?.trim();
    if (!clientId || !clientSecret) {
      res.status(400).json({
        error: 'Set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Settings > Secrets first.',
      });
      return;
    }
    const { state, nonce, codeChallenge } = createSpotifyOAuthState();
    res.cookie(SPOTIFY_STATE_COOKIE, nonce, {
      ...SPOTIFY_STATE_COOKIE_OPTS,
      maxAge: 10 * 60 * 1000,
    });
    const url = buildSpotifyAuthorizeUrl({
      clientId,
      redirectUri: getSpotifyRedirectUri('/auth/callback'),
      state,
      codeChallenge,
      showDialog: true,
    });
    res.json({ url, redirectUri: getSpotifyRedirectUri('/auth/callback') });
  });

  app.get(['/auth/callback', '/auth/callback/'], async (req, res) => {
    const error = typeof req.query['error'] === 'string' ? req.query['error'] : undefined;
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : undefined;
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : undefined;
    const cookies = parseCookieHeader(req.headers.cookie);
    const cookieNonce = cookies[SPOTIFY_STATE_COOKIE];

    res.clearCookie(SPOTIFY_STATE_COOKIE, SPOTIFY_STATE_COOKIE_OPTS);

    const verified = consumeSpotifyOAuthState(state, cookieNonce);
    if (error || !code || !verified.valid || !verified.codeVerifier) {
      res
        .status(400)
        .type('html')
        .send(renderOAuthCallbackHtml(false, error || 'Invalid or expired OAuth state'));
      return;
    }

    try {
      const tokens = await exchangeSpotifyAuthorizationCode({
        code,
        codeVerifier: verified.codeVerifier,
        redirectUri: getSpotifyRedirectUri('/auth/callback'),
      });
      let profile: { displayName?: string; id?: string; product?: string } = {};
      try {
        profile = await getSpotifyProfile(tokens.accessToken);
      } catch {
        // Profile fetch is non-fatal if scopes still allow playback
      }

      const sessionId = crypto.randomBytes(32).toString('hex');
      saveSpotifySession(sessionId, {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt: Date.now() + tokens.expiresIn * 1000,
        userDisplayName: profile.displayName,
        userId: profile.id,
        product: profile.product,
      });

      res.cookie(SPOTIFY_SESSION_COOKIE, sessionId, {
        ...SPOTIFY_SESSION_COOKIE_OPTS,
        maxAge: 7 * 24 * 60 * 60 * 1000,
      });
      recordAction('spotify', 'spotify_oauth_connected', { user: profile.displayName || profile.id || 'user' }, 'Spotify OAuth connected');
      res.type('html').send(renderOAuthCallbackHtml(true));
    } catch (err) {
      // Never return 502/503/504 from callback (AI Studio proxy intercepts them with warmup.html)
      res
        .status(500)
        .type('html')
        .send(renderOAuthCallbackHtml(false, (err as Error)?.message || 'Token exchange failed'));
    }
  });

  app.post('/api/auth/spotify/logout', (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    const ctx = getSpotifyCtxFromReq(req);
    deleteSpotifySession(ctx.sessionId);
    res.clearCookie(SPOTIFY_SESSION_COOKIE, SPOTIFY_SESSION_COOKIE_OPTS);
    recordAction('spotify', 'spotify_oauth_logout', {}, 'Spotify session disconnected');
    res.json({ ok: true });
  });

  app.get('/api/spotify/player', async (req, res) => {
    try {
      const ctx = getSpotifyCtxFromReq(req);
      const playback = await getPlaybackState(ctx);
      res.json({ playback });
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/play', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      const ctx = getSpotifyCtxFromReq(req);
      const { query, uri, contextUri, uris, deviceId, positionMs, type } = req.body ?? {};
      if (typeof query === 'string' && query.trim()) {
        const pref = type === 'artist' || type === 'album' || type === 'playlist' ? type : 'track';
        const out = await playBySearchQuery(ctx, query.trim(), pref, deviceId ? String(deviceId) : undefined);
        res.json(out);
        return;
      }
      const out = await playSpotify(ctx, {
        uri: uri ? String(uri) : undefined,
        contextUri: contextUri ? String(contextUri) : undefined,
        uris: Array.isArray(uris) ? uris.map(String) : undefined,
        deviceId: deviceId ? String(deviceId) : undefined,
        positionMs: typeof positionMs === 'number' ? positionMs : undefined,
      });
      res.json(out);
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/pause', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      res.json(await pauseSpotify(getSpotifyCtxFromReq(req), req.body?.deviceId ? String(req.body.deviceId) : undefined));
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/next', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      res.json(await nextTrack(getSpotifyCtxFromReq(req), req.body?.deviceId ? String(req.body.deviceId) : undefined));
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/previous', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      res.json(await previousTrack(getSpotifyCtxFromReq(req), req.body?.deviceId ? String(req.body.deviceId) : undefined));
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/seek', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      res.json(
        await seekSpotify(
          getSpotifyCtxFromReq(req),
          Number(req.body?.positionMs ?? 0),
          req.body?.deviceId ? String(req.body.deviceId) : undefined,
        ),
      );
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/volume', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      res.json(
        await setVolumeSpotify(
          getSpotifyCtxFromReq(req),
          Number(req.body?.volumePercent ?? 50),
          req.body?.deviceId ? String(req.body.deviceId) : undefined,
        ),
      );
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/shuffle', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      res.json(
        await setShuffleSpotify(
          getSpotifyCtxFromReq(req),
          Boolean(req.body?.state),
          req.body?.deviceId ? String(req.body.deviceId) : undefined,
        ),
      );
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/repeat', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      const mode = String(req.body?.state || 'off') as SpotifyRepeatMode;
      res.json(
        await setRepeatSpotify(
          getSpotifyCtxFromReq(req),
          mode,
          req.body?.deviceId ? String(req.body.deviceId) : undefined,
        ),
      );
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.get('/api/spotify/queue', async (req, res) => {
    try {
      res.json(await getQueueSpotify(getSpotifyCtxFromReq(req)));
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/queue', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      const uriOrQuery = String(req.body?.uri || req.body?.query || '').trim();
      if (!uriOrQuery) {
        res.status(400).json({ error: 'Track query or URI is required' });
        return;
      }
      res.json(
        await addToQueueSpotify(
          getSpotifyCtxFromReq(req),
          uriOrQuery,
          req.body?.deviceId ? String(req.body.deviceId) : undefined,
        ),
      );
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.get('/api/spotify/devices', async (req, res) => {
    try {
      res.json({ devices: await getDevicesSpotify(getSpotifyCtxFromReq(req)) });
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/transfer', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      res.json(
        await transferPlaybackSpotify(
          getSpotifyCtxFromReq(req),
          String(req.body?.deviceId || ''),
          req.body?.play !== false,
        ),
      );
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.get('/api/spotify/search', async (req, res) => {
    try {
      const q = String(req.query.q || '').trim();
      const limit = Number(req.query.limit || 10);
      res.json(await searchSpotify(getSpotifyCtxFromReq(req), q, ['track', 'artist', 'album', 'playlist'], limit));
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.get('/api/spotify/playlists', async (req, res) => {
    try {
      res.json({ playlists: await getUserPlaylists(getSpotifyCtxFromReq(req), Number(req.query.limit || 30)) });
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/playlists', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      const playlist = await createPlaylist(getSpotifyCtxFromReq(req), {
        name: String(req.body?.name || ''),
        description: req.body?.description ? String(req.body.description) : undefined,
        isPublic: Boolean(req.body?.isPublic),
      });
      res.json({ playlist });
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.post('/api/spotify/playlists/:id/tracks', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      const uris = Array.isArray(req.body?.uris) ? req.body.uris.map(String) : [];
      res.json(await addTracksToPlaylist(getSpotifyCtxFromReq(req), req.params.id, uris));
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.get('/api/spotify/library', async (req, res) => {
    try {
      const ctx = getSpotifyCtxFromReq(req);
      const limit = Number(req.query.limit || 25);
      res.json({ tracks: await getLikedTracks(ctx, limit) });
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.put('/api/spotify/library/tracks', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      const id = req.body?.trackId ? String(req.body.trackId) : undefined;
      res.json(await saveTrackToLibrary(getSpotifyCtxFromReq(req), id));
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.delete('/api/spotify/library/tracks', async (req, res) => {
    if (!enforceSpotifyMutationOrigin(req, res)) return;
    try {
      res.json(await removeTrackFromLibrary(getSpotifyCtxFromReq(req), String(req.body?.trackId || '')));
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  app.get('/api/spotify/history', async (req, res) => {
    try {
      const ctx = getSpotifyCtxFromReq(req);
      const timeRange =
        req.query.range === 'medium_term' || req.query.range === 'long_term'
          ? req.query.range
          : 'short_term';
      const [recent, topTracks, topArtists] = await Promise.all([
        getRecentlyPlayed(ctx, 15),
        getTopItems(ctx, 'tracks', timeRange, 10),
        getTopItems(ctx, 'artists', timeRange, 10),
      ]);
      res.json({
        recent,
        topTracks: topTracks.tracks ?? [],
        topArtists: topArtists.artists ?? [],
      });
    } catch (err) {
      sendSpotifyError(res, err);
    }
  });

  // ------------------------------------------------------------------ Autonomous Computer Use (Freefall-Parity)
  app.get('/api/computer/status', (_req, res) => {
    res.json({
      policy: computerEngine.getPolicy(),
      session: computerEngine.getSession(),
      lastObservation: computerEngine.getLastObservation(),
      tasks: computerEngine.listTasks(),
      notes: computerEngine.listAppNotes(),
      latencies: computerEngine.getLatencies(30),
      providers: getProviderCatalog(),
      observer: getScreenObserverStatus(),
      windowsCompanion: windowsCompanionBridge.getStatus(),
      mcp: {
        endpoint: '/api/computer/mcp',
        tokenConfigured: Boolean(process.env.EDITH_MCP_TOKEN?.trim()),
        loopbackOnly: process.env.EDITH_MCP_ALLOW_REMOTE !== 'true',
      },
    });
  });

  app.get('/api/computer/providers', (_req, res) => {
    res.json({ providers: getProviderCatalog() });
  });

  app.get('/api/computer/latencies', (req, res) => {
    const limit = Math.min(120, Math.max(1, Number(req.query.limit || 40)));
    res.json({ latencies: computerEngine.getLatencies(limit) });
  });

  app.put('/api/computer/policy', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const s = loadState();
    s.computerPolicy = sanitizeComputerPolicyPatch(s.computerPolicy, (req.body || {}) as Record<string, unknown>);
    saveState();
    windowsCompanionBridge.pushPolicySync(s.computerPolicy);
    res.json({ ok: true, policy: s.computerPolicy });
  });

  app.post('/api/computer/consent', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const s = loadState();
    const granted = Boolean(req.body?.granted);
    s.computerPolicy.hostedCaptureConsent = granted;
    s.computerPolicy.hostedConsentAt = granted ? Date.now() : null;
    s.computerPolicy.updatedAt = Date.now();
    saveState();
    recordAction('computer', 'privacy_consent', { granted }, granted ? 'Operator granted hosted screen-frame consent' : 'Operator revoked hosted screen-frame consent');
    res.json({ ok: true, policy: s.computerPolicy });
  });

  app.post('/api/computer/session/start', async (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const task = String(req.body?.task || '').trim();
    if (!task) {
      res.status(400).json({ error: 'task description is required' });
      return;
    }
    const mode = ['dry_run', 'background', 'drive', 'guide'].includes(String(req.body?.mode || ''))
      ? (String(req.body.mode) as ExecutionMode)
      : undefined;
    const adapter = ['browser', 'screen_observer', 'windows_companion'].includes(String(req.body?.adapter || ''))
      ? (String(req.body.adapter) as ComputerAdapterKind)
      : undefined;
    const startUrl = typeof req.body?.startUrl === 'string' && req.body.startUrl.trim() ? req.body.startUrl.trim() : undefined;
    try {
      const session = await computerEngine.startSession({ task, mode, adapter, startUrl });
      res.json({ ok: true, session });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/computer/session/pause', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    computerEngine.pauseSession(String(req.body?.reason || 'Paused by operator'));
    res.json({ ok: true, session: computerEngine.getSession() });
  });

  app.post('/api/computer/session/resume', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    computerEngine.resumeSession();
    res.json({ ok: true, session: computerEngine.getSession() });
  });

  app.post('/api/computer/session/interrupt', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    computerEngine.notifyUserInterrupt(String(req.body?.reason || 'Operator took control'));
    res.json({ ok: true, session: computerEngine.getSession() });
  });

  app.post('/api/computer/session/stop', async (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const out = await computerEngine.emergencyStop(String(req.body?.reason || 'Emergency Stop triggered'));
    res.json({ ok: true, released: out.released, session: computerEngine.getSession() });
  });

  app.post('/api/computer/observe', async (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    try {
      const adapter = ['browser', 'screen_observer', 'windows_companion'].includes(String(req.body?.adapter || ''))
        ? (String(req.body.adapter) as ComputerAdapterKind)
        : undefined;
      const obs = await computerEngine.observe({
        adapter,
        uploadedDataUrl: typeof req.body?.imageDataUrl === 'string' ? req.body.imageDataUrl : undefined,
        activeAppName: typeof req.body?.activeAppName === 'string' ? req.body.activeAppName : undefined,
        windowTitle: typeof req.body?.windowTitle === 'string' ? req.body.windowTitle : undefined,
        width: req.body?.width ? Number(req.body.width) : undefined,
        height: req.body?.height ? Number(req.body.height) : undefined,
        includeScreenshot: req.body?.includeScreenshot !== false,
      });
      res.json({ ok: true, observation: obs });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/computer/analyze-frame', async (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const imageDataUrl = String(req.body?.imageDataUrl || '');
    if (!imageDataUrl.startsWith('data:image/')) {
      res.status(400).json({ error: 'Valid base64 imageDataUrl required' });
      return;
    }
    try {
      const analysis = await analyzeScreenFrame({
        policy: computerEngine.getPolicy(),
        imageDataUrl,
        prompt: typeof req.body?.prompt === 'string' ? req.body.prompt : undefined,
      });
      res.json({ ok: true, analysis });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/computer/command', async (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const command = String(req.body?.command || req.body?.text || '').trim();
    if (!command) {
      res.status(400).json({ error: 'command string is required' });
      return;
    }
    try {
      const adapter = ['browser', 'screen_observer', 'windows_companion'].includes(String(req.body?.adapter || ''))
        ? (String(req.body.adapter) as ComputerAdapterKind)
        : undefined;
      const out = await computerEngine.runInstantOrCommand(command, adapter);
      res.json({ ok: out.handled, ...out, session: computerEngine.getSession(), lastObservation: computerEngine.getLastObservation() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/computer/action', async (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const raw = req.body && req.body.action && typeof req.body.action === 'object' ? req.body.action : req.body;
    try {
      const adapter = ['browser', 'screen_observer', 'windows_companion'].includes(String(req.body?.adapter || ''))
        ? (String(req.body.adapter) as ComputerAdapterKind)
        : undefined;
      const step = await computerEngine.executeSingleAction(raw, { adapter });
      res.json({ ok: true, step, session: computerEngine.getSession(), lastObservation: computerEngine.getLastObservation() });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/computer/tasks', (_req, res) => {
    res.json({ tasks: computerEngine.listTasks() });
  });

  app.post('/api/computer/tasks', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const desc = String(req.body?.description || '').trim();
    if (!desc) {
      res.status(400).json({ error: 'description is required' });
      return;
    }
    res.json({ ok: true, task: computerEngine.addTask(desc) });
  });

  app.post('/api/computer/tasks/:id/activate', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const task = computerEngine.activateTask(req.params.id);
    if (!task) { res.status(404).json({ error: 'Task not found' }); return; }
    res.json({ ok: true, task });
  });

  app.post('/api/computer/tasks/:id/done', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const task = computerEngine.completeTask(req.params.id, typeof req.body?.summary === 'string' ? req.body.summary : undefined);
    if (!task) { res.status(404).json({ error: 'Task not found' }); return; }
    res.json({ ok: true, task });
  });

  app.delete('/api/computer/tasks/:id', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    res.json({ ok: computerEngine.deleteTask(req.params.id) });
  });

  app.get('/api/computer/notes', (_req, res) => {
    res.json({ notes: computerEngine.listAppNotes() });
  });

  app.post('/api/computer/notes', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const appPattern = String(req.body?.appPattern || '').trim();
    const note = String(req.body?.note || '').trim();
    if (!appPattern || !note) {
      res.status(400).json({ error: 'appPattern and note are required' });
      return;
    }
    res.json({ ok: true, note: computerEngine.upsertAppNote({ id: req.body?.id, appPattern, note, enabled: req.body?.enabled }) });
  });

  app.delete('/api/computer/notes/:id', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    res.json({ ok: computerEngine.deleteAppNote(req.params.id) });
  });

  // Loopback-bound MCP JSON-RPC 2.0 endpoint
  app.post('/api/computer/mcp', async (req, res) => {
    const auth = verifyMcpAuth(req.headers.authorization, req.socket.remoteAddress || req.ip);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const response = await handleMcpJsonRpc(req.body || {});
    res.json(response);
  });

  // Windows Native Companion & Desktop App authenticated HTTP bridge
  app.get('/api/computer/companion/status', (_req, res) => {
    res.json(windowsCompanionBridge.getStatus());
  });

  app.post('/api/computer/companion/pair', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    const { token, createdAt } = windowsCompanionBridge.generatePairingToken();
    const proto = req.get('x-forwarded-proto') || req.protocol || 'http';
    const host = req.get('host') || `localhost:${PORT}`;
    const serverUrl = `${proto}://${host}`;
    res.json({
      ok: true,
      token,
      createdAt,
      serverUrl,
      launchCommand: `npm run desktop -- --server ${serverUrl} --token ${token}`,
    });
  });

  app.delete('/api/computer/companion/pair', (req, res) => {
    if (!enforceComputerMutationOrigin(req, res)) return;
    windowsCompanionBridge.revokePairingToken();
    res.json({ ok: true, status: windowsCompanionBridge.getStatus() });
  });

  app.post('/api/computer/companion/heartbeat', (req, res) => {
    if (!windowsCompanionBridge.verifyBearer(req.headers.authorization)) {
      res.status(401).json({ error: 'Invalid or missing companion Bearer secret' });
      return;
    }
    windowsCompanionBridge.recordHeartbeat(req.body || {}, computerEngine.getPolicy());
    res.json({ ok: true, commands: windowsCompanionBridge.pollCommands() });
  });

  app.post('/api/computer/companion/result', (req, res) => {
    if (!windowsCompanionBridge.verifyBearer(req.headers.authorization)) {
      res.status(401).json({ error: 'Invalid or missing companion Bearer secret' });
      return;
    }
    const commandId = String(req.body?.commandId || '');
    if (commandId && req.body?.result) {
      windowsCompanionBridge.handleCommandResult(commandId, req.body.result as ExecutionResult);
    }
    res.json({ ok: true });
  });

  process.on('exit', () => {
    void browserAdapter.close();
  });

  // ------------------------------------------------------------------ Vite / Static Serving
  const threeDir = path.resolve(process.cwd(), 'node_modules', 'three');
  if (fs.existsSync(threeDir)) {
    app.use('/sentinel-head/vendor/three', express.static(threeDir));
  }
  if (process.env.NODE_ENV !== 'production') {
    app.use('/sentinel-head', express.static(path.resolve(process.cwd(), 'public', 'sentinel-head')));
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);

  // ------------------------------------------------------------------ Real-Time Duplex Live Voice & Wispr-Flow Streaming STT WebSockets
  const wss = new WebSocketServer({ noServer: true });
  const sttWss = new WebSocketServer({ noServer: true });
  const companionWss = new WebSocketServer({ noServer: true });
  const computerLiveWss = new WebSocketServer({ noServer: true });

  attachComputerLiveServer(computerLiveWss, getAudioAiClient, {
    functionTools: EDITH_FUNCTION_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: (t.parameters || {}) as Record<string, unknown>,
    })),
    executeToolCall: async (name, args, req) => {
      const liveCookies = parseCookieHeader(req.headers.cookie);
      return executeToolCall(name, args, 'hud', {
        sessionId: liveCookies[SPOTIFY_SESSION_COOKIE],
      });
    },
    getSystemContext: () => {
      const s = loadState();
      const customAppsSummary = s.apps
        .filter((a) => a.enabled && a.kind !== 'builtin')
        .map((a) => `${a.name} (id=${a.id}, kind=${a.kind}): ${a.description}`);
      return buildSystemInstruction({
        channel: 'hud',
        callMe: 'sir',
        replyStyle: 'short',
        lang: 'en-US',
        memoryFacts: s.memories.slice(0, 8).map((m) => m.text),
        customAppsSummary,
        includeLegacyComputerTools: false,
      });
    },
    handleDirectSpotify: async (text, req, callMeArg) => {
      const intent = parseSpotifyVoiceIntent(text);
      if (!intent) return { handled: false };
      const liveCookies = parseCookieHeader(req.headers.cookie);
      const spotifyCtx: SpotifyAuthContext = { sessionId: liveCookies[SPOTIFY_SESSION_COOKIE] };
      const spStatus = await getSpotifyStatus(spotifyCtx);
      if (!spStatus.connected) return { handled: false };
      try {
        const spOut = await executeSpotifyVoiceIntent(intent, spotifyCtx, callMeArg);
        recordAction('hud', spOut.toolName, { intent, direct: true }, spOut.reply);
        return {
          handled: true,
          toolName: spOut.toolName,
          reply: spOut.reply,
          ok: true,
          isOpenQuery: intent.action === 'play_query' || intent.action === 'queue_query',
        };
      } catch (err) {
        const errMsg = (err as Error)?.message || 'Spotify command failed.';
        recordAction('hud', 'spotify_control', { intent, direct: true }, errMsg);
        return {
          handled: true,
          toolName: 'spotify_control',
          reply: errMsg,
          ok: false,
          isOpenQuery: intent.action === 'play_query' || intent.action === 'queue_query',
        };
      }
    },
  });

  httpServer.on('upgrade', (request, socket, head) => {
    const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (reqUrl.pathname === '/api/edith/live') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else if (reqUrl.pathname === '/api/edith/stt-live') {
      sttWss.handleUpgrade(request, socket, head, (ws) => {
        sttWss.emit('connection', ws, request);
      });
    } else if (reqUrl.pathname === '/api/computer/live') {
      const origin = request.headers.origin;
      if (origin && !isAllowedRequestOrigin(origin)) {
        try {
          const parsed = new URL(origin);
          if (!request.headers.host || parsed.host !== request.headers.host) {
            socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
            socket.destroy();
            return;
          }
        } catch {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
      }
      computerLiveWss.handleUpgrade(request, socket, head, (ws) => {
        computerLiveWss.emit('connection', ws, request);
      });
    } else if (reqUrl.pathname === '/api/computer/companion/ws') {
      if (!windowsCompanionBridge.verifyBearer(request.headers.authorization)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
      companionWss.handleUpgrade(request, socket, head, (ws) => {
        companionWss.emit('connection', ws, request);
      });
    }
  });

  companionWss.on('connection', (ws) => {
    const detach = windowsCompanionBridge.attachWebSocket((json) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(json);
    });
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw)) as { type?: string; commandId?: string; result?: ExecutionResult; payload?: Record<string, unknown> };
        if (msg.type === 'heartbeat' && msg.payload) {
          windowsCompanionBridge.recordHeartbeat(msg.payload, computerEngine.getPolicy());
        } else if (msg.type === 'result' && msg.commandId && msg.result) {
          windowsCompanionBridge.handleCommandResult(msg.commandId, msg.result);
        } else if (msg.type === 'emergency_stop') {
          void computerEngine.emergencyStop('Double-Esc from Windows Native Companion');
        } else if (msg.type === 'user_interrupt') {
          computerEngine.notifyUserInterrupt('Pointer/key takeover reported by Windows Companion');
        }
      } catch {
        // ignore malformed packet
      }
    });
    ws.on('close', detach);
  });

  sttWss.on('connection', async (clientWs, req) => {
    const audioAi = getAudioAiClient();
    if (!audioAi) {
      clientWs.send(JSON.stringify({ type: 'error', message: 'GEMINI_API_KEY not configured for Live STT' }));
      clientWs.close();
      return;
    }

    const reqUrl = new URL(req.url || '/api/edith/stt-live', `http://${req.headers.host || 'localhost'}`);
    const lang = (reqUrl.searchParams.get('lang') || 'en-US').trim();
    const callMe = reqUrl.searchParams.get('callMe') || 'sir';
    const pauseMs = Math.max(240, Math.min(1200, Number(reqUrl.searchParams.get('pauseMs') || 340)));

    const s = loadState();
    const appNames = s.apps.filter((a) => a.enabled).map((a) => a.name);

    const safeSend = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    let closed = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let session: any = null;
    const earlyAudioQueue: Array<{ data: string; mimeType: string }> = [];
    const silentFrameB64 = Buffer.alloc(1280).toString('base64');

    try {
      session = await audioAi.live.connect({
        model: 'gemini-3.5-transcribe-live',
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes: lang ? [lang] : [],
          },
          realtimeInputConfig: {
            automaticActivityDetection: {
              startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
              endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
              prefixPaddingMs: 100,
              silenceDurationMs: pauseMs,
            },
          },
        },
        callbacks: {
          onmessage: (msg: LiveServerMessage) => {
            if (closed) return;
            const sc = msg.serverContent;
            if (sc?.interimInputTranscription?.text) {
              const interim = normalizeTranscript(sc.interimInputTranscription.text, { appNames, callMe });
              if (interim) safeSend({ type: 'interim', text: interim });
            }
            if (sc?.inputTranscription?.text) {
              const finalClean = redactSecrets(
                normalizeTranscript(sc.inputTranscription.text, { appNames, callMe }),
              ).redacted.trim();
              if (finalClean) safeSend({ type: 'final', text: finalClean });
            }
          },
          onerror: (err) => {
            safeSend({ type: 'error', message: err?.message || 'Live STT error' });
          },
          onclose: () => {
            if (!closed) {
              closed = true;
              safeSend({ type: 'closed' });
              if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
            }
          },
        },
      });

      while (earlyAudioQueue.length > 0 && !closed) {
        const frame = earlyAudioQueue.shift()!;
        session.sendRealtimeInput({
          audio: { data: frame.data, mimeType: frame.mimeType },
        });
      }

      safeSend({ type: 'ready' });
    } catch (err) {
      safeSend({ type: 'error', message: (err as Error)?.message || 'Unable to connect Wispr-Flow Live STT' });
      clientWs.close();
      return;
    }

    clientWs.on('message', (raw) => {
      if (closed) return;
      try {
        const msg = JSON.parse(raw.toString()) as { type?: string; data?: string; mimeType?: string };
        if (msg.type === 'audio' && msg.data) {
          const mimeType = msg.mimeType || 'audio/pcm;rate=16000';
          if (!session) {
            if (earlyAudioQueue.length < 36) earlyAudioQueue.push({ data: msg.data, mimeType });
            return;
          }
          session.sendRealtimeInput({
            audio: { data: msg.data, mimeType },
          });
        } else if (msg.type === 'flush' && session) {
          for (let i = 0; i < 12; i++) {
            session.sendRealtimeInput({
              audio: { data: silentFrameB64, mimeType: 'audio/pcm;rate=16000' },
            });
          }
        }
      } catch {
        // ignore malformed frames
      }
    });

    clientWs.on('close', () => {
      closed = true;
      earlyAudioQueue.length = 0;
      try {
        session?.close();
      } catch {
        // ignore
      }
      session = null;
    });
  });

  wss.on('connection', async (clientWs, req) => {
    const audioAi = getAudioAiClient();
    if (!audioAi) {
      clientWs.send(JSON.stringify({ type: 'error', message: 'GEMINI_API_KEY not configured for Live Voice' }));
      clientWs.close();
      return;
    }

    const reqUrl = new URL(req.url || '/api/edith/live', `http://${req.headers.host || 'localhost'}`);
    const voiceParam = reqUrl.searchParams.get('voice') || 'Kore';
    const validVoice = ['Puck', 'Charon', 'Kore', 'Fenrir', 'Zephyr'].includes(voiceParam) ? voiceParam : 'Kore';
    const callMe = reqUrl.searchParams.get('callMe') || 'sir';
    const replyStyle = reqUrl.searchParams.get('replyStyle') || 'short';
    const lang = reqUrl.searchParams.get('lang') || 'en-US';

    const s = loadState();
    const customAppsSummary = s.apps
      .filter((a) => a.enabled && a.kind !== 'builtin')
      .map((a) => `${a.name} (id=${a.id}, kind=${a.kind}): ${a.description}`);

    const systemInstruction = buildSystemInstruction({
      channel: 'hud',
      callMe,
      replyStyle,
      lang,
      memoryFacts: s.memories.slice(0, 8).map((m) => m.text),
      customAppsSummary,
    });

    const functionDeclarations = EDITH_FUNCTION_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      parametersJsonSchema: t.parameters,
    }));

    const safeSend = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    let closed = false;
    let pendingTools = 0;
    let awaitingToolReply = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let session: any = null;

    try {
      session = await audioAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: validVoice } },
          },
          realtimeInputConfig: {
            automaticActivityDetection: {
              startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
              endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
              prefixPaddingMs: 100,
              silenceDurationMs: 260,
            },
          },
          tools: [{ functionDeclarations }],
          systemInstruction,
        },
        callbacks: {
          onmessage: (msg: LiveServerMessage) => {
            if (closed) return;
            const sc = msg.serverContent;
            if (sc?.inputTranscription?.text) {
              safeSend({ type: 'input_transcript', text: sc.inputTranscription.text });
            }
            if (sc?.outputTranscription?.text) {
              awaitingToolReply = false;
              safeSend({ type: 'output_transcript', text: sc.outputTranscription.text });
            }
            if (sc?.interrupted) {
              pendingTools = 0;
              awaitingToolReply = false;
              safeSend({ type: 'interrupted' });
            }
            for (const part of sc?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                awaitingToolReply = false;
                safeSend({ type: 'audio', data: part.inlineData.data });
              }
            }
            const calls = msg.toolCall?.functionCalls;
            if (calls && calls.length > 0 && session) {
              pendingTools++;
              awaitingToolReply = true;
              void (async () => {
                try {
                  const functionResponses = [];
                  for (const call of calls) {
                    const toolName = call.name || '';
                    safeSend({ type: 'tool', name: toolName, phase: 'start' });
                    const liveCookies = parseCookieHeader(req.headers.cookie);
                    const execRes = await executeToolCall(
                      toolName,
                      (call.args as Record<string, unknown>) ?? {},
                      'hud',
                      { sessionId: liveCookies[SPOTIFY_SESSION_COOKIE] },
                    );
                    if (execRes.pendingApproval) {
                      safeSend({
                        type: 'approval',
                        id: execRes.pendingApproval.id,
                        description: execRes.pendingApproval.description,
                      });
                    }
                    safeSend({ type: 'tool', name: toolName, phase: 'end' });
                    const normalizedOutput =
                      execRes.output && typeof execRes.output === 'object' && !Array.isArray(execRes.output)
                        ? (execRes.output as Record<string, unknown>)
                        : { output: execRes.output };
                    functionResponses.push({
                      id: call.id,
                      name: toolName,
                      response: { output: normalizedOutput },
                    });
                  }
                  if (!closed && session) {
                    session.sendToolResponse({ functionResponses });
                  }
                } finally {
                  pendingTools = Math.max(0, pendingTools - 1);
                }
              })();
              return;
            }
            if (sc?.turnComplete && pendingTools === 0 && !awaitingToolReply) {
              safeSend({ type: 'turn_complete' });
            }
          },
          onerror: (err) => {
            safeSend({ type: 'error', message: err?.message || 'Live session error' });
          },
          onclose: () => {
            if (!closed) {
              closed = true;
              safeSend({ type: 'closed' });
              if (clientWs.readyState === WebSocket.OPEN) clientWs.close();
            }
          },
        },
      });

      safeSend({ type: 'ready' });
    } catch (err) {
      safeSend({ type: 'error', message: (err as Error)?.message || 'Unable to connect Live Voice' });
      clientWs.close();
      return;
    }

    clientWs.on('message', (raw) => {
      if (closed || !session) return;
      try {
        const msg = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          mimeType?: string;
          text?: string;
        };
        if (msg.type === 'audio' && msg.data) {
          session.sendRealtimeInput({
            audio: { data: msg.data, mimeType: msg.mimeType || 'audio/pcm;rate=16000' },
          });
        } else if (msg.type === 'video' && msg.data) {
          session.sendRealtimeInput({
            video: { data: msg.data, mimeType: msg.mimeType || 'image/jpeg' },
          });
        } else if (msg.type === 'text' && msg.text) {
          const textCmd = msg.text.trim();
          const directIntent = parseSpotifyVoiceIntent(textCmd);
          if (directIntent) {
            const liveCookies = parseCookieHeader(req.headers.cookie);
            const spotifyCtx: SpotifyAuthContext = { sessionId: liveCookies[SPOTIFY_SESSION_COOKIE] };
            void (async () => {
              try {
                const spStatus = await getSpotifyStatus(spotifyCtx);
                if (spStatus.connected) {
                  safeSend({ type: 'tool', name: 'spotify_control', phase: 'start' });
                  const spOut = await executeSpotifyVoiceIntent(directIntent, spotifyCtx, callMe);
                  recordAction('hud', spOut.toolName, { intent: directIntent, direct: true }, spOut.reply);
                  safeSend({ type: 'tool', name: spOut.toolName, phase: 'end', result: spOut.reply });
                  safeSend({ type: 'output_transcript', text: spOut.reply });
                  safeSend({ type: 'turn_complete' });
                  return;
                }
              } catch (err) {
                const errMsg = (err as Error)?.message || 'Spotify command failed.';
                safeSend({ type: 'tool', name: 'spotify_control', phase: 'end', result: errMsg });
                safeSend({ type: 'output_transcript', text: errMsg });
                safeSend({ type: 'turn_complete' });
                return;
              }
              if (!closed && session) {
                session.sendClientContent({
                  turns: [{ role: 'user', parts: [{ text: textCmd }] }],
                  turnComplete: true,
                });
              }
            })();
            return;
          }
          session.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: textCmd }] }],
            turnComplete: true,
          });
        }
      } catch {
        // ignore malformed frames
      }
    });

    clientWs.on('close', () => {
      closed = true;
      try {
        session?.close();
      } catch {
        // ignore
      }
      session = null;
    });
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`E.D.I.T.H. server running at http://localhost:${PORT}`);
    void startSlackSocketMode();
  });
}

startServer();
