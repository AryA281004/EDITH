/**
 * E.D.I.T.H. Autonomous Computer-Use Engine (Freefall-Parity Runtime).
 *
 * Implements:
 * - Streaming Observe -> Understand -> Stream Plan -> Validate -> Execute -> Verify -> Repeat
 * - Line-by-line StreamingCommandParser execution BEFORE LLM finishes responding
 * - Local 0ms zero-LLM instant-command dispatch (still safety-gated!)
 * - 4 execution modes: dry_run (default), background, drive, guide
 * - Pre-action #N element handle staleness revalidation
 * - App-specific notes matched strictly by active app (never overriding safety)
 * - Persistent task memory (`task add/activate/done`)
 * - Emergency Stop (aborts loop + releases held keys/buttons + clears companion queue)
 * - User Take-Control interrupt pause/resume
 * - Approval Bell integration (fail-closed)
 * - 7-stage latency telemetry recording
 */

import {
  buildRecoveryHint,
  computeFrameSignature,
  detectStuckActionLoop,
  evaluateComputerActionSafety,
  isAppExcluded,
  matchRelevantAppNotes,
  normalizeBoundingBox,
  resolveExecutionSpeedProfile,
  resolveTargetElementFromObservation,
  sanitizeScreenText,
  validateComputerAction,
  type AppNoteItem,
  type ComputerActionRequest,
  type ComputerAdapterKind,
  type ComputerPolicy,
  type ComputerSessionSnapshot,
  type ComputerStepRecord,
  type ComputerTaskItem,
  type DetectedElement,
  type ExecutionMode,
  type GuideAnnotation,
  type LatencyBreakdown,
  type ScreenObservation,
} from '../lib/computerUse';
import { resolveNamedTargetToElement, shortenHudStatus } from '../lib/computerLive';
import { runDoneProofs } from '../lib/doneProof';
import { checkResultsOnlyDone } from '../lib/freefallBrain';
import {
  admitsFailureSummary,
  checkWhatsAppDmVsGroup,
  classifyShellCommand,
  classifyUrlSafety,
} from '../lib/freefallSecurity';
import { formatActionCommand, StreamingCommandParser, tryParseInstantCommand } from '../lib/freefallProtocol';
import { browserAdapter, windowsCompanionBridge, type ExecutionResult } from './computerAdapters';
import { evaluateFastDecision, streamPlanCommands, verifyActionOutcome } from './computerProviders';
import { loadState, recordAction, saveState } from './db';
import { eventBus } from './eventBus';

const NON_VISUAL_OS_ACTIONS = new Set<string>([
  'open_app',
  'open_file',
  'search_files',
  'list_apps',
  'list_windows',
  'system_info',
  'clipboard_read',
  'clipboard_write',
  'media_key',
  'set_volume',
]);

class ComputerUseEngine {
  private session: ComputerSessionSnapshot | null = null;
  private lastObservation: ScreenObservation | null = null;
  private abortController: AbortController | null = null;
  private loopRunning = false;
  private pauseRequested = false;
  private emergencyStopped = false;
  private executionEpoch = 0;
  private heldKeys: string[] = [];
  private heldButtons: string[] = [];
  private pendingApprovalMeta: {
    approvalId: string;
    action: ComputerActionRequest;
    expectedElement?: DetectedElement | null;
  } | null = null;

  getExecutionEpoch(): number {
    return this.executionEpoch;
  }

  cancelActiveExecution(reason = 'Redirected by user'): number {
    this.executionEpoch += 1;
    this.abortController?.abort();
    windowsCompanionBridge.cancelPending(reason);
    const shortMsg = shortenHudStatus(reason, 58) || 'Redirected';
    if (this.session) {
      this.session.statusMessage = shortMsg;
      this.session.updatedAt = Date.now();
      eventBus.publish('computer_session_update', { sessionId: this.session.id, phase: this.session.phase, reason: shortMsg }, 'computer');
    }
    windowsCompanionBridge.pushOverlayAnnotations([], shortMsg, {
      mode: this.getPolicy().mode,
      speed: this.getPolicy().executionSpeed,
    });
    return this.executionEpoch;
  }

  getPolicy(): ComputerPolicy {
    return loadState().computerPolicy;
  }

  getLastObservation(): ScreenObservation | null {
    const companionObs = windowsCompanionBridge.getLatestObservation();
    if (companionObs && (!this.lastObservation || companionObs.ts >= this.lastObservation.ts)) {
      return companionObs;
    }
    return this.lastObservation;
  }

  getSession(): ComputerSessionSnapshot | null {
    return this.session;
  }

  listTasks(): ComputerTaskItem[] {
    return loadState().computerTasks;
  }

  addTask(description: string): ComputerTaskItem {
    const s = loadState();
    const now = Date.now();
    const item: ComputerTaskItem = {
      id: `task-${now}-${Math.random().toString(36).slice(2, 5)}`,
      description: description.trim().slice(0, 300),
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    };
    s.computerTasks.unshift(item);
    if (s.computerTasks.length > 100) s.computerTasks.length = 100;
    saveState();
    return item;
  }

  activateTask(taskId: string): ComputerTaskItem | null {
    const s = loadState();
    let found: ComputerTaskItem | null = null;
    for (const t of s.computerTasks) {
      if (t.id === taskId) {
        t.status = 'active';
        t.updatedAt = Date.now();
        found = t;
      } else if (t.status === 'active') {
        t.status = 'pending';
      }
    }
    if (found) saveState();
    return found;
  }

  completeTask(taskId: string, summary?: string): ComputerTaskItem | null {
    const s = loadState();
    const found = s.computerTasks.find((t) => t.id === taskId) || null;
    if (found) {
      found.status = 'done';
      found.updatedAt = Date.now();
      if (summary) found.completedSummary = summary.slice(0, 300);
      saveState();
    }
    return found;
  }

  deleteTask(taskId: string): boolean {
    const s = loadState();
    const before = s.computerTasks.length;
    s.computerTasks = s.computerTasks.filter((t) => t.id !== taskId);
    if (s.computerTasks.length !== before) {
      saveState();
      return true;
    }
    return false;
  }

