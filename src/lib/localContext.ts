export interface EdithCapability {
  id: string;
  title: string;
  category: 'voice' | 'intel' | 'workspace' | 'safety';
  summary: string;
  samplePrompt: string;
  route: string;
}

export interface LocalWeatherSnapshot {
  location: string;
  country?: string;
  latitude?: number;
  longitude?: number;
  timezone?: string;
  temperatureC?: number;
  feelsLikeC?: number;
  humidityPct?: number;
  windKmh?: number;
  condition?: string;
  todayHighC?: number;
  todayLowC?: number;
  source: 'gps' | 'city' | 'ip' | 'unavailable';
  updatedAt: number;
}

export const EDITH_CAPABILITIES: EdithCapability[] = [
  {
    id: 'cap-voice-awaken',
    title: 'Orb & Sentinel Awaken HUD',
    category: 'voice',
    summary: 'Pinpoint 16kHz voice recognition, instant <50ms speech replies, barge-in interruption, and Three.js Sentinel Awaken mode.',
    samplePrompt: 'Hey E.D.I.T.H., run a quick diagnostic and brief me on today.',
    route: '/',
  },
  {
    id: 'cap-vision',
    title: 'Live Camera & Image Vision',
    category: 'intel',
    summary: 'Inspect webcam frames, screenshots, code errors, or hardware via multimodal vision analysis.',
    samplePrompt: 'Inspect the attached frame and explain any anomalies.',
    route: '/',
  },
  {
    id: 'cap-local-wx',
    title: 'Real-Time Local Weather & Web',
    category: 'intel',
    summary: 'Fetch live forecasts, webpage summaries, Wikipedia knowledge, GitHub repo telemetry, and crypto/FX markets.',
    samplePrompt: 'Check the live weather near me and current Bitcoin price.',
    route: '/chat',
  },
  {
    id: 'cap-apps',
    title: 'Custom Apps & Web Launchers',
    category: 'workspace',
    summary: 'Execute webhooks, launch external apps with search queries, or trigger custom operational tools on command.',
    samplePrompt: 'Show my installed apps and open GitHub trending.',
    route: '/apps',
  },
  {
    id: 'cap-memory',
    title: 'Memory Vault, Reminders & Calendar',
    category: 'workspace',
    summary: 'Save permanent operator preferences, schedule timed voice alerts, and manage tactical briefings.',
    samplePrompt: 'Remember that my primary project uses TypeScript and set a reminder in 20 minutes.',
    route: '/chat',
  },
  {
    id: 'cap-safety',
    title: 'SystemOne Approval & Security Recon',
    category: 'safety',
    summary: 'Redacts secrets locally, evaluates risky actions via NVIDIA SystemOne, and gates emails or HTTP posture scans.',
    samplePrompt: 'Run a security posture check on example.com.',
    route: '/logs',
  },
  {
    id: 'cap-slack',
    title: 'Slack Socket Mode & Telegram',
    category: 'workspace',
    summary: 'Respond to channel mentions, DMs, and slash commands from Slack Socket Mode or Telegram Bot API.',
    samplePrompt: 'Summarize workspace health and post to Slack.',
    route: '/slack',
  },
  {
    id: 'cap-agents',
    title: 'Autonomous Agents, Skills & Workflows',
    category: 'workspace',
    summary: 'Deploy OpenUltron managed agents, execute reusable Skills, and run multi-stage DAG workflows.',
    samplePrompt: 'Search indexed knowledge sources and brief me on our architecture.',
    route: '/agents',
  },
  {
    id: 'cap-knowledge',
    title: 'Data Sources & Knowledge Store',
    category: 'intel',
    summary: 'Sync webpages, GitHub repos, RSS feeds, and documents into chunked storage for instant RAG retrieval.',
    samplePrompt: 'Search my indexed knowledge sources for safety and architecture details.',
    route: '/data-sources',
  },
];

export function computeSystemHealthScore(metrics: {
  cpuPct: number;
  ramPct: number;
  diskFreePct: number;
  hasAiLink: boolean;
}): number {
  const cpuHeadroom = Math.max(0, Math.min(100, 100 - metrics.cpuPct));
  const ramHeadroom = Math.max(0, Math.min(100, 100 - metrics.ramPct));
  const diskHeadroom = Math.max(0, Math.min(100, metrics.diskFreePct));
  const aiScore = metrics.hasAiLink ? 100 : 25;
  return Math.round(cpuHeadroom * 0.25 + ramHeadroom * 0.35 + diskHeadroom * 0.15 + aiScore * 0.25);
}

export function computeBrainSpeedScore(lastReplyMs: number): number {
  if (!lastReplyMs || lastReplyMs <= 0) return 96;
  if (lastReplyMs <= 350) return 98;
  if (lastReplyMs <= 900) return 90;
  if (lastReplyMs <= 1800) return 78;
  if (lastReplyMs <= 3500) return 62;
  return 45;
}
