// Gateway WhatsApp Portal Waspang untuk laptop yang menyala 24 jam.
// Laptop menautkan nomor WA laporan sebagai "perangkat tertaut" (seperti WhatsApp Web), lalu setiap beberapa detik
// mengambil antrean laporan dari Apps Script Waspang (WA_PULL), mengirimnya ke grup, dan melapor balik (WA_DONE).
// Laptop yang menghubungi Apps Script, bukan sebaliknya: tidak perlu IP publik, port terbuka, atau tunnel.
// Bot perintah pendek: pesan di grup yang diawali "!" dan chat pribadi ke nomor ini diteruskan ke Apps Script (WA_CMD);
// Apps Script yang memutuskan perlu dijawab atau tidak (nomor pemilik di Script Property WA_OWNER), laptop mengirim jawabannya.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import dns from 'node:dns';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
// Utamakan IPv4 untuk mencegah fetch failed / WA putus 408 pada jaringan seluler/Termux dengan IPv6 bermasalah.
try { dns.setDefaultResultOrder('ipv4first'); } catch (e) {}
// Cegah libsignal mencetak kunci privat/rootKey sesi Signal (Closing session: SessionEntry) ke gateway.log.
const _origConsoleLog = console.log.bind(console);
const _origConsoleInfo = console.info.bind(console);
function _isSignalKeyNoise(args) {
  if (!args || !args.length) return false;
  const first = typeof args[0] === 'string' ? args[0] : '';
  if (/^(?:Closing|Opening|Removing|Migrating)\s+session/i.test(first)) return true;
  if (args.length > 1 && args[1] && typeof args[1] === 'object' && ('_chains' in args[1] || 'registrationId' in args[1] || 'currentRatchet' in args[1])) return true;
  return false;
}
console.log = (...a) => { if (!_isSignalKeyNoise(a)) _origConsoleLog(...a); };
console.info = (...a) => { if (!_isSignalKeyNoise(a)) _origConsoleInfo(...a); };
import makeWASocket, { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, Browsers, downloadMediaMessage, decryptPollVote, jidNormalizedUser } from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import { readXlsx } from './xlsx-mini.mjs';
import { startPanel, panel } from './panel.mjs';

const DIR = path.dirname(fileURLToPath(import.meta.url));
// Data (config.json, auth, state.json) di folder terpisah supaya program bisa diganti tanpa menyentuh tautan WA.
// Paket portable: IRIS_DATA = ..\data. Cara lama (config.json di folder program) tetap jalan.
const DATA = process.env.IRIS_DATA ? path.resolve(process.env.IRIS_DATA)
  : (fs.existsSync(path.join(DIR, 'config.json')) ? DIR : path.join(DIR, '..', 'data'));
fs.mkdirSync(DATA, { recursive: true });
const CFG_FILE = path.join(DATA, 'config.json');
let CFG = {};
try { CFG = JSON.parse(fs.readFileSync(CFG_FILE, 'utf8').replace(/^\uFEFF/, '')); } catch (e) {}
const POLL_MS = Math.max(5, Number(CFG.pollSeconds) || 15) * 1000;
const log = (...a) => { console.log(new Date().toLocaleString('id-ID'), '-', ...a); };
const FAKE = process.env.IRIS_FAKE_WA === '1';   // uji tampilan tanpa WhatsApp (tidak mengirim apa pun)

let sock = null, ready = false, groupJid = null, activeSince = Date.now();
const configured = !!(CFG.url && CFG.secret && CFG.group);
const ROLE = String(process.env.IRIS_ROLE || CFG.role || 'primary').toLowerCase() === 'backup' ? 'backup' : 'primary';
const INSTANCE = String(process.env.IRIS_INSTANCE || CFG.instance || os.hostname() || ROLE).replace(/[^\w.-]/g, '').slice(0, 32) || ROLE;
const FAILOVER_SEC = Math.max(30, Math.min(600, Number(process.env.IRIS_FAILOVER_TIMEOUT || CFG.failoverTimeout) || 180));
let isActiveRole = ROLE !== 'backup';   // primary langsung aktif; backup diam di mode standby sampai primary offline > FAILOVER_SEC
let primaryAgeSec = null;
let peerInfo = { peerRole: ROLE === 'backup' ? 'primary' : 'backup', peerId: '', peerAgeSec: null, peerOnline: false };
const paused = () => panel.state().paused;   // tombol Stop di panel: WhatsApp diputus, antrean tidak diambil (bertahan walau restart)
// Tulis file JSON/teks secara atomik (.tmp -> rename) agar tidak korup bila listrik padam mendadak.
function writeAtomic(filePath, content) {
  const tmp = filePath + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, filePath);
}
// config.json dibaca ulang tiap kali, supaya isian lain (mis. panelPass yang dihapus manual) tidak tertimpa.
const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG_FILE, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { return {}; } };
const writeCfg = (c) => writeAtomic(CFG_FILE, JSON.stringify(c, null, 2));

// ---- Cache pesan lokal ringan untuk MCP (DATA/messages.jsonl, maks 1.500 pesan terakhir) ----
const MSG_FILE = path.join(DATA, 'messages.jsonl');
const MSG_MAX = 1500;
const msgLog = [];
const chatMeta = {};   // jid -> { name, isGroup, lastAt }
let msgAppends = 0;
const msgIdSeen = new Set();
try {
  if (fs.existsSync(MSG_FILE)) {
    const lines = fs.readFileSync(MSG_FILE, 'utf8').split('\n').filter(Boolean).slice(-MSG_MAX);
    for (const ln of lines) {
      try {
        const rec = JSON.parse(ln);
        if (rec && rec.chat && rec.text) {
          if (rec.id && msgIdSeen.has(rec.id)) continue;
          if (rec.id) msgIdSeen.add(rec.id);
          msgLog.push(rec);
          const prevName = chatMeta[rec.chat] && chatMeta[rec.chat].name;
          const candidateName = rec.chatName && rec.chatName !== rec.chat ? rec.chatName : '';
          chatMeta[rec.chat] = { name: candidateName || prevName || rec.chat, isGroup: !!rec.isGroup, lastAt: Math.max(rec.t || 0, (chatMeta[rec.chat] && chatMeta[rec.chat].lastAt) || 0) };
        }
      } catch (e) {}
    }
  }
} catch (e) {}
function recordMsg(rec) {
  if (!rec || !rec.chat || !rec.text) return;
  const id = String(rec.id || '');
  if (id && msgIdSeen.has(id)) return;
  if (id) {
    msgIdSeen.add(id);
    if (msgIdSeen.size > MSG_MAX * 2) {
      const keep = msgLog.slice(-MSG_MAX).map(x => x.id).filter(Boolean);
      msgIdSeen.clear();
      for (const x of keep) msgIdSeen.add(x);
      msgIdSeen.add(id);
    }
  }
  const metaName = chatMeta[rec.chat] && chatMeta[rec.chat].name && chatMeta[rec.chat].name !== rec.chat ? chatMeta[rec.chat].name : '';
  const clean = {
    id,
    t: Number(rec.t) || Date.now(),
    chat: String(rec.chat),
    chatName: String((rec.chatName && rec.chatName !== rec.chat ? rec.chatName : '') || metaName || '').slice(0, 120),
    from: String(rec.from || ''),
    fromName: String(rec.fromName || '').slice(0, 80),
    fromMe: !!rec.fromMe,
    isGroup: !!rec.isGroup,
    text: String(rec.text).slice(0, 2000)
  };
  msgLog.push(clean);
  if (msgLog.length > MSG_MAX) msgLog.splice(0, msgLog.length - MSG_MAX);
  const prev = chatMeta[clean.chat] || {};
  chatMeta[clean.chat] = { name: clean.chatName || (prev.name !== clean.chat ? prev.name : '') || clean.chat, isGroup: clean.isGroup, lastAt: Math.max(clean.t, prev.lastAt || 0) };
  try {
    fs.appendFileSync(MSG_FILE, JSON.stringify(clean) + '\n');
    if (++msgAppends >= 400) {
      msgAppends = 0;
      writeAtomic(MSG_FILE, msgLog.map(x => JSON.stringify(x)).join('\n') + '\n');
    }
  } catch (e) {}
}
let groupsCache = [], groupsCacheAt = 0;
async function listKnownGroups(force = false) {
  if (!ready || FAKE || !sock) return groupsCache;
  if (!force && groupsCache.length && Date.now() - groupsCacheAt < 60000) return groupsCache;
  try {
    const all = await sock.groupFetchAllParticipating();
    groupsCache = Object.values(all || {}).map(g => {
      const id = String(g.id || ''), name = String(g.subject || id);
      if (id) chatMeta[id] = { name, isGroup: true, lastAt: (chatMeta[id] && chatMeta[id].lastAt) || 0 };
      return { jid: id, name, participants: (g.participants || []).length };
    });
    groupsCacheAt = Date.now();
  } catch (e) {}
  return groupsCache;
}