  listAppNotes(): AppNoteItem[] {
    return loadState().appNotes;
  }

  upsertAppNote(note: { id?: string; appPattern: string; note: string; enabled?: boolean }): AppNoteItem {
    const s = loadState();
    const existing = note.id ? s.appNotes.find((n) => n.id === note.id) : null;
    if (existing) {
      existing.appPattern = note.appPattern.trim().slice(0, 80);
      existing.note = note.note.trim().slice(0, 400);
      existing.enabled = note.enabled ?? existing.enabled;
      existing.updatedAt = Date.now();
      saveState();
      return existing;
    }
    const item: AppNoteItem = {
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      appPattern: note.appPattern.trim().slice(0, 80),
      note: note.note.trim().slice(0, 400),
      enabled: note.enabled ?? true,
      updatedAt: Date.now(),
    };
    s.appNotes.unshift(item);
    saveState();
    return item;
  }

  deleteAppNote(id: string): boolean {
    const s = loadState();
    const before = s.appNotes.length;
    s.appNotes = s.appNotes.filter((n) => n.id !== id);
    if (s.appNotes.length !== before) {
      saveState();
      return true;
    }
    return false;
  }

  getLatencies(limit = 40): LatencyBreakdown[] {
    return loadState().computerLatencies.slice(0, limit);
  }

  private recordLatency(entry: LatencyBreakdown): void {
    const s = loadState();
    s.computerLatencies.unshift(entry);
    if (s.computerLatencies.length > 120) s.computerLatencies.length = 120;
    saveState();
  }

  private pickAdapter(requested?: ComputerAdapterKind): ComputerAdapterKind {
    if (requested === 'windows_companion' || requested === 'screen_observer' || requested === 'browser') {
      return requested;
    }
    if (windowsCompanionBridge.isAttached()) return 'windows_companion';
    return 'browser';
  }

