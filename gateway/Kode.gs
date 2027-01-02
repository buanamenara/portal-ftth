/**
 * GATEWAY - FTTH Project Control Portal (PT Buana Menara Indonesia)
 * Project Apps Script terpisah: hanya login + menu. Portal dibuka di dalam halaman PWA (GitHub Pages)
 * supaya banner Google Apps Script tidak muncul, dan Portal FTTH ikut masuk otomatis lewat tiket sekali pakai.
 *
 * Login dicek ke sheet USERS yang sama dengan Portal FTTH
 * (kolom: Username, Password, Nama, Role, Area, Status).
 *
 * Deploy: Deploy > Manage deployments > Edit > Version: New version > Deploy.
 * Akses web app: Execute as "Me", Who has access "Anyone".
 */

var CONFIG = {
  USERS_SPREADSHEET_ID: '1S8c7A0hPZrJ4bHH6UuUfHY8mkBPvadubtlEV1VuZdHA',   // spreadsheet "RPM BMI - BA Pekerjaan", sheet USERS
  USERS_SHEET_NAME: 'USERS',
  // Login, login gagal dan logout dicatat di tab LOG HISTORY spreadsheet Portal FTTH (Sumber "Gateway").
  LOG_SPREADSHEET_ID: '1KblZFDIcG6Jbbo6gy2Mh0vpgEzsgfUhMcwg5A5qtSME',
  LOG_SHEET_NAME: 'LOG HISTORY',
  // Halaman PWA yang memuat portal di dalam bingkainya (index.html, ?p=<portal>&t=<tiket>).
  SHELL_URL: 'https://buanamenara.github.io/portal-ftth/',
  PORTALS: {
    ftth: { title: 'Portal FTTH', desc: 'Submit BOQ, BA Transaksi, Rekap BA, Saldo Gudang, BA Pekerjaan RPM', sso: true },
    waspang: { title: 'Portal Waspang', desc: 'Daily Report EMR, progres BOQ, dokumentasi foto lapangan', sso: true }
  },
  // Portal yang boleh dibuka tiap role (kolom Role di sheet USERS). Urutan pertama = portal utama role itu.
  ROLE_PORTALS: {
    rpm: ['ftth', 'waspang'],
    admin: ['ftth'],
    waspang: ['waspang', 'ftth'],
    koordinator: ['ftth', 'waspang']   // Admin + Waspang untuk satu region (kolom Area)
  },
  SESSION_TTL: 21600,   // detik; batas maksimal CacheService (6 jam)
  TICKET_TTL: 120       // detik; tiket masuk otomatis ke portal ber-sso, sekali pakai
};

function doGet(e) {
  // Dipanggil server Portal FTTH / Waspang (UrlFetchApp) untuk menukar tiket dengan username, role dan nama. Tiket langsung dihapus secara atomik.
  if (e && e.parameter && e.parameter.sso_verify) {
    var t = String(e.parameter.sso_verify), out = { ok: false };
    if (/^[A-Za-z0-9]{32,80}$/.test(t)) {
      var lock = LockService.getScriptLock(), locked = false;
      try { locked = lock.tryLock(3000); } catch (le) {}
      try {
        var cache = CacheService.getScriptCache(), v = cache.get('tk_' + t);
        if (v) {
          cache.remove('tk_' + t);
          // Tiket menyimpan username, role dan nama sejak dibuat (tanpa membaca sheet USERS lagi, supaya portal cepat terbuka).
          var info = null;
          try { info = JSON.parse(v); } catch (err) { /* tiket versi lama: hanya username */ }
          if (info && info.u) {
            out = { ok: true, username: info.u, role: info.role || '', name: info.name || '' };
          } else {
            var r = findUser_(v);
            out = { ok: true, username: v, role: r ? String(r[3]).trim().toLowerCase() : '', name: r ? String(r[2]).trim() : '' };
          }
        }
      } finally {
        if (locked) { try { lock.releaseLock(); } catch (re) {} }
      }
    }
    return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
  }
  return HtmlService.createHtmlOutputFromFile('Form')
    .setTitle('FTTH Project Control Portal - Buana Menara Indonesia')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

var GW_USERS_CACHE_KEY_ = 'gwUsers_v1';
function loadUsersMap_(bypassCache) {
  var cache = CacheService.getScriptCache();
  if (!bypassCache) {
    try {
      var hit = cache.get(GW_USERS_CACHE_KEY_);
      if (hit) return JSON.parse(hit);
    } catch (e) {}
  }
  var sh = SpreadsheetApp.openById(CONFIG.USERS_SPREADSHEET_ID).getSheetByName(CONFIG.USERS_SHEET_NAME);
  if (!sh) throw new Error('Sheet USERS tidak ditemukan. Hubungi admin.');
  var lastRow = sh.getLastRow();
  var rows = lastRow >= 2 ? sh.getRange(2, 1, lastRow - 1, 6).getValues() : [];
  var map = {};
  for (var i = 0; i < rows.length; i++) {
    var k = String(rows[i][0]).trim().toLowerCase();
    if (k && !(k in map)) map[k] = rows[i];
  }
  try { cache.put(GW_USERS_CACHE_KEY_, JSON.stringify(map), 300); } catch (e) {}
  return map;
}

function findUser_(username, segar) {
  var uname = String(username || '').trim().toLowerCase();
  if (!uname) return null;
  var map = loadUsersMap_(!!segar);
  if (segar) return map[uname] || null;
  if (map[uname]) return map[uname];
  // User baru mungkin baru saja ditambahkan ke sheet: segarkan cache sekali
  map = loadUsersMap_(true);
  return map[uname] || null;
}

function randomId_() { return Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, ''); }

