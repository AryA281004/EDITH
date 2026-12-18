/**
 * Pure OpenUltron-architecture core helpers for E.D.I.T.H.:
 * - Document chunking & BM25-style keyword retrieval
 * - Workflow DAG topological stage sorting & cycle validation
 * - Built-in Agent Templates, Skills, and Workflow presets
 * - Zero Node/browser side effects — unit-testable via node:test
 */

export interface KnowledgeSource {
  id: string;
  name: string;
  kind: 'note' | 'file' | 'web_url' | 'github_repo' | 'rss_feed';
  locator: string;
  status: 'idle' | 'syncing' | 'synced' | 'error';
  itemsSynced: number;
  chunkCount: number;
  cursor: string | null;
  lastSyncAt: number | null;
  lastError?: string;
  createdAt: number;
}

export interface KnowledgeChunk {
  id: string;
  sourceId: string;
  sourceName: string;
  index: number;
  text: string;
  tokens: number;
  createdAt: number;
}

export interface KnowledgeHit {
  chunk: KnowledgeChunk;
  score: number;
  matchedTerms: string[];
}

export function chunkDocumentText(
  text: string,
  opts: { chunkSize?: number; overlap?: number } = {},
): string[] {
  const chunkSize = Math.max(120, opts.chunkSize ?? 520);
  const overlap = Math.min(Math.floor(chunkSize / 2), Math.max(0, opts.overlap ?? 80));
  const clean = text.replace(/\r\n/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [clean];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + chunkSize);
    if (end < clean.length) {
      const lastPara = clean.lastIndexOf('\n\n', end);
      const lastSentence = clean.lastIndexOf('. ', end);
      const lastSpace = clean.lastIndexOf(' ', end);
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

const STOPWORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'and', 'a', 'an', 'for', 'to', 'of', 'in', 'with', 'by', 'from', 'as', 'it', 'that', 'this', 'be', 'are', 'was',
]);

export function tokenizeSearchTerms(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
}

export function searchKnowledgeChunks(
  chunks: KnowledgeChunk[],
  query: string,
  topK = 5,
): KnowledgeHit[] {
  const terms = Array.from(new Set(tokenizeSearchTerms(query)));
  if (terms.length === 0 || chunks.length === 0) return [];

  const docFreq = new Map<string, number>();
  for (const ch of chunks) {
    const lower = ch.text.toLowerCase();
    for (const term of terms) {
      if (lower.includes(term)) {
        docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
      }
    }
  }

  const hits: KnowledgeHit[] = [];
  const totalDocs = chunks.length;

  for (const ch of chunks) {
    const lower = ch.text.toLowerCase();
    const titleLower = ch.sourceName.toLowerCase();
    const matchedTerms: string[] = [];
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

// ---------------------------------------------------------------------------
// Workflow DAG Stages & Interpolation (mirrors ultron/workflow/graph.py)
// ---------------------------------------------------------------------------

export type WorkflowNodeKind = 'knowledge_search' | 'agent_run' | 'tool_call' | 'skill_run' | 'notify';

export interface WorkflowNodeDef {
  id: string;
  label: string;
  kind: WorkflowNodeKind;
  target: string;
  promptTemplate: string;
  dependsOn: string[];
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  nodes: WorkflowNodeDef[];
  lastRunAt: number | null;
  runCount: number;
}

export function buildWorkflowStages(nodes: WorkflowNodeDef[]): {
  valid: boolean;
  stages: WorkflowNodeDef[][];
  error?: string;
} {
  if (nodes.length === 0) {
    return { valid: false, stages: [], error: 'Workflow must contain at least one step.' };
  }
  const byId = new Map<string, WorkflowNodeDef>();
  for (const n of nodes) {
    if (!n.id.trim()) return { valid: false, stages: [], error: 'Every workflow node requires an ID.' };
    if (byId.has(n.id)) return { valid: false, stages: [], error: `Duplicate node ID: ${n.id}` };
    byId.set(n.id, n);
  }

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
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
      dependents.get(dep)!.push(n.id);
    }
  }

  const stages: WorkflowNodeDef[][] = [];
  let remaining = nodes.length;
  let frontier = nodes.filter((n) => (inDegree.get(n.id) ?? 0) === 0);

  while (frontier.length > 0) {
    stages.push(frontier);
    remaining -= frontier.length;
    const nextFrontier: WorkflowNodeDef[] = [];
    for (const node of frontier) {
      for (const childId of dependents.get(node.id) ?? []) {
        const nextDeg = (inDegree.get(childId) ?? 1) - 1;
        inDegree.set(childId, nextDeg);
        if (nextDeg === 0) {
          nextFrontier.push(byId.get(childId)!);
        }
      }
    }
    frontier = nextFrontier;
  }

  if (remaining > 0) {
    return { valid: false, stages: [], error: 'Workflow graph contains a cyclic dependency.' };
  }
  return { valid: true, stages };
}