  async observe(opts?: {
    adapter?: ComputerAdapterKind;
    uploadedDataUrl?: string;
    activeAppName?: string;
    windowTitle?: string;
    width?: number;
    height?: number;
    includeScreenshot?: boolean;
  }): Promise<ScreenObservation> {
    const policy = this.getPolicy();
    const adapter = this.pickAdapter(opts?.adapter);

    if (opts?.uploadedDataUrl) {
      const appName = opts.activeAppName || 'Shared Screen';
      if (isAppExcluded(appName, policy.excludedApps)) {
        throw new Error(`Refusing to capture excluded privacy app "${appName}".`);
      }
      const frameHash = computeFrameSignature(opts.uploadedDataUrl);
      const changed = !this.lastObservation || this.lastObservation.frameHash !== frameHash;
      const obs: ScreenObservation = {
        id: `obs-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        ts: Date.now(),
        source: 'display_share',
        adapter: 'screen_observer',
        activeApp: { appName, windowTitle: opts.windowTitle || 'Live Screen Share' },
        viewport: { width: opts.width || 1280, height: opts.height || 720 },
        screenshotDataUrl: opts.uploadedDataUrl,
        frameHash,
        changedFromPrevious: changed,
        loading: false,
        dialogs: [],
        errors: [],
        summary: `Shared frame from ${appName}`,
        visibleText: '',
        elements: [],
        redactedTypes: [],
        captureScope: policy.captureScope,
        excludedAppsApplied: policy.excludedApps,
      };
      this.lastObservation = obs;
      if (this.session) this.session.observation = obs;
      return obs;
    }

    if (adapter === 'windows_companion' && windowsCompanionBridge.isAttached()) {
      const latest = windowsCompanionBridge.getLatestObservation();
      if (latest) {
        this.lastObservation = latest;
        if (this.session) this.session.observation = latest;
        return latest;
      }
    }

    const obs = await browserAdapter.observe(policy, { includeScreenshot: opts?.includeScreenshot ?? true });
    this.lastObservation = obs;
    if (this.session) this.session.observation = obs;
    return obs;
  }

  private pushAnnotation(opts: {
    kind: GuideAnnotation['kind'];
    label: string;
    element?: DetectedElement | null;
    action: ComputerActionRequest;
    observation: ScreenObservation;
    statusMessage?: string;
    cursor?: { x: number; y: number; clicking?: boolean } | null;
  }): GuideAnnotation {
    const { observation, element, action } = opts;
    const vp = observation.viewport;
    const box = element
      ? element.normalizedBox
      : action.x !== undefined && action.y !== undefined
        ? action.normalized
          ? {
              x: Math.max(0, Math.round(action.x) - 24),
              y: Math.max(0, Math.round(action.y) - 24),
              w: action.w || 48,
              h: action.h || 48,
            }
          : normalizeBoundingBox(
              { x: Math.max(0, action.x - 24), y: Math.max(0, action.y - 24), w: action.w || 48, h: action.h || 48 },
              vp.width,
              vp.height,
            )
        : { x: 440, y: 440, w: 120, h: 80 };

    const ann: GuideAnnotation = {
      id: `ann-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      kind: opts.kind,
      label: opts.label.slice(0, 140),
      normalizedBox: box,
      targetHandle: element?.handle,
      mode: this.getPolicy().mode,
      createdAt: Date.now(),
    };
    if (this.session) {
      if (opts.statusMessage) {
        this.session.statusMessage = opts.statusMessage;
      }
      this.session.annotations.unshift(ann);
      if (this.session.annotations.length > 16) this.session.annotations.length = 16;
      eventBus.publish('computer_annotation', { sessionId: this.session.id, annotation: ann }, 'computer');
      const pol = this.getPolicy();
      windowsCompanionBridge.pushOverlayAnnotations(
        this.session.annotations,
        opts.statusMessage || this.session.statusMessage,
        {
          mode: pol.mode,
          speed: pol.executionSpeed,
          ...(opts.cursor ? { cursor: opts.cursor } : {}),
        },
      );
    }
    return ann;
  }

  private computeOverlayCursor(
    action: ComputerActionRequest,
    element: DetectedElement | null,
    obs: ScreenObservation,
  ): { x: number; y: number; clicking?: boolean } | null {
    const clicking =
      action.action === 'click' ||
      action.action === 'double_click' ||
      action.action === 'right_click' ||
      action.action === 'click_element' ||
      action.action === 'type_element';
    if (element) {
      return {
        x: Math.round(element.normalizedBox.x + element.normalizedBox.w / 2),
        y: Math.round(element.normalizedBox.y + element.normalizedBox.h / 2),
        clicking,
      };
    }
    if (action.x !== undefined && action.y !== undefined) {
      const vw = Math.max(1, obs.viewport.width);
      const vh = Math.max(1, obs.viewport.height);
      return {
        x: action.normalized ? Math.round(action.x) : Math.round((action.x / vw) * 1000),
        y: action.normalized ? Math.round(action.y) : Math.round((action.y / vh) * 1000),
        clicking,
      };
    }
    return null;
  }

  private ensureSessionForDirectCommand(adapter: ComputerAdapterKind): ComputerSessionSnapshot {
    if (this.session) return this.session;
    const policy = this.getPolicy();
    const now = Date.now();
    this.session = {
      id: `cs-${now}-${Math.random().toString(36).slice(2, 6)}`,
      task: 'Direct command session',
      adapter,
      mode: policy.mode,
      phase: 'idle',
      statusMessage: 'Ready for commands',
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      finishedAt: null,
      actionCount: 0,
      retryCount: 0,
      maxActions: policy.maxActions,
      maxDurationSec: policy.maxDurationSec,
      lastError: null,
      finalSummary: '',
      extractedData: '',
      pendingApprovalId: null,
      pendingApprovalDescription: null,
      heldKeys: [...this.heldKeys],
      heldButtons: [...this.heldButtons],
      userInterrupted: false,
      lastCommand: null,
      activePlannerModel: null,
      activeDecisionModel: null,
      annotations: [],
      observation: this.lastObservation,
      steps: [],
      streamBuffer: '',
    };
    return this.session;
  }

  private queueApproval(action: ComputerActionRequest, description: string, tier: 'low' | 'medium' | 'high' | 'critical', expectedElement?: DetectedElement | null): string {
    const s = loadState();
    const id = `apr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    s.approvals.unshift({
      id,
      action_type: 'computer_action',
      tier,
      description,
      payload: {
        action,
        rawCommand: action.rawCommand || formatActionCommand(action),
        sessionId: this.session?.id || null,
        mode: this.getPolicy().mode,
        elementHandle: expectedElement?.handle || null,
      },
      created_at: Date.now() / 1000,
      status: 'pending',
    });
    saveState();
    this.pendingApprovalMeta = { approvalId: id, action, expectedElement };
    eventBus.publish('approval_requested', { id, action_type: 'computer_action', tier, description }, 'computer');
    return id;
  }

  async executeSingleAction(
    rawAction: unknown,
    opts?: {
      adapter?: ComputerAdapterKind;
      skipApproval?: boolean;
      inferenceMs?: number;
      observationMs?: number;
      transportMs?: number;
      epoch?: number;
      newTask?: boolean;
    },
  ): Promise<ComputerStepRecord> {
    const tStart = Date.now();
    const validated = validateComputerAction(rawAction);
    if (!validated.ok) {
      throw new Error(validated.error);
    }
    const action = validated.value;
    const policy = this.getPolicy();
    const adapter = this.pickAdapter(opts?.adapter || this.session?.adapter);
    const session = this.ensureSessionForDirectCommand(adapter);
    session.mode = policy.mode;

    if (opts?.epoch !== undefined && opts.epoch !== this.executionEpoch) {
      return this.recordStep(session, {
        phase: 'validate',
        status: 'skipped',
        mode: policy.mode,
        summary: 'Skipped stale action after operator redirect',
        action,
        durationMs: Date.now() - tStart,
      });
    }

    // 1. Observe before acting (skip heavy screenshot capture for direct non-visual OS commands)
    const tObs0 = Date.now();
    const isNonVisual = NON_VISUAL_OS_ACTIONS.has(action.action);
    const beforeObs: ScreenObservation =
      this.lastObservation ||
      (isNonVisual
        ? {
            id: `obs-light-${tObs0}`,
            ts: tObs0,
            source: adapter === 'windows_companion' ? 'windows_companion' : 'display_share',
            adapter,
            activeApp: { appName: 'Desktop', windowTitle: '' },
            viewport: { width: 1280, height: 720 },
            changedFromPrevious: false,
            loading: false,
            dialogs: [],
            errors: [],
            summary: 'Lightweight direct OS command context',
            frameHash: `light-${tObs0}`,
            visibleText: '',
            elements: [],
            redactedTypes: [],
            captureScope: policy.captureScope,
            excludedAppsApplied: policy.excludedApps,
          }
        : await this.observe({ adapter, includeScreenshot: true }));
    const observationMs = opts?.observationMs ?? (Date.now() - tObs0);

    // Resolve target UI element (#N handle, named label match, spatial coordinates, or focused caret)
    let expectedElement = resolveTargetElementFromObservation(action, beforeObs);
    if (!expectedElement && action.targetLabel) {
      const matched = resolveNamedTargetToElement(action.targetLabel, beforeObs);
      if (matched) {
        expectedElement = matched;
        if (action.elementIndex === undefined) {
          action.elementIndex = matched.index;
          if (action.action === 'click') action.action = 'click_element';
        }
      }
    }

    // 2. Safety validation (fail-closed)
    const tSafe0 = Date.now();
    const safety = evaluateComputerActionSafety({
      action,
      policy,
      currentUrl: beforeObs.url,
      activeApp: beforeObs.activeApp,
      targetElement: expectedElement,
    });
    const safetyMs = Date.now() - tSafe0;

    // Freefall+ extra hardened guards: obfuscated shell commands, unsafe URLs, and WhatsApp DM-vs-group
    const actionPayloadText = `${action.targetLabel || ''} ${action.text || ''} ${action.url || ''}`.trim();
    const shellHit = actionPayloadText ? classifyShellCommand(actionPayloadText) : null;
    if (shellHit?.level === 'block') {
      return this.recordStep(session, {
        phase: 'validate',
        status: 'blocked',
        mode: policy.mode,
        summary: `Blocked dangerous/obfuscated command (${shellHit.code}).`,
        action,
        safety: { ...safety, allowed: false, tier: 'critical', reason: `Blocked (${shellHit.code})`, blockedReason: shellHit.code, riskTags: [...safety.riskTags, shellHit.code] },
        execution: { ok: false, adapter, errorCode: shellHit.code, message: `Blocked (${shellHit.code})`, durationMs: Date.now() - tStart },
        durationMs: Date.now() - tStart,
      });
    }
    if (action.url || (action.text && /^[a-z]+:/i.test(action.text.trim()))) {
      const urlHit = classifyUrlSafety(action.url || action.text || '');
      if (urlHit?.level === 'block') {
        return this.recordStep(session, {
          phase: 'validate',
          status: 'blocked',
          mode: policy.mode,
          summary: `Blocked unsafe URL (${urlHit.code}).`,
          action,
          safety: { ...safety, allowed: false, tier: 'critical', reason: `Blocked (${urlHit.code})`, blockedReason: urlHit.code, riskTags: [...safety.riskTags, urlHit.code] },
          execution: { ok: false, adapter, errorCode: urlHit.code, message: `Blocked (${urlHit.code})`, durationMs: Date.now() - tStart },
          durationMs: Date.now() - tStart,
        });
      }
    }
    if (action.action === 'click_element' || action.action === 'click') {
      const groupErr = checkWhatsAppDmVsGroup(session.task || '', action.targetLabel || expectedElement?.name || '');
      if (groupErr) {
        return this.recordStep(session, {
          phase: 'validate',
          status: 'blocked',
          mode: policy.mode,
          summary: groupErr,
          action,
          safety: { ...safety, allowed: false, tier: 'critical', reason: groupErr, blockedReason: 'wrong_chat_group', riskTags: [...safety.riskTags, 'wrong_chat_group'] },
          execution: { ok: false, adapter, errorCode: 'wrong_chat_group', message: groupErr, durationMs: Date.now() - tStart },
          durationMs: Date.now() - tStart,
        });
      }
    }

    // Handle non-input meta commands directly
    if (action.action === 'task_add' && action.text) {
      const task = this.addTask(action.text);
      return this.recordStep(session, {
        phase: 'execute',
        status: 'ok',
        mode: policy.mode,
        summary: `Added task: ${task.description}`,
        action,
        safety,
        execution: { ok: true, adapter, message: `Created ${task.id}`, durationMs: Date.now() - tStart },
        durationMs: Date.now() - tStart,
      });
    }
    if (action.action === 'task_activate' && action.taskId) {
      const task = this.activateTask(action.taskId);
      return this.recordStep(session, {
        phase: 'execute',
        status: task ? 'ok' : 'error',
        mode: policy.mode,
        summary: task ? `Activated task ${task.id}` : `Task ${action.taskId} not found`,
        action,
        safety,
        durationMs: Date.now() - tStart,
      });
    }
    if (action.action === 'task_done' && action.taskId) {
      const task = this.completeTask(action.taskId);
      return this.recordStep(session, {
        phase: 'execute',
        status: task ? 'ok' : 'error',
        mode: policy.mode,
        summary: task ? `Completed task ${task.id}` : `Task ${action.taskId} not found`,
        action,
        safety,
        durationMs: Date.now() - tStart,
      });
    }
    if (action.action === 'say' || action.action === 'note') {
      const safeText = sanitizeScreenText(action.text || '').text;
      return this.recordStep(session, {
        phase: 'execute',
        status: 'ok',
        mode: policy.mode,
        summary: safeText,
        action,
        safety,
        execution: { ok: true, adapter, message: safeText, durationMs: Date.now() - tStart },
        durationMs: Date.now() - tStart,
      });
    }
    if (action.action === 'point') {
      const pointCursor = this.computeOverlayCursor(action, expectedElement, beforeObs);
      const pointStatus = shortenHudStatus(action.text || action.reasonSummary || 'Look here', 58);
      this.pushAnnotation({
        kind: 'circle',
        label: action.text || 'Click here',
        element: expectedElement,
        action,
        observation: beforeObs,
        statusMessage: pointStatus,
        cursor: pointCursor ? { ...pointCursor, clicking: false } : null,
      });
      return this.recordStep(session, {
        phase: 'execute',
        status: 'guided',
        mode: policy.mode,
        summary: `Pointed: ${action.text || action.reasonSummary}`,
        action,
        safety,
        execution: { ok: true, simulated: true, adapter, message: action.text || 'Pointed on overlay', durationMs: Date.now() - tStart },
        durationMs: Date.now() - tStart,
      });
    }
    if (action.action === 'done') {
      const lastActionStep = [...session.steps].reverse().find(
        (s) => s.action && !['done', 'say', 'note', 'point', 'observe', 'wait', 'list_windows', 'list_apps', 'search_files', 'system_info'].includes(s.action.action),
      );
      if (lastActionStep && (lastActionStep.status === 'error' || lastActionStep.verification?.verified === false)) {
        const denyMsg = `Not done yet: last action "${lastActionStep.summary}" was not confirmed by a fresh screen observation.`;
        session.statusMessage = denyMsg;
        return this.recordStep(session, {
          phase: 'verify',
          status: 'retried',
          mode: policy.mode,
          summary: denyMsg,
          action,
          safety,
          execution: { ok: false, adapter, message: denyMsg, durationMs: Date.now() - tStart },
          durationMs: Date.now() - tStart,
        });
      }
      const recentActs = session.steps
        .slice(0, 8)
        .reverse()
        .map((s) => ({
          action: s.action?.action,
          targetLabel: s.action?.targetLabel,
          rawCommand: s.action?.rawCommand,
          text: s.action?.text,
          key: s.action?.key,
          keys: s.action?.keys,
        }));
      const stateGuard = runDoneProofs({
        task: session.task || action.reasonSummary || '',
        observation: beforeObs,
        recentActions: recentActs,
      });
      if (!stateGuard.allowed) {
        session.statusMessage = stateGuard.reason;
        return this.recordStep(session, {
          phase: 'verify',
          status: 'retried',
          mode: policy.mode,
          summary: stateGuard.reason,
          action,
          safety,
          execution: {
            ok: false,
            adapter,
            errorCode: stateGuard.code,
            message: stateGuard.reason,
            durationMs: Date.now() - tStart,
          },
          durationMs: Date.now() - tStart,
        });
      }
      const resultsOnlyReason = checkResultsOnlyDone(
        session.task || action.reasonSummary || '',
        action.text || '',
      );
      if (resultsOnlyReason) {
        session.statusMessage = resultsOnlyReason;
        return this.recordStep(session, {
          phase: 'verify',
          status: 'retried',
          mode: policy.mode,
          summary: resultsOnlyReason,
          action,
          safety,
          execution: {
            ok: false,
            adapter,
            errorCode: 'results_only',
            message: resultsOnlyReason,
            durationMs: Date.now() - tStart,
          },
          durationMs: Date.now() - tStart,
        });
      }
      const failureReason = admitsFailureSummary(action.text || '');
      if (failureReason) {
        session.statusMessage = failureReason;
        return this.recordStep(session, {
          phase: 'verify',
          status: 'retried',
          mode: policy.mode,
          summary: failureReason,
          action,
          safety,
          execution: {
            ok: false,
            adapter,
            errorCode: 'admits_failure',
            message: failureReason,
            durationMs: Date.now() - tStart,
          },
          durationMs: Date.now() - tStart,
        });
      }
      const summary = sanitizeScreenText(action.text || 'Task completed').text;
      session.phase = 'completed';
      session.finalSummary = summary;
      session.statusMessage = summary;
      session.finishedAt = Date.now();
      windowsCompanionBridge.pushOverlayAnnotations([], '', {
        mode: policy.mode,
        speed: policy.executionSpeed,
      });
      return this.recordStep(session, {
        phase: 'completed',
        status: 'completed',
        mode: policy.mode,
        summary,
        action,
        safety,
        execution: { ok: true, adapter, message: summary, durationMs: Date.now() - tStart },
        durationMs: Date.now() - tStart,
      });
    }

    // 3. Enforce hard safety blocks
    if (!safety.allowed) {
      eventBus.publish('computer_action_blocked', { command: formatActionCommand(action), reason: safety.blockedReason || safety.reason }, 'computer');
      recordAction('computer', 'action_blocked', { command: formatActionCommand(action) }, safety.blockedReason || safety.reason);
      return this.recordStep(session, {
        phase: 'validate',
        status: 'blocked',
        mode: policy.mode,
        summary: safety.blockedReason || safety.reason,
        action,
        safety,
        durationMs: Date.now() - tStart,
      });
    }

    // 4. Approval Gate (fail-closed)
    if (safety.requiresApproval && !opts?.skipApproval) {
      const aprId = this.queueApproval(action, safety.reason, safety.tier, expectedElement);
      session.phase = 'awaiting_approval';
      session.pendingApprovalId = aprId;
      session.pendingApprovalDescription = safety.reason;
      session.statusMessage = `Awaiting approval: ${safety.reason}`;
      windowsCompanionBridge.pushOverlayAnnotations(
        [],
        shortenHudStatus(`APPROVAL NEEDED — ${action.reasonSummary || safety.reason}`, 58),
        { mode: policy.mode, speed: policy.executionSpeed },
      );
      return this.recordStep(session, {
        phase: 'awaiting_approval',
        status: 'awaiting_approval',
        mode: policy.mode,
        summary: safety.reason,
        action,
        safety,
        durationMs: Date.now() - tStart,
      });
    }

    // 5. Highlight intended target + push virtual overlay cursor & crisp status
    const overlayCursor = this.computeOverlayCursor(action, expectedElement, beforeObs);
    const shortStatus = shortenHudStatus(action.reasonSummary || action.rawCommand || formatActionCommand(action), 58);

    if (safety.simulateOnly) {
      this.pushAnnotation({
        kind: policy.mode === 'guide' ? 'circle' : 'highlight',
        label: action.rawCommand || formatActionCommand(action),
        element: expectedElement,
        action,
        observation: beforeObs,
        statusMessage: shortStatus,
        cursor: overlayCursor,
      });
    } else if (overlayCursor || shortStatus) {
      session.statusMessage = shortStatus;
      windowsCompanionBridge.pushOverlayAnnotations(
        expectedElement
          ? [
              {
                id: `cur-${Date.now()}`,
                kind: 'highlight',
                label: shortStatus,
                normalizedBox: expectedElement.normalizedBox,
                targetHandle: expectedElement.handle,
                mode: policy.mode,
              },
            ]
          : [],
        shortStatus,
        {
          mode: policy.mode,
          speed: policy.executionSpeed,
          cursor: overlayCursor,
        },
      );
      if (overlayCursor) {
        const glideMs = policy.executionSpeed === 'fast' ? 35 : policy.executionSpeed === 'slow' ? 140 : 80;
        await new Promise((r) => setTimeout(r, glideMs));
      }
    }

    if (opts?.epoch !== undefined && opts.epoch !== this.executionEpoch) {
      return this.recordStep(session, {
        phase: 'validate',
        status: 'skipped',
        mode: policy.mode,
        summary: 'Cancelled stale action before dispatch',
        action,
        safety,
        durationMs: Date.now() - tStart,
      });
    }

    // 6. Execute via chosen adapter
    const tDisp0 = Date.now();
    let execRes: ExecutionResult;
    if (adapter === 'windows_companion') {
      execRes = await windowsCompanionBridge.sendAction(
        action,
        safety.simulateOnly,
        policy.mode,
        policy.executionSpeed,
        opts?.newTask,
      );
    } else if (adapter === 'screen_observer') {
      execRes = {
        ok: true,
        simulated: true,
        adapter: 'screen_observer',
        message: 'Screen Observer is view-only; highlighted intended target on live preview.',
        durationMs: 0,
      };
    } else {
      execRes = await browserAdapter.execute(action, policy, {
        simulateOnly: safety.simulateOnly,
        expectedElement,
      });
    }
    const dispatchMs = Date.now() - tDisp0;

    if (execRes.data?.text && typeof execRes.data.text === 'string') {
      session.extractedData = execRes.data.text;
    } else if (execRes.data && (action.action === 'list_windows' || action.action === 'list_apps' || action.action === 'search_files' || action.action === 'system_info')) {
      session.extractedData = JSON.stringify(execRes.data, null, 2);
    }

    // Sync held keys/buttons
    const held = browserAdapter.getHeldState();
    this.heldKeys = held.keys;
    this.heldButtons = held.buttons;
    session.heldKeys = held.keys;
    session.heldButtons = held.buttons;

    // 7. Re-observe & verify (skip screenshot re-capture on read-only/non-visual metadata actions)
    const tResp0 = Date.now();
    const afterObs =
      safety.simulateOnly ||
      adapter === 'screen_observer' ||
      action.action === 'search_files' ||
      action.action === 'list_apps' ||
      action.action === 'list_windows' ||
      action.action === 'system_info' ||
      action.action === 'clipboard_read'
        ? beforeObs
        : await this.observe({ adapter, includeScreenshot: !isNonVisual }).catch(() => beforeObs);
    const appResponseMs = Date.now() - tResp0;

    const verification = verifyActionOutcome({
      action,
      before: beforeObs,
      after: afterObs,
      executionOk: execRes.ok,
      simulated: execRes.simulated,
    });
    const verifyMs = Math.max(0, Date.now() - tResp0 - appResponseMs);

    const totalMs = Date.now() - tStart;
    const planMs = opts?.inferenceMs ?? 0;
    const latency: LatencyBreakdown = {
      id: `lat-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      ts: Date.now(),
      command: action.rawCommand || formatActionCommand(action),
      observationMs,
      transportMs: opts?.transportMs ?? 0,
      inferenceMs: planMs,
      safetyMs,
      dispatchMs,
      appResponseMs,
      feedbackMs: Math.max(
        0,
        totalMs - (observationMs + (opts?.transportMs ?? 0) + planMs + safetyMs + dispatchMs + appResponseMs),
      ),
      totalMs,
      instant: Boolean(action.fromInstantCommand),
      hearMs: opts?.transportMs ?? 0,
      planMs,
      actMs: dispatchMs,
      settleMs: execRes.settleMs ?? appResponseMs,
      verifyMs,
    };
    console.info(
      `[EDITH-TIMING] ${latency.command} | hear=${latency.hearMs}ms plan=${latency.planMs}ms act=${latency.actMs}ms settle=${latency.settleMs}ms verify=${latency.verifyMs}ms total=${latency.totalMs}ms${latency.instant ? ' (INSTANT)' : ''}`,
    );
    this.recordLatency(latency);

    session.actionCount += 1;
    session.lastCommand = action;
    session.updatedAt = Date.now();
    session.statusMessage = execRes.message;

    recordAction(
      'computer',
      action.action,
      { cmd: action.rawCommand || formatActionCommand(action), mode: policy.mode, adapter },
      `${execRes.message} | verified=${verification.verified}`,
    );

    const stepSummary =
      !execRes.ok && !execRes.simulated
        ? `${execRes.message} — ${buildRecoveryHint({
            action: action.rawCommand || action.action,
            errorCode: execRes.errorCode,
            reason: execRes.message,
          })}`
        : execRes.message;

    return this.recordStep(session, {
      phase: 'verify',
      status: execRes.simulated
        ? policy.mode === 'guide'
          ? 'guided'
          : 'simulated'
        : execRes.ok
          ? 'ok'
          : 'error',
      mode: policy.mode,
      summary: stepSummary,
      action,
      safety,
      execution: execRes,
      verification,
      latency,
      observationId: afterObs.id,
      durationMs: totalMs,
    });
  }