// Dipanggil dari halaman: google.script.run.loginUser(username, password).
// Password dibandingkan persis seperti di Portal FTTH; username tidak peka huruf besar/kecil.
function loginUser(username, password) {
  var unameRaw = String(username || '').trim();
  var pass = String(password || '');
  if (!unameRaw || !pass) throw new Error('Username dan password wajib diisi.');
  var cache = CacheService.getScriptCache();
  var rlKey = 'gw_fail_' + unameRaw.toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 48);
  var fails = Number(cache.get(rlKey) || 0);
  if (fails >= 8) {
    Utilities.sleep(1500);
    throw new Error('Terlalu banyak percobaan gagal. Coba lagi dalam 5 menit.');
  }
  // Login selalu membaca sheet USERS langsung (bukan cache 5 menit), supaya password baru dan akun nonaktif langsung berlaku.
  var r = findUser_(unameRaw, true);
  var aktif = r && (String(r[5]).trim().toLowerCase() || 'aktif') !== 'nonaktif';
  if (r && String(r[1]) === pass && aktif) {
    try { cache.remove(rlKey); } catch (e) {}
    var role = String(r[3]).trim().toLowerCase(), name = String(r[2]).trim() || String(r[0]).trim();
    if (!(CONFIG.ROLE_PORTALS[role] || []).length) {
      logGateway_(name, role, 'Login gagal', 'role belum diberi akses portal');
      throw new Error('Role "' + role + '" belum diberi akses portal. Hubungi admin.');
    }
    var sid = randomId_();
    cache.put('sid_' + sid, String(r[0]).trim(), CONFIG.SESSION_TTL);
    logGateway_(name, role, 'Login', String(r[0]).trim());
    return { sid: sid, name: name, role: role, area: String(r[4]).trim() };
  }
  try { cache.put(rlKey, String(fails + 1), 300); } catch (e) {}
  // Password yang diketik tidak pernah dicatat; hanya username dan alasannya.
  logGateway_(unameRaw.slice(0, 60), r ? String(r[3]).trim().toLowerCase() : '', 'Login gagal',
    !r ? 'username tidak terdaftar' : (!aktif ? 'akun nonaktif' : 'password salah'));
  Utilities.sleep(1500);   // memperlambat tebak-tebakan password
  throw new Error('Username atau password salah.');
}

// Dipanggil saat tombol Keluar ditekan (atau ?logout=1 dari portal lain): sesi di server diakhiri dan dicatat.
function logoutUser(sid) {
  var cache = CacheService.getScriptCache();
  var uname = /^[A-Za-z0-9]{32,80}$/.test(String(sid || '')) ? cache.get('sid_' + sid) : null;
  if (!uname) return { ok: true };
  cache.remove('sid_' + sid);
  var r = null;
  try { r = findUser_(uname); } catch (e) { /* tetap dicatat dengan username */ }
  logGateway_(r ? (String(r[2]).trim() || uname) : uname, r ? String(r[3]).trim().toLowerCase() : '', 'Logout', uname);
  return { ok: true };
}

