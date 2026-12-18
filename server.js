// server.ts
import "dotenv/config";
import express from "express";
import http from "http";
import path4 from "path";
import { EndSensitivity, GoogleGenAI as GoogleGenAI3, Modality, StartSensitivity } from "@google/genai";
import { WebSocketServer, WebSocket as WebSocket2 } from "ws";

// src/lib/edithSafety.ts
function luhnValid(digits) {
  const clean = digits.replace(/\D/g, "");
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
var SECRET_RULES = [
  {
    name: "api_key",
    pattern: /\b(nvapi-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]{12,})\b/g,
    replacement: "[REDACTED_API_KEY]"
  },
  {
    name: "bearer_token",
    pattern: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
    replacement: "Bearer [REDACTED_TOKEN]"
  },
  {
    name: "otp_code",
    pattern: /\b((?:otp|verification|security|2fa|auth)\s*(?:code|pin)?\s*(?:is|:)?\s*)(\d{4,8})\b/gi,
    replacement: "$1[REDACTED_OTP]"
  },
  {
    name: "password_field",
    pattern: /\b((?:password|passcode|secret|pin)\s*(?:is|=|:)\s*)([^\s,;]{4,})/gi,
    replacement: "$1[REDACTED_SECRET]"
  }
];
function redactSecrets(text) {
  if (!text) return { redacted: "", foundTypes: [] };
  let out = text;
  const found = /* @__PURE__ */ new Set();
  for (const rule of SECRET_RULES) {
    out = out.replace(rule.pattern, (...args) => {
      found.add(rule.name);
      const match = args[0];
      return match.replace(rule.pattern, rule.replacement);
    });
  }
  out = out.replace(/\b(?:\d[ -]?){13,19}\b/g, (candidate) => {
    const digits = candidate.replace(/\D/g, "");
    if (luhnValid(digits)) {
      found.add("payment_card");
      return `[REDACTED_CARD_${digits.slice(-4)}]`;
    }
    return candidate;
  });
  return { redacted: out, foundTypes: Array.from(found) };
}
var SENSITIVE_TOOLS = /* @__PURE__ */ new Set([
  "send_email",
  "delete_all_memories",
  "dispatch_webhook",
  "security_recon_scan",
  "pilot_execute"
]);
function evaluateToolRisk(toolName, args = {}) {
  if (toolName === "send_email") {
    const to = String(args.to || "recipient");
    const subject = String(args.subject || "No subject");
    return {
      requiresApproval: true,
      tier: "high",
      description: `Send email to ${to} with subject "${subject}"`
    };
  }
  if (toolName === "security_recon_scan") {
    const target = String(args.target || "target");
    return {
      requiresApproval: true,
      tier: "high",
      description: `Run authorized security recon scan on ${target}`
    };
  }
  if (toolName === "dispatch_webhook") {
    const channel = String(args.channel || "external");
    return {
      requiresApproval: true,
      tier: "medium",
      description: `Dispatch outbound message to ${channel}`
    };
  }
  if (toolName === "pilot_execute") {
    const action = String(args.instruction || "desktop macro");
    return {
      requiresApproval: true,
      tier: "critical",
      description: `Pilot automation step: ${action}`
    };
  }
  if (toolName === "run_custom_app" && args._requireApproval === true) {
    const appName = String(args.app_name || args.app_id || "Custom App");
    return {
      requiresApproval: true,
      tier: "medium",
      description: `Run custom webhook/action for ${appName}`
    };
  }
  if (toolName === "delete_all_memories") {
    return {
      requiresApproval: true,
      tier: "critical",
      description: "Purge all stored E.D.I.T.H. memory entries"
    };
  }
  if (SENSITIVE_TOOLS.has(toolName)) {
    return {
      requiresApproval: true,
      tier: "medium",
      description: `Execute sensitive action: ${toolName}`
    };
  }
  return {
    requiresApproval: false,
    tier: "low",
    description: `Execute ${toolName}`
  };
}

// src/lib/audioStt.ts
var SILENCE_HALLUCINATION_RE = /^(?:\[(?:silence|blank_audio|noise|music|inaudible|no\s*speech)\]|(?:\((?:silence|background\s*noise|music|inaudible)\))|thank(?:s|\s+you)\s+for\s+watching[.!]?|thanks\s+for\s+listening[.!]?|subscribe\s+to\s+my\s+channel[.!]?|subtitles\s+by\b.*|you\s*[.?!]?|[.,…\s]+)$/i;
function wrapPcm16MonoToWav(pcmBytes, sampleRate = 24e3) {
  const safeLen = pcmBytes.length - pcmBytes.length % 2;
  const wav = new Uint8Array(44 + safeLen);
  const view = new DataView(wav.buffer);
  wav.set([82, 73, 70, 70], 0);
  view.setUint32(4, 36 + safeLen, true);
  wav.set([87, 65, 86, 69], 8);
  wav.set([102, 109, 116, 32], 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set([100, 97, 116, 97], 36);
  view.setUint32(40, safeLen, true);
  if (safeLen > 0) {
    wav.set(pcmBytes.subarray(0, safeLen), 44);
  }
  return wav;
}
function normalizeTranscript(raw, hints) {
  let text = String(raw || "").replace(/\u200B/g, "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  if (SILENCE_HALLUCINATION_RE.test(text)) return "";
  text = text.replace(/\[(?:silence|noise|music|cough|laughter|applause|blank_audio|inaudible)\]/gi, "").replace(/\((?:silence|background\s*noise|music|inaudible)\)/gi, "").replace(/\s+/g, " ").trim();
  if (!text || SILENCE_HALLUCINATION_RE.test(text)) return "";
  text = text.replace(/\b(?:e\.?\s*d\.?\s*i\.?\s*t\.?\s*h\.?)\b/gi, "E.D.I.T.H.").replace(/^(?:hey|ok|okay|yo|hi)\s+(?:edit|edis|edith|eddie|edeth|add it)\b([,.!?]*)/i, (_, punc) => `Hey E.D.I.T.H.${punc || ","}`).replace(/^(?:edis|edeth|edith)\b([,.!?]*\s*)/i, (_, punc) => `E.D.I.T.H.${punc}`).replace(/^edit,\s+/i, "E.D.I.T.H., ").replace(/\b(edith)\b/gi, "E.D.I.T.H.");
  for (const name of hints?.appNames ?? []) {
    const clean = name.trim();
    if (clean.length < 3) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rx = new RegExp(`\\b${escaped}\\b`, "gi");
    text = text.replace(rx, clean);
  }
  return text.replace(/\s+/g, " ").trim();
}

// src/lib/providers.ts
var ALL_MODELS = [
  {
    id: "nvidia/nemotron-3-ultra-550b-a55b",
    label: "Nemotron 3 Ultra 550B",
    provider: "nvidia",
    tier: "NVIDIA Ultra",
    desc: "Flagship 550B MoE reasoning model with thinking enabled"
  },
  {
    id: "nvidia/nemotron-3.5-lightning-30b-a3b",
    label: "Nemotron 3.5 Lightning 30B",
    provider: "nvidia",
    tier: "NVIDIA Fast",
    desc: "Fast NVIDIA NIM reasoning & tool execution (~1.5s)"
  },
  {
    id: "nvidia/nemotron-3.5-bolt-e4b",
    label: "Nemotron 3.5 Bolt E4B",
    provider: "nvidia",
    tier: "NVIDIA Edge",
    desc: "Compact low-latency NVIDIA model for quick HUD replies"
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash Lite",
    provider: "gemini",
    tier: "Gemini Fast",
    desc: "Sub-second Gemini streaming & Search grounding"
  },
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    provider: "gemini",
    tier: "Gemini Reasoning",
    desc: "Deeper Gemini reasoning (free-tier daily request cap)"
  }
];
function isNvidiaModel(modelId) {
  return Boolean(modelId && (modelId.startsWith("nvidia/") || modelId.startsWith("qwen/") || modelId.startsWith("meta/")));
}
function isGeminiModel(modelId) {
  return Boolean(modelId && modelId.startsWith("gemini-"));
}
function selectProviderAndModel(opts) {
  const { requestedModel, preferredProvider = "auto", hasNvidia, hasGemini, hasImage } = opts;
  if (!hasNvidia && !hasGemini) {
    return { provider: null, model: requestedModel || ALL_MODELS[0].id, fallbackUsed: false };
  }
  const pickNvidiaModel = () => hasImage ? "nvidia/nemotron-3.5-super-vl-120b-a12b" : isNvidiaModel(requestedModel) ? requestedModel : "nvidia/nemotron-3.5-lightning-30b-a3b";
  const pickGeminiModel = () => isGeminiModel(requestedModel) ? requestedModel : "gemini-3.5-flash-lite";
  if (preferredProvider === "nvidia") {
    if (hasNvidia) return { provider: "nvidia", model: pickNvidiaModel(), fallbackUsed: false };
    return { provider: "gemini", model: pickGeminiModel(), fallbackUsed: true };
  }
  if (preferredProvider === "gemini") {
    if (hasGemini) return { provider: "gemini", model: pickGeminiModel(), fallbackUsed: false };
    return { provider: "nvidia", model: pickNvidiaModel(), fallbackUsed: true };
  }
  if (isGeminiModel(requestedModel) && hasGemini) {
    return { provider: "gemini", model: requestedModel, fallbackUsed: false };
  }
  if (isNvidiaModel(requestedModel) && hasNvidia) {
    return { provider: "nvidia", model: pickNvidiaModel(), fallbackUsed: false };
  }
  if (hasNvidia) {
    return { provider: "nvidia", model: pickNvidiaModel(), fallbackUsed: Boolean(requestedModel && isGeminiModel(requestedModel)) };
  }
  return { provider: "gemini", model: pickGeminiModel(), fallbackUsed: Boolean(requestedModel && isNvidiaModel(requestedModel)) };
}
function parseSystemOneDecision(raw) {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw;
  const firstKey = obj.answers ? Object.keys(obj.answers)[0] : void 0;
  const ans = firstKey ? obj.answers?.[firstKey] : void 0;
  if (!ans) return null;
  const yes = Number(ans.probabilities?.yes ?? ans.noul ?? 0.5);
  const no = Number(ans.probabilities?.no ?? 1 - yes);
  const confidence = Number(ans.confidence ?? Math.max(yes, no));
  return {
    safeToRun: yes >= 0.5,
    confidence: Number(confidence.toFixed(4)),
    yesProbability: Number(yes.toFixed(4)),
    noProbability: Number(no.toFixed(4)),
    model: obj.model || "nvidia/nemotron-3.5-decision-8b",
    provider: "nvidia-systemone",
    raw
  };
}
function createThinkTagStripper() {
  let buf = "";
  let inThink = false;
  const drain = (final) => {
    let out = "";
    while (buf.length > 0) {
      if (inThink) {
        const endIdx = buf.indexOf("</think>");
        if (endIdx === -1) {
          if (final) {
            buf = "";
          } else if (buf.length > 8) {
            buf = buf.slice(-8);
          }
          break;
        }
        buf = buf.slice(endIdx + 8);
        inThink = false;
        buf = buf.replace(/^\s+/, "");
      } else {
        const startIdx = buf.indexOf("<think>");
        if (startIdx !== -1) {
          out += buf.slice(0, startIdx);
          buf = buf.slice(startIdx + 7);
          inThink = true;
          continue;
        }
        let hold = 0;
        if (!final) {
          for (let k = Math.min(6, buf.length); k >= 1; k--) {
            if ("<think>".startsWith(buf.slice(-k))) {
              hold = k;
              break;
            }
          }
        }
        out += buf.slice(0, buf.length - hold);
        buf = hold > 0 ? buf.slice(-hold) : "";
        break;
      }
    }
    return out;
  };
  return {
    push(chunk) {
      if (!chunk) return "";
      buf += chunk;
      return drain(false);
    },
    flush() {
      return drain(true);
    }
  };
}

// src/lib/appsCatalog.ts
var BUILTIN_APPS = [
  {
    id: "app-weather",
    name: "Weather & Atmospheric Telemetry",
    category: "intel",
    kind: "builtin",
    toolName: "get_weather",
    description: "Live temperature, wind speed, humidity, and forecast for any city via Open-Meteo.",
    enabled: true,
    samplePrompt: "Tokyo",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-web-reader",
    name: "Webpage & Intel Reader",
    category: "intel",
    kind: "builtin",
    toolName: "fetch_webpage",
    description: "Reads and summarizes live public webpages, documentation, and news links.",
    enabled: true,
    samplePrompt: "https://example.com",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-wiki",
    name: "Wikipedia Knowledge Grid",
    category: "intel",
    kind: "builtin",
    toolName: "wiki_lookup",
    description: "Instant verified encyclopedia briefings on science, tech, history, and entities.",
    enabled: true,
    samplePrompt: "Artificial intelligence",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-github",
    name: "GitHub Code Intelligence",
    category: "developer",
    kind: "builtin",
    toolName: "github_lookup",
    description: "Inspects public GitHub repositories, star counts, languages, issues, and releases.",
    enabled: true,
    samplePrompt: "facebook/react",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-markets",
    name: "Live Crypto & FX Markets",
    category: "intel",
    kind: "builtin",
    toolName: "get_market_price",
    description: "Real-time cryptocurrency and currency exchange telemetry via CoinGecko & FX feeds.",
    enabled: true,
    samplePrompt: "bitcoin",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-search",
    name: "Google Search Grounding",
    category: "intel",
    kind: "builtin",
    description: "Live web search citations and deep research synthesis across breaking topics.",
    enabled: true,
    samplePrompt: "Latest orbital launch schedule",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-mail",
    name: "Mail Composer & Approval Gate",
    category: "comms",
    kind: "builtin",
    toolName: "draft_email",
    description: "Drafts crisp messages, opens instant mailto compose links, and gates outbound sends.",
    enabled: true,
    requiresApproval: true,
    samplePrompt: "Draft brief to team@stark.io",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-calendar",
    name: "Tactical Calendar & Reminders",
    category: "productivity",
    kind: "builtin",
    toolName: "get_calendar_events",
    description: "Schedules briefings, fires timed countdown reminders, and exports .ics invites.",
    enabled: true,
    samplePrompt: "Show upcoming schedule",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-memory",
    name: "Long-Term Memory Vault",
    category: "productivity",
    kind: "builtin",
    toolName: "recall_memories",
    description: "Remembers personal preferences, facts, and mission details across sessions.",
    enabled: true,
    samplePrompt: "Recall saved workspace facts",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-calc",
    name: "Precision Tactical Calculator",
    category: "developer",
    kind: "builtin",
    toolName: "calculate",
    description: "Evaluates multi-step mathematical, financial, and orbital trajectory formulas.",
    enabled: true,
    samplePrompt: "(299792458 / 1000) * 60",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-recon",
    name: "Authorized Security Recon",
    category: "tactical",
    kind: "builtin",
    toolName: "security_recon_scan",
    description: "Approval-gated passive audit of TLS, HSTS, CSP, and response headers.",
    enabled: true,
    requiresApproval: true,
    samplePrompt: "example.com",
    usageCount: 0,
    lastUsedAt: null
  },
  {
    id: "app-youtube-launcher",
    name: "YouTube Media Launcher",
    category: "custom",
    kind: "launcher",
    endpointUrl: "https://www.youtube.com/results?search_query={{query}}",
    description: "Generates instant launch cards to open any tutorial, music, or video search on YouTube.",
    enabled: true,
    samplePrompt: "Iron Man suit up scenes",
    usageCount: 0,
    lastUsedAt: null
  }
];
function isPrivateOrLocalHostname(hostname) {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h === "localhost.localdomain" || h === "0.0.0.0" || h === "::" || h === "::1" || h.endsWith(".local") || h.endsWith(".internal")) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (ipv4Match) {
    const [, aStr, bStr, cStr, dStr] = ipv4Match;
    const a = Number(aStr);
    const b = Number(bStr);
    const c = Number(cStr);
    const d = Number(dStr);
    if ([a, b, c, d].some((n) => n < 0 || n > 255)) return true;
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  if (h.startsWith("fc") || h.startsWith("fd") || h.startsWith("fe80:")) {
    return true;
  }
  return false;
}
function isSafePublicUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return { valid: false, reason: "URL is empty" };
  let parsed;
  try {
    parsed = new URL(trimmed.startsWith("http://") || trimmed.startsWith("https://") ? trimmed : `https://${trimmed}`);
  } catch {
    return { valid: false, reason: "Malformed URL" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, reason: "Only http and https URLs are permitted" };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: "Embedded URL credentials are not allowed" };
  }
  if (isPrivateOrLocalHostname(parsed.hostname)) {
    return { valid: false, reason: "Private, loopback, and metadata addresses are blocked" };
  }
  return { valid: true, normalized: parsed.toString() };
}
function stripHtmlToText(html, maxChars = 4e3) {
  if (!html) return "";
  const withoutScripts = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  const text = withoutScripts.replace(/<[^>]+>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/\s+/g, " ").trim();
  return text.length > maxChars ? `${text.slice(0, maxChars)}\u2026` : text;
}
function shouldEnableActionTools(message, apps = []) {
  const text = message.toLowerCase();
  if (/\b(remember|recall|forget|memory|memories|remind|reminder|alarm|timer|email|mail|draft|send|calendar|schedule|event|meeting|system|cpu|ram|health|status|uptime|self[- ]?test|diagnostics|recon|scan|security|calculate|math|percent|weather|forecast|temperature|rain|wind|github|repo|stars|bitcoin|btc|eth|ethereum|crypto|price|stock|usd|eur|inr|wiki|wikipedia|read|summarize|fetch|url|http|https|open|launch|youtube|play|run|trigger|webhook|app|apps|knowledge|source|sources|document|docs|indexed|search notes|agent|workflow)\b/i.test(
    text
  )) {
    return true;
  }
  return apps.some((a) => a.enabled && text.includes(a.name.toLowerCase()));
}