  async runInstantOrCommand(input: string, adapter?: ComputerAdapterKind): Promise<{
    handled: boolean;
    instant: boolean;
    step?: ComputerStepRecord;
    reason?: string;
  }> {
    const parsed = tryParseInstantCommand(input, this.session?.lastCommand);
    if (!parsed) {
      return { handled: false, instant: false, reason: 'Command requires LLM planner reasoning.' };
    }
    const step = await this.executeSingleAction(parsed, { adapter, inferenceMs: 0, newTask: true });
    return { handled: true, instant: true, step };
  }

  async handleApprovedAction(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const actionPayload = payload.action;
    if (!actionPayload) return { ok: false, error: 'Missing computer action payload.' };
    const step = await this.executeSingleAction(actionPayload, { skipApproval: true, newTask: true });
    if (this.session) {
      this.session.pendingApprovalId = null;
      this.session.pendingApprovalDescription = null;
      if (!this.emergencyStopped && !this.pauseRequested) {
        this.session.phase = 'paused';
        this.session.statusMessage = `Approved action completed: ${step.summary}`;
      }
    }
    this.pendingApprovalMeta = null;
    return { ok: step.status !== 'error' && step.status !== 'blocked', step };
  }

  handleDeniedAction(approvalId: string): void {
    if (this.pendingApprovalMeta?.approvalId === approvalId || this.session?.pendingApprovalId === approvalId) {
      this.pendingApprovalMeta = null;
      if (this.session) {
        this.session.pendingApprovalId = null;
        this.session.pendingApprovalDescription = null;
        this.session.phase = 'paused';
        this.session.statusMessage = 'Operator denied action. Session paused safely.';
      }
    }
  }

