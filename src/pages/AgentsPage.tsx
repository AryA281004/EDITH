import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  GitBranch,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  AgentTemplateDef,
  ManagedAgent,
  SkillDefinition,
  WorkflowDefinition,
} from '../lib/openUltronCore';

interface AgentTrace {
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

interface WorkflowRun {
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

interface AgentsOverviewResponse {
  agents: ManagedAgent[];
  templates: AgentTemplateDef[];
  traces: AgentTrace[];
  skills: SkillDefinition[];
  workflows: WorkflowDefinition[];
  workflowRuns: WorkflowRun[];
}

type AgentsTab = 'agents' | 'skills' | 'workflows' | 'traces';

export function AgentsPage() {
  const [tab, setTab] = useState<AgentsTab>('agents');
  const [data, setData] = useState<AgentsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [taskPrompt, setTaskPrompt] = useState('');
  const [runningAgent, setRunningAgent] = useState(false);
  const [lastTrace, setLastTrace] = useState<AgentTrace | null>(null);

  // Create Agent Modal
  const [showNewAgent, setShowNewAgent] = useState(false);
  const [newAgentName, setNewAgentName] = useState('');
  const [newTemplateId, setNewTemplateId] = useState('deep-researcher');
  const [newEnginePref, setNewEnginePref] = useState<ManagedAgent['enginePreference']>('auto');
  const [newPrompt, setNewPrompt] = useState('');

  // Skills & Workflows execution inputs
  const [skillInput, setSkillInput] = useState('');
  const [runningSkillId, setRunningSkillId] = useState<string | null>(null);
  const [workflowInput, setWorkflowInput] = useState('Daily intelligence and workspace status');
  const [runningWorkflowId, setRunningWorkflowId] = useState<string | null>(null);
  const [lastWorkflowRun, setLastWorkflowRun] = useState<WorkflowRun | null>(null);

  // New Skill form
  const [showNewSkill, setShowNewSkill] = useState(false);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillDesc, setNewSkillDesc] = useState('');
  const [newSkillTpl, setNewSkillTpl] = useState('Analyze {{input}} using Knowledge Store and concise bullets.');

  const loadData = useCallback(async () => {
    try {
      const r = await fetch('/api/edith/agents');
      if (!r.ok) return;
      const json = (await r.json()) as AgentsOverviewResponse;
      setData(json);
      setSelectedAgentId((prev) => prev || json.agents[0]?.id || '');
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeAgent = data?.agents.find((a) => a.id === selectedAgentId) ?? data?.agents[0];

  const handleRunAgent = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!activeAgent || !taskPrompt.trim() || runningAgent) return;
    setRunningAgent(true);
    try {
      const r = await fetch(`/api/edith/agents/${activeAgent.id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: taskPrompt.trim() }),
      });
      const d = (await r.json()) as { ok?: boolean; trace?: AgentTrace; error?: string };
      if (!r.ok || !d.trace) {
        toast.error(d.error || 'Agent run failed');
        return;
      }
      setLastTrace(d.trace);
      toast.success(`${activeAgent.name} finished in ${d.trace.latencyMs}ms`);
      await loadData();
    } finally {
      setRunningAgent(false);
    }
  };

  const handleCreateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAgentName.trim()) return;
    const r = await fetch('/api/edith/agents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newAgentName.trim(),
        templateId: newTemplateId,
        enginePreference: newEnginePref,
        systemPrompt: newPrompt.trim() || undefined,
      }),
    });
    const d = (await r.json()) as { ok?: boolean; agent?: ManagedAgent; error?: string };
    if (!r.ok || !d.agent) {
      toast.error(d.error || 'Could not create agent');
      return;
    }
    toast.success(`Created ${d.agent.name}`);
    setShowNewAgent(false);
    setNewAgentName('');
    setNewPrompt('');
    setSelectedAgentId(d.agent.id);
    await loadData();
  };

  const togglePause = async (id: string) => {
    const r = await fetch(`/api/edith/agents/${id}/pause`, { method: 'POST' });
    if (r.ok) {
      await loadData();
    }
  };

  const deleteAgent = async (id: string, name: string) => {
    const r = await fetch(`/api/edith/agents/${id}`, { method: 'DELETE' });
    if (r.ok) {
      toast.success(`Deleted ${name}`);
      await loadData();
    }
  };

  const handleRunSkill = async (skill: SkillDefinition) => {
    if (runningSkillId) return;
    setRunningSkillId(skill.id);
    try {
      const r = await fetch(`/api/edith/skills/${skill.id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: skillInput.trim() || 'E.D.I.T.H. workspace overview' }),
      });
      const d = (await r.json()) as { ok?: boolean; trace?: AgentTrace; error?: string };
      if (!r.ok || !d.trace) {
        toast.error(d.error || 'Skill execution failed');
        return;
      }
      setLastTrace(d.trace);
      toast.success(`Skill "${skill.name}" completed (${d.trace.latencyMs}ms)`);
      await loadData();
    } finally {
      setRunningSkillId(null);
    }
  };