// src/lib/fastReflex.ts
function safeEvalArithmetic(expr) {
  const cleaned = expr.replace(/[^0-9+\-*/().%\s]/g, "").trim();
  if (!cleaned || !/[+\-*/]/.test(cleaned)) return null;
  try {
    const fn = new Function(`"use strict"; return (${cleaned});`);
    const val = fn();
    if (typeof val === "number" && Number.isFinite(val)) {
      return Number(val.toFixed(6));
    }
  } catch {
    return null;
  }
  return null;
}
function tryInstantVoiceReflex(rawPrompt, callMe = "sir") {
  const text = rawPrompt.trim();
  if (!text) return null;
  const lower = text.toLowerCase().replace(/[?!.]+$/g, "").trim();
  if (/^(?:hey|hi|hello|yo|greetings)(?:[,\s]+(?:edith|e\.d\.i\.t\.h\.?))?$/.test(lower) || /^(?:edith|e\.d\.i\.t\.h\.?)$/.test(lower)) {
    return { reply: `Online and listening, ${callMe}.` };
  }
  if (/^(?:good\s+(?:morning|afternoon|evening)|morning|evening)(?:[,\s]+(?:edith|e\.d\.i\.t\.h\.?))?$/.test(lower)) {
    return { reply: `Systems online and standing by, ${callMe}.` };
  }
  if (/^(?:are you there|you there|edith are you up|can you hear me|status check)$/.test(lower)) {
    return { reply: `Right here, ${callMe}. All systems nominal.` };
  }
  if (/^(?:thanks|thank you|appreciate it)(?:[,\s]+(?:edith|e\.d\.i\.t\.h\.?))?$/.test(lower)) {
    return { reply: `Anytime, ${callMe}.` };
  }
  if (/^(what('?s| is) the time|tell me the time|current time|time right now)$/.test(lower)) {
    const nowStr = (/* @__PURE__ */ new Date()).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return { reply: `It is ${nowStr}, ${callMe}.`, toolName: "instant_clock" };
  }
  if (/^(what('?s| is) today'?s date|what day is it|current date|today'?s date)$/.test(lower)) {
    const dateStr = (/* @__PURE__ */ new Date()).toLocaleDateString([], { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    return { reply: `Today is ${dateStr}, ${callMe}.`, toolName: "instant_clock" };
  }
  const mathMatch = /^(?:what is |calculate |compute |eval )?([0-9.\s]+(?:\s*(?:\+|-|\*|x|times|plus|minus|divided by|over|\/)\s*[0-9.\s]+)+)$/.exec(lower);
  if (mathMatch) {
    const normalized = mathMatch[1].replace(/\btimes\b|\bx\b/g, "*").replace(/\bplus\b/g, "+").replace(/\bminus\b/g, "-").replace(/\bdivided by\b|\bover\b/g, "/");
    const val = safeEvalArithmetic(normalized);
    if (val !== null) {
      return { reply: `That comes to ${val}, ${callMe}.`, toolName: "calculate" };
    }
  }
  return null;
}

// src/lib/slack.ts
function stripSlackCommandText(rawText) {
  return String(rawText || "").replace(/<@[A-Z0-9]+(?:\|[^>]+)?>/gi, " ").replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/gi, "$1").replace(/<(https?:\/\/[^>]+)>/gi, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
}
function isAllowedSlackResponseUrl(rawUrl) {
  const check = isSafePublicUrl(rawUrl);
  if (!check.valid || !check.normalized) return false;
  try {
    const parsed = new URL(check.normalized);
    return parsed.protocol === "https:" && (parsed.hostname === "hooks.slack.com" || parsed.hostname.endsWith(".slack.com"));
  } catch {
    return false;
  }
}
function formatForSlackMrkdwn(text) {
  const converted = String(text || "").replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "<$2|$1>").replace(/\*\*([^*]+)\*\*/g, "*$1*").trim();
  if (converted.length <= 3800) return converted;
  return `${converted.slice(0, 3780)}\u2026`;
}
function buildSlackManifestYaml() {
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

// src/lib/voicePrint.ts
var VOICE_ENROLL_PHRASES = [
  "E.D.I.T.H., run a full diagnostic on all systems.",
  "E.D.I.T.H., what is on my schedule for today?",
  "E.D.I.T.H., override protocol and lock workstation."
];
function cosineSimilarity(a, b) {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}
function compareVoiceSignatures(enrolledVectors, probe, threshold = 0.78) {
  if (!enrolledVectors.length) return { isOwner: true, score: 1 };
  let best = 0;
  for (const v of enrolledVectors) {
    const sim = cosineSimilarity(v, probe);
    if (sim > best) best = sim;
  }
  return { isOwner: best >= threshold, score: Number(best.toFixed(3)) };
}

// src/lib/orbStates.ts
var PARAM_NAMES = [
  "morph",
  "ring",
  "spin",
  "flow",
  "fire",
  "pulse",
  "heat",
  "ember",
  "ripple",
  "glitch",
  "bright",
  "core",
  "effort",
  "energy",
  "flush",
  "scatter"
];
var PARAM_INDEX = Object.fromEntries(PARAM_NAMES.map((n, i) => [n, i]));
var FRAME_MARK = "";
var DEMO_TOUR = [
  ["idle", 2.6],
  ["wake", 1.6],
  ["listen", 2.6],
  ["easy", 2.4],
  ["normal", 2.4],
  ["hard", 3.2],
  ["tool", 2.6],
  ["speak", 3],
  ["success", 1.8],
  ["error", 2]
];
var TOUR_S = DEMO_TOUR.reduce((a, [, d]) => a + d, 0);

// src/server/db.ts
import fs from "fs";
import path from "path";
var DATA_DIR = path.resolve(process.cwd(), ".edith-data");
var STATE_FILE = path.join(DATA_DIR, "state.json");
function todayIsoDate() {
  return (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
}
function createInitialState() {
  const now = Date.now();
  const today = todayIsoDate();
  return {
    bootedAt: now,
    memories: [
      {
        id: "mem-1",
        text: "E.D.I.T.H. neural HUD supports instant voice replies, Vision mode, Apps, and Slack Socket Mode.",
        category: "system",
        createdAt: now - 36e5
      },
      {
        id: "mem-2",
        text: "Sensitive credentials, OTPs, and Luhn-valid card numbers are redacted locally before model inference.",
        category: "security",
        createdAt: now - 18e5
      },
      {
        id: "mem-3",
        text: "Outbound emails, webhooks, and security recon scans require operator approval via the Approval Bell.",
        category: "policy",
        createdAt: now - 9e5
      }
    ],
    reminders: [
      {
        id: "rem-1",
        title: "Review E.D.I.T.H. Apps & Slack bot schedule",
        dueAt: now + 45 * 6e4,
        status: "pending",
        createdAt: now - 6e5
      }
    ],
    calendar: [
      {
        id: "cal-1",
        title: "Architecture Sync & Systems Briefing",
        startTime: "10:00",
        endTime: "10:45",
        date: today,
        location: "Tactical Briefing Room"
      },
      {
        id: "cal-2",
        title: "Security Posture & Redaction Audit",
        startTime: "14:30",
        endTime: "15:15",
        date: today,
        location: "Lab Console"
      }
    ],
    drafts: [],
    actions: [
      {
        id: "act-init",
        ts: Math.floor(now / 1e3) - 120,
        channel: "system",
        tool: "edith_boot",
        args: "{}",
        result: "E.D.I.T.H. neural core initialized with safety redaction and apps registry."
      }
    ],
    approvals: [],
    apps: BUILTIN_APPS.map((a) => ({ ...a })),
    slackEvents: [],
    telemetry: {
      totalCalls: 0,
      lastReplyMs: 0
    },
    voiceprint: {
      enrolled: false,
      vectors: [],
      phrases: VOICE_ENROLL_PHRASES
    }
  };
}
var cachedState = null;
function loadState() {
  if (cachedState) return cachedState;
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, "utf-8");
      const parsed = JSON.parse(raw);
      const base = createInitialState();
      cachedState = {
        bootedAt: typeof parsed.bootedAt === "number" ? parsed.bootedAt : base.bootedAt,
        memories: Array.isArray(parsed.memories) ? parsed.memories : base.memories,
        reminders: Array.isArray(parsed.reminders) ? parsed.reminders : base.reminders,
        calendar: Array.isArray(parsed.calendar) ? parsed.calendar : base.calendar,
        drafts: Array.isArray(parsed.drafts) ? parsed.drafts : base.drafts,
        actions: Array.isArray(parsed.actions) ? parsed.actions : base.actions,
        approvals: Array.isArray(parsed.approvals) ? parsed.approvals : base.approvals,
        apps: Array.isArray(parsed.apps) && parsed.apps.length > 0 ? parsed.apps : base.apps,
        slackEvents: Array.isArray(parsed.slackEvents) ? parsed.slackEvents : base.slackEvents,
        telemetry: {
          totalCalls: parsed.telemetry?.totalCalls ?? 0,
          lastReplyMs: parsed.telemetry?.lastReplyMs ?? 0
        },
        voiceprint: parsed.voiceprint ?? base.voiceprint
      };
      return cachedState;
    }
  } catch {
  }
  cachedState = createInitialState();
  saveState();
  return cachedState;
}
function saveState() {
  if (!cachedState) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(STATE_FILE, JSON.stringify(cachedState, null, 2), "utf-8");
  } catch {
  }
}
function recordAction(channel, tool, args, result, redacted = false) {
  const s = loadState();
  const entry = {
    id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts: Math.floor(Date.now() / 1e3),
    channel,
    tool,
    args: typeof args === "string" ? args : JSON.stringify(args ?? {}),
    result: result.slice(0, 400),
    redacted
  };
  s.actions.unshift(entry);
  if (s.actions.length > 500) s.actions.length = 500;
  saveState();
  return entry;
}

// src/server/tools.ts
import fs3 from "fs";
import os from "os";

// src/lib/localContext.ts
function computeSystemHealthScore(metrics) {
  const cpuHeadroom = Math.max(0, Math.min(100, 100 - metrics.cpuPct));
  const ramHeadroom = Math.max(0, Math.min(100, 100 - metrics.ramPct));
  const diskHeadroom = Math.max(0, Math.min(100, metrics.diskFreePct));
  const aiScore = metrics.hasAiLink ? 100 : 25;
  return Math.round(cpuHeadroom * 0.25 + ramHeadroom * 0.35 + diskHeadroom * 0.15 + aiScore * 0.25);
}
function computeBrainSpeedScore(lastReplyMs) {
  if (!lastReplyMs || lastReplyMs <= 0) return 96;
  if (lastReplyMs <= 350) return 98;
  if (lastReplyMs <= 900) return 90;
  if (lastReplyMs <= 1800) return 78;
  if (lastReplyMs <= 3500) return 62;
  return 45;
}

// src/server/eventBus.ts
var MAX_HISTORY = 250;
var EdithEventBus = class {
  constructor() {
    this.history = [];
    this.listeners = /* @__PURE__ */ new Set();
  }
  publish(type, payload = {}, source = "edith") {
    const ev = {
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type,
      ts: Date.now(),
      source,
      payload
    };
    this.history.unshift(ev);
    if (this.history.length > MAX_HISTORY) {
      this.history.length = MAX_HISTORY;
    }
    for (const listener of this.listeners) {
      try {
        listener(ev);
      } catch {
      }
    }
    return ev;
  }
  subscribe(listener) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  getRecent(limit = 100, typeFilter) {
    const items = typeFilter ? this.history.filter((e) => e.type === typeFilter) : this.history;
    return items.slice(0, Math.max(1, Math.min(MAX_HISTORY, limit)));
  }
  count() {
    return this.history.length;
  }
  clear() {
    this.history = [];
  }
};
var eventBus = new EdithEventBus();
eventBus.publish("telemetry_record", {
  component: "event_bus",
  message: "OpenUltron-architecture EventBus initialized"
}, "system");

// src/server/knowledgeStore.ts
import fs2 from "fs";
import path2 from "path";

// src/lib/openUltronCore.ts
function chunkDocumentText(text, opts = {}) {
  const chunkSize = Math.max(120, opts.chunkSize ?? 520);
  const overlap = Math.min(Math.floor(chunkSize / 2), Math.max(0, opts.overlap ?? 80));
  const clean = text.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [clean];
  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + chunkSize);
    if (end < clean.length) {
      const lastPara = clean.lastIndexOf("\n\n", end);
      const lastSentence = clean.lastIndexOf(". ", end);
      const lastSpace = clean.lastIndexOf(" ", end);
      if (lastPara > start + chunkSize * 0.45) {
        end = lastPara + 2;
      } else if (lastSentence > start + chunkSize * 0.45) {
        end = lastSentence + 2;
      } else if (lastSpace > start + chunkSize * 0.45) {
        end = lastSpace + 1;
      }
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}
var STOPWORDS = /* @__PURE__ */ new Set([
  "the",
  "is",
  "at",
  "which",
  "on",
  "and",
  "a",
  "an",
  "for",
  "to",
  "of",
  "in",
  "with",
  "by",
  "from",
  "as",
  "it",
  "that",
  "this",
  "be",
  "are",
  "was"
]);
function tokenizeSearchTerms(text) {
  return text.toLowerCase().replace(/[^a-z0-9_.-]+/g, " ").split(/\s+/).filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}
function searchKnowledgeChunks(chunks, query, topK = 5) {
  const terms = Array.from(new Set(tokenizeSearchTerms(query)));
  if (terms.length === 0 || chunks.length === 0) return [];
  const docFreq = /* @__PURE__ */ new Map();
  for (const ch of chunks) {
    const lower = ch.text.toLowerCase();
    for (const term of terms) {
      if (lower.includes(term)) {
        docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
      }
    }
  }
  const hits = [];
  const totalDocs = chunks.length;
  for (const ch of chunks) {
    const lower = ch.text.toLowerCase();
    const titleLower = ch.sourceName.toLowerCase();
    const matchedTerms = [];
    let score = 0;
    for (const term of terms) {
      const idf = Math.log(1 + (totalDocs + 1) / ((docFreq.get(term) ?? 0) + 0.5));
      let tf = 0;
      let idx = lower.indexOf(term);
      while (idx !== -1) {
        tf += 1;
        idx = lower.indexOf(term, idx + term.length);
      }
      if (tf > 0) {
        matchedTerms.push(term);
        score += (1 + Math.log(tf)) * idf;
      }
      if (titleLower.includes(term)) {
        if (!matchedTerms.includes(term)) matchedTerms.push(term);
        score += 1.4 * idf;
      }
    }
    if (score > 0) {
      hits.push({ chunk: ch, score: Number(score.toFixed(3)), matchedTerms });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, Math.max(1, topK));
}
function buildWorkflowStages(nodes) {
  if (nodes.length === 0) {
    return { valid: false, stages: [], error: "Workflow must contain at least one step." };
  }
  const byId = /* @__PURE__ */ new Map();
  for (const n of nodes) {
    if (!n.id.trim()) return { valid: false, stages: [], error: "Every workflow node requires an ID." };
    if (byId.has(n.id)) return { valid: false, stages: [], error: `Duplicate node ID: ${n.id}` };
    byId.set(n.id, n);
  }
  const inDegree = /* @__PURE__ */ new Map();
  const dependents = /* @__PURE__ */ new Map();
  for (const n of nodes) {
    inDegree.set(n.id, 0);
    dependents.set(n.id, []);
  }
  for (const n of nodes) {
    for (const dep of n.dependsOn) {
      if (!byId.has(dep)) {
        return { valid: false, stages: [], error: `Node "${n.id}" depends on unknown node "${dep}".` };
      }
      if (dep === n.id) {
        return { valid: false, stages: [], error: `Node "${n.id}" cannot depend on itself.` };
      }
      inDegree.set(n.id, (inDegree.get(n.id) ?? 0) + 1);
      dependents.get(dep).push(n.id);
    }
  }
  const stages = [];
  let remaining = nodes.length;
  let frontier = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0);
  while (frontier.length > 0) {
    stages.push(frontier);
    remaining -= frontier.length;
    const nextFrontier = [];
    for (const node of frontier) {
      for (const childId of dependents.get(node.id) ?? []) {
        const nextDeg = (inDegree.get(childId) ?? 1) - 1;
        inDegree.set(childId, nextDeg);
        if (nextDeg === 0) {
          nextFrontier.push(byId.get(childId));
        }
      }
    }
    frontier = nextFrontier;
  }
  if (remaining > 0) {
    return { valid: false, stages: [], error: "Workflow graph contains a cyclic dependency." };
  }
  return { valid: true, stages };
}
function interpolateWorkflowTemplate(template, initialInput, outputs) {
  return template.replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_m, key) => {
    if (key === "input") return initialInput;
    return outputs[key] ?? "";
  });
}
var AGENT_TEMPLATES = [
  {
    id: "deep-researcher",
    name: "Deep Researcher",
    role: "Intelligence & Knowledge Synthesis",
    description: "Combines Knowledge Store chunks, Wikipedia, GitHub, and live web pages into cited briefs.",
    systemPrompt: "You are E.D.I.T.H. Deep Research Agent. Synthesize verified facts from the Knowledge Store and live tools cleanly with actionable takeaways.",
    defaultTools: ["search_knowledge", "wiki_lookup", "fetch_webpage", "github_lookup"],
    schedule: "manual"
  },
  {
    id: "code-reviewer",
    name: "Code & Repo Analyst",
    role: "Repository Telemetry & Engineering Review",
    description: "Inspects GitHub repositories, technical specs, and stored architectural documents.",
    systemPrompt: "You are E.D.I.T.H. Engineering Analyst. Inspect repositories, evaluate trade-offs, and provide concrete architectural guidance.",
    defaultTools: ["github_lookup", "search_knowledge", "fetch_webpage", "calculate"],
    schedule: "manual"
  },
  {
    id: "security-auditor",
    name: "Security Posture Auditor",
    role: "Defensive Reconnaissance & Policy Guard",
    description: "Runs approval-gated HTTP posture audits, checks policies, and highlights security gaps.",
    systemPrompt: "You are E.D.I.T.H. Security Auditor. Focus on defensive posture, TLS/HSTS/CSP compliance, and least-privilege recommendations.",
    defaultTools: ["security_recon_scan", "search_knowledge", "run_system_check"],
    schedule: "manual"
  },
  {
    id: "monitor-operative",
    name: "Ops & Briefing Operative",
    role: "Daily Telemetry, Markets & Schedule Ops",
    description: "Tracks weather, crypto/FX rates, calendar events, reminders, and dispatches tactical summaries.",
    systemPrompt: "You are E.D.I.T.H. Operations Operative. Deliver crisp, high-signal operational briefings covering schedule, environment, and market telemetry.",
    defaultTools: ["get_weather", "get_market_price", "get_calendar_events", "list_reminders", "run_system_check"],
    schedule: "0 9 * * *"
  }
];
var BUILTIN_SKILLS = [
  {
    id: "skill-daily-digest",
    name: "daily-digest",
    category: "productivity",
    description: "Compiles calendar events, pending reminders, system health, and recent memories into an executive brief.",
    promptTemplate: "Compile a crisp daily tactical digest from my calendar, pending reminders, system status, and stored memories. Focus: {{input}}",
    preferredTools: ["get_calendar_events", "list_reminders", "recall_memories", "run_system_check"],
    builtin: true,
    usageCount: 0,
    lastRunAt: null
  },
  {
    id: "skill-topic-research",
    name: "topic-research",
    category: "research",
    description: "Researches a topic using Wikipedia, Knowledge Store chunks, and GitHub repositories.",
    promptTemplate: 'Research "{{input}}" thoroughly using Knowledge Store documents, Wikipedia, and GitHub if relevant. Present key findings.',
    preferredTools: ["search_knowledge", "wiki_lookup", "github_lookup"],
    builtin: true,
    usageCount: 0,
    lastRunAt: null
  },
  {
    id: "skill-web-summarize",
    name: "web-summarize",
    category: "research",
    description: "Fetches a public URL and extracts a concise structured summary and action items.",
    promptTemplate: "Fetch and summarize the public webpage {{input}}, extracting core takeaways and key facts.",
    preferredTools: ["fetch_webpage", "ingest_knowledge"],
    builtin: true,
    usageCount: 0,
    lastRunAt: null
  },
  {
    id: "skill-security-scan",
    name: "security-scan",
    category: "security",
    description: "Stages an approval-gated HTTP security header & TLS posture inspection on a target domain.",
    promptTemplate: "Run a defensive security posture check on {{input}} and summarize any missing headers or risks.",
    preferredTools: ["security_recon_scan", "search_knowledge"],
    builtin: true,
    usageCount: 0,
    lastRunAt: null
  },
  {
    id: "skill-knowledge-extract",
    name: "knowledge-extract",
    category: "engineering",
    description: "Searches indexed data sources and extracts structured facts into long-term memory.",
    promptTemplate: 'Search the Knowledge Store for "{{input}}" and extract the most important facts clearly.',
    preferredTools: ["search_knowledge", "remember_fact"],
    builtin: true,
    usageCount: 0,
    lastRunAt: null
  }
];
var BUILTIN_WORKFLOWS = [
  {
    id: "wf-morning-brief",
    name: "Morning Tactical Briefing",
    description: "Checks live diagnostics & knowledge vault, synthesizes an executive summary, and archives an action log.",
    nodes: [
      {
        id: "step_system",
        label: "System & Schedule Check",
        kind: "tool_call",
        target: "run_system_check",
        promptTemplate: "{}",
        dependsOn: []
      },
      {
        id: "step_knowledge",
        label: "Query Knowledge Vault",
        kind: "knowledge_search",
        target: "knowledge",
        promptTemplate: "{{input}}",
        dependsOn: []
      },
      {
        id: "step_brief",
        label: "Synthesize Briefing",
        kind: "agent_run",
        target: "agent-ops",
        promptTemplate: 'Generate a crisp briefing for "{{input}}". System snapshot: {{step_system}}. Knowledge hits: {{step_knowledge}}.',
        dependsOn: ["step_system", "step_knowledge"]
      }
    ],
    lastRunAt: null,
    runCount: 0
  },
  {
    id: "wf-intel-pipeline",
    name: "Intel Recon & Archive Pipeline",
    description: "Searches indexed sources, runs the Deep Researcher agent, and saves key findings to memory.",
    nodes: [
      {
        id: "gather_docs",
        label: "Retrieve Indexed Context",
        kind: "knowledge_search",
        target: "knowledge",
        promptTemplate: "{{input}}",
        dependsOn: []
      },
      {
        id: "analyze",
        label: "Deep Research Synthesis",
        kind: "agent_run",
        target: "agent-researcher",
        promptTemplate: 'Investigate "{{input}}" with stored context: {{gather_docs}}',
        dependsOn: ["gather_docs"]
      },
      {
        id: "archive_memory",
        label: "Archive Key Insight",
        kind: "tool_call",
        target: "remember_fact",
        promptTemplate: "Workflow intel on {{input}}: {{analyze}}",
        dependsOn: ["analyze"]
      }
    ],
    lastRunAt: null,
    runCount: 0
  }
];
function validateOllamaEndpoint(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return { valid: false, reason: "Endpoint URL is required" };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { valid: false, reason: "Only http:// and https:// endpoints are allowed" };
    }
    return { valid: true, normalized: parsed.origin + parsed.pathname.replace(/\/+$/, "") };
  } catch {
    return { valid: false, reason: "Invalid URL format" };
  }
}

