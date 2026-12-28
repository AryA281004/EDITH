#!/usr/bin/env node
/**
 * Optional standalone stdio <-> HTTP bridge for MCP clients (Claude Desktop, Cursor, etc.).
 * Connects strictly to loopback http://127.0.0.1:3000/api/computer/mcp using EDITH_MCP_TOKEN.
 */
import readline from 'node:readline';

const MCP_URL = process.env.EDITH_MCP_URL || 'http://127.0.0.1:3000/api/computer/mcp';
const TOKEN = process.env.EDITH_MCP_TOKEN || '';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed) as Record<string, unknown>;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
    const res = await fetch(MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(req),
    });
    const out = await res.text();
    process.stdout.write(`${out}\n`);
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: (err as Error).message } })}\n`,
    );
  }
});
