/**
 * Thread-safe in-memory Pub/Sub EventBus (TypeScript port of OpenUltron src/ultron/core/events.py).
 * Powers live SSE streaming to /logs and records telemetry, agent runs, workflows, skills, and channels.
 */

export type EventType =
  | 'inference_start'
  | 'inference_end'
  | 'tool_call_start'
  | 'tool_call_end'
  | 'memory_store'
  | 'memory_retrieve'
  | 'agent_turn_start'
  | 'agent_turn_end'
  | 'telemetry_record'
  | 'channel_message_received'
  | 'channel_message_sent'
  | 'security_scan'
  | 'security_alert'
  | 'workflow_start'
  | 'workflow_node_start'
  | 'workflow_node_end'
  | 'workflow_end'
  | 'skill_execute_start'
  | 'skill_execute_end'
  | 'connector_sync_start'
  | 'connector_sync_end'
  | 'approval_requested'
  | 'approval_resolved'
  | 'computer_session_start'
  | 'computer_session_update'
  | 'computer_session_end'
  | 'computer_step'
  | 'computer_action_blocked'
  | 'computer_stream_command'
  | 'computer_companion_status'
  | 'computer_emergency_stop'
  | 'computer_user_interrupt'
  | 'computer_annotation'
  | 'computer_live_connected'
  | 'computer_live_closed';

export interface BusEvent {
  id: string;
  type: EventType;
  ts: number;
  source: string;
  payload: Record<string, unknown>;
}

type EventListener = (event: BusEvent) => void;

const MAX_HISTORY = 250;

export class EdithEventBus {
  private history: BusEvent[] = [];
  private listeners = new Set<EventListener>();

  publish(type: EventType, payload: Record<string, unknown> = {}, source = 'edith'): BusEvent {
    const ev: BusEvent = {
      id: `evt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type,
      ts: Date.now(),
      source,
      payload,
    };
    this.history.unshift(ev);
    if (this.history.length > MAX_HISTORY) {
      this.history.length = MAX_HISTORY;
    }
    for (const listener of this.listeners) {
      try {
        listener(ev);
      } catch {
        // Isolate subscriber errors
      }
    }
    return ev;
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getRecent(limit = 100, typeFilter?: string): BusEvent[] {
    const items = typeFilter ? this.history.filter((e) => e.type === typeFilter) : this.history;
    return items.slice(0, Math.max(1, Math.min(MAX_HISTORY, limit)));
  }

  count(): number {
    return this.history.length;
  }

  clear(): void {
    this.history = [];
  }
}

export const eventBus = new EdithEventBus();

// Seed boot event
eventBus.publish('telemetry_record', {
  component: 'event_bus',
  message: 'OpenUltron-architecture EventBus initialized',
}, 'system');