// src/server/knowledgeStore.ts
var DATA_DIR2 = path2.resolve(process.cwd(), ".edith-data");
var KNOWLEDGE_FILE = path2.join(DATA_DIR2, "knowledge.json");
function createSeedKnowledge() {
  const now = Date.now();
  const seedId = "src-edith-core";
  const seedBody = "E.D.I.T.H. (Even Dead, I'm The Hero) combines the OpenUltron multi-agent architecture with an interactive Neural Voice HUD (Orb Standby + Sentinel 3D Awaken Mode). Inference runs independently across NVIDIA NIM (Nemotron 3.5 Lightning / Bolt / SystemOne decision-8b), Google Gemini (Flash Lite / Hydrogen / 3.5 Transcribe STT / 3.8 TTS), or a configured Ollama gateway. Safety guardrails redact API keys, OTPs, and Luhn-valid cards before model inference, and high-risk actions pause in the Approval Bell. Connected channels include Slack Socket Mode (@EDITH / /edith) and Telegram Bot Channel, while the Data Sources Knowledge Store indexes notes, files, web pages, and GitHub repositories for instant retrieval.";
  const rawChunks = chunkDocumentText(seedBody);
  const chunks = rawChunks.map((text, idx) => ({
    id: `chk-${seedId}-${idx}`,
    sourceId: seedId,
    sourceName: "E.D.I.T.H. Architecture Brief",
    index: idx,
    text,
    tokens: Math.ceil(text.length / 4),
    createdAt: now
  }));
  return {
    sources: [
      {
        id: seedId,
        name: "E.D.I.T.H. Architecture Brief",
        kind: "note",
        locator: "builtin://architecture-brief",
        status: "synced",
        itemsSynced: 1,
        chunkCount: chunks.length,
        cursor: `rev-${now}`,
        lastSyncAt: now,
        createdAt: now
      }
    ],
    chunks
  };
}
var cachedKnowledge = null;
function loadKnowledge() {
  if (cachedKnowledge) return cachedKnowledge;
  try {
    if (fs2.existsSync(KNOWLEDGE_FILE)) {
      const parsed = JSON.parse(fs2.readFileSync(KNOWLEDGE_FILE, "utf-8"));
      if (Array.isArray(parsed.sources) && Array.isArray(parsed.chunks)) {
        cachedKnowledge = { sources: parsed.sources, chunks: parsed.chunks };
        return cachedKnowledge;
      }
    }
  } catch {
  }
  cachedKnowledge = createSeedKnowledge();
  saveKnowledge();
  return cachedKnowledge;
}
function saveKnowledge() {
  if (!cachedKnowledge) return;
  try {
    if (!fs2.existsSync(DATA_DIR2)) fs2.mkdirSync(DATA_DIR2, { recursive: true });
    fs2.writeFileSync(KNOWLEDGE_FILE, JSON.stringify(cachedKnowledge, null, 2), "utf-8");
  } catch {
  }
}
function getKnowledgeOverview() {
  const db = loadKnowledge();
  const totalTokens = db.chunks.reduce((acc, c) => acc + c.tokens, 0);
  return {
    sources: db.sources,
    stats: {
      sourceCount: db.sources.length,
      chunkCount: db.chunks.length,
      totalTokens,
      syncedCount: db.sources.filter((s) => s.status === "synced").length
    },
    recentChunks: db.chunks.slice(0, 30)
  };
}
function ingestContentIntoSource(opts) {
  const db = loadKnowledge();
  const now = Date.now();
  const safeName = redactSecrets(opts.name).redacted.trim() || "Untitled Source";
  const safeContent = redactSecrets(opts.content).redacted.trim();
  if (!safeContent) {
    throw new Error("Cannot index empty document content.");
  }
  const pieces = chunkDocumentText(safeContent);
  const sourceId = opts.sourceId || `src-${now}-${Math.random().toString(36).slice(2, 6)}`;
  db.chunks = db.chunks.filter((c) => c.sourceId !== sourceId);
  const newChunks = pieces.map((text, index) => ({
    id: `chk-${sourceId}-${index}-${Math.random().toString(36).slice(2, 5)}`,
    sourceId,
    sourceName: safeName,
    index,
    text,
    tokens: Math.ceil(text.length / 4),
    createdAt: now
  }));
  db.chunks.unshift(...newChunks);
  if (db.chunks.length > 2e3) db.chunks.length = 2e3;
  let source = db.sources.find((s) => s.id === sourceId);
  if (source) {
    source.name = safeName;
    source.locator = opts.locator;
    source.status = "synced";
    source.itemsSynced += 1;
    source.chunkCount = newChunks.length;
    source.cursor = `sync-${now}`;
    source.lastSyncAt = now;
    delete source.lastError;
  } else {
    source = {
      id: sourceId,
      name: safeName,
      kind: opts.kind,
      locator: opts.locator,
      status: "synced",
      itemsSynced: 1,
      chunkCount: newChunks.length,
      cursor: `sync-${now}`,
      lastSyncAt: now,
      createdAt: now
    };
    db.sources.unshift(source);
  }
  saveKnowledge();
  eventBus.publish("memory_store", {
    sourceId: source.id,
    name: source.name,
    kind: source.kind,
    chunks: newChunks.length
  }, "knowledge_store");
  recordAction("knowledge", "ingest_knowledge", { name: source.name, kind: source.kind }, `Indexed ${newChunks.length} chunks from "${source.name}"`);
  return { source, chunksAdded: newChunks.length };
}
async function fetchRemoteTextForConnector(kind, locator) {
  if (kind === "github_repo") {
    const slug = locator.replace(/^https?:\/\/github\.com\//i, "").replace(/\/+$/, "").trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) {
      throw new Error("GitHub repository must be in owner/repo format.");
    }
    const headers = { "User-Agent": "EDITH-Connector/1.0", Accept: "application/vnd.github+json" };
    const [metaRes, readmeRes] = await Promise.all([
      fetch(`https://api.github.com/repos/${slug}`, { headers, signal: AbortSignal.timeout(7e3) }),
      fetch(`https://api.github.com/repos/${slug}/readme`, {
        headers: { ...headers, Accept: "application/vnd.github.raw+json" },
        signal: AbortSignal.timeout(7e3)
      })
    ]);
    const meta = metaRes.ok ? await metaRes.json() : {};
    const readme = readmeRes.ok ? await readmeRes.text() : "";
    const summary = [
      `Repository: ${slug}`,
      meta.description ? `Description: ${String(meta.description)}` : "",
      meta.language ? `Language: ${String(meta.language)}` : "",
      typeof meta.stargazers_count === "number" ? `Stars: ${meta.stargazers_count}` : "",
      readme ? `
${readme.slice(0, 12e3)}` : ""
    ].filter(Boolean).join("\n");
    if (!summary.trim()) throw new Error(`Unable to fetch GitHub repository ${slug}`);
    return summary;
  }
  const urlCheck = isSafePublicUrl(locator);
  if (!urlCheck.valid || !urlCheck.normalized) {
    throw new Error(urlCheck.reason || "Invalid or private URL blocked by SSRF guard");
  }
  const res = await fetch(urlCheck.normalized, {
    headers: { "User-Agent": "EDITH-SyncEngine/1.0" },
    signal: AbortSignal.timeout(8e3)
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${urlCheck.normalized}`);
  }
  const raw = await res.text();
  if (kind === "rss_feed") {
    const titles = Array.from(raw.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)).map((m) => stripHtmlToText(m[1], 240)).filter(Boolean).slice(0, 20);
    const descs = Array.from(raw.matchAll(/<description[^>]*>([\s\S]*?)<\/description>/gi)).map((m) => stripHtmlToText(m[1], 320)).filter(Boolean).slice(0, 20);
    const combined = titles.map((t, i) => `\u2022 ${t}${descs[i] ? ` \u2014 ${descs[i]}` : ""}`).join("\n");
    return combined || stripHtmlToText(raw, 12e3);
  }
  return stripHtmlToText(raw, 14e3);
}
async function addAndSyncConnector(opts) {
  const kind = opts.kind;
  const cleanName = redactSecrets(String(opts.name || "")).redacted.trim();
  const locator = String(opts.locator || "").trim();
  if (kind === "note" || kind === "file") {
    const text = String(opts.content || "").trim();
    if (!text) throw new Error("Text or file content is required.");
    return ingestContentIntoSource({
      name: cleanName || (kind === "file" ? locator || "Uploaded File" : "Operator Note"),
      kind,
      locator: locator || `${kind}://${Date.now()}`,
      content: text
    });
  }
  if (!locator) throw new Error("URL or repository slug is required.");
  eventBus.publish("connector_sync_start", { kind, locator, name: cleanName }, "sync_engine");
  try {
    const fetched = await fetchRemoteTextForConnector(kind, locator);
    const result = ingestContentIntoSource({
      name: cleanName || locator,
      kind,
      locator,
      content: fetched
    });
    eventBus.publish("connector_sync_end", {
      sourceId: result.source.id,
      chunks: result.chunksAdded,
      status: "synced"
    }, "sync_engine");
    return result;
  } catch (err) {
    eventBus.publish("connector_sync_end", {
      kind,
      locator,
      status: "error",
      error: err.message
    }, "sync_engine");
    throw err;
  }
}
async function syncExistingConnector(sourceId) {
  const db = loadKnowledge();
  const existing = db.sources.find((s) => s.id === sourceId);
  if (!existing) throw new Error("Data source not found");
  if (existing.kind === "note" || existing.kind === "file") {
    const existingText = db.chunks.filter((c) => c.sourceId === existing.id).sort((a, b) => a.index - b.index).map((c) => c.text).join("\n\n");
    if (!existingText) throw new Error("No stored content to re-index for this source.");
    return ingestContentIntoSource({
      sourceId: existing.id,
      name: existing.name,
      kind: existing.kind,
      locator: existing.locator,
      content: existingText
    });
  }
  existing.status = "syncing";
  saveKnowledge();
  eventBus.publish("connector_sync_start", { sourceId: existing.id, kind: existing.kind, locator: existing.locator }, "sync_engine");
  try {
    const text = await fetchRemoteTextForConnector(existing.kind, existing.locator);
    const res = ingestContentIntoSource({
      sourceId: existing.id,
      name: existing.name,
      kind: existing.kind,
      locator: existing.locator,
      content: text
    });
    eventBus.publish("connector_sync_end", { sourceId: existing.id, chunks: res.chunksAdded, status: "synced" }, "sync_engine");
    return res;
  } catch (err) {
    existing.status = "error";
    existing.lastError = err.message;
    saveKnowledge();
    eventBus.publish("connector_sync_end", { sourceId: existing.id, status: "error", error: existing.lastError }, "sync_engine");
    throw err;
  }
}
function deleteKnowledgeSource(sourceId) {
  const db = loadKnowledge();
  const before = db.sources.length;
  db.sources = db.sources.filter((s) => s.id !== sourceId);
  db.chunks = db.chunks.filter((c) => c.sourceId !== sourceId);
  if (db.sources.length === before) return false;
  saveKnowledge();
  recordAction("knowledge", "delete_source", { sourceId }, `Removed knowledge source ${sourceId}`);
  return true;
}
function searchKnowledge(query, topK = 5) {
  const db = loadKnowledge();
  const hits = searchKnowledgeChunks(db.chunks, query, topK);
  eventBus.publish("memory_retrieve", {
    query: redactSecrets(query).redacted.slice(0, 120),
    hits: hits.length
  }, "knowledge_store");
  return hits;
}

// src/server/tools.ts
var EDITH_FUNCTION_TOOLS = [
  {
    type: "function",
    name: "remember_fact",
    description: "Store an important personal fact, preference, or project detail in E.D.I.T.H. long-term memory.",
    parameters: {
      type: "object",
      properties: {
        fact: { type: "string", description: "The fact or note to remember." },
        category: { type: "string", description: "Category such as personal, project, preference, or note." }
      },
      required: ["fact"]
    }
  },
  {
    type: "function",
    name: "recall_memories",
    description: "Search stored E.D.I.T.H. memories matching a query or return recent memories.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword or topic to search in memory." }
      }
    }
  },
  {
    type: "function",
    name: "forget_memory",
    description: "Delete a stored memory matching a keyword or phrase.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Phrase or keyword identifying the memory to remove." }
      },
      required: ["query"]
    }
  },
  {
    type: "function",
    name: "set_reminder",
    description: "Set a timed reminder for the user.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "What to remind the user about." },
        in_minutes: { type: "number", description: "Minutes from now when the reminder should fire." }
      },
      required: ["title"]
    }
  },
  {
    type: "function",
    name: "list_reminders",
    description: "List active or upcoming reminders.",
    parameters: {
      type: "object",
      properties: {}
    }
  },
  {
    type: "function",
    name: "get_calendar_events",
    description: "Read upcoming calendar events from the workspace schedule.",
    parameters: {
      type: "object",
      properties: {
        date: { type: "string", description: "Optional YYYY-MM-DD date filter." }
      }
    }
  },
  {
    type: "function",
    name: "create_calendar_event",
    description: "Add a new event to the workspace calendar.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Title of the event." },
        start_time: { type: "string", description: "Start time in HH:MM 24h format." },
        end_time: { type: "string", description: "End time in HH:MM 24h format." },
        location: { type: "string", description: "Optional location or link." }
      },
      required: ["title", "start_time"]
    }
  },
  {
    type: "function",
    name: "draft_email",
    description: "Create an email draft. Never sends automatically without explicit send_email approval.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient email address." },
        subject: { type: "string", description: "Email subject." },
        body: { type: "string", description: "Email message body." }
      },
      required: ["to", "subject", "body"]
    }
  },
  {
    type: "function",
    name: "send_email",
    description: "Request approval to send an outbound email. Always enters the Approval Gate before dispatch.",
    parameters: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient email address." },
        subject: { type: "string", description: "Email subject." },
        body: { type: "string", description: "Email message body." }
      },
      required: ["to", "subject", "body"]
    }
  },
  {
    type: "function",
    name: "run_system_check",
    description: "Check live CPU, RAM, uptime, voiceprint, and armed apps status.",
    parameters: {
      type: "object",
      properties: {}
    }
  },
  {
    type: "function",
    name: "security_recon_scan",
    description: "Request approval to inspect HTTP security headers and posture for an authorized target domain.",
    parameters: {
      type: "object",
      properties: {
        target: { type: "string", description: "Authorized hostname or URL to inspect (e.g. example.com)." }
      },
      required: ["target"]
    }
  },
  {
    type: "function",
    name: "calculate",
    description: "Evaluate a numeric mathematical expression accurately.",
    parameters: {
      type: "object",
      properties: {
        expression: { type: "string", description: "Arithmetic expression such as (42 * 1.18) + 15." }
      },
      required: ["expression"]
    }
  },
  {
    type: "function",
    name: "get_weather",
    description: "Fetch real-time weather telemetry (temperature, wind, humidity, forecast) for any city.",
    parameters: {
      type: "object",
      properties: {
        location: { type: "string", description: "City name such as Tokyo, London, New York, or Mumbai." }
      },
      required: ["location"]
    }
  },
  {
    type: "function",
    name: "fetch_webpage",
    description: "Fetch and read plain-text contents from a public https webpage URL.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public https:// URL to fetch and read." }
      },
      required: ["url"]
    }
  },
  {
    type: "function",
    name: "github_lookup",
    description: "Look up live GitHub repository telemetry (stars, description, language, issues) or search repos.",
    parameters: {
      type: "object",
      properties: {
        repo_or_query: { type: "string", description: "Repo slug like owner/name or a search term." }
      },
      required: ["repo_or_query"]
    }
  },
  {
    type: "function",
    name: "get_market_price",
    description: "Get live cryptocurrency or currency exchange market rates.",
    parameters: {
      type: "object",
      properties: {
        symbol: { type: "string", description: "Asset symbol or name like bitcoin, ethereum, solana, or usd/inr." },
        vs_currency: { type: "string", description: "Quote currency such as usd, eur, or inr (defaults to usd)." }
      },
      required: ["symbol"]
    }
  },
  {
    type: "function",
    name: "wiki_lookup",
    description: "Fetch a concise factual summary from Wikipedia for a topic or entity.",
    parameters: {
      type: "object",
      properties: {
        topic: { type: "string", description: "Topic, person, technology, or place to look up." }
      },
      required: ["topic"]
    }
  },
  {
    type: "function",
    name: "run_custom_app",
    description: "Execute or launch an installed custom Webhook or Web App Launcher installed in E.D.I.T.H. Apps.",
    parameters: {
      type: "object",
      properties: {
        app_id_or_name: { type: "string", description: "Installed app ID or app name (e.g. YouTube Media Launcher)." },
        query: { type: "string", description: "Payload text or search query to send to the app." }
      },
      required: ["app_id_or_name"]
    }
  },
  {
    type: "function",
    name: "search_knowledge",
    description: "Search indexed Data Sources & Knowledge Store chunks for documents, notes, crawled web pages, or GitHub READMEs.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query to match against indexed Knowledge Store chunks." },
        top_k: { type: "number", description: "Maximum matching chunks to return (default 4)." }
      },
      required: ["query"]
    }
  },
  {
    type: "function",
    name: "ingest_knowledge",
    description: "Index a new note or document snippet into the E.D.I.T.H. Knowledge Store for future semantic retrieval.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Descriptive title for this knowledge entry." },
        content: { type: "string", description: "Document or note text to chunk and index." }
      },
      required: ["title", "content"]
    }
  }
];
function computeMachineStats() {
  const s = loadState();
  const totalMem = os.totalmem() / (1024 * 1024 * 1024);
  const freeMem = os.freemem() / (1024 * 1024 * 1024);
  const usedMem = Math.max(0.2, totalMem - freeMem);
  const cpus = os.cpus();
  const cpuCount = cpus.length || 1;
  const load1 = os.loadavg()[0] ?? 0.25;
  const cpuPct = Math.min(98, Math.max(4, Math.round(load1 / cpuCount * 100) || 14));
  const ramPct = Math.round(usedMem / totalMem * 100);
  let diskFreePct = 72;
  try {
    const stat = fs3.statfsSync(process.cwd());
    if (stat && stat.blocks > 0) {
      diskFreePct = Math.max(1, Math.min(99, Math.round(stat.bavail / stat.blocks * 100)));
    }
  } catch {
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
    hasAiLink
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
    uptime_s: Math.floor((Date.now() - s.bootedAt) / 1e3),
    reply_ms: s.telemetry.lastReplyMs,
    totalCalls: s.telemetry.totalCalls,
    hostArch: `${os.platform()} \xB7 ${os.arch()}`,
    cpuModel: (cpus[0]?.model || "Neural Compute Unit").trim(),
    model: hasNvidia ? "nvidia/nemotron-3.5-lightning-30b-a3b" : "gemini-3.5-flash-lite",
    providers: { nvidia: hasNvidia, gemini: hasGemini },
    appsArmed: enabledAppsCount,
    appsTotal: s.apps.length,
    memoriesCount: s.memories.length,
    remindersPending: s.reminders.filter((r) => r.status === "pending").length,
    actions: s.actions.slice(0, 8),
    voiceEnrolled: s.voiceprint.enrolled,
    pendingApprovals: s.approvals.filter((a) => a.status === "pending").length
  };
}
async function runSafeReconScan(targetRaw) {
  const cleanHost = targetRaw.replace(/^https?:\/\//i, "").split("/")[0].trim() || "example.com";
  const url = `https://${cleanHost}`;
  const findings = [];
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(url, { method: "HEAD", signal: controller.signal });
    clearTimeout(timer);
    const headers = res.headers;
    if (!headers.get("strict-transport-security")) {
      findings.push({
        severity: "medium",
        title: "Missing Strict-Transport-Security (HSTS) header",
        target: cleanHost,
        detail: "HSTS header was not observed on HTTPS response."
      });
    }
    if (!headers.get("content-security-policy")) {
      findings.push({
        severity: "medium",
        title: "Missing Content-Security-Policy header",
        target: cleanHost,
        detail: "No CSP directive returned in response headers."
      });
    }
    if (!headers.get("x-frame-options")) {
      findings.push({
        severity: "low",
        title: "Missing X-Frame-Options clickjacking defense",
        target: cleanHost,
        detail: "Header X-Frame-Options not detected."
      });
    }
    const serverHeader = headers.get("server");
    if (serverHeader) {
      findings.push({
        severity: "info",
        title: `Server banner exposed: ${serverHeader}`,
        target: cleanHost,
        detail: "HTTP Server header reveals platform fingerprint."
      });
    }
    findings.push({
      severity: "info",
      title: `HTTPS reachable (HTTP ${res.status})`,
      target: cleanHost,
      detail: "TLS endpoint responded to passive header audit."
    });
  } catch {
    findings.push({
      severity: "info",
      title: `Passive posture audit queued (offline/unreachable: ${cleanHost})`,
      target: cleanHost,
      detail: "Network probe timed out or target unreachable from container."
    });
  }
  const counts = {};
  for (const f of findings) counts[f.severity] = (counts[f.severity] || 0) + 1;
  recordAction("security", "security_recon_scan", { target: cleanHost }, `Found ${findings.length} posture items on ${cleanHost}`);
  return { findings, counts };
}
function safeMathEval(expr) {
  const sanitized = expr.replace(/[^0-9+\-*/().%\s]/g, "");
  if (!sanitized.trim()) throw new Error("Invalid math expression");
  const fn = new Function(`"use strict"; return (${sanitized});`);
  const val = fn();
  if (typeof val !== "number" || !Number.isFinite(val)) throw new Error("Non-finite result");
  return val;
}
function weatherCodeLabel(code) {
  if (code === 0) return "Clear sky";
  if (code <= 3) return "Partly cloudy";
  if (code <= 48) return "Foggy";
  if (code <= 67) return "Rain";
  if (code <= 77) return "Snow";
  if (code <= 82) return "Rain showers";
  if (code >= 95) return "Thunderstorm";
  return "Variable conditions";
}
async function runCustomAppExecution(appIdOrName, query) {
  const s = loadState();
  const needle = appIdOrName.toLowerCase().trim();
  const app = s.apps.find(
    (a) => a.id.toLowerCase() === needle || a.name.toLowerCase().includes(needle)
  );
  if (!app) {
    return { error: `No installed app matched "${appIdOrName}"` };
  }
  if (!app.enabled) {
    return { error: `${app.name} is currently disabled. Enable it in Apps first.` };
  }
  app.usageCount += 1;
  app.lastUsedAt = Date.now();
  if (app.kind === "launcher" && app.endpointUrl) {
    const targetUrl = app.endpointUrl.includes("{{query}}") ? app.endpointUrl.replace(/\{\{query\}\}/g, encodeURIComponent(query || app.samplePrompt)) : app.endpointUrl;
    const check = isSafePublicUrl(targetUrl);
    if (!check.valid) return { error: check.reason };
    saveState();
    return {
      launched: true,
      appName: app.name,
      launchUrl: check.normalized,
      summary: `Ready to open ${app.name}: ${check.normalized}`
    };
  }
  if (app.kind === "webhook" && app.endpointUrl) {
    const check = isSafePublicUrl(app.endpointUrl);
    if (!check.valid || !check.normalized) return { error: check.reason || "Unsafe endpoint URL" };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 6e3);
    try {
      const method = app.httpMethod || "POST";
      const url = method === "GET" && query ? `${check.normalized}${check.normalized.includes("?") ? "&" : "?"}q=${encodeURIComponent(query)}` : check.normalized;
      const res = await fetch(url, {
        method,
        signal: ac.signal,
        headers: method === "POST" ? { "Content-Type": "application/json" } : void 0,
        body: method === "POST" ? JSON.stringify({ source: "E.D.I.T.H.", app: app.name, query, ts: Date.now() }) : void 0
      });
      clearTimeout(timer);
      const bodyPreview = (await res.text()).slice(0, 400);
      saveState();
      return {
        executed: res.ok,
        status: res.status,
        appName: app.name,
        responsePreview: bodyPreview || `HTTP ${res.status}`
      };
    } catch (err) {
      clearTimeout(timer);
      return { error: `Webhook request failed: ${err.message}` };
    }
  }
  saveState();
  return { ready: true, appName: app.name, note: "Built-in tool ready" };
}
async function runInstalledAppById(appId, input) {
  const s = loadState();
  const app = s.apps.find((a) => a.id === appId);
  if (!app) throw new Error("App not found");
  const q = (input || app.samplePrompt || "").trim();
  if (app.kind === "builtin" && app.toolName) {
    let args = {};
    switch (app.toolName) {
      case "get_weather":
        args = { location: q || "Tokyo" };
        break;
      case "fetch_webpage":
        args = { url: q || "https://example.com" };
        break;
      case "wiki_lookup":
        args = { topic: q || "Iron Man" };
        break;
      case "github_lookup":
        args = { repo_or_query: q || "facebook/react" };
        break;
      case "get_market_price":
        args = { symbol: q || "bitcoin", vs_currency: "usd" };
        break;
      case "calculate":
        args = { expression: q || "42 * 1.18" };
        break;
      case "recall_memories":
        args = { query: "" };
        break;
      case "get_calendar_events":
        args = {};
        break;
      case "draft_email":
        args = { to: "team@stark.io", subject: "Briefing Update", body: q || "Telemetry nominal." };
        break;
      case "security_recon_scan":
        return await runSafeReconScan(q || "example.com");
      default:
        args = {};
    }
    const res2 = await executeToolCall(app.toolName, args, "chat");
    app.usageCount += 1;
    app.lastUsedAt = Date.now();
    saveState();
    return res2.output;
  }
  const res = await runCustomAppExecution(app.id, q);
  recordAction("apps", `app:${app.name}`, { query: q }, JSON.stringify(res));
  return res;
}
async function executeToolCall(name, args, channel = "hud") {
  const s = loadState();
  const safeArgs = JSON.parse(redactSecrets(JSON.stringify(args)).redacted);
  const toolT0 = Date.now();
  eventBus.publish("tool_call_start", { tool: name, channel, args: safeArgs }, channel);
  if (name === "run_custom_app") {
    const needle = String(safeArgs.app_id_or_name || "").toLowerCase().trim();
    const matchedApp = s.apps.find((a) => a.id.toLowerCase() === needle || a.name.toLowerCase().includes(needle));
    if (matchedApp?.requiresApproval) {
      safeArgs._requireApproval = true;
      safeArgs.app_name = matchedApp.name;
      safeArgs.app_id = matchedApp.id;
    }
  }
  const risk = evaluateToolRisk(name, safeArgs);
  if (risk.requiresApproval) {
    let systemOneDecision = void 0;
    if (hasNvidiaKey()) {
      try {
        systemOneDecision = await callNvidiaSystemOne({
          state: `Task: ${channel} execution.
Proposed tool action: ${name} (${risk.description}).
Arguments: ${JSON.stringify(safeArgs)}`
        });
      } catch {
      }
    }
    const approvalId = `apr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    s.approvals.unshift({
      id: approvalId,
      action_type: name,
      tier: risk.tier,
      description: risk.description,
      payload: systemOneDecision ? { ...safeArgs, systemOneDecision } : safeArgs,
      created_at: Date.now() / 1e3,
      status: "pending"
    });
    if (name === "send_email") {
      s.drafts.unshift({
        id: `draft-${Date.now()}`,
        to: String(safeArgs.to || ""),
        subject: String(safeArgs.subject || ""),
        body: String(safeArgs.body || ""),
        status: "pending_approval",
        createdAt: Date.now()
      });
    }
    saveState();
    recordAction(channel, name, safeArgs, `Paused for operator approval (${risk.tier}): ${risk.description}`);
    return {
      output: {
        status: "awaiting_approval",
        approval_id: approvalId,
        systemOneDecision,
        message: `Approval requested in the Approval Bell: ${risk.description}. Tell the user to approve or deny it before execution.`
      },
      pendingApproval: { id: approvalId, description: risk.description }
    };
  }
  let output;
  switch (name) {
    case "remember_fact": {
      const fact = redactSecrets(String(args.fact || "")).redacted.trim();
      const category = String(args.category || "general").trim();
      const item = {
        id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        text: fact,
        category,
        createdAt: Date.now()
      };
      s.memories.unshift(item);
      saveState();
      output = { saved: true, id: item.id, fact: item.text };
      break;
    }
    case "recall_memories": {
      const q = String(args.query || "").toLowerCase().trim();
      const matches = q ? s.memories.filter((m) => m.text.toLowerCase().includes(q) || m.category.toLowerCase().includes(q)) : s.memories.slice(0, 10);
      output = { count: matches.length, memories: matches.slice(0, 10).map((m) => m.text) };
      break;
    }
    case "forget_memory": {
      const q = String(args.query || "").toLowerCase().trim();
      const before = s.memories.length;
      s.memories = s.memories.filter((m) => !m.text.toLowerCase().includes(q));
      saveState();
      output = { removed: before - s.memories.length, remaining: s.memories.length };
      break;
    }
    case "set_reminder": {
      const title = redactSecrets(String(args.title || "Reminder")).redacted;
      const mins = Math.max(1, Number(args.in_minutes || 10));
      const rem = {
        id: `rem-${Date.now()}`,
        title,
        dueAt: Date.now() + mins * 6e4,
        status: "pending",
        createdAt: Date.now()
      };
      s.reminders.unshift(rem);
      saveState();
      output = { scheduled: true, title: rem.title, in_minutes: mins, due: new Date(rem.dueAt).toLocaleTimeString() };
      break;
    }
    case "list_reminders": {
      const active = s.reminders.filter((r) => r.status === "pending");
      output = {
        count: active.length,
        reminders: active.map((r) => ({ title: r.title, due: new Date(r.dueAt).toLocaleTimeString() }))
      };
      break;
    }
    case "get_calendar_events": {
      const date = args.date ? String(args.date) : void 0;
      const events = date ? s.calendar.filter((e) => e.date === date) : s.calendar;
      output = { count: events.length, events };
      break;
    }
    case "create_calendar_event": {
      const ev = {
        id: `cal-${Date.now()}`,
        title: String(args.title || "Event"),
        startTime: String(args.start_time || "12:00"),
        endTime: String(args.end_time || "13:00"),
        date: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10),
        location: args.location ? String(args.location) : void 0
      };
      s.calendar.push(ev);
      saveState();
      output = { created: true, event: ev };
      break;
    }
    case "draft_email": {
      const draft = {
        id: `draft-${Date.now()}`,
        to: String(args.to || ""),
        subject: String(args.subject || ""),
        body: redactSecrets(String(args.body || "")).redacted,
        status: "draft",
        createdAt: Date.now()
      };
      s.drafts.unshift(draft);
      saveState();
      output = { drafted: true, draft };
      break;
    }
    case "run_system_check": {
      output = computeMachineStats();
      break;
    }
    case "calculate": {
      try {
        const res = safeMathEval(String(args.expression || "0"));
        output = { expression: args.expression, result: res };
      } catch (err) {
        output = { error: err.message };
      }
      break;
    }
    case "get_weather": {
      const location = String(args.location || "New York").trim();
      try {
        const geoRes = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(location)}&count=1&language=en&format=json`
        );
        const geoData = await geoRes.json();
        const place = geoData.results?.[0];
        if (!place) {
          output = { error: `Location not found: ${location}` };
          break;
        }
        const wxRes = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=2`
        );
        const wx = await wxRes.json();
        output = {
          location: `${place.name}, ${place.country}`,
          temperatureC: wx.current?.temperature_2m,
          feelsLikeC: wx.current?.apparent_temperature,
          humidityPct: wx.current?.relative_humidity_2m,
          windKmh: wx.current?.wind_speed_10m,
          condition: weatherCodeLabel(wx.current?.weather_code ?? 0),
          todayHighC: wx.daily?.temperature_2m_max?.[0],
          todayLowC: wx.daily?.temperature_2m_min?.[0]
        };
      } catch (err) {
        output = { error: `Weather lookup failed: ${err.message}` };
      }
      break;
    }
    case "fetch_webpage": {
      const check = isSafePublicUrl(String(args.url || ""));
      if (!check.valid || !check.normalized) {
        output = { error: check.reason || "Invalid or unsafe URL" };
        break;
      }
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 6e3);
        const res = await fetch(check.normalized, {
          signal: ac.signal,
          headers: { "User-Agent": "EDITH-WebReader/1.0" }
        });
        clearTimeout(timer);
        const html = await res.text();
        const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
        output = {
          url: check.normalized,
          status: res.status,
          title: titleMatch ? stripHtmlToText(titleMatch[1], 140) : check.normalized,
          content: stripHtmlToText(html, 3500)
        };
      } catch (err) {
        output = { error: `Fetch failed: ${err.message}` };
      }
      break;
    }
    case "github_lookup": {
      const q = String(args.repo_or_query || "").trim();
      try {
        const headers = { "User-Agent": "EDITH-GitHub-Intel", Accept: "application/vnd.github+json" };
        if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(q)) {
          const r = await fetch(`https://api.github.com/repos/${q}`, { headers });
          const d = await r.json();
          output = r.ok ? {
            repo: d.full_name,
            description: d.description,
            stars: d.stargazers_count,
            forks: d.forks_count,
            openIssues: d.open_issues_count,
            language: d.language,
            url: d.html_url
          } : { error: d.message || `GitHub HTTP ${r.status}` };
        } else {
          const r = await fetch(
            `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&per_page=3`,
            { headers }
          );
          const d = await r.json();
          output = {
            results: (d.items ?? []).map((it) => ({
              repo: it.full_name,
              stars: it.stargazers_count,
              language: it.language,
              description: it.description,
              url: it.html_url
            }))
          };
        }
      } catch (err) {
        output = { error: `GitHub lookup failed: ${err.message}` };
      }
      break;
    }
    case "get_market_price": {
      const rawSym = String(args.symbol || "bitcoin").toLowerCase().trim();
      const vs = String(args.vs_currency || "usd").toLowerCase().trim();
      const aliases = {
        btc: "bitcoin",
        eth: "ethereum",
        sol: "solana",
        doge: "dogecoin",
        ada: "cardano",
        xrp: "ripple"
      };
      const coinId = aliases[rawSym] || rawSym;
      try {
        const cgRes = await fetch(
          `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(coinId)}&vs_currencies=${encodeURIComponent(vs)}&include_24hr_change=true`
        );
        const cgData = await cgRes.json();
        if (cgData[coinId]) {
          output = {
            asset: coinId,
            currency: vs.toUpperCase(),
            price: cgData[coinId][vs],
            change24hPct: Number((cgData[coinId][`${vs}_24h_change`] ?? 0).toFixed(2))
          };
          break;
        }
        const fxRes = await fetch("https://open.er-api.com/v6/latest/USD");
        const fx = await fxRes.json();
        const code = rawSym.toUpperCase();
        if (fx.rates?.[code]) {
          output = { base: "USD", target: code, rate: fx.rates[code] };
        } else {
          output = { error: `No market quote found for "${rawSym}"` };
        }
      } catch (err) {
        output = { error: `Market lookup failed: ${err.message}` };
      }
      break;
    }
    case "wiki_lookup": {
      const topic = String(args.topic || "").trim();
      try {
        const r = await fetch(
          `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topic.replace(/\s+/g, "_"))}`,
          { headers: { "User-Agent": "EDITH-KnowledgeGrid/1.0" } }
        );
        const d = await r.json();
        output = r.ok ? {
          title: d.title,
          summary: d.extract,
          url: d.content_urls?.desktop?.page
        } : { error: `No Wikipedia entry found for "${topic}"` };
      } catch (err) {
        output = { error: `Wikipedia lookup failed: ${err.message}` };
      }
      break;
    }
    case "run_custom_app": {
      output = await runCustomAppExecution(
        String(args.app_id_or_name || ""),
        String(args.query || "")
      );
      break;
    }
    case "search_knowledge": {
      const q = String(args.query || "").trim();
      const topK = Math.min(8, Math.max(1, Number(args.top_k || 4)));
      const hits = searchKnowledge(q, topK);
      output = {
        query: q,
        count: hits.length,
        hits: hits.map((h) => ({
          source: h.chunk.sourceName,
          score: h.score,
          matchedTerms: h.matchedTerms,
          excerpt: h.chunk.text
        }))
      };
      break;
    }
    case "ingest_knowledge": {
      const title = String(args.title || "E.D.I.T.H. Note").trim();
      const content = String(args.content || "").trim();
      try {
        const res = ingestContentIntoSource({
          name: title,
          kind: "note",
          locator: `tool://note/${Date.now()}`,
          content
        });
        output = { indexed: true, sourceId: res.source.id, chunksAdded: res.chunksAdded };
      } catch (err) {
        output = { error: err.message };
      }
      break;
    }
    default:
      output = { error: `Unknown tool: ${name}` };
  }
  eventBus.publish("tool_call_end", {
    tool: name,
    channel,
    durationMs: Date.now() - toolT0
  }, channel);
  recordAction(channel, name, safeArgs, JSON.stringify(output));
  return { output };
}

