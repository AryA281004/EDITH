/**
 * OpenUltron-architecture AgentManager, AgentExecutor, Telemetry InstrumentedEngine,
 * SkillManager, and WorkflowEngine persisted in .edith-data/agents.json.
 */

import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import { redactSecrets } from '../lib/edithSafety';
import {
  AGENT_TEMPLATES,
  BUILTIN_SKILLS,
  BUILTIN_WORKFLOWS,
  buildWorkflowStages,
  interpolateWorkflowTemplate,
  type ManagedAgent,
  type SkillDefinition,
  type WorkflowDefinition,
} from '../lib/openUltronCore';
import { selectProviderAndModel } from '../lib/providers';
import { getOllamaConfig } from './componentRegistry';
import { recordAction } from './db';
import { eventBus } from './eventBus';
import { searchKnowledge } from './knowledgeStore';
import { hasNvidiaKey, streamNvidiaChatTurn, type NvidiaMessage } from './nvidia';
import { EDITH_FUNCTION_TOOLS, executeToolCall } from './tools';

export interface AgentTaskTrace {
  id: string;
  agentId: string;
  agentName: string;
  prompt: string;
  output: string;
  provider: string;
  model: string;
  toolsUsed: string[];
  knowledgeHits: number;
  latencyMs: number;
  estimatedTokens: number;
  status: 'completed' | 'error';
  createdAt: number;
}

export interface WorkflowRunRecord {
  id: string;
  workflowId: string;
  workflowName: string;
  initialInput: string;
  success: boolean;
  steps: Array<{
    nodeId: string;
    label: string;
    kind: string;
    output: string;
    durationMs: number;
    success: boolean;
  }>;
  finalOutput: string;
  durationMs: number;
  createdAt: number;
}

interface AgentsDb {
  agents: ManagedAgent[];
  traces: AgentTaskTrace[];
  skills: SkillDefinition[];
  workflows: WorkflowDefinition[];
  workflowRuns: WorkflowRunRecord[];
}

const DATA_DIR = path.resolve(process.cwd(), '.edith-data');
const AGENTS_FILE = path.join(DATA_DIR, 'agents.json');

function createSeedAgents(): AgentsDb {
  const now = Date.now();
  const seedAgents: ManagedAgent[] = [
    {
      id: 'agent-researcher',
      name: 'Deep Researcher',
      templateId: 'deep-researcher',
      role: 'Intelligence & Knowledge Synthesis',
      status: 'idle',
      enginePreference: 'auto',
      model: 'auto',
      systemPrompt: AGENT_TEMPLATES[0].systemPrompt,
      tools: [...AGENT_TEMPLATES[0].defaultTools],
      schedule: 'manual',
      useKnowledgeStore: true,
      summaryMemory: '',
      lastOutput: '',
      lastRunAt: null,
      runCount: 0,
      avgLatencyMs: 0,
      createdAt: now,
    },
    {
      id: 'agent-code',
      name: 'Code & Repo Analyst',
      templateId: 'code-reviewer',
      role: 'Repository Telemetry & Engineering Review',
      status: 'idle',
      enginePreference: 'auto',
      model: 'auto',
      systemPrompt: AGENT_TEMPLATES[1].systemPrompt,
      tools: [...AGENT_TEMPLATES[1].defaultTools],
      schedule: 'manual',
      useKnowledgeStore: true,
      summaryMemory: '',
      lastOutput: '',
      lastRunAt: null,
      runCount: 0,
      avgLatencyMs: 0,
      createdAt: now,
    },
    {
      id: 'agent-security',
      name: 'Security Posture Auditor',
      templateId: 'security-auditor',
      role: 'Defensive Reconnaissance & Policy Guard',
      status: 'idle',
      enginePreference: 'auto',
      model: 'auto',
      systemPrompt: AGENT_TEMPLATES[2].systemPrompt,
      tools: [...AGENT_TEMPLATES[2].defaultTools],
      schedule: 'manual',
      useKnowledgeStore: true,
      summaryMemory: '',
      lastOutput: '',
      lastRunAt: null,
      runCount: 0,
      avgLatencyMs: 0,
      createdAt: now,
    },
    {
      id: 'agent-ops',
      name: 'Ops & Briefing Operative',
      templateId: 'monitor-operative',
      role: 'Daily Telemetry, Markets & Schedule Ops',
      status: 'idle',
      enginePreference: 'auto',
      model: 'auto',
      systemPrompt: AGENT_TEMPLATES[3].systemPrompt,
      tools: [...AGENT_TEMPLATES[3].defaultTools],
      schedule: '0 9 * * *',
      useKnowledgeStore: true,
      summaryMemory: '',
      lastOutput: '',
      lastRunAt: null,
      runCount: 0,
      avgLatencyMs: 0,
      createdAt: now,
    },
  ];

  return {
    agents: seedAgents,
    traces: [],
    skills: BUILTIN_SKILLS.map((s) => ({ ...s })),
    workflows: BUILTIN_WORKFLOWS.map((w) => ({ ...w, nodes: w.nodes.map((n) => ({ ...n })) })),
    workflowRuns: [],
  };
}

