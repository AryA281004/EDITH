/**
 * E.D.I.T.H. Safety, Secret Redaction & Approval Gate Logic
 * Pure module — runs identically on server, client, and node:test.
 */

export type RiskTier = 'low' | 'medium' | 'high' | 'critical';

/** Standard Luhn checksum for payment card numbers. */
export function luhnValid(digits: string): boolean {
  const clean = digits.replace(/\D/g, '');
  if (clean.length < 13 || clean.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = clean.length - 1; i >= 0; i--) {
    let n = Number(clean[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

const SECRET_RULES: Array<{ name: string; pattern: RegExp; replacement: string }> = [
  {
    name: 'api_key',
    pattern: /\b(nvapi-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]{12,}|AKIA[0-9A-Z]{16})\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    name: 'bearer_token',
    pattern: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
    replacement: 'Bearer [REDACTED_TOKEN]',
  },
  {
    name: 'otp_code',
    pattern: /\b((?:otp|verification|security|2fa|auth)\s*(?:code|pin)?\s*(?:is|:)?\s*)(\d{4,8})\b/gi,
    replacement: '$1[REDACTED_OTP]',
  },
  {
    name: 'password_field',
    pattern: /\b((?:password|passcode|secret|pin)\s*(?:is|=|:)\s*)([^\s,;]{4,})/gi,
    replacement: '$1[REDACTED_SECRET]',
  },
];

/**
 * Redacts API keys, Bearer tokens, OTP codes, passwords, and Luhn-valid card numbers
 * before text is sent to any cloud model or written to the audit log.
 */
export function redactSecrets(text: string): { redacted: string; foundTypes: string[] } {
  if (!text) return { redacted: '', foundTypes: [] };
  let out = text;
  const found = new Set<string>();

  for (const rule of SECRET_RULES) {
    out = out.replace(rule.pattern, (...args) => {
      found.add(rule.name);
      // Handle capture group rules cleanly
      const match = args[0] as string;
      return match.replace(rule.pattern, rule.replacement);
    });
  }

  // Payment card candidates (13-19 digits with optional spaces or dashes)
  out = out.replace(/\b(?:\d[ -]?){13,19}\b/g, (candidate) => {
    const digits = candidate.replace(/\D/g, '');
    if (luhnValid(digits)) {
      found.add('payment_card');
      return `[REDACTED_CARD_${digits.slice(-4)}]`;
    }
    return candidate;
  });

  return { redacted: out, foundTypes: Array.from(found) };
}

export interface ApprovalDecision {
  requiresApproval: boolean;
  tier: RiskTier;
  description: string;
}

const SENSITIVE_TOOLS = new Set([
  'send_email',
  'delete_all_memories',
  'dispatch_webhook',
  'security_recon_scan',
  'pilot_execute',
  'instance_exec',
  'instance_write_file',
  'instance_delete_file',
]);

/**
 * Determines whether a tool call requires explicit human-in-the-loop approval
 * via the ApprovalBell before execution.
 */
export function evaluateToolRisk(
  toolName: string,
  args: Record<string, unknown> = {},
): ApprovalDecision {
  if (toolName === 'instance_exec') {
    const cmdText = String(
      args.command ||
        [args.program, ...(Array.isArray(args.args) ? args.args : [])].filter(Boolean).join(' ') ||
        'command',
    );
    return {
      requiresApproval: true,
      tier: 'high',
      description: `Run command in instance: ${cmdText}`,
    };
  }
  if (toolName === 'instance_write_file') {
    const p = String(args.path || 'file');
    const len = String(args.content || '').length;
    return {
      requiresApproval: true,
      tier: 'high',
      description: `Write file "${p}" (${len} chars)`,
    };
  }
  if (toolName === 'instance_delete_file') {
    const p = String(args.path || 'file');
    return {
      requiresApproval: true,
      tier: 'critical',
      description: `Delete file from instance: "${p}"`,
    };
  }
  if (toolName === 'send_email') {
    const to = String(args.to || 'recipient');
    const subject = String(args.subject || 'No subject');
    return {
      requiresApproval: true,
      tier: 'high',
      description: `Send email to ${to} with subject "${subject}"`,
    };
  }
  if (toolName === 'security_recon_scan') {
    const target = String(args.target || 'target');
    return {
      requiresApproval: true,
      tier: 'high',
      description: `Run authorized security recon scan on ${target}`,
    };
  }
  if (toolName === 'dispatch_webhook') {
    const channel = String(args.channel || 'external');
    return {
      requiresApproval: true,
      tier: 'medium',
      description: `Dispatch outbound message to ${channel}`,
    };
  }
  if (toolName === 'pilot_execute') {
    const action = String(args.instruction || 'desktop macro');
    return {
      requiresApproval: true,
      tier: 'critical',
      description: `Pilot automation step: ${action}`,
    };
  }
  if (toolName === 'run_custom_app' && args._requireApproval === true) {
    const appName = String(args.app_name || args.app_id || 'Custom App');
    return {
      requiresApproval: true,
      tier: 'medium',
      description: `Run custom webhook/action for ${appName}`,
    };
  }
  if (toolName === 'delete_all_memories') {
    return {
      requiresApproval: true,
      tier: 'critical',
      description: 'Purge all stored E.D.I.T.H. memory entries',
    };
  }
  if (SENSITIVE_TOOLS.has(toolName)) {
    return {
      requiresApproval: true,
      tier: 'medium',
      description: `Execute sensitive action: ${toolName}`,
    };
  }
  return {
    requiresApproval: false,
    tier: 'low',
    description: `Execute ${toolName}`,
  };
}