var LOG_RESET_ROWS = 550;
// LOG HISTORY dimulai lagi dari nol setiap kali terisi lebih dari LOG_RESET_ROWS baris: baris lama disalin dulu ke
// spreadsheet LOG ARSIP (logArsip_), lalu baris terbaru dipindah ke baris 5 dan baris lainnya dikosongkan (bukan dihapus, supaya
// format dan warna baris tetap). Bila arsip gagal, log tidak dikosongkan (dicoba lagi pada catatan berikutnya).
var LOG_ARSIP_SH = 'LOG ARSIP';
function logRowKey_(r) {
  var t = r[0];
  var ts = t instanceof Date ? Utilities.formatDate(t, 'GMT+08:00', 'yyyy-MM-dd HH:mm') : String(t || '').trim();
  return [ts, String(r[1] || '').trim(), String(r[2] || '').trim(), String(r[3] || '').trim(),
    String(r[4] || '').trim(), String(r[5] || '').trim()].join('|');
}
function logRowPlain_(r) {
  return r.map(function (v) { return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v; });
}
function logResetIfFull_(sh) {
  if (sh.getLastRow() - 4 <= LOG_RESET_ROWS) return;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) return;
  try {
    SpreadsheetApp.flush();
    var row = sh.getLastRow();
    if (row - 4 <= LOG_RESET_ROWS) return;
    var raw = sh.getRange(5, 1, row - 4, 6).getValues();
    var nonEmpty = raw.filter(function (r) {
      return r.some(function (v) { return v !== '' && v !== null; });
    });
    if (nonEmpty.length <= LOG_RESET_ROWS) {
      sh.getRange(5, 1, row - 4, 6).clearContent();
      if (nonEmpty.length) {
        sh.getRange(5, 1, nonEmpty.length, 6).setValues(nonEmpty.map(logRowPlain_));
        sh.getRange(5, 1, nonEmpty.length, 1).setNumberFormat('dd mmm yyyy HH:mm');
      }
      return;
    }
    var keepN = Math.min(10, nonEmpty.length - 1);
    var toArchive = nonEmpty.slice(0, nonEmpty.length - keepN);
    var toKeep = nonEmpty.slice(nonEmpty.length - keepN);
    if (!logArsip_(toArchive)) return;
    SpreadsheetApp.flush();
    var rowAfter = sh.getLastRow();
    if (rowAfter > row) {
      var extra = sh.getRange(row + 1, 1, rowAfter - row, 6).getValues().filter(function (r) {
        return r.some(function (v) { return v !== '' && v !== null; });
      });
      toKeep = toKeep.concat(extra);
    }
    sh.getRange(5, 1, Math.max(rowAfter, row) - 4, 6).clearContent();
    if (toKeep.length) {
      sh.getRange(5, 1, toKeep.length, 6).setValues(toKeep.map(logRowPlain_));
      sh.getRange(5, 1, toKeep.length, 1).setNumberFormat('dd mmm yyyy HH:mm');
    }
  } finally {
    try { lock.releaseLock(); } catch (e) {}
  }
}

// Salin baris log terisi ke bawah tab LOG ARSIP di spreadsheet terpisah "LOG ARSIP - Portal BMI"
// dengan deduplikasi terhadap 700 baris terakhir arsip agar aman walau beberapa project merotasi bersamaan.
var LOG_ARSIP_SS_ID = '1PT42Ioq2FsMyDkIciHOFev4cSYirHagRkpBi4qEQNOk';
function logArsip_(rows) {
  if (!rows || !rows.length) return true;
  try {
    var ss = SpreadsheetApp.openById(LOG_ARSIP_SS_ID), ar = ss.getSheetByName(LOG_ARSIP_SH);
    if (!ar) {
      ar = ss.insertSheet(LOG_ARSIP_SH);
      ar.getRange(1, 1, 1, 6).setValues([['Waktu', 'Sumber', 'User', 'Peran', 'Aksi', 'Detail']]).setFontWeight('bold');
      ar.setFrozenRows(1);
    }
    var arLast = ar.getLastRow(), seen = {};
    if (arLast >= 2) {
      var tailStart = Math.max(2, arLast - 699);
      ar.getRange(tailStart, 1, arLast - tailStart + 1, 6).getValues().forEach(function (r) {
        if (r.some(function (v) { return v !== '' && v !== null; })) seen[logRowKey_(r)] = true;
      });
    }
    var vals = [];
    rows.forEach(function (r) {
      if (!r.some(function (v) { return v !== '' && v !== null; })) return;
      var k = logRowKey_(r);
      if (seen[k]) return;
      seen[k] = true;
      vals.push(logRowPlain_(r));
    });
    if (!vals.length) return true;
    var start = ar.getLastRow() + 1;
    if (ar.getMaxRows() < start + vals.length - 1) ar.insertRowsAfter(ar.getMaxRows(), start + vals.length - 1 - ar.getMaxRows());
    ar.getRange(start, 1, vals.length, 6).setValues(vals);
    ar.getRange(start, 1, vals.length, 1).setNumberFormat('dd mmm yyyy HH:mm');
    ar.getRange(start, 1, vals.length, 6).setVerticalAlignment('middle');
    ar.getRange(start, 6, vals.length, 1).setWrap(true);
    return true;
  } catch (e) { console.error('LOG ARSIP: ' + e); return false; }
}