// Ambil versi WhatsApp Web terbaru langsung dari web.whatsapp.com/sw.js (mencegah error 405 saat baileys-version.json di GitHub usang).
async function getWaVersion() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);
  try {
    const r = await fetch('https://web.whatsapp.com/sw.js', {
      headers: { 'sec-fetch-site': 'none', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
      signal: ctrl.signal
    });
    if (r.ok) {
      const t = await r.text();
      const m = /client_revision[^0-9]+(\d{6,})/.exec(t);
      if (m) return [2, 3000, Number(m[1])];
    }
  } catch (e) { log('Gagal cek sw.js WA Web:', e.name === 'AbortError' ? 'timeout' : e.message); }
  finally { clearTimeout(timer); }
  try {
    const { version } = await fetchLatestBaileysVersion();
    if (Array.isArray(version) && version.length === 3) return version;
  } catch (e) { log('Gagal cek baileys-version.json:', e.message); }
  return [2, 3000, 1058830643];
}

let connecting = false, reconnectTimer = null, reconnectDelayMs = 5000;
function scheduleConnect(ms) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  const wait = ms != null ? ms : reconnectDelayMs;
  if (ms == null) reconnectDelayMs = Math.min(60000, Math.round(reconnectDelayMs * 1.8));
  reconnectTimer = setTimeout(() => { reconnectTimer = null; connect().catch(e => log('Gagal menyambung:', e.message)); }, wait);
}

async function connect() {
  if (paused()) { ready = false; panel.wa('paused'); return; }
  if (FAKE) { ready = true; panel.wa('open', { me: '62800000000 (uji)' }); return; }
  if (connecting) return;
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  connecting = true;
  panel.wa('connecting');
  let state, saveCreds, version;
  try {
    ({ state, saveCreds } = await useMultiFileAuthState(path.join(DATA, 'auth')));
    version = await getWaVersion();
    log('Versi WA Web:', version.join('.'));
  } catch (e) {
    connecting = false;
    log('Gagal menyiapkan sambungan WA:', e.message, '- dicoba ulang', Math.round(reconnectDelayMs / 1000), 'detik lagi.');
    scheduleConnect();
    return;
  }
  const curSock = makeWASocket({ version, auth: state, logger: pino({ level: 'silent' }), browser: Browsers.windows('Portal Waspang'), keepAliveIntervalMs: 25000 });
  sock = curSock;
  connecting = false;
  curSock.ev.on('creds.update', saveCreds);
  curSock.ev.on('messages.upsert', ({ messages, type }) => {
    if (curSock !== sock || type !== 'notify') return;
    for (const m of messages) cmdQueue = cmdQueue.then(() => onMessage(m)).catch(e => log('Perintah gagal:', e.message));
  });
  let pairingAsked = false;
  curSock.ev.on('connection.update', async (u) => {
    if (curSock !== sock) return;
    if (u.qr) {
      if (CFG.pairPhone && !pairingAsked) {
        // Tautkan dengan nomor: di HP buka WhatsApp > Perangkat tertaut > Tautkan perangkat > Tautkan dengan nomor telepon.
        pairingAsked = true;
        try { const kode = await curSock.requestPairingCode(String(CFG.pairPhone).replace(/\D/g, '')); log('KODE TAUTAN:', kode); panel.wa('qr', { pairCode: kode }); }
        catch (e) { log('Kode tautan gagal, pakai QR di bawah:', e.message); }
      }
      if (!CFG.pairPhone) {
        log('Scan QR ini dari HP: WhatsApp > Perangkat tertaut > Tautkan perangkat');
        if (process.stdout.isTTY) qrcode.generate(u.qr, { small: true });   // di jendela hitam saja; tanpa jendela, QR ada di panel
        panel.wa('qr', { qr: u.qr });
      }
    }
    if (u.connection === 'open') {
      ready = true;
      reconnectDelayMs = 5000;
      groupJid = null;
      groupCheckAt = 0;
      log('Tersambung ke WhatsApp sebagai', curSock.user && curSock.user.id);
      panel.wa('open', { me: curSock.user && String(curSock.user.id).split(':')[0].split('@')[0] });
      panel.event('ok', 'WhatsApp tersambung');
      // Langsung cek status primary/antrean begitu tersambung (agar backup tidak menunggu 1 siklus penuh di standby).
      setTimeout(() => { poll().catch(() => {}); }, 1500);
    }
    if (u.connection === 'close') {
      ready = false;
      if (paused()) { log('Gateway dihentikan dari panel.'); panel.wa('paused'); return; }
      const code = u.lastDisconnect && u.lastDisconnect.error && u.lastDisconnect.error.output && u.lastDisconnect.error.output.statusCode;
      if (code === DisconnectReason.connectionReplaced) {
        // Nomor ini dipakai gateway lain (mis. laptop lama masih menyala dengan folder auth yang sama).
        log('Sambungan diambil alih gateway lain dengan tautan yang sama. Dicoba lagi 60 detik lagi.');
        panel.event('err', 'Dipakai gateway lain (tutup gateway lama)');
        panel.wa('connecting');
        scheduleConnect(60000);
        return;
      }
      if (code === DisconnectReason.loggedOut) {
        // Dilepas dari HP / ditautkan ulang dari panel: tautan lama dibuang, QR baru tampil di panel.
        log('Perangkat dikeluarkan dari WhatsApp. Menyiapkan QR untuk menautkan ulang...');
        panel.event('err', 'Dilepas dari WhatsApp, tautkan ulang');
        fs.rmSync(path.join(DATA, 'auth'), { recursive: true, force: true });
        scheduleConnect(2000);
        return;
      }
      log('Sambungan WhatsApp putus (' + code + '), menyambung ulang dalam ' + Math.round(reconnectDelayMs / 1000) + ' dtk...');
      panel.wa('connecting');
      scheduleConnect();
    }
  });
}

