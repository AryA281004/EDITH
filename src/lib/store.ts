import { create } from 'zustand';
import type { ProviderPreference } from './providers';

export type ThemeMode = 'light' | 'dark' | 'system';

export interface ToolCallInfo {
  name: string;
  phase: 'start' | 'end';
  result?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  ts: number;
  model?: string;
  latencyMs?: number;
  toolCalls?: ToolCallInfo[];
  imageUrl?: string;
}

export interface Conversation {
  id: string;
  title: string;
  model: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
}

export interface WorkspaceSettings {
  theme: ThemeMode;
  timezone: string;
  voiceAutoplay: boolean;
  deepResearch: boolean;
}

const CONVS_KEY = 'edith.conversations';
const SETTINGS_KEY = 'edith.workspace_settings';
const MODEL_KEY = 'edith.selected_model';
const PROVIDER_KEY = 'edith.preferred_provider';

function loadSelectedModel(): string {
  try {
    return localStorage.getItem(MODEL_KEY) || 'auto';
  } catch {
    return 'auto';
  }
}

function loadPreferredProvider(): ProviderPreference {
  try {
    const raw = localStorage.getItem(PROVIDER_KEY);
    if (raw === 'nvidia' || raw === 'gemini' || raw === 'auto') return raw;
  } catch {
    // ignore
  }
  return 'auto';
}

function loadConversations(): Conversation[] {
  try {
    const raw = localStorage.getItem(CONVS_KEY);
    if (raw) return JSON.parse(raw) as Conversation[];
  } catch {
    // ignore
  }
  const initial: Conversation = {
    id: 'conv-initial',
    title: 'E.D.I.T.H. Briefing',
    model: 'auto',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    messages: [],
  };
  return [initial];
}

function defaultWorkspaceSettings(): WorkspaceSettings {
  return {
    theme: 'dark',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    voiceAutoplay: false,
    deepResearch: false,
  };
}

function loadWorkspaceSettings(): WorkspaceSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) return { ...defaultWorkspaceSettings(), ...JSON.parse(raw) };
  } catch {
    // ignore
  }
  return defaultWorkspaceSettings();
}

interface AppState {
  conversations: Conversation[];
  activeId: string;
  selectedModel: string;
  preferredProvider: ProviderPreference;
  sidebarOpen: boolean;
  commandPaletteOpen: boolean;
  settings: WorkspaceSettings;
  isStreaming: boolean;
  streamContent: string;
  streamToolCalls: ToolCallInfo[];
  pendingApprovalsCount: number;

  setSelectedModel: (model: string) => void;
  setPreferredProvider: (provider: ProviderPreference) => void;
  toggleSidebar: () => void;
  setCommandPaletteOpen: (open: boolean) => void;
  updateSettings: (patch: Partial<WorkspaceSettings>) => void;
  setPendingApprovalsCount: (n: number) => void;

  createConversation: (model?: string) => string;
  selectConversation: (id: string) => void;
  deleteConversation: (id: string) => void;
  appendMessage: (convId: string, msg: ChatMessage) => void;
  setStreaming: (streaming: boolean, content?: string, toolCalls?: ToolCallInfo[]) => void;
}

const initialConvs = loadConversations();

export const useAppStore = create<AppState>((set, get) => ({
  conversations: initialConvs,
  activeId: initialConvs[0]?.id || 'conv-initial',
  selectedModel: loadSelectedModel(),
  preferredProvider: loadPreferredProvider(),
  sidebarOpen: true,
  commandPaletteOpen: false,
  settings: loadWorkspaceSettings(),
  isStreaming: false,
  streamContent: '',
  streamToolCalls: [],
  pendingApprovalsCount: 0,

  setSelectedModel: (model) => {
    try {
      localStorage.setItem(MODEL_KEY, model);
    } catch {
      // ignore
    }
    set({ selectedModel: model });
  },

  setPreferredProvider: (provider) => {
    try {
      localStorage.setItem(PROVIDER_KEY, provider);
    } catch {
      // ignore
    }
    set({ preferredProvider: provider });
  },

  toggleSidebar: () => set((s) => ({ sidebarOpen: !s.sidebarOpen })),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  setPendingApprovalsCount: (n) => set({ pendingApprovalsCount: n }),

  updateSettings: (patch) =>
    set((s) => {
      const next = { ...s.settings, ...patch };
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return { settings: next };
    }),

  createConversation: (model) => {
    const id = `conv-${Date.now()}`;
    const conv: Conversation = {
      id,
      title: 'New Briefing',
      model: model || get().selectedModel,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
    };
    set((s) => {
      const next = [conv, ...s.conversations];
      localStorage.setItem(CONVS_KEY, JSON.stringify(next.slice(0, 40)));
      return { conversations: next, activeId: id };
    });
    return id;
  },

  selectConversation: (id) => set({ activeId: id }),

  deleteConversation: (id) =>
    set((s) => {
      const remaining = s.conversations.filter((c) => c.id !== id);
      const next = remaining.length
        ? remaining
        : [
            {
              id: `conv-${Date.now()}`,
              title: 'New Briefing',
              model: s.selectedModel,
              createdAt: Date.now(),
              updatedAt: Date.now(),
              messages: [],
            },
          ];
      localStorage.setItem(CONVS_KEY, JSON.stringify(next));
      return {
        conversations: next,
        activeId: s.activeId === id ? next[0].id : s.activeId,
      };
    }),

  appendMessage: (convId, msg) =>
    set((s) => {
      const next = s.conversations.map((c) => {
        if (c.id !== convId) return c;
        const messages = [...c.messages, msg];
        const title =
          c.messages.length === 0 && msg.role === 'user'
            ? msg.content.slice(0, 42) + (msg.content.length > 42 ? '…' : '')
            : c.title;
        return { ...c, title, updatedAt: Date.now(), messages };
      });
      try {
        localStorage.setItem(CONVS_KEY, JSON.stringify(next.slice(0, 40)));
      } catch {
        // ignore
      }
      return { conversations: next };
    }),

  setStreaming: (isStreaming, content = '', toolCalls = []) =>
    set({ isStreaming, streamContent: content, streamToolCalls: toolCalls }),
}));