  async startSession(opts: {
    task: string;
    adapter?: ComputerAdapterKind;
    mode?: ExecutionMode;
    startUrl?: string;
  }): Promise<ComputerSessionSnapshot> {
    if (this.loopRunning) {
      await this.emergencyStop('Replaced by new session');
    }

    const s = loadState();
    if (opts.mode) {
      s.computerPolicy.mode = opts.mode;
      s.computerPolicy.updatedAt = Date.now();
      saveState();
    }

    const policy = this.getPolicy();
    const adapter = this.pickAdapter(opts.adapter);
    const now = Date.now();

    this.emergencyStopped = false;
    this.pauseRequested = false;
    this.abortController = new AbortController();

    this.session = {
      id: `cs-${now}-${Math.random().toString(36).slice(2, 6)}`,
      task: opts.task.trim(),
      adapter,
      mode: policy.mode,
      phase: 'observe',
      statusMessage: 'Starting autonomous loop...',
      createdAt: now,
      updatedAt: now,
      startedAt: now,
      finishedAt: null,
      actionCount: 0,
      retryCount: 0,
      maxActions: policy.maxActions,
      maxDurationSec: policy.maxDurationSec,
      lastError: null,
      finalSummary: '',
      extractedData: '',
      pendingApprovalId: null,
      pendingApprovalDescription: null,
      heldKeys: [],
      heldButtons: [],
      userInterrupted: false,
      lastCommand: null,
      activePlannerModel: null,
      activeDecisionModel: null,
      annotations: [],
      observation: this.lastObservation,
      steps: [],
      streamBuffer: '',
    };

    eventBus.publish('computer_session_start', { sessionId: this.session.id, task: this.session.task, mode: policy.mode, adapter }, 'computer');

    // Optional initial URL navigation when explicitly requested and allowed
    if (opts.startUrl && adapter === 'browser') {
      await this.executeSingleAction({ action: 'open_url', url: opts.startUrl, reasonSummary: `Initial URL: ${opts.startUrl}` }, { adapter });
    }

    // Run autonomous streaming loop asynchronously
    void this.runLoop(this.abortController.signal);
    return this.session;
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    if (!this.session) return;
    this.loopRunning = true;
    const session = this.session;
    const deadline = Date.now() + session.maxDurationSec * 1000;

    try {
      while (!signal.aborted && !this.emergencyStopped && !this.pauseRequested) {
        if (session.actionCount >= session.maxActions) {
          session.phase = 'completed';
          session.statusMessage = `Reached max action cap (${session.maxActions}).`;
          session.finishedAt = Date.now();
          break;
        }
        if (Date.now() > deadline) {
          session.phase = 'stopped';
          session.statusMessage = `Reached session timeout (${session.maxDurationSec}s).`;
          session.finishedAt = Date.now();
          break;
        }

        // OBSERVE
        session.phase = 'observe';
        session.statusMessage = 'Observing screen & accessibility tree...';
        const obsT0 = Date.now();
        const obs = await this.observe({ adapter: session.adapter, includeScreenshot: true });
        const observationMs = Date.now() - obsT0;
        session.observation = obs;

        // UNDERSTAND & STREAM PLAN
        session.phase = 'plan';
        session.streamBuffer = '';
        session.statusMessage = 'Streaming next actions...';

        const relevantNotes = matchRelevantAppNotes(this.listAppNotes(), obs.activeApp);
        const activeTasks = this.listTasks().filter((t) => t.status !== 'done').slice(0, 6);
        const recentHistory = session.steps
          .slice(0, 8)
          .reverse()
          .map((st) => `[${st.status}] ${st.rawCommand || st.action?.action || st.phase}: ${st.summary}`);

        const parser = new StreamingCommandParser();
        let chainPromise: Promise<void> = Promise.resolve();
        let stopAfterTurn = false;
        let stopBatchForFailure = false;
        const infT0 = Date.now();
        let firstLineDispatchedAt: number | null = null;

        const dispatchParsed = (cmd: ComputerActionRequest) => {
          if (signal.aborted || this.emergencyStopped || this.pauseRequested || stopAfterTurn || stopBatchForFailure) return;
          if (firstLineDispatchedAt === null) firstLineDispatchedAt = Date.now();
          eventBus.publish('computer_stream_command', { sessionId: session.id, command: cmd.rawCommand || formatActionCommand(cmd) }, 'computer');

          // Serialize steps while still dispatching the very first complete command immediately on stream arrival.
          chainPromise = chainPromise.then(async () => {
            if (signal.aborted || this.emergencyStopped || this.pauseRequested || stopAfterTurn || stopBatchForFailure) return;
            const step = await this.executeSingleAction(cmd, {
              adapter: session.adapter,
              inferenceMs: firstLineDispatchedAt !== null ? firstLineDispatchedAt - infT0 : 0,
              observationMs,
              newTask: session.actionCount === 0,
            });
            if (cmd.action === 'done' || step.status === 'awaiting_approval' || step.status === 'blocked') {
              stopAfterTurn = true;
            } else if (step.status === 'error' || step.verification?.verified === false) {
              // Readback failed — drop the rest of the batch and replan from the fresh observation.
              stopBatchForFailure = true;
            }
          });
        };

        const streamRes = await streamPlanCommands({
          policy: this.getPolicy(),
          task: session.task,
          observation: obs,
          activeTasks,
          relevantNotes,
          recentHistory,
          signal,
          onToken: (delta) => {
            session.streamBuffer = (session.streamBuffer + delta).slice(-2000);
            const ready = parser.push(delta);
            for (const cmd of ready) dispatchParsed(cmd);
          },
        });

        session.activePlannerModel = `${streamRes.provider}:${streamRes.model}`;
        for (const cmd of parser.flush()) dispatchParsed(cmd);
        await chainPromise;

        const currentPhase: string = session.phase;
        if (currentPhase === 'completed' || currentPhase === 'awaiting_approval' || currentPhase === 'stopped') {
          break;
        }
        if (stopAfterTurn) break;

        // Fast decision check for completion when dry_run/guide completes a simulation turn
        if (this.getPolicy().mode === 'dry_run' || this.getPolicy().mode === 'guide') {
          session.phase = 'completed';
          session.statusMessage = `${this.getPolicy().mode === 'guide' ? 'Guide' : 'Dry-Run'} turn complete (${session.actionCount} simulated step${session.actionCount === 1 ? '' : 's'}).`;
          session.finishedAt = Date.now();
          break;
        }

        const stuckCheck = detectStuckActionLoop(session.steps, 2);
        if (stuckCheck.stuck) {
          session.phase = 'paused';
          session.statusMessage = stuckCheck.reason || 'Paused: repeated actions produced no screen progress.';
          windowsCompanionBridge.pushOverlayAnnotations([], shortenHudStatus(session.statusMessage, 58), {
            mode: this.getPolicy().mode,
            speed: this.getPolicy().executionSpeed,
          });
          eventBus.publish('computer_session_update', { sessionId: session.id, phase: 'paused', reason: session.statusMessage }, 'computer');
          break;
        }

        if (stopBatchForFailure) {
          // Force replan from fresh screen instead of claiming task completion.
          session.statusMessage = 'Previous step did not verify — replanning from fresh screen…';
          continue;
        }

        const freshDoneObs = await this.observe({ adapter: session.adapter, includeScreenshot: true }).catch(() => obs);
        const doneCheck = await evaluateFastDecision({
          policy: this.getPolicy(),
          kind: 'is_task_complete',
          context: `Task: ${session.task}\nRecent steps:\n${recentHistory.join('\n')}\nActive app: ${freshDoneObs.activeApp?.appName || ''}\nScreen URL: ${freshDoneObs.url || ''}\nTitle: ${freshDoneObs.title || ''}`,
        });
        session.activeDecisionModel = `${doneCheck.provider}:${doneCheck.model}`;
        if (doneCheck.answer && doneCheck.confidence >= 0.85) {
          const stateGuard = runDoneProofs({
            task: session.task,
            observation: freshDoneObs,
            recentActions: session.steps
              .slice(0, 8)
              .reverse()
              .map((s) => ({
                action: s.action?.action,
                targetLabel: s.action?.targetLabel,
                rawCommand: s.action?.rawCommand,
                text: s.action?.text,
                key: s.action?.key,
                keys: s.action?.keys,
              })),
          });
          if (!stateGuard.allowed) {
            session.statusMessage = stateGuard.reason;
            continue;
          }
          session.phase = 'completed';
          session.finalSummary = `Verified complete: ${doneCheck.reason}`;
          session.statusMessage = session.finalSummary;
          session.finishedAt = Date.now();
          break;
        }

        const speedDelay = resolveExecutionSpeedProfile(this.getPolicy().executionSpeed).stepDelayMs;
        await new Promise((r) => setTimeout(r, speedDelay));
      }
    } catch (err) {
      if (!signal.aborted && !this.emergencyStopped) {
        session.phase = 'failed';
        session.lastError = (err as Error).message || 'Loop error';
        session.statusMessage = session.lastError;
        session.finishedAt = Date.now();
      }
    } finally {
      this.loopRunning = false;
      eventBus.publish('computer_session_end', { sessionId: session.id, phase: session.phase, actionCount: session.actionCount }, 'computer');
    }
  }

