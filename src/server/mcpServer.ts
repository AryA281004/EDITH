/**
 * Optional Loopback-Bound MCP (Model Context Protocol) JSON-RPC 2.0 Server.
 *
 * Exposes E.D.I.T.H. Computer Use capabilities to local MCP clients while routing
 * EVERY action through the exact same safety engine, privacy consent, and Approval Bell.
 *
 * Security:
 * - Strict loopback check (127.0.0.1 / ::1) unless explicitly overridden.
 * - Requires Bearer token matching EDITH_MCP_TOKEN when set.
 * - NEVER bypasses Dry-Run/Guide/Approval gates or exposes secrets.
 */

import crypto from 'crypto';
import type { ExecutionMode } from '../lib/computerUse';
import { windowsCompanionBridge } from './computerAdapters';
import { computerEngine } from './computerEngine';
import { loadState, saveState } from './db';

export const MCP_TOOLS = [
  {
    name: 'observe_screen',
    description: 'Observe the current browser/desktop screen and return detected #N interactive elements.',
    inputSchema: { type: 'object', properties: { includeScreenshot: { type: 'boolean' } } },
  },
  {
    name: 'inspect_active_app',
    description: 'Return active application, window title, viewport, and Windows companion attachment status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'create_task',
    description: 'Create a tracked subtask in E.D.I.T.H. Computer Use task memory.',
    inputSchema: {
      type: 'object',
      properties: { description: { type: 'string' } },
      required: ['description'],
    },
  },
  {
    name: 'get_task_status',
    description: 'Return active session state and tracked task list.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'send_command',
    description: 'Execute a single typed Freefall command (e.g. "click #1", "scroll down") through the safety engine.',
    inputSchema: {
      type: 'object',
      properties: { command: { type: 'string' } },
      required: ['command'],
    },
  },
  {
    name: 'set_mode',
    description: 'Set execution mode (dry_run, background, drive, guide).',
    inputSchema: {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['dry_run', 'background', 'drive', 'guide'] } },
      required: ['mode'],
    },
  },
  {
    name: 'emergency_stop',
    description: 'Immediately abort active session and release all held keys/buttons.',
    inputSchema: {
      type: 'object',
      properties: { reason: { type: 'string' } },
    },
  },
  {
    name: 'get_action_history',
    description: 'Return recent computer-use action history and latency entries.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'number' } },
    },
  },
];

export function isLoopbackAddress(addr?: string): boolean {
  if (!addr) return false;
  const clean = addr.trim().toLowerCase();
  return clean === '127.0.0.1' || clean === '::1' || clean === '::ffff:127.0.0.1' || clean === 'localhost';
}

export function verifyMcpAuth(authHeader?: string, remoteAddr?: string): { ok: boolean; status: number; error?: string } {
  const token = process.env.EDITH_MCP_TOKEN?.trim();
  const allowRemote = process.env.EDITH_MCP_ALLOW_REMOTE === 'true';

  if (!allowRemote && !isLoopbackAddress(remoteAddr)) {
    return { ok: false, status: 403, error: 'MCP server is restricted to loopback (127.0.0.1) connections.' };
  }

  if (token) {
    const match = /^Bearer\s+(.+)$/i.exec((authHeader || '').trim());
    if (!match) return { ok: false, status: 401, error: 'Missing Bearer token for MCP access.' };
    const provided = Buffer.from(match[1]);
    const expected = Buffer.from(token);
    if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
      return { ok: false, status: 401, error: 'Invalid MCP Bearer token.' };
    }
  }
  return { ok: true, status: 200 };
}

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export async function handleMcpJsonRpc(req: JsonRpcRequest): Promise<Record<string, unknown>> {
  const id = req.id ?? null;
  const method = String(req.method || '');

  try {
    if (method === 'initialize') {
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          serverInfo: { name: 'edith-computer-use-mcp', version: '1.0.0' },
          capabilities: { tools: {} },
        },
      };
    }

    if (method === 'tools/list') {
      return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
    }

    if (method === 'tools/call') {
      const params = req.params || {};
      const toolName = String(params.name || '');
      const args = (params.arguments && typeof params.arguments === 'object' ? params.arguments : {}) as Record<string, unknown>;

      let data: unknown;
      switch (toolName) {
        case 'observe_screen': {
          const obs = await computerEngine.observe({ includeScreenshot: Boolean(args.includeScreenshot) });
          data = {
            id: obs.id,
            activeApp: obs.activeApp,
            url: obs.url,
            title: obs.title,
            viewport: obs.viewport,
            elements: obs.elements.slice(0, 40).map((e) => ({ handle: e.handle, role: e.role, label: e.label, box: e.box, enabled: e.enabled })),
          };
          break;
        }
        case 'inspect_active_app': {
          const obs = computerEngine.getLastObservation();
          data = {
            activeApp: obs?.activeApp || null,
            windowsCompanion: windowsCompanionBridge.getStatus(),
            mode: computerEngine.getPolicy().mode,
          };
          break;
        }
        case 'create_task': {
          const desc = String(args.description || '').trim();
          if (!desc) throw new Error('description is required');
          data = computerEngine.addTask(desc);
          break;
        }
        case 'get_task_status': {
          const session = computerEngine.getSession();
          data = {
            session: session ? { id: session.id, phase: session.phase, mode: session.mode, actionCount: session.actionCount, statusMessage: session.statusMessage } : null,
            tasks: computerEngine.listTasks().slice(0, 20),
          };
          break;
        }
        case 'send_command': {
          const cmd = String(args.command || '').trim();
          if (!cmd) throw new Error('command is required');
          const res = await computerEngine.runInstantOrCommand(cmd);
          if (!res.handled) throw new Error(res.reason || 'Unrecognized command syntax');
          data = res.step;
          break;
        }
        case 'set_mode': {
          const mode = String(args.mode || '') as ExecutionMode;
          if (!['dry_run', 'background', 'drive', 'guide'].includes(mode)) {
            throw new Error('mode must be one of dry_run, background, drive, guide');
          }
          const s = loadState();
          s.computerPolicy.mode = mode;
          s.computerPolicy.updatedAt = Date.now();
          saveState();
          data = { mode };
          break;
        }
        case 'emergency_stop': {
          data = await computerEngine.emergencyStop(String(args.reason || 'MCP emergency stop'));
          break;
        }
        case 'get_action_history': {
          const limit = Math.min(50, Math.max(1, Number(args.limit ?? 15)));
          const s = loadState();
          data = {
            actions: s.actions.filter((a) => a.channel === 'computer').slice(0, limit),
            latencies: computerEngine.getLatencies(limit),
          };
          break;
        }
        default:
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Unknown MCP tool: ${toolName}` },
          };
      }

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          structuredContent: data,
        },
      };
    }

    return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
  } catch (err) {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: (err as Error).message || 'MCP execution error' },
    };
  }
}