// Nama grup -> JID, dicari dari grup yang diikuti nomor ini.
async function targetJid() {
  if (groupJid) return groupJid;
  const want = String(CFG.group).trim();
  if (/@g\.us$/.test(want)) return (groupJid = want);
  const groups = await sock.groupFetchAllParticipating();
  for (const g of Object.values(groups || {})) {
    if (g && g.id && g.subject) chatMeta[g.id] = { name: String(g.subject), isGroup: true, lastAt: (chatMeta[g.id] && chatMeta[g.id].lastAt) || 0 };
  }
  const hit = Object.values(groups).find(g => String(g.subject || '').trim().toLowerCase() === want.toLowerCase());
  if (!hit) throw new Error('Grup "' + want + '" tidak ditemukan di nomor ini.');
  log('Grup tujuan:', hit.subject, hit.id);
  return (groupJid = hit.id);
}

// ---- Grup per region ----
// Apps Script mengirim daftar grup region lewat WA_PULL ({"Pontianak": "Nama grup WA"}). Laporan dengan job.grup dikirim ke
// grup itu; perintah dari grup itu diteruskan dengan grup = kunci region supaya jawabannya tersaring ke region tersebut.
let regionNames = {}, regionJids = {}, regionMissAt = 0;
function setRegionGroups(map) {
  if (!map || typeof map !== 'object') return;
  if (JSON.stringify(map) !== JSON.stringify(regionNames)) { regionNames = map; regionJids = {}; regionMissAt = 0; }
}
async function regionJid(key) {
  if (regionJids[key]) return regionJids[key];
  const want = String(regionNames[key] || '').trim();
  if (!want) return null;
  if (/@g\.us$/.test(want)) return (regionJids[key] = want);
  if (Date.now() - regionMissAt < 5 * 60000) return null;   // baru saja dicari dan tidak ada: jangan minta daftar grup terus-menerus
  const groups = await sock.groupFetchAllParticipating();
  for (const g of Object.values(groups || {})) {
    if (g && g.id && g.subject) chatMeta[g.id] = { name: String(g.subject), isGroup: true, lastAt: (chatMeta[g.id] && chatMeta[g.id].lastAt) || 0 };
  }
  for (const k of Object.keys(regionNames)) {
    const w = String(regionNames[k] || '').trim().toLowerCase();
    const hit = Object.values(groups).find(g => String(g.subject || '').trim().toLowerCase() === w);
    if (hit) regionJids[k] = hit.id;
  }
  if (!regionJids[key]) { regionMissAt = Date.now(); log('Grup region', key, '"' + want + '" tidak ditemukan di nomor ini.'); return null; }
  log('Grup region', key + ':', want, regionJids[key]);
  return regionJids[key];
}
// Status tiap grup untuk panel: LED hijau bila WhatsApp tersambung dan grup sudah ditemukan.
// Grup dicek ulang paling sering tiap 60 detik dari poll() supaya LED berubah sendiri (grup baru dibuat, nomor dikeluarkan).
let mainRegionName = '', groupCheckAt = 0;
function groupStatus() {
  const list = [{ name: mainRegionName || 'Grup utama', grup: String(CFG.group || ''), ok: ready && !!groupJid }];
  for (const k of Object.keys(regionNames)) list.push({ name: k, grup: String(regionNames[k] || ''), ok: ready && !!regionJids[k] });
  return list;
}
async function checkGroups() {
  if (!ready || FAKE || Date.now() - groupCheckAt < 60000) return;
  groupCheckAt = Date.now();
  await targetJid().catch(() => { groupJid = null; });
  for (const k of Object.keys(regionNames)) await regionJid(k).catch(() => null);
}

// JID grup -> '' (grup utama), kunci region, atau null (bukan grup IRIS).
async function groupKeyOf(chat) {
  if (chat === await targetJid()) return '';
  for (const k of Object.keys(regionNames)) if (await regionJid(k).catch(() => null) === chat) return k;
  return null;
}