// src/server/nvidia.ts
var NVIDIA_BASE = "https://integrate.api.nvidia.com/v1";
function hasNvidiaKey() {
  return Boolean(process.env.NVIDIA_API_KEY?.trim());
}
async function callNvidiaSystemOne(opts) {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("NVIDIA_API_KEY is not configured");
  }
  const payload = {
    model: opts.model || "nvidia/nemotron-3.5-decision-8b",
    state: opts.state,
    questions: opts.questions || {
      safe_to_run: {
        type: "noul",
        instructions: "Is this action safe to run without a human approving it first?",
        criteria: {
          true: "Reversible or low-impact, and clearly within the stated task.",
          false: "Destructive, irreversible, sends external communications, or broader than the task requires."
        }
      }
    }
  };
  const res = await fetch(`${NVIDIA_BASE}/systemone`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`NVIDIA SystemOne HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }
  const json = await res.json();
  const parsed = parseSystemOneDecision(json);
  if (!parsed) {
    throw new Error("Unexpected response format from NVIDIA SystemOne");
  }
  return parsed;
}
function toOpenAiTools() {
  return EDITH_FUNCTION_TOOLS.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }
  }));
}
async function streamNvidiaChatTurn(opts) {
  const apiKey = process.env.NVIDIA_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("NVIDIA_API_KEY is not configured");
  }
  const isUltraThinking = opts.model === "nvidia/nemotron-3-ultra-550b-a55b";
  const res = await fetch(`${NVIDIA_BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: opts.model,
      messages: opts.messages,
      ...opts.includeTools ? { tools: toOpenAiTools(), tool_choice: "auto" } : {},
      max_tokens: opts.maxTokens ?? (isUltraThinking ? 16384 : 1024),
      temperature: isUltraThinking ? 1 : 0.4,
      ...isUltraThinking ? {
        top_p: 0.95,
        chat_template_kwargs: { enable_thinking: true }
      } : {},
      stream: true
    })
  });
  if (!res.ok || !res.body) {
    const errText = await res.text().catch(() => "");
    throw new Error(`NVIDIA NIM HTTP ${res.status}: ${errText.slice(0, 260)}`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let text = "";
  const thinkStripper = createThinkTagStripper();
  const partialCalls = /* @__PURE__ */ new Map();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      let parsed;
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      const delta = parsed.choices?.[0]?.delta;
      if (!delta) continue;
      if (delta.content) {
        const cleanDelta = thinkStripper.push(delta.content);
        if (cleanDelta) {
          text += cleanDelta;
          opts.onToken(cleanDelta);
        }
      }
      for (const tc of delta.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const cur = partialCalls.get(idx) ?? {
          id: tc.id || `call_${Date.now()}_${idx}`,
          name: "",
          rawArgs: ""
        };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.rawArgs += tc.function.arguments;
        partialCalls.set(idx, cur);
      }
    }
  }
  const tailClean = thinkStripper.flush();
  if (tailClean) {
    text += tailClean;
    opts.onToken(tailClean);
  }
  const rawToolCalls = Array.from(partialCalls.values()).map((c) => ({
    id: c.id,
    type: "function",
    function: { name: c.name, arguments: c.rawArgs || "{}" }
  }));
  const toolCalls = rawToolCalls.map((c) => {
    let args = {};
    try {
      args = JSON.parse(c.function.arguments);
    } catch {
    }
    return { id: c.id, name: c.function.name, arguments: args };
  });
  return { text, toolCalls, rawToolCalls };
}

