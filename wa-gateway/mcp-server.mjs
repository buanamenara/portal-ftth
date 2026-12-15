#!/usr/bin/env node
// Server MCP (Model Context Protocol, stdio JSON-RPC 2.0) terintegrasi dengan IRIS WA Gateway.
// Tanpa dependensi tambahan: memakai koneksi WhatsApp tunggal milik gateway.mjs lewat /api/mcp.
//
// Variabel lingkungan opsional (kalau kosong, otomatis membaca config.json lokal):
//   IRIS_GATEWAY_URL        : alamat gateway utama (bawaan http://127.0.0.1:8737)
//   IRIS_BACKUP_GATEWAY_URL : alamat gateway cadangan (dipakai otomatis bila gateway utama mati/listrik padam)
//   IRIS_MCP_TOKEN          : token Bearer (bawaan mcpToken atau secret dari config.json)
//   IRIS_DATA               : lokasi folder data berisi config.json
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DATA = process.env.IRIS_DATA ? path.resolve(process.env.IRIS_DATA)
  : (fs.existsSync(path.join(DIR, 'config.json')) ? DIR : path.join(DIR, '..', 'data'));

function loadLocalCfg() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8').replace(/^\uFEFF/, '')) || {}; } catch (e) { return {}; }
}

const TOOLS = [
  {
    name: 'iris_status',
    description: 'Cek status koneksi WhatsApp IRIS Gateway, peran Primary/Backup (aktif atau standby), usia detak server utama, jumlah grup, dan statistik pesan hari ini.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'wa_list_chats',
    description: 'Daftar grup WhatsApp dan kontak terbaru yang dikenal oleh IRIS WA Gateway beserta JID dan waktu aktivitas terakhir.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: 'Jumlah maksimal chat (1-100, bawaan 50)' },
        refresh: { type: 'boolean', description: 'Muat ulang daftar grup terbaru dari WhatsApp' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'wa_read_messages',
    description: 'Membaca pesan WhatsApp terbaru dari cache lokal IRIS Gateway (bisa difilter per grup/kontak atau waktu).',
    inputSchema: {
      type: 'object',
      properties: {
        chat: { type: 'string', description: 'Opsional: JID grup/kontak atau sebagian nama grup (mis. "Waspang" atau "Pontianak")' },
        limit: { type: 'integer', description: 'Jumlah pesan terakhir (1-100, bawaan 20)' },
        since: { type: 'string', description: 'Opsional: waktu ISO-8601 (hanya pesan setelah waktu ini)' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'wa_search_messages',
    description: 'Mencari pesan WhatsApp berdasarkan kata kunci, pengirim, atau nama grup pada cache pesan IRIS Gateway.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Kata kunci yang dicari (wajib)' },
        chat: { type: 'string', description: 'Opsional: filter nama grup atau JID' },
        sender: { type: 'string', description: 'Opsional: filter nama atau nomor pengirim' },
        limit: { type: 'integer', description: 'Jumlah maksimal hasil (1-100, bawaan 20)' }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'iris_ask',
    description: 'Menjalankan perintah baca bot IRIS (mis. "rekap", "progres lawahan", "stok", "mingguan", "bulanan", "ba <site>", "status", atau "iris <pertanyaan>") melalui Apps Script Portal Waspang.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Perintah IRIS tanpa tanda seru, mis. "rekap" atau "progres sungai kupang"' }
      },
      required: ['command'],
      additionalProperties: false
    }
  },
  {
    name: 'wa_send_message',
    description: 'Mengirim pesan WhatsApp lewat IRIS Gateway. Dimatikan secara bawaan demi keamanan anti prompt-injection (aktifkan dengan "mcpAllowSend": true di config.json).',
    inputSchema: {
      type: 'object',
      properties: {
        chat: { type: 'string', description: 'JID tujuan, nomor WA (628...), atau nama grup' },
        text: { type: 'string', description: 'Isi pesan teks (maks 4.000 karakter)' }
      },
      required: ['chat', 'text'],
      additionalProperties: false
    }
  }
];

const ACTION_MAP = {
  iris_status: 'status',
  wa_list_chats: 'list_chats',
  wa_read_messages: 'read_messages',
  wa_search_messages: 'search_messages',
  iris_ask: 'iris_cmd',
  wa_send_message: 'send_message'
};

async function callGateway(action, params) {
  const cfg = loadLocalCfg();
  const primaryUrl = String(process.env.IRIS_GATEWAY_URL || ('http://127.0.0.1:' + (Number(cfg.panelPort) || 8737))).replace(/\/+$/, '');
  const backupUrl = String(process.env.IRIS_BACKUP_GATEWAY_URL || cfg.backupGatewayUrl || '').replace(/\/+$/, '');
  const token = String(process.env.IRIS_MCP_TOKEN || cfg.mcpToken || cfg.secret || '').trim();
  if (!token || token.length < 16) {
    throw new Error('Token MCP belum tersedia (set IRIS_MCP_TOKEN atau pastikan secret di config.json >= 16 karakter).');
  }
  const urls = backupUrl && backupUrl !== primaryUrl ? [primaryUrl, backupUrl] : [primaryUrl];
  const timeoutMs = action === 'iris_cmd' ? 45000 : 20000;
  let lastErr = '';
  for (let i = 0; i < urls.length; i++) {
    const base = urls[i];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(base + '/api/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ action, params }),
        signal: ctrl.signal
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        // Error otentikasi atau validasi tidak perlu di-retry ke server lain
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          throw new Error(json.error || ('HTTP ' + res.status));
        }
        lastErr = base + ': ' + (json.error || ('HTTP ' + res.status));
        continue;
      }
      const roleLabel = (json.data && json.data.role) || (i === 0 ? (cfg.role || 'primary') : 'backup');
      return { gateway: roleLabel, url: base, data: json.data };
    } catch (e) {
      if (/Token MCP|dimatikan|diblokir|tidak dikenal|wajib diisi|mcpAllowedJids/i.test(String(e.message || ''))) throw e;
      lastErr = base + ': ' + (e.name === 'AbortError' ? 'timeout' : e.message);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('IRIS WA Gateway tidak dapat dijangkau (' + lastErr + '). Pastikan gateway.mjs sedang menyala.');
}

function writeMsg(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

async function handleRequest(msg) {
  const id = msg.id;
  const method = msg.method;
  if (!method) return;
  // Notifikasi tanpa id tidak perlu balasan
  if (id === undefined || id === null) return;
  try {
    if (method === 'initialize') {
      return writeMsg({
        jsonrpc: '2.0', id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'iris-wa-gateway-mcp', version: '1.0.0' }
        }
      });
    }
    if (method === 'ping') return writeMsg({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') return writeMsg({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    if (method === 'tools/call') {
      const name = msg.params && msg.params.name;
      const args = (msg.params && msg.params.arguments) || {};
      const action = ACTION_MAP[name];
      if (!action) {
        return writeMsg({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Tool tidak dikenal: ' + name } });
      }
      try {
        const out = await callGateway(action, args);
        return writeMsg({
          jsonrpc: '2.0', id,
          result: { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], isError: false }
        });
      } catch (err) {
        return writeMsg({
          jsonrpc: '2.0', id,
          result: { content: [{ type: 'text', text: 'Error: ' + err.message }], isError: true }
        });
      }
    }
    return writeMsg({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method tidak didukung: ' + method } });
  } catch (e) {
    return writeMsg({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e && e.message || e) } });
  }
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try { msg = JSON.parse(trimmed); } catch (e) { return; }
  handleRequest(msg);
});