export function interpolateWorkflowTemplate(
  template: string,
  initialInput: string,
  outputs: Record<string, string>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_-]+)\s*\}\}/g, (_m, key: string) => {
    if (key === 'input') return initialInput;
    return outputs[key] ?? '';
  });
}

// ---------------------------------------------------------------------------
// Managed Agents, Templates & Skills Catalog (OpenUltron parity)
// ---------------------------------------------------------------------------

export interface AgentTemplateDef {
  id: string;
  name: string;
  role: string;
  description: string;
  systemPrompt: string;
  defaultTools: string[];
  schedule: string;
}

export interface ManagedAgent {
  id: string;
  name: string;
  templateId: string;
  role: string;
  status: 'idle' | 'running' | 'paused' | 'error';
  enginePreference: 'auto' | 'nvidia' | 'gemini' | 'ollama';
  model: string;
  systemPrompt: string;
  tools: string[];
  schedule: string;
  useKnowledgeStore: boolean;
  summaryMemory: string;
  lastOutput: string;
  lastRunAt: number | null;
  runCount: number;
  avgLatencyMs: number;
  createdAt: number;
}

export interface SkillDefinition {
  id: string;
  name: string;
  category: 'research' | 'engineering' | 'productivity' | 'security';
  description: string;
  promptTemplate: string;
  preferredTools: string[];
  builtin: boolean;
  usageCount: number;
  lastRunAt: number | null;
}

export const AGENT_TEMPLATES: AgentTemplateDef[] = [
  {
    id: 'deep-researcher',
    name: 'Deep Researcher',
    role: 'Intelligence & Knowledge Synthesis',
    description: 'Combines Knowledge Store chunks, Wikipedia, GitHub, and live web pages into cited briefs.',
    systemPrompt:
      'You are E.D.I.T.H. Deep Research Agent. Synthesize verified facts from the Knowledge Store and live tools cleanly with actionable takeaways.',
    defaultTools: ['search_knowledge', 'wiki_lookup', 'fetch_webpage', 'github_lookup'],
    schedule: 'manual',
  },
  {
    id: 'code-reviewer',
    name: 'Code & Repo Analyst',
    role: 'Repository Telemetry & Engineering Review',
    description: 'Inspects GitHub repositories, technical specs, and stored architectural documents.',
    systemPrompt:
      'You are E.D.I.T.H. Engineering Analyst. Inspect repositories, evaluate trade-offs, and provide concrete architectural guidance.',
    defaultTools: ['github_lookup', 'search_knowledge', 'fetch_webpage', 'calculate'],
    schedule: 'manual',
  },
  {
    id: 'security-auditor',
    name: 'Security Posture Auditor',
    role: 'Defensive Reconnaissance & Policy Guard',
    description: 'Runs approval-gated HTTP posture audits, checks policies, and highlights security gaps.',
    systemPrompt:
      'You are E.D.I.T.H. Security Auditor. Focus on defensive posture, TLS/HSTS/CSP compliance, and least-privilege recommendations.',
    defaultTools: ['security_recon_scan', 'search_knowledge', 'run_system_check'],
    schedule: 'manual',
  },
  {
    id: 'monitor-operative',
    name: 'Ops & Briefing Operative',
    role: 'Daily Telemetry, Markets & Schedule Ops',
    description: 'Tracks weather, crypto/FX rates, calendar events, reminders, and dispatches tactical summaries.',
    systemPrompt:
      'You are E.D.I.T.H. Operations Operative. Deliver crisp, high-signal operational briefings covering schedule, environment, and market telemetry.',
    defaultTools: ['get_weather', 'get_market_price', 'get_calendar_events', 'list_reminders', 'run_system_check'],
    schedule: '0 9 * * *',
  },
];

