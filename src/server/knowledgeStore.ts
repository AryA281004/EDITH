/**
 * OpenUltron-style Connector Sync Engine, Ingestion Pipeline & Knowledge Store.
 * Persists sources and indexed text chunks in .edith-data/knowledge.json.
 */

import fs from 'fs';
import path from 'path';
import { isSafePublicUrl, stripHtmlToText } from '../lib/appsCatalog';
import { redactSecrets } from '../lib/edithSafety';
import {
  chunkDocumentText,
  searchKnowledgeChunks,
  type KnowledgeChunk,
  type KnowledgeHit,
  type KnowledgeSource,
} from '../lib/openUltronCore';
import { recordAction } from './db';
import { eventBus } from './eventBus';

interface KnowledgeDb {
  sources: KnowledgeSource[];
  chunks: KnowledgeChunk[];
}

const DATA_DIR = path.resolve(process.cwd(), '.edith-data');
const KNOWLEDGE_FILE = path.join(DATA_DIR, 'knowledge.json');

function createSeedKnowledge(): KnowledgeDb {
  const now = Date.now();
  const seedId = 'src-edith-core';
  const seedBody =
    'E.D.I.T.H. (Even Dead, I\'m The Hero) combines the OpenUltron multi-agent architecture with an interactive Neural Voice HUD (Orb Standby + Sentinel 3D Awaken Mode). ' +
    'Inference runs independently across NVIDIA NIM (Nemotron 3.5 Lightning / Bolt / SystemOne decision-8b), Google Gemini (Flash Lite / Hydrogen / 3.5 Transcribe STT / 3.8 TTS), or a configured Ollama gateway. ' +
    'Safety guardrails redact API keys, OTPs, and Luhn-valid cards before model inference, and high-risk actions pause in the Approval Bell. ' +
    'Connected channels include Slack Socket Mode (@EDITH / /edith) and Telegram Bot Channel, while the Data Sources Knowledge Store indexes notes, files, web pages, and GitHub repositories for instant retrieval.';

  const rawChunks = chunkDocumentText(seedBody);
  const chunks: KnowledgeChunk[] = rawChunks.map((text, idx) => ({
    id: `chk-${seedId}-${idx}`,
    sourceId: seedId,
    sourceName: 'E.D.I.T.H. Architecture Brief',
    index: idx,
    text,
    tokens: Math.ceil(text.length / 4),
    createdAt: now,
  }));

  return {
    sources: [
      {
        id: seedId,
        name: 'E.D.I.T.H. Architecture Brief',
        kind: 'note',
        locator: 'builtin://architecture-brief',
        status: 'synced',
        itemsSynced: 1,
        chunkCount: chunks.length,
        cursor: `rev-${now}`,
        lastSyncAt: now,
        createdAt: now,
      },
    ],
    chunks,
  };
}

let cachedKnowledge: KnowledgeDb | null = null;

function loadKnowledge(): KnowledgeDb {
  if (cachedKnowledge) return cachedKnowledge;
  try {
    if (fs.existsSync(KNOWLEDGE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(KNOWLEDGE_FILE, 'utf-8')) as Partial<KnowledgeDb>;
      if (Array.isArray(parsed.sources) && Array.isArray(parsed.chunks)) {
        cachedKnowledge = { sources: parsed.sources, chunks: parsed.chunks };
        return cachedKnowledge;
      }
    }
  } catch {
    // Recreate seed store if unreadable
  }
  cachedKnowledge = createSeedKnowledge();
  saveKnowledge();
  return cachedKnowledge;
}

function saveKnowledge(): void {
  if (!cachedKnowledge) return;
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(KNOWLEDGE_FILE, JSON.stringify(cachedKnowledge, null, 2), 'utf-8');
  } catch {
    // Non-fatal in read-only env
  }
}

export function getKnowledgeOverview(): {
  sources: KnowledgeSource[];
  stats: {
    sourceCount: number;
    chunkCount: number;
    totalTokens: number;
    syncedCount: number;
  };
  recentChunks: KnowledgeChunk[];
} {
  const db = loadKnowledge();
  const totalTokens = db.chunks.reduce((acc, c) => acc + c.tokens, 0);
  return {
    sources: db.sources,
    stats: {
      sourceCount: db.sources.length,
      chunkCount: db.chunks.length,
      totalTokens,
      syncedCount: db.sources.filter((s) => s.status === 'synced').length,
    },
    recentChunks: db.chunks.slice(0, 30),
  };
}