  pauseSession(reason = 'Paused by operator'): void {
    this.pauseRequested = true;
    this.abortController?.abort();
    if (this.session) {
      this.session.phase = 'paused';
      this.session.statusMessage = reason;
      this.session.updatedAt = Date.now();
      eventBus.publish('computer_session_update', { sessionId: this.session.id, phase: 'paused', reason }, 'computer');
    }
  }

  notifyUserInterrupt(reason = 'User moved pointer / pressed key'): void {
    this.executionEpoch += 1;
    this.pauseRequested = true;
    this.abortController?.abort();
    windowsCompanionBridge.cancelPending(reason);
    const shortMsg = shortenHudStatus(`YIELDED — ${reason}`, 58);
    windowsCompanionBridge.pushOverlayAnnotations([], shortMsg, {
      mode: this.getPolicy().mode,
      speed: this.getPolicy().executionSpeed,
    });
    if (this.session) {
      this.session.userInterrupted = true;
      this.session.phase = 'paused';
      this.session.statusMessage = `Yielded control: ${reason}`;
      this.session.updatedAt = Date.now();
      eventBus.publish('computer_user_interrupt', { sessionId: this.session.id, reason }, 'computer');
    } else {
      eventBus.publish('computer_user_interrupt', { sessionId: null, reason }, 'computer');
    }
  }