export const BUILTIN_SKILLS: SkillDefinition[] = [
  {
    id: 'skill-daily-digest',
    name: 'daily-digest',
    category: 'productivity',
    description: 'Compiles calendar events, pending reminders, system health, and recent memories into an executive brief.',
    promptTemplate: 'Compile a crisp daily tactical digest from my calendar, pending reminders, system status, and stored memories. Focus: {{input}}',
    preferredTools: ['get_calendar_events', 'list_reminders', 'recall_memories', 'run_system_check'],
    builtin: true,
    usageCount: 0,
    lastRunAt: null,
  },
  {
    id: 'skill-topic-research',
    name: 'topic-research',
    category: 'research',
    description: 'Researches a topic using Wikipedia, Knowledge Store chunks, and GitHub repositories.',
    promptTemplate: 'Research "{{input}}" thoroughly using Knowledge Store documents, Wikipedia, and GitHub if relevant. Present key findings.',
    preferredTools: ['search_knowledge', 'wiki_lookup', 'github_lookup'],
    builtin: true,
    usageCount: 0,
    lastRunAt: null,
  },
  {
    id: 'skill-web-summarize',
    name: 'web-summarize',
    category: 'research',
    description: 'Fetches a public URL and extracts a concise structured summary and action items.',
    promptTemplate: 'Fetch and summarize the public webpage {{input}}, extracting core takeaways and key facts.',
    preferredTools: ['fetch_webpage', 'ingest_knowledge'],
    builtin: true,
    usageCount: 0,
    lastRunAt: null,
  },
  {
    id: 'skill-security-scan',
    name: 'security-scan',
    category: 'security',
    description: 'Stages an approval-gated HTTP security header & TLS posture inspection on a target domain.',
    promptTemplate: 'Run a defensive security posture check on {{input}} and summarize any missing headers or risks.',
    preferredTools: ['security_recon_scan', 'search_knowledge'],
    builtin: true,
    usageCount: 0,
    lastRunAt: null,
  },
  {
    id: 'skill-knowledge-extract',
    name: 'knowledge-extract',
    category: 'engineering',
    description: 'Searches indexed data sources and extracts structured facts into long-term memory.',
    promptTemplate: 'Search the Knowledge Store for "{{input}}" and extract the most important facts clearly.',
    preferredTools: ['search_knowledge', 'remember_fact'],
    builtin: true,
    usageCount: 0,
    lastRunAt: null,
  },
];

export const BUILTIN_WORKFLOWS: WorkflowDefinition[] = [
  {
    id: 'wf-morning-brief',
    name: 'Morning Tactical Briefing',
    description: 'Checks live diagnostics & knowledge vault, synthesizes an executive summary, and archives an action log.',
    nodes: [
      {
        id: 'step_system',
        label: 'System & Schedule Check',
        kind: 'tool_call',
        target: 'run_system_check',
        promptTemplate: '{}',
        dependsOn: [],
      },
      {
        id: 'step_knowledge',
        label: 'Query Knowledge Vault',
        kind: 'knowledge_search',
        target: 'knowledge',
        promptTemplate: '{{input}}',
        dependsOn: [],
      },
      {
        id: 'step_brief',
        label: 'Synthesize Briefing',
        kind: 'agent_run',
        target: 'agent-ops',
        promptTemplate:
          'Generate a crisp briefing for "{{input}}". System snapshot: {{step_system}}. Knowledge hits: {{step_knowledge}}.',
        dependsOn: ['step_system', 'step_knowledge'],
      },
    ],
    lastRunAt: null,
    runCount: 0,
  },
  {
    id: 'wf-intel-pipeline',
    name: 'Intel Recon & Archive Pipeline',
    description: 'Searches indexed sources, runs the Deep Researcher agent, and saves key findings to memory.',
    nodes: [
      {
        id: 'gather_docs',
        label: 'Retrieve Indexed Context',
        kind: 'knowledge_search',
        target: 'knowledge',
        promptTemplate: '{{input}}',
        dependsOn: [],
      },
      {
        id: 'analyze',
        label: 'Deep Research Synthesis',
        kind: 'agent_run',
        target: 'agent-researcher',
        promptTemplate: 'Investigate "{{input}}" with stored context: {{gather_docs}}',
        dependsOn: ['gather_docs'],
      },
      {
        id: 'archive_memory',
        label: 'Archive Key Insight',
        kind: 'tool_call',
        target: 'remember_fact',
        promptTemplate: 'Workflow intel on {{input}}: {{analyze}}',
        dependsOn: ['analyze'],
      },
    ],
    lastRunAt: null,
    runCount: 0,
  },
];

export function validateOllamaEndpoint(rawUrl: string): { valid: boolean; normalized?: string; reason?: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { valid: false, reason: 'Endpoint URL is required' };
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, reason: 'Only http:// and https:// endpoints are allowed' };
    }
    return { valid: true, normalized: parsed.origin + parsed.pathname.replace(/\/+$/, '') };
  } catch {
    return { valid: false, reason: 'Invalid URL format' };
  }
}