// Satu baris di LOG HISTORY (Waktu | Sumber | User | Peran | Aksi | Detail). Teks yang diawali = + - @ diberi ' supaya
// tidak jadi rumus. Gagal mencatat tidak boleh menggagalkan login.
function logGateway_(user, peran, aksi, detail) {
  try {
    var sh = SpreadsheetApp.openById(CONFIG.LOG_SPREADSHEET_ID).getSheetByName(CONFIG.LOG_SHEET_NAME);
    if (!sh) return;
    var plain = function (v) { v = String(v || ''); return /^[=+\-@]/.test(v) ? "'" + v : v; };
    sh.appendRow([new Date(), 'Gateway', plain(user), peran || '', aksi, plain(String(detail || '').slice(0, 200))]);
    var row = sh.getLastRow(), w = Math.min(10, Math.max(1, row - 4));
    // Format 10 baris terakhir saja (baris lain bisa ditulis bersamaan oleh pemicu edit/portal lain).
    sh.getRange(row - w + 1, 1, w, 1).setNumberFormat('dd mmm yyyy HH:mm');
    sh.getRange(row - w + 1, 1, w, 6).setVerticalAlignment('middle').setWrap(true);
    logResetIfFull_(sh);
  } catch (e) { console.error('LOG HISTORY: ' + e); }
}

// Daftar portal untuk sesi ini, dengan tautan ke halaman PWA. Portal ber-sso membawa tiket baru sekali pakai.
// Dipanggil saat menu tampil dan diperbarui berkala oleh halaman (tiket berlaku TICKET_TTL detik).
function portalLinks(sid) {
  var cache = CacheService.getScriptCache();
  var uname = /^[A-Za-z0-9]{32,80}$/.test(String(sid || '')) ? cache.get('sid_' + sid) : null;
  // Baca status user segar agar akun yang baru dinonaktifkan atau diubah role-nya langsung berlaku.
  var r = uname ? findUser_(uname, true) : null;
  if (!r || (String(r[5]).trim().toLowerCase() || 'aktif') === 'nonaktif') {
    if (uname) { try { cache.remove('sid_' + sid); } catch (e) {} }
    throw new Error('Sesi habis. Silakan login lagi.');
  }
  var role = String(r[3]).trim().toLowerCase(), keys = CONFIG.ROLE_PORTALS[role] || [];
  var info = JSON.stringify({ u: String(uname), role: role, name: String(r[2]).trim() });
  var out = [];
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i], p = CONFIG.PORTALS[k];
    if (!p) continue;
    var href = CONFIG.SHELL_URL + '?p=' + k;
    if (p.sso) {
      var t = randomId_();
      cache.put('tk_' + t, info, CONFIG.TICKET_TTL);
      href += '&t=' + t;
    }
    out.push({ key: k, title: p.title, desc: p.desc, href: href });
  }
  return out;
}

var RPC_ALLOWLIST_ = {
  loginUser: loginUser,
  logoutUser: logoutUser,
  portalLinks: portalLinks
};

// Endpoint JSON RPC untuk tampilan HTML di GitHub Pages (fetch POST text/plain tanpa CORS preflight).
function doPost(e) {
  var out;
  try {
    var req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var fn = req && req.fn && Object.prototype.hasOwnProperty.call(RPC_ALLOWLIST_, req.fn) ? RPC_ALLOWLIST_[req.fn] : null;
    if (!fn) throw new Error('Fungsi tidak diizinkan: ' + (req && req.fn));
    var args = Array.isArray(req.args) ? req.args : [];
    out = { ok: true, result: fn.apply(null, args) };
  } catch (err) {
    out = { ok: false, error: (err && err.message) ? err.message : String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}
