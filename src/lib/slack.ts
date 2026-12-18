/**
 * Pure Slack text cleanup, mrkdwn formatting, response_url guard, and Socket Mode manifest builder.
 */
import { isSafePublicUrl } from './appsCatalog';

/**
 * Strips Slack mention tokens (<@U12345>), normalizes Slack links (<https://a|a>),
 * and trims whitespace to produce a clean command string for E.D.I.T.H.
 */
export function stripSlackCommandText(rawText: string): string {
  return String(rawText || '')
    .replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/gi, ' ')
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/gi, '$1')
    .replace(/<(https?:\/\/[^>]+)>/gi, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Ensures Slack slash command response_url targets strict public Slack hooks over HTTPS. */
export function isAllowedSlackResponseUrl(rawUrl: string): boolean {
  const check = isSafePublicUrl(rawUrl);
  if (!check.valid || !check.normalized) return false;
  try {
    const parsed = new URL(check.normalized);
    return parsed.protocol === 'https:' && (parsed.hostname === 'hooks.slack.com' || parsed.hostname.endsWith('.slack.com'));
  } catch {
    return false;
  }
}

/** Converts standard Markdown snippets cleanly into Slack mrkdwn within Slack's 3800-char limit. */
export function formatForSlackMrkdwn(text: string): string {
  const converted = String(text || '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '<$2|$1>')
    .replace(/\*\*([^*]+)\*\*/g, '*$1*')
    .trim();
  if (converted.length <= 3800) return converted;
  return `${converted.slice(0, 3780)}…`;
}

/** Generates a 1-click Socket Mode YAML App Manifest ready for https://api.slack.com/apps */
export function buildSlackManifestYaml(): string {
  return `display_information:
  name: E.D.I.T.H.
  description: Stark tactical AI assistant with live web, GitHub, weather, markets, and custom automation apps.
  background_color: "#06111c"
features:
  bot_user:
    display_name: EDITH
    always_online: true
  slash_commands:
    - command: /edith
      description: Command E.D.I.T.H. to run any lookup, calculation, or app action
      usage_hint: check weather in Tokyo and BTC price
      should_escape: false
oauth_config:
  scopes:
    bot:
      - app_mentions:read
      - channels:history
      - chat:write
      - commands
      - im:history
      - im:read
      - im:write
settings:
  event_subscriptions:
    bot_events:
      - app_mention
      - message.im
  interactivity:
    is_enabled: false
  org_deploy_enabled: false
  socket_mode_enabled: true
  token_rotation_enabled: false`;
}