  const handleCreateSkill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSkillName.trim() || !newSkillTpl.trim()) return;
    const r = await fetch('/api/edith/skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: newSkillName.trim(),
        description: newSkillDesc.trim() || newSkillName.trim(),
        promptTemplate: newSkillTpl.trim(),
      }),
    });
    const d = (await r.json()) as { ok?: boolean; skill?: SkillDefinition; error?: string };
    if (!r.ok || !d.skill) {
      toast.error(d.error || 'Could not create skill');
      return;
    }
    toast.success(`Added skill ${d.skill.name}`);
    setShowNewSkill(false);
    setNewSkillName('');
    setNewSkillDesc('');
    await loadData();
  };

  const handleRunWorkflow = async (wf: WorkflowDefinition) => {
    if (runningWorkflowId) return;
    setRunningWorkflowId(wf.id);
    try {
      const r = await fetch(`/api/edith/workflows/${wf.id}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: workflowInput.trim() || 'Daily tactical briefing' }),
      });
      const d = (await r.json()) as { ok?: boolean; run?: WorkflowRun; error?: string };
      if (!r.ok || !d.run) {
        toast.error(d.error || 'Workflow failed');
        return;
      }
      setLastWorkflowRun(d.run);
      toast.success(`Workflow "${wf.name}" finished in ${d.run.durationMs}ms`);
      await loadData();
    } finally {
      setRunningWorkflowId(null);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl font-bold tracking-tight">Agents, Skills &amp; Workflows</h2>
          <p className="text-sm mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
            OpenUltron AgentManager, Skills catalog, DAG Workflow Engine, and Instrumented telemetry traces.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadData()}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-medium border cursor-pointer whitespace-nowrap"
            style={{ borderColor: 'var(--color-border)', background: 'var(--color-surface)' }}
          >
            <RefreshCw size={13} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => setShowNewAgent(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer whitespace-nowrap"
            style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
          >
            <Plus size={14} />
            <span>New Agent</span>
          </button>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b pb-3" style={{ borderColor: 'var(--color-border)' }}>
        {(
          [
            { id: 'agents', label: `Managed Agents (${data?.agents.length ?? 0})`, icon: Bot },
            { id: 'skills', label: `Skills (${data?.skills.length ?? 0})`, icon: Sparkles },
            { id: 'workflows', label: `Workflows (${data?.workflows.length ?? 0})`, icon: GitBranch },
            { id: 'traces', label: `Traces (${data?.traces.length ?? 0})`, icon: Activity },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer whitespace-nowrap transition-colors"
            style={{
              borderColor: tab === item.id ? 'var(--color-accent)' : 'var(--color-border)',
              background: tab === item.id ? 'var(--color-accent-subtle)' : 'var(--color-surface)',
              color: tab === item.id ? 'var(--color-accent)' : 'var(--color-text-secondary)',
            }}
          >
            <item.icon size={14} />
            <span>{item.label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: MANAGED AGENTS */}
      {tab === 'agents' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left list */}
          <div className="lg:col-span-5 space-y-3">
            {loading && !data ? (
              <div className="hud-panel p-5 text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                Loading agents…
              </div>
            ) : (
              (data?.agents ?? []).map((ag) => {
                const selected = activeAgent?.id === ag.id;
                const statusColor =
                  ag.status === 'running'
                    ? 'var(--color-accent)'
                    : ag.status === 'error'
                      ? '#ef4444'
                      : ag.status === 'paused'
                        ? '#94a3b8'
                        : '#22c55e';
                return (
                  <div
                    key={ag.id}
                    className="hud-panel p-4 space-y-2.5 transition-colors"
                    style={{
                      borderColor: selected ? 'var(--color-accent)' : 'var(--color-border)',
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedAgentId(ag.id)}
                        className="text-left flex-1 min-w-0 cursor-pointer"
                      >
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm truncate">{ag.name}</span>
                          <span className="text-[11px] hud-mono uppercase" style={{ color: statusColor }}>
                            {ag.status}
                          </span>
                        </div>
                        <div className="text-xs mt-0.5 truncate" style={{ color: 'var(--color-text-secondary)' }}>
                          {ag.role}
                        </div>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => void togglePause(ag.id)}
                          className="p-1.5 rounded-lg border cursor-pointer"
                          style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
                          aria-label={ag.status === 'paused' ? `Resume ${ag.name}` : `Pause ${ag.name}`}
                          title={ag.status === 'paused' ? 'Resume agent' : 'Pause agent'}
                        >
                          {ag.status === 'paused' ? <Play size={13} /> : <Pause size={13} />}
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteAgent(ag.id, ag.name)}
                          className="p-1.5 rounded-lg border cursor-pointer text-rose-400"
                          style={{ borderColor: 'var(--color-border)' }}
                          aria-label={`Delete ${ag.name}`}
                          title="Delete agent"
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                      <span>Engine: {ag.enginePreference}</span>
                      <span>Runs: {ag.runCount}</span>
                      <span>Avg: {ag.avgLatencyMs ? `${ag.avgLatencyMs}ms` : '—'}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Right Task Executor */}
          <div className="lg:col-span-7 space-y-4">
            {activeAgent ? (
              <div className="hud-panel p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="hud-label">Agent Executor · Instrumented Engine</div>
                    <h3 className="font-display text-lg font-bold mt-0.5">{activeAgent.name}</h3>
                    <p className="text-xs mt-1" style={{ color: 'var(--color-text-secondary)' }}>
                      {activeAgent.systemPrompt}
                    </p>
                  </div>
                  <div className="sm:text-right text-xs hud-mono shrink-0" style={{ color: 'var(--color-text-tertiary)' }}>
                    <div>Schedule: {activeAgent.schedule}</div>
                    <div>Knowledge RAG: {activeAgent.useKnowledgeStore ? 'ON' : 'OFF'}</div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Wrench size={13} style={{ color: 'var(--color-accent)' }} />
                  <span className="hud-mono" style={{ color: 'var(--color-text-secondary)' }}>
                    Tools: {activeAgent.tools.join(', ')}
                  </span>
                </div>

                <form onSubmit={(e) => void handleRunAgent(e)} className="space-y-3">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                      Task Prompt
                    </span>
                    <textarea
                      rows={3}
                      value={taskPrompt}
                      onChange={(e) => setTaskPrompt(e.target.value)}
                      placeholder={`Ask ${activeAgent.name} to research a topic, inspect a repo, or summarize indexed docs…`}
                      className="w-full px-3.5 py-2.5 rounded-xl border text-sm bg-transparent outline-none resize-y"
                      style={{ borderColor: 'var(--color-border)' }}
                    />
                  </label>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setTaskPrompt('Summarize indexed knowledge sources and run a live system health check.')
                      }
                      className="px-3 py-1.5 rounded-lg border text-xs cursor-pointer"
                      style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-secondary)' }}
                    >
                      Load Sample Task
                    </button>
                    <button
                      type="submit"
                      disabled={runningAgent || !taskPrompt.trim() || activeAgent.status === 'paused'}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45 whitespace-nowrap"
                      style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
                    >
                      <Play size={13} />
                      <span>{runningAgent ? 'Executing Agent…' : 'Run Agent Task'}</span>
                    </button>
                  </div>
                </form>

                {(lastTrace?.agentId === activeAgent.id ? lastTrace?.output : activeAgent.lastOutput) && (
                  <div
                    data-testid="agent-run-output"
                    className="p-4 rounded-xl border space-y-2"
                    style={{ borderColor: 'var(--color-accent)', background: 'var(--color-bg-secondary)' }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] hud-mono" style={{ color: 'var(--color-accent)' }}>
                      <span>
                        LATEST OUTPUT · {lastTrace?.agentId === activeAgent.id ? `${lastTrace.provider} (${lastTrace.model})` : activeAgent.name}
                      </span>
                      {lastTrace?.agentId === activeAgent.id && (
                        <span>
                          {lastTrace.latencyMs}ms · ~{lastTrace.estimatedTokens} tok · {lastTrace.knowledgeHits} RAG hits
                        </span>
                      )}
                    </div>
                    <div className="text-sm whitespace-pre-wrap leading-relaxed">
                      {lastTrace?.agentId === activeAgent.id ? lastTrace.output : activeAgent.lastOutput}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div className="hud-panel p-6 text-sm" style={{ color: 'var(--color-text-secondary)' }}>
                Select or create an agent to run autonomous tasks.
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: SKILLS MANAGER */}
      {tab === 'skills' && (
        <div className="space-y-4">
          <div className="hud-panel p-4 flex flex-wrap items-center gap-3">
            <input
              type="text"
              value={skillInput}
              onChange={(e) => setSkillInput(e.target.value)}
              placeholder="Input parameter for skill execution (e.g. OpenUltron, example.com, bitcoin)…"
              className="flex-1 min-w-[220px] px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
              style={{ borderColor: 'var(--color-border)' }}
            />
            <button
              type="button"
              onClick={() => setShowNewSkill((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold border cursor-pointer whitespace-nowrap"
              style={{ borderColor: 'var(--color-accent)', color: 'var(--color-accent)' }}
            >
              <Plus size={13} />
              <span>{showNewSkill ? 'Close Skill Builder' : 'Add Custom Skill'}</span>
            </button>
          </div>

          {showNewSkill && (
            <form onSubmit={(e) => void handleCreateSkill(e)} className="hud-panel p-5 grid grid-cols-1 md:grid-cols-12 gap-3">
              <input
                type="text"
                value={newSkillName}
                onChange={(e) => setNewSkillName(e.target.value)}
                placeholder="Skill slug (e.g. release-notes)"
                className="md:col-span-3 px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
                required
              />
              <input
                type="text"
                value={newSkillDesc}
                onChange={(e) => setNewSkillDesc(e.target.value)}
                placeholder="Short description"
                className="md:col-span-4 px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
              />
              <input
                type="text"
                value={newSkillTpl}
                onChange={(e) => setNewSkillTpl(e.target.value)}
                placeholder="Prompt template with {{input}}"
                className="md:col-span-3 px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
                required
              />
              <button
                type="submit"
                className="md:col-span-2 px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
              >
                Save Skill
              </button>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {(data?.skills ?? []).map((sk) => (
              <div key={sk.id} className="hud-panel p-4 flex flex-col justify-between gap-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-semibold" style={{ color: 'var(--color-accent)' }}>
                      {sk.name}
                    </span>
                    <span className="text-[11px] hud-mono uppercase" style={{ color: 'var(--color-text-tertiary)' }}>
                      {sk.category}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--color-text-secondary)' }}>
                    {sk.description}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-2 border-t text-xs" style={{ borderColor: 'var(--color-border)' }}>
                  <span className="hud-mono" style={{ color: 'var(--color-text-tertiary)' }}>
                    Runs: {sk.usageCount}
                  </span>
                  <button
                    type="button"
                    disabled={Boolean(runningSkillId)}
                    onClick={() => void handleRunSkill(sk)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-semibold cursor-pointer disabled:opacity-45"
                    style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
                  >
                    <Play size={12} />
                    <span>{runningSkillId === sk.id ? 'Running…' : 'Execute Skill'}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>

          {lastTrace && (
            <div className="hud-panel p-4 space-y-2" style={{ borderColor: 'var(--color-accent)' }}>
              <div className="text-xs hud-mono" style={{ color: 'var(--color-accent)' }}>
                LAST SKILL TRACE · {lastTrace.latencyMs}ms · {lastTrace.model}
              </div>
              <div className="text-sm whitespace-pre-wrap">{lastTrace.output}</div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: WORKFLOW ENGINE */}
      {tab === 'workflows' && (
        <div className="space-y-4">
          <div className="hud-panel p-4 flex flex-wrap items-center gap-3">
            <label className="text-xs font-medium shrink-0" style={{ color: 'var(--color-text-secondary)' }}>
              Workflow Input:
            </label>
            <input
              type="text"
              value={workflowInput}
              onChange={(e) => setWorkflowInput(e.target.value)}
              placeholder="Topic or mission parameter passed as {{input}}…"
              className="flex-1 min-w-[240px] px-3 py-2 rounded-xl border text-sm bg-transparent outline-none"
              style={{ borderColor: 'var(--color-border)' }}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {(data?.workflows ?? []).map((wf) => (
              <div key={wf.id} className="hud-panel p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="font-display text-base font-bold">{wf.name}</h3>
                    <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                      {wf.description}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(runningWorkflowId)}
                    onClick={() => void handleRunWorkflow(wf)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-45 shrink-0"
                    style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
                  >
                    <Play size={13} />
                    <span>{runningWorkflowId === wf.id ? 'Running DAG…' : 'Run Workflow'}</span>
                  </button>
                </div>

                <div className="space-y-2">
                  {wf.nodes.map((node, idx) => (
                    <div
                      key={node.id}
                      className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 px-3 py-2.5 rounded-xl border text-xs"
                      style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 min-w-0">
                        <span className="hud-mono font-semibold" style={{ color: 'var(--color-accent)' }}>
                          {idx + 1}. {node.label}
                        </span>
                        <span className="hud-mono shrink-0" style={{ color: 'var(--color-text-tertiary)' }}>
                          [{node.kind}]
                        </span>
                      </div>
                      <span className="hud-mono text-[11px] sm:text-xs sm:text-right shrink-0" style={{ color: 'var(--color-text-tertiary)' }}>
                        {node.dependsOn.length ? `after: ${node.dependsOn.join(', ')}` : 'root stage'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>

          {lastWorkflowRun && (
            <div data-testid="workflow-run-result" className="hud-panel p-5 space-y-3" style={{ borderColor: 'var(--color-accent)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs hud-mono" style={{ color: 'var(--color-accent)' }}>
                <span>
                  WORKFLOW RUN · {lastWorkflowRun.workflowName} · {lastWorkflowRun.success ? 'SUCCESS' : 'FAILED'}
                </span>
                <span>{lastWorkflowRun.durationMs}ms</span>
              </div>
              <div className="space-y-2">
                {lastWorkflowRun.steps.map((st) => (
                  <div
                    key={st.nodeId}
                    className="p-3 rounded-xl border text-xs space-y-1"
                    style={{ borderColor: 'var(--color-border)', background: 'var(--color-bg-secondary)' }}
                  >
                    <div className="flex items-center justify-between hud-mono">
                      <span className="font-semibold">{st.label} ({st.kind})</span>
                      <span style={{ color: st.success ? 'var(--color-success)' : '#ef4444' }}>
                        {st.durationMs}ms
                      </span>
                    </div>
                    <div className="whitespace-pre-wrap" style={{ color: 'var(--color-text-secondary)' }}>
                      {st.output}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: EXECUTION TRACES */}
      {tab === 'traces' && (
        <div className="hud-panel overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b hud-mono" style={{ borderColor: 'var(--color-border)', color: 'var(--color-text-tertiary)' }}>
                <th className="py-3 px-4">Agent</th>
                <th className="py-3 px-4">Model / Provider</th>
                <th className="py-3 px-4">Prompt</th>
                <th className="py-3 px-4 text-right">Latency</th>
                <th className="py-3 px-4 text-right">Tokens</th>
                <th className="py-3 px-4 text-right">Time</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--color-border)' }}>
              {(data?.traces ?? []).length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 px-4 text-center" style={{ color: 'var(--color-text-secondary)' }}>
                    No execution traces recorded yet. Run any agent or skill above.
                  </td>
                </tr>
              ) : (
                (data?.traces ?? []).map((tr) => (
                  <tr key={tr.id}>
                    <td className="py-3 px-4 font-semibold whitespace-nowrap">{tr.agentName}</td>
                    <td className="py-3 px-4 hud-mono whitespace-nowrap" style={{ color: 'var(--color-accent)' }}>
                      {tr.provider} · {tr.model}
                    </td>
                    <td className="py-3 px-4 max-w-md truncate" style={{ color: 'var(--color-text-secondary)' }}>
                      {tr.prompt}
                    </td>
                    <td className="py-3 px-4 text-right hud-mono whitespace-nowrap">{tr.latencyMs}ms</td>
                    <td className="py-3 px-4 text-right hud-mono whitespace-nowrap">{tr.estimatedTokens}</td>
                    <td className="py-3 px-4 text-right hud-mono whitespace-nowrap" style={{ color: 'var(--color-text-tertiary)' }}>
                      {new Date(tr.createdAt).toLocaleTimeString()}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* NEW AGENT MODAL */}
      {showNewAgent && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" onClick={() => setShowNewAgent(false)}>
          <form
            onSubmit={(e) => void handleCreateAgent(e)}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border p-5 space-y-4 shadow-2xl"
            style={{ background: 'var(--color-surface)', borderColor: 'var(--color-border)' }}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold">Create Managed Agent</h3>
              <button type="button" onClick={() => setShowNewAgent(false)} className="p-1 rounded-lg cursor-pointer" aria-label="Close modal">
                <X size={16} />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <label className="space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                  Agent Name
                </span>
                <input
                  type="text"
                  value={newAgentName}
                  onChange={(e) => setNewAgentName(e.target.value)}
                  placeholder="e.g. Threat Intel Scout"
                  className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none"
                  style={{ borderColor: 'var(--color-border)' }}
                  required
                />
              </label>

              <label className="space-y-1">
                <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                  Template
                </span>
                <select
                  value={newTemplateId}
                  onChange={(e) => setNewTemplateId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border"
                  style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
                >
                  {(data?.templates ?? []).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="block space-y-1 text-sm">
              <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                Inference Engine
              </span>
              <select
                value={newEnginePref}
                onChange={(e) => setNewEnginePref(e.target.value as ManagedAgent['enginePreference'])}
                className="w-full px-3 py-2 rounded-xl border"
                style={{ background: 'var(--color-bg-secondary)', borderColor: 'var(--color-border)' }}
              >
                <option value="auto">Auto (NVIDIA NIM / Gemini)</option>
                <option value="nvidia">NVIDIA NIM</option>
                <option value="gemini">Google Gemini API</option>
                <option value="ollama">Local / Gateway Ollama</option>
              </select>
            </label>

            <label className="block space-y-1 text-sm">
              <span className="text-xs font-medium" style={{ color: 'var(--color-text-secondary)' }}>
                System Prompt Override (optional)
              </span>
              <textarea
                rows={3}
                value={newPrompt}
                onChange={(e) => setNewPrompt(e.target.value)}
                placeholder="Leave blank to inherit template instructions…"
                className="w-full px-3 py-2 rounded-xl border bg-transparent outline-none"
                style={{ borderColor: 'var(--color-border)' }}
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewAgent(false)}
                className="px-4 py-2 rounded-xl border text-xs font-medium cursor-pointer"
                style={{ borderColor: 'var(--color-border)' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                style={{ background: 'var(--color-accent)', color: 'var(--color-text-inverse)' }}
              >
                Deploy Agent
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