let cachedDb: AgentsDb | null = null;

function loadAgentsDb(): AgentsDb {
  if (cachedDb) return cachedDb;
  try {
    if (fs.existsSync(AGENTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(AGENTS_FILE, 'utf-8')) as Partial<AgentsDb>;
      const seed = createSeedAgents();
      cachedDb = {
        agents: Array.isArray(parsed.agents) && parsed.agents.length > 0 ? parsed.agents : seed.agents,
        traces: Array.isArray(parsed.traces) ? parsed.traces : [],
        skills: Array.isArray(parsed.skills) && parsed.skills.length > 0 ? parsed.skills : seed.skills,
        workflows: Array.isArray(parsed.workflows) && parsed.workflows.length > 0 ? parsed.workflows : seed.workflows,
        workflowRuns: Array.isArray(parsed.workflowRuns) ? parsed.workflowRuns : [],
      };
      return cachedDb;
    }
  } catch {
    // Recreate seed
  }
  cachedDb = createSeedAgents();
  saveAgentsDb();
  return cachedDb;
}

function saveAgentsDb(): void {
  if (!cachedDb) return;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(AGENTS_FILE, JSON.stringify(cachedDb, null, 2), 'utf-8');
  } catch {
    // Ignore in read-only env
  }
}

export function getAgentsOverview() {
  const db = loadAgentsDb();
  return {
    agents: db.agents,
    templates: AGENT_TEMPLATES,
    traces: db.traces.slice(0, 40),
    skills: db.skills,
    workflows: db.workflows,
    workflowRuns: db.workflowRuns.slice(0, 20),
    availableTools: EDITH_FUNCTION_TOOLS.map((t) => ({ name: t.name, description: t.description })),
  };
}

