import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Hash,
  Play,
  Radio,
  RefreshCw,
  Send,
  Terminal,
  Wrench,
} from 'lucide-react';
import { toast } from 'sonner';

interface SlackEventRecord {
  id: string;
  ts: number;
  kind: 'mention' | 'dm' | 'slash' | 'simulated';
  user: string;
  channel: string;
  prompt: string;
  reply: string;
  toolsUsed: string[];
  postedToSlack: boolean;
  durationMs: number;
}

interface SlackSocketStatus {
  enabled: boolean;
  state: 'disconnected' | 'connecting' | 'connected' | 'error';
  lastError?: string;
  connectedAt?: number;
}

interface SlackStatusResponse {
  hasBotToken: boolean;
  hasAppToken: boolean;
  hasAiBrain: boolean;
  socketStatus: SlackSocketStatus;
  manifestYaml: string;
  events: SlackEventRecord[];
}

interface TelegramEventRecord {
  id: string;
  ts: number;
  chatId: string;
  username: string;
  kind: 'webhook' | 'simulated' | 'outbound';
  text: string;
  reply: string;
  sentToTelegram: boolean;
  durationMs: number;
}

interface TelegramStatusResponse {
  configured: boolean;
  botProfile?: { username?: string; firstName?: string; verifiedAt?: number; lastError?: string };
  events: TelegramEventRecord[];
}

const SLACK_STARTERS = [
  'Check live weather in Tokyo and Bitcoin price in USD',
  'Inspect github.com/facebook/react stars and open issues',
  'Remind me in 20 minutes to review Slack bot deployment',
];