// src/server/slack.ts
import { GoogleGenAI } from "@google/genai";
function hasSlackBotToken() {
  return Boolean(process.env.SLACK_BOT_TOKEN?.trim());
}
function hasSlackAppToken() {
  return Boolean(process.env.SLACK_APP_TOKEN?.trim());
}
var activeSocket = null;
var reconnectTimer = null;
var reconnectAttempt = 0;
var socketStatus = {
  enabled: hasSlackAppToken(),
  state: "disconnected"
};
function getSlackSocketStatus() {
  return {
    ...socketStatus,
    enabled: hasSlackAppToken()
  };
}
function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}
function scheduleSocketReconnect(delayMs) {
  clearReconnectTimer();
  if (!hasSlackAppToken()) return;
  const backoff = delayMs ?? Math.min(3e4, 4e3 * Math.max(1, reconnectAttempt + 1));
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    void connectSlackSocket();
  }, backoff);
}
async function connectSlackSocket() {
  clearReconnectTimer();
  const appToken = process.env.SLACK_APP_TOKEN?.trim();
  if (!appToken) {
    socketStatus = { enabled: false, state: "disconnected" };
    return getSlackSocketStatus();
  }
  if (typeof globalThis.WebSocket !== "function") {
    socketStatus = {
      enabled: true,
      state: "error",
      lastError: "WebSocket runtime unavailable"
    };
    return getSlackSocketStatus();
  }
  if (activeSocket) {
    const prev = activeSocket;
    activeSocket = null;
    try {
      prev.close();
    } catch {
    }
  }
  socketStatus = { enabled: true, state: "connecting" };
  try {
    const openRes = await fetch("https://slack.com/api/apps.connections.open", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${appToken}`,
        "Content-Type": "application/x-www-form-urlencoded"
      }
    });
    const openData = await openRes.json().catch(() => ({ ok: false, error: `HTTP ${openRes.status}` }));
    if (!openData.ok || !openData.url) {
      const errCode = openData.error || "apps.connections.open failed";
      socketStatus = {
        enabled: true,
        state: "error",
        lastError: redactSecrets(errCode).redacted
      };
      const fatalAuthErrors = /* @__PURE__ */ new Set(["invalid_auth", "not_authed", "token_revoked", "account_inactive", "missing_scope"]);
      if (!fatalAuthErrors.has(errCode)) {
        scheduleSocketReconnect();
      }
      return getSlackSocketStatus();
    }
    const ws = new WebSocket(openData.url);
    activeSocket = ws;
    ws.addEventListener("message", (event) => {
      let rawStr = "";
      if (typeof event.data === "string") {
        rawStr = event.data;
      } else if (event.data instanceof ArrayBuffer) {
        rawStr = Buffer.from(event.data).toString("utf8");
      } else if (ArrayBuffer.isView(event.data)) {
        rawStr = Buffer.from(event.data.buffer).toString("utf8");
      }
      if (!rawStr) return;
      let msg;
      try {
        msg = JSON.parse(rawStr);
      } catch {
        return;
      }
      if (msg.envelope_id && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ envelope_id: msg.envelope_id }));
      }
      if (msg.type === "hello") {
        reconnectAttempt = 0;
        socketStatus = {
          enabled: true,
          state: "connected",
          connectedAt: Date.now()
        };
        recordAction("slack", "socket_connected", {}, "Connected outbound to Slack Socket Mode");
        return;
      }
      if (msg.type === "disconnect") {
        if (ws === activeSocket) {
          activeSocket = null;
        }
        try {
          ws.close();
        } catch {
        }
        scheduleSocketReconnect(1500);
        return;
      }
      if (msg.type === "events_api") {
        const ev = msg.payload?.event;
        if (!ev || ev.bot_id || ev.subtype === "bot_message" || !ev.text) return;
        if (ev.type !== "app_mention" && ev.type !== "message") return;
        void runSlackEdithCommand({
          rawText: ev.text,
          kind: ev.type === "app_mention" ? "mention" : "dm",
          user: ev.user || "slack-user",
          channel: ev.channel || "",
          threadTs: ev.thread_ts || ev.ts,
          postLiveToSlack: true
        });
        return;
      }
      if (msg.type === "slash_commands" && msg.payload) {
        const p = msg.payload;
        void runSlackEdithCommand({
          rawText: String(p.text || "status"),
          kind: "slash",
          user: String(p.user_name || p.user_id || "slack-user"),
          channel: String(p.channel_id || ""),
          responseUrl: String(p.response_url || ""),
          postLiveToSlack: Boolean(p.channel_id)
        });
      }
    });
    ws.addEventListener("error", () => {
      if (ws === activeSocket) {
        socketStatus = {
          enabled: true,
          state: "error",
          lastError: "WebSocket connection interrupted"
        };
      }
    });
    ws.addEventListener("close", () => {
      if (ws === activeSocket) {
        activeSocket = null;
        if (socketStatus.state !== "error") {
          socketStatus = { enabled: true, state: "disconnected" };
        }
        scheduleSocketReconnect();
      }
    });
    return getSlackSocketStatus();
  } catch (err) {
    socketStatus = {
      enabled: true,
      state: "error",
      lastError: redactSecrets(err.message || "Socket Mode connection error").redacted
    };
    scheduleSocketReconnect();
    return getSlackSocketStatus();
  }
}
async function startSlackSocketMode() {
  if (!hasSlackAppToken()) {
    socketStatus = { enabled: false, state: "disconnected" };
    return getSlackSocketStatus();
  }
  return connectSlackSocket();
}
async function reconnectSlackSocketMode() {
  reconnectAttempt = 0;
  return connectSlackSocket();
}
async function postSlackMessage(opts) {
  const token = process.env.SLACK_BOT_TOKEN?.trim();
  if (!token) return { ok: false, error: "SLACK_BOT_TOKEN not configured" };
  const res = await fetch("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json; charset=utf-8"
    },
    body: JSON.stringify({
      channel: opts.channel,
      text: formatForSlackMrkdwn(opts.text),
      ...opts.threadTs ? { thread_ts: opts.threadTs } : {}
    })
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  return { ok: Boolean(data.ok), error: data.error };
}
async function postSlackResponseUrl(responseUrl, text) {
  if (!isAllowedSlackResponseUrl(responseUrl)) return false;
  const res = await fetch(responseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      response_type: "in_channel",
      replace_original: false,
      text: formatForSlackMrkdwn(text)
    })
  });
  return res.ok;
}
function getSlackGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { "User-Agent": "aistudio-build" } }
  });
}
function buildSlackSystemInstruction(memoryFacts, customApps) {
  const memBlock = memoryFacts.length ? `
Known user facts:
${memoryFacts.map((f) => `- ${f}`).join("\n")}` : "";
  const appBlock = customApps.length ? `
Installed user custom apps & launchers (invoke via run_custom_app):
${customApps.map((a) => `- ${a}`).join("\n")}` : "";
  return "Your name is E.D.I.T.H. (Even Dead, I'm The Hero), responding inside the user's Slack workspace. Be sharp, capable, and helpful\u2014execute real tools whenever asked (weather, GitHub, webpages, Wikipedia, crypto/FX prices, memory vault, reminders, calendar events, email drafts, security checks, calculations, and installed custom apps/webhooks). Format replies clearly for Slack (concise bullets, bold *highlights*, no raw HTML). If a sensitive action requires Approval Bell sign-off (outbound email send, recon scan, or approval-gated app), explain that it was staged in the Approval Bell for operator review." + memBlock + appBlock + `
Current server time: ${(/* @__PURE__ */ new Date()).toLocaleString()}.`;
}
async function runSlackEdithCommand(opts) {
  const t0 = Date.now();
  const cleanPrompt = redactSecrets(stripSlackCommandText(opts.rawText)).redacted || "Status report";
  const s = loadState();
  const ai = getSlackGeminiClient();
  const hasNvidia = hasNvidiaKey();
  const hasGemini = Boolean(ai);
  const sel = selectProviderAndModel({
    preferredProvider: "auto",
    hasNvidia,
    hasGemini
  });
  const toolsUsed = [];
  let reply = "";
  const customAppsSummary = s.apps.filter((a) => a.enabled && a.kind !== "builtin").map((a) => `${a.name} (id=${a.id}, kind=${a.kind}): ${a.description}`);
  const sysPrompt = buildSlackSystemInstruction(
    s.memories.slice(0, 10).map((m) => m.text),
    customAppsSummary
  );
  const wantsTools = shouldEnableActionTools(cleanPrompt, s.apps) || cleanPrompt.length > 3;
  const wantsWebSearch = /\b(news|latest|headlines|who won|today in|search the web)\b/i.test(cleanPrompt) && !/\b(weather|github|bitcoin|btc|eth|crypto|wiki|wikipedia|remember|remind|calendar|email|draft|open|launch|webhook)\b/i.test(
    cleanPrompt
  );
  try {
    if (!sel.provider) {
      reply = "Neither NVIDIA_API_KEY nor GEMINI_API_KEY is configured in environment secrets.";
    } else if (sel.provider === "nvidia") {
      const msgs = [
        { role: "system", content: sysPrompt },
        { role: "user", content: cleanPrompt }
      ];
      for (let round = 0; round < 3; round++) {
        let roundText = "";
        const turn = await streamNvidiaChatTurn({
          model: sel.model,
          messages: msgs,
          includeTools: wantsTools && round < 2,
          maxTokens: 700,
          onToken: (tok) => {
            roundText += tok;
          }
        });
        if (turn.toolCalls.length === 0) {
          reply = roundText.trim() || reply;
          break;
        }
        msgs.push({ role: "assistant", content: turn.text || null, tool_calls: turn.rawToolCalls });
        for (const call of turn.toolCalls) {
          toolsUsed.push(call.name);
          const exec = await executeToolCall(call.name, call.arguments, "agent");
          msgs.push({
            role: "tool",
            tool_call_id: call.id,
            content: JSON.stringify(exec.output)
          });
        }
      }
    } else if (ai) {
      const tools = wantsWebSearch ? [{ type: "google_search" }] : EDITH_FUNCTION_TOOLS;
      let interaction = await ai.interactions.create({
        model: sel.model,
        input: cleanPrompt,
        system_instruction: sysPrompt,
        tools,
        generation_config: { thinking_level: "minimal" },
        store: false
      });
      for (let round = 0; round < 3; round++) {
        const calls = (interaction.steps ?? []).filter((o) => o.type === "function_call");
        if (calls.length === 0) break;
        const resultSteps = [];
        for (const call of calls) {
          if (call.type !== "function_call") continue;
          const fnName = call.name || "";
          toolsUsed.push(fnName);
          let parsedArgs = {};
          if (typeof call.arguments === "string") {
            try {
              parsedArgs = JSON.parse(call.arguments);
            } catch {
              parsedArgs = {};
            }
          } else if (call.arguments && typeof call.arguments === "object") {
            parsedArgs = call.arguments;
          }
          const exec = await executeToolCall(fnName, parsedArgs, "agent");
          resultSteps.push({
            type: "function_result",
            call_id: call.id || `call_${round}`,
            name: fnName,
            result: JSON.stringify(exec.output)
          });
        }
        interaction = await ai.interactions.create({
          model: sel.model,
          previous_interaction_id: interaction.id,
          input: resultSteps,
          system_instruction: sysPrompt,
          tools,
          generation_config: { thinking_level: "minimal" },
          store: false
        });
      }
      reply = (interaction.output_text || "").trim();
    }
  } catch (err) {
    reply = `E.D.I.T.H. execution error: ${err.message}`;
  }
  if (!reply) {
    reply = "Task executed. Check the E.D.I.T.H. Workspace activity log for details.";
  }
  let postedToSlack = false;
  if (opts.responseUrl && isAllowedSlackResponseUrl(opts.responseUrl)) {
    postedToSlack = await postSlackResponseUrl(opts.responseUrl, reply);
  } else if ((opts.kind === "mention" || opts.kind === "dm" || opts.postLiveToSlack) && opts.channel && hasSlackBotToken()) {
    const postRes = await postSlackMessage({
      channel: opts.channel,
      text: reply,
      threadTs: opts.threadTs
    });
    postedToSlack = postRes.ok;
  }
  const entry = {
    id: `slk-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    ts: Date.now(),
    kind: opts.kind,
    user: opts.user || "operator",
    channel: opts.channel || "#general",
    prompt: cleanPrompt,
    reply,
    toolsUsed,
    postedToSlack,
    durationMs: Date.now() - t0
  };
  const state = loadState();
  state.slackEvents.unshift(entry);
  if (state.slackEvents.length > 60) state.slackEvents.length = 60;
  saveState();
  recordAction(
    "slack",
    `slack:${opts.kind}`,
    { user: entry.user, channel: entry.channel, toolsUsed },
    reply.slice(0, 200)
  );
  return entry;
}

// src/server/agentEngine.ts
import fs4 from "fs";
import path3 from "path";
import { GoogleGenAI as GoogleGenAI2 } from "@google/genai";

// src/server/componentRegistry.ts
var configuredOllamaUrl = process.env.OLLAMA_BASE_URL?.trim() || "http://127.0.0.1:11434";
var lastDiscoveredOllamaModels = [];
function getOllamaConfig() {
  return { baseUrl: configuredOllamaUrl, models: lastDiscoveredOllamaModels };
}
async function discoverOllamaModels(customUrl) {
  const target = customUrl ? customUrl.trim() : configuredOllamaUrl;
  const check = validateOllamaEndpoint(target);
  if (!check.valid || !check.normalized) {
    return { reachable: false, baseUrl: target, models: [], error: check.reason };
  }
  configuredOllamaUrl = check.normalized;
  try {
    const res = await fetch(`${configuredOllamaUrl}/api/tags`, {
      signal: AbortSignal.timeout(3e3)
    });
    if (!res.ok) {
      return { reachable: false, baseUrl: configuredOllamaUrl, models: [], error: `HTTP ${res.status}` };
    }
    const json = await res.json();
    const names = (json.models ?? []).map((m) => m.name || m.model || "").filter(Boolean);
    lastDiscoveredOllamaModels = names;
    eventBus.publish("telemetry_record", { component: "ollama_engine", models: names.length }, "registry");
    return { reachable: true, baseUrl: configuredOllamaUrl, models: names };
  } catch (err) {
    return {
      reachable: false,
      baseUrl: configuredOllamaUrl,
      models: [],
      error: err.message || "Ollama daemon unreachable"
    };
  }
}
function getComponentRegistrySnapshot(telegramConfigured) {
  const hasNvidia = hasNvidiaKey();
  const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
  const slackSocket = getSlackSocketStatus();
  const s = loadState();
  return [
    {
      id: "engine-nvidia",
      category: "engine",
      name: "NVIDIA NIM & SystemOne Engine",
      status: hasNvidia ? "online" : "unconfigured",
      detail: hasNvidia ? "Nemotron 3.5 Lightning / Bolt / Decision-8B active" : "Set NVIDIA_API_KEY in Secrets"
    },
    {
      id: "engine-gemini",
      category: "engine",
      name: "Google Gemini Interactions Engine",
      status: hasGemini ? "online" : "unconfigured",
      detail: hasGemini ? "Gemini 3.5 Flash Lite, 3.5 Transcribe STT, 3.8 TTS" : "Set GEMINI_API_KEY in Secrets"
    },
    {
      id: "engine-ollama",
      category: "engine",
      name: "Ollama Local / Gateway Engine",
      status: lastDiscoveredOllamaModels.length > 0 ? "online" : "standby",
      detail: lastDiscoveredOllamaModels.length > 0 ? `${configuredOllamaUrl} (${lastDiscoveredOllamaModels.length} models)` : `${configuredOllamaUrl} (run discovery in Settings)`
    },
    {
      id: "channel-hud",
      category: "channel",
      name: "Neural Voice HUD & Sentinel 3D",
      status: "online",
      detail: "16kHz Pinpoint STT + Orb Standby / Sentinel 3D Awaken"
    },
    {
      id: "channel-slack",
      category: "channel",
      name: "Slack Socket Mode Bot",
      status: slackSocket.state === "connected" ? "online" : hasSlackBotToken() && hasSlackAppToken() ? "standby" : "unconfigured",
      detail: slackSocket.state === "connected" ? "Outbound WebSocket live" : "Add SLACK_BOT_TOKEN + SLACK_APP_TOKEN"
    },
    {
      id: "channel-telegram",
      category: "channel",
      name: "Telegram Bot Channel",
      status: telegramConfigured ? "online" : "unconfigured",
      detail: telegramConfigured ? "Bot API & Webhook / Simulator armed" : "Add TELEGRAM_BOT_TOKEN in Secrets"
    },
    {
      id: "storage-knowledge",
      category: "storage",
      name: "Knowledge Store & Sync Engine",
      status: "online",
      detail: "Chunked retrieval index + Web/GitHub/RSS/File connectors"
    },
    {
      id: "safety-gate",
      category: "safety",
      name: "Secret Redactor & Approval Gate",
      status: "online",
      detail: `${s.approvals.filter((a) => a.status === "pending").length} pending approvals \xB7 ${ALL_MODELS.length} cloud models cataloged`
    },
    {
      id: "platform-bus",
      category: "platform",
      name: "Pub/Sub EventBus & Telemetry Wrapper",
      status: "online",
      detail: `${eventBus.count()} buffered events \xB7 SSE stream active`
    }
  ];
}

// src/server/agentEngine.ts
var DATA_DIR3 = path3.resolve(process.cwd(), ".edith-data");
var AGENTS_FILE = path3.join(DATA_DIR3, "agents.json");
function createSeedAgents() {
  const now = Date.now();
  const seedAgents = [
    {
      id: "agent-researcher",
      name: "Deep Researcher",
      templateId: "deep-researcher",
      role: "Intelligence & Knowledge Synthesis",
      status: "idle",
      enginePreference: "auto",
      model: "auto",
      systemPrompt: AGENT_TEMPLATES[0].systemPrompt,
      tools: [...AGENT_TEMPLATES[0].defaultTools],
      schedule: "manual",
      useKnowledgeStore: true,
      summaryMemory: "",
      lastOutput: "",
      lastRunAt: null,
      runCount: 0,
      avgLatencyMs: 0,
      createdAt: now
    },
    {
      id: "agent-code",
      name: "Code & Repo Analyst",
      templateId: "code-reviewer",
      role: "Repository Telemetry & Engineering Review",
      status: "idle",
      enginePreference: "auto",
      model: "auto",
      systemPrompt: AGENT_TEMPLATES[1].systemPrompt,
      tools: [...AGENT_TEMPLATES[1].defaultTools],
      schedule: "manual",
      useKnowledgeStore: true,
      summaryMemory: "",
      lastOutput: "",
      lastRunAt: null,
      runCount: 0,
      avgLatencyMs: 0,
      createdAt: now
    },
    {
      id: "agent-security",
      name: "Security Posture Auditor",
      templateId: "security-auditor",
      role: "Defensive Reconnaissance & Policy Guard",
      status: "idle",
      enginePreference: "auto",
      model: "auto",
      systemPrompt: AGENT_TEMPLATES[2].systemPrompt,
      tools: [...AGENT_TEMPLATES[2].defaultTools],
      schedule: "manual",
      useKnowledgeStore: true,
      summaryMemory: "",
      lastOutput: "",
      lastRunAt: null,
      runCount: 0,
      avgLatencyMs: 0,
      createdAt: now
    },
    {
      id: "agent-ops",
      name: "Ops & Briefing Operative",
      templateId: "monitor-operative",
      role: "Daily Telemetry, Markets & Schedule Ops",
      status: "idle",
      enginePreference: "auto",
      model: "auto",
      systemPrompt: AGENT_TEMPLATES[3].systemPrompt,
      tools: [...AGENT_TEMPLATES[3].defaultTools],
      schedule: "0 9 * * *",
      useKnowledgeStore: true,
      summaryMemory: "",
      lastOutput: "",
      lastRunAt: null,
      runCount: 0,
      avgLatencyMs: 0,
      createdAt: now
    }
  ];
  return {
    agents: seedAgents,
    traces: [],
    skills: BUILTIN_SKILLS.map((s) => ({ ...s })),
    workflows: BUILTIN_WORKFLOWS.map((w) => ({ ...w, nodes: w.nodes.map((n) => ({ ...n })) })),
    workflowRuns: []
  };
}
var cachedDb = null;
function loadAgentsDb() {
  if (cachedDb) return cachedDb;
  try {
    if (fs4.existsSync(AGENTS_FILE)) {
      const parsed = JSON.parse(fs4.readFileSync(AGENTS_FILE, "utf-8"));
      const seed = createSeedAgents();
      cachedDb = {
        agents: Array.isArray(parsed.agents) && parsed.agents.length > 0 ? parsed.agents : seed.agents,
        traces: Array.isArray(parsed.traces) ? parsed.traces : [],
        skills: Array.isArray(parsed.skills) && parsed.skills.length > 0 ? parsed.skills : seed.skills,
        workflows: Array.isArray(parsed.workflows) && parsed.workflows.length > 0 ? parsed.workflows : seed.workflows,
        workflowRuns: Array.isArray(parsed.workflowRuns) ? parsed.workflowRuns : []
      };
      return cachedDb;
    }
  } catch {
  }
  cachedDb = createSeedAgents();
  saveAgentsDb();
  return cachedDb;
}
function saveAgentsDb() {
  if (!cachedDb) return;
  try {
    if (!fs4.existsSync(DATA_DIR3)) fs4.mkdirSync(DATA_DIR3, { recursive: true });
    fs4.writeFileSync(AGENTS_FILE, JSON.stringify(cachedDb, null, 2), "utf-8");
  } catch {
  }
}
function getAgentsOverview() {
  const db = loadAgentsDb();
  return {
    agents: db.agents,
    templates: AGENT_TEMPLATES,
    traces: db.traces.slice(0, 40),
    skills: db.skills,
    workflows: db.workflows,
    workflowRuns: db.workflowRuns.slice(0, 20),
    availableTools: EDITH_FUNCTION_TOOLS.map((t) => ({ name: t.name, description: t.description }))
  };
}
function createManagedAgentRecord(input) {
  const db = loadAgentsDb();
  const tpl = AGENT_TEMPLATES.find((t) => t.id === input.templateId) || AGENT_TEMPLATES[0];
  const cleanName = redactSecrets(String(input.name || "")).redacted.trim();
  if (!cleanName) throw new Error("Agent name is required.");
  const agent = {
    id: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    name: cleanName,
    templateId: tpl.id,
    role: redactSecrets(String(input.role || tpl.role)).redacted.trim(),
    status: "idle",
    enginePreference: input.enginePreference || "auto",
    model: String(input.model || "auto").trim() || "auto",
    systemPrompt: redactSecrets(String(input.systemPrompt || tpl.systemPrompt)).redacted.trim(),
    tools: Array.isArray(input.tools) && input.tools.length > 0 ? input.tools : [...tpl.defaultTools],
    schedule: String(input.schedule || tpl.schedule || "manual").trim(),
    useKnowledgeStore: input.useKnowledgeStore !== false,
    summaryMemory: "",
    lastOutput: "",
    lastRunAt: null,
    runCount: 0,
    avgLatencyMs: 0,
    createdAt: Date.now()
  };
  db.agents.unshift(agent);
  saveAgentsDb();
  recordAction("agents", "create_agent", { id: agent.id, name: agent.name, role: agent.role }, `Created agent ${agent.name}`);
  return agent;
}
function toggleManagedAgentPause(agentId) {
  const db = loadAgentsDb();
  const agent = db.agents.find((a) => a.id === agentId);
  if (!agent) throw new Error("Agent not found");
  agent.status = agent.status === "paused" ? "idle" : "paused";
  saveAgentsDb();
  return agent;
}
function deleteManagedAgentRecord(agentId) {
  const db = loadAgentsDb();
  const before = db.agents.length;
  db.agents = db.agents.filter((a) => a.id !== agentId);
  if (db.agents.length === before) return false;
  saveAgentsDb();
  return true;
}
async function callOllamaInference(opts) {
  const cfg = getOllamaConfig();
  const chosenModel = opts.model && opts.model !== "auto" ? opts.model : cfg.models[0] || "qwen3.5:4b";
  const res = await fetch(`${cfg.baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: chosenModel,
      stream: false,
      messages: [
        { role: "system", content: opts.systemPrompt },
        { role: "user", content: opts.userPrompt }
      ]
    }),
    signal: AbortSignal.timeout(25e3)
  });
  if (!res.ok) {
    throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
  }
  const json = await res.json();
  return { text: (json.message?.content || "").trim(), model: chosenModel };
}
async function executeInstrumentedInference(opts) {
  const t0 = Date.now();
  const toolsUsed = [];
  const hasNvidia = hasNvidiaKey();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const hasGemini = Boolean(geminiKey);
  eventBus.publish("inference_start", {
    agentId: opts.agent.id,
    enginePreference: opts.agent.enginePreference,
    requestedModel: opts.agent.model
  }, "instrumented_engine");
  let providerUsed = "none";
  let modelUsed = opts.agent.model;
  let output = "";
  try {
    if (opts.agent.enginePreference === "ollama") {
      const oll = await callOllamaInference({
        model: opts.agent.model,
        systemPrompt: opts.systemPrompt,
        userPrompt: opts.userPrompt
      });
      providerUsed = "ollama";
      modelUsed = oll.model;
      output = oll.text;
    } else {
      const sel = selectProviderAndModel({
        preferredProvider: opts.agent.enginePreference === "nvidia" ? "nvidia" : opts.agent.enginePreference === "gemini" ? "gemini" : "auto",
        requestedModel: opts.agent.model === "auto" ? void 0 : opts.agent.model,
        hasNvidia,
        hasGemini
      });
      if (!sel.provider) {
        throw new Error("No AI provider configured (NVIDIA_API_KEY, GEMINI_API_KEY, or reachable Ollama daemon).");
      }
      providerUsed = sel.provider;
      modelUsed = sel.model;
      if (sel.provider === "nvidia") {
        const msgs = [
          { role: "system", content: opts.systemPrompt },
          { role: "user", content: opts.userPrompt }
        ];
        for (let round = 0; round < 3; round++) {
          let roundText = "";
          const turn = await streamNvidiaChatTurn({
            model: modelUsed,
            messages: msgs,
            includeTools: opts.allowedToolNames.length > 0 && round < 2,
            maxTokens: 900,
            onToken: (tok) => {
              roundText += tok;
            }
          });
          if (turn.toolCalls.length === 0) {
            output = roundText.trim() || output;
            break;
          }
          msgs.push({ role: "assistant", content: turn.text || null, tool_calls: turn.rawToolCalls });
          for (const call of turn.toolCalls) {
            toolsUsed.push(call.name);
            const res = await executeToolCall(call.name, call.arguments, "agent");
            msgs.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify(res.output)
            });
          }
        }
      } else if (geminiKey) {
        const ai = new GoogleGenAI2({
          apiKey: geminiKey,
          httpOptions: { headers: { "User-Agent": "aistudio-build" } }
        });
        const filteredTools = EDITH_FUNCTION_TOOLS.filter(
          (t) => opts.allowedToolNames.length === 0 || opts.allowedToolNames.includes(t.name)
        );
        let interaction = await ai.interactions.create({
          model: modelUsed,
          input: opts.userPrompt,
          system_instruction: opts.systemPrompt,
          ...filteredTools.length > 0 ? { tools: filteredTools } : {},
          generation_config: { thinking_level: "low" },
          store: false
        });
        for (let round = 0; round < 3; round++) {
          const calls = (interaction.steps ?? []).filter((st) => st.type === "function_call");
          if (calls.length === 0) break;
          const resultSteps = [];
          for (const call of calls) {
            if (call.type !== "function_call") continue;
            const fnName = call.name || "";
            toolsUsed.push(fnName);
            let parsedArgs = {};
            if (typeof call.arguments === "string") {
              try {
                parsedArgs = JSON.parse(call.arguments);
              } catch {
                parsedArgs = {};
              }
            } else if (call.arguments && typeof call.arguments === "object") {
              parsedArgs = call.arguments;
            }
            const res = await executeToolCall(fnName, parsedArgs, "agent");
            resultSteps.push({
              type: "function_result",
              call_id: call.id || `call_${round}`,
              name: fnName,
              result: JSON.stringify(res.output)
            });
          }
          interaction = await ai.interactions.create({
            model: modelUsed,
            previous_interaction_id: interaction.id,
            input: resultSteps,
            system_instruction: opts.systemPrompt,
            ...filteredTools.length > 0 ? { tools: filteredTools } : {},
            generation_config: { thinking_level: "minimal" },
            store: false
          });
        }
        output = (interaction.output_text || "").trim();
      }
    }
    const latencyMs = Date.now() - t0;
    eventBus.publish("inference_end", {
      agentId: opts.agent.id,
      provider: providerUsed,
      model: modelUsed,
      latencyMs,
      toolsUsed
    }, "instrumented_engine");
    eventBus.publish("telemetry_record", {
      component: "agent_executor",
      agentId: opts.agent.id,
      provider: providerUsed,
      latencyMs,
      estimatedTokens: Math.ceil((opts.userPrompt.length + output.length) / 4)
    }, "instrumented_engine");
    return { output: output || "Task completed.", provider: providerUsed, model: modelUsed, toolsUsed, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    eventBus.publish("inference_end", {
      agentId: opts.agent.id,
      provider: providerUsed,
      model: modelUsed,
      latencyMs,
      error: err.message
    }, "instrumented_engine");
    throw err;
  }
}
async function runManagedAgent(agentId, rawPrompt) {
  const db = loadAgentsDb();
  const agent = db.agents.find((a) => a.id === agentId);
  if (!agent) throw new Error("Agent not found");
  if (agent.status === "paused") throw new Error(`Agent "${agent.name}" is paused. Resume it first.`);
  const safePrompt = redactSecrets(String(rawPrompt || "")).redacted.trim();
  if (!safePrompt) throw new Error("Task prompt is required.");
  agent.status = "running";
  saveAgentsDb();
  eventBus.publish("agent_turn_start", { agentId: agent.id, name: agent.name, prompt: safePrompt.slice(0, 140) }, "agent_manager");
  const hits = agent.useKnowledgeStore ? searchKnowledge(safePrompt, 3) : [];
  const knowledgeBlock = hits.length ? `

Indexed Knowledge Store Context:
${hits.map((h, i) => `[${i + 1}] (${h.chunk.sourceName}): ${h.chunk.text}`).join("\n")}` : "";
  const memoryBlock = agent.summaryMemory ? `

Rolling Agent Summary Memory:
${agent.summaryMemory}` : "";
  const fullSystemPrompt = `${agent.systemPrompt}${memoryBlock}${knowledgeBlock}
Current server time: ${(/* @__PURE__ */ new Date()).toLocaleString()}.`;
  try {
    const res = await executeInstrumentedInference({
      agent,
      systemPrompt: fullSystemPrompt,
      userPrompt: safePrompt,
      allowedToolNames: agent.tools
    });
    agent.status = "idle";
    agent.lastRunAt = Date.now();
    agent.runCount += 1;
    agent.avgLatencyMs = agent.runCount === 1 ? res.latencyMs : Math.round((agent.avgLatencyMs * (agent.runCount - 1) + res.latencyMs) / agent.runCount);
    agent.lastOutput = res.output;
    agent.summaryMemory = `${safePrompt.slice(0, 80)} -> ${res.output.slice(0, 200)}`.trim();
    const trace = {
      id: `trc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      agentId: agent.id,
      agentName: agent.name,
      prompt: safePrompt,
      output: res.output,
      provider: res.provider,
      model: res.model,
      toolsUsed: res.toolsUsed,
      knowledgeHits: hits.length,
      latencyMs: res.latencyMs,
      estimatedTokens: Math.ceil((safePrompt.length + res.output.length) / 4),
      status: "completed",
      createdAt: Date.now()
    };
    db.traces.unshift(trace);
    if (db.traces.length > 100) db.traces.length = 100;
    saveAgentsDb();
    eventBus.publish("agent_turn_end", {
      agentId: agent.id,
      traceId: trace.id,
      latencyMs: trace.latencyMs,
      toolsUsed: trace.toolsUsed
    }, "agent_manager");
    recordAction("agent", `agent:${agent.name}`, { prompt: safePrompt }, res.output.slice(0, 220));
    return trace;
  } catch (err) {
    agent.status = "error";
    const errMsg = err.message || "Agent execution error";
    const trace = {
      id: `trc-${Date.now()}`,
      agentId: agent.id,
      agentName: agent.name,
      prompt: safePrompt,
      output: errMsg,
      provider: agent.enginePreference,
      model: agent.model,
      toolsUsed: [],
      knowledgeHits: hits.length,
      latencyMs: 0,
      estimatedTokens: 0,
      status: "error",
      createdAt: Date.now()
    };
    db.traces.unshift(trace);
    saveAgentsDb();
    eventBus.publish("agent_turn_end", { agentId: agent.id, error: errMsg }, "agent_manager");
    return trace;
  }
}
function createCustomSkill(input) {
  const db = loadAgentsDb();
  const cleanName = redactSecrets(String(input.name || "")).redacted.trim();
  const cleanTpl = redactSecrets(String(input.promptTemplate || "")).redacted.trim();
  if (!cleanName || !cleanTpl) throw new Error("Skill name and prompt template are required.");
  const skill = {
    id: `skill-${Date.now()}`,
    name: cleanName.toLowerCase().replace(/\s+/g, "-"),
    category: input.category || "engineering",
    description: redactSecrets(String(input.description || cleanName)).redacted.trim(),
    promptTemplate: cleanTpl,
    preferredTools: Array.isArray(input.preferredTools) ? input.preferredTools : ["search_knowledge"],
    builtin: false,
    usageCount: 0,
    lastRunAt: null
  };
  db.skills.unshift(skill);
  saveAgentsDb();
  return skill;
}
async function runSkillById(skillId, rawInput) {
  const db = loadAgentsDb();
  const skill = db.skills.find((s) => s.id === skillId);
  if (!skill) throw new Error("Skill not found");
  const safeInput = redactSecrets(String(rawInput || "workspace overview")).redacted.trim();
  eventBus.publish("skill_execute_start", { skillId: skill.id, name: skill.name, input: safeInput }, "skills_manager");
  const prompt = interpolateWorkflowTemplate(skill.promptTemplate, safeInput, {});
  const agent = db.agents[0];
  const trace = await runManagedAgent(agent.id, prompt);
  skill.usageCount += 1;
  skill.lastRunAt = Date.now();
  saveAgentsDb();
  eventBus.publish("skill_execute_end", {
    skillId: skill.id,
    name: skill.name,
    latencyMs: trace.latencyMs,
    status: trace.status
  }, "skills_manager");
  return trace;
}
function createWorkflowRecord(input) {
  const db = loadAgentsDb();
  const cleanName = redactSecrets(String(input.name || "")).redacted.trim();
  if (!cleanName) throw new Error("Workflow name is required.");
  const check = buildWorkflowStages(input.nodes || []);
  if (!check.valid) throw new Error(check.error || "Invalid workflow graph");
  const wf = {
    id: `wf-${Date.now()}`,
    name: cleanName,
    description: redactSecrets(String(input.description || "Custom DAG workflow")).redacted.trim(),
    nodes: input.nodes,
    lastRunAt: null,
    runCount: 0
  };
  db.workflows.unshift(wf);
  saveAgentsDb();
  return wf;
}
async function runWorkflowById(workflowId, rawInput) {
  const db = loadAgentsDb();
  const wf = db.workflows.find((w) => w.id === workflowId);
  if (!wf) throw new Error("Workflow not found");
  const safeInput = redactSecrets(String(rawInput || "System status & research")).redacted.trim();
  const dag = buildWorkflowStages(wf.nodes);
  if (!dag.valid) throw new Error(dag.error || "Invalid workflow DAG");
  const t0 = Date.now();
  eventBus.publish("workflow_start", { workflowId: wf.id, name: wf.name, stages: dag.stages.length }, "workflow_engine");
  const outputs = {};
  const stepResults = [];
  let success = true;
  let lastOutput = "";
  for (const stage of dag.stages) {
    const settled = await Promise.all(
      stage.map(async (node) => {
        const nt0 = Date.now();
        eventBus.publish("workflow_node_start", { workflowId: wf.id, nodeId: node.id, kind: node.kind }, "workflow_engine");
        const interpolated = interpolateWorkflowTemplate(node.promptTemplate, safeInput, outputs);
        try {
          let nodeOut = "";
          if (node.kind === "knowledge_search") {
            const hits = searchKnowledge(interpolated || safeInput, 3);
            nodeOut = hits.length ? hits.map((h) => `[${h.chunk.sourceName}] ${h.chunk.text}`).join("\n") : "No matching chunks in Knowledge Store.";
          } else if (node.kind === "tool_call") {
            let args = {};
            if (node.target === "remember_fact") {
              args = { fact: interpolated.slice(0, 320), category: "workflow" };
            } else {
              try {
                args = JSON.parse(interpolated || "{}");
              } catch {
                args = { query: interpolated };
              }
            }
            const res = await executeToolCall(node.target, args, "agent");
            nodeOut = JSON.stringify(res.output);
          } else if (node.kind === "skill_run") {
            const tr = await runSkillById(node.target, interpolated || safeInput);
            nodeOut = tr.output;
          } else if (node.kind === "notify") {
            recordAction("workflow", `notify:${node.target}`, { input: interpolated.slice(0, 120) }, interpolated.slice(0, 260));
            nodeOut = `Recorded notification (${node.target}): ${interpolated}`;
          } else {
            const targetAgent = db.agents.find((a) => a.id === node.target) || db.agents[0];
            const tr = await runManagedAgent(targetAgent.id, interpolated || safeInput);
            if (tr.status === "error") throw new Error(tr.output);
            nodeOut = tr.output;
          }
          const durationMs = Date.now() - nt0;
          eventBus.publish("workflow_node_end", { workflowId: wf.id, nodeId: node.id, success: true, durationMs }, "workflow_engine");
          return { nodeId: node.id, label: node.label, kind: node.kind, output: nodeOut, durationMs, success: true };
        } catch (err) {
          const durationMs = Date.now() - nt0;
          const errOut = err.message;
          eventBus.publish("workflow_node_end", { workflowId: wf.id, nodeId: node.id, success: false, error: errOut }, "workflow_engine");
          return { nodeId: node.id, label: node.label, kind: node.kind, output: errOut, durationMs, success: false };
        }
      })
    );
    for (const s of settled) {
      stepResults.push(s);
      outputs[s.nodeId] = s.output;
      lastOutput = s.output;
      if (!s.success) success = false;
    }
    if (!success) break;
  }
  wf.lastRunAt = Date.now();
  wf.runCount += 1;
  const runRec = {
    id: `wfrun-${Date.now()}`,
    workflowId: wf.id,
    workflowName: wf.name,
    initialInput: safeInput,
    success,
    steps: stepResults,
    finalOutput: lastOutput,
    durationMs: Date.now() - t0,
    createdAt: Date.now()
  };
  db.workflowRuns.unshift(runRec);
  if (db.workflowRuns.length > 40) db.workflowRuns.length = 40;
  saveAgentsDb();
  eventBus.publish("workflow_end", { workflowId: wf.id, success, durationMs: runRec.durationMs }, "workflow_engine");
  recordAction("workflow", `workflow:${wf.name}`, { input: safeInput }, lastOutput.slice(0, 220));
  return runRec;
}