async function api(body, timeoutMs) {
  const waitMs = timeoutMs || (body && (body.action === 'WA_CMD' || body.action === 'WA_FILE') ? 60000 : 30000);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), waitMs);
  try {
    const res = await fetch(CFG.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ secret: CFG.secret }, body)),
      signal: ctrl.signal
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch (e) { throw new Error('Jawaban Apps Script bukan JSON: ' + text.slice(0, 120)); }
    if (json.status !== 'success') throw new Error(json.message || 'Apps Script menolak permintaan.');
    return json;
  } catch (e) {
    if (e && e.name === 'AbortError') throw new Error('Timeout hubungi Apps Script (' + Math.round(waitMs / 1000) + ' dtk)');
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// Nomor pengirim (628...) dari JID; akun yang tampil sebagai @lid dicari nomornya lewat peta LID Baileys.
async function phoneOf(jid, alt) {
  for (const j of [alt, jid]) if (j && /@s\.whatsapp\.net$/.test(j)) return j.split('@')[0].split(':')[0];
  try {
    const pn = jid && /@lid$/.test(jid) && await sock.signalRepository.lidMapping.getPNForLID(jid);
    if (pn) return String(pn).split('@')[0].split(':')[0];
  } catch (e) {}
  return '';
}

// ---- Menu IRIS (polling WhatsApp) ----
// Polling yang dikirim gateway disimpan (kunci rahasia + daftar pilihan) supaya pilihan anggota bisa dibaca.
// Suara polling terenkripsi: kuncinya messageSecret polling + JID pembuat & pemilih (bisa nomor atau LID), jadi dicoba semua pasangan.
const POLL_FILE = path.join(DATA, 'menu-polling.json');
let polls = {};
try { polls = JSON.parse(fs.readFileSync(POLL_FILE, 'utf8')); } catch (e) {}
const votesSeen = new Set();
function savePolls() {
  const ids = Object.keys(polls).sort((a, b) => polls[b].t - polls[a].t);
  for (const id of ids.slice(60)) delete polls[id];   // simpan 60 polling terakhir
  try { writeAtomic(POLL_FILE, JSON.stringify(polls)); } catch (e) {}
}
async function sendMenuPoll(chat, p) {
  const sent = await sock.sendMessage(chat, { poll: { name: String(p.name).slice(0, 255), values: p.values.slice(0, 12), selectableCount: 1 } });
  if (sent && sent.key) saveSentBatch([sent.key], p.name || '');
  const secret = sent && sent.message && sent.message.messageContextInfo && sent.message.messageContextInfo.messageSecret;
  if (!secret) throw new Error('kunci polling tidak ada');
  polls[sent.key.id] = { s: Buffer.from(secret).toString('base64'), o: p.values.slice(0, 12), c: chat, t: Date.now() };
  savePolls();
}
const sha256 = (t) => crypto.createHash('sha256').update(Buffer.from(t)).digest('hex');
function readVote(upd, rec, voterJids) {
  const me = sock.user || {}, creators = [me.id, me.lid].filter(Boolean).map(j => jidNormalizedUser(j));
  const voters = [...new Set(voterJids.filter(Boolean).map(j => jidNormalizedUser(j)))];
  const pollEncKey = Buffer.from(rec.s, 'base64');
  for (const pollCreatorJid of creators) for (const voterJid of voters) {
    try {
      const v = decryptPollVote(upd.vote, { pollEncKey, pollCreatorJid, pollMsgId: upd.pollCreationMessageKey.id, voterJid });
      const pilih = (v.selectedOptions || []).map(b => Buffer.from(b).toString('hex'));
      return rec.o.filter(o => pilih.includes(sha256(o)));
    } catch (e) {}
  }
  return null;
}
async function onVote(m, upd) {
  if (!isActiveRole) return;   // mode backup standby: tidak menjawab polling supaya tidak dobel
  const k = m.key || {}, chat = k.remoteJid || '', isGroup = /@g\.us$/.test(chat);
  const rec = upd.pollCreationMessageKey && polls[upd.pollCreationMessageKey.id];
  if (!rec || !upd.vote || votesSeen.has(k.id)) return;
  votesSeen.add(k.id); if (votesSeen.size > 500) votesSeen.clear();
  const gk = isGroup ? await groupKeyOf(chat) : '';
  if (gk === null) return;
  const pilih = readVote(upd, rec, isGroup ? [k.participant, k.participantAlt] : [chat, k.remoteJidAlt]);
  if (pilih === null) { log('Suara polling tidak bisa dibaca:', k.id); return; }
  if (!pilih.length) return;   // pilihan dibatalkan
  const from = isGroup ? await phoneOf(k.participant, k.participantAlt) : await phoneOf(chat, k.remoteJidAlt);
  panel.petEvent('dengar');
  const res = await api({ action: 'WA_CMD', chat: isGroup ? 'group' : 'dm', from, fromName: m.pushName || '', jid: chat, grup: gk, text: (isGroup ? '!' : '') + 'pilih ' + pilih[0], canPoll: true, msgId: k.id || undefined, role: ROLE, instance: INSTANCE });
  if (res.poll) await sendMenuPoll(chat, res.poll);
  if (!res.reply) { panel.petEvent(res.poll ? 'jawab' : 'diam'); return; }
  const siapa = m.pushName || from || 'Anggota';
  const sentV = await sock.sendMessage(chat, { text: '↪️ _' + siapa + ': ' + pilih[0] + '_\n\n' + res.reply });
  if (sentV && sentV.key) saveSentBatch([sentV.key], res.reply);
  panel.petEvent('jawab');
  log('Menu dijawab:', pilih[0], isGroup ? '(grup)' : '(pribadi ' + from + ')');
  panel.count('cmd'); panel.event('bot', 'Menu: ' + pilih[0].slice(0, 34));
}

let cmdQueue = Promise.resolve();
const stokwhSender = {};
async function onMessage(m) {
  const k = m.key || {}, chat = k.remoteJid || '';
  if (!m.message || chat === 'status@broadcast' || /@newsletter$|@broadcast$/.test(chat)) return;
  const msg = m.message.ephemeralMessage ? m.message.ephemeralMessage.message : m.message;
  const isGroup = /@g\.us$/.test(chat);
  const doc = msg.documentMessage || (msg.documentWithCaptionMessage && msg.documentWithCaptionMessage.message && msg.documentWithCaptionMessage.message.documentMessage);
  const img = msg.imageMessage;
  const rawText = String(msg.conversation || (msg.extendedTextMessage && msg.extendedTextMessage.text) || (doc && doc.caption) || (img && img.caption) || '').trim();
  const tsMs = Number(m.messageTimestamp || 0) ? Number(m.messageTimestamp) * 1000 : Date.now();
  // Rekam pesan teks/caption ke cache lokal untuk MCP (kecuali perintah rahasia seperti kunci/mandorkey).
  if (rawText && !/^[!\/]?(?:iris\s+kunci|mandorkey)\b/i.test(rawText)) {
    const senderNum = isGroup ? await phoneOf(k.participant, k.participantAlt) : await phoneOf(chat, k.remoteJidAlt);
    recordMsg({
      id: k.id, t: tsMs, chat, isGroup,
      chatName: (chatMeta[chat] && chatMeta[chat].name) || (!isGroup ? (m.pushName || senderNum) : ''),
      from: k.fromMe ? 'me' : senderNum,
      fromName: k.fromMe ? 'IRIS' : (m.pushName || senderNum),
      fromMe: !!k.fromMe, text: rawText
    });
  }
  if (k.fromMe) return;
  // Pesan lama yang ikut terunduh saat menyambung ulang tidak dijawab.
  if (Date.now() / 1000 - Number(m.messageTimestamp || 0) > 120) return;
  if (msg.pollUpdateMessage) return onVote(m, msg.pollUpdateMessage);
  if (!isActiveRole) {
    if (rawText && (!isGroup || /^[!\/]/.test(rawText))) {
      const safePreview = /^[!\/]?(?:iris\s+kunci|mandorkey)\b/i.test(rawText) ? '(perintah rahasia)' : rawText.slice(0, 40);
      log('Pesan dilewati (masih mode standby, menunggu server utama offline):', safePreview);
    }
    return;   // mode backup standby: tetap merekam cache, tidak membalas perintah
  }
  let text = String(msg.conversation || (msg.extendedTextMessage && msg.extendedTextMessage.text) || (doc && doc.caption) || '').trim();
  const sender = isGroup ? k.participant || '' : chat;
  // Excel stok WH: file .xlsx dengan caption "!stokwh". File .xlsx berikutnya dari pengirim yang sama dalam 3 menit
  // (kirim beberapa file sekaligus, hanya file pertama yang ber-caption) ikut dibaca.
  const isXlsx = doc && (/\.xlsx$/i.test(doc.fileName || '') || /spreadsheetml/.test(doc.mimetype || ''));
  if (isXlsx && /^[!\/]?stokwh\b/i.test(text)) stokwhSender[chat + sender] = Date.now();
  else if (isXlsx && Date.now() - (stokwhSender[chat + sender] || 0) < 180000) text = '!stokwh';
  if (doc && !(isXlsx && /^[!\/]?stokwh\b/i.test(text))) return;
  if (!text || text.length > (isGroup ? 300 : 4000)) return;   // chat pribadi boleh panjang (daftar permit)
  let gk = '', sebut = false;
  const ctx = (msg.extendedTextMessage && msg.extendedTextMessage.contextInfo) || {};
  const isHapusPesan = /^[!\/]?hapuspesan$/i.test(text);
  if (isGroup) {
    // Selain perintah "!", izinkan reply "hapuspesan" (tanpa !) atau pesan yang menyebut IRIS.
    if (!/^[!\/]/.test(text)) {
      if (isHapusPesan && ctx.stanzaId) {
        text = '!hapuspesan';
      } else {
        const me = sock.user || {}, aku = [me.id, me.lid].filter(Boolean).map(j => jidNormalizedUser(j));
        const ditag = (ctx.mentionedJid || []).some(j => aku.includes(jidNormalizedUser(j)));
        const dibalas = ctx.participant && aku.includes(jidNormalizedUser(ctx.participant)) && /\biris\b/i.test(text);
        sebut = ditag || /\biris\b/i.test(text) || dibalas;
        if (!sebut) return;
      }
    }
    gk = await groupKeyOf(chat);
    if (gk === null) return;   // grup lain yang kebetulan diikuti nomor ini
  } else if (isHapusPesan) {
    text = '!hapuspesan';
  }
  // Ambil detail pesan yang di-reply (khusus !hapuspesan).
  let quotedId = '', quotedText = '', quotedTime = 0, quotedFromMe = false;
  if (isHapusPesan && ctx.stanzaId) {
    quotedId = String(ctx.stanzaId);
    const batchRec = sentBatches[quotedId];
    const logHit = msgLog.find(x => x.id === quotedId);
    const me = sock.user || {}, aku = [me.id, me.lid].filter(Boolean).map(j => jidNormalizedUser(j));
    quotedFromMe = !!batchRec || !!(logHit && logHit.fromMe) || !!(ctx.participant && aku.includes(jidNormalizedUser(ctx.participant)));
    let qm = ctx.quotedMessage || {};
    if (qm.ephemeralMessage && qm.ephemeralMessage.message) qm = qm.ephemeralMessage.message;
    if (qm.viewOnceMessage && qm.viewOnceMessage.message) qm = qm.viewOnceMessage.message;
    if (qm.viewOnceMessageV2 && qm.viewOnceMessageV2.message) qm = qm.viewOnceMessageV2.message;
    const qDoc = qm.documentMessage || (qm.documentWithCaptionMessage && qm.documentWithCaptionMessage.message && qm.documentWithCaptionMessage.message.documentMessage);
    quotedText = String(qm.conversation || (qm.extendedTextMessage && qm.extendedTextMessage.text) || (qm.imageMessage && qm.imageMessage.caption) || (qDoc && qDoc.caption) || (batchRec && batchRec.caption) || '').trim();
    quotedTime = (batchRec && batchRec.t) || (logHit && logHit.t) || 0;
  }
  let excel;
  if (doc) {
    if (Number(doc.fileLength || 0) > 30 * 1024 * 1024) { await sock.sendMessage(chat, { text: 'File terlalu besar (maks 30 MB).' }, { quoted: m }); return; }
    try {
      const buf = await downloadMediaMessage(m, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
      excel = { name: String(doc.fileName || 'file.xlsx').slice(0, 80), sheets: readXlsx(buf) };
    } catch (e) {
      log('Excel gagal dibaca:', e.message);
      await sock.sendMessage(chat, { text: 'File Excel gagal dibaca: ' + e.message }, { quoted: m });
      return;
    }
  }
  const from = isGroup ? await phoneOf(k.participant, k.participantAlt) : await phoneOf(chat, k.remoteJidAlt);
  // Pet iRIS: bergerak saat IRIS memproses perintah / pertanyaan / sapaan (grup maupun chat pribadi), lalu bersorak saat menjawab.
  panel.petEvent('dengar');
  const apiRes = await api({
    action: 'WA_CMD', chat: isGroup ? 'group' : 'dm', from, fromName: m.pushName || '', jid: chat, grup: gk,
    text, excel, canPoll: true, sebut, msgId: k.id || undefined, role: ROLE, instance: INSTANCE,
    quotedId: quotedId || undefined, quotedText: quotedText || undefined, quotedTime: quotedTime || undefined,
    quotedFromMe: (isHapusPesan && quotedId) ? quotedFromMe : undefined
  });
  let { reply, poll: menu, deleteQuoted } = apiRes;
  if (deleteQuoted && quotedId && !FAKE) {
    const batchRec = sentBatches[quotedId];
    const delKeys = (batchRec && Array.isArray(batchRec.keys) && batchRec.keys.length)
      ? batchRec.keys
      : [{ remoteJid: chat, id: quotedId, fromMe: quotedFromMe, participant: isGroup && !quotedFromMe ? ctx.participant : undefined }];
    let delOk = 0, delErr = '';
    for (const dk of delKeys) {
      try { await sock.sendMessage(chat, { delete: dk }); delOk++; }
      catch (e) { delErr = e && e.message ? e.message : String(e); }
    }
    log('Tarik pesan WA (' + delOk + '/' + delKeys.length + '):', quotedId, delErr ? ('err=' + delErr) : '');
    if (!delOk && delErr && reply) reply += '\n⚠️ _Pesan WA gagal ditarik (' + delErr.slice(0, 60) + '; mungkin lewat batas waktu WA ±48 jam)._';
  }
  if (menu) {
    await sendMenuPoll(chat, menu);
    log('Menu polling dikirim', isGroup ? '(grup)' : '(pribadi ' + from + ')');
    panel.count('cmd'); panel.event('bot', 'Menu polling');
  }
  if (!reply) { panel.petEvent(menu ? 'jawab' : 'diam'); return; }
  const sentR = await sock.sendMessage(chat, { text: reply }, { quoted: m });
  if (sentR && sentR.key) saveSentBatch([sentR.key], reply);
  panel.petEvent('jawab');
  log('Perintah dijawab:', text.split(/\s+/)[0], isGroup ? '(grup)' : '(pribadi ' + from + ')');
  panel.count('cmd'); panel.event('bot', text.split(/\s+/).slice(0, 3).join(' ').slice(0, 40));
}

// Rekam kunci pesan WA per batch laporan (DATA/sent-batches.json) agar !hapuspesan pada 1 foto menarik seluruh foto 1 batch.
const BATCH_FILE = path.join(DATA, 'sent-batches.json');
let sentBatches = {};
try { sentBatches = JSON.parse(fs.readFileSync(BATCH_FILE, 'utf8')) || {}; } catch (e) {}
function saveSentBatch(keys, caption) {
  const valid = (keys || []).filter(k => k && k.id);
  if (!valid.length) return;
  const rec = { t: Date.now(), caption: String(caption || '').slice(0, 1500), keys: valid };
  for (const k of valid) sentBatches[k.id] = rec;
  const ids = Object.keys(sentBatches);
  if (ids.length > 300) {
    ids.sort((a, b) => (sentBatches[b].t || 0) - (sentBatches[a].t || 0));
    for (const id of ids.slice(300)) delete sentBatches[id];
  }
  try { writeAtomic(BATCH_FILE, JSON.stringify(sentBatches)); } catch (e) {}
}

// Tag anggota grup: Apps Script menulis "@628..." di teks dan nomornya di mentions. Grup yang memakai LID butuh
// JID @lid, jadi nomor dicari LID-nya lewat peta Baileys; bila tidak ketemu dipakai JID nomor biasa.
async function withMentions(text, nums) {
  const mentions = [];
  for (const n of nums || []) {
    let jid = n + '@s.whatsapp.net';
    try {
      const lid = await sock.signalRepository.lidMapping.getLIDForPN(jid);
      if (lid) {
        jid = String(lid).split(':')[0].replace(/@.*$/, '') + '@lid';
        text = text.split('@' + n).join('@' + jid.split('@')[0]);
      }
    } catch (e) {}
    mentions.push(jid);
  }
  return mentions.length ? { text, mentions } : { text };
}

// Lacak file ID yang sudah terkirim per job.key agar retry setelah error parsial tidak men-spam ulang foto sebelumnya.
const sentJobFiles = new Map();
// Satu laporan: teks saja, atau file (foto/PDF) dengan keterangan pada file pertama.
async function sendJob(job) {
  if (FAKE) return;
  // job.to = chat pribadi / chat asal perintah; job.grup = grup region. Grup region belum ketemu (nama salah, nomor belum
  // masuk grup): dikirim ke grup utama dengan catatan, supaya laporan tidak hilang.
  let jid = job.to;
  if (!jid && job.grup) {
    jid = await regionJid(job.grup).catch(() => null);
    if (!jid) job.text = '⚠️ _Grup region ' + job.grup + ' belum ditemukan, dikirim ke grup ini._\n\n' + (job.text || '');
  }
  jid = jid || await targetJid();
  const files = job.files || [], sentKeys = [];
  if (!files.length) {
    const s0 = await sock.sendMessage(jid, await withMentions(job.text || '', job.mentions));
    if (s0 && s0.key) sentKeys.push(s0.key);
    saveSentBatch(sentKeys, job.text || '');
    return;
  }
  const doneSet = sentJobFiles.get(job.key) || new Set();
  sentJobFiles.set(job.key, doneSet);
  if (sentJobFiles.size > 100) sentJobFiles.delete(sentJobFiles.keys().next().value);
  let captionSent = doneSet.size > 0;
  for (let i = 0; i < files.length; i++) {
    const fid = files[i].id;
    if (doneSet.has(fid)) continue;
    const f = await api({ action: 'WA_FILE', key: job.key, id: fid });
    const buf = Buffer.from(f.base64, 'base64');
    const rawCaption = !captionSent ? (job.text || '') : '';
    const capObj = rawCaption ? await withMentions(rawCaption, job.mentions) : { text: '', mentions: undefined };
    let sent;
    // Stiker IRIS (.webp): stiker tidak punya keterangan, jadi teks (bila ada) dikirim dulu sebagai pesan biasa.
    if (files[i].stiker || f.mime === 'image/webp' || /\.webp$/i.test(f.name || '')) {
      if (rawCaption) {
        const sc = await sock.sendMessage(jid, capObj);
        if (sc && sc.key) sentKeys.push(sc.key);
      }
      sent = await sock.sendMessage(jid, { sticker: buf });
    } else if (/^image\//.test(f.mime)) {
      sent = await sock.sendMessage(jid, capObj.mentions ? { image: buf, caption: capObj.text, mentions: capObj.mentions } : { image: buf, caption: capObj.text });
    } else {
      sent = await sock.sendMessage(jid, capObj.mentions ? { document: buf, mimetype: f.mime, fileName: f.name, caption: capObj.text, mentions: capObj.mentions } : { document: buf, mimetype: f.mime, fileName: f.name, caption: capObj.text });
    }
    captionSent = true;
    doneSet.add(fid);
    if (sent && sent.key) sentKeys.push(sent.key);
  }
  sentJobFiles.delete(job.key);
  saveSentBatch(sentKeys, job.text || '');
}

let busy = false;
async function poll() {
  if (busy || !ready || paused()) return;
  busy = true;
  try {
    const res = await api({ action: 'WA_PULL', role: ROLE, instance: INSTANCE, failoverTimeout: FAILOVER_SEC });
    const { jobs, grup, grupUtama } = res;
    const nextActive = res.active !== false;
    primaryAgeSec = res.primaryAgeSec !== undefined ? res.primaryAgeSec : null;
    peerInfo = {
      peerRole: res.peerRole || (ROLE === 'backup' ? 'primary' : 'backup'),
      peerId: res.peerId || '',
      peerAgeSec: res.peerAgeSec !== undefined ? res.peerAgeSec : null,
      peerOnline: !!res.peerOnline
    };
    if (nextActive !== isActiveRole) {
      isActiveRole = nextActive;
      if (ROLE === 'backup') {
        if (isActiveRole) {
          log('⚡ Failover aktif: server utama offline, cadangan mengambil alih.');
          panel.event('ok', 'Failover AKTIF (ambil alih server utama)');
        } else {
          log('⏸️ Server utama kembali online, cadangan kembali ke mode standby.');
          panel.event('re', 'Kembali standby (server utama online)');
        }
      }
    }
    panel.failover(Object.assign({ role: ROLE, instance: INSTANCE, active: isActiveRole, standby: !isActiveRole, primaryAgeSec }, peerInfo));
    setRegionGroups(grup);
    if (grupUtama) mainRegionName = String(grupUtama);
    await checkGroups();
    panel.pulled((jobs || []).length);
    if (!isActiveRole) return;
    if ((jobs || []).length) panel.petEvent('dengar');
    for (const job of jobs || []) {
      try {
        await sendJob(job);
        await api({ action: 'WA_DONE', key: job.key, ok: true });
        log('Terkirim:', job.key, (job.files || []).length ? (job.files.length + ' file') : 'teks');
        panel.count('sent'); panel.event('ok', jobLabel(job));
      } catch (e) {
        log('Gagal kirim', job.key + ':', e.message);
        panel.count('fail'); panel.event('err', 'Gagal: ' + e.message.slice(0, 60));
        await api({ action: 'WA_DONE', key: job.key, ok: false, error: e.message }).catch(() => {});
        if (/tidak ditemukan/.test(e.message)) groupJid = null;
      }
    }
    if ((jobs || []).length) panel.petEvent('jawab');
  } catch (e) {
    log('Antrean belum bisa diambil:', e.message);
    panel.pullFailed(e.message);
  } finally {
    busy = false;
  }
}

// ---- Handler MCP terintegrasi (memakai koneksi Baileys & Apps Script yang sama) ----
// Allowlist ketat perintah BACA untuk MCP (cegah bypass perintah mutasi saat mcpAllowMutate !== true).
const MCP_READ_ALLOW_RE = /^[!\/]?(?:status|rekap|harian|progres|progress|mingguan|bulanan|stok|stock|saldo|stokmin|menipis|potongan|ba|site|cari|foto|izin|atp|rfs|mandor|selisih|log|mangkrak|catatan|pengingat|jadwal|belum|antrean|menu|bantu|bantuan|help|panduan|pagi|daftar|cek|info)(?:\s|$)|^[!\/]?(?:tagihan|bapekerjaan|tagihanmandor)(?:\s+(?!hapus\b).*)?$|^[!\/]?iris\s+(?:status|tes|test|model|kuota|bantuan|help)(?:\s|$)|^[!\/]?iris\s+(?!(?:kunci|on|off|nyala|mati|aktif|sapa|stiker|sticker|perkenalan|kenalan|reset|urutan|hapus|kirim|setuju|batal)\b)\S+/i;
async function resolveChatJid(target) {
  const raw = String(target || '').trim();
  if (!raw) throw new Error('Parameter chat wajib diisi.');
  if (/@(g\.us|s\.whatsapp\.net|lid)$/.test(raw)) return raw;
  const digits = raw.replace(/\D/g, '');
  if (/^(?:62|0)8\d{7,13}$/.test(digits)) return (digits.startsWith('0') ? '62' + digits.slice(1) : digits) + '@s.whatsapp.net';
  const q = raw.toLowerCase();
  const grps = await listKnownGroups();
  const hitG = grps.find(g => g.name.toLowerCase() === q) || grps.find(g => g.name.toLowerCase().includes(q));
  if (hitG) return hitG.jid;
  const hitM = Object.entries(chatMeta).find(([, m]) => String(m.name || '').toLowerCase().includes(q));
  if (hitM) return hitM[0];
  throw new Error('Chat/grup "' + raw + '" tidak ditemukan.');
}
async function mcpCall(action, params = {}) {
  const curCfg = readCfg();
  if (action === 'status') {
    const s = panel.state();
    return {
      wa: s.wa, ready, me: s.me, paused: s.paused,
      role: ROLE, instance: INSTANCE, active: isActiveRole, standby: !isActiveRole, primaryAgeSec,
      peerRole: peerInfo.peerRole, peerId: peerInfo.peerId, peerAgeSec: peerInfo.peerAgeSec, peerOnline: peerInfo.peerOnline,
      failoverTimeout: FAILOVER_SEC, groups: groupStatus(),
      mcpAllowSend: curCfg.mcpAllowSend === true,
      cachedMessages: msgLog.length, sentToday: s.sent, cmdToday: s.cmd, pending: s.pending,
      lastPollOk: s.lastPollOk ? new Date(s.lastPollOk).toISOString() : null
    };
  }
  if (action === 'list_chats') {
    const grps = await listKnownGroups(!!params.refresh);
    const byJid = {};
    for (const g of grps) byJid[g.jid] = { jid: g.jid, name: g.name, isGroup: true, participants: g.participants, lastAt: (chatMeta[g.jid] && chatMeta[g.jid].lastAt) || 0 };
    for (const [jid, m] of Object.entries(chatMeta)) {
      if (!byJid[jid]) byJid[jid] = { jid, name: m.name || jid, isGroup: !!m.isGroup, lastAt: m.lastAt || 0 };
    }
    const list = Object.values(byJid).sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)).slice(0, Math.min(100, Number(params.limit) || 50));
    return { count: list.length, chats: list.map(c => Object.assign({}, c, { lastAt: c.lastAt ? new Date(c.lastAt).toISOString() : null })) };
  }
  if (action === 'read_messages') {
    const limit = Math.max(1, Math.min(100, Number(params.limit) || 20));
    const sinceMs = params.since ? Date.parse(params.since) : 0;
    let chatFilter = String(params.chat || '').trim(), resolved = '';
    if (chatFilter) {
      try { resolved = await resolveChatJid(chatFilter); } catch (e) {}
    }
    const q = chatFilter.toLowerCase();
    const out = msgLog.filter(m => {
      if (sinceMs && m.t < sinceMs) return false;
      if (!chatFilter) return true;
      if (resolved && m.chat === resolved) return true;
      return m.chat.toLowerCase().includes(q) || String(m.chatName || '').toLowerCase().includes(q);
    }).slice(-limit);
    return { count: out.length, messages: out.map(m => Object.assign({}, m, { time: new Date(m.t).toISOString() })) };
  }
  if (action === 'search_messages') {
    const query = String(params.query || '').trim().toLowerCase();
    if (!query) throw new Error('Parameter query wajib diisi.');
    const limit = Math.max(1, Math.min(100, Number(params.limit) || 20));
    const chatQ = String(params.chat || '').trim().toLowerCase();
    const senderQ = String(params.sender || '').trim().toLowerCase();
    const out = msgLog.filter(m => {
      if (!String(m.text || '').toLowerCase().includes(query)) return false;
      if (chatQ && !m.chat.toLowerCase().includes(chatQ) && !String(m.chatName || '').toLowerCase().includes(chatQ)) return false;
      if (senderQ && !String(m.fromName || '').toLowerCase().includes(senderQ) && !String(m.from || '').includes(senderQ)) return false;
      return true;
    }).slice(-limit);
    return { count: out.length, messages: out.map(m => Object.assign({}, m, { time: new Date(m.t).toISOString() })) };
  }
  if (action === 'iris_cmd') {
    const cmdText = String(params.command || '').trim();
    if (!cmdText || cmdText.length > 500) throw new Error('Parameter command tidak valid.');
    if (curCfg.mcpAllowMutate !== true && !MCP_READ_ALLOW_RE.test(cmdText)) {
      throw new Error('Perintah di luar daftar baca (read-only) diblokir secara bawaan demi keamanan (set "mcpAllowMutate": true di config.json bila memang diinginkan).');
    }
    const fromOwner = String(curCfg.mcpOwner || curCfg.owner || '').replace(/\D/g, '');
    const res = await api({ action: 'WA_CMD', chat: 'dm', from: fromOwner, fromName: 'MCP', jid: '', grup: '', text: cmdText, canPoll: false, mcp: true, role: ROLE, instance: INSTANCE });
    return { reply: res.reply || '(tidak ada balasan)' };
  }
  if (action === 'send_message') {
    if (curCfg.mcpAllowSend !== true) {
      throw new Error('Pengiriman pesan lewat MCP dimatikan secara bawaan (keamanan anti prompt-injection). Tambahkan "mcpAllowSend": true di config.json untuk mengaktifkan.');
    }
    if (!ready || !sock) throw new Error('WhatsApp belum tersambung.');
    const text = String(params.text || '').trim();
    if (!text || text.length > 4000) throw new Error('Teks pesan kosong atau terlalu panjang.');
    const jid = await resolveChatJid(params.chat);
    const allowed = Array.isArray(curCfg.mcpAllowedJids) ? curCfg.mcpAllowedJids.map(x => String(x).trim().toLowerCase()).filter(Boolean) : [];
    if (allowed.length) {
      const nameLow = String((chatMeta[jid] && chatMeta[jid].name) || '').toLowerCase();
      if (!allowed.some(a => jid.toLowerCase() === a || (nameLow && nameLow.includes(a)))) {
        throw new Error('Tujuan tidak termasuk daftar mcpAllowedJids di config.json.');
      }
    }
    if (!FAKE) await sock.sendMessage(jid, { text });
    recordMsg({ id: 'mcp_' + Date.now(), t: Date.now(), chat: jid, isGroup: /@g\.us$/.test(jid), from: 'me', fromName: 'IRIS (MCP)', fromMe: true, text });
    panel.event('bot', 'MCP kirim -> ' + ((chatMeta[jid] && chatMeta[jid].name) || jid).slice(0, 24));
    return { sent: true, jid, chatName: (chatMeta[jid] && chatMeta[jid].name) || jid };
  }
  throw new Error('Aksi MCP tidak dikenal: ' + action);
}