export function ingestContentIntoSource(opts: {
  sourceId?: string;
  name: string;
  kind: KnowledgeSource['kind'];
  locator: string;
  content: string;
}): { source: KnowledgeSource; chunksAdded: number } {
  const db = loadKnowledge();
  const now = Date.now();
  const safeName = redactSecrets(opts.name).redacted.trim() || 'Untitled Source';
  const safeContent = redactSecrets(opts.content).redacted.trim();
  if (!safeContent) {
    throw new Error('Cannot index empty document content.');
  }

  const pieces = chunkDocumentText(safeContent);
  const sourceId = opts.sourceId || `src-${now}-${Math.random().toString(36).slice(2, 6)}`;

  // Replace existing chunks if re-syncing this sourceId
  db.chunks = db.chunks.filter((c) => c.sourceId !== sourceId);
  const newChunks: KnowledgeChunk[] = pieces.map((text, index) => ({
    id: `chk-${sourceId}-${index}-${Math.random().toString(36).slice(2, 5)}`,
    sourceId,
    sourceName: safeName,
    index,
    text,
    tokens: Math.ceil(text.length / 4),
    createdAt: now,
  }));
  db.chunks.unshift(...newChunks);
  if (db.chunks.length > 2000) db.chunks.length = 2000;

  let source = db.sources.find((s) => s.id === sourceId);
  if (source) {
    source.name = safeName;
    source.locator = opts.locator;
    source.status = 'synced';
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
      status: 'synced',
      itemsSynced: 1,
      chunkCount: newChunks.length,
      cursor: `sync-${now}`,
      lastSyncAt: now,
      createdAt: now,
    };
    db.sources.unshift(source);
  }

  saveKnowledge();
  eventBus.publish('memory_store', {
    sourceId: source.id,
    name: source.name,
    kind: source.kind,
    chunks: newChunks.length,
  }, 'knowledge_store');
  recordAction('knowledge', 'ingest_knowledge', { name: source.name, kind: source.kind }, `Indexed ${newChunks.length} chunks from "${source.name}"`);
  return { source, chunksAdded: newChunks.length };
}

async function fetchRemoteTextForConnector(kind: KnowledgeSource['kind'], locator: string): Promise<string> {
  if (kind === 'github_repo') {
    const slug = locator.replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '').trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) {
      throw new Error('GitHub repository must be in owner/repo format.');
    }
    const headers = { 'User-Agent': 'EDITH-Connector/1.0', Accept: 'application/vnd.github+json' };
    const [metaRes, readmeRes] = await Promise.all([
      fetch(`https://api.github.com/repos/${slug}`, { headers, signal: AbortSignal.timeout(7000) }),
      fetch(`https://api.github.com/repos/${slug}/readme`, {
        headers: { ...headers, Accept: 'application/vnd.github.raw+json' },
        signal: AbortSignal.timeout(7000),
      }),
    ]);
    const meta = metaRes.ok ? ((await metaRes.json()) as Record<string, unknown>) : {};
    const readme = readmeRes.ok ? await readmeRes.text() : '';
    const summary = [
      `Repository: ${slug}`,
      meta.description ? `Description: ${String(meta.description)}` : '',
      meta.language ? `Language: ${String(meta.language)}` : '',
      typeof meta.stargazers_count === 'number' ? `Stars: ${meta.stargazers_count}` : '',
      readme ? `\n${readme.slice(0, 12000)}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    if (!summary.trim()) throw new Error(`Unable to fetch GitHub repository ${slug}`);
    return summary;
  }

  const urlCheck = isSafePublicUrl(locator);
  if (!urlCheck.valid || !urlCheck.normalized) {
    throw new Error(urlCheck.reason || 'Invalid or private URL blocked by SSRF guard');
  }

  const res = await fetch(urlCheck.normalized, {
    headers: { 'User-Agent': 'EDITH-SyncEngine/1.0' },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${urlCheck.normalized}`);
  }
  const raw = await res.text();
  if (kind === 'rss_feed') {
    const titles = Array.from(raw.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi))
      .map((m) => stripHtmlToText(m[1], 240))
      .filter(Boolean)
      .slice(0, 20);
    const descs = Array.from(raw.matchAll(/<description[^>]*>([\s\S]*?)<\/description>/gi))
      .map((m) => stripHtmlToText(m[1], 320))
      .filter(Boolean)
      .slice(0, 20);
    const combined = titles.map((t, i) => `• ${t}${descs[i] ? ` — ${descs[i]}` : ''}`).join('\n');
    return combined || stripHtmlToText(raw, 12000);
  }
  return stripHtmlToText(raw, 14000);
}