  resumeSession(): void {
    if (!this.session || this.loopRunning) return;
    this.pauseRequested = false;
    this.emergencyStopped = false;
    this.session.userInterrupted = false;
    this.session.phase = 'observe';
    this.session.statusMessage = 'Resuming...';
    this.abortController = new AbortController();
    void this.runLoop(this.abortController.signal);
  }

  async emergencyStop(reason = 'Emergency Stop triggered'): Promise<{ released: string[] }> {
    this.executionEpoch += 1;
    this.emergencyStopped = true;
    this.pauseRequested = true;
    this.abortController?.abort();
    const released = await browserAdapter.releaseAllHeld();
    windowsCompanionBridge.clearAndReleaseAll();
    windowsCompanionBridge.pushOverlayAnnotations([], `STOPPED — ${reason}`, {
      mode: this.getPolicy().mode,
      speed: this.getPolicy().executionSpeed,
    });
    this.heldKeys = [];
    this.heldButtons = [];
    if (this.session) {
      this.session.heldKeys = [];
      this.session.heldButtons = [];
      this.session.phase = 'stopped';
      this.session.statusMessage = `STOPPED — ${reason}`;
      this.session.finishedAt = Date.now();
      this.session.updatedAt = Date.now();
    }
    eventBus.publish('computer_emergency_stop', { reason, released }, 'computer');
    recordAction('computer', 'emergency_stop', { reason }, `Released: ${released.join(', ') || 'none'}`);
    return { released };
  }

  private recordStep(
    session: ComputerSessionSnapshot,
    step: Omit<ComputerStepRecord, 'id' | 'index' | 'ts' | 'rawCommand'>,
  ): ComputerStepRecord {
    const rec: ComputerStepRecord = {
      id: `step-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      index: session.steps.length + 1,
      ts: Date.now(),
      rawCommand: step.action?.rawCommand || (step.action ? formatActionCommand(step.action) : undefined),
      ...step,
    };
    session.steps.unshift(rec);
    if (session.steps.length > 100) session.steps.length = 100;
    session.updatedAt = Date.now();
    eventBus.publish('computer_step', { sessionId: session.id, step: rec }, 'computer');
    return rec;
  }
}

export const computerEngine = new ComputerUseEngine();
