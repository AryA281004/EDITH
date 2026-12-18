/**
 * Native Telegram Bot API Channel Adapter (TypeScript port of OpenUltron src/ultron/channels/telegram.py).
 * Reads TELEGRAM_BOT_TOKEN strictly from process.env (zero secrets in responses or logs).
 */

import { redactSecrets } from '../lib/edithSafety';
import { recordAction } from './db';
import { eventBus } from './eventBus';

export interface TelegramMessageLog {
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

const telegramLogs: TelegramMessageLog[] = [];
let botProfile: { username?: string; firstName?: string; verifiedAt?: number; lastError?: string } = {};

export function hasTelegramToken(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
}

export function getTelegramStatus() {
  return {
    configured: hasTelegramToken(),
    botProfile,
    events: telegramLogs.slice(0, 30),
  };
}

export async function verifyTelegramBot(): Promise<{ ok: boolean; username?: string; firstName?: string; error?: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    return { ok: false, error: 'TELEGRAM_BOT_TOKEN is not configured in environment secrets.' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(5000),
    });
    const data = (await res.json()) as {
      ok?: boolean;
      description?: string;
      result?: { username?: string; first_name?: string };
    };
    if (!data.ok || !data.result) {
      botProfile = { lastError: data.description || `HTTP ${res.status}` };
      return { ok: false, error: botProfile.lastError };
    }
    botProfile = {
      username: data.result.username,
      firstName: data.result.first_name,
      verifiedAt: Date.now(),
    };
    eventBus.publish('channel_message_sent', { channel: 'telegram', action: 'getMe', username: botProfile.username }, 'telegram');
    return { ok: true, username: botProfile.username, firstName: botProfile.firstName };
  } catch (err) {
    const errMsg = (err as Error).message || 'Telegram API unreachable';
    botProfile = { lastError: errMsg };
    return { ok: false, error: errMsg };
  }
}

export async function sendTelegramMessage(chatId: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return { ok: false, error: 'TELEGRAM_BOT_TOKEN not configured' };
  const cleanChatId = String(chatId || '').trim();
  if (!cleanChatId) return { ok: false, error: 'chat_id is required' };

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: cleanChatId,
        text: text.slice(0, 4000),
      }),
      signal: AbortSignal.timeout(6000),
    });
    const data = (await res.json()) as { ok?: boolean; description?: string };
    if (data.ok) {
      eventBus.publish('channel_message_sent', { channel: 'telegram', chatId: cleanChatId }, 'telegram');
    }
    return { ok: Boolean(data.ok), error: data.description };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

export function recordTelegramEvent(entry: TelegramMessageLog): void {
  const safe: TelegramMessageLog = {
    ...entry,
    text: redactSecrets(entry.text).redacted,
    reply: redactSecrets(entry.reply).redacted,
  };
  telegramLogs.unshift(safe);
  if (telegramLogs.length > 50) telegramLogs.length = 50;
  eventBus.publish('channel_message_received', {
    channel: 'telegram',
    chatId: safe.chatId,
    username: safe.username,
    sentToTelegram: safe.sentToTelegram,
  }, 'telegram');
  recordAction('telegram', `telegram:${safe.kind}`, { chatId: safe.chatId, user: safe.username }, safe.reply.slice(0, 200));
}