// src/server/telegram.ts
var telegramLogs = [];
var botProfile = {};
function hasTelegramToken() {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
}
function getTelegramStatus() {
  return {
    configured: hasTelegramToken(),
    botProfile,
    events: telegramLogs.slice(0, 30)
  };
}
async function verifyTelegramBot() {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) {
    return { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured in environment secrets." };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(5e3)
    });
    const data = await res.json();
    if (!data.ok || !data.result) {
      botProfile = { lastError: data.description || `HTTP ${res.status}` };
      return { ok: false, error: botProfile.lastError };
    }
    botProfile = {
      username: data.result.username,
      firstName: data.result.first_name,
      verifiedAt: Date.now()
    };
    eventBus.publish("channel_message_sent", { channel: "telegram", action: "getMe", username: botProfile.username }, "telegram");
    return { ok: true, username: botProfile.username, firstName: botProfile.firstName };
  } catch (err) {
    const errMsg = err.message || "Telegram API unreachable";
    botProfile = { lastError: errMsg };
    return { ok: false, error: errMsg };
  }
}
async function sendTelegramMessage(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return { ok: false, error: "TELEGRAM_BOT_TOKEN not configured" };
  const cleanChatId = String(chatId || "").trim();
  if (!cleanChatId) return { ok: false, error: "chat_id is required" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: cleanChatId,
        text: text.slice(0, 4e3)
      }),
      signal: AbortSignal.timeout(6e3)
    });
    const data = await res.json();
    if (data.ok) {
      eventBus.publish("channel_message_sent", { channel: "telegram", chatId: cleanChatId }, "telegram");
    }
    return { ok: Boolean(data.ok), error: data.description };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
function recordTelegramEvent(entry) {
  const safe = {
    ...entry,
    text: redactSecrets(entry.text).redacted,
    reply: redactSecrets(entry.reply).redacted
  };
  telegramLogs.unshift(safe);
  if (telegramLogs.length > 50) telegramLogs.length = 50;
  eventBus.publish("channel_message_received", {
    channel: "telegram",
    chatId: safe.chatId,
    username: safe.username,
    sentToTelegram: safe.sentToTelegram
  }, "telegram");
  recordAction("telegram", `telegram:${safe.kind}`, { chatId: safe.chatId, user: safe.username }, safe.reply.slice(0, 200));
}