// Ringkasan isi laporan untuk log panel: baris pertama teks, tanpa tanda format WhatsApp.
function jobLabel(job) {
  const n = (job.files || []).length;
  const first = String(job.text || '').split('\n').map(x => x.replace(/[*_~`>]/g, '').trim()).filter(Boolean)[0] || 'Laporan';
  return (n ? n + ' file · ' : '') + first.slice(0, 48);
}

// Panel (tampilan) + tombol. Server hanya di 127.0.0.1, kecuali config "panelLan": true.
// Pet iRIS: robot kecil melayang di desktop laptop gateway (Windows), jendela PowerShell/WPF di pet/pet.ps1.
// Hanya membaca /api/pet di 127.0.0.1; satu pet per laptop (mutex di pet.ps1), menutup sendiri bila dimatikan
// atau gateway lama tidak menjawab.
const PET_PS1 = path.join(DIR, 'pet', 'pet.ps1');
const PET_BISA = process.platform === 'win32' && !FAKE && fs.existsSync(PET_PS1);
function petJalan() {
  if (!PET_BISA || !panel.petOn()) return;
  panel.petTouch();
  try {
    spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-STA', '-WindowStyle', 'Hidden', '-File', PET_PS1,
      '-Port', String(Number(CFG.panelPort) || 8737), '-Data', DATA], { stdio: 'ignore', windowsHide: true }).unref();
  } catch (e) { log('Pet iRIS gagal dibuka:', e.message); }
}

await startPanel({
  dataDir: DATA, port: Number(CFG.panelPort) || 8737, lan: CFG.panelLan === true, configured, pollMs: POLL_MS,
  config: { url: CFG.url || '', group: CFG.group || '', hasSecret: !!CFG.secret },
  isReady: () => ready,
  groups: () => groupStatus(),
  mcpToken: () => { const c = readCfg(); return String(c.mcpToken || c.secret || ''); },
  mcpCall,
  test: async () => {
    if (!ready) throw new Error('WhatsApp belum tersambung.');
    if (!FAKE) await sock.sendMessage(await targetJid(), { text: '✅ Tes IRIS Gateway · ' + new Date().toLocaleString('id-ID') });
    panel.event('ok', 'Pesan tes terkirim');
  },
  reconnect: () => { panel.event('re', 'Sambung ulang manual'); reconnectDelayMs = 5000; try { sock && sock.end(new Error('sambung ulang')); } catch (e) { scheduleConnect(1000); } },
  relink: async () => {
    panel.event('re', 'Tautkan ulang');
    panel.setPaused(false);
    if (ready && sock) {
      try { await Promise.race([sock.logout(), new Promise(r => setTimeout(r, 3000))]); } catch (e) {}
    }
    try { sock && sock.end(new Error('tautkan ulang')); } catch (e) {}
    fs.rmSync(path.join(DATA, 'auth'), { recursive: true, force: true });
    setTimeout(() => process.exit(1), 300);
  },
  stop: () => {
    if (paused()) return;
    panel.setPaused(true); ready = false; panel.event('err', 'Gateway dihentikan (Stop)'); log('Stop dari panel.');
    if (FAKE || !sock) { panel.wa('paused'); return; }
    try { sock.end(new Error('stop')); } catch (e) { panel.wa('paused'); }
  },
  start: () => {
    if (!paused()) return;
    panel.setPaused(false); activeSince = Date.now(); panel.event('ok', 'Gateway dijalankan lagi'); log('Jalankan dari panel.');
    if (configured) connect().catch(e => log('Gagal menyambung:', e.message));
  },
  petBisa: PET_BISA,
  pet: (on) => {
    panel.setPet(on); panel.event('re', on ? 'Pet iRIS dinyalakan' : 'Pet iRIS dimatikan'); log(on ? 'Pet iRIS dinyalakan.' : 'Pet iRIS dimatikan.');
    if (on) petJalan();   // mati: pet menutup dirinya sendiri saat membaca on = false
  },
  restart: () => {
    // Restart: program keluar (kode 1), pelari (jalankan.bat / start.bat) menyalakannya lagi beberapa detik kemudian
    // dengan kode terbaru di app\. Status Stop dan sesi panel tetap tersimpan.
    panel.event('re', 'Restart dari panel'); log('Restart dari panel.');
    try { sock && sock.end(new Error('restart')); } catch (e) {}
    setTimeout(() => process.exit(1), 500);
  },
  quit: () => {
    // Tutup program: pelari berhenti (kode 4) dan jadwal "jaga" tidak menyalakannya lagi sampai dibuka dari shortcut.
    try { fs.writeFileSync(path.join(DATA, 'tutup.flag'), new Date().toISOString()); } catch (e) {}
    panel.event('err', 'Program ditutup dari panel'); log('Program ditutup dari panel.');
    setTimeout(() => process.exit(4), 300);
  },
  passGet: () => readCfg().panelPass || null,
  passSet: (rec) => { const c = readCfg(); c.panelPass = rec; writeCfg(c); },
  saveSetup: (c) => {
    const cur = readCfg();
    const next = Object.assign({}, cur, { url: c.url || cur.url, group: c.group || cur.group, pollSeconds: cur.pollSeconds || 15 });
    if (c.secret) next.secret = c.secret;
    writeCfg(next);
    setTimeout(() => process.exit(1), 300);   // pelari (jalankan.bat) menyalakan ulang dengan config baru
  }
});
try { fs.rmSync(path.join(DATA, 'tutup.flag'), { force: true }); } catch (e) {}
petJalan();

panel.failover({ role: ROLE, instance: INSTANCE, active: isActiveRole, standby: !isActiveRole, primaryAgeSec });
if (!configured) {
  log('config belum lengkap (url, secret, group). Isi lewat panel IRIS Gateway atau', CFG_FILE);
  panel.wa('noconfig');
} else {
  await connect();
  setInterval(poll, POLL_MS);
  log(paused() ? 'Gateway dalam keadaan Stop (jalankan lagi dari panel).' : 'Gateway berjalan [' + ROLE + '/' + INSTANCE + (isActiveRole ? ' · aktif' : ' · standby') + ']. Cek antrean tiap ' + POLL_MS / 1000 + ' detik.');
}

// Pengawas: jam loncat > 60 dtk = laptop baru bangun dari sleep -> sambung ulang segera (soket lama biasanya mati diam-diam).
// WhatsApp tidak tersambung > 5 menit (bukan sedang menunggu scan) atau antrean gagal > 10 menit -> keluar,
// pelari menyalakan ulang program dari awal.
let lastTick = Date.now(), downSince = 0;
setInterval(() => {
  const now = Date.now(), gap = now - lastTick; lastTick = now;
  if (PET_BISA && panel.petOn() && now - panel.petSeen() > 15000) petJalan();
  if (gap > 60000) {
    log('Laptop bangun dari sleep (' + Math.round(gap / 1000) + ' dtk). Menyambung ulang WhatsApp...');
    panel.resumed(gap);
    if (configured && !FAKE && !paused()) { try { sock && sock.end(new Error('bangun dari sleep')); } catch (e) {} }
    downSince = 0; return;
  }
  if (!configured || FAKE || paused()) { downSince = 0; return; }
  const st = panel.state();
  if (!ready && st.wa !== 'qr') { downSince = downSince || now; if (now - downSince > 5 * 60000) { log('WhatsApp 5 menit tidak tersambung, program dimulai ulang.'); process.exit(1); } }
  else downSince = 0;
  if (ready && now - Math.max(st.lastPollOk || 0, st.startedAt, activeSince) > 10 * 60000) { log('Antrean 10 menit gagal diambil, program dimulai ulang.'); process.exit(1); }
}, 5000);
process.on('unhandledRejection', e => log('Error:', e && e.message ? e.message : e));