export async function addAndSyncConnector(opts: {
  name: string;
  kind: KnowledgeSource['kind'];
  locator?: string;
  content?: string;
}): Promise<{ source: KnowledgeSource; chunksAdded: number }> {
  const kind = opts.kind;
  const cleanName = redactSecrets(String(opts.name || '')).redacted.trim();
  const locator = String(opts.locator || '').trim();

  if (kind === 'note' || kind === 'file') {
    const text = String(opts.content || '').trim();
    if (!text) throw new Error('Text or file content is required.');
    return ingestContentIntoSource({
      name: cleanName || (kind === 'file' ? locator || 'Uploaded File' : 'Operator Note'),
      kind,
      locator: locator || `${kind}://${Date.now()}`,
      content: text,
    });
  }

  if (!locator) throw new Error('URL or repository slug is required.');
  eventBus.publish('connector_sync_start', { kind, locator, name: cleanName }, 'sync_engine');
  try {
    const fetched = await fetchRemoteTextForConnector(kind, locator);
    const result = ingestContentIntoSource({
      name: cleanName || locator,
      kind,
      locator,
      content: fetched,
    });
    eventBus.publish('connector_sync_end', {
      sourceId: result.source.id,
      chunks: result.chunksAdded,
      status: 'synced',
    }, 'sync_engine');
    return result;
  } catch (err) {
    eventBus.publish('connector_sync_end', {
      kind,
      locator,
      status: 'error',
      error: (err as Error).message,
    }, 'sync_engine');
    throw err;
  }
}

export async function syncExistingConnector(sourceId: string): Promise<{ source: KnowledgeSource; chunksAdded: number }> {
  const db = loadKnowledge();
  const existing = db.sources.find((s) => s.id === sourceId);
  if (!existing) throw new Error('Data source not found');

  if (existing.kind === 'note' || existing.kind === 'file') {
    const existingText = db.chunks
      .filter((c) => c.sourceId === existing.id)
      .sort((a, b) => a.index - b.index)
      .map((c) => c.text)
      .join('\n\n');
    if (!existingText) throw new Error('No stored content to re-index for this source.');
    return ingestContentIntoSource({
      sourceId: existing.id,
      name: existing.name,
      kind: existing.kind,
      locator: existing.locator,
      content: existingText,
    });
  }

  existing.status = 'syncing';
  saveKnowledge();
  eventBus.publish('connector_sync_start', { sourceId: existing.id, kind: existing.kind, locator: existing.locator }, 'sync_engine');

  try {
    const text = await fetchRemoteTextForConnector(existing.kind, existing.locator);
    const res = ingestContentIntoSource({
      sourceId: existing.id,
      name: existing.name,
      kind: existing.kind,
      locator: existing.locator,
      content: text,
    });
    eventBus.publish('connector_sync_end', { sourceId: existing.id, chunks: res.chunksAdded, status: 'synced' }, 'sync_engine');
    return res;
  } catch (err) {
    existing.status = 'error';
    existing.lastError = (err as Error).message;
    saveKnowledge();
    eventBus.publish('connector_sync_end', { sourceId: existing.id, status: 'error', error: existing.lastError }, 'sync_engine');
    throw err;
  }
}

export function deleteKnowledgeSource(sourceId: string): boolean {
  const db = loadKnowledge();
  const before = db.sources.length;
  db.sources = db.sources.filter((s) => s.id !== sourceId);
  db.chunks = db.chunks.filter((c) => c.sourceId !== sourceId);
  if (db.sources.length === before) return false;
  saveKnowledge();
  recordAction('knowledge', 'delete_source', { sourceId }, `Removed knowledge source ${sourceId}`);
  return true;
}

export function searchKnowledge(query: string, topK = 5): KnowledgeHit[] {
  const db = loadKnowledge();
  const hits = searchKnowledgeChunks(db.chunks, query, topK);
  eventBus.publish('memory_retrieve', {
    query: redactSecrets(query).redacted.slice(0, 120),
    hits: hits.length,
  }, 'knowledge_store');
  return hits;
}