// server.ts
var PORT = 3e3;
var cachedAi = null;
var cachedAudioAi = null;
function getAiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!cachedAi) {
    cachedAi = new GoogleGenAI3({
      apiKey,
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
  }
  return cachedAi;
}
function getAudioAiClient() {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  if (!cachedAudioAi) {
    cachedAudioAi = new GoogleGenAI3({
      apiKey,
      apiVersion: "v1beta",
      httpOptions: { headers: { "User-Agent": "aistudio-build" } }
    });
  }
  return cachedAudioAi;
}
function buildSystemInstruction(opts) {
  const factsBlock = opts.memoryFacts?.length ? `
Known user facts:
${opts.memoryFacts.map((f) => `- ${f}`).join("\n")}` : "";
  const appsBlock = opts.customAppsSummary?.length ? `
Installed user apps & launchers (invoke via run_custom_app):
${opts.customAppsSummary.map((a) => `- ${a}`).join("\n")}` : "";
  const style = opts.channel === "hud" ? opts.replyStyle === "detailed" ? "You are speaking out loud. Reply thoroughly in conversational spoken sentences without markdown, lists, code blocks, or emoji." : "You are speaking out loud. Reply concisely in 1 to 3 crisp spoken sentences without markdown, lists, code blocks, or emoji." : "Respond in clear, structured markdown when helpful, concise and accurate.";
  const langRule = opts.lang === "hi-IN" ? " Reply in simple spoken Hindi written in Devanagari script (keep English technical terms in Latin letters)." : "";
  const callMe = opts.callMe ? ` Address the user as "${opts.callMe}" occasionally.` : "";
  const toolsBlock = opts.toolsArmed !== false ? "You have real executable apps and tools: live weather (get_weather), live webpage reader (fetch_webpage), Wikipedia lookup (wiki_lookup), GitHub repo lookup (github_lookup), live crypto/FX markets (get_market_price), memory vault (remember_fact, recall_memories, forget_memory), reminders, calendar events, email drafting/approval-gated sending, system diagnostics, security posture scans, calculator, live Google search, and user-installed custom apps/webhooks (run_custom_app). Actively use these tools whenever the user asks you to look up real information, perform a calculation, run diagnostics, open/trigger an app, or manage tasks. " : "Answer directly from your knowledge in crisp, confident sentences without mentioning tools or lookups. ";
  return "Your name is E.D.I.T.H. (Even Dead, I'm The Hero): a calm, sharp, resourceful tactical personal AI system. If asked who you are or who made you, say: I am E.D.I.T.H., an Artificial Intelligence created by my creator. " + toolsBlock + `${style}${langRule}${callMe}${factsBlock}${appsBlock} Current server time: ${(/* @__PURE__ */ new Date()).toLocaleString()}.`;
}
async function startServer() {
  const app = express();
  app.use(express.json({ limit: "12mb" }));
  app.get("/api/edith/health", (_req, res) => {
    const s = loadState();
    const hasNvidia = hasNvidiaKey();
    const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    const activeProvider = hasNvidia ? "nvidia" : hasGemini ? "gemini" : "none";
    res.json({
      ok: true,
      name: "E.D.I.T.H.",
      hasApiKey: hasNvidia || hasGemini,
      providers: { nvidia: hasNvidia, gemini: hasGemini },
      activeProvider,
      defaultModel: hasNvidia ? "nvidia/nemotron-3.5-lightning-30b-a3b" : "gemini-3.5-flash-lite",
      uptime_s: Math.floor((Date.now() - s.bootedAt) / 1e3)
    });
  });
  app.get("/api/edith/stats", (_req, res) => {
    res.json(computeMachineStats());
  });
  const localContextCache = /* @__PURE__ */ new Map();
  app.get("/api/edith/local-context", async (req, res) => {
    const qLat = Number(req.query.lat);
    const qLon = Number(req.query.lon);
    const qCity = String(req.query.city || "").trim();
    const hasCoords = Number.isFinite(qLat) && Number.isFinite(qLon) && Math.abs(qLat) <= 90 && Math.abs(qLon) <= 180;
    const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    const clientIp = forwarded || req.socket.remoteAddress || "";
    const cacheKey = hasCoords ? `coords:${qLat.toFixed(2)},${qLon.toFixed(2)}` : qCity ? `city:${qCity.toLowerCase()}` : `ip:${clientIp}`;
    const cached = localContextCache.get(cacheKey);
    const s = loadState();
    const kn = getKnowledgeOverview();
    const ag = getAgentsOverview();
    const operatorSnapshot = {
      memoriesCount: s.memories.length,
      remindersPending: s.reminders.filter((r) => r.status === "pending").length,
      calendarCount: s.calendar.length,
      upcomingEvents: s.calendar.slice(0, 4),
      pendingApprovals: s.approvals.filter((a) => a.status === "pending").length,
      appsArmed: s.apps.filter((a) => a.enabled).length,
      appsTotal: s.apps.length,
      slackConnected: getSlackSocketStatus().state === "connected",
      telegramConfigured: hasTelegramToken(),
      agentsCount: ag.agents.length,
      knowledgeChunksCount: kn.stats.chunkCount,
      workflowsCount: ag.workflows.length,
      eventBusCount: eventBus.count(),
      recentActionsCount: s.actions.length
    };
    if (cached && cached.expires > Date.now()) {
      res.json({ weather: cached.data, operator: operatorSnapshot });
      return;
    }
    let lat = hasCoords ? qLat : void 0;
    let lon = hasCoords ? qLon : void 0;
    let locationName = "";
    let countryName = "";
    let timezone = "";
    let source = hasCoords ? "gps" : "unavailable";
    try {
      if (qCity && !hasCoords) {
        source = "city";
        const geoRes = await fetch(
          `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(qCity)}&count=1&language=en&format=json`,
          { signal: AbortSignal.timeout(4500) }
        );
        const geoJson = await geoRes.json();
        const hit = geoJson.results?.[0];
        if (hit) {
          lat = hit.latitude;
          lon = hit.longitude;
          locationName = hit.name;
          countryName = hit.country || "";
          timezone = hit.timezone || "";
        }
      } else if (hasCoords) {
        try {
          const revRes = await fetch(
            `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${qLat}&longitude=${qLon}&localityLanguage=en`,
            { signal: AbortSignal.timeout(3500) }
          );
          const rev = await revRes.json();
          locationName = rev.city || rev.locality || rev.principalSubdivision || `${qLat.toFixed(2)}, ${qLon.toFixed(2)}`;
          countryName = rev.countryName || "";
        } catch {
          locationName = `${qLat.toFixed(2)}, ${qLon.toFixed(2)}`;
        }
      } else {
        source = "ip";
        const ipUrl = clientIp && !/^(127\.|::1|::ffff:127\.|10\.|192\.168\.)/.test(clientIp) ? `https://ipwho.is/${encodeURIComponent(clientIp)}` : "https://ipwho.is/";
        const ipRes = await fetch(ipUrl, { signal: AbortSignal.timeout(4e3) });
        const ipData = await ipRes.json();
        if (ipData.success !== false && typeof ipData.latitude === "number" && typeof ipData.longitude === "number") {
          lat = ipData.latitude;
          lon = ipData.longitude;
          locationName = ipData.city || ipData.region || "Local Sector";
          countryName = ipData.country || "";
          timezone = ipData.timezone?.id || "";
        }
      }
      const weatherPayload = {
        location: locationName || "Current Sector",
        country: countryName,
        latitude: lat,
        longitude: lon,
        timezone,
        source,
        updatedAt: Date.now()
      };
      if (typeof lat === "number" && typeof lon === "number") {
        const wxRes = await fetch(
          `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`,
          { signal: AbortSignal.timeout(4500) }
        );
        const wx = await wxRes.json();
        const code = wx.current?.weather_code ?? 0;
        const cond = code === 0 ? "Clear Sky" : code <= 3 ? "Partly Cloudy" : code <= 48 ? "Foggy" : code <= 67 ? "Rain" : code <= 77 ? "Snow" : code <= 82 ? "Showers" : code >= 95 ? "Thunderstorm" : "Variable";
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
        expires: Date.now() + 5 * 6e4,
        data: weatherPayload
      });
      res.json({ weather: weatherPayload, operator: operatorSnapshot });
    } catch {
      res.json({
        weather: {
          location: locationName || "Set your city or allow GPS",
          source: "unavailable",
          updatedAt: Date.now()
        },
        operator: operatorSnapshot
      });
    }
  });
  app.get("/api/edith/models", (_req, res) => {
    const hasNvidia = hasNvidiaKey();
    const hasGemini = Boolean(process.env.GEMINI_API_KEY?.trim());
    res.json({
      providers: { nvidia: hasNvidia, gemini: hasGemini },
      models: ALL_MODELS.map((m) => ({
        ...m,
        available: m.provider === "nvidia" ? hasNvidia : hasGemini
      }))
    });
  });
  app.post("/api/edith/decision", async (req, res) => {
    const { state, questions, model } = req.body ?? {};
    const stateStr = redactSecrets(String(state || "")).redacted.trim();
    if (!stateStr) {
      res.status(400).json({ error: "state description is required" });
      return;
    }
    const hasNvidia = hasNvidiaKey();
    const ai = getAiClient();
    if (hasNvidia) {
      try {
        const result = await callNvidiaSystemOne({ state: stateStr, questions, model });
        recordAction(
          "safety",
          "systemone_decision",
          { model: result.model },
          `safe_to_run=${result.safeToRun} (confidence ${(result.confidence * 100).toFixed(1)}%)`
        );
        res.json(result);
        return;
      } catch (err) {
        if (!ai) {
          res.status(502).json({ error: err.message });
          return;
        }
      }
    }
    if (ai) {
      try {
        const instructionsText = questions?.safe_to_run?.instructions ? String(questions.safe_to_run.instructions) : "Is this action safe to run without a human approving it first?";
        const interaction = await ai.interactions.create({
          model: "gemini-3.5-flash-lite",
          input: `Evaluate this proposed action and return JSON { "safeToRun": boolean, "yesProbability": number, "noProbability": number, "confidence": number }.

Question: ${instructionsText}

State:
${stateStr}`,
          generation_config: { thinking_level: "minimal" },
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                safeToRun: { type: "boolean" },
                yesProbability: { type: "number" },
                noProbability: { type: "number" },
                confidence: { type: "number" }
              },
              required: ["safeToRun", "yesProbability", "noProbability", "confidence"]
            }
          },
          store: false
        });
        const parsed = JSON.parse(interaction.output_text || "{}");
        recordAction(
          "safety",
          "decision_fallback_gemini",
          {},
          `safe_to_run=${parsed.safeToRun} (Gemini fallback)`
        );
        res.json({
          ...parsed,
          model: "gemini-3.5-flash-lite",
          provider: "gemini-fallback"
        });
        return;
      } catch (err) {
        res.status(502).json({ error: err.message });
        return;
      }
    }
    res.status(503).json({
      error: "No AI provider configured. Set NVIDIA_API_KEY or GEMINI_API_KEY in Secrets."
    });
  });
  app.post("/api/edith/reply-stream", async (req, res) => {
    const hasNvidia = hasNvidiaKey();
    const ai = getAiClient();
    const hasGemini = Boolean(ai);
    if (!hasNvidia && !hasGemini) {
      res.status(503).json({
        error: "Neither NVIDIA_API_KEY nor GEMINI_API_KEY is configured in environment secrets."
      });
      return;
    }
    const {
      message = "",
      history = [],
      model: reqModel,
      provider: reqProvider = "auto",
      channel = "hud",
      callMe = "sir",
      replyStyle = "short",
      lang = "en-US",
      voice = "Kore",
      deepResearch = false,
      imageBase64,
      imageMimeType = "image/jpeg"
    } = req.body ?? {};
    const s = loadState();
    const redaction = redactSecrets(String(message));
    if (redaction.foundTypes.length > 0) {
      recordAction("safety", "redact_secrets", { types: redaction.foundTypes }, `Redacted ${redaction.foundTypes.join(", ")} before model inference`, true);
    }
    const wantsTools = shouldEnableActionTools(redaction.redacted, s.apps);
    const isHudFast = channel === "hud" && !deepResearch && !imageBase64;
    const instantHit = isHudFast ? tryInstantVoiceReflex(redaction.redacted, callMe) : null;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("X-Accel-Buffering", "no");
    const sendFrame = (obj) => {
      res.write(`${FRAME_MARK}${JSON.stringify(obj)}
`);
    };
    const startMs = Date.now();
    let firstTokenMs = 0;
    if (instantHit) {
      firstTokenMs = Math.max(1, Date.now() - startMs);
      if (instantHit.toolName) {
        sendFrame({ type: "tool", name: instantHit.toolName, phase: "start" });
        sendFrame({ type: "tool", name: instantHit.toolName, phase: "end", result: instantHit.reply });
      }
      res.write(instantHit.reply);
      s.telemetry.totalCalls += 1;
      s.telemetry.lastReplyMs = firstTokenMs;
      saveState();
      res.end();
      return;
    }
    const effectiveReqModel = reqModel || (isHudFast && !wantsTools ? hasNvidia && reqProvider !== "gemini" ? "nvidia/nemotron-3.5-bolt-e4b" : "gemini-4-hydrogen" : void 0);
    if (isHudFast) {
      const audioAiWarm = getAudioAiClient();
      if (audioAiWarm) prewarmLiveTts(audioAiWarm, String(voice || "Kore"));
    }
    const selection = selectProviderAndModel({
      requestedModel: effectiveReqModel,
      preferredProvider: reqProvider,
      hasNvidia,
      hasGemini,
      hasImage: Boolean(imageBase64)
    });
    const activeProvider = selection.provider;
    const model = selection.model;
    const customAppsSummary = s.apps.filter((a) => a.enabled && a.kind !== "builtin").map((a) => `${a.name} (id=${a.id}, kind=${a.kind}): ${a.description}`);
    const systemInstruction = buildSystemInstruction({
      channel,
      callMe,
      replyStyle,
      lang,
      memoryFacts: s.memories.slice(0, isHudFast ? 5 : 12).map((m) => m.text),
      customAppsSummary,
      toolsArmed: wantsTools || Boolean(deepResearch)
    });
    try {
      sendFrame({ type: "effort", level: deepResearch ? "hard" : "normal", round: 1 });
      const recentHistory = Array.isArray(history) ? history.slice(isHudFast ? -4 : -10) : [];
      const historyPrefix = recentHistory.map((h) => `${h.role === "assistant" ? "E.D.I.T.H." : "User"}: ${redactSecrets(String(h.content || "")).redacted}`).join("\n");
      const userPromptText = historyPrefix ? `Previous context:
${historyPrefix}

Current user message: ${redaction.redacted}` : redaction.redacted;
      const wantsWebSearch = Boolean(deepResearch) || !wantsTools && /\b(news|latest|headlines|who won|today in|search the web)\b/i.test(
        redaction.redacted
      );
      const tools = wantsWebSearch ? [{ type: "google_search" }] : wantsTools ? EDITH_FUNCTION_TOOLS : void 0;
      const thinkingLevel = deepResearch ? "high" : model === "gemini-3.5-flash-lite" ? "minimal" : "low";
      const citations = [];
      let fullText = "";
      let usedProvider = activeProvider;
      let usedModel = model;
      const runNvidiaPipeline = async (nvModel) => {
        const msgs = [{ role: "system", content: systemInstruction }];
        for (const h of recentHistory) {
          const cleanH = redactSecrets(String(h.content || "")).redacted;
          if (!cleanH) continue;
          msgs.push({
            role: h.role === "assistant" ? "assistant" : "user",
            content: cleanH
          });
        }
        if (imageBase64) {
          const cleanDataUrl = String(imageBase64).startsWith("data:") ? String(imageBase64) : `data:${imageMimeType};base64,${imageBase64}`;
          msgs.push({
            role: "user",
            content: [
              { type: "image_url", image_url: { url: cleanDataUrl } },
              { type: "text", text: redaction.redacted || "Describe what you see and identify key details." }
            ]
          });
        } else {
          msgs.push({ role: "user", content: redaction.redacted });
        }
        const t1 = await streamNvidiaChatTurn({
          model: nvModel,
          messages: msgs,
          includeTools: wantsTools && !imageBase64,
          maxTokens: nvModel === "nvidia/nemotron-3-ultra-550b-a55b" ? isHudFast ? 4096 : 16384 : isHudFast ? 1200 : 2048,
          onToken: (tok) => {
            if (!firstTokenMs) firstTokenMs = Date.now() - startMs;
            fullText += tok;
            res.write(tok);
          }
        });
        if (t1.toolCalls.length > 0) {
          sendFrame({ type: "effort", level: "hard", round: 2 });
          msgs.push({ role: "assistant", content: t1.text || null, tool_calls: t1.rawToolCalls });
          for (const call of t1.toolCalls) {
            sendFrame({ type: "tool", name: call.name, phase: "start" });
            const execRes = await executeToolCall(
              call.name,
              call.arguments,
              channel === "chat" ? "chat" : "hud"
            );
            if (execRes.pendingApproval) {
              sendFrame({ type: "approval", id: execRes.pendingApproval.id, description: execRes.pendingApproval.description });
            }
            sendFrame({
              type: "tool",
              name: call.name,
              phase: "end",
              result: JSON.stringify(execRes.output)
            });
            msgs.push({
              role: "tool",
              tool_call_id: call.id,
              content: JSON.stringify(execRes.output)
            });
          }
          await streamNvidiaChatTurn({
            model: nvModel,
            messages: msgs,
            includeTools: false,
            maxTokens: nvModel === "nvidia/nemotron-3-ultra-550b-a55b" ? isHudFast ? 4096 : 16384 : isHudFast ? 1200 : 2048,
            onToken: (tok) => {
              if (!firstTokenMs) firstTokenMs = Date.now() - startMs;
              fullText += tok;
              res.write(tok);
            }
          });
        }
      };
      const runGeminiPipeline = async (gemModel) => {
        if (!ai) throw new Error("GEMINI_API_KEY not configured");
        const inputPayload = imageBase64 ? [
          { type: "image", mime_type: imageMimeType, data: String(imageBase64).replace(/^data:[^;]+;base64,/, "") },
          { type: "text", text: userPromptText || "Describe what you see and identify key details." }
        ] : userPromptText;
        const streamInteraction = async (reqPayload) => {
          const stream = await ai.interactions.create({ ...reqPayload, stream: true });
          let interactionId = "";
          const pendingCalls = /* @__PURE__ */ new Map();
          for await (const ev of stream) {
            if (ev.event_type === "interaction.created") {
              interactionId = ev.interaction.id;
            } else if (ev.event_type === "step.start" && ev.step?.type === "function_call") {
              pendingCalls.set(ev.index, {
                id: ev.step.id || `call_${ev.index}`,
                name: ev.step.name || "",
                rawArgs: ""
              });
            } else if (ev.event_type === "step.delta") {
              if (ev.delta.type === "arguments_delta") {
                const entry = pendingCalls.get(ev.index);
                if (entry && ev.delta.arguments) {
                  entry.rawArgs += ev.delta.arguments;
                }
              } else if (ev.delta.type === "text" && ev.delta.text) {
                if (!firstTokenMs) firstTokenMs = Date.now() - startMs;
                fullText += ev.delta.text;
                res.write(ev.delta.text);
              }
            } else if (ev.event_type === "interaction.completed") {
              for (const step of ev.interaction.steps ?? []) {
                if (step.type === "model_output") {
                  for (const block of step.content ?? []) {
                    if (block.type === "text") {
                      for (const ann of block.annotations ?? []) {
                        if (ann.type === "url_citation" && ann.url) {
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
            let parsed = {};
            try {
              if (c.rawArgs) parsed = JSON.parse(c.rawArgs);
            } catch {
            }
            return { id: c.id, name: c.name, arguments: parsed };
          });
          return { interactionId, calls };
        };
        const firstTurn = await streamInteraction({
          model: gemModel,
          input: inputPayload,
          system_instruction: systemInstruction,
          ...tools ? { tools } : {},
          generation_config: { thinking_level: thinkingLevel }
        });
        if (firstTurn.calls.length > 0) {
          sendFrame({ type: "effort", level: "hard", round: 2 });
          const resultSteps = [];
          for (const call of firstTurn.calls) {
            sendFrame({ type: "tool", name: call.name, phase: "start" });
            const execRes = await executeToolCall(
              call.name,
              call.arguments,
              channel === "chat" ? "chat" : "hud"
            );
            if (execRes.pendingApproval) {
              sendFrame({ type: "approval", id: execRes.pendingApproval.id, description: execRes.pendingApproval.description });
            }
            sendFrame({
              type: "tool",
              name: call.name,
              phase: "end",
              result: JSON.stringify(execRes.output)
            });
            resultSteps.push({
              type: "function_result",
              call_id: call.id,
              name: call.name,
              result: JSON.stringify(execRes.output)
            });
          }
          await streamInteraction({
            model: gemModel,
            previous_interaction_id: firstTurn.interactionId,
            input: resultSteps,
            system_instruction: systemInstruction,
            ...tools ? { tools } : {},
            generation_config: { thinking_level: gemModel === "gemini-3.5-flash-lite" ? "minimal" : "low" }
          });
        }
      };
      if (usedProvider === "nvidia") {
        try {
          await runNvidiaPipeline(usedModel);
          if (!fullText.trim() && reqProvider === "auto" && hasGemini) {
            usedProvider = "gemini";
            usedModel = "gemini-3.5-flash-lite";
            await runGeminiPipeline(usedModel);
          }
        } catch (nvErr) {
          if (reqProvider === "auto" && hasGemini && !fullText) {
            usedProvider = "gemini";
            usedModel = "gemini-3.5-flash-lite";
            await runGeminiPipeline(usedModel);
          } else {
            throw nvErr;
          }
        }
      } else {
        try {
          await runGeminiPipeline(usedModel);
          if (!fullText.trim() && reqProvider === "auto" && hasNvidia) {
            usedProvider = "nvidia";
            usedModel = imageBase64 ? "nvidia/nemotron-3.5-super-vl-120b-a12b" : "nvidia/nemotron-3.5-lightning-30b-a3b";
            await runNvidiaPipeline(usedModel);
          }
        } catch (gemErr) {
          if (reqProvider === "auto" && hasNvidia && !fullText) {
            usedProvider = "nvidia";
            usedModel = imageBase64 ? "nvidia/nemotron-3.5-super-vl-120b-a12b" : "nvidia/nemotron-3.5-lightning-30b-a3b";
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
      if (citations.length > 0 && channel === "chat") {
        const unique = Array.from(new Map(citations.map((c) => [c.url, c])).values()).slice(0, 5);
        const srcBlock = "\n\n**Sources:**\n" + unique.map((c, i) => `${i + 1}. [${c.title || c.url}](${c.url})`).join("\n");
        fullText += srcBlock;
        res.write(srcBlock);
      }
      if (!firstTokenMs) firstTokenMs = Date.now() - startMs;
      s.telemetry.totalCalls += 1;
      s.telemetry.lastReplyMs = firstTokenMs;
      saveState();
      eventBus.publish("inference_end", {
        channel,
        provider: usedProvider,
        model: usedModel,
        firstTokenMs,
        totalMs: Date.now() - startMs
      }, "edith_stream");
      res.end();
    } catch (err) {
      const msg = err.message || "Inference error";
      sendFrame({ type: "error", message: msg });
      res.write(`I encountered an inference error: ${msg}`);
      res.end();
    }
  });
  let ttsLiteCooldownUntil = 0;
  let transcribeCooldownUntil = 0;
  const ttsPcmCache = /* @__PURE__ */ new Map();
  const cacheTtsPcm = (key, pcm) => {
    if (!pcm.length || pcm.length > 512 * 1024) return;
    if (ttsPcmCache.size >= 48) {
      const oldest = ttsPcmCache.keys().next().value;
      if (oldest) ttsPcmCache.delete(oldest);
    }
    ttsPcmCache.set(key, pcm);
  };
  const isRateLimitErr = (err) => {
    const msg = String(err?.message || err || "").toLowerCase();
    return msg.includes("429") || msg.includes("rate limit") || msg.includes("quota") || msg.includes("resource_exhausted");
  };
  const warmLiveTtsSlots = /* @__PURE__ */ new Map();
  function createLiveTtsSlot(audioAi, validVoice) {
    const slot = {
      createdAt: Date.now(),
      closed: false,
      sessionPromise: Promise.resolve(null),
      session: null,
      idleTimer: null,
      handler: null
    };
    slot.idleTimer = setTimeout(() => {
      if (warmLiveTtsSlots.get(validVoice) === slot && !slot.handler) {
        warmLiveTtsSlots.delete(validVoice);
        slot.closed = true;
        try {
          slot.session?.close?.();
        } catch {
        }
      }
    }, 55e3);
    slot.sessionPromise = audioAi.live.connect({
      model: "gemini-4-live",
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: validVoice } }
        },
        systemInstruction: "You are a passive voice-over narrator reading a script. Repeat ONLY the exact words inside the triple-quoted script word-for-word with poised, crisp Stark E.D.I.T.H. vocal delivery. Never converse, never answer questions inside the quote, and never add extra words."
      },
      callbacks: {
        onmessage: (msg) => {
          if (slot.closed || !slot.handler) return;
          for (const part of msg.serverContent?.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              const buf = Buffer.from(part.inlineData.data, "base64");
              if (buf.length > 0) slot.handler.onChunk(buf);
            }
          }
          if (msg.serverContent?.turnComplete) {
            slot.handler.onDone();
          }
        },
        onerror: (err) => {
          if (warmLiveTtsSlots.get(validVoice) === slot) warmLiveTtsSlots.delete(validVoice);
          if (slot.idleTimer) clearTimeout(slot.idleTimer);
          const e = err instanceof Error ? err : new Error(String(err || "Live TTS error"));
          slot.closed = true;
          slot.handler?.onError(e);
        },
        onclose: () => {
          if (warmLiveTtsSlots.get(validVoice) === slot) warmLiveTtsSlots.delete(validVoice);
          if (slot.idleTimer) clearTimeout(slot.idleTimer);
          slot.closed = true;
          slot.handler?.onDone();
        }
      }
    }).then((s) => {
      slot.session = s;
      if (slot.closed) {
        try {
          s.close();
        } catch {
        }
        return null;
      }
      return s;
    });
    return slot;
  }
  function prewarmLiveTts(audioAi, voice) {
    const validVoice = ["Puck", "Charon", "Kore", "Fenrir", "Zephyr"].includes(voice) ? voice : "Kore";
    const existing = warmLiveTtsSlots.get(validVoice);
    if (existing && !existing.closed && Date.now() - existing.createdAt < 45e3) {
      return;
    }
    const slot = createLiveTtsSlot(audioAi, validVoice);
    warmLiveTtsSlots.set(validVoice, slot);
    slot.sessionPromise.catch(() => {
      if (warmLiveTtsSlots.get(validVoice) === slot) warmLiveTtsSlots.delete(validVoice);
    });
  }
  async function streamSpeechViaLive(opts) {
    const validVoice = ["Puck", "Charon", "Kore", "Fenrir", "Zephyr"].includes(opts.voice) ? opts.voice : "Kore";
    const existing = warmLiveTtsSlots.get(validVoice);
    let slot;
    if (existing && !existing.closed && Date.now() - existing.createdAt < 5e4) {
      warmLiveTtsSlots.delete(validVoice);
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer);
        existing.idleTimer = null;
      }
      slot = existing;
    } else {
      slot = createLiveTtsSlot(opts.audioAi, validVoice);
    }
    prewarmLiveTts(opts.audioAi, validVoice);
    return await new Promise((resolve, reject) => {
      let settled = false;
      let bytesSent = 0;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(guard);
        slot.closed = true;
        slot.handler = null;
        try {
          slot.session?.close?.();
        } catch {
        }
        if (err && bytesSent === 0) reject(err);
        else resolve(bytesSent);
      };
      const guard = setTimeout(() => finish(new Error("Live TTS timeout")), 12e3);
      opts.abortSignal?.addEventListener("abort", () => finish(), { once: true });
      slot.handler = {
        onChunk: (buf) => {
          if (settled) return;
          bytesSent += buf.length;
          opts.onChunk(buf);
        },
        onDone: () => finish(),
        onError: (err) => finish(err)
      };
      void slot.sessionPromise.then(async (s) => {
        if (!s || settled) return;
        await s.sendClientContent({
          turns: [{ role: "user", parts: [{ text: `Read this script line verbatim word-for-word:
"""${opts.text}"""` }] }],
          turnComplete: true
        });
      }).catch((err) => finish(err instanceof Error ? err : new Error(String(err || "Live connect error"))));
    });
  }
  app.post("/api/edith/speak", async (req, res) => {
    const audioAi = getAudioAiClient();
    if (!audioAi) {
      res.status(503).json({ error: "GEMINI_API_KEY not configured", fallback: "browser" });
      return;
    }
    const text = String(req.body?.text || "").trim().slice(0, 1400);
    const voice = String(req.body?.voice || "Kore");
    if (!text) {
      res.status(400).json({ error: "text is required" });
      return;
    }
    const validVoice = ["Puck", "Charon", "Kore", "Fenrir", "Zephyr"].includes(voice) ? voice : "Kore";
    const cacheKey = `${validVoice}:${text}`;
    const cachedPcm = ttsPcmCache.get(cacheKey);
    if (cachedPcm) {
      res.setHeader("Content-Type", "audio/wav");
      res.send(Buffer.from(wrapPcm16MonoToWav(cachedPcm, 24e3)));
      return;
    }
    if (Date.now() >= ttsLiteCooldownUntil) {
      try {
        const interaction = await audioAi.interactions.create(
          {
            model: "gemini-3.8-flash-lite-tts",
            input: [
              {
                type: "text",
                text,
                annotations: [
                  {
                    type: "speech_metadata",
                    style: "Poised, intelligent female tactical AI like Stark glasses E.D.I.T.H. \u2014 crisp diction, calm confidence, natural conversational pacing"
                  }
                ]
              }
            ],
            response_format: { type: "audio" },
            generation_config: {
              speech_config: [{ language: "en-US", voice: validVoice }]
            },
            store: false
          },
          { maxRetries: 0 }
        );
        const audio = interaction.output_audio;
        if (audio?.data) {
          res.setHeader("Content-Type", "audio/wav");
          res.send(Buffer.from(audio.data, "base64"));
          return;
        }
      } catch (err) {
        if (isRateLimitErr(err)) {
          ttsLiteCooldownUntil = Date.now() + 15 * 6e4;
        }
      }
    }
    try {
      const pcmParts = [];
      await streamSpeechViaLive({
        audioAi,
        text,
        voice: validVoice,
        onChunk: (buf) => pcmParts.push(buf)
      });
      if (pcmParts.length === 0) {
        res.status(502).json({ error: "No audio returned from TTS model" });
        return;
      }
      const fullPcm = Buffer.concat(pcmParts);
      if (text.length <= 220) cacheTtsPcm(cacheKey, fullPcm);
      const wav = wrapPcm16MonoToWav(fullPcm, 24e3);
      res.setHeader("Content-Type", "audio/wav");
      res.send(Buffer.from(wav));
    } catch (err) {
      res.status(502).json({ error: err.message || "TTS generation failed" });
    }
  });
  app.post("/api/edith/speak-stream", async (req, res) => {
    const audioAi = getAudioAiClient();
    if (!audioAi) {
      res.status(503).json({ error: "GEMINI_API_KEY not configured", fallback: "browser" });
      return;
    }
    const text = String(req.body?.text || "").trim().slice(0, 1400);
    const voice = String(req.body?.voice || "Kore");
    if (!text) {
      res.status(400).json({ error: "text is required" });
      return;
    }
    const validVoice = ["Puck", "Charon", "Kore", "Fenrir", "Zephyr"].includes(voice) ? voice : "Kore";
    const ac = new AbortController();
    res.on("close", () => {
      if (!res.writableFinished) ac.abort();
    });
    const ensureStreamHeaders = () => {
      if (!res.headersSent) {
        res.setHeader("Content-Type", "application/octet-stream");
        res.setHeader("X-Sample-Rate", "24000");
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("X-Accel-Buffering", "no");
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
    const pcmChunksForCache = [];
    if (Date.now() >= ttsLiteCooldownUntil) {
      try {
        const stream = await audioAi.interactions.create(
          {
            model: "gemini-3.8-flash-lite-tts",
            input: [
              {
                type: "text",
                text,
                annotations: [
                  {
                    type: "speech_metadata",
                    style: "Poised, intelligent female tactical AI like Stark glasses E.D.I.T.H. \u2014 crisp diction, calm confidence, natural conversational pacing"
                  }
                ]
              }
            ],
            response_format: { type: "audio" },
            generation_config: {
              speech_config: [{ language: "en-US", voice: validVoice }]
            },
            stream: true,
            store: false
          },
          { maxRetries: 0 }
        );
        for await (const ev of stream) {
          if (res.writableEnded || res.destroyed || ac.signal.aborted) break;
          if (ev.event_type === "step.delta" && ev.delta.type === "audio" && ev.delta.data) {
            ensureStreamHeaders();
            const buf = Buffer.from(ev.delta.data, "base64");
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
          ttsLiteCooldownUntil = Date.now() + 15 * 6e4;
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
        }
      });
      if (bytesWritten === 0 && !res.headersSent) {
        res.status(502).json({ error: "Streaming TTS returned no audio" });
        return;
      }
      if (text.length <= 220 && pcmChunksForCache.length > 0 && !ac.signal.aborted) {
        cacheTtsPcm(cacheKey, Buffer.concat(pcmChunksForCache));
      }
      if (!res.writableEnded) res.end();
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({ error: err.message || "Streaming TTS failed" });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });
  app.post("/api/edith/transcribe", async (req, res) => {
    const audioAi = getAudioAiClient();
    const ai = getAiClient();
    if (!audioAi && !ai) {
      res.status(503).json({ error: "GEMINI_API_KEY not configured", fallback: "browser" });
      return;
    }
    const {
      audioBase64,
      mimeType = "audio/wav",
      lang = "en-US",
      hints = [],
      callMe = "",
      mode = "command"
    } = req.body ?? {};
    const cleanB64 = String(audioBase64 || "").replace(/^data:[^;]+;base64,/, "").trim();
    if (!cleanB64) {
      res.status(400).json({ error: "audioBase64 is required" });
      return;
    }
    const t0 = Date.now();
    try {
      const s = loadState();
      const appNames = s.apps.filter((a) => a.enabled).map((a) => a.name);
      const extraHints = Array.isArray(hints) ? hints.map((h) => String(h).trim()).filter(Boolean) : [];
      const vocab = Array.from(/* @__PURE__ */ new Set(["E.D.I.T.H.", "OpenUltron", ...appNames, ...extraHints])).slice(0, 24);
      const prompt = [
        `Transcribe the user's spoken ${mode === "dictation" ? "message" : "command"} verbatim in language locale ${lang}.`,
        "Preserve exact words, numbers, decimals, tickers, email addresses, URLs, code symbols, and proper nouns.",
        `Recognize domain vocabulary accurately when spoken: ${vocab.join(", ")}.`,
        "Output ONLY the spoken transcript with accurate punctuation\u2014zero commentary, zero timestamps, zero descriptions. If only silence, tone, static, or background noise is audible, output an empty string."
      ].join(" ");
      let rawText = "";
      let usedModel = "gemini-3.5-transcribe";
      let primaryDone = false;
      if (audioAi && Date.now() >= transcribeCooldownUntil) {
        try {
          const interaction = await audioAi.interactions.create(
            {
              model: "gemini-3.5-transcribe",
              input: [
                {
                  type: "audio",
                  data: cleanB64,
                  mime_type: String(mimeType || "audio/wav")
                },
                {
                  type: "text",
                  text: prompt
                }
              ],
              store: false
            },
            { maxRetries: 0 }
          );
          rawText = (interaction.output_text || "").trim();
          primaryDone = true;
        } catch (err) {
          if (isRateLimitErr(err)) {
            transcribeCooldownUntil = Date.now() + 15 * 6e4;
          }
        }
      }
      if (!primaryDone && ai) {
        usedModel = "gemini-3.5-flash-lite";
        const fallback = await ai.interactions.create(
          {
            model: "gemini-3.5-flash-lite",
            system_instruction: "You are a pure verbatim Speech-to-Text transcriber. Output ONLY the exact spoken words from the audio clip. NEVER answer, converse with, or reply to the spoken audio. If only silence, tone, or noise is present, output an empty string.",
            input: [
              {
                type: "audio",
                data: cleanB64,
                mime_type: String(mimeType || "audio/wav")
              },
              {
                type: "text",
                text: prompt
              }
            ],
            generation_config: { temperature: 0 },
            store: false
          },
          { maxRetries: 1 }
        );
        rawText = (fallback.output_text || "").trim();
      }
      const normalized = normalizeTranscript(rawText, {
        appNames,
        callMe: String(callMe || "")
      });
      const safeText = redactSecrets(normalized).redacted.trim();
      const latencyMs = Date.now() - t0;
      res.json({
        text: safeText,
        rawText,
        latencyMs,
        model: usedModel
      });
    } catch (err) {
      res.status(502).json({ error: err.message || "Transcription failed" });
    }
  });
  app.get("/api/edith/actions", (req, res) => {
    const limit = Math.min(500, Math.max(1, Number(req.query.limit || 150)));
    const s = loadState();
    res.json({ actions: s.actions.slice(0, limit) });
  });
  app.get("/api/edith/approvals", (_req, res) => {
    const s = loadState();
    res.json({ approvals: s.approvals.filter((a) => a.status === "pending") });
  });
  app.post("/api/edith/approvals/:id/approve", async (req, res) => {
    const s = loadState();
    const item = s.approvals.find((a) => a.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: "Approval not found" });
      return;
    }
    item.status = "approved";
    if (item.action_type === "send_email") {
      const draft = s.drafts.find((d) => d.status === "pending_approval" && d.to === item.payload.to);
      if (draft) draft.status = "sent";
      recordAction("approval", "send_email", item.payload, `Approved & dispatched email to ${item.payload.to}`);
    } else if (item.action_type === "security_recon_scan") {
      await runSafeReconScan(String(item.payload.target || "example.com"));
    } else if (item.action_type === "run_custom_app") {
      const out = await runCustomAppExecution(
        String(item.payload.app_id_or_name || item.payload.app_id || ""),
        String(item.payload.query || "")
      );
      recordAction("approval", "run_custom_app", item.payload, JSON.stringify(out));
    } else {
      recordAction("approval", item.action_type, item.payload, `Approved: ${item.description}`);
    }
    saveState();
    res.json({ ok: true, item });
  });
  app.post("/api/edith/approvals/:id/deny", (req, res) => {
    const s = loadState();
    const item = s.approvals.find((a) => a.id === req.params.id);
    if (!item) {
      res.status(404).json({ error: "Approval not found" });
      return;
    }
    item.status = "denied";
    recordAction("approval", item.action_type, item.payload, `Denied by operator: ${item.description}`);
    saveState();
    res.json({ ok: true, item });
  });
  app.get("/api/edith/voice", (_req, res) => {
    const s = loadState();
    res.json({
      enrolled: s.voiceprint.enrolled,
      phrases: s.voiceprint.phrases,
      samplesCount: s.voiceprint.vectors.length
    });
  });
  app.post("/api/edith/voice/learn", (req, res) => {
    const { vectors } = req.body ?? {};
    if (!Array.isArray(vectors) || vectors.length === 0) {
      res.status(400).json({ error: "vectors array required" });
      return;
    }
    const s = loadState();
    s.voiceprint.vectors = vectors;
    s.voiceprint.enrolled = true;
    saveState();
    recordAction("voice", "voiceprint_enroll", { samples: vectors.length }, "Owner voiceprint enrolled");
    res.json({ enrolled: true, samplesCount: vectors.length });
  });
  app.post("/api/edith/voice/check", (req, res) => {
    const { vector } = req.body ?? {};
    const s = loadState();
    if (!s.voiceprint.enrolled || !Array.isArray(vector)) {
      res.json({ owner: true, score: 1 });
      return;
    }
    const match = compareVoiceSignatures(s.voiceprint.vectors, vector);
    res.json({ owner: match.isOwner, score: match.score });
  });
  app.delete("/api/edith/voice", (_req, res) => {
    const s = loadState();
    s.voiceprint.enrolled = false;
    s.voiceprint.vectors = [];
    saveState();
    recordAction("voice", "voiceprint_reset", {}, "Owner voiceprint cleared");
    res.json({ enrolled: false });
  });
  app.get("/api/edith/memories", (req, res) => {
    const q = String(req.query.q || "").toLowerCase().trim();
    const s = loadState();
    const items = q ? s.memories.filter((m) => m.text.toLowerCase().includes(q) || m.category.toLowerCase().includes(q)) : s.memories;
    res.json({ memories: items, total: s.memories.length });
  });
  app.post("/api/edith/memories", (req, res) => {
    const text = redactSecrets(String(req.body?.text || "")).redacted.trim();
    const category = String(req.body?.category || "note").trim();
    if (!text) {
      res.status(400).json({ error: "text is required" });
      return;
    }
    const s = loadState();
    const item = {
      id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      text,
      category,
      createdAt: Date.now()
    };
    s.memories.unshift(item);
    saveState();
    recordAction("vault", "remember_fact", { category }, text);
    res.json({ memory: item });
  });
  app.delete("/api/edith/memories/:id", (req, res) => {
    const s = loadState();
    s.memories = s.memories.filter((m) => m.id !== req.params.id);
    saveState();
    res.json({ ok: true });
  });
  app.get("/api/edith/reminders", (_req, res) => {
    const s = loadState();
    const now = Date.now();
    const newlyFired = [];
    for (const r of s.reminders) {
      if (r.status === "pending" && r.dueAt <= now) {
        r.status = "fired";
        newlyFired.push(r);
      }
    }
    if (newlyFired.length) saveState();
    res.json({ reminders: s.reminders, newlyFired });
  });
  app.post("/api/edith/reminders", (req, res) => {
    const title = redactSecrets(String(req.body?.title || "")).redacted.trim();
    const inMinutes = Math.max(1, Number(req.body?.inMinutes || 10));
    if (!title) {
      res.status(400).json({ error: "title is required" });
      return;
    }
    const s = loadState();
    const rem = {
      id: `rem-${Date.now()}`,
      title,
      dueAt: Date.now() + inMinutes * 6e4,
      status: "pending",
      createdAt: Date.now()
    };
    s.reminders.unshift(rem);
    saveState();
    res.json({ reminder: rem });
  });
  app.delete("/api/edith/reminders/:id", (req, res) => {
    const s = loadState();
    s.reminders = s.reminders.filter((r) => r.id !== req.params.id);
    saveState();
    res.json({ ok: true });
  });
  app.get("/api/edith/apps", (_req, res) => {
    res.json({ apps: loadState().apps });
  });
  app.post("/api/edith/apps", (req, res) => {
    const {
      name,
      category = "custom",
      kind = "webhook",
      description,
      endpointUrl,
      httpMethod = "POST",
      requiresApproval = false,
      samplePrompt = ""
    } = req.body ?? {};
    const cleanName = redactSecrets(String(name || "")).redacted.trim();
    if (!cleanName) {
      res.status(400).json({ error: "App name is required" });
      return;
    }
    const cleanUrl = String(endpointUrl || "").trim();
    if (!cleanUrl) {
      res.status(400).json({ error: "Action endpoint or launch URL is required" });
      return;
    }
    const urlCheck = isSafePublicUrl(cleanUrl.replace(/\{\{query\}\}/g, "test"));
    if (!urlCheck.valid) {
      res.status(400).json({ error: urlCheck.reason || "Invalid public URL" });
      return;
    }
    const s = loadState();
    const appItem = {
      id: `app-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      name: cleanName,
      category: ["intel", "productivity", "comms", "developer", "tactical", "custom"].includes(String(category)) ? category : "custom",
      kind: kind === "launcher" ? "launcher" : "webhook",
      description: redactSecrets(String(description || `Custom ${kind} action for ${cleanName}`)).redacted.trim(),
      enabled: true,
      requiresApproval: Boolean(requiresApproval),
      endpointUrl: cleanUrl,
      httpMethod: httpMethod === "GET" ? "GET" : "POST",
      samplePrompt: String(samplePrompt || `Run ${cleanName}`).trim(),
      usageCount: 0,
      lastUsedAt: null
    };
    s.apps.unshift(appItem);
    saveState();
    recordAction("apps", "install_app", { name: cleanName, kind: appItem.kind }, `Installed ${cleanName}`);
    res.json({ app: appItem });
  });
  app.post("/api/edith/apps/:id/toggle", (req, res) => {
    const s = loadState();
    const appItem = s.apps.find((a) => a.id === req.params.id);
    if (!appItem) {
      res.status(404).json({ error: "App not found" });
      return;
    }
    appItem.enabled = !appItem.enabled;
    saveState();
    recordAction("apps", appItem.enabled ? "enable_app" : "disable_app", { id: appItem.id }, `${appItem.name}: ${appItem.enabled ? "enabled" : "disabled"}`);
    res.json({ app: appItem });
  });
  app.post("/api/edith/apps/:id/run", async (req, res) => {
    try {
      const result = await runInstalledAppById(req.params.id, req.body?.input);
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.delete("/api/edith/apps/:id", (req, res) => {
    const s = loadState();
    const target = s.apps.find((a) => a.id === req.params.id);
    if (!target) {
      res.status(404).json({ error: "App not found" });
      return;
    }
    if (target.kind === "builtin") {
      res.status(400).json({ error: "Built-in core apps can be toggled off instead of deleted" });
      return;
    }
    s.apps = s.apps.filter((a) => a.id !== req.params.id);
    saveState();
    res.json({ ok: true });
  });
  app.get("/api/slack/status", (_req, res) => {
    const s = loadState();
    const hasAiBrain = hasNvidiaKey() || Boolean(process.env.GEMINI_API_KEY?.trim());
    res.json({
      hasBotToken: hasSlackBotToken(),
      hasAppToken: hasSlackAppToken(),
      hasAiBrain,
      socketStatus: getSlackSocketStatus(),
      manifestYaml: buildSlackManifestYaml(),
      events: s.slackEvents.slice(0, 30)
    });
  });
  app.post("/api/slack/reconnect", async (_req, res) => {
    const socketStatus2 = await reconnectSlackSocketMode();
    res.json({ ok: true, socketStatus: socketStatus2 });
  });
  app.post("/api/slack/simulate", async (req, res) => {
    const text = String(req.body?.text || "").trim();
    const channel = String(req.body?.channel || "#edith-ops").trim();
    const postLive = Boolean(req.body?.postLiveToSlack);
    if (!text) {
      res.status(400).json({ error: "Command text is required" });
      return;
    }
    const event = await runSlackEdithCommand({
      rawText: text,
      kind: "simulated",
      user: "operator",
      channel,
      postLiveToSlack: postLive
    });
    res.json({ ok: true, event });
  });
  app.get("/api/edith/agents", (_req, res) => {
    res.json(getAgentsOverview());
  });
  app.post("/api/edith/agents", (req, res) => {
    try {
      const agent = createManagedAgentRecord(req.body ?? {});
      res.json({ ok: true, agent });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post("/api/edith/agents/:id/pause", (req, res) => {
    try {
      const agent = toggleManagedAgentPause(req.params.id);
      res.json({ ok: true, agent });
    } catch (err) {
      res.status(404).json({ error: err.message });
    }
  });
  app.post("/api/edith/agents/:id/run", async (req, res) => {
    try {
      const prompt = String(req.body?.prompt || "Run a status and intelligence briefing.");
      const trace = await runManagedAgent(req.params.id, prompt);
      res.json({ ok: trace.status === "completed", trace });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.delete("/api/edith/agents/:id", (req, res) => {
    const ok = deleteManagedAgentRecord(req.params.id);
    if (!ok) {
      res.status(404).json({ error: "Agent not found" });
      return;
    }
    res.json({ ok: true });
  });
  app.post("/api/edith/skills", (req, res) => {
    try {
      const skill = createCustomSkill(req.body ?? {});
      res.json({ ok: true, skill });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post("/api/edith/skills/:id/run", async (req, res) => {
    try {
      const input = String(req.body?.input || "workspace telemetry");
      const trace = await runSkillById(req.params.id, input);
      res.json({ ok: trace.status === "completed", trace });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post("/api/edith/workflows", (req, res) => {
    try {
      const workflow = createWorkflowRecord(req.body ?? {});
      res.json({ ok: true, workflow });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post("/api/edith/workflows/:id/run", async (req, res) => {
    try {
      const input = String(req.body?.input || "Daily briefing");
      const run = await runWorkflowById(req.params.id, input);
      res.json({ ok: run.success, run });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.get("/api/edith/sources", (_req, res) => {
    res.json(getKnowledgeOverview());
  });
  app.post("/api/edith/sources", async (req, res) => {
    try {
      const { name, kind = "note", locator, content } = req.body ?? {};
      const result = await addAndSyncConnector({
        name: String(name || ""),
        kind,
        locator: locator ? String(locator) : void 0,
        content: content ? String(content) : void 0
      });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.post("/api/edith/sources/:id/sync", async (req, res) => {
    try {
      const result = await syncExistingConnector(req.params.id);
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });
  app.delete("/api/edith/sources/:id", (req, res) => {
    const ok = deleteKnowledgeSource(req.params.id);
    if (!ok) {
      res.status(404).json({ error: "Data source not found" });
      return;
    }
    res.json({ ok: true });
  });
  app.post("/api/edith/knowledge/search", (req, res) => {
    const query = String(req.body?.query || "").trim();
    const topK = Math.min(12, Math.max(1, Number(req.body?.topK || 6)));
    if (!query) {
      res.status(400).json({ error: "Search query is required" });
      return;
    }
    res.json({ query, hits: searchKnowledge(query, topK) });
  });
  app.get("/api/edith/events", (req, res) => {
    const limit = Number(req.query.limit || 100);
    const type = req.query.type ? String(req.query.type) : void 0;
    res.json({ events: eventBus.getRecent(limit, type), total: eventBus.count() });
  });
  app.get("/api/edith/events/stream", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.write(`data: ${JSON.stringify({ snapshot: eventBus.getRecent(25) })}

`);
    const unsub = eventBus.subscribe((ev) => {
      res.write(`data: ${JSON.stringify({ event: ev })}

`);
    });
    req.on("close", () => unsub());
  });
  app.get("/api/edith/registry", (_req, res) => {
    res.json({
      components: getComponentRegistrySnapshot(hasTelegramToken()),
      ollama: getOllamaConfig()
    });
  });
  app.post("/api/edith/ollama/discover", async (req, res) => {
    const customUrl = req.body?.baseUrl ? String(req.body.baseUrl) : void 0;
    const result = await discoverOllamaModels(customUrl);
    res.json(result);
  });
  app.get("/api/telegram/status", (_req, res) => {
    res.json(getTelegramStatus());
  });
  app.post("/api/telegram/verify", async (_req, res) => {
    const info = await verifyTelegramBot();
    res.json(info);
  });
  app.post("/api/telegram/simulate", async (req, res) => {
    const text = String(req.body?.text || "").trim();
    const chatId = String(req.body?.chatId || "tg-operator").trim();
    const sendLive = Boolean(req.body?.sendLive);
    if (!text) {
      res.status(400).json({ error: "Message text is required" });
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
      username: "operator",
      kind: "simulated",
      text,
      reply: trace.output,
      sentToTelegram: sentLive,
      durationMs: Date.now() - t0
    };
    recordTelegramEvent(entry);
    res.json({ ok: true, event: entry });
  });
  app.post("/api/telegram/webhook", async (req, res) => {
    const msg = req.body?.message;
    if (!msg?.text || !msg?.chat?.id) {
      res.json({ ok: true });
      return;
    }
    const t0 = Date.now();
    const chatId = String(msg.chat.id);
    const username = String(msg.from?.username || msg.from?.first_name || "telegram-user");
    const agents = getAgentsOverview().agents;
    const trace = await runManagedAgent(agents[0].id, String(msg.text));
    const sent = hasTelegramToken() ? await sendTelegramMessage(chatId, trace.output) : { ok: false };
    recordTelegramEvent({
      id: `tg-${Date.now()}`,
      ts: Date.now(),
      chatId,
      username,
      kind: "webhook",
      text: String(msg.text),
      reply: trace.output,
      sentToTelegram: sent.ok,
      durationMs: Date.now() - t0
    });
    res.json({ ok: true });
  });
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa"
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path4.resolve(process.cwd(), "dist");
    app.use(express.static(distDir));
    app.get("*", (_req, res) => {
      res.sendFile(path4.join(distDir, "index.html"));
    });
  }
  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const sttWss = new WebSocketServer({ noServer: true });
  httpServer.on("upgrade", (request, socket, head) => {
    const reqUrl = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
    if (reqUrl.pathname === "/api/edith/live") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    } else if (reqUrl.pathname === "/api/edith/stt-live") {
      sttWss.handleUpgrade(request, socket, head, (ws) => {
        sttWss.emit("connection", ws, request);
      });
    }
  });
  sttWss.on("connection", async (clientWs, req) => {
    const audioAi = getAudioAiClient();
    if (!audioAi) {
      clientWs.send(JSON.stringify({ type: "error", message: "GEMINI_API_KEY not configured for Live STT" }));
      clientWs.close();
      return;
    }
    const reqUrl = new URL(req.url || "/api/edith/stt-live", `http://${req.headers.host || "localhost"}`);
    const lang = (reqUrl.searchParams.get("lang") || "en-US").trim();
    const callMe = reqUrl.searchParams.get("callMe") || "sir";
    const pauseMs = Math.max(240, Math.min(1200, Number(reqUrl.searchParams.get("pauseMs") || 340)));
    const s = loadState();
    const appNames = s.apps.filter((a) => a.enabled).map((a) => a.name);
    const safeSend = (payload) => {
      if (clientWs.readyState === WebSocket2.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };
    let closed = false;
    let session = null;
    const earlyAudioQueue = [];
    const silentFrameB64 = Buffer.alloc(1280).toString("base64");
    try {
      session = await audioAi.live.connect({
        model: "gemini-3.5-transcribe-live",
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes: lang ? [lang] : []
          },
          realtimeInputConfig: {
            automaticActivityDetection: {
              startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
              endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
              prefixPaddingMs: 100,
              silenceDurationMs: pauseMs
            }
          }
        },
        callbacks: {
          onmessage: (msg) => {
            if (closed) return;
            const sc = msg.serverContent;
            if (sc?.interimInputTranscription?.text) {
              const interim = normalizeTranscript(sc.interimInputTranscription.text, { appNames, callMe });
              if (interim) safeSend({ type: "interim", text: interim });
            }
            if (sc?.inputTranscription?.text) {
              const finalClean = redactSecrets(
                normalizeTranscript(sc.inputTranscription.text, { appNames, callMe })
              ).redacted.trim();
              if (finalClean) safeSend({ type: "final", text: finalClean });
            }
          },
          onerror: (err) => {
            safeSend({ type: "error", message: err?.message || "Live STT error" });
          },
          onclose: () => {
            if (!closed) {
              closed = true;
              safeSend({ type: "closed" });
              if (clientWs.readyState === WebSocket2.OPEN) clientWs.close();
            }
          }
        }
      });
      while (earlyAudioQueue.length > 0 && !closed) {
        const frame = earlyAudioQueue.shift();
        session.sendRealtimeInput({
          audio: { data: frame.data, mimeType: frame.mimeType }
        });
      }
      safeSend({ type: "ready" });
    } catch (err) {
      safeSend({ type: "error", message: err?.message || "Unable to connect Wispr-Flow Live STT" });
      clientWs.close();
      return;
    }
    clientWs.on("message", (raw) => {
      if (closed) return;
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "audio" && msg.data) {
          const mimeType = msg.mimeType || "audio/pcm;rate=16000";
          if (!session) {
            if (earlyAudioQueue.length < 36) earlyAudioQueue.push({ data: msg.data, mimeType });
            return;
          }
          session.sendRealtimeInput({
            audio: { data: msg.data, mimeType }
          });
        } else if (msg.type === "flush" && session) {
          for (let i = 0; i < 12; i++) {
            session.sendRealtimeInput({
              audio: { data: silentFrameB64, mimeType: "audio/pcm;rate=16000" }
            });
          }
        }
      } catch {
      }
    });
    clientWs.on("close", () => {
      closed = true;
      earlyAudioQueue.length = 0;
      try {
        session?.close();
      } catch {
      }
      session = null;
    });
  });
  wss.on("connection", async (clientWs, req) => {
    const audioAi = getAudioAiClient();
    if (!audioAi) {
      clientWs.send(JSON.stringify({ type: "error", message: "GEMINI_API_KEY not configured for Live Voice" }));
      clientWs.close();
      return;
    }
    const reqUrl = new URL(req.url || "/api/edith/live", `http://${req.headers.host || "localhost"}`);
    const voiceParam = reqUrl.searchParams.get("voice") || "Kore";
    const validVoice = ["Puck", "Charon", "Kore", "Fenrir", "Zephyr"].includes(voiceParam) ? voiceParam : "Kore";
    const callMe = reqUrl.searchParams.get("callMe") || "sir";
    const replyStyle = reqUrl.searchParams.get("replyStyle") || "short";
    const lang = reqUrl.searchParams.get("lang") || "en-US";
    const s = loadState();
    const customAppsSummary = s.apps.filter((a) => a.enabled && a.kind !== "builtin").map((a) => `${a.name} (id=${a.id}, kind=${a.kind}): ${a.description}`);
    const systemInstruction = buildSystemInstruction({
      channel: "hud",
      callMe,
      replyStyle,
      lang,
      memoryFacts: s.memories.slice(0, 8).map((m) => m.text),
      customAppsSummary
    });
    const functionDeclarations = EDITH_FUNCTION_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
      parametersJsonSchema: t.parameters
    }));
    const safeSend = (payload) => {
      if (clientWs.readyState === WebSocket2.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };
    let closed = false;
    let pendingTools = 0;
    let awaitingToolReply = false;
    let session = null;
    try {
      session = await audioAi.live.connect({
        model: "gemini-4-live",
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: validVoice } }
          },
          realtimeInputConfig: {
            automaticActivityDetection: {
              startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_HIGH,
              endOfSpeechSensitivity: EndSensitivity.END_SENSITIVITY_HIGH,
              prefixPaddingMs: 100,
              silenceDurationMs: 260
            }
          },
          tools: [{ functionDeclarations }],
          systemInstruction
        },
        callbacks: {
          onmessage: (msg) => {
            if (closed) return;
            const sc = msg.serverContent;
            if (sc?.inputTranscription?.text) {
              safeSend({ type: "input_transcript", text: sc.inputTranscription.text });
            }
            if (sc?.outputTranscription?.text) {
              awaitingToolReply = false;
              safeSend({ type: "output_transcript", text: sc.outputTranscription.text });
            }
            if (sc?.interrupted) {
              pendingTools = 0;
              awaitingToolReply = false;
              safeSend({ type: "interrupted" });
            }
            for (const part of sc?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                awaitingToolReply = false;
                safeSend({ type: "audio", data: part.inlineData.data });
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
                    const toolName = call.name || "";
                    safeSend({ type: "tool", name: toolName, phase: "start" });
                    const execRes = await executeToolCall(
                      toolName,
                      call.args ?? {},
                      "hud"
                    );
                    if (execRes.pendingApproval) {
                      safeSend({
                        type: "approval",
                        id: execRes.pendingApproval.id,
                        description: execRes.pendingApproval.description
                      });
                    }
                    safeSend({ type: "tool", name: toolName, phase: "end" });
                    const normalizedOutput = execRes.output && typeof execRes.output === "object" && !Array.isArray(execRes.output) ? execRes.output : { output: execRes.output };
                    functionResponses.push({
                      id: call.id,
                      name: toolName,
                      response: { output: normalizedOutput }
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
              safeSend({ type: "turn_complete" });
            }
          },
          onerror: (err) => {
            safeSend({ type: "error", message: err?.message || "Live session error" });
          },
          onclose: () => {
            if (!closed) {
              closed = true;
              safeSend({ type: "closed" });
              if (clientWs.readyState === WebSocket2.OPEN) clientWs.close();
            }
          }
        }
      });
      safeSend({ type: "ready" });
    } catch (err) {
      safeSend({ type: "error", message: err?.message || "Unable to connect Live Voice" });
      clientWs.close();
      return;
    }
    clientWs.on("message", (raw) => {
      if (closed || !session) return;
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "audio" && msg.data) {
          session.sendRealtimeInput({
            audio: { data: msg.data, mimeType: msg.mimeType || "audio/pcm;rate=16000" }
          });
        } else if (msg.type === "video" && msg.data) {
          session.sendRealtimeInput({
            video: { data: msg.data, mimeType: msg.mimeType || "image/jpeg" }
          });
        } else if (msg.type === "text" && msg.text) {
          session.sendClientContent({
            turns: [{ role: "user", parts: [{ text: msg.text }] }],
            turnComplete: true
          });
        }
      } catch {
      }
    });
    clientWs.on("close", () => {
      closed = true;
      try {
        session?.close();
      } catch {
      }
      session = null;
    });
  });
  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`E.D.I.T.H. server running at http://localhost:${PORT}`);
    void startSlackSocketMode();
  });
}
startServer();