export function createManagedAgentRecord(input: {
  name: string;
  templateId?: string;
  role?: string;
  systemPrompt?: string;
  enginePreference?: ManagedAgent['enginePreference'];
  model?: string;
  tools?: string[];
  schedule?: string;
  useKnowledgeStore?: boolean;
}): ManagedAgent {
  const db = loadAgentsDb();
  const tpl = AGENT_TEMPLATES.find((t) => t.id === input.templateId) || AGENT_TEMPLATES[0];
  const cleanName = redactSecrets(String(input.name || '')).redacted.trim();
  if (!cleanName) throw new Error('Agent name is required.');

  const agent: ManagedAgent = {
    id: `agent-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    name: cleanName,
    templateId: tpl.id,
    role: redactSecrets(String(input.role || tpl.role)).redacted.trim(),
    status: 'idle',
    enginePreference: input.enginePreference || 'auto',
    model: String(input.model || 'auto').trim() || 'auto',
    systemPrompt: redactSecrets(String(input.systemPrompt || tpl.systemPrompt)).redacted.trim(),
    tools: Array.isArray(input.tools) && input.tools.length > 0 ? input.tools : [...tpl.defaultTools],
    schedule: String(input.schedule || tpl.schedule || 'manual').trim(),
    useKnowledgeStore: input.useKnowledgeStore !== false,
    summaryMemory: '',
    lastOutput: '',
    lastRunAt: null,
    runCount: 0,
    avgLatencyMs: 0,
    createdAt: Date.now(),
  };

  db.agents.unshift(agent);
  saveAgentsDb();
  recordAction('agents', 'create_agent', { id: agent.id, name: agent.name, role: agent.role }, `Created agent ${agent.name}`);
  return agent;
}

export function toggleManagedAgentPause(agentId: string): ManagedAgent {
  const db = loadAgentsDb();
  const agent = db.agents.find((a) => a.id === agentId);
  if (!agent) throw new Error('Agent not found');
  agent.status = agent.status === 'paused' ? 'idle' : 'paused';
  saveAgentsDb();
  return agent;
}

export function deleteManagedAgentRecord(agentId: string): boolean {
  const db = loadAgentsDb();
  const before = db.agents.length;
  db.agents = db.agents.filter((a) => a.id !== agentId);
  if (db.agents.length === before) return false;
  saveAgentsDb();
  return true;
}

async function callOllamaInference(opts: {
  model: string;
  systemPrompt: string;
  userPrompt: string;
}): Promise<{ text: string; model: string }> {
  const cfg = getOllamaConfig();
  const chosenModel = opts.model && opts.model !== 'auto' ? opts.model : cfg.models[0] || 'qwen3.5:4b';
  const res = await fetch(`${cfg.baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: chosenModel,
      stream: false,
      messages: [
        { role: 'system', content: opts.systemPrompt },
        { role: 'user', content: opts.userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) {
    throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
  }
  const json = (await res.json()) as { message?: { content?: string } };
  return { text: (json.message?.content || '').trim(), model: chosenModel };
}

/**
 * Telemetry InstrumentedEngine wrapper (mirrors ultron/telemetry/instrumented_engine.py).
 */
async function executeInstrumentedInference(opts: {
  agent: ManagedAgent;
  systemPrompt: string;
  userPrompt: string;
  allowedToolNames: string[];
}): Promise<{ output: string; provider: string; model: string; toolsUsed: string[]; latencyMs: number }> {
  const t0 = Date.now();
  const toolsUsed: string[] = [];
  const hasNvidia = hasNvidiaKey();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const hasGemini = Boolean(geminiKey);

  eventBus.publish('inference_start', {
    agentId: opts.agent.id,
    enginePreference: opts.agent.enginePreference,
    requestedModel: opts.agent.model,
  }, 'instrumented_engine');

  let providerUsed = 'none';
  let modelUsed = opts.agent.model;
  let output = '';

  try {
    if (opts.agent.enginePreference === 'ollama') {
      const oll = await callOllamaInference({
        model: opts.agent.model,
        systemPrompt: opts.systemPrompt,
        userPrompt: opts.userPrompt,
      });
      providerUsed = 'ollama';
      modelUsed = oll.model;
      output = oll.text;
    } else {
      const sel = selectProviderAndModel({
        preferredProvider: opts.agent.enginePreference === 'nvidia' ? 'nvidia' : opts.agent.enginePreference === 'gemini' ? 'gemini' : 'auto',
        requestedModel: opts.agent.model === 'auto' ? undefined : opts.agent.model,
        hasNvidia,
        hasGemini,
      });
      if (!sel.provider) {
        throw new Error('No AI provider configured (NVIDIA_API_KEY, GEMINI_API_KEY, or reachable Ollama daemon).');
      }
      providerUsed = sel.provider;
      modelUsed = sel.model;

      if (sel.provider === 'nvidia') {
        const msgs: NvidiaMessage[] = [
          { role: 'system', content: opts.systemPrompt },
          { role: 'user', content: opts.userPrompt },
        ];
        for (let round = 0; round < 3; round++) {
          let roundText = '';
          const turn = await streamNvidiaChatTurn({
            model: modelUsed,
            messages: msgs,
            includeTools: opts.allowedToolNames.length > 0 && round < 2,
            maxTokens: 900,
            onToken: (tok) => {
              roundText += tok;
            },
          });
          if (turn.toolCalls.length === 0) {
            output = roundText.trim() || output;
            break;
          }
          msgs.push({ role: 'assistant', content: turn.text || null, tool_calls: turn.rawToolCalls });
          for (const call of turn.toolCalls) {
            toolsUsed.push(call.name);
            const res = await executeToolCall(call.name, call.arguments, 'agent');
            msgs.push({
              role: 'tool',
              tool_call_id: call.id,
              content: JSON.stringify(res.output),
            });
          }
        }
      } else if (geminiKey) {
        const ai = new GoogleGenAI({
          apiKey: geminiKey,
          httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
        });
        const filteredTools = EDITH_FUNCTION_TOOLS.filter(
          (t) => opts.allowedToolNames.length === 0 || opts.allowedToolNames.includes(t.name),
        );
        let interaction = await ai.interactions.create({
          model: modelUsed,
          input: opts.userPrompt,
          system_instruction: opts.systemPrompt,
          ...(filteredTools.length > 0 ? { tools: filteredTools } : {}),
          generation_config: { thinking_level: 'low' },
          store: false,
        });
        for (let round = 0; round < 3; round++) {
          const calls = (interaction.steps ?? []).filter((st) => st.type === 'function_call');
          if (calls.length === 0) break;
          const resultSteps = [];
          for (const call of calls) {
            if (call.type !== 'function_call') continue;
            const fnName = call.name || '';
            toolsUsed.push(fnName);
            let parsedArgs: Record<string, unknown> = {};
            if (typeof call.arguments === 'string') {
              try {
                parsedArgs = JSON.parse(call.arguments) as Record<string, unknown>;
              } catch {
                parsedArgs = {};
              }
            } else if (call.arguments && typeof call.arguments === 'object') {
              parsedArgs = call.arguments as Record<string, unknown>;
            }
            const res = await executeToolCall(fnName, parsedArgs, 'agent');
            resultSteps.push({
              type: 'function_result' as const,
              call_id: call.id || `call_${round}`,
              name: fnName,
              result: JSON.stringify(res.output),
            });
          }
          interaction = await ai.interactions.create({
            model: modelUsed,
            previous_interaction_id: interaction.id,
            input: resultSteps,
            system_instruction: opts.systemPrompt,
            ...(filteredTools.length > 0 ? { tools: filteredTools } : {}),
            generation_config: { thinking_level: 'minimal' },
            store: false,
          });
        }
        output = (interaction.output_text || '').trim();
      }
    }

    const latencyMs = Date.now() - t0;
    eventBus.publish('inference_end', {
      agentId: opts.agent.id,
      provider: providerUsed,
      model: modelUsed,
      latencyMs,
      toolsUsed,
    }, 'instrumented_engine');
    eventBus.publish('telemetry_record', {
      component: 'agent_executor',
      agentId: opts.agent.id,
      provider: providerUsed,
      latencyMs,
      estimatedTokens: Math.ceil((opts.userPrompt.length + output.length) / 4),
    }, 'instrumented_engine');

    return { output: output || 'Task completed.', provider: providerUsed, model: modelUsed, toolsUsed, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - t0;
    eventBus.publish('inference_end', {
      agentId: opts.agent.id,
      provider: providerUsed,
      model: modelUsed,
      latencyMs,
      error: (err as Error).message,
    }, 'instrumented_engine');
    throw err;
  }
}

export async function runManagedAgent(agentId: string, rawPrompt: string): Promise<AgentTaskTrace> {
  const db = loadAgentsDb();
  const agent = db.agents.find((a) => a.id === agentId);
  if (!agent) throw new Error('Agent not found');
  if (agent.status === 'paused') throw new Error(`Agent "${agent.name}" is paused. Resume it first.`);

  const safePrompt = redactSecrets(String(rawPrompt || '')).redacted.trim();
  if (!safePrompt) throw new Error('Task prompt is required.');

  agent.status = 'running';
  saveAgentsDb();
  eventBus.publish('agent_turn_start', { agentId: agent.id, name: agent.name, prompt: safePrompt.slice(0, 140) }, 'agent_manager');

  const hits = agent.useKnowledgeStore ? searchKnowledge(safePrompt, 3) : [];
  const knowledgeBlock = hits.length
    ? `\n\nIndexed Knowledge Store Context:\n${hits.map((h, i) => `[${i + 1}] (${h.chunk.sourceName}): ${h.chunk.text}`).join('\n')}`
    : '';
  const memoryBlock = agent.summaryMemory ? `\n\nRolling Agent Summary Memory:\n${agent.summaryMemory}` : '';
  const fullSystemPrompt = `${agent.systemPrompt}${memoryBlock}${knowledgeBlock}\nCurrent server time: ${new Date().toLocaleString()}.`;

  try {
    const res = await executeInstrumentedInference({
      agent,
      systemPrompt: fullSystemPrompt,
      userPrompt: safePrompt,
      allowedToolNames: agent.tools,
    });

    agent.status = 'idle';
    agent.lastRunAt = Date.now();
    agent.runCount += 1;
    agent.avgLatencyMs =
      agent.runCount === 1
        ? res.latencyMs
        : Math.round((agent.avgLatencyMs * (agent.runCount - 1) + res.latencyMs) / agent.runCount);
    agent.lastOutput = res.output;
    agent.summaryMemory = `${safePrompt.slice(0, 80)} -> ${res.output.slice(0, 200)}`.trim();

    const trace: AgentTaskTrace = {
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
      status: 'completed',
      createdAt: Date.now(),
    };
    db.traces.unshift(trace);
    if (db.traces.length > 100) db.traces.length = 100;
    saveAgentsDb();

    eventBus.publish('agent_turn_end', {
      agentId: agent.id,
      traceId: trace.id,
      latencyMs: trace.latencyMs,
      toolsUsed: trace.toolsUsed,
    }, 'agent_manager');
    recordAction('agent', `agent:${agent.name}`, { prompt: safePrompt }, res.output.slice(0, 220));
    return trace;
  } catch (err) {
    agent.status = 'error';
    const errMsg = (err as Error).message || 'Agent execution error';
    const trace: AgentTaskTrace = {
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
      status: 'error',
      createdAt: Date.now(),
    };
    db.traces.unshift(trace);
    saveAgentsDb();
    eventBus.publish('agent_turn_end', { agentId: agent.id, error: errMsg }, 'agent_manager');
    return trace;
  }
}

// ---------------------------------------------------------------------------
// SkillManager & WorkflowEngine
// ---------------------------------------------------------------------------

export function createCustomSkill(input: {
  name: string;
  category?: SkillDefinition['category'];
  description: string;
  promptTemplate: string;
  preferredTools?: string[];
}): SkillDefinition {
  const db = loadAgentsDb();
  const cleanName = redactSecrets(String(input.name || '')).redacted.trim();
  const cleanTpl = redactSecrets(String(input.promptTemplate || '')).redacted.trim();
  if (!cleanName || !cleanTpl) throw new Error('Skill name and prompt template are required.');

  const skill: SkillDefinition = {
    id: `skill-${Date.now()}`,
    name: cleanName.toLowerCase().replace(/\s+/g, '-'),
    category: input.category || 'engineering',
    description: redactSecrets(String(input.description || cleanName)).redacted.trim(),
    promptTemplate: cleanTpl,
    preferredTools: Array.isArray(input.preferredTools) ? input.preferredTools : ['search_knowledge'],
    builtin: false,
    usageCount: 0,
    lastRunAt: null,
  };
  db.skills.unshift(skill);
  saveAgentsDb();
  return skill;
}

export async function runSkillById(skillId: string, rawInput: string): Promise<AgentTaskTrace> {
  const db = loadAgentsDb();
  const skill = db.skills.find((s) => s.id === skillId);
  if (!skill) throw new Error('Skill not found');

  const safeInput = redactSecrets(String(rawInput || 'workspace overview')).redacted.trim();
  eventBus.publish('skill_execute_start', { skillId: skill.id, name: skill.name, input: safeInput }, 'skills_manager');

  const prompt = interpolateWorkflowTemplate(skill.promptTemplate, safeInput, {});
  const agent = db.agents[0];
  const trace = await runManagedAgent(agent.id, prompt);

  skill.usageCount += 1;
  skill.lastRunAt = Date.now();
  saveAgentsDb();

  eventBus.publish('skill_execute_end', {
    skillId: skill.id,
    name: skill.name,
    latencyMs: trace.latencyMs,
    status: trace.status,
  }, 'skills_manager');
  return trace;
}

export function createWorkflowRecord(input: {
  name: string;
  description?: string;
  nodes: WorkflowDefinition['nodes'];
}): WorkflowDefinition {
  const db = loadAgentsDb();
  const cleanName = redactSecrets(String(input.name || '')).redacted.trim();
  if (!cleanName) throw new Error('Workflow name is required.');
  const check = buildWorkflowStages(input.nodes || []);
  if (!check.valid) throw new Error(check.error || 'Invalid workflow graph');

  const wf: WorkflowDefinition = {
    id: `wf-${Date.now()}`,
    name: cleanName,
    description: redactSecrets(String(input.description || 'Custom DAG workflow')).redacted.trim(),
    nodes: input.nodes,
    lastRunAt: null,
    runCount: 0,
  };
  db.workflows.unshift(wf);
  saveAgentsDb();
  return wf;
}

export async function runWorkflowById(workflowId: string, rawInput: string): Promise<WorkflowRunRecord> {
  const db = loadAgentsDb();
  const wf = db.workflows.find((w) => w.id === workflowId);
  if (!wf) throw new Error('Workflow not found');

  const safeInput = redactSecrets(String(rawInput || 'System status & research')).redacted.trim();
  const dag = buildWorkflowStages(wf.nodes);
  if (!dag.valid) throw new Error(dag.error || 'Invalid workflow DAG');

  const t0 = Date.now();
  eventBus.publish('workflow_start', { workflowId: wf.id, name: wf.name, stages: dag.stages.length }, 'workflow_engine');

  const outputs: Record<string, string> = {};
  const stepResults: WorkflowRunRecord['steps'] = [];
  let success = true;
  let lastOutput = '';

  for (const stage of dag.stages) {
    const settled = await Promise.all(
      stage.map(async (node) => {
        const nt0 = Date.now();
        eventBus.publish('workflow_node_start', { workflowId: wf.id, nodeId: node.id, kind: node.kind }, 'workflow_engine');
        const interpolated = interpolateWorkflowTemplate(node.promptTemplate, safeInput, outputs);
        try {
          let nodeOut = '';
          if (node.kind === 'knowledge_search') {
            const hits = searchKnowledge(interpolated || safeInput, 3);
            nodeOut = hits.length
              ? hits.map((h) => `[${h.chunk.sourceName}] ${h.chunk.text}`).join('\n')
              : 'No matching chunks in Knowledge Store.';
          } else if (node.kind === 'tool_call') {
            let args: Record<string, unknown> = {};
            if (node.target === 'remember_fact') {
              args = { fact: interpolated.slice(0, 320), category: 'workflow' };
            } else {
              try {
                args = JSON.parse(interpolated || '{}') as Record<string, unknown>;
              } catch {
                args = { query: interpolated };
              }
            }
            const res = await executeToolCall(node.target, args, 'agent');
            nodeOut = JSON.stringify(res.output);
          } else if (node.kind === 'skill_run') {
            const tr = await runSkillById(node.target, interpolated || safeInput);
            nodeOut = tr.output;
          } else if (node.kind === 'notify') {
            recordAction('workflow', `notify:${node.target}`, { input: interpolated.slice(0, 120) }, interpolated.slice(0, 260));
            nodeOut = `Recorded notification (${node.target}): ${interpolated}`;
          } else {
            const targetAgent = db.agents.find((a) => a.id === node.target) || db.agents[0];
            const tr = await runManagedAgent(targetAgent.id, interpolated || safeInput);
            if (tr.status === 'error') throw new Error(tr.output);
            nodeOut = tr.output;
          }

          const durationMs = Date.now() - nt0;
          eventBus.publish('workflow_node_end', { workflowId: wf.id, nodeId: node.id, success: true, durationMs }, 'workflow_engine');
          return { nodeId: node.id, label: node.label, kind: node.kind, output: nodeOut, durationMs, success: true };
        } catch (err) {
          const durationMs = Date.now() - nt0;
          const errOut = (err as Error).message;
          eventBus.publish('workflow_node_end', { workflowId: wf.id, nodeId: node.id, success: false, error: errOut }, 'workflow_engine');
          return { nodeId: node.id, label: node.label, kind: node.kind, output: errOut, durationMs, success: false };
        }
      }),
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
  const runRec: WorkflowRunRecord = {
    id: `wfrun-${Date.now()}`,
    workflowId: wf.id,
    workflowName: wf.name,
    initialInput: safeInput,
    success,
    steps: stepResults,
    finalOutput: lastOutput,
    durationMs: Date.now() - t0,
    createdAt: Date.now(),
  };
  db.workflowRuns.unshift(runRec);
  if (db.workflowRuns.length > 40) db.workflowRuns.length = 40;
  saveAgentsDb();

  eventBus.publish('workflow_end', { workflowId: wf.id, success, durationMs: runRec.durationMs }, 'workflow_engine');
  recordAction('workflow', `workflow:${wf.name}`, { input: safeInput }, lastOutput.slice(0, 220));
  return runRec;
}
