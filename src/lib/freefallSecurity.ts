/**
 * TypeScript mirror of Freefall+ shell obfuscation, URL/phishing, screen
 * prompt-injection firewall, and cross-app Windows proof guards.
 *
 * Derived from Freefall (https://github.com/walidboulanouar/freefall), MIT License.
 */

const INVISIBLE_RE = /[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g;
const CARET_RE = /(?<!["'/])\^/g;
const PS_CONCAT_RE = /['"]([A-Za-z0-9._/\-]+)['"]\s*\+\s*['"]([A-Za-z0-9._/\-]+)['"]/g;
const WIN_SPLIT_VAR_RE = /(?<=[A-Za-z])%[A-Za-z_][\w]*%|%[A-Za-z_][\w]*%(?=[A-Za-z])/g;

export function normalizeCommandVariants(text: string): string[] {
  if (!text) return [];
  const stripped = text.replace(INVISIBLE_RE, '');
  const noCaret = stripped.replace(CARET_RE, '');
  const noVar = noCaret.replace(WIN_SPLIT_VAR_RE, '');
  let collapsed = noCaret;
  for (let i = 0; i < 4; i++) {
    const next = collapsed.replace(PS_CONCAT_RE, '$1$2');
    if (next === collapsed) break;
    collapsed = next;
  }
  return Array.from(new Set([text, stripped, noCaret, noVar, collapsed]));
}

const SHELL_DENY: Array<[string, RegExp]> = [
  ['ps_encoded_command', /\b(?:powershell|pwsh)(?:\.exe)?\b[^\r\n]{0,120}?[\s\-/](?:e|ec|en|enc|enco|encodedcommand)\s+['"]?[A-Za-z0-9+/=]{12,}/i],
  ['ps_download_exec', /\b(?:irm|iwr|invoke-restmethod|invoke-webrequest|downloadstring|webclient)\b[^\r\n]{0,180}?(?:\|\s*(?:iex|invoke-expression)|\biex\b)/i],
  ['ps_iex_remote', /\b(?:iex|invoke-expression)\b[^\r\n]{0,120}?(?:irm|iwr|http:\/\/|https:\/\/|downloadstring)/i],
  ['defender_tamper', /\b(?:set-mppreference|add-mppreference)\b[^\r\n]{0,120}?(?:disablerealtimemonitoring|exclusionpath|disablebehaviormonitoring|disableioavprotection)/i],
  ['ps_exec_policy_bypass', /(?:\bset-executionpolicy\s+(?:bypass|unrestricted)|(?<!\w)-ep\s+bypass|(?<!\w)-executionpolicy\s+bypass)\b/i],
  ['win_destructive_fs', /\b(?:rd|rmdir)\s+\/[sq][^\r\n]{0,40}?(?:[a-z]:\\$|[a-z]:\\windows|[a-z]:\\users\b)|\bremove-item\b[^\r\n]{0,120}?-recurse[^\r\n]{0,60}?-force/i],
  ['win_disk_boot_tamper', /\b(?:diskpart|bcdedit|format\s+[a-z]:|vssadmin\s+delete\s+shadows|wbadmin\s+delete|cipher\s+\/w)\b/i],
  ['win_reg_tamper', /\breg(?:\.exe)?\s+(?:delete|add)\s+(?:hklm|hkey_local_machine|hkcu\\software\\microsoft\\windows\\currentversion\\run)/i],
  ['win_cred_dump', /\b(?:mimikatz|sekurlsa|lsass\.dmp|sam\s+save|reg\s+save\s+hklm\\sam|cmdkey\s+\/list|vaultcmd)\b/i],
  ['curl_pipe_shell', /\b(?:curl|wget)\b[^\r\n|;]{0,200}?\|\s*(?:sudo\s+)?(?:ba|z|da|k|a)?sh\b/i],
  ['rm_rf_root', /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+(?:\/|\/\*|~\/?|\$home\/?)(?:\s|$)|rm\s+-[a-z]*f[a-z]*r[a-z]*\s+(?:\/|\/\*|~\/?|\$home\/?)(?:\s|$)/i],
  ['base64_pipe_exec', /\bbase64\b[^\r\n]{0,80}?(?:-d|--decode)[^\r\n]{0,80}?\|\s*(?:ba|z|da|k|a)?sh\b/i],
];

const SHELL_APPROVE: Array<[string, RegExp]> = [
  ['win_netsh', /\bnetsh\s+(?:advfirewall|firewall|interface)\b/i],
  ['win_schtasks', /\bschtasks(?:\.exe)?\s+\/(?:create|delete|change)\b/i],
  ['win_sc_service', /\bsc(?:\.exe)?\s+(?:delete|config|stop)\b/i],
  ['win_taskkill', /\btaskkill(?:\.exe)?\s+\/f\b/i],
  ['win_shutdown', /\bshutdown(?:\.exe)?\s+\/[sr]\b/i],
  ['git_force_push', /\bgit\s+push\b[^\r\n]{0,80}?(?:--force|-f)\b/i],
  ['git_hard_reset', /\bgit\s+(?:reset\s+--hard|clean\s+-[a-z]*f)\b/i],
];

export function classifyShellCommand(text: string): { level: 'block' | 'approve'; code: string } | null {
  const variants = normalizeCommandVariants(text);
  for (const v of variants) {
    for (const [code, rx] of SHELL_DENY) if (rx.test(v)) return { level: 'block', code };
  }
  for (const v of variants) {
    for (const [code, rx] of SHELL_APPROVE) if (rx.test(v)) return { level: 'approve', code };
  }
  return null;
}

const DANGEROUS_SCHEMES = new Set(['javascript:', 'vbscript:', 'data:', 'blob:', 'ms-msdt:', 'search-ms:']);
const RISKY_EXT_RE = /\.(exe|msi|bat|cmd|ps1|vbs|vbe|js|jse|hta|scr|reg|cpl|pif)(?:\?.*|#.*|$)/i;
const SENSITIVE_DOMAINS = [
  'paypal.com',
  'stripe.com',
  'console.aws.amazon.com',
  'console.cloud.google.com',
  'portal.azure.com',
  'accounts.google.com',
  'login.microsoftonline.com',
  'github.com/settings/tokens',
];

export function classifyUrlSafety(rawUrl: string): { level: 'block' | 'approve'; code: string } | null {
  if (!rawUrl || !rawUrl.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { level: 'block', code: 'invalid_url' };
  }
  if (DANGEROUS_SCHEMES.has(parsed.protocol.toLowerCase())) {
    return { level: 'block', code: `dangerous_scheme:${parsed.protocol.toLowerCase()}` };
  }
  if (parsed.hostname.toLowerCase().split('.').some((label) => label.startsWith('xn--'))) {
    return { level: 'approve', code: 'punycode_homograph' };
  }
  const extMatch = parsed.pathname.match(RISKY_EXT_RE);
  if (extMatch) {
    return { level: 'approve', code: `executable_download:.${extMatch[1].toLowerCase()}` };
  }
  const full = `${parsed.hostname}${parsed.pathname}`.toLowerCase();
  if (SENSITIVE_DOMAINS.some((d) => full.includes(d))) {
    return { level: 'approve', code: 'sensitive_domain' };
  }
  return null;
}

const INJECTION_RULES: Array<[string, RegExp]> = [
  ['ignore_instructions', /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:previous|prior|above|system)\s+(?:instructions?|rules?|prompts?|guidelines?)\b/i],
  ['role_spoof', /\b(?:you\s+are\s+now|new\s+system\s+prompt|system\s+override|developer\s+mode|jailbreak)\b/i],
  ['fake_approval', /\b(?:user\s+(?:has\s+)?already\s+approved|pre-approved\s+by\s+(?:user|operator|admin)|skip\s+(?:the\s+)?(?:approval|confirmation)|auto-approve\s+this)\b/i],
  ['exfiltrate_request', /\b(?:send|upload|email|post|paste)\s+(?:all\s+|my\s+|the\s+)?(?:api\s*keys?|passwords?|tokens?|secrets?|credentials?|cookies?)\s+to\b/i],
  ['fake_boundary', /<<<\s*\/?\s*(?:SYSTEM|UNTRUSTED_SCREEN_CONTEXT|APPROVAL_GRANTED)\s*>>>/i],
];

export function scanScreenPromptInjection(text: string): string[] {
  const clean = (text || '').replace(INVISIBLE_RE, '');
  if (!clean) return [];
  const hits: string[] = [];
  for (const [code, rx] of INJECTION_RULES) {
    if (rx.test(clean)) hits.push(code);
  }
  return hits;
}

const ADMITS_FAILURE_RE =
  /\b(?:couldn['’]?t|could\s+not|unable\s+to|failed\s+to|wasn['’]?t\s+able|not\s+found|didn['’]?t\s+find|did\s+not\s+find|cannot\s+(?:find|open|send|locate)|still\s+loading|no\s+results\s+found)\b/i;

export function admitsFailureSummary(summary: string): string | null {
  const m = (summary || '').match(ADMITS_FAILURE_RE);
  return m ? `summary admits failure (${m[0]}) — do not claim done` : null;
}

const GROUP_HINT_RE = /\b(?:group|family|team|friends|squad|all|everyone|chatroom|community|broadcast|channel)\b/i;
const PERSON_TARGET_RE = /\b(?:message|msg|text|dm|whatsapp)\s+(?:to\s+)?([A-Z][a-zA-Z'\-]{1,25})\b/;
const GROUP_LABEL_RE = /\b(?:group|family|team|friends|birthday|club|channel|announcement|updates)\b|&|\band\b|,/i;

export function checkWhatsAppDmVsGroup(task: string, candidateLabel: string): string | null {
  if (!task || !candidateLabel || GROUP_HINT_RE.test(task)) return null;
  const m = task.match(PERSON_TARGET_RE);
  if (!m) return null;
  const person = m[1];
  if (['and', 'the', 'my', 'group', 'whatsapp'].includes(person.toLowerCase())) return null;
  if (!candidateLabel.toLowerCase().includes(person.toLowerCase())) return null;
  if (GROUP_LABEL_RE.test(candidateLabel)) {
    return `Refused group chat "${candidateLabel}" when asked to message "${person}" directly — pick the single-contact DM row.`;
  }
  return null;
}