export function SlackBotPage() {
  const [channelTab, setChannelTab] = useState<'slack' | 'telegram'>('slack');
  const [status, setStatus] = useState<SlackStatusResponse | null>(null);
  const [cmdText, setCmdText] = useState('');
  const [channelId, setChannelId] = useState('#edith-ops');
  const [postLive, setPostLive] = useState(false);
  const [running, setRunning] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [lastResult, setLastResult] = useState<SlackEventRecord | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [showManifest, setShowManifest] = useState(true);

  const [tgStatus, setTgStatus] = useState<TelegramStatusResponse | null>(null);
  const [tgText, setTgText] = useState('');
  const [tgChatId, setTgChatId] = useState('tg-operator');
  const [tgSendLive, setTgSendLive] = useState(false);
  const [tgRunning, setTgRunning] = useState(false);
  const [tgLastResult, setTgLastResult] = useState<TelegramEventRecord | null>(null);

  const loadStatus = async () => {
    try {
      const [r, tg] = await Promise.all([fetch('/api/slack/status'), fetch('/api/telegram/status')]);
      if (r.ok) {
        const d = (await r.json()) as SlackStatusResponse;
        setStatus(d);
      }
      if (tg.ok) {
        setTgStatus((await tg.json()) as TelegramStatusResponse);
      }
    } catch {
      // ignore transient poll error
    }
  };

  useEffect(() => {
    void loadStatus();
  }, []);

  const verifyTelegram = async () => {
    const r = await fetch('/api/telegram/verify', { method: 'POST' });
    const d = (await r.json()) as { ok?: boolean; username?: string; error?: string };
    if (d.ok) {
      toast.success(`Telegram verified: @${d.username}`);
    } else {
      toast.error(d.error || 'Telegram check failed');
    }
    await loadStatus();
  };

  const runTelegramCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tgText.trim() || tgRunning) return;
    setTgRunning(true);
    try {
      const r = await fetch('/api/telegram/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: tgText.trim(),
          chatId: tgChatId.trim() || 'tg-operator',
          sendLive: tgSendLive && Boolean(tgStatus?.configured),
        }),
      });
      const d = (await r.json()) as { ok?: boolean; event?: TelegramEventRecord; error?: string };
      if (!r.ok || !d.event) {
        toast.error(d.error || 'Telegram simulation failed');
        return;
      }
      setTgLastResult(d.event);
      setTgText('');
      toast.success(`Telegram channel executed (${d.event.durationMs}ms)`);
      await loadStatus();
    } finally {
      setTgRunning(false);
    }
  };

  const copyValue = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedKey(key);
      toast.success('Copied to clipboard');
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      toast.error('Clipboard permission unavailable');
    }
  };

  const reconnectSocket = async () => {
    if (reconnecting) return;
    setReconnecting(true);
    try {
      const r = await fetch('/api/slack/reconnect', { method: 'POST' });
      if (r.ok) {
        await loadStatus();
        toast.success('Socket Mode connection refreshed');
      } else {
        toast.error('Failed to refresh Socket Mode');
      }
    } finally {
      setReconnecting(false);
    }
  };

  const runSlackCommand = async (overrideText?: string) => {
    const prompt = (overrideText ?? cmdText).trim();
    if (!prompt || running) return;
    setRunning(true);
    try {
      const r = await fetch('/api/slack/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: prompt,
          channel: channelId.trim() || '#edith-ops',
          postLiveToSlack: postLive && Boolean(status?.hasBotToken),
        }),
      });
      const d = (await r.json()) as { ok?: boolean; event?: SlackEventRecord; error?: string };
      if (!r.ok || !d.event) {
        toast.error(d.error || 'Slack command execution failed');
        return;
      }
      setLastResult(d.event);
      if (!overrideText) setCmdText('');
      toast.success(
        d.event.postedToSlack
          ? `Executed & posted to Slack (${d.event.durationMs}ms)`
          : `Slack command executed (${d.event.durationMs}ms)`,
      );
      await loadStatus();
    } finally {
      setRunning(false);
    }
  };

  const socketConnected = status?.socketStatus?.state === 'connected';
  const socketError = status?.socketStatus?.state === 'error';
  const liveReady = Boolean(status?.hasBotToken && status?.hasAppToken && status?.hasAiBrain);

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight">Messaging Channels</h2>
          <p className="text-sm" style={{ color: 'var(--color-text-secondary)' }}>
            Trigger E.D.I.T.H. &amp; Autonomous Agents remotely from Slack (Socket Mode) or Telegram Bot API.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {channelTab === 'slack' && status?.hasAppToken && (
            <button
              type="button"
              onClick={() => void reconnectSocket()}
              disabled={reconnecting}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium border cursor-pointer disabled:opacity-50 whitespace-nowrap"
              style={{ borderColor: 'var(--color-accent)', color: 'var(--color-accent)' }}
            >
              <Radio size={14} />
              <span>{reconnecting ? 'Connecting…' : 'Reconnect Socket'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadStatus()}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium border cursor-pointer whitespace-nowrap"
            style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
          >
            <RefreshCw size={14} />
            <span>Refresh Status</span>
          </button>
        </div>
      </div>

      {/* Channel Switcher */}
      <div className="flex items-center gap-2 border-b pb-3" style={{ borderColor: 'var(--color-border)' }}>
        <button
          type="button"
          onClick={() => setChannelTab('slack')}
          className="px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
          style={{
            borderColor: channelTab === 'slack' ? 'var(--color-accent)' : 'var(--color-border)',
            background: channelTab === 'slack' ? 'var(--color-accent-subtle)' : 'var(--color-surface)',
            color: channelTab === 'slack' ? 'var(--color-accent)' : 'var(--color-text-secondary)',
          }}
        >
          Slack Socket Mode
        </button>
        <button
          type="button"
          onClick={() => setChannelTab('telegram')}
          className="px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer"
          style={{
            borderColor: channelTab === 'telegram' ? 'var(--color-accent)' : 'var(--color-border)',
            background: channelTab === 'telegram' ? 'var(--color-accent-subtle)' : 'var(--color-surface)',
            color: channelTab === 'telegram' ? 'var(--color-accent)' : 'var(--color-text-secondary)',
          }}
        >
          Telegram Bot Channel
        </button>
      </div>

      {channelTab === 'slack' ? (
        <>

      {/* 3 Core Readiness Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="hud-panel p-4 flex items-start gap-3">
          {status?.hasBotToken ? (
            <CheckCircle2 size={18} className="text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle size={18} className="text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0">
            <div className="text-xs font-semibold">Slack Bot Token</div>
            <div className="text-xs hud-mono mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
              {status?.hasBotToken ? 'SLACK_BOT_TOKEN ready' : 'Add SLACK_BOT_TOKEN (xoxb-)'}
            </div>
          </div>
        </div>

        <div className="hud-panel p-4 flex items-start gap-3">
          {socketConnected ? (
            <Radio size={18} className="text-emerald-400 shrink-0 mt-0.5" />
          ) : socketError ? (
            <AlertTriangle size={18} className="text-rose-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle size={18} className="text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0">
            <div className="text-xs font-semibold">Socket Mode Link</div>
            <div className="text-xs hud-mono mt-0.5 break-words" style={{ color: 'var(--color-text-secondary)' }}>
              {!status?.hasAppToken
                ? 'Add SLACK_APP_TOKEN (xapp-)'
                : socketConnected
                  ? 'Connected outbound'
                  : socketError
                    ? status.socketStatus.lastError || 'Connection error'
                    : status.socketStatus.state === 'connecting'
                      ? 'Connecting outbound…'
                      : 'Standby'}
            </div>
          </div>
        </div>

        <div className="hud-panel p-4 flex items-start gap-3">
          <Terminal size={18} style={{ color: liveReady ? 'var(--color-success)' : 'var(--color-accent)' }} className="shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="text-xs font-semibold">Autonomous Tool Engine</div>
            <div className="text-xs hud-mono mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
              {status?.hasAiBrain ? 'Brain + armed apps ready' : 'AI provider key required'}
            </div>
          </div>
        </div>
      </div>

      {/* Live Test Simulator */}
      <section className="hud-panel p-5 space-y-4">
        <div>
          <h3 className="font-display font-semibold text-base">Test Slack Bot Command</h3>
          <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
            Simulate a Slack <code className="hud-mono">@EDITH</code> mention or <code className="hud-mono">/edith</code> command, or post directly to a channel.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {SLACK_STARTERS.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => void runSlackCommand(preset)}
              disabled={running}
              className="px-3 py-1.5 rounded-lg text-xs border cursor-pointer hover:border-cyan-400/60 disabled:opacity-50"
              style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
            >
              /edith {preset}
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSlackCommand();
          }}
          className="grid grid-cols-1 md:grid-cols-12 gap-3"
        >
          <div className="md:col-span-7 flex items-center gap-2 px-3 py-2 rounded-xl border" style={{ borderColor: 'var(--color-border)' }}>
            <Hash size={15} style={{ color: 'var(--color-accent)' }} className="shrink-0" />
            <input
              type="text"
              value={cmdText}
              onChange={(e) => setCmdText(e.target.value)}
              placeholder="@EDITH summarize https://example.com or schedule a briefing..."
              aria-label="Slack command input"
              className="w-full bg-transparent outline-none text-sm"
            />
          </div>

          <input
            type="text"
            value={channelId}
            onChange={(e) => setChannelId(e.target.value)}
            placeholder="#channel or C01234567"
            aria-label="Slack channel ID"
            className="md:col-span-3 px-3 py-2 rounded-xl border text-xs hud-mono bg-transparent outline-none"
            style={{ borderColor: 'var(--color-border)' }}
          />

          <button
            type="submit"
            disabled={running || !cmdText.trim()}
            className="md:col-span-2 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45 whitespace-nowrap"
            style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
          >
            {running ? <Play size={14} className="animate-pulse" /> : <Send size={14} />}
            <span>{running ? 'Running…' : 'Run Bot'}</span>
          </button>
        </form>

        <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--color-text-secondary)' }}>
          <input
            type="checkbox"
            checked={postLive}
            disabled={!status?.hasBotToken}
            onChange={(e) => setPostLive(e.target.checked)}
            className="w-4 h-4 accent-cyan-400"
          />
          <span>
            Also post output into live Slack channel via <code className="hud-mono">chat.postMessage</code>{' '}
            {!status?.hasBotToken && '(requires SLACK_BOT_TOKEN)'}
          </span>
        </label>

        {lastResult && (
          <div
            data-testid="slack-sim-result"
            className="p-4 rounded-xl border space-y-2"
            style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-accent)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs hud-mono">
              <span className="font-semibold" style={{ color: 'var(--color-accent)' }}>
                EDITH APP · {lastResult.channel} · {lastResult.durationMs}ms
              </span>
              {lastResult.toolsUsed.length > 0 && (
                <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--color-text-secondary)' }}>
                  <Wrench size={12} />
                  <span>Tools: {lastResult.toolsUsed.join(', ')}</span>
                </span>
              )}
            </div>
            <div className="text-sm whitespace-pre-wrap leading-relaxed">{lastResult.reply}</div>
          </div>
        )}
      </section>

      {/* Connect via Socket Mode */}
      <section className="hud-panel p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display font-semibold text-base">Connect via Socket Mode</h3>
            <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
              E.D.I.T.H. opens an outbound WebSocket to Slack — no public Request URLs needed.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowManifest((s) => !s)}
            className="px-3 py-1.5 rounded-lg text-xs border cursor-pointer whitespace-nowrap"
            style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
          >
            {showManifest ? 'Hide Manifest YAML' : 'Show Manifest YAML'}
          </button>
        </div>

        <div
          data-testid="slack-socket-guide"
          className="p-4 rounded-xl border space-y-2 text-xs"
          style={{ borderColor: 'var(--color-accent)', background: 'var(--color-bg-secondary)' }}
        >
          <ol className="list-decimal list-inside space-y-1.5" style={{ color: 'var(--color-text-secondary)' }}>
            <li>
              Open{' '}
              <a
                href="https://api.slack.com/apps"
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
                style={{ color: 'var(--color-accent)' }}
              >
                api.slack.com/apps
              </a>{' '}
              → <strong className="font-semibold" style={{ color: 'var(--color-text)' }}>Create New App → From a manifest</strong> and paste the Socket Mode YAML below.
            </li>
            <li>
              Under <strong className="font-semibold" style={{ color: 'var(--color-text)' }}>Basic Information → App-Level Tokens</strong>, generate a token with scope{' '}
              <code className="hud-mono">connections:write</code> (<code className="hud-mono">xapp-...</code>), and install the app to get <code className="hud-mono">xoxb-...</code>.
            </li>
            <li>
              Save <code className="hud-mono">SLACK_BOT_TOKEN</code> and <code className="hud-mono">SLACK_APP_TOKEN</code> in{' '}
              <strong className="font-semibold" style={{ color: 'var(--color-text)' }}>Settings → Secrets</strong>.
            </li>
          </ol>
        </div>

        {showManifest && status?.manifestYaml && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">Slack App Manifest (Socket Mode YAML)</span>
              <button
                type="button"
                onClick={() => void copyValue('manifest', status.manifestYaml)}
                className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap"
                style={{ background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', color: 'var(--color-accent)' }}
              >
                {copiedKey === 'manifest' ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedKey === 'manifest' ? 'Copied Manifest' : 'Copy YAML Manifest'}</span>
              </button>
            </div>
            <pre
              data-testid="slack-manifest-preview"
              className="p-4 rounded-xl border text-xs hud-mono overflow-x-auto leading-relaxed"
              style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)', color: 'var(--color-text-secondary)' }}
            >
              {status.manifestYaml}
            </pre>
          </div>
        )}
      </section>

      {/* Recent Slack Bot Executions */}
      <section className="hud-panel p-5 space-y-3">
        <h3 className="font-display font-semibold text-base">Recent Slack Bot Activity</h3>
        {!status?.events?.length ? (
          <p className="text-xs py-4" style={{ color: 'var(--color-text-secondary)' }}>
            No Slack triggers yet. Test a command above or mention <code className="hud-mono">@EDITH</code> in Slack.
          </p>
        ) : (
          <div className="space-y-2.5">
            {status.events.map((ev) => (
              <div
                key={ev.id}
                className="p-3.5 rounded-xl border space-y-1.5"
                style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] hud-mono">
                  <span style={{ color: 'var(--color-accent)' }}>
                    {ev.kind.toUpperCase()} · {ev.channel} · @{ev.user}
                  </span>
                  <span style={{ color: 'var(--color-text-tertiary)' }}>
                    {new Date(ev.ts).toLocaleTimeString()} · {ev.durationMs}ms ·{' '}
                    {ev.postedToSlack ? 'Posted to Slack' : 'Recorded'}
                  </span>
                </div>
                <div className="text-xs font-medium">{ev.prompt}</div>
                <div className="text-xs line-clamp-3 whitespace-pre-wrap" style={{ color: 'var(--color-text-secondary)' }}>
                  {ev.reply}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
        </>
      ) : (
        <div className="space-y-6">
          {/* Telegram Status Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="hud-panel p-4 flex items-start gap-3">
              {tgStatus?.configured ? (
                <CheckCircle2 size={18} className="text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle size={18} className="text-amber-400 shrink-0 mt-0.5" />
              )}
              <div>
                <div className="text-xs font-semibold">Telegram Bot Token</div>
                <div className="text-xs hud-mono mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                  {tgStatus?.configured ? 'TELEGRAM_BOT_TOKEN ready' : 'Add TELEGRAM_BOT_TOKEN in Secrets'}
                </div>
              </div>
            </div>

            <div className="hud-panel p-4 flex items-start gap-3">
              <Terminal size={18} style={{ color: 'var(--color-accent)' }} className="shrink-0 mt-0.5" />
              <div>
                <div className="text-xs font-semibold">Bot Identity</div>
                <div className="text-xs hud-mono mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                  {tgStatus?.botProfile?.username
                    ? `@${tgStatus.botProfile.username}`
                    : 'Click Verify Bot to check getMe'}
                </div>
              </div>
            </div>

            <div className="hud-panel p-4 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold">Webhook Route</div>
                <div className="text-xs hud-mono mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                  /api/telegram/webhook
                </div>
              </div>
              <button
                type="button"
                onClick={() => void verifyTelegram()}
                className="px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer"
                style={{ borderColor: 'var(--color-accent)', color: 'var(--color-accent)' }}
              >
                Verify Bot
              </button>
            </div>
          </div>

          {/* Telegram Simulator */}
          <section className="hud-panel p-5 space-y-4">
            <div>
              <h3 className="font-display font-semibold text-base">Test Telegram Channel</h3>
              <p className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                Routes incoming Telegram messages through E.D.I.T.H. Deep Researcher + Knowledge Store + EventBus.
              </p>
            </div>

            <form onSubmit={(e) => void runTelegramCommand(e)} className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <input
                type="text"
                value={tgText}
                onChange={(e) => setTgText(e.target.value)}
                placeholder="Ask E.D.I.T.H. via Telegram (e.g. Check Bitcoin price and my reminders)…"
                className="md:col-span-7 px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
              />
              <input
                type="text"
                value={tgChatId}
                onChange={(e) => setTgChatId(e.target.value)}
                placeholder="Chat ID (e.g. 123456789)"
                className="md:col-span-3 px-3 py-2 rounded-xl border text-xs hud-mono bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
              />
              <button
                type="submit"
                disabled={tgRunning || !tgText.trim()}
                className="md:col-span-2 inline-flex items-center justify-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45"
                style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
              >
                <Send size={14} />
                <span>{tgRunning ? 'Running…' : 'Send'}</span>
              </button>
            </form>

            <label className="inline-flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--color-text-secondary)' }}>
              <input
                type="checkbox"
                checked={tgSendLive}
                disabled={!tgStatus?.configured}
                onChange={(e) => setTgSendLive(e.target.checked)}
                className="w-4 h-4 accent-cyan-400"
              />
              <span>Deliver live reply via Telegram Bot API {!tgStatus?.configured && '(requires TELEGRAM_BOT_TOKEN)'}</span>
            </label>

            {tgLastResult && (
              <div
                data-testid="telegram-sim-result"
                className="p-4 rounded-xl border space-y-2"
                style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-accent)' }}
              >
                <div className="text-xs hud-mono" style={{ color: 'var(--color-accent)' }}>
                  TELEGRAM · chat {tgLastResult.chatId} · {tgLastResult.durationMs}ms
                </div>
                <div className="text-sm whitespace-pre-wrap">{tgLastResult.reply}</div>
              </div>
            )}
          </section>

          <section className="hud-panel p-5 space-y-3">
            <h3 className="font-display font-semibold text-base">Recent Telegram Channel Activity</h3>
            {!tgStatus?.events?.length ? (
              <p className="text-xs py-2" style={{ color: 'var(--color-text-secondary)' }}>
                No Telegram messages recorded yet.
              </p>
            ) : (
              <div className="space-y-2">
                {tgStatus.events.map((ev) => (
                  <div
                    key={ev.id}
                    className="p-3 rounded-xl border text-xs space-y-1"
                    style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
                  >
                    <div className="flex justify-between hud-mono" style={{ color: 'var(--color-accent)' }}>
                      <span>{ev.kind.toUpperCase()} · {ev.chatId}</span>
                      <span style={{ color: 'var(--color-text-tertiary)' }}>{ev.durationMs}ms</span>
                    </div>
                    <div className="font-medium">{ev.text}</div>
                    <div style={{ color: 'var(--color-text-secondary)' }}>{ev.reply}</div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
