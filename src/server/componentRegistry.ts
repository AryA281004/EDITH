/**
 * ComponentRegistry & Ollama Local/Gateway Engine Discovery (OpenUltron core/registry.py parity).
 */

import { validateOllamaEndpoint } from '../lib/openUltronCore';
import { ALL_MODELS } from '../lib/providers';
import { loadState } from './db';
import { eventBus } from './eventBus';
import { hasNvidiaKey } from './nvidia';
import { getSlackSocketStatus, hasSlackAppToken, hasSlackBotToken } from './slack';

export interface RegistryComponent {
  id: string;
  category: 'engine' | 'channel' | 'storage' | 'safety' | 'platform';
  name: string;
  status: 'online' | 'standby' | 'unconfigured';
  detail: string;
}

let configuredOllamaUrl = process.env.OLLAMA_BASE_URL?.trim() || 'http://127.0.0.1:11434';
let lastDiscoveredOllamaModels: string[] = [];

export function getOllamaConfig(): { baseUrl: string; models: string[] } {
  return { baseUrl: configuredOllamaUrl, models: lastDiscoveredOllamaModels };
}

export async function discoverOllamaModels(customUrl?: string): Promise<{
  reachable: boolean;
  baseUrl: string;
  models: string[];
  error?: string;
}> {
  const target = customUrl ? customUrl.trim() : configuredOllamaUrl;
  const check = validateOllamaEndpoint(target);
  if (!check.valid || !check.normalized) {
    return { reachable: false, baseUrl: target, models: [], error: check.reason };
  }
  configuredOllamaUrl = check.normalized;

  try {
    const res = await fetch(`${configuredOllamaUrl}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      return { reachable: false, baseUrl: configuredOllamaUrl, models: [], error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as { models?: Array<{ name?: string; model?: string }> };
    const names = (json.models ?? []).map((m) => m.name || m.model || '').filter(Boolean);
    lastDiscoveredOllamaModels = names;
    eventBus.publish('telemetry_record', { component: 'ollama_engine', models: names.length }, 'registry');
    return { reachable: true, baseUrl: configuredOllamaUrl, models: names };
  } catch (err) {
    return {
      reachable: false,
      baseUrl: configuredOllamaUrl,
      models: [],
      error: (err as Error).message || 'Ollama daemon unreachable',
    };
  }
}

export function getComponentRegistrySnapshot(telegramConfigured: boolean): RegistryComponent[] {
  const hasNvidia = hasNvidiaKey();
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const slackSocket = getSlackSocketStatus();
  const s = loadState();

  return [
    {
      id: 'engine-nvidia',
      category: 'engine',
      name: 'NVIDIA NIM & SystemOne Engine',
      status: hasNvidia ? 'online' : 'unconfigured',
      detail: hasNvidia ? 'Nemotron 3.5 Lightning / Bolt / Decision-8B active' : 'Set NVIDIA_API_KEY in Secrets',
    },
    {
      id: 'engine-gemini',
      category: 'engine',
      name: 'Google Gemini Interactions Engine',
      status: hasGemini ? 'online' : 'unconfigured',
      detail: hasGemini ? 'Gemini 3.5 Flash Lite, 3.5 Transcribe STT, 3.8 TTS' : 'Set GEMINI_API_KEY in Secrets',
    },
    {
      id: 'engine-ollama',
      category: 'engine',
      name: 'Ollama Local / Gateway Engine',
      status: lastDiscoveredOllamaModels.length > 0 ? 'online' : 'standby',
      detail:
        lastDiscoveredOllamaModels.length > 0
          ? `${configuredOllamaUrl} (${lastDiscoveredOllamaModels.length} models)`
          : `${configuredOllamaUrl} (run discovery in Settings)`,
    },
    {
      id: 'channel-hud',
      category: 'channel',
      name: 'Neural Voice HUD & Sentinel 3D',
      status: 'online',
      detail: '16kHz Pinpoint STT + Orb Standby / Sentinel 3D Awaken',
    },
    {
      id: 'channel-slack',
      category: 'channel',
      name: 'Slack Socket Mode Bot',
      status: slackSocket.state === 'connected' ? 'online' : hasSlackBotToken() && hasSlackAppToken() ? 'standby' : 'unconfigured',
      detail: slackSocket.state === 'connected' ? 'Outbound WebSocket live' : 'Add SLACK_BOT_TOKEN + SLACK_APP_TOKEN',
    },
    {
      id: 'channel-telegram',
      category: 'channel',
      name: 'Telegram Bot Channel',
      status: telegramConfigured ? 'online' : 'unconfigured',
      detail: telegramConfigured ? 'Bot API & Webhook / Simulator armed' : 'Add TELEGRAM_BOT_TOKEN in Secrets',
    },
    {
      id: 'storage-knowledge',
      category: 'storage',
      name: 'Knowledge Store & Sync Engine',
      status: 'online',
      detail: 'Chunked retrieval index + Web/GitHub/RSS/File connectors',
    },
    {
      id: 'safety-gate',
      category: 'safety',
      name: 'Secret Redactor & Approval Gate',
      status: 'online',
      detail: `${s.approvals.filter((a) => a.status === 'pending').length} pending approvals · ${ALL_MODELS.length} cloud models cataloged`,
    },
    {
      id: 'platform-bus',
      category: 'platform',
      name: 'Pub/Sub EventBus & Telemetry Wrapper',
      status: 'online',
      detail: `${eventBus.count()} buffered events · SSE stream active`,
    },
  ];
}
