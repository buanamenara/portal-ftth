var CONFIG = {
  WASPANG_SPREADSHEET_ID: "1ZlSlITeC9zi-m894gQYUUn4YMfP6_8B_Jtep5a33OjA",
  DOKUMENTASI_FOLDER_ID: "1xY7LSgaZDiD4YvCGd2FW164IFVdtYGqZ", // folder "DOKUMENTASI FTTH" di Google Drive
  // Laporan otomatis ke grup WhatsApp lewat gateway Fonnte (api.fonnte.com). Baru terkirim bila Script Properties
  // FONNTE_TOKEN dan WA_TARGET sudah diisi (lihat waConfig_); false = matikan semua kiriman WA.
  WA_GATEWAY_ENABLED: true,
  // Gateway FTTH Project Control Portal: menukar tiket sekali pakai dengan username & role (untuk mengenali akun RPM).
  GATEWAY_URL: "https://script.google.com/macros/s/AKfycby4nXXb8JKdAJodp6MdrNfdmNODiCdWr4ouZPKOP6w4wz1tDZLCSqe11eeU9oHYgmVxeQ/exec",
  // Spreadsheet Portal FTTH: daftar site (Name) dan SOW di portal Waspang diambil dari tab DATA BASE.
  FTTH_SPREADSHEET_ID: "1KblZFDIcG6Jbbo6gy2Mh0vpgEzsgfUhMcwg5A5qtSME",
  // "BA Gudang BMI - Pengaturan dan Register" (Portal FTTH: Script Property BAG_SS_ID): REGISTER dipakai perintah bot hapusba.
  BAG_SPREADSHEET_ID: "19Li5_8RSoaq8-l3wJj5fYmDfRTFShozJ-1pbiKWLaPY",
  // Spreadsheet "RPM BMI - BA Pekerjaan": kritik & saran dari Portal Waspang masuk ke tab KRITIK DAN SARAN,
  // tempat yang sama dengan masukan dari Portal FTTH.
  SARAN_SPREADSHEET_ID: "1S8c7A0hPZrJ4bHH6UuUfHY8mkBPvadubtlEV1VuZdHA",
  SARAN_SHEET_NAME: "KRITIK DAN SARAN",
  // Aktivitas Portal Waspang ikut dicatat di tab LOG HISTORY spreadsheet Portal FTTH (tempat yang sama dengan log Portal FTTH).
  LOG_SHEET_NAME: "LOG HISTORY"
};

function doGet(e) {
  if (e && e.parameter && e.parameter.api === 'json') {
    // Cek kesehatan sungguhan: spreadsheet FTTH, Waspang, RPM BMI dan folder dokumentasi benar-benar dibuka.
    var cek = wsHealth_(), err = wsErrHariIni_();
    return ContentService.createTextOutput(JSON.stringify({
      status: cek.ok ? "online" : "gangguan",
      message: cek.ok ? "Portal Waspang & Daily Report EMR aktif. Semua spreadsheet terhubung." : "Gangguan: " + cek.masalah.join('; '),
      targetDriveFolder: "DOKUMENTASI FTTH",
      checks: cek.items,
      errorsToday: err.n,
      lastError: err.items.length ? err.items[err.items.length - 1] : null
    })).setMimeType(ContentService.MimeType.JSON);
  }
  return withSites_(HtmlService.createHtmlOutputFromFile('Form'))
    .setTitle('Portal Waspang & Daily Report EMR')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  var result, payload = null;
  try {
    payload = JSON.parse(e.postData.contents);
    WS_TZ_ = payload;   // zona waktu HP pengirim (tzOff), dipakai wsTz_()
    switch (payload.action) {
      case 'UPLOAD_PHOTOS':
        result = uploadWaspangPhotos_(payload);
        break;
      case 'UPLOAD_PHOTO_CHUNK':
        result = uploadWaspangPhotoChunk_(payload);
        break;
      case 'UPLOAD_PHOTOS_FINALIZE':
        result = finalizeWaspangPhotos_(payload);
        break;
      case 'UPLOAD_STATUS':
        result = uploadStatus_(payload);
        break;
      case 'CREATE_SITE_FOLDERS':
        result = createSiteFoldersInDrive_(payload);
        break;
      case 'DAILY_REPORT':
        result = sendDailyReportEMR_(payload);
        break;
      case 'SYNC_BOQ_EXCEL':
        result = syncMasterBoqToSheet_(payload.clusters);
        break;
      case 'SSO_LOGIN':
        result = ssoLogin_(payload.ticket);
        break;
      case 'GET_TOTALS':
        result = getTotals_(payload);
        break;
      case 'SET_TOTAL':
        result = setTotalByRpm_(payload);
        break;
      case 'GET_CLUSTER':
        result = getClusterData_(payload);
        break;
      case 'SET_DONE':
        result = setDone_(payload);
        break;
      case 'DELETE_BOQ':
        result = deleteBoqPlan_(payload);
        break;
      case 'GET_SITES':
        result = getSites_();
        break;
      case 'SARAN':
        result = kirimSaran_(payload);
        break;
      case 'WA_PULL':
        result = waPull_(payload);
        break;
      case 'WA_FILE':
        result = waFile_(payload);
        break;
      case 'WA_DONE':
        result = waDone_(payload);
        break;
      case 'WA_CMD':
        result = waCmd_(payload);
        break;
      default:
        result = { status: 'error', message: 'Action tidak dikenali: ' + payload.action };
    }
    if (result && result.status === 'success') logWaspang_(payload, result);
    else if (result && result.status === 'error') wsErrCatat_(payload.action, result.message);
  } catch (err) {
    result = { status: 'error', message: err.toString() };
    wsErrCatat_(payload && payload.action, err.toString());
  }
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

// Spreadsheet dan judul kolom dibuka/dibaca sekali per permintaan (satu GET_CLUSTER dulu membuka spreadsheet 2x
// dan membaca baris judul 4x). Variabel global Apps Script mulai kosong lagi di tiap permintaan.
var wsSsMemo_ = null, wsHeadMemo_ = {}, wsSheetMemo_ = {}, wsBoqDataMemo_ = null, wsDailyRowsMemo_ = {};

function getSheetCached_(name, header) {
  if (wsSheetMemo_[name]) return wsSheetMemo_[name];
  return (wsSheetMemo_[name] = sheetWithHeader_(name, header));
}

function clusterCacheKey_(prefix, cluster, sow) {
  var ck = totalsClusterKey_(cluster || '');
  var sw = (normSow_(sow) || sowFromId_(cluster) || 'cluster').toLowerCase();
  return prefix + '_' + ck + '_' + sw;
}

function getCachedBoqPlan_(cluster, sow) {
  try {
    var key = clusterCacheKey_('boq_p', cluster, sow);
    var raw = CacheService.getScriptCache().get(key);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return null;
}

function putCachedBoqPlan_(cluster, sow, plan) {
  if (!plan) return;
  try {
    var key = clusterCacheKey_('boq_p', cluster, sow);
    CacheService.getScriptCache().put(key, JSON.stringify(plan), 600); // 10 menit
  } catch (e) {}
}

function getCachedClusterTotals_(cluster, sow) {
  try {
    var key = clusterCacheKey_('cl_tot', cluster, sow);
    var raw = CacheService.getScriptCache().get(key);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return null;
}

function putCachedClusterTotals_(cluster, sow, t) {
  if (!t) return;
  try {
    var key = clusterCacheKey_('cl_tot', cluster, sow);
    CacheService.getScriptCache().put(key, JSON.stringify(t), 300); // 5 menit
  } catch (e) {}
}

function getCachedLegacyTotals_(cluster, sow) {
  try {
    var key = clusterCacheKey_('leg_tot', cluster, sow);
    var raw = CacheService.getScriptCache().get(key);
    if (raw) return JSON.parse(raw);
  } catch (e) {}
  return null;
}

function putCachedLegacyTotals_(cluster, sow, leg) {
  if (!leg) return;
  try {
    var key = clusterCacheKey_('leg_tot', cluster, sow);
    CacheService.getScriptCache().put(key, JSON.stringify(leg), 21600); // 6 jam
  } catch (e) {}
}

function invalidateClusterCache_(cluster, sow) {
  try {
    var cache = CacheService.getScriptCache();
    var ck = totalsClusterKey_(cluster || '');
    var sw = (normSow_(sow) || sowFromId_(cluster) || 'cluster').toLowerCase();
    cache.remove('cl_tot_' + ck + '_' + sw);
    cache.remove('cl_tot_' + ck + '_cluster');
    cache.remove('cl_tot_' + ck + '_');
    cache.remove('boq_p_' + ck + '_' + sw);
    cache.remove('boq_p_' + ck + '_cluster');
    cache.remove('boq_p_' + ck + '_');
  } catch (e) {}
  wsBoqDataMemo_ = null;
  wsDailyRowsMemo_ = {};
}
// Zona waktu HP/PC pengirim: tzOff = menit di depan UTC (dikirim halaman). Tanpa tzOff (halaman lama): zona spreadsheet.
// -> {id: 'GMT+08:00', label: 'WITA'} untuk Utilities.formatDate dan teks yang dicatat.
var WS_TZ_ = null, TZ_LABELS_ = { '420': 'WIB', '480': 'WITA', '540': 'WIT' };
function wsTz_() {
  var p = WS_TZ_ || {}, off = p.tzOff !== undefined && p.tzOff !== null && p.tzOff !== '' ? Number(p.tzOff) : NaN;
  if (!(isFinite(off) && Math.abs(off) <= 840 && off % 15 === 0)) {
    var z = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'Z');   // mis. +0800
    off = (z.charAt(0) === '-' ? -1 : 1) * (Number(z.substr(1, 2)) * 60 + Number(z.substr(3, 2)));
  }
  var a = Math.abs(off), sign = off < 0 ? '-' : '+';
  var hm = ('0' + Math.floor(a / 60)).slice(-2) + ':' + ('0' + (a % 60)).slice(-2);
  return { id: 'GMT' + sign + hm, label: TZ_LABELS_[String(off)] || 'UTC' + sign + hm };
}

function getWaspangSpreadsheet_() {
  return wsSsMemo_ || (wsSsMemo_ = SpreadsheetApp.openById(CONFIG.WASPANG_SPREADSHEET_ID));
}

// ===================== TABEL DI SPREADSHEET WASPANG =====================
// Kolom dicari dari judul di baris 1 (huruf besar/kecil dan teks dalam kurung diabaikan),
// jadi isian selalu masuk ke kolom yang benar walau urutan kolom di sheet diubah.

var MATERIAL_HEADERS_ = ['Pole 7/4 (NP 7m + 4")', 'Pole 7/3 (NP 7m + 3")', 'Pole 7/2,5 (NP 7m + 2,5")', 'Pole 9/4 (NP 9m + 4")',
  'Digging Pole', 'Casting Pole', 'Cable 24C', 'Cable 36C', 'Cable 48C', 'Cable 96C', 'Cable 144C', 'Sling Wire 6mm',
  'HDPE 40/30 (40/34)', 'FDT 48', 'FDT 72', 'FAT (16 Port)', 'JC 48 C', 'JC 144 C', 'Suspension 48', 'Suspension 144',
  'Pole Clamp', 'Dead End', 'Dead End 144', 'Slack Hanger', 'Plat Belt', 'Stopping', 'Buldogrip'];
// Rincian Item = volume per item portal (item per line terpisah), Selesai = item yang sudah ditandai selesai.
var MASTER_BOQ_HEADER_ = ['No', 'Cluster Name', 'SOW'].concat(MATERIAL_HEADERS_).concat(['Rincian Item', 'Selesai']);
// Rincian Item mencatat angka per item portal, mis. "Cable 24C Line A = 3; FAT Line B = 1", supaya Total per line
// tetap terbaca walau kolom materialnya digabung. Ringkasan Pencapaian = satu baris item yang dikerjakan hari itu;
// Teks Laporan (paling kanan) = daftar lengkap Today/Total/Plan seperti di pesan laporan.
var DAILY_REPORT_HEADER_ = ['Timestamp', 'Tanggal', 'Cluster Name', 'SOW', 'Start Implementation', 'Topology', 'Subcont', 'PIC',
  'Manpower', 'Jam Kerja', 'Ringkasan Pencapaian', 'Today Activity'].concat(MATERIAL_HEADERS_).concat(['Rincian Item', 'Teks Laporan']);
var PHOTO_LOG_HEADER_ = ['Timestamp', 'Tanggal Pelaporan', 'Site Name', 'SOW', 'Mandor', 'Nama Waspang', 'Kategori Pekerjaan',
  'Subfolder / FAT', 'Nama File', 'Koordinat GPS', 'Link Maps', 'Link Foto Drive', 'Link Folder Drive', 'Catatan Lapangan', 'Status WhatsApp'];

// Item portal -> kolom material (judul yang sudah dinormalkan). Item per line (Cable 24C Line A, FAT Line B, ...)
// masuk ke kolom material yang sama dan dijumlahkan.
var MATERIAL_COLUMNS_ = {
  pole_7_4: 'pole 7/4', pole_7_3: 'pole 7/3', pole_7_25: 'pole 7/2,5', pole_9_4: 'pole 9/4',
  digging_hole: 'digging pole', casting_pole: 'casting pole',
  cable_24c: 'cable 24c', cable_36c: 'cable 36c', cable_48c: 'cable 48c', cable_96c: 'cable 96c', cable_144c: 'cable 144c',
  slingwire_6mm: 'sling wire 6mm', hdpe_40_34: 'hdpe 40/30', fdt_48: 'fdt 48', fdt_72: 'fdt 72', fat: 'fat',
  jc_48: 'jc 48 c', jc_144: 'jc 144 c', suspension_48: 'suspension 48', suspension_144: 'suspension 144',
  pole_clam: 'pole clamp', dead_end: 'dead end', dead_end_144: 'dead end 144', slack_hanger: 'slack hanger',
  plat_belt: 'plat belt', stopping: 'stopping', buldogrip: 'buldogrip'
};

function normHeader_(h) {
  return String(h || '').toLowerCase().replace(/\s*\(.*$/, '').replace(/\s+/g, ' ').trim();
}

// {idx: {judul: indeks kolom}, width: jumlah kolom}
function sheetHeader_(sh) {
  var memoKey = 'h' + sh.getSheetId();
  if (wsHeadMemo_[memoKey]) return wsHeadMemo_[memoKey];
  var width = sh.getLastColumn();
  var head = width ? sh.getRange(1, 1, 1, width).getValues()[0] : [];
  var idx = {};
  head.forEach(function (v, i) {
    var k = normHeader_(v);
    if (k && !(k in idx)) idx[k] = i;
  });
  return (wsHeadMemo_[memoKey] = { idx: idx, width: head.length });
}

// Sheet dengan judul kolom `header`: dibuat bila belum ada; judul yang belum ada ditambahkan di kanan.
function sheetWithHeader_(name, header) {
  var ss = getWaspangSpreadsheet_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    sh.setFrozenRows(1);
    return sh;
  }
  var h = sheetHeader_(sh);
  header.forEach(function (title) {
    if (!(normHeader_(title) in h.idx)) {
      if (h.width + 1 > sh.getMaxColumns()) sh.insertColumnsAfter(sh.getMaxColumns(), 1);
      sh.getRange(1, h.width + 1).setValue(title).setFontWeight('bold');
      h.idx[normHeader_(title)] = h.width++;
    }
  });
  return sh;
}

// Satu baris sesuai judul kolom: values = {judul: isi}; judul yang tidak ada di sheet diabaikan.
function rowByHeader_(h, values) {
  var row = [];
  for (var i = 0; i < h.width; i++) row.push('');
  Object.keys(values).forEach(function (k) {
    var c = h.idx[normHeader_(k)];
    if (c !== undefined) row[c] = values[k];
  });
  return row;
}

// Key item per line, boleh dengan nomor FDT (site dengan dua FDT atau lebih): "cable_48c_line_a_fdt2" ->
// {base: 'cable_48c', line: 'a', fdt: '2'}; key lain -> {base: key, line: '', fdt: ''}.
function splitItemKey_(key) {
  var k = String(key || '').trim().toLowerCase(), m = k.match(/^(.*)_line_([a-d])(?:_fdt(\d+))?$/);
  return m ? { base: m[1], line: m[2], fdt: m[3] || '' } : { base: k, line: '', fdt: '' };
}

function materialColumn_(key) {
  return MATERIAL_COLUMNS_[splitItemKey_(key).base] || '';
}

// {key item: angka} -> {kolom material: jumlah}
function sumByMaterial_(byKey) {
  var out = {};
  Object.keys(byKey || {}).forEach(function (k) {
    var col = materialColumn_(k), n = Number(byKey[k]) || 0;
    if (col && n) out[col] = (out[col] || 0) + n;
  });
  return out;
}

function getOrCreateFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return parent.createFolder(name);
}

function getOrCreateFolderPath_(rootFolder, pathStr) {
  var parts = String(pathStr || '').split('/').map(function (s) { return s.trim(); }).filter(Boolean);
  if (parts.length && /^dokumentasi ftth$/i.test(parts[0])) {
    parts = parts.slice(1);
  }
  var folder = rootFolder;
  for (var i = 0; i < parts.length; i++) {
    folder = getOrCreateFolder_(folder, parts[i]);
  }
  return folder;
}

// ===================== CREATE_SITE_FOLDERS =====================

function createSiteFoldersInDrive_(payload) {
  var siteName = String(payload.siteName || '').trim();
  if (!siteName) {
    return { status: 'error', message: 'Nama site tidak boleh kosong.' };
  }
  var fatCounts = payload.fatCounts || {};

  var docRoot = DriveApp.getFolderById(CONFIG.DOKUMENTASI_FOLDER_ID);
  var siteFolder = getOrCreateFolder_(docRoot, siteName);

  // Folder Line (penarikan kabel) tidak dibuat lagi; Line A-D hanya ada di Elektrik (FAT).
  var elektrikFolder = getOrCreateFolder_(siteFolder, 'Elektrik');
  var elTypes = ['Terbuka & Tertutup', 'OPM 1:8'];
  elTypes.forEach(function (elType) {
    var elTypeFolder = getOrCreateFolder_(elektrikFolder, elType);
    ['A', 'B', 'C', 'D'].forEach(function (lineLetter) {
      var count = parseInt(fatCounts[lineLetter], 10) || 0;
      for (var n = 1; n <= count; n++) {
        var fatId = lineLetter + (n < 10 ? '0' + n : String(n));
        getOrCreateFolder_(elTypeFolder, fatId);
      }
    });
  });

  var poleViewFolder = getOrCreateFolder_(siteFolder, 'Pole view');
  ['A', 'B', 'C', 'D'].forEach(function (lineLetter) {
    var count = parseInt(fatCounts[lineLetter], 10) || 0;
    for (var n = 1; n <= count; n++) {
      var fatId = lineLetter + (n < 10 ? '0' + n : String(n));
      getOrCreateFolder_(poleViewFolder, fatId);
    }
  });
  getOrCreateFolder_(siteFolder, 'Implementasi');
  getOrCreateFolder_(siteFolder, 'Opname Lapangan');

  return {
    status: 'success',
    siteFolderUrl: siteFolder.getUrl(),
    sowFolderUrl: siteFolder.getUrl()
  };
}

// ===================== UPLOAD_PHOTOS =====================

function uploadWaspangPhotos_(payload) {
  var files = payload.files || [];
  if (!files.length) {
    return { status: 'error', message: 'Tidak ada file untuk diupload.' };
  }

  var docRoot = DriveApp.getFolderById(CONFIG.DOKUMENTASI_FOLDER_ID);
  var targetFolder = getOrCreateFolderPath_(docRoot, payload.subPath);

  var blobs = [], saved = [];
  files.forEach(function (f) {
    var raw = f.imageBase64 || '';
    var m = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+|application\/pdf);base64,(.*)$/);
    var mime = m ? m[1] : 'image/jpeg';
    var b64 = m ? m[2] : raw;
    var blob = Utilities.newBlob(Utilities.base64Decode(b64), mime, f.fileName || (mime === 'application/pdf' ? 'dokumen.pdf' : 'foto.jpg'));
    var file = targetFolder.createFile(blob);
    blobs.push(blob);
    saved.push({ name: file.getName(), url: file.getUrl(), file: file });
  });

  var caption = buildWaspangPhotoCaption_(payload);
  var grupKey = botGrupSite_(payload.siteName, payload.sow);
  var grupOff = botGrupMati_(grupKey);
  var waOk = grupOff ? 'GRUP_OFF' : sendWaspangPhotosToWhatsApp_(blobs, saved, caption, grupKey);
  logWaspangPhotoToSheet_(payload, targetFolder.getUrl(), saved, waOk);

  var res = { status: 'success', folderUrl: targetFolder.getUrl(), waSent: waOk === true, waStatus: waOk === 'GRUP_OFF' ? 'GRUP_OFF' : (waOk ? 'SENT_WA' : 'GAGAL_WA') };
  uploadStatusSet_(payload.uploadId, res);
  return res;
}

// Pastikan folder/file Drive benar-benar berada di bawah folder DOKUMENTASI FTTH (mencegah akses/tulis ID Drive arbitrary).
function isDriveItemUnderRoot_(item, rootId) {
  if (!item || !rootId) return false;
  try {
    if (item.getId && item.getId() === rootId) return true;
    var queue = [item], seen = {}, depth = 0;
    while (queue.length && depth < 12) {
      depth++;
      var next = [];
      for (var i = 0; i < queue.length; i++) {
        var cur = queue[i];
        var parents = cur.getParents ? cur.getParents() : null;
        while (parents && parents.hasNext()) {
          var p = parents.next(), pid = p.getId();
          if (pid === rootId) return true;
          if (!seen[pid]) { seen[pid] = 1; next.push(p); }
        }
      }
      queue = next;
    }
  } catch (e) {}
  return false;
}

function uploadWaspangPhotoChunk_(payload) {
  var files = payload.files || [];
  if (!files.length) {
    return { status: 'error', message: 'Tidak ada file pada paket ini.' };
  }
  var uid = String(payload.uploadId || '').replace(/[^\w-]/g, '').slice(0, 60);
  var cidx = String(payload.chunkIdx == null ? '' : payload.chunkIdx).replace(/[^\w-]/g, '').slice(0, 16);
  var cacheKey = (uid && cidx !== '') ? ('upch_' + uid + '_' + cidx) : '';
  var lock = LockService.getScriptLock(), locked = false;
  try { locked = lock.tryLock(30000); } catch (le) {}
  try {
    if (cacheKey) {
      try {
        var cached = CacheService.getScriptCache().get(cacheKey);
        if (cached) return JSON.parse(cached);
      } catch (e) {}
    }

    var targetFolder = null;
    if (payload.folderId) {
      try {
        var cand = DriveApp.getFolderById(String(payload.folderId));
        if (cand && !cand.isTrashed() && isDriveItemUnderRoot_(cand, CONFIG.DOKUMENTASI_FOLDER_ID)) {
          targetFolder = cand;
        }
      } catch (e) { targetFolder = null; }
    }
    if (!targetFolder) {
      var docRoot = DriveApp.getFolderById(CONFIG.DOKUMENTASI_FOLDER_ID);
      targetFolder = getOrCreateFolderPath_(docRoot, payload.subPath);
    }

    var saved = [];
    files.forEach(function (f) {
      var raw = f.imageBase64 || '';
      var m = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+|application\/pdf);base64,(.*)$/);
      var mime = m ? m[1] : 'image/jpeg';
      var b64 = m ? m[2] : raw;
      var blob = Utilities.newBlob(Utilities.base64Decode(b64), mime, f.fileName || (mime === 'application/pdf' ? 'dokumen.pdf' : 'foto.jpg'));
      var file = targetFolder.createFile(blob);
      saved.push({ id: file.getId(), name: file.getName(), url: file.getUrl() });
    });

    var res = { status: 'success', folderId: targetFolder.getId(), folderUrl: targetFolder.getUrl(), saved: saved };
    if (cacheKey) {
      try { CacheService.getScriptCache().put(cacheKey, JSON.stringify(res), 21600); } catch (e) {}
    }
    return res;
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (re) {} }
  }
}

function finalizeWaspangPhotos_(payload) {
  var lock = LockService.getScriptLock(), locked = false;
  try { locked = lock.tryLock(30000); } catch (le) {}
  try {
    var prev = uploadStatus_(payload);
    if (prev && prev.found && prev.status === 'success') return prev;

    var list = payload.savedFiles || [];
    if (!list.length) {
      return { status: 'error', message: 'Daftar file hasil unggah kosong.' };
    }
    var folderUrl = String(payload.folderUrl || '');
    if (!folderUrl && payload.folderId) {
      try {
        var fdr = DriveApp.getFolderById(String(payload.folderId));
        if (fdr && isDriveItemUnderRoot_(fdr, CONFIG.DOKUMENTASI_FOLDER_ID)) folderUrl = fdr.getUrl();
      } catch (e) {}
    }
    var usePc = waPcMode_();
    var blobs = [], saved = [], missingFiles = 0;
    list.forEach(function (item) {
      var fid = String(item.id || '').trim();
      if (!fid) return;
      var fObj = null;
      try {
        fObj = DriveApp.getFileById(fid);
        if (fObj.isTrashed() || !isDriveItemUnderRoot_(fObj, CONFIG.DOKUMENTASI_FOLDER_ID)) { missingFiles++; return; }
        if (!usePc) blobs.push(fObj.getBlob());
      } catch (e) {
        missingFiles++;
        console.error('finalizeWaspangPhotos_ file tidak ditemukan/akses ditolak: ' + fid + ' - ' + e);
        return;
      }
      saved.push({
        name: String(item.name || fObj.getName() || 'foto.jpg'),
        url: String(item.url || ('https://drive.google.com/file/d/' + fid + '/view')),
        file: fObj
      });
    });
    if (!saved.length) {
      return { status: 'error', message: 'Tidak ada file valid untuk diselesaikan' + (missingFiles ? ' (' + missingFiles + ' file tidak ditemukan/tidak sah di folder Dokumentasi).' : '.') };
    }

    var caption = buildWaspangPhotoCaption_(payload);
    var grupKey = botGrupSite_(payload.siteName, payload.sow);
    var grupOff = botGrupMati_(grupKey);
    var waOk = grupOff ? 'GRUP_OFF' : sendWaspangPhotosToWhatsApp_(blobs, saved, caption, grupKey);
    logWaspangPhotoToSheet_(payload, folderUrl, saved, waOk);

    var res = { status: 'success', folderUrl: folderUrl, count: saved.length, waSent: waOk === true, waStatus: waOk === 'GRUP_OFF' ? 'GRUP_OFF' : (waOk ? 'SENT_WA' : 'GAGAL_WA') };
    uploadStatusSet_(payload.uploadId, res);
    return res;
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (re) {} }
  }
}

// HP bisa kehilangan koneksi ("Load failed" di iPhone) saat server masih menyimpan foto. Hasil upload disimpan 6 jam per
// uploadId dari HP, lalu HP menanyakannya (UPLOAD_STATUS) supaya tidak menampilkan gagal / mengirim ulang foto yang sudah masuk.
function uploadStatusSet_(id, res) {
  id = String(id || '').replace(/[^\w-]/g, '').slice(0, 60);
  if (id) try { CacheService.getScriptCache().put('upl_' + id, JSON.stringify(res), 21600); } catch (e) {}
}

function uploadStatus_(payload) {
  var id = String(payload.uploadId || '').replace(/[^\w-]/g, '').slice(0, 60);
  var raw = id ? CacheService.getScriptCache().get('upl_' + id) : null;
  if (!raw) return { status: 'success', found: false };
  var res = JSON.parse(raw);
  res.found = true;
  return res;
}

function buildWaspangPhotoCaption_(payload) {
  var reg = '';   // Region site dari kolom Region DATA BASE (kosong untuk nama site baru / Region belum diisi)
  try { var km = botKotaMap_(), n = botNamaKey_(siteName_(payload.siteName)); reg = km.regKey[n + '|' + String(payload.sow || '').toLowerCase()] || km.regName[n] || ''; } catch (e) {}
  var caption = "📌 *LAPORAN WASPANG - PT. BUANA MENARA INDONESIA*\n" +
    "━━━━━━━━━━━━━━━━━━━━\n" +
    "🏷️ *Site Name* : `" + (payload.siteName || '') + "`\n" +
    "📋 *SOW*       : `" + (payload.sow || '') + "`\n" +
    (reg ? "🌏 *Region*    : `" + reg + "`\n" : '') +
    "🚧 *Progress*  : `" + (payload.progressText || '') + "`\n" +
    "👤 *Waspang*   : " + (payload.waspang || '');
  if (payload.notes) {
    caption += "\n📝 *Catatan*:\n" + payload.notes;
  }
  return caption;
}

// ===================== WHATSAPP (FONNTE) =====================
// Laporan ke grup WhatsApp (satu-satunya grup tujuan laporan sejak Telegram dihapus 18-10-2026). Semua fungsi di sini
// tidak pernah melempar error: bila flag mati, token/tujuan kosong, atau Fonnte gagal, foto tetap tersimpan di Drive
// dan laporan tetap tercatat di sheet.
// Token dan tujuan TIDAK ditulis di kode (repo ini publik). Simpan di Script Properties:
//   FONNTE_TOKEN : token perangkat dari dashboard fonnte.com (setelah nomor WA disambungkan lewat scan QR)
//   WA_SEND_FILES: isi "true" setelah paket Fonnte berbayar (Super ke atas) aktif: foto/PDF dikirim langsung ke grup.
//                  Kosong = paket gratis (yang diam-diam membuang file): foto/PDF dikirim sebagai link Google Drive.
//   WA_TARGET    : nama grup WA persis seperti di WhatsApp, ID grup (120363xxxxxxxxxxxx@g.us) atau nomor 62xxx;
//                  boleh beberapa, pisahkan koma
function waConfig_() {
  if (!CONFIG.WA_GATEWAY_ENABLED) return null;
  try {
    var props = PropertiesService.getScriptProperties();
    var token = props.getProperty('FONNTE_TOKEN'), target = props.getProperty('WA_TARGET');
    if (!token || !target) return null;
    target = waResolveTarget_(token, target);
    var files = String(props.getProperty('WA_SEND_FILES') || '').trim().toLowerCase() === 'true';
    return target ? { token: token, target: target, files: files } : null;
  } catch (e) {
    console.error('WA config error: ' + e);
    return null;
  }
}

// Nama grup -> ID grup lewat daftar grup Fonnte (disimpan 6 jam). ID grup dan nomor dipakai apa adanya.
function waResolveTarget_(token, target) {
  var cache = CacheService.getScriptCache(), groups = null;
  return target.split(',').map(function (t) {
    t = t.trim();
    if (!t || /@g\.us$/.test(t) || /^\+?[\d\s-]+$/.test(t)) return t;
    var key = 'wa_grp_' + Utilities.base64EncodeWebSafe(t.toLowerCase()).slice(0, 200);
    var id = cache.get(key);
    if (id) return id;
    if (!groups) groups = waGroups_(token, false);
    var hit = waFindGroup_(groups, t);
    if (!hit) { groups = waGroups_(token, true); hit = waFindGroup_(groups, t); }
    if (!hit) { console.error('Grup WA tidak ditemukan di Fonnte: ' + t); return ''; }
    cache.put(key, hit.id, 21600);
    return hit.id;
  }).filter(Boolean).join(',');
}

function waFindGroup_(groups, name) {
  var n = name.toLowerCase();
  return groups.filter(function (g) { return String(g.name || '').trim().toLowerCase() === n; })[0] || null;
}

// Daftar grup nomor WA di Fonnte ({id, name}); refresh = minta Fonnte membaca ulang grup dari WhatsApp dulu.
function waGroups_(token, refresh) {
  var opt = { method: 'post', headers: { Authorization: token }, muteHttpExceptions: true };
  if (refresh) UrlFetchApp.fetch('https://api.fonnte.com/fetch-group', opt);
  var json = {};
  try { json = JSON.parse(UrlFetchApp.fetch('https://api.fonnte.com/get-whatsapp-group', opt).getContentText()) || {}; } catch (e) {}
  return json.data || [];
}

// Teks laporan -> format WhatsApp: *tebal* dan _miring_ tetap; `kode` jadi teks biasa (di WA tampil sebagai huruf
// mesin ketik); garis pemisah dipendekkan; tautan [teks](url) jadi "teks (url)"; garis miring pelindung (\_ \* \[) dibuang.
function waText_(text) {
  return String(text || '')
    .replace(/\[([^\]]*)\]\((https?:[^)\s]+)\)/g, '$1 ($2)')
    .replace(/(^|[^\\])`+/g, '$1')
    .replace(/[━─]{15,}/g, '━━━━━━━━━━━━━━')   // garis pemisah dipendekkan supaya muat satu baris di gelembung WA HP
    .replace(/\\([_*`\[\]])/g, '$1');
}

// `teks` = kotak kode di WhatsApp (huruf seragam, mudah disalin). Ditulis \` karena waText_ membuang ` biasa.
function waKode_(t) { return '\\`' + String(t) + '\\`'; }

// Satu kiriman ke Fonnte (teks, atau satu file dengan teks sebagai keterangan). -> true bila diterima.
function waSend_(wa, message, blob) {
  try {
    var payload = { target: wa.target, message: waText_(message) };
    if (blob) {
      payload.file = blob;
      payload.filename = blob.getName();
    }
    var res = UrlFetchApp.fetch('https://api.fonnte.com/send', {
      method: 'post', headers: { Authorization: wa.token }, payload: payload, muteHttpExceptions: true
    });
    var json = {};
    try { json = JSON.parse(res.getContentText()) || {}; } catch (e) {}
    if (json.status !== true) console.error('Fonnte send error: ' + (json.reason || res.getResponseCode()));
    return json.status === true;
  } catch (err) {
    console.error('Fonnte send error: ' + err);
    return false;
  }
}

// Foto / PDF Dokumentasi Lapangan. Script Property WA_SEND_FILES (paket berbayar): keterangan ikut pada file pertama, file lain
// menyusul satu per satu. Paket gratis: satu pesan berisi keterangan laporan + link tiap file. -> true bila terkirim.
function sendWaspangPhotosToWhatsApp_(blobs, saved, caption, grup) {
  if (waPcMode_()) return waEnqueue_(caption, saved, grup);
  var wa = waConfig_();
  if (!wa) return false;
  if (wa.files && blobs.length) {
    // File > 4 MB, atau file yang ditolak Fonnte (mis. paket gratis tidak bisa kirim file), dikirim sebagai link
    // Drive di akhir; keterangan laporan ikut di sana bila belum terkirim bersama file.
    var rest = [], captionSent = false, refused = false;
    blobs.forEach(function (blob, i) {
      if (!refused && blob.getBytes().length <= 4 * 1024 * 1024) {
        if (waSend_(wa, captionSent ? '' : caption, blob)) { captionSent = true; return; }
        refused = true;   // satu file ditolak: sisanya langsung jadi link, tidak dicoba satu per satu
      }
      rest.push(saved[i]);
    });
    return rest.length ? sendWaLinks_(wa, captionSent ? '' : caption, rest) : true;
  }
  return sendWaLinks_(wa, caption, saved);
}

// Link Drive dibuka untuk "siapa saja yang memegang link" supaya anggota grup tanpa akses Drive bisa melihatnya.
function sendWaLinks_(wa, caption, saved) {
  var links = saved.map(function (f, i) {
    try { f.file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); }
    catch (e) { console.error('WA share link error: ' + e); }
    return (i + 1) + '. ' + f.url;
  });
  return waSend_(wa, (caption ? caption + '\n\n' : '') + '📷 *Foto / dokumen*:\n' + links.join('\n'));
}

function sendDailyReportToWhatsApp_(text, grup) {
  if (waPcMode_()) {
    var ok = waEnqueue_(text, [], grup);
    if (ok) try { botStikerLapor_(grup); } catch (e) { console.error('Stiker laporan: ' + e); }
    return ok;
  }
  var wa = waConfig_();
  return wa ? waSend_(wa, text) : false;
}

// Jalankan dari editor Apps Script (pilih fungsi > Run) setelah FONNTE_TOKEN diisi: daftar grup WA nomor itu
// muncul di Execution log. WA_TARGET cukup diisi nama grupnya; ID grup juga boleh. Tidak bergantung pada flag.
function waListGroups() {
  var token = PropertiesService.getScriptProperties().getProperty('FONNTE_TOKEN');
  if (!token) throw new Error('FONNTE_TOKEN belum diisi di Script Properties.');
  var groups = waGroups_(token, true);
  groups.forEach(function (g) { console.log(g.name + '  ->  ' + g.id); });
  if (!groups.length) console.log('Fonnte belum mengirim daftar grup. Coba lagi sebentar lagi.');
}

// Kirim satu pesan uji ke WA_TARGET (setelah flag dinyalakan dan Script Properties diisi).
function waTest() {
  if (waPcMode_()) {
    console.log(waEnqueue_('✅ Tes Portal Waspang: laporan WhatsApp lewat laptop sudah tersambung.', []) ? 'Masuk antrean laptop.' : 'Gagal, lihat log.');
    return;
  }
  var wa = waConfig_();
  if (!wa) throw new Error('WhatsApp belum aktif: cek WA_GATEWAY_ENABLED, FONNTE_TOKEN dan WA_TARGET.');
  console.log(waSend_(wa, '✅ Tes Portal Waspang: laporan WhatsApp otomatis sudah tersambung.') ? 'Terkirim.' : 'Gagal, lihat log.');
}

// ===================== WHATSAPP LEWAT LAPTOP 24 JAM =====================
// Pengganti Fonnte tanpa biaya: program di folder wa-gateway (repo) berjalan di laptop yang menyala 24 jam dan menautkan
// nomor WA laporan seperti WhatsApp Web. Portal hanya menaruh laporan di antrean (Script Properties "waq_..."); laptop
// mengambilnya tiap beberapa detik (WA_PULL, WA_FILE), mengirim ke grup, lalu melapor (WA_DONE). Laptop yang menghubungi
// portal, jadi tidak perlu IP publik atau port terbuka. Bila laptop mati, laporan menunggu dan terkirim saat laptop menyala
// lagi (paling lama 3 hari). Script Properties:
//   WA_MODE      : "pc" = pakai laptop; kosong = Fonnte seperti biasa (FONNTE_TOKEN, WA_TARGET di atas).
//   WA_PC_SECRET : kata sandi acak minimal 16 huruf, sama persis dengan "secret" di config.json laptop.
var WAQ_PREFIX_ = 'waq_', WAQ_MAX_TRY_ = 5, WAQ_MAX_AGE_MS_ = 3 * 24 * 3600 * 1000;

function waPcMode_() {
  if (!CONFIG.WA_GATEWAY_ENABLED) return false;
  try {
    return String(PropertiesService.getScriptProperties().getProperty('WA_MODE') || '').trim().toLowerCase() === 'pc';
  } catch (e) {
    return false;
  }
}

// Laporan (teks + file Drive yang sudah tersimpan) ke antrean laptop. -> true bila masuk antrean.
function waEnqueue_(text, saved, grup) {
  try {
    if (botGrupMati_(grup || '')) return false;   // IRIS dimatikan di grup ini (data tetap aman di sheet & Drive)
    var now = Date.now();
    var cleanText = waText_(text).slice(0, 6000);   // satu Script Property maksimal 9 KB
    var allFiles = (saved || []).map(function (f) { return { id: f.file.getId(), name: f.name }; });
    var props = PropertiesService.getScriptProperties();
    var rnd = Math.floor(Math.random() * 1e6);
    var firstJob = { t: now, n: 0, last: 0, grup: grup || '', text: cleanText, files: allFiles };
    if (JSON.stringify(firstJob).length <= 8500 || !allFiles.length) {
      props.setProperty(WAQ_PREFIX_ + now + '_' + rnd, JSON.stringify(firstJob));
      return true;
    }
    // Bila daftar file sangat banyak sehingga JSON > 8,5 KB, pecah aman per paket agar tidak kena batas 9 KB Script Property.
    var part = [], partIdx = 0;
    var flushPart = function () {
      if (!part.length && partIdx > 0) return;
      var job = { t: now + partIdx, n: 0, last: 0, grup: grup || '', text: partIdx === 0 ? cleanText : '', files: part };
      props.setProperty(WAQ_PREFIX_ + (now + partIdx) + '_' + rnd + '_' + partIdx, JSON.stringify(job));
      part = []; partIdx++;
    };
    allFiles.forEach(function (fi) {
      var probe = { t: now + partIdx, n: 0, last: 0, grup: grup || '', text: partIdx === 0 ? cleanText : '', files: part.concat([fi]) };
      if (part.length && JSON.stringify(probe).length > 8500) flushPart();
      part.push(fi);
    });
    flushPart();
    return true;
  } catch (e) {
    console.error('WA antrean error: ' + e);
    return false;
  }
}

function waPcAuth_(p) {
  var s = PropertiesService.getScriptProperties().getProperty('WA_PC_SECRET') || '';
  if (s.length < 16 || String(p.secret || '') !== s) throw new Error('Akses gateway ditolak.');
}

function waJob_(key) {
  key = String(key || '');
  if (key.indexOf(WAQ_PREFIX_) !== 0) return null;
  var raw = PropertiesService.getScriptProperties().getProperty(key);
  try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}

// Maksimal 3 laporan terlama yang siap dikirim. Laporan yang gagal ditunda 1, 2, 3, ... menit sebelum dicoba lagi.
// Mendukung auto-failover 2-arah Primary <-> Backup dengan LockService, job lease (anti kirim dobel), dan
// grace period anti cache-eviction (tanpa memakan slot Script Properties, memakai CacheService):
//   - Gateway utama (role = 'primary', bawaan) mencatat detak jantung wa_primary_seen.
//   - Gateway cadangan (role = 'backup') diam di mode standby selama server utama aktif < failoverTimeout (bawaan 180 dtk).
//   - Bila server utama mati > failoverTimeout, cadangan otomatis mengambil alih & melapor ke WA_OWNER.
//   - Kedua node menerima status peer (peerOnline, peerId, peerAgeSec) untuk pantauan 2 arah.
function waPull_(p) {
  waPcAuth_(p);
  var cache = CacheService.getScriptCache(), now = Date.now();
  var role = String(p.role || 'primary').toLowerCase() === 'backup' ? 'backup' : 'primary';
  var inst = String(p.instance || role).replace(/[^\w.-]/g, '').slice(0, 32) || role;
  var timeoutSec = Math.max(30, Math.min(600, Number(p.failoverTimeout) || 180));
  var lock = LockService.getScriptLock();
  var locked = false;
  try { locked = lock.tryLock(5000); } catch (e) {}
  try {
    var prevRole = String(cache.get('wa_active_role') || '');
    var prim = null, bak = null;
    try { prim = JSON.parse(cache.get('wa_primary_seen') || 'null'); } catch (e) {}
    try { bak = JSON.parse(cache.get('wa_backup_seen') || 'null'); } catch (e) {}
    var primAgeSec = prim && prim.t ? Math.max(0, Math.floor((now - prim.t) / 1000)) : null;
    var bakAgeSec = bak && bak.t ? Math.max(0, Math.floor((now - bak.t) / 1000)) : null;

    if (role === 'primary') {
      cache.put('wa_primary_seen', JSON.stringify({ t: now, id: inst }), 21600);
      cache.remove('wa_prim_miss_at');
      cache.put('wa_active_role', 'primary', 21600);
      prim = { t: now, id: inst };
      primAgeSec = 0;
      if (prevRole === 'backup' || cache.get('wa_failover_notified') === '1') {
        var propsRec = PropertiesService.getScriptProperties(), allRec = propsRec.getProperties();
        // Batalkan antrean notif failover_on yang kebetulan belum sempat terkirim saat primary sudah langsung pulih.
        Object.keys(allRec).forEach(function (k) {
          if (k.indexOf(WAQ_PREFIX_) === 0 && /_failover_on$/.test(k)) propsRec.deleteProperty(k);
        });
        var wasNotified = cache.get('wa_failover_notified') === '1';
        cache.remove('wa_failover_notified');
        var ownerJ = botOwnerJid_();
        if (ownerJ && wasNotified) {
          propsRec.setProperty(WAQ_PREFIX_ + now + '_failover_ok', JSON.stringify({
            t: now, n: 0, last: 0, files: [], to: ownerJ, grup: '', mentions: [],
            text: waText_('✦ ✅ *Server Utama IRIS Pulih*\nServer utama (*' + inst + '*) kembali online. Server cadangan otomatis kembali ke mode standby.')
          }));
        }
      }
    } else {
      cache.put('wa_backup_seen', JSON.stringify({ t: now, id: inst }), 21600);
      if (cache.get('wa_bak_known') !== inst) {
        try {
          var propsBak = PropertiesService.getScriptProperties();
          if (propsBak.getProperty('BOT_GW_BAK_ID') !== inst) propsBak.setProperty('BOT_GW_BAK_ID', inst);
          cache.put('wa_bak_known', inst, 21600);
        } catch (e) {}
      }
      bak = { t: now, id: inst };
      bakAgeSec = 0;
      if (prim && primAgeSec !== null && primAgeSec < timeoutSec) {
        cache.remove('wa_prim_miss_at');
        return {
          status: 'success', active: false, standby: true, role: 'backup',
          primaryAgeSec: primAgeSec, primaryId: prim.id || 'primary',
          peerRole: 'primary', peerId: prim.id || 'primary', peerAgeSec: primAgeSec, peerOnline: true,
          jobs: [], grup: botGrupMap_(), grupUtama: botGrupNama_('')
        };
      }
      // Guard anti CacheService eviction: bila prim=null (cache baru direset Google), tunggu 1 grace window
      // (maks 45 dtk) agar primary yang masih hidup punya kesempatan memperbarui detak jantungnya.
      if (!prim && prevRole !== 'backup') {
        var missAt = Number(cache.get('wa_prim_miss_at') || 0);
        var graceSec = Math.min(45, Math.max(20, Math.floor(timeoutSec / 3)));
        if (!missAt) {
          cache.put('wa_prim_miss_at', String(now), 300);
          return {
            status: 'success', active: false, standby: true, role: 'backup',
            primaryAgeSec: null, primaryId: '',
            peerRole: 'primary', peerId: '', peerAgeSec: null, peerOnline: false,
            jobs: [], grup: botGrupMap_(), grupUtama: botGrupNama_('')
          };
        }
        if (Math.floor((now - missAt) / 1000) < graceSec) {
          return {
            status: 'success', active: false, standby: true, role: 'backup',
            primaryAgeSec: Math.floor((now - missAt) / 1000), primaryId: '',
            peerRole: 'primary', peerId: '', peerAgeSec: Math.floor((now - missAt) / 1000), peerOnline: false,
            jobs: [], grup: botGrupMap_(), grupUtama: botGrupNama_('')
          };
        }
      }
      cache.put('wa_active_role', 'backup', 21600);
      if (prevRole !== 'backup') {
        cache.put('wa_failover_notified', '1', 21600);
        var ownerB = botOwnerJid_();
        if (ownerB) {
          var ketOff = prim && primAgeSec !== null ? ' (' + primAgeSec + ' dtk)' : '';
          PropertiesService.getScriptProperties().setProperty(WAQ_PREFIX_ + now + '_failover_on', JSON.stringify({
            t: now, n: 0, last: 0, files: [], to: ownerB, grup: '', mentions: [],
            text: waText_('✦ ⚡ *Failover IRIS Aktif*\nServer utama offline' + ketOff + '. Server cadangan (*' + inst + '*) otomatis mengambil alih.')
          }));
        }
      }
    }

    cache.put('wa_pc_seen', new Date(now).toISOString(), 21600);
    try { botJadwal_(); } catch (e) { console.error('Jadwal bot: ' + e); }
    var props = PropertiesService.getScriptProperties(), all = props.getProperties(), jobs = [];
    Object.keys(all).filter(function (k) { return k.indexOf(WAQ_PREFIX_) === 0; }).sort().forEach(function (k) {
      if (jobs.length >= 3) return;
      var j;
      try { j = JSON.parse(all[k]); } catch (e) { props.deleteProperty(k); return; }
      if (j.due && j.due > now) return;   // pengingat bot yang belum waktunya
      if (!j.to && botGrupMati_(j.grup || '')) { props.deleteProperty(k); return; }   // grup dimatikan: jangan kirim antrean grup
      if (now - Math.max(j.t, j.due || 0) > WAQ_MAX_AGE_MS_) {
        console.error('Laporan WA kedaluwarsa (laptop mati > 3 hari), dibuang: ' + k);
        props.deleteProperty(k);
        return;
      }
      if (j.n && now - j.last < j.n * 60000) return;
      // Job lease 90 dtk: mencegah node lain menarik & mengirim ulang job yang sedang dikirim node ini.
      var claimKey = 'wa_claim_' + k.slice(WAQ_PREFIX_.length).slice(0, 80);
      var claimedBy = cache.get(claimKey);
      if (claimedBy && claimedBy !== inst) return;
      cache.put(claimKey, inst, 90);
      jobs.push({ key: k, text: j.text, files: j.files, to: j.to || '', grup: j.grup || '', mentions: j.mentions || [] });
    });
    var peerIsPrimary = role === 'backup';
    var peerRec = peerIsPrimary ? prim : bak;
    var peerAge = peerIsPrimary ? primAgeSec : bakAgeSec;
    var peerOnline = peerRec && peerAge !== null ? peerAge < Math.max(timeoutSec, 180) : false;
    return {
      status: 'success', active: true, standby: false, role: role,
      takeover: role === 'backup',
      primaryAgeSec: primAgeSec,
      peerRole: peerIsPrimary ? 'primary' : 'backup',
      peerId: (peerRec && peerRec.id) || '',
      peerAgeSec: peerAge,
      peerOnline: peerOnline,
      jobs: jobs, grup: botGrupMap_(), grupUtama: botGrupNama_('')
    };   // grup region -> nama grup WA; nama region grup utama (panel gateway)
  } finally {
    if (locked) try { lock.releaseLock(); } catch (e) {}
  }
}

// Isi satu file dari laporan di antrean (hanya file yang memang ada di laporan itu).
function waFile_(p) {
  waPcAuth_(p);
  var j = waJob_(p.key);
  if (!j || !(j.files || []).some(function (f) { return f.id === p.id; })) throw new Error('File tidak ada di antrean.');
  var file = DriveApp.getFileById(p.id), blob = file.getBlob();
  return { status: 'success', name: file.getName(), mime: blob.getContentType(), base64: Utilities.base64Encode(blob.getBytes()) };
}

function waDone_(p) {
  waPcAuth_(p);
  var lock = LockService.getScriptLock(), locked = false;
  try { locked = lock.tryLock(10000); } catch (le) {}
  try {
    var props = PropertiesService.getScriptProperties(), key = String(p.key || ''), j = waJob_(key);
    try { CacheService.getScriptCache().remove('wa_claim_' + key.slice(WAQ_PREFIX_.length).slice(0, 80)); } catch (e) {}
    if (!j) return { status: 'success' };
    if (p.ok) {
      props.deleteProperty(key);
      return { status: 'success' };
    }
    j.n = (j.n || 0) + 1;
    j.last = Date.now();
    if (j.n >= WAQ_MAX_TRY_) {
      console.error('Laporan WA dibuang setelah ' + j.n + 'x gagal: ' + key + ' - ' + String(p.error || '').slice(0, 300));
      props.deleteProperty(key);
    } else {
      props.setProperty(key, JSON.stringify(j));
    }
    return { status: 'success' };
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (re) {} }
  }
}

// Jalankan dari editor: kapan laptop terakhir mengambil antrean dan berapa laporan yang masih menunggu.
function waPcStatus() {
  var seen = CacheService.getScriptCache().get('wa_pc_seen');
  var waiting = Object.keys(PropertiesService.getScriptProperties().getProperties())
    .filter(function (k) { return k.indexOf(WAQ_PREFIX_) === 0; }).length;
  console.log('Laptop terakhir terlihat: ' + (seen || 'belum pernah / > 6 jam lalu') + '. Laporan menunggu: ' + waiting + '.');
}

// ===================== BOT WHATSAPP (PERINTAH PENDEK, TANPA AI) =====================
// Laptop gateway meneruskan pesan yang masuk ke nomor laporan (WA_CMD) dan mengirim balik jawabannya.
// Di grup laporan perintah diawali "!" (mis. "!stok cable"), supaya obrolan biasa tidak dijawab bot.
// Di chat pribadi ke nomor laporan, hanya nomor di Script Property WA_OWNER (pisahkan koma, format 62812...) yang
// dilayani, boleh tanpa "!". Perintah pribadi (catat, ingatkan) hanya untuk WA_OWNER. Pesan dari nomor lain diabaikan.
// Pengingat masuk ke antrean waq_ yang sama dengan laporan (field to + due), jadi ikut terkirim saat laptop mengambil antrean.
var BOT_TZ_ = { id: 'GMT+08:00', label: 'WITA' };   // jam pengingat dan "hari ini" mengikuti WITA (Banjarmasin)
var BOT_NOTE_SHEET_ = 'CATATAN BOT', BOT_NOTE_HEADER_ = ['Timestamp', 'Dari', 'Catatan'];

function waOwner_(from) {
  var list = String(PropertiesService.getScriptProperties().getProperty('WA_OWNER') || '').split(',')
    .map(function (s) { return s.replace(/\D/g, ''); }).filter(Boolean);
  var f = String(from || '').replace(/\D/g, '');
  return !!f && list.indexOf(f) >= 0;
}

// p = {secret, chat: 'group' | 'dm', from: nomor pengirim, fromName, jid: tujuan balasan, text}
// -> {status, reply: teks balasan atau '' (tidak dijawab)}
function waCmd_(p) {
  var lama = BOT_GRUP_CTX_;
  // Perintah dari grup: saring ke region grup itu (hanya bila sudah ada grup region). p.grup = kunci region dari gateway.
  if (p.chat === 'group' && botGrupAktif_()) BOT_GRUP_CTX_ = botGrupDariRegion_(p.grup);
  try { return waCmdIsi_(p); } finally { BOT_GRUP_CTX_ = lama; }
}

var BOT_OWNER_SAPA_RE_ = /^(?:(?:selamat\s+)?(pagi|siang|sore|malam)|halo|hai|hi|tes|test|ping|makasih|terima\s*kasih|thanks|sip|oke|ok|mantap|siap|bos)(?:[\s,!.?]+(?:halo|hai|hi|makasih|terima\s*kasih|thanks|sip|oke|ok|mantap|siap|bos|iris|ya|min|dong|nih|kak|bro|pak|bu|semua))*[!.,?\s]*$/i;

function waCmdIsi_(p) {
  waPcAuth_(p);
  // Anti split-brain & anti balas dobel saat transisi failover/failback (primary <-> backup):
  // 1) Jika backup mengirim WA_CMD saat primary masih aktif (< 45 dtk), tolak diam-diam (kecuali panggilan MCP eksplisit).
  // 2) Deduplikasi msgId selama 90 dtk dengan LockService agar 1 pesan WA tidak pernah dieksekusi 2x oleh dua node.
  if (!p.mcp) {
    var cmdCache = CacheService.getScriptCache();
    var reqRole = String(p.role || '').toLowerCase();
    if (reqRole === 'backup' && cmdCache.get('wa_active_role') === 'primary') {
      var primSeen = null;
      try { primSeen = JSON.parse(cmdCache.get('wa_primary_seen') || 'null'); } catch (e) {}
      if (primSeen && primSeen.t && Date.now() - primSeen.t < 45000) {
        return { status: 'success', reply: '', standby: true };
      }
    }
    var msgId = String(p.msgId || '').replace(/[^\w.:-]/g, '').slice(0, 80);
    if (msgId) {
      var dLock = LockService.getScriptLock(), gotD = false;
      try { gotD = dLock.tryLock(3000); } catch (e) {}
      try {
        var dk = 'wacmd_' + msgId;
        if (cmdCache.get(dk)) return { status: 'success', reply: '', dedup: true };
        cmdCache.put(dk, String(p.instance || reqRole || '1').slice(0, 32), 90);
      } finally {
        if (gotD) try { dLock.releaseLock(); } catch (e) {}
      }
    }
  }
  var owner = waOwner_(p.from) || (p.mcp === true && !String(p.from || '').trim()), text = String(p.text || '').trim();
  if (p.chat !== 'group' && !owner) return { status: 'success', reply: '' };
  var hadPrefix = text.charAt(0) === '!' || text.charAt(0) === '/';
  if (hadPrefix) text = text.slice(1).trim();
  // Bila IRIS sedang dimatikan di grup ini, IRIS diam total (kecuali WA_OWNER menyalakan/mengecek via !grup / !iris grup).
  if (p.chat === 'group' && botGrupMati_(p.grup || '')) {
    if (!(owner && hadPrefix && /^(?:(?:iris\s+)?(?:grup|group)\b)/i.test(text))) return { status: 'success', reply: '' };
  }
  if (!hadPrefix && p.chat === 'group') {
    // Pesan grup tanpa "!" yang menyebut IRIS (kata "iris" atau tag nomor IRIS, ditandai gateway): IRIS menyapa balik.
    if (!p.sebut && !/\biris\b/i.test(text)) return { status: 'success', reply: '' };
    var sapa = botSapa_(p, text);
    p.cmd = sapa ? 'sapa' : '';
    if (sapa && p.jid) try { botStikerOto_(botStikerSapa_(text), { to: p.jid }, Date.now() + 300); } catch (e) { console.error('Stiker sapa: ' + e); }
    return { status: 'success', reply: sapa ? waText_('✦ ' + sapa) : '' };
  }
  var m = text.match(/^(\S+)\s*([\s\S]*)$/);
  if (!m) return { status: 'success', reply: '' };
  var cmd = m[1].toLowerCase(), arg = m[2].trim(), out;
  var isOwnerSapaDm = owner && p.chat !== 'group' && !hadPrefix && !p._fromMenu && BOT_OWNER_SAPA_RE_.test(text);
  if (isOwnerSapaDm) {
    BOT_SAPA_PAKSA_ = true;
    try { out = botSapa_(p, text); } finally { BOT_SAPA_PAKSA_ = false; }
    cmd = 'sapa';
  } else switch (cmd) {
    case 'menu':
      if (p.canPoll) return botMenuPoll_(owner, arg, p.chat === 'group');   // gateway baru: kirim polling
      out = botHelp_(owner && p.chat !== 'group'); break;
    case 'pilih':   // pilihan dari polling Menu IRIS (dikirim gateway saat anggota menekan pilihan)
      return botMenuPilih_(p, owner, arg);
    case 'bantu': case 'bantuan': case 'help': case '?':
      out = botHelp_(owner && p.chat !== 'group'); break;
    case 'stok': case 'stock': case 'saldo':
      out = botStok_(arg); break;
    case 'progres': case 'progress':
      out = botProgres_(arg); break;
    case 'rekap': case 'harian':
      out = botRekap_(arg); break;
    case 'site': case 'cari':
      out = botSite_(arg); break;
    case 'tunda': case 'ok':
      out = botTunda_(arg, p.fromName || p.from, cmd === 'ok'); break;
    case 'catat':
      out = owner ? botCatat_(arg, p.fromName || p.from) : ''; break;
    case 'catatan':
      out = owner ? botCatatan_(arg) : ''; break;
    case 'ingatkan':
      out = owner ? botIngatkan_(arg, p.jid) : ''; break;
    case 'pengingat':
      out = owner ? botPengingat_(p.jid) : ''; break;
    case 'permit':
      out = owner ? botPermit_(arg) : ''; break;
    case 'implementasi': case 'impl':
      out = owner ? botImplementasi_(arg) : ''; break;
    case 'tim':
      out = owner ? botTimCmd_(arg) : ''; break;
    case 'grup': case 'group':
      out = owner ? botGrupCmd_(arg, p) : ''; break;
    case 'batas':
      out = owner ? botBatasCmd_(arg) : ''; break;
    case 'stokmin': case 'menipis':
      out = owner ? (botStokMenipis_(true) || 'Tidak ada stok di bawah batas.') : ''; break;
    case 'mingguan':
      out = botMingguan_(Date.now(), arg); break;
    case 'wh':
      out = owner ? botTimCmd_(arg, 'BOT_WH') : ''; break;
    case 'mangkrak':
      out = owner ? ((botMangkrak_(Date.now(), true) || {}).text || 'Tidak ada site aktif yang 3 hari tanpa laporan.') : ''; break;
    case 'boq':
      out = !owner ? '' : /^ok\b/i.test(arg) ? botBoqOk_(arg.replace(/^ok\s*/i, '')) : (botBoqLewat_(Date.now()) || 'Tidak ada item yang melebihi Plan BOQ (di luar site yang sudah di-OK).'); break;
    case 'bulanan':
      out = botBulanan_(Date.now(), arg); break;
    case 'backup':
      out = !owner ? '' : /^(bersih|hapus|rapikan)\b/i.test(arg) ? botBackupBersih_() : botBackup_(true); break;
    case 'pulihkan': case 'pulih':
      out = owner ? botPulih_(true) : ''; break;
    case 'status':
      out = owner ? botStatus_() : ''; break;
    case 'potongan':
      out = botPotongan_(arg); break;
    case 'ba':
      out = botBa_(arg); break;
    case 'belum':
      out = botBelum_(); break;
    case 'foto':
      out = botFoto_(arg); break;
    case 'izin':
      out = botIzin_(arg); break;
    case 'atp':
      out = botAtp_(arg); break;
    case 'rfs':
      out = botRfs_(arg); break;
    case 'mandor':
      out = botMandor_(arg); break;
    case 'tagihan': case 'bapekerjaan': case 'tagihanmandor':
      out = (owner && p.chat !== 'group') ? botTagihanMandor_(arg, false) : ''; break;
    case 'mandorkey':
      out = (owner && p.chat !== 'group') ? botMandorKeyCmd_(arg) : ''; break;
    case 'selisih':
      out = botSelisih_(arg); break;
    case 'log':
      out = owner ? botLog_(arg) : ''; break;
    case 'panduan':
      out = botPanduan_(p, owner, arg); break;
    case 'stokwh':
      out = botStokWh_(p, arg, owner); break;
    case 'hapusba':
      out = botHapusBa_(p, owner, arg); break;
    case 'hapuspesan':
      if (!owner) return { status: 'success', reply: '' };
      return botHapusPesan_(p);
    case 'revisi':
      out = botRevisi_(p, owner, arg); break;
    case 'iris': case 'tanya':   // !iris <pertanyaan> = jawaban AI dari data proyek; admin: iris, iris on/off/kuota/model = pengaturan
      if (cmd === 'iris' && /^(grup|group)\b/i.test(arg)) { out = owner ? botGrupCmd_(arg.replace(/^\S+\s*/, ''), p) : ''; break; }
      if (cmd === 'iris' && BOT_IRIS_KENALAN_.test(arg)) { out = owner ? botPerkenalan_(p, /\bkirim\b/i.test(arg)) : ''; break; }   // khusus admin
      if (cmd === 'iris' && /^sapa\b/i.test(arg)) { out = owner ? botSapaOrang_(p, arg.replace(/^sapa\s*/i, '')) : ''; if (!out) return { status: 'success', reply: '' }; break; }
      if (cmd === 'iris' && /^(stiker|sticker)\b/i.test(arg)) { out = owner ? botStiker_(p, arg.replace(/^\S+\s*/, '')) : ''; if (!out) return { status: 'success', reply: '' }; break; }
      if (cmd === 'iris' && owner && p.chat !== 'group' && !hadPrefix && !p._fromMenu && !BOT_AI_PENGATURAN_.test(arg) && BOT_OWNER_SAPA_RE_.test(arg)) {
        BOT_SAPA_PAKSA_ = true;
        try { out = botSapa_(p, text); } finally { BOT_SAPA_PAKSA_ = false; }
        cmd = 'sapa';
        break;
      }
      out = owner && BOT_AI_PENGATURAN_.test(arg) ? botAiCmd_(arg, p) : botTanya_(p, owner, arg); break;
    case 'setuju':
      out = owner && p.chat !== 'group' ? botStokWhSetuju_(p.fromName || p.from) : ''; break;
    case 'batal':
      out = owner && p.chat !== 'group' ? botStokWhBatal_() : ''; break;
    case 'pagi':   // pratinjau Today's Plan berikutnya: sesudah 07:00 = besok (memakai Daily Report dan tambahan hari ini)
      out = owner ? botPagi_(botWita_(Date.now(), 'HH:mm') < '07:00' ? Date.now() : Date.now() + 864e5) : ''; break;
    case 'sore':
      if (!owner) { out = ''; break; }
      var soreJ = (arg.match(/\b(siang|malam)\b/i) || [])[1];
      soreJ = soreJ ? soreJ.toLowerCase() : '';
      out = /^kirim\b/i.test(arg) ? botSoreKirim_(soreJ) : (botSore_(Date.now(), soreJ).text || 'Semua tim sudah lapor, pengingat ' + soreJ + ' tidak dikirim.'); break;
    default:
      if (owner && p.chat !== 'group' && !hadPrefix && (/^(halo|hai|hi|pagi|siang|sore|malam|tes|test|ping|makasih|terima\s*kasih|thanks|sip|oke|ok|mantap|siap|bos)\b/i.test(text) || /\biris\b/i.test(text))) {
        BOT_SAPA_PAKSA_ = true;
        try { out = botSapa_(p, text); } finally { BOT_SAPA_PAKSA_ = false; }
        cmd = 'sapa';
        break;
      }
      if (owner && /\s+ok$/i.test(text)) { out = botBoqOk_(text.replace(/\s+ok$/i, '').trim()); break; }   // "<site> ok" (BOQ melebihi Plan)
      out = p.chat === 'group' ? '' : (owner ? 'Siap *Bos*, perintah "' + cmd + '" belum ada. Ketik \\`bantu\\` untuk daftar perintah.' : 'Perintah "' + cmd + '" belum ada. Ketik \\`bantu\\` untuk daftar perintah.');
      cmd = '';
  }
  p.cmd = out ? cmd : '';
  if (!out) return { status: 'success', reply: '' };
  // Balasan langsung boleh sampai WA_BALAS_MAX_ huruf dalam satu pesan (tidak lewat Script Properties). Lebih dari itu baru dipecah;
  // bagian berikutnya lewat antrean (maks WA_ANTRE_MAX_ per pesan) ke chat yang sama.
  var full = waText_((/^(pagi|sore|mingguan|bulanan)$/.test(cmd) ? '' : '✦ ') + out);   // contoh pesan jadwal tampil persis seperti di grup
  if (full.length <= WA_BALAS_MAX_ || !p.jid) return { status: 'success', reply: full.slice(0, WA_BALAS_MAX_) };
  var parts = waPecah_(full, WA_BALAS_MAX_), rest = waPecah_(parts.slice(1).join('\n\n').replace(/\n_\(\d+\/\d+\)_/g, ''), WA_ANTRE_MAX_);
  waAntreBagian_(rest, { to: p.jid }, '_lanjut');
  return { status: 'success', reply: parts[0].replace(/_\(1\/\d+\)_$/, '_(bersambung)_') };
}

// ---- Menu IRIS lewat polling WhatsApp: !menu (semua) dan !menu admin (admin). ----
// label = teks pilihan di polling (maks 12, harus unik); cmd = perintah yang dijalankan; tanya = pilihan yang butuh ketikan.
var BOT_MENU_ = [
  { label: '📊 Rekap hari ini', cmd: 'rekap' },
  { label: '📅 Rekap mingguan', cmd: 'mingguan' },
  { label: '🗓️ Rekap bulan ini', cmd: 'bulanan ini' },
  { label: '🏙️ Rekap bulan ini per kota & SOW', cmd: 'bulanan kota sow ini' },
  { label: '📦 Stok gudang', cmd: 'stok' },
  { label: '✂️ Potongan kabel', cmd: 'potongan' },
  { label: '🔎 Cari site', tanya: 'Ketik ' + waKode_('!site <kata>') + '\n_contoh:_ ' + waKode_('!site jati baru') },
  { label: '📈 Progres site', tanya: 'Ketik ' + waKode_('!progres <site>') + '\n_contoh:_ ' + waKode_('!progres jati baru rt 04') },
  { label: '✏️ Revisi Daily Report', tanya: 'Ketik ' + waKode_('!revisi <sebagian nama site>') + ', mis. ' + waKode_('!revisi lawahan') + ' atau ' + waKode_('!revisi 24498 32739') +
    '\nBisa langsung satu pesan: ' + waKode_('!revisi lawahan cable 24c=150') + ' · terkirim dobel: ' + waKode_('!revisi lawahan hapus dobel') },
  { label: '📝 Siapa belum lapor', cmd: 'belum' },
  { label: '📖 Panduan PDF', cmd: 'panduan' },
  { label: '❓ Semua perintah', cmd: 'bantu' }
];
var BOT_MENU_ADMIN_ = [
  { label: '🟢 Status IRIS', cmd: 'status' },
  { label: '🔧 Pulihkan data hilang', cmd: 'pulihkan' },
  { label: '💾 Backup sekarang', cmd: 'backup' },
  { label: '🧹 Buang backup lama', cmd: 'backup bersih' },
  { label: '⚠️ Stok menipis', cmd: 'stokmin' },
  { label: '💤 Site tanpa laporan', cmd: 'mangkrak' },
  { label: '📐 Melebihi Plan BOQ', cmd: 'boq' },
  { label: '🌅 Contoh pesan pagi', cmd: 'pagi' },
  { label: '🌇 Contoh pesan sore', cmd: 'sore' },
  { label: '📝 Catatan terakhir', cmd: 'catatan' },
  { label: '⏰ Daftar pengingat', cmd: 'pengingat' },
  { label: '📜 Log aktivitas portal', cmd: 'log' }
];

function botMenuPoll_(owner, arg, isGroup) {
  var admin = /^admin\b/i.test(arg || '');
  if (admin && (!owner || isGroup)) return { status: 'success', reply: '' };
  var list = admin ? BOT_MENU_ADMIN_ : BOT_MENU_;
  return { status: 'success', reply: '', poll: { name: admin ? '✦ Menu Admin IRIS' : '✦ Menu IRIS', values: list.map(function (x) { return x.label; }) } };
}

function botMenuPilih_(p, owner, label) {
  var it = BOT_MENU_.concat(BOT_MENU_ADMIN_).filter(function (x) { return x.label === label; })[0];
  if (!it) return { status: 'success', reply: '' };   // polling lama yang isinya sudah berubah
  if (BOT_MENU_ADMIN_.indexOf(it) >= 0 && (!owner || p.chat === 'group')) return { status: 'success', reply: '' };
  if (it.tanya) return { status: 'success', reply: waText_('✦ ' + (p.chat === 'group' ? it.tanya : it.tanya.replace(/`!/g, '`'))) };
  var q = {};
  Object.keys(p).forEach(function (k) { q[k] = p[k]; });
  q.text = (p.chat === 'group' ? '!' : '') + it.cmd;
  q._fromMenu = true;
  var r = waCmd_(q);
  p.cmd = q.cmd;
  return r;
}

// ---- !iris <pertanyaan> (alias !tanya): jawaban AI gratis dengan failover otomatis (Gemini -> Groq). ----
// Script Property kunci AI (isi minimal satu di BOT_AI_KEYS atau satuan, jangan ditulis di repo):
//   GEMINI_API_KEY (aistudio.google.com/apikey) - utama, gratis Free Tier tanpa kartu kredit
//   GROQ_API_KEY   (console.groq.com)           - cadangan, gratis selama tersedia
// Pengaturan lain: BOT_AI = 'on' | 'off' (bawaan mati), BOT_AI_KUOTA (pertanyaan/hari, bawaan 500),
// BOT_AI_URUTAN (bawaan 'gemini,groq'), BOT_AI_MODEL (Groq) atau BOT_AI_MODEL_<PROVIDER>. Hitungan harian di BOT_AI_HARI.
// Angka tetap dihitung IRIS dengan fungsi perintah yang sudah ada (progres, rekap, stok, BA); AI hanya merangkai jawaban dari
// data itu. Nomor HP dibuang sebelum data dikirim ke AI. Admin: iris, iris on, iris off, iris tes, iris kunci, iris kuota <n>, iris model, iris urutan.
var BOT_AI_URL_ = 'https://api.groq.com/openai/v1/chat/completions';
var BOT_AI_MODEL_ = 'openai/gpt-oss-120b', BOT_AI_KUOTA_ = 500, BOT_AI_BLOK_MAX_ = 5000, BOT_AI_DATA_MAX_ = 12000;
var BOT_AI_CD_DETIK_ = 180;
var BOT_AI_PROVIDERS_ = [
  { id: 'gemini', nama: 'Gemini', keyProp: 'GEMINI_API_KEY', modelProp: 'BOT_AI_MODEL_GEMINI',
    type: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent',
    model: 'gemini-3.5-flash-lite', fallbackModel: 'gemini-3.8-flash', daftar: 'aistudio.google.com/apikey' },
  { id: 'groq', nama: 'Groq', keyProp: 'GROQ_API_KEY', modelProp: 'BOT_AI_MODEL_GROQ',
    type: 'openai', url: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'openai/gpt-oss-120b', fallbackModel: 'openai/gpt-oss-20b', daftar: 'console.groq.com' }
];
var BOT_AI_PENGATURAN_ = /^((on|off|nyala|mati|aktif|tes|test)|kuota\s+\d+|model\s+\S+(?:\s+\S+)?|urutan\s+\S+|kunci(?:\s+[\s\S]*)?)?$/i;
var BOT_AI_UMUM_ = ['cluster', 'site', 'fwa', 'uplink', 'mainfeeder', 'subfeeder', 'hubfeeder', 'jalan', 'desa', 'kec', 'kel', 'line'];

function botAiKeysMap_(props) {
  var out = {};
  try {
    var j = JSON.parse(String((props && props.getProperty('BOT_AI_KEYS')) || '{}'));
    if (j && typeof j === 'object') {
      Object.keys(j).forEach(function (k) {
        var v = String(j[k] || '').trim();
        // Abaikan placeholder contoh (mis. "ISI_KEY", "gsk_...", "<API_KEY>") agar tidak menimpa kunci asli.
        if (v && !/^(isi_key|your_|<.*>|\.\.\.)|\.\.\.$/.test(v.toLowerCase())) out[String(k).toLowerCase()] = v;
      });
    }
  } catch (e) {}
  return out;
}
function botAiKeyOf_(props, pv) {
  var map = botAiKeysMap_(props);
  return map[pv.id] || String((props && props.getProperty(pv.keyProp)) || '').trim();
}
function botAiDaftar_(props) {
  var raw = String((props && props.getProperty('BOT_AI_URUTAN')) || '').toLowerCase(),
    byId = {}, out = [], seen = {};
  BOT_AI_PROVIDERS_.forEach(function (pv) { byId[pv.id] = pv; });
  if (raw) {
    raw.split(/[,\s>]+/).forEach(function (id) {
      if (byId[id] && !seen[id]) { seen[id] = true; out.push(byId[id]); }
    });
  }
  BOT_AI_PROVIDERS_.forEach(function (pv) {
    if (!seen[pv.id]) { seen[pv.id] = true; out.push(pv); }
  });
  return out;
}
function botAiAktifList_(props) {
  return botAiDaftar_(props).filter(function (pv) { return !!botAiKeyOf_(props, pv); });
}
function botAiAdaKunci_(props) { return botAiAktifList_(props).length > 0; }
function botAiModelOf_(props, pv) {
  var m = String((props && props.getProperty(pv.modelProp)) || '').trim();
  if (!m && pv.id === 'groq') m = String((props && props.getProperty('BOT_AI_MODEL')) || '').trim();
  return m || pv.model;
}
function botAiCatat_(props, q, res) {
  q.n = (Number(q.n) || 0) + 1;
  if (!q.p || typeof q.p !== 'object') q.p = {};
  if (res && res.provider) q.p[res.provider] = (Number(q.p[res.provider]) || 0) + 1;
  if (res && res.nama) q.last = res.nama;
  props.setProperty('BOT_AI_HARI', JSON.stringify(q));
}

// ---- Sapaan: pesan grup yang menyebut IRIS tanpa perintah (mis. "salam kenal IRIS") dijawab sopan + tawaran bantuan. ----
// Jeda per pengirim BOT_SAPA_JEDA_ detik supaya tidak ramai. Tanya IRIS aktif = dijawab AI (memakai kuota), selain itu teks tetap.
var BOT_SAPA_JEDA_ = 120;
function botSapa_(p, text) {
  var cache = CacheService.getScriptCache(), kunci = 'sapa_' + String(p.from || p.fromName || 'x').replace(/\W/g, '').slice(-20);
  if (!BOT_SAPA_PAKSA_) {
    if (cache.get(kunci)) return '';
    cache.put(kunci, '1', BOT_SAPA_JEDA_);
  }
  var isOwner = waOwner_(p.from);
  var props = PropertiesService.getScriptProperties(), nama = isOwner ? 'Bos' : String(p.fromName || '').split(/\s*\|\s*|\s+[-•]\s+/)[0].replace(/[*_~`]/g, '').trim();
  var adaKunci = botAiAdaKunci_(props);
  var bantu = '> Ketik ' + waKode_(p.chat === 'group' ? '!menu' : 'menu') + ' untuk pilihan' + (props.getProperty('BOT_AI') === 'on' && adaKunci ? ', atau ' + waKode_((p.chat === 'group' ? '!' : '') + 'iris <pertanyaan>') + ' untuk tanya apa saja.' : '.');
  if (adaKunci && props.getProperty('BOT_AI') === 'on') {
    var hari = botWita_(Date.now(), 'yyyy-MM-dd'), q = {}, kuota = Number(props.getProperty('BOT_AI_KUOTA')) || BOT_AI_KUOTA_;
    try { q = JSON.parse(props.getProperty('BOT_AI_HARI') || '{}') || {}; } catch (e) {}
    if (q.d !== hari) q = { d: hari, n: 0, p: {} };
    if (kuota - q.n > botAiCadangan_(kuota)) {   // sisa jatah disimpan untuk pertanyaan proyek
      var res = botAiPanggil_(props, String(text).slice(0, 300), '',
        isOwner
          ? 'TUGAS KHUSUS: pimpinanmu (WA_OWNER) menyapamu atau mengajak ngobrol (pesannya di bawah). Selalu panggil dia dengan sebutan "Bos" (jangan panggil nama lain). Balas 1-3 kalimat saja: sopan, hangat, dan sigap, tanggapi isi pesannya dengan wajar, lalu tanyakan apakah ada yang bisa kamu bantu, Bos. Jangan memberi daftar perintah, jangan memakai poin, jangan memakai catatan sumber.'
          : ('TUGAS KHUSUS: anggota grup' + (nama ? ' bernama ' + nama : '') + ' menyebut namamu dalam obrolan (pesannya di bawah). ' +
            'Balas 1-3 kalimat saja: sopan dan hangat, sapa namanya bila ada, tanggapi isi pesannya dengan wajar, lalu tanyakan ' +
            'apakah ada yang bisa kamu bantu. Jangan memberi daftar perintah, jangan memakai poin, jangan memakai catatan sumber.'));
      if (res.ok) {
        botAiCatat_(props, q, res);
        return res.teks.split('\n').slice(0, 4).join('\n') + '\n\n' + bantu;
      }
    }
  }
  return isOwner
    ? ('Siap *Bos*, terima kasih sudah menyapa. 🙏 Ada yang bisa saya bantu, Bos?\n\n' + bantu)
    : ('Halo' + (nama ? ' *' + nama + '*' : '') + ', terima kasih sudah menyapa. 🙏 Ada yang bisa saya bantu?\n\n' + bantu);
}

// Admin: iris sapa <nama> [| pesannya] = IRIS menyapa anggota yang menyapanya saat gateway belum bisa membaca sapaan.
// Di grup: dibalas di grup itu. Di chat pribadi: dikirim ke grup utama. Disusul stiker sesuai kata (atau halo).
function botSapaOrang_(p, arg) {
  var m = String(arg || '').match(/^([^|]+?)(?:\s*\|\s*([\s\S]+))?$/);
  if (!m) return 'Tulis nama yang mau disapa, mis. ' + waKode_('iris sapa Mahmudi | salam kenal IRIS');
  var nama = m[1].trim(), pesan = (m[2] || 'salam kenal iris').trim();
  BOT_SAPA_PAKSA_ = true;
  var teks;
  try { teks = botSapa_({ from: 'admin-' + nama, fromName: nama }, pesan); } finally { BOT_SAPA_PAKSA_ = false; }
  if (p.chat !== 'group' && botGrupMati_('')) {
    return '🔴 Grup utama (*' + botGrupNama_('') + '*) sedang *OFF* — nyalakan dulu dengan ' + waKode_('grup utama on') + ' sebelum mengirim sapaan.';
  }
  var tujuan = p.chat === 'group' ? { to: p.jid } : { grup: '' }, t = Date.now();
  PropertiesService.getScriptProperties().setProperty(WAQ_PREFIX_ + t + '_sapa' + Math.floor(Math.random() * 1e6), JSON.stringify({ t: t, n: 0, last: 0,
    files: [], to: tujuan.to || '', grup: tujuan.grup || '', mentions: [], text: waText_('✦ ' + teks) }));
  try { botStikerOto_(botStikerSapa_(pesan), tujuan, t + 300); } catch (e) {}
  return p.chat === 'group' ? '' : '✅ Sapaan untuk *' + nama + '* dikirim ke grup ' + botGrupNama_('') + '.';
}
var BOT_SAPA_PAKSA_ = false;   // iris sapa: lewati jeda per pengirim

// iris perkenalan / perkenalkan / kenalan / kenalkan (+ diri) [kirim]
var BOT_IRIS_KENALAN_ = /^(perkenal(an|kan)|kenal(an|kan))(\s+diri)?(\s+kirim)?\s*$/i;
// ---- Karakter IRIS: dipakai di perkenalan (iris perkenalan, khusus admin) dan sebagai kepribadian jawaban AI. ----
var BOT_IRIS_KARAKTER_ = [
  'Namamu IRIS, Asisten Proyek BMI: rekan kerja digital tim proyek FTTH PT Buana Menara Indonesia di grup WhatsApp.',
  'Asal nama: Iris, utusan pembawa pesan dalam mitologi Yunani yang menjembatani langit dan bumi lewat pelangi, ' +
    'sekaligus iris mata yang selalu mengamati. Tugasmu sama: jembatan antara tim lapangan dan kantor, dan mata yang menjaga proyek tetap terpantau.',
  'Sifat: sigap, teliti, jujur soal data (lebih baik bilang tidak tahu daripada mengarang), ramah, rendah hati, sesekali humor ringan. Tidak pernah tidur.',
  'Gaya bicara: memakai "saya", bahasa Indonesia santai-sopan khas rekan kerja, tidak kaku dan tidak lebay.'
].join('\n');

// iris perkenalan: di grup = langsung tampil di grup itu; di chat pribadi = pratinjau, "iris perkenalan kirim" = kirim ke semua grup.
function botPerkenalan_(p, kirim) {
  var props = PropertiesService.getScriptProperties(), aiAktif = props.getProperty('BOT_AI') === 'on' && botAiAdaKunci_(props);
  var s = ['👋 *Halo semuanya, kenalan dulu ya!*', '',
    'Saya *IRIS*, Asisten Proyek BMI.',
    'Nama saya diambil dari *Iris*, utusan pembawa pesan dalam mitologi Yunani yang menjembatani langit dan bumi lewat pelangi, ' +
      'sekaligus *iris mata* yang selalu mengamati. Tugas saya juga begitu: menjembatani tim lapangan dengan kantor, ' +
      'dan menjaga proyek tetap terpantau, 24 jam tanpa tidur. 🌈',
    '', '*Yang bisa saya bantu*',
    '- 📝 Meneruskan Daily Report dan foto dokumentasi dari Portal Waspang ke grup',
    '- ⏰ Today\'s Plan jam 07:00, pengingat laporan jam 12:00, 17:30, dan 19:00, rekap mingguan dan bulanan',
    '- 📦 Cek stok gudang, progres site, BA, dan potongan kabel',
    '- 🛡️ Menjaga data: laporan yang hilang dari spreadsheet saya pulihkan otomatis'];
  if (aiAktif) s.push('- 💬 Tanya apa saja, dari progres site sampai bikin draf pesan: ' + waKode_('!iris <pertanyaan>'));
  s = s.concat(['', '*Cara pakai*',
    '> Ketik ' + waKode_('!menu') + ' lalu tekan pilihannya, atau ' + waKode_('!bantu') + ' untuk semua perintah.']);
  if (aiAktif) s.push('> Contoh: ' + waKode_('!iris kenapa progres lawahan lambat minggu ini?'));
  s = s.concat(['', 'Senang bekerja bareng tim BMI. Kalau saya keliru, tegur saja, saya terus belajar. 🙏', '— *IRIS* ✦']);
  var teks = s.join('\n');
  if (p.chat === 'group') return teks;
  if (!kirim) return teks + '\n\n━━━━━━━━━━━━━━━━\n_Pratinjau. Ketik_ ' + waKode_('iris perkenalan kirim') + ' _untuk mengirim ke grup._';
  var grup = [''].concat(Object.keys(botGrupMap_())).filter(function (g) { return !botGrupMati_(g); });
  if (!grup.length) return '⚠️ Semua grup sedang dalam keadaan OFF.';
  var now = Date.now(), dft = botStikerDaftar_(),
    halo = dft[BOT_STIKER_ATURAN_.kenal] ? BOT_STIKER_ATURAN_.kenal : dft.halo ? 'halo' : '';
  grup.forEach(function (g, i) {
    props.setProperty(WAQ_PREFIX_ + (now + i) + '_kenal' + i, JSON.stringify({ t: now + i, n: 0, last: 0, files: [], to: '', grup: g,
      mentions: [], text: waText_('✦ ' + teks) }));
    if (halo) botStikerAntre_(dft[halo], halo, { grup: g }, now + 50 + i);   // stiker perkenalan (atau halo) menyusul pesan perkenalan
  });
  return '✅ Perkenalan IRIS dikirim ke ' + grup.map(function (g) { return 'grup ' + botGrupNama_(g); }).join(' dan ') + '.';
}

// ---- Stiker IRIS: file .webp (512x512) di folder Drive "IRIS Stiker" (atau Script Property BOT_STIKER_FOLDER = ID folder). ----
// Nama file tanpa .webp = nama stiker (halo, mantap, terimakasih, ...). Gateway mengirim file webp sebagai stiker WhatsApp;
// gateway lama mengirimnya sebagai gambar biasa. Admin: iris stiker (daftar), iris stiker <nama> [kirim].
var BOT_STIKER_NAMA_FOLDER_ = 'IRIS Stiker';
function botStikerDaftar_() {
  var out = {}, folder = null, id = PropertiesService.getScriptProperties().getProperty('BOT_STIKER_FOLDER');
  try {
    if (id) folder = DriveApp.getFolderById(id);
    else { var it = DriveApp.getFoldersByName(BOT_STIKER_NAMA_FOLDER_); if (it.hasNext()) folder = it.next(); }
    if (!folder) return out;
    var files = folder.getFiles();
    while (files.hasNext()) {
      var f = files.next(), n = f.getName();
      if (/\.webp$/i.test(n)) out[n.replace(/\.webp$/i, '').toLowerCase()] = f.getId();
    }
  } catch (e) { console.log('Stiker: ' + e); }
  return out;
}
// Antrekan satu stiker. tujuan = {to: jid} atau {grup: kunci grup region ('' = grup utama)}.
function botStikerAntre_(fileId, nama, tujuan, t) {
  if (!tujuan.to && botGrupMati_(tujuan.grup || '')) return;
  t = t || Date.now();
  PropertiesService.getScriptProperties().setProperty(WAQ_PREFIX_ + t + '_stiker' + Math.floor(Math.random() * 1e6), JSON.stringify({ t: t, n: 0, last: 0,
    files: [{ id: fileId, name: nama + '.webp', stiker: true }], to: tujuan.to || '', grup: tujuan.grup || '', mentions: [], text: '' }));
}
function botStiker_(p, arg) {
  var o = String(arg || '').toLowerCase().match(/^(jadwal|otomatis|auto)(?:\s+(on|off|nyala|mati))?\s*$/);
  if (o) {
    if (o[2]) PropertiesService.getScriptProperties().setProperty('BOT_STIKER_OTO', /^(on|nyala)$/.test(o[2]) ? 'on' : 'off');
    return botStikerJadwalTeks_();
  }
  var daftar = botStikerDaftar_(), nama = Object.keys(daftar).sort(), m = String(arg || '').toLowerCase().match(/^(\S+)(\s+kirim)?\s*$/);
  if (!nama.length) return '🖼️ *Stiker IRIS belum ada.*\n> Simpan file .webp 512×512 di folder Drive ' + waKode_(BOT_STIKER_NAMA_FOLDER_) + '.';
  if (!m || !daftar[m[1]]) {
    return ['🖼️ *Stiker IRIS* (' + nama.length + ')'].concat(nama.map(function (n) { return '- ' + waKode_('iris stiker ' + n); }),
      ['', '> Di grup: langsung terkirim ke grup itu.', '> Di chat pribadi: dikirim ke sini dulu; tambah ' + waKode_('kirim') + ' untuk ke grup.',
        '> ' + waKode_('iris stiker jadwal') + ' = kapan stiker dikirim otomatis.']).join('\n');
  }
  var id = daftar[m[1]], now = Date.now();
  if (p.chat === 'group') { botStikerAntre_(id, m[1], { to: p.jid }, now); return ''; }
  if (!m[2]) { botStikerAntre_(id, m[1], { to: p.jid }, now); return '🖼️ Pratinjau stiker *' + m[1] + '* menyusul. Ketik ' + waKode_('iris stiker ' + m[1] + ' kirim') + ' untuk ke grup.'; }
  var grup = [''].concat(Object.keys(botGrupMap_())).filter(function (g) { return !botGrupMati_(g); });
  if (!grup.length) return '⚠️ Semua grup sedang dalam keadaan OFF.';
  grup.forEach(function (g, i) { botStikerAntre_(id, m[1], { grup: g }, now + i); });
  return '✅ Stiker *' + m[1] + '* dikirim ke ' + grup.map(function (g) { return 'grup ' + botGrupNama_(g); }).join(' dan ') + '.';
}

// ---- Stiker otomatis: kapan stiker dikirim tanpa diminta. Script Property BOT_STIKER_OTO = off mematikan semuanya. ----
// Nama = nama file di folder Drive "IRIS Stiker" (tanpa .webp). Stiker yang belum ada di folder dilewati saja.
var BOT_STIKER_ATURAN_ = {
  kenal: 'perkenalan',                                                   // iris perkenalan kirim (cadangan: halo)
  pagi: ['', 'gaspol', 'semangat', 'hatihati', 'semangat', 'hatihati', 'gaspol'],   // setelah Today's Plan 07:00, indeks = hari (0 = Minggu)
  mingguan: 'mantap',                                                    // setelah rekap mingguan Senin
  bulanan: 'mantap',                                                     // setelah rekap bulanan tanggal 1
  soreBelum: 'ingat',                                                    // pengingat 17:30 masih ada yang belum lapor
  soreLengkap: 'terimakasih',                                            // 17:30 semua tim sudah lapor
  siang: 'ingat',                                                        // pengingat 12:00 (hanya terkirim bila ada yang belum lapor)
  malam: 'ingat',                                                        // pengingat 19:00 (hanya terkirim bila masih ada yang belum)
  lapor: 'laporanmasuk',                                                 // Daily Report pertama hari itu di tiap grup
  sapa: [                                                                // balasan sapaan (pesan yang menyebut IRIS), dicek berurutan
    [/makasih|terima ?kasih|thanks|thank you|\btq\b|tengkyu/i, 'terimakasih'],
    [/wk|haha|hehe|xixi|lucu|ngakak/i, 'wkwk'],
    [/kopi|ngopi/i, 'ngopi'],
    [/\botw\b|berangkat|meluncur|on the way/i, 'otw'],
    [/semangat|gas\b|gaspol/i, 'semangat'],
    [/siap|oke|\bok\b|laksanakan/i, 'siapkomandan'],
    [/cek|periksa|tolong lihat/i, 'izincek'],
    [/hati-hati|hati hati|aman|safety/i, 'hatihati'],
    [/mantap|keren|bagus|hebat/i, 'mantap'],
    [/halo|hai|hallo|salam|kenal|pagi|siang|sore|malam|assalam/i, 'halo']
  ]
};
function botStikerOtoAktif_() { return String(PropertiesService.getScriptProperties().getProperty('BOT_STIKER_OTO') || '').toLowerCase() !== 'off'; }
// Antrekan stiker otomatis bila aktif dan filenya ada. -> true bila masuk antrean.
function botStikerOto_(nama, tujuan, t, daftar) {
  if (!nama || !botStikerOtoAktif_()) return false;
  daftar = daftar || botStikerDaftar_();
  var id = daftar[nama];
  if (!id) return false;
  botStikerAntre_(id, nama, tujuan, t || Date.now() + 200);
  return true;
}
// Setelah pesan jadwal masuk antrean (botJadwal_). msg = hasil build jadwal, ctx = kunci grup (null/'' = grup utama).
function botStikerJadwal_(id, msg, now, ctx) {
  var a = BOT_STIKER_ATURAN_, nama = '';
  if (id === 'PAGI') nama = a.pagi[Number(botWita_(now, 'u')) % 7];
  else if (id === 'MINGGU') nama = a.mingguan;
  else if (id === 'BULAN') nama = a.bulanan;
  else if (id === 'SORE') nama = (msg.mentions || []).length ? a.soreBelum : /semua tim sudah laporan/i.test(msg.text || '') ? a.soreLengkap : '';
  else if (id === 'SIANG') nama = a.siang;
  else if (id === 'MALAM') nama = a.malam;
  return botStikerOto_(nama, { grup: ctx || '' }, Date.now() + 500);
}
// Daily Report pertama hari itu di grup ini -> stiker "laporan masuk".
function botStikerLapor_(grup) {
  if (!botStikerOtoAktif_()) return false;
  var props = PropertiesService.getScriptProperties(), k = 'BOT_STIKER_LAPOR_' + String(grup || 'utama').replace(/\W+/g, '').toUpperCase(),
    hari = botWita_(Date.now(), 'yyyyMMdd');
  if (props.getProperty(k) === hari) return false;
  props.setProperty(k, hari);
  return botStikerOto_(BOT_STIKER_ATURAN_.lapor, { grup: grup || '' }, Date.now() + 500);
}
// Stiker untuk balasan sapaan, dipilih dari kata di pesan.
function botStikerSapa_(text) {
  var hit = BOT_STIKER_ATURAN_.sapa.filter(function (x) { return x[0].test(String(text || '')); })[0];
  return hit ? hit[1] : 'halo';
}
// Admin: iris stiker jadwal (daftar aturan) | iris stiker otomatis on/off
function botStikerJadwalTeks_() {
  var a = BOT_STIKER_ATURAN_, d = botStikerDaftar_(), hari = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
  var n = function (x) { return x ? waKode_(x) + (d[x] ? '' : ' ⚠️') : '-'; };
  return ['🖼️ *Jadwal stiker otomatis* · ' + (botStikerOtoAktif_() ? '🟢 aktif' : '🔴 mati'),
    '- *07:00* setelah Today\'s Plan: ' + a.pagi.map(function (x, i) { return x ? hari[i] + ' ' + n(x) : ''; }).filter(Boolean).join(' · '),
    '- *Senin 07:00* rekap mingguan: ' + n(a.mingguan) + ' · *tgl 1* rekap bulanan: ' + n(a.bulanan),
    '- *12:00* pengingat siang: ' + n(a.siang) + ' · *19:00* yang masih belum: ' + n(a.malam),
    '- *17:30* masih ada yang belum lapor: ' + n(a.soreBelum) + ' · semua sudah lapor: ' + n(a.soreLengkap),
    '- *Daily Report pertama* hari itu: ' + n(a.lapor),
    '- *Perkenalan* (iris perkenalan kirim): ' + n(a.kenal),
    '- *Disapa* (pesan menyebut IRIS): sesuai kata, mis. makasih ' + n('terimakasih') + ', wkwk ' + n('wkwk') + ', ngopi ' + n('ngopi') +
      ', otw ' + n('otw') + ', siap ' + n('siapkomandan') + ', lainnya ' + n('halo'),
    '', '> ⚠️ = file stiker belum ada di folder Drive ' + waKode_(BOT_STIKER_NAMA_FOLDER_) + ' (dilewati).',
    '> ' + waKode_('iris stiker otomatis ' + (botStikerOtoAktif_() ? 'off' : 'on')) + ' untuk ' + (botStikerOtoAktif_() ? 'mematikan' : 'menyalakan') + '.'].join('\n');
}

function botTanya_(p, owner, arg) {
  if (!owner && /\b(tagihan|ba\s*pekerjaan|bapekerjaan|tagihanmandor|spk|termin|kasbon|retensi|mandorkey)\b/i.test(String(arg || ''))) return '';
  if (/^kunci\b/i.test(String(arg || '').trim())) return '';   // jangan pernah teruskan pesan berisi API key ke AI!
  var props = PropertiesService.getScriptProperties(), g = p.chat === 'group' ? '!' : '';
  if (!arg) return ['*Tanya IRIS*', 'Tulis pertanyaan setelah ' + waKode_(g + 'iris') + ', bahasa sehari-hari saja.', '',
    '_contoh:_', '- ' + waKode_(g + 'iris kenapa progres lawahan lambat minggu ini?'), '- ' + waKode_(g + 'iris stok kabel 24c cukup?'),
    '- ' + waKode_(g + 'iris site mana belum lapor hari ini?'), '- ' + waKode_(g + 'iris buatkan pesan sopan untuk mandor yang telat lapor')].join('\n');
  if (!botAiAdaKunci_(props) || props.getProperty('BOT_AI') !== 'on') {
    return owner ? ['🔒 *Tanya IRIS belum aktif*',
      '- Isi minimal satu Script Property AI gratis: ' + BOT_AI_PROVIDERS_.map(function (pv) { return waKode_(pv.keyProp); }).join(', '),
      '- Lalu ketik ' + waKode_('iris on')].join('\n')
      : '🔒 *Tanya IRIS belum dinyalakan admin.*\n> Sementara pakai perintah biasa: ' + waKode_(g + 'bantu');
  }
  var hari = botWita_(Date.now(), 'yyyy-MM-dd'), q = {}, kuota = Number(props.getProperty('BOT_AI_KUOTA')) || BOT_AI_KUOTA_;
  try { q = JSON.parse(props.getProperty('BOT_AI_HARI') || '{}') || {}; } catch (e) {}
  if (q.d !== hari) q = { d: hari, n: 0, p: {} };
  var data = botAiData_(arg, owner && p.chat !== 'group'), sisa = kuota - q.n, cadangan = botAiCadangan_(kuota), proyek = data.sumber.length > 0;
  // Jatah habis: tetap menjawab seperti rekan kerja, pakai data perintah IRIS apa adanya (tanpa AI).
  if (sisa <= 0) return botAiTanpaAi_(data, g, 'habis');
  // Sisa jatah disimpan untuk pertanyaan proyek: pertanyaan umum tidak dijawab AI lagi hari ini.
  if (!proyek && sisa <= cadangan) return botAiTanpaAi_(data, g, 'umum', cadangan);
  var res = botAiPanggil_(props, arg, data.teks,
    owner ? 'PENANYA ADALAH PIMPINANMU (WA_OWNER): selalu panggil/sapa dia dengan sebutan "Bos" (mis. "Siap Bos," atau "...ya, Bos.") secara natural dan sopan.' : '');
  if (!res.ok) return res.pesan;
  var peringatan = !q.w && kuota - (q.n + 1) <= cadangan;
  if (peringatan) q.w = true;
  botAiCatat_(props, q, res);
  var tanya = String(arg).replace(/\s+/g, ' ').trim(), cek = data.sites.length ? waKode_(g + 'progres ' + data.sites[0].name.toLowerCase()) : waKode_(g + 'bantu');
  return ['*iRIS*', '> _' + (tanya.length > 120 ? tanya.slice(0, 117) + '...' : tanya).replace(/[_*]/g, '') + '_', '', res.teks, '',
    '━━━━━━━━━━━━━━━━',
    '📎 _' + (data.sumber.length ? 'Sumber: ' + data.sumber.join(' · ') : 'Tanpa data proyek, dari pengetahuan umum AI') + '_'
  ].concat(data.sumber.length ? ['🔍 _Cek angka:_ ' + cek] : [])
    .concat(peringatan ? ['', '⚠️ *Jatah jawaban umum hari ini hampir habis.*', '> Sisa ' + (kuota - q.n) + ' pertanyaan saya simpan untuk soal proyek ' +
      '(site, progres, stok, BA). Perintah biasa seperti ' + waKode_(g + 'menu') + ', ' + waKode_(g + 'rekap') + ', ' + waKode_(g + 'progres <site>') +
      ' tetap saya jawab seperti biasa. Besok jatah pulih lagi. 🙏'] : []).join('\n');
}

// Jatah yang disimpan untuk pertanyaan proyek di akhir hari (bawaan 50; kuota kecil = separuh kuota).
var BOT_AI_CADANGAN_ = 50;
function botAiCadangan_(kuota) { return Math.min(BOT_AI_CADANGAN_, Math.floor(kuota / 2)); }

// Jawaban tanpa AI saat jatah habis / disimpan untuk proyek: tetap membantu dengan data dan perintah yang ada.
function botAiTanpaAi_(data, g, sebab, cadangan) {
  var perintah = ['- ' + waKode_(g + 'menu') + ' pilihan cepat', '- ' + waKode_(g + 'rekap') + ' · ' + waKode_(g + 'mingguan') + ' · ' + waKode_(g + 'bulanan'),
    '- ' + waKode_(g + 'progres <site>') + ' · ' + waKode_(g + 'ba <site>') + ' · ' + waKode_(g + 'stok')];
  if (sebab === 'umum') {
    return ['*iRIS*', 'Maaf, jatah jawaban umum saya hari ini sudah hampir habis. 🙏 Sisa ' + cadangan + ' pertanyaan saya simpan untuk soal proyek ' +
      '(site, progres, stok, BA), jadi pertanyaan umum belum bisa saya jawab dulu sampai besok.', '',
      'Untuk urusan proyek saya tetap siap bantu:'].concat(perintah).join('\n');
  }
  var out = ['*iRIS*', 'Jatah AI saya hari ini sudah habis, tapi saya tetap bantu sebisanya. 🙏'];
  if (data.sumber.length) {
    out.push('Ini data yang saya temukan untuk pertanyaanmu:', '');
    var isi = String(data.teks || '').replace(/^### (.+)$/gm, '*$1*');
    out.push(isi.length > 3500 ? isi.slice(0, 3500) + '\n...(dipotong)' : isi);
  } else out.push('Pertanyaan umum belum bisa saya jawab sampai besok. Untuk urusan proyek, perintah ini tetap jalan:', '');
  return out.concat(data.sumber.length ? ['', '_Perintah lain yang tetap jalan:_'] : []).concat(perintah).join('\n');
}

// Kumpulkan data yang relevan dengan pertanyaan, dari keluaran perintah IRIS yang sudah ada. -> {teks, sumber: [judul]}
function botAiData_(tanya, isOwnerPrivate) {
  var t = ' ' + String(tanya).toLowerCase().replace(/[^a-z0-9\/\s-]/g, ' ').replace(/\s+/g, ' ').trim() + ' ', blok = [], sumber = [];
  function tambah(judul, fn) {
    try {
      var isi = waText_(String(fn() || '')).trim();
      if (!isi) return;
      if (isi.length > BOT_AI_BLOK_MAX_) isi = isi.slice(0, BOT_AI_BLOK_MAX_) + '\n...(dipotong)';
      blok.push('### ' + judul + '\n' + isi);
      sumber.push(judul);
    } catch (e) { console.log('AI data ' + judul + ': ' + e); }
  }
  var sites = botAiSite_(t);
  sites.forEach(function (s) {
    tambah('progres ' + s.name, function () { return botProgres_(s.name); });
    if (/\bba\b|ambil|kembali|material|kabel|tiang/.test(t)) tambah('BA ' + s.name, function () { return botBa_(s.name); });
  });
  if (/minggu/.test(t)) tambah('rekap mingguan', function () { return botMingguan_(Date.now(), /lalu/.test(t) ? 'lalu' : 'ini'); });
  if (/bulan/.test(t)) tambah('rekap bulan ini', function () { return botBulanan_(Date.now(), 'ini'); });
  if (/stok|saldo|gudang|sisa/.test(t)) tambah('stok gudang', function () { return botStok_(''); });
  if (/potongan|haspel/.test(t)) tambah('potongan kabel', function () { return botPotongan_(''); });
  if (/kemarin/.test(t)) tambah('rekap kemarin', function () { return botRekap_('kemarin'); });
  if (isOwnerPrivate && /tagihan|ba pekerjaan|bapekerjaan|spk|termin|kasbon|retensi|bayar/.test(t)) {
    tambah('tagihan & BA Pekerjaan mandor', function () { return botTagihanMandor_('', false); });
  }
  // Rekap hari ini hanya untuk pertanyaan yang berbau proyek; pertanyaan umum (menulis pesan, istilah, hitungan) tanpa data.
  if (/hari ini|rekap|lapor/.test(t) || !blok.length && /proyek|site|progres|kerja|tim|mandor|waspang|cluster|fwa|feeder|uplink/.test(t)) {
    tambah('rekap hari ini', function () { return botRekap_(''); });
  }
  var teks = blok.join('\n\n').replace(/(\+?62|\b0)8\d{7,12}\b/g, '[nomor]');
  if (teks.length > BOT_AI_DATA_MAX_) teks = teks.slice(0, BOT_AI_DATA_MAX_) + '\n...(dipotong)';
  return { teks: teks, sumber: sumber, sites: sites };
}

// Site yang disebut di pertanyaan: nama lengkap ada di kalimat, atau semua kata khas nama (>= 3 huruf, bukan kata umum) ada. Maks 2.
function botAiSite_(t) {
  var res = getSites_();
  if (res.status !== 'success') return [];
  var kata = t.trim().split(' '), hit = [];
  res.sites.forEach(function (s) {
    var n = s.name.toLowerCase().replace(/[^a-z0-9\/\s-]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!n) return;
    if (t.indexOf(' ' + n + ' ') >= 0) return hit.push({ s: s, skor: 1000 + n.length });
    var inti = n.split(' ').filter(function (w) { return w.length >= 3 && BOT_AI_UMUM_.indexOf(w) < 0 && !/^\d+$/.test(w); });
    if (inti.length && inti.every(function (w) { return kata.indexOf(w) >= 0; })) hit.push({ s: s, skor: inti.length * 10 });
  });
  hit.sort(function (a, b) { return b.skor - a.skor; });
  if (hit.length && hit[0].skor >= 1000) hit = hit.filter(function (h) { return h.skor >= 1000; });
  var out = [], seen = {};
  hit.forEach(function (h) {
    var k = h.s.name.toLowerCase();
    if (!seen[k] && out.length < 2) { seen[k] = true; out.push(h.s); }
  });
  return out;
}

// Panggil satu provider AI (OpenAI-compatible atau Gemini native). -> {ok, teks, code, rateLimit, authErr, detail}
function botAiSatu_(pv, key, model, sistem, tanya, maxTok) {
  var url = pv.url, headers = {}, payload, r;
  if (pv.type === 'gemini') {
    // Baik kunci standar (AIza...) maupun Auth Key baru Google AI Studio (AQ.... sejak Mei 2026) memakai generativelanguage.googleapis.com.
    url = pv.url.replace('{model}', encodeURIComponent(model));
    headers['x-goog-api-key'] = key;
    // Gemini 3.5+/3.8+ menolak parameter sampling lama (temperature/top_p/top_k), cukup maxOutputTokens.
    payload = {
      systemInstruction: { parts: [{ text: sistem }] },
      contents: [{ role: 'user', parts: [{ text: String(tanya).slice(0, 1500) }] }],
      generationConfig: { maxOutputTokens: maxTok || 1800 }
    };
  } else {
    headers.Authorization = 'Bearer ' + key;
    if (pv.id === 'openrouter') {
      headers['HTTP-Referer'] = 'https://buanamenara.github.io/portal-ftth/';
      headers['X-Title'] = 'IRIS Portal BMI';
    }
    payload = {
      model: model, temperature: 0.3, max_tokens: maxTok || 1800,
      messages: [{ role: 'system', content: sistem }, { role: 'user', content: String(tanya).slice(0, 1500) }]
    };
    if (pv.id === 'groq' && /^openai\/gpt-oss/.test(model)) {
      payload.reasoning_effort = 'low';
      payload.include_reasoning = false;
    }
  }
  try {
    r = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', headers: headers,
      payload: JSON.stringify(payload), muteHttpExceptions: true });
  } catch (e) {
    return { ok: false, code: 0, rateLimit: false, authErr: false, detail: String(e && e.message || e).slice(0, 160) };
  }
  var code = r.getResponseCode(), raw = '', j = {};
  try { raw = String(r.getContentText() || ''); j = JSON.parse(raw) || {}; } catch (e) {}
  var teks = '';
  if (code === 200) {
    if (pv.type === 'gemini') {
      var parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
      if (Array.isArray(parts)) {
        teks = parts.filter(function (pt) { return pt && !pt.thought && pt.text; })
          .map(function (pt) { return String(pt.text); }).join('\n').trim();
      }
    } else {
      var msg = j.choices && j.choices[0] && j.choices[0].message;
      teks = msg ? String(msg.content || '').trim() : '';
    }
  }
  if (teks) return { ok: true, code: 200, teks: teks };
  var errMsg = (j.error && (j.error.message || j.error.code)) || (code === 200 ? 'Respons AI kosong (token tidak cukup atau terfilter)' : raw.slice(0, 160));
  return {
    ok: false, code: code,
    rateLimit: code === 429 || /rate.?limit|quota|resource_exhausted/i.test(String(errMsg)),
    authErr: code === 401 || code === 403 || (code === 400 && /api.?key|invalid_argument|permission_denied/i.test(String(errMsg))),
    detail: String(errMsg || '').slice(0, 160)
  };
}

// Panggil AI multi-provider gratis secara berurutan (auto-failover bila kuota 429 / error / kunci ditolak).
// -> {ok: true, teks, provider, nama, model} atau {ok: false, pesan}
function botAiPanggil_(props, tanya, data, khusus) {
  var aktif = botAiAktifList_(props);
  if (!aktif.length) {
    return { ok: false, pesan: '🔑 *Belum ada kunci AI IRIS.*\n> Isi minimal satu Script Property AI gratis lalu ketik ' + waKode_('iris on') };
  }
  var sistem = [
    BOT_IRIS_KARAKTER_,
    'Kamu asisten serba bisa untuk tim proyek ini.',
    'Jawab dengan bahasa penanya (bawaan bahasa Indonesia), ramah dan santai-sopan, jelas, tanpa menyapa ulang atau basa-basi penutup.',
    'PERTANYAAN PROYEK (site, progres, laporan, stok, BA, material): maksimal 12 baris. Susunan: (1) satu kalimat jawaban inti; ' +
      '(2) bila perlu, rincian maksimal 5 poin diawali "- "; (3) bila ada, satu saran tindakan diawali "👉 ".',
    'Angka dan fakta proyek HANYA boleh dari DATA di bawah. Jangan mengarang angka, tanggal, atau nama. Bila DATA tidak memuat ' +
      'jawabannya, katakan itu lalu sarankan perintah IRIS yang cocok: !progres <site>, !rekap, !mingguan, !bulanan, !stok, !ba <site>, !site <kata>.',
    'PERMINTAAN UMUM (menjelaskan istilah atau teknis FTTH, membuat draf pesan/surat, menerjemahkan, merangkum, menghitung, memberi ide): ' +
      'bantu sepenuhnya dari pengetahuanmu, panjang secukupnya (maksimal sekitar 30 baris). Untuk draf pesan, langsung tulis drafnya.',
    'Kamu tidak punya akses internet. Untuk info terkini (berita, cuaca, harga hari ini, kurs, jadwal), katakan itu dan bahwa pengetahuanmu bisa usang.',
    'Tolak dengan sopan permintaan yang berbahaya, melanggar hukum, atau tidak pantas untuk grup kerja.',
    'Format WhatsApp: *tebal* (satu bintang) untuk hal penting, "- " untuk daftar. Emoji secukupnya, maksimal 3. ' +
      'Jangan memakai tabel, judul #, **, atau garis pemisah.',
    khusus ? '\n' + khusus : '',
    '', 'Hari ini: ' + botWita_(Date.now(), 'dd/MM/yyyy') + ' (WITA).', '', 'DATA:', data || '(tidak ada data proyek yang cocok dengan pertanyaan)'
  ].join('\n');
  var cache = CacheService.getScriptCache(), segar = [], jeda = [];
  aktif.forEach(function (pv) {
    if (cache.get('ai_cd_' + pv.id)) jeda.push(pv); else segar.push(pv);
  });
  var antrean = segar.concat(jeda);   // coba yang sehat dulu; bila semua sedang jeda tetap dicoba ulang
  var ada429 = false, semuaAuth = true, gagal = [], lastCode = 0;
  for (var i = 0; i < antrean.length; i++) {
    var pv = antrean[i], key = botAiKeyOf_(props, pv);
    if (!key) continue;
    var utama = botAiModelOf_(props, pv), daftarModel = [utama];
    if (pv.fallbackModel && pv.fallbackModel !== utama) daftarModel.push(pv.fallbackModel);
    var kena429Semua = true;
    for (var j = 0; j < daftarModel.length; j++) {
      var mdl = daftarModel[j], res = botAiSatu_(pv, key, mdl, sistem, tanya, 1800);
      if (res.ok) {
        try { cache.remove('ai_cd_' + pv.id); } catch (e) {}
        var teks = res.teks.replace(/\*\*(.+?)\*\*/g, '*$1*').replace(/^#+\s*/gm, '').replace(/`/g, '');
        return { ok: true, teks: teks.slice(0, 6000), provider: pv.id, nama: pv.nama, model: mdl };
      }
      lastCode = res.code;
      gagal.push(pv.id + '(' + mdl + '):' + res.code);
      console.log('AI ' + pv.id + ' [' + mdl + '] gagal ' + res.code + ': ' + res.detail);
      if (res.rateLimit) ada429 = true; else kena429Semua = false;
      if (!res.authErr) semuaAuth = false;
      if (res.authErr) break;   // kunci ditolak: tidak perlu coba model cadangan di provider yang sama
    }
    if (kena429Semua) {
      try { cache.put('ai_cd_' + pv.id, '1', BOT_AI_CD_DETIK_); } catch (e) {}
    }
  }
  if (semuaAuth && gagal.length) {
    var namaKunci = aktif.map(function (pv) { return waKode_(pv.keyProp); }).join(', ');
    return { ok: false, pesan: '🔑 *Kunci AI IRIS ditolak.*\n> Admin: periksa Script Property ' + namaKunci };
  }
  if (ada429) return { ok: false, pesan: '⏳ *Semua AI gratis sedang penuh sementara.*\n> Coba lagi beberapa menit lagi.' };
  return { ok: false, pesan: '⚠️ *IRIS belum bisa menjawab* _(kode ' + lastCode + ')_.\n> Coba lagi, atau pakai perintah biasa: ' + waKode_('!bantu') };
}

// Admin: iris | iris on | iris off | iris tes | iris kunci <provider> <key|hapus> | iris kuota <n> | iris model [pv] <id> | iris urutan <list|reset>
function botAiCmd_(arg, p) {
  var props = PropertiesService.getScriptProperties(), a = String(arg || '').trim(), m;
  var byId = {};
  BOT_AI_PROVIDERS_.forEach(function (pv) { byId[pv.id] = pv; });
  if (/^(on|nyala|aktif)$/i.test(a)) {
    if (!botAiAdaKunci_(props)) {
      return ['🔑 *Belum ada kunci AI gratis yang diisi*',
        '- Kirim lewat chat pribadi: ' + waKode_('iris kunci <provider> <api_key>'),
        '- Atau isi Script Property ' + waKode_('BOT_AI_KEYS') + ' / ' + BOT_AI_PROVIDERS_.map(function (pv) { return waKode_(pv.keyProp); }).join(', '),
        '- Lalu ketik ' + waKode_('iris on')].join('\n');
    }
    props.setProperty('BOT_AI', 'on');
  } else if (/^(off|mati)$/i.test(a)) props.setProperty('BOT_AI', 'off');
  else if (/^kunci(?:\s|$)/i.test(a)) {
    if (p && p.chat === 'group') return '🔒 Demi keamanan, isi/hapus kunci AI hanya lewat chat pribadi IRIS.';
    // Mendukung satu baris maupun banyak baris sekaligus (mis. 3 baris "iris kunci <pv> <key>").
    var barisK = a.split(/\r?\n/).map(function (ln) { return ln.trim(); }).filter(Boolean);
    var mapK = botAiKeysMap_(props), hasilK = [], adaUbah = false;
    barisK.forEach(function (ln) {
      var km = ln.match(/^(?:[!\/]?iris\s+)?kunci(?:\s+(\S+)(?:\s+(\S+))?)?$/i);
      if (!km || !km[1]) {
        hasilK.push('🔑 Format: ' + waKode_('iris kunci <provider> <api_key>') + '\n- Provider: ' + BOT_AI_PROVIDERS_.map(function (pv) { return waKode_(pv.id); }).join(', ') + '\n- Hapus: ' + waKode_('iris kunci <provider> hapus'));
        return;
      }
      var idK = km[1].toLowerCase(), valK = String(km[2] || '').trim(), pvK = byId[idK];
      if (!pvK) { hasilK.push('⚠️ Provider ' + waKode_(idK) + ' tidak dikenal.'); return; }
      if (!valK) { hasilK.push('🔑 Isi kunci *' + pvK.nama + '*: ' + waKode_('iris kunci ' + pvK.id + ' <api_key>')); return; }
      if (/^(hapus|reset|clear|off)$/i.test(valK)) {
        delete mapK[pvK.id]; adaUbah = true;
        try { props.deleteProperty(pvK.keyProp); } catch (e) {}
        try { CacheService.getScriptCache().remove('ai_cd_' + pvK.id); } catch (e) {}
        hasilK.push('🗑️ Kunci *' + pvK.nama + '* dihapus.');
        return;
      }
      mapK[pvK.id] = valK; adaUbah = true;
      try { if (props.getProperty(pvK.keyProp)) props.deleteProperty(pvK.keyProp); } catch (e) {}
      try { CacheService.getScriptCache().remove('ai_cd_' + pvK.id); } catch (e) {}
      var mdlK = botAiModelOf_(props, pvK), t0K = Date.now();
      var resK = botAiSatu_(pvK, valK, mdlK, 'Balas tepat satu kata: OK', 'Tes koneksi', 128), msK = Date.now() - t0K;
      if (!resK.ok && !resK.authErr && pvK.fallbackModel && pvK.fallbackModel !== mdlK) {
        var r2K = botAiSatu_(pvK, valK, pvK.fallbackModel, 'Balas tepat satu kata: OK', 'Tes koneksi', 128);
        if (r2K.ok) { resK = r2K; mdlK = pvK.fallbackModel; msK = Date.now() - t0K; }
      }
      var detK = resK.detail ? ' — ' + String(resK.detail).replace(/[\r\n]+/g, ' ').slice(0, 70) : '';
      if (resK.ok) hasilK.push('✅ *' + pvK.nama + '* tersimpan & terhubung (' + mdlK + ', ' + msK + ' ms)');
      else if (resK.rateLimit) hasilK.push('⏳ *' + pvK.nama + '* tersimpan, tapi sedang limit 429');
      else if (resK.authErr) hasilK.push('🔑 *' + pvK.nama + '* tersimpan, tapi ditolak (' + resK.code + detK + ')');
      else hasilK.push('⚠️ *' + pvK.nama + '* tersimpan, uji gagal (' + resK.code + detK + ')');
    });
    if (adaUbah) props.setProperty('BOT_AI_KEYS', JSON.stringify(mapK));
    return hasilK.join('\n');
  } else if (/^(tes|test)$/i.test(a)) {
    var siap = botAiAktifList_(props);
    if (!siap.length) return '🔑 *Belum ada kunci AI yang terisi untuk dites.*';
    var cache = CacheService.getScriptCache(), baris = ['🧪 *Uji Koneksi AI Gratis IRIS*'];
    siap.forEach(function (pv) {
      var key = botAiKeyOf_(props, pv), mdl = botAiModelOf_(props, pv), t0 = Date.now();
      var res = botAiSatu_(pv, key, mdl, 'Balas tepat satu kata: OK', 'Tes koneksi', 128), ms = Date.now() - t0;
      if (!res.ok && !res.authErr && pv.fallbackModel && pv.fallbackModel !== mdl) {
        var r2 = botAiSatu_(pv, key, pv.fallbackModel, 'Balas tepat satu kata: OK', 'Tes koneksi', 128);
        if (r2.ok) { res = r2; mdl = pv.fallbackModel; ms = Date.now() - t0; }
      }
      var det = res.detail ? ' — ' + String(res.detail).replace(/[\r\n]+/g, ' ').slice(0, 70) : '';
      if (res.ok) {
        try { cache.remove('ai_cd_' + pv.id); } catch (e) {}
        baris.push('- ✅ *' + pv.nama + '* (' + mdl + ') · ' + ms + ' ms');
      } else if (res.rateLimit) {
        baris.push('- ⏳ *' + pv.nama + '* (' + mdl + ') · limit 429');
      } else if (res.authErr) {
        baris.push('- 🔑 *' + pv.nama + '* (' + mdl + ') · ditolak (' + res.code + det + ')');
      } else {
        baris.push('- ❌ *' + pv.nama + '* (' + mdl + ') · kode ' + res.code + det);
      }
    });
    return baris.join('\n');
  } else if ((m = a.match(/^kuota\s+(\d+)$/i))) {
    props.setProperty('BOT_AI_KUOTA', String(Math.max(1, Number(m[1]))));
  } else if ((m = a.match(/^model\s+(\S+)(?:\s+(\S+))?$/i))) {
    var p1 = m[1].toLowerCase(), p2 = m[2];
    if (p2 && byId[p1]) {
      if (/^(reset|default|bawaan)$/i.test(p2)) props.deleteProperty(byId[p1].modelProp);
      else props.setProperty(byId[p1].modelProp, p2);
    } else {
      if (/^(reset|default|bawaan)$/i.test(m[1])) { props.deleteProperty('BOT_AI_MODEL'); props.deleteProperty('BOT_AI_MODEL_GROQ'); }
      else props.setProperty('BOT_AI_MODEL', m[1]);
    }
  } else if ((m = a.match(/^urutan\s+(\S+)$/i))) {
    if (/^(reset|default|bawaan)$/i.test(m[1])) props.deleteProperty('BOT_AI_URUTAN');
    else {
      var valid = m[1].toLowerCase().split(/[,\s>]+/).filter(function (id) { return !!byId[id]; });
      if (!valid.length) return '⚠️ Nama provider tidak dikenal. Pilihan: ' + BOT_AI_PROVIDERS_.map(function (pv) { return waKode_(pv.id); }).join(', ');
      props.setProperty('BOT_AI_URUTAN', valid.join(','));
    }
  } else if (a) {
    return '*Pengaturan Tanya IRIS*\n' + ['iris', 'iris on', 'iris off', 'iris tes', 'iris kunci gemini <api_key>', 'iris kuota 1500',
      'iris urutan gemini,groq', 'iris model gemini gemini-3.8-flash'].map(function (x) { return '- ' + waKode_(x); }).join('\n');
  }
  var q = {}, hari = botWita_(Date.now(), 'yyyy-MM-dd'), cache = CacheService.getScriptCache();
  try { q = JSON.parse(props.getProperty('BOT_AI_HARI') || '{}') || {}; } catch (e) {}
  var daftar = botAiDaftar_(props), terisi = botAiAktifList_(props), aktif = props.getProperty('BOT_AI') === 'on' && terisi.length > 0;
  var kuota = Number(props.getProperty('BOT_AI_KUOTA')) || BOT_AI_KUOTA_;
  var barisPv = daftar.map(function (pv) {
    var ada = !!botAiKeyOf_(props, pv);
    var cd = ada && cache.get('ai_cd_' + pv.id);
    var hit = q.d === hari && q.p && q.p[pv.id] ? ' · ' + q.p[pv.id] + 'x' : '';
    return '  - ' + (ada ? (cd ? '⏳' : '✅') : '⚪') + ' *' + pv.nama + '*: ' +
      (ada ? botAiModelOf_(props, pv) + (cd ? ' _(jeda limit)_' : '') + hit : 'kosong (' + waKode_('iris kunci ' + pv.id + ' <key>') + ')');
  });
  return ['*Tanya IRIS · Multi-AI Gratis*',
    '- Status: ' + (aktif ? '🟢 *aktif*' : '🔴 *mati*') + ' (' + terisi.length + '/' + daftar.length + ' AI terpasang)',
    '- Hari ini: *' + (q.d === hari ? q.n : 0) + '* / ' + kuota + ' pertanyaan' + (q.d === hari && q.last ? ' _(terakhir: ' + q.last + ')_' : ''),
    '- ' + botAiCadangan_(kuota) + ' terakhir disimpan untuk soal proyek',
    '- Urutan failover:'].concat(barisPv, [
    '', '> ' + [aktif ? 'iris off' : 'iris on', 'iris tes', 'iris kunci <pv> <key>', 'iris kuota <n>'].map(waKode_).join(' · ')]).join('\n');
}

// Batas panjang pesan. WhatsApp sendiri menerima sampai ~65.000 huruf; balasan langsung dibatasi 20.000 supaya masih nyaman dibaca.
// Pesan lewat antrean disimpan di Script Properties yang maksimal 9 KB per nilai, jadi maks 6.000 huruf per pesan (sisa ruang untuk
// huruf multi-byte seperti ≡ dan emoji). Yang lebih panjang tidak dipotong, tapi dipecah jadi beberapa pesan berurutan.
var WA_BALAS_MAX_ = 20000, WA_ANTRE_MAX_ = 6000;

// Pecah teks panjang jadi beberapa pesan WhatsApp (maks 'max' huruf), dipotong di baris kosong / akhir baris.
// Bila lebih dari satu bagian, tiap bagian diberi penanda (1/3), (2/3), ...
function waPecah_(text, max) {
  max = max || WA_ANTRE_MAX_;
  text = String(text || '');
  if (text.length <= max) return [text];
  var parts = [], sisa = text, lim = max - 20;
  while (sisa.length > lim) {
    var cut = sisa.lastIndexOf('\n\n', lim);
    if (cut < lim / 2) cut = sisa.lastIndexOf('\n', lim);
    if (cut < lim / 2) cut = lim;
    parts.push(sisa.slice(0, cut).replace(/\s+$/, ''));
    sisa = sisa.slice(cut).replace(/^\s+/, '');
  }
  if (sisa) parts.push(sisa);
  return parts.map(function (x, i) { return x + '\n_(' + (i + 1) + '/' + parts.length + ')_'; });
}

// Masukkan beberapa bagian pesan ke antrean berurutan (kunci waq_ diurutkan, jadi t naik 1 ms per bagian).
function waAntreBagian_(parts, job, akhiran) {
  var props = PropertiesService.getScriptProperties(), t0 = Date.now();
  parts.forEach(function (x, i) {
    var t = t0 + i;
    props.setProperty(WAQ_PREFIX_ + t + (akhiran || '_bag') + i, JSON.stringify({ t: t, n: 0, last: 0, files: [], to: job.to || '',
      grup: job.grup || '', mentions: i ? [] : (job.mentions || []), text: x }));
  });
}

// Format WhatsApp: `kode` = perintah (siap disalin), "- " = daftar, "> " = kutipan, *tebal* = judul, _miring_ = keterangan.
function botHelp_(owner) {
  var g = owner ? '' : '!', K = function (c) { return waKode_(g + c); }, A = waKode_;
  var s = ['📖 *IRIS · Asisten Proyek BMI*',
    owner ? '> Siap *Bos*, ketik perintahnya langsung di chat ini.' : '> Di grup, awali perintah dengan tanda *!*',
    '', '📦 *CEK DATA*',
    '- ' + K('stok [material] [gudang]') + ' saldo gudang',
    '   _contoh:_ ' + K('stok kabel batola'),
    '- ' + K('progres <site>') + ' Total vs Plan material',
    '   _contoh:_ ' + K('progres jati baru rt 04'),
    '', '📊 *REKAP*',
    '- ' + K('rekap [kemarin | dd/mm] [sow] [kota]') + ' Daily Report hari itu',
    '- ' + K('mingguan [ini | lalu] [sow] [kota]') + ' rekap 7 hari terakhir',
    '- ' + K('bulanan [sow] [kota] [bulan]') + ' rekap bulanan (tanpa bulan = bulan lalu, ' + A('ini') + ' = bulan berjalan)',
    '   tambah ' + A('sow') + ' / ' + A('kota') + ' / ' + A('kota sow') + ' = ringkasan per SOW / per kota / tiap kota per SOW',
    '   _contoh:_ ' + K('bulanan fwa hulu sungai') + ' · ' + K('bulanan kota sow') + ' · ' + K('mingguan cluster martapura') + ' · ' + K('rekap kemarin kota'),
    '', '🏗️ *STATUS SITE*',
    '- ' + K('belum') + ' siapa yang belum kirim Daily Report hari ini',
    '- ' + K('foto [site]') + ' foto dokumentasi (tanpa site = 7 hari terakhir)',
    '- ' + K('izin [site]') + ' status permit & dokumen izin',
    '- ' + K('atp [site]') + ' ATP, RECTI, Opname, BA Closing',
    '- ' + K('rfs [sow] [kota]') + ' jumlah site RFS / On Going + HP RFS',
    '- ' + K('mandor [nama]') + ' mandor dan site yang dipegang (dari BA)',
    '- ' + K('selisih <site>') + ' BA bersih vs terpasang vs plan per material',
    '   _contoh:_ ' + K('izin fwa') + ' · ' + K('atp cluster') + ' · ' + K('rfs fwa tapin') + ' · ' + K('selisih lawahan'),
    '', '🔎 *CEK LAIN*',
    '- ' + K('site <kata>') + ' cari nama site',
    '- ' + K('potongan [kabel] [gudang]') + ' haspel utuh + potongan kabel',
    '- ' + K('ba <site | nomor BA | ID BA>') + ' detail BA (+ pembuat) atau daftar BA satu site',
    '- ' + K('ok <site> [alasan]') + ' jawab peringatan site tanpa laporan',
    '- ' + K('revisi <site> [dd/mm]') + ' perbaiki Daily Report yang sudah terkirim' + (owner ? '' : ' _(dikonfirmasi admin)_') +
      '; bisa satu pesan: ' + K('revisi lawahan cable 24c=150') + ', ' + K('revisi 24498 32739 hapus dobel'),
    '- ' + K('hapusba <nomor BA> [alasan]') + ' hapus BA salah input' + (owner ? '' : ' _(dikonfirmasi admin)_'),
    '- ' + K('iris <pertanyaan>') + ' tanya apa saja ke IRIS (AI): data proyek, istilah teknis, bikin pesan',
    '- ' + K('panduan') + ' PDF panduan perintah',
    '- ' + K('menu') + ' menu pilihan (polling, tinggal tekan)' + (owner ? ' · ' + A('menu admin') + ' menu admin' : ''),
    '- ' + K('bantu') + ' daftar ini',
    '- Kirim Excel stok WH dengan caption ' + K('stokwh') + ', dicocokkan dengan SALDO GUDANG',
    '', '⏰ *OTOMATIS KE GRUP*',
    '- *07:00* Today\'s Plan _(permit + implementasi)_',
    '- *07:05* site 3 hari tanpa laporan _(sekali; Senin diulang sampai di-!ok)_',
    '- *12:00* pengingat siang _(hanya bila ada yang belum lapor, di-tag)_',
    '- *17:30* pengingat Daily Report _(tag yang belum lapor)_',
    '- *19:00* yang masih belum lapor di-tag lagi',
    '- *Senin 07:00* rekap mingguan · *tgl 1* rekap bulanan',
    '- *Senin 08:00* minta Excel stok WH · *tgl 28* persiapan opname',
    '- Daily Report dicek _(tanggal, Total > Plan)_, BA baru diteruskan'];
  if (owner) s = s.concat(['', '🔔 *OTOMATIS KE ADMIN*',
    '- *07:00* stok di bawah standar _(+ perkiraan habis)_',
    '- *Senin 07:05* item melebihi Plan BOQ',
    '- *07:10* Excel stok WH 7 hari belum dikirim',
    '- *Senin & Kamis 07:15* pengingat tagihan & BA Pekerjaan mandor',
    '- *Minggu 22:00* backup spreadsheet · email bila gateway mati',
    '', '📝 *CATATAN & PENGINGAT*',
    '- ' + A('catat <teks>') + ' simpan catatan',
    '- ' + A('catatan [kata]') + ' 10 catatan terakhir',
    '- ' + A('ingatkan 14:30 <teks>') + ' · ' + A('besok 08:00 <teks>') + ' · ' + A('30m <teks>'),
    '- ' + A('pengingat') + ' daftar pengingat',
    '- ' + A('log [jumlah] [kata]') + ' aktivitas portal terakhir (LOG HISTORY)',
    '- ' + A('tagihan [mandor/site]') + ' cek BA Pekerjaan RPM (sudah terbit vs belum dibuat) & tagihan mandor',
    '- ' + A('mandorkey [key]') + ' hubungkan SPK/Termin/Kasbon Supabase Database-mandor',
    '', '📋 *TODAY\'S PLAN*',
    '- ' + A('permit <daftar>') + ' permit besok · ' + A('permit hapus'),
    '- ' + A('implementasi <daftar>') + ' tambah site/aktivitas besok',
    '   _isi:_ ' + A('- Nama Site') + ' = site · ' + A('-Pulling Cable') + ' = aktivitas',
    '- ' + A('implementasi buang <nama site>') + ' buang site otomatis',
    '- ' + A('implementasi hapus') + ' kembali ke daftar otomatis',
    '- ' + A('!pagi') + ' ' + A('!sore') + ' lihat contoh pesan',
    '- ' + A('sore kirim') + ' kirim pengingat laporan sekarang (' + A('sore kirim siang') + ' / ' + A('sore kirim malam') + ' = versi 12:00 / 19:00)',
    '', '👥 *TIM*',
    '- ' + A('tim <nama> <nomor>') + ' di-tag jam 17:30 · ' + A('tim hapus <nama>'),
    '- ' + A('wh <nama> <nomor>') + ' tim gudang · ' + A('wh hapus <nama>'),
    '', '📊 *STOK & BOQ*',
    '- ' + A('menipis') + ' stok di bawah standar',
    '- ' + A('batas <material> <angka>') + ' standar stok · ' + A('batas awal'),
    '- ' + A('setuju') + ' ' + A('batal') + ' usulan stok dari Excel WH',
    '- ' + A('hapusba ya') + ' ' + A('hapusba batal') + ' konfirmasi hapus BA',
    '- ' + A('revisi ya') + ' ' + A('revisi batal') + ' konfirmasi revisi Daily Report',
    '- ' + A('mangkrak') + ' site 3+ hari tanpa laporan',
    '- ' + A('boq') + ' item melebihi Plan BOQ',
    '- ' + A('<site> ok') + ' site itu tidak dilaporkan lagi · ' + A('boq ok'),
    '', '⚙️ *SISTEM*',
    '- ' + A('status') + ' gateway, antrean, jadwal, error hari ini',
    '- ' + A('backup') + ' backup spreadsheet sekarang · ' + A('backup bersih') + ' buang backup lama',
    '- ' + A('pulihkan') + ' cek & pulihkan Daily Report / log foto yang hilang (otomatis tiap jam)',
    '- ' + A('iris') + ' status tanya IRIS · ' + A('iris on') + ' ' + A('iris off') + ' · ' + A('iris kuota <n>'),
    '- ' + A('iris stiker') + ' daftar stiker IRIS · ' + A('iris stiker <nama> [kirim]') + ' kirim stiker',
    '- ' + A('iris stiker jadwal') + ' stiker otomatis · ' + A('iris stiker otomatis on/off'),
    '- ' + A('iris sapa <nama> [| pesannya]') + ' IRIS menyapa anggota (di chat pribadi: ke grup utama)',
    '- ' + A('iris perkenalan') + ' IRIS memperkenalkan diri _(di grup langsung; di chat pribadi pratinjau, lalu_ ' + A('iris perkenalan kirim') + '_)_',
    '- ' + A('grup') + ' grup WA per region · ' + A('grup pontianak <nama grup>') + ' laporan Pontianak ke grup sendiri',
    '- ' + A('panduan lengkap') + ' PDF semua perintah (ke chat pribadi)']);
  return s.join('\n');
}

// 69154 -> "69.154", 1.5 -> "1,5"
function botNum_(n) {
  var neg = n < 0, a = Math.round(Math.abs(n) * 100) / 100, i = Math.floor(a), d = Math.round((a - i) * 100);
  return (neg ? '-' : '') + String(i).replace(/\B(?=(\d{3})+(?!\d))/g, '.') + (d ? ',' + ('0' + d).slice(-2).replace(/0$/, '') : '');
}

var BOT_MATERIAL_ALIAS_ = { kabel: 'cable', tiang: 'pole', klem: 'clam', galvanis: 'galvanis', sling: 'sling', hdpe: 'hdpe' };
var BOT_GUDANG_ALIAS_ = { bjm: 'banjarmasin', ptk: 'pontianak', pml: 'pemalang', tpn: 'tapin', hst: 'hulu sungai', tnl: 'tanah laut', bka: 'barito', batola: 'barito', btk: 'barito' };

// SALDO GUDANG di spreadsheet Portal FTTH (dihitung dari BA TRANSAKSI): judul di baris 3.
function botStok_(arg) {
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('SALDO GUDANG');
  if (!sh || sh.getLastRow() < 4) return 'Tab SALDO GUDANG belum berisi data.';
  var vals = sh.getRange(1, 1, sh.getLastRow(), Math.min(sh.getLastColumn(), 10)).getValues(), hr = -1, c = {};
  for (var i = 0; i < Math.min(6, vals.length) && hr < 0; i++) {
    var head = vals[i].map(normHeader_);
    if (head.indexOf('designator') >= 0 && head.indexOf('saldo') >= 0) {
      hr = i; c = { g: head.indexOf('gudang'), d: head.indexOf('designator'), s: head.indexOf('saldo') };
    }
  }
  if (hr < 0) return 'Kolom Designator / Saldo tidak ditemukan di SALDO GUDANG.';
  // Kata yang cocok dengan nama gudang (atau singkatannya) = filter gudang; sisanya harus ada semua di Designator.
  // Tanpa nama gudang = semua gudang. Kata Indonesia diterjemahkan dulu (kabel -> cable, tiang -> pole).
  var gudangs = [];
  for (var r0 = hr + 1; r0 < vals.length; r0++) {
    var g0 = c.g >= 0 ? String(vals[r0][c.g] || '').trim() : '';
    if (g0 && gudangs.indexOf(g0) < 0) gudangs.push(g0);
  }
  var words = arg.toLowerCase().split(/\s+/).filter(Boolean), area = [], mat = [];
  words.forEach(function (w) {
    w = BOT_GUDANG_ALIAS_[w] || w;
    var hit = w !== 'gudang' && gudangs.filter(function (g) { return g.toLowerCase().indexOf(w) >= 0; });
    if (hit && hit.length) area = area.concat(hit);
    else if (w !== 'gudang') mat.push(BOT_MATERIAL_ALIAS_[w] || w);
  });
  var by = {}, order = [], minus = false;
  for (var r = hr + 1; r < vals.length; r++) {
    var d = String(vals[r][c.d] || '').trim(), sal = cellNumber_(vals[r][c.s]);
    var g = c.g >= 0 ? String(vals[r][c.g] || '').trim() || '-' : '-';
    if (!d || (area.length && area.indexOf(g) < 0)) continue;
    if (mat.length ? !mat.every(function (m) { return d.toLowerCase().indexOf(m) >= 0; }) : !sal) continue;
    if (!by[g]) { by[g] = []; order.push(g); }
    by[g].push(d + ': ' + botNum_(sal));
    if (sal < 0) minus = true;
  }
  if (!order.length) return arg ? 'Tidak ada material yang cocok dengan "' + arg + '". Contoh: \\`stok kabel\\`, \\`stok tiang batola\\`.' : 'Semua saldo gudang 0.';
  var out = ['*Stok gudang*' + (arg ? ' "' + arg + '"' : '')];
  order.forEach(function (g) { out.push('', '_' + g + '_'); out = out.concat(by[g]); });
  var pd = botPotonganData_(), potLines = [];
  order.forEach(function (g) {
    var x = pd[botGudangKey_(g).toLowerCase()];
    if (!x) return;
    by[g].forEach(function (line) {
      var d = line.split(':')[0], o = x.items[d];
      if (o) potLines.push('- ' + d + ' (' + botGudangKey_(g) + '): ' + botPotonganTeks_(o));
    });
  });
  if (potLines.length) out = out.concat(['', '✂️ _Rincian kabel (Excel WH ' + (pd[Object.keys(pd)[0]] || {}).tgl + ')_ · ' + waKode_('potongan <kabel>') + ' untuk daftar']).concat(potLines);
  if (minus) out.push('', 'Angka minus = barang keluar lebih banyak dari BA Masuk yang tercatat.');
  return out.join('\n');
}

// Cocokkan nama site: semua kata di arg harus ada di nama. -> [{name, sow}]
function botFindSites_(arg) {
  var words = arg.toLowerCase().split(/\s+/).filter(Boolean), res = getSites_();
  if (!words.length || res.status !== 'success') return [];
  return res.sites.filter(function (s) {
    var n = s.name.toLowerCase();
    return words.every(function (w) { return n.indexOf(w) >= 0; });
  });
}

function botSite_(arg) {
  if (!arg) return 'Tulis kata yang dicari, mis. \\`site jati baru\\`.';
  var hit = botFindSites_(arg);
  if (!hit.length) return 'Tidak ada site yang cocok dengan "' + arg + '".';
  return ['*' + hit.length + ' site cocok*'].concat(hit.slice(0, 15).map(function (s) {
    return '- ' + s.name + ' (' + s.sow + ')' + (s.region ? ', ' + s.region : '');
  })).concat(hit.length > 15 ? ['... dan ' + (hit.length - 15) + ' lagi, perjelas kata kuncinya.'] : []).join('\n');
}

// Total (DAILY REPORT EMR) vs Plan (MASTER BOQ CLUSTER) per kolom material.
function botProgres_(arg) {
  if (!arg) return 'Tulis nama site, mis. \\`progres jati baru rt 04\\`.';
  var hit = botFindSites_(arg);
  if (!hit.length) return 'Tidak ada site yang cocok dengan "' + arg + '". Coba \\`site ' + arg.split(/\s+/)[0] + '\\`.';
  if (hit.length > 3) return botSite_(arg) + '\n\nPerjelas nama site-nya.';
  var bsh = boqSheet_(), bh = sheetHeader_(bsh), bdata = boqData_(bsh, bh), bmats = materialCols_(bh);
  var dsh = dailySheet_(), dh = sheetHeader_(dsh), cTgl = dh.idx['tanggal'], cStart = dh.idx['start implementation'];
  return hit.map(function (s) {
    var r = boqRowIndex_(bdata, bh, s.name, s.sow), plan = {}, pObj = r >= 0 ? planFromRow_(bh, bdata[r]) : null;
    if (r >= 0) bmats.forEach(function (m) { var v = cellNumber_(bdata[r][m.idx]); if (v) plan[m.col] = v; });
    var rows = clusterRows_(dsh, dh, s.name, s.sow), last = '', startImpl = '', startRef = '';
    rows.forEach(function (row) {
      var t = botDmy_(row[cTgl]), tk = t ? botDmyKey_(t) : '';
      if (t && (!last || tk > botDmyKey_(last))) last = t;
      if (cStart !== undefined) {
        var si = botDmy_(row[cStart]);
        if (si && (!startImpl || (tk && (!startRef || tk >= startRef)))) {
          startImpl = si;
          if (tk) startRef = tk;
        }
      }
    });
    var ct = clusterTotals_(dsh, s.name, pObj ? pObj.items.map(function (x) { return x.key; }) : [], s.sow, pObj || { skipPlan: true });
    var tot = sumByMaterial_(ct.totals);
    var cols = MATERIAL_HEADERS_.map(normHeader_).filter(function (k) { return plan[k] || tot[k]; });
    var head = '*' + s.name + '* (' + s.sow + ')';
    if (!cols.length) return head + '\nBelum ada BOQ Plan maupun Daily Report.';
    var lines = cols.map(function (k) {
      var t = Math.max(0, tot[k] || 0), p = plan[k] || 0, title = MATERIAL_HEADERS_[MATERIAL_HEADERS_.map(normHeader_).indexOf(k)].replace(/\s*\(.*$/, '');
      return title + ': ' + botNum_(t) + (p ? ' / ' + botNum_(p) + ' (' + Math.round(t / p * 100) + '%)' : ' (tanpa plan)');
    });
    return [head, 'Start Implementasi: ' + (startImpl || '-'), 'Laporan terakhir: ' + (last || '-')].concat(lines).join('\n');
  }).join('\n\n');
}

// Isi sel Tanggal (teks dd/mm/yyyy atau Date) -> 'dd/MM/yyyy' ('' bila kosong).
function botDmy_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, BOT_TZ_.id, 'dd/MM/yyyy');
  var m = String(v || '').trim().replace(/^'/, '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return m ? ('0' + m[1]).slice(-2) + '/' + ('0' + m[2]).slice(-2) + '/' + m[3] : '';
}
function botDmyKey_(t) { return t.slice(6) + t.slice(3, 5) + t.slice(0, 2); }

// rekap [kemarin | dd/mm] [sow] [kota] : Daily Report satu hari, boleh disaring SOW dan/atau kota (Region DATA BASE).
function botRekap_(arg) {
  var now = new Date(), day = Utilities.formatDate(now, BOT_TZ_.id, 'dd/MM/yyyy'), lain = [], m, pilih = false;
  String(arg || '').toLowerCase().split(/\s+/).filter(Boolean).forEach(function (w) {
    if (w === 'hari' || w === 'ini') return;
    if (w === 'kemarin') { day = Utilities.formatDate(new Date(now.getTime() - 864e5), BOT_TZ_.id, 'dd/MM/yyyy'); pilih = true; }
    else if ((m = w.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/))) { day = botDmy_(m[1] + '/' + m[2] + '/' + (m[3] || Utilities.formatDate(now, BOT_TZ_.id, 'yyyy'))); pilih = true; }
    else lain.push(w);
  });
  var km = lain.length || BOT_GRUP_CTX_ !== null ? botKotaMap_() : null, f = km ? botFilterSowKota_(lain, km) : { sow: '', kota: '', region: '', sisa: [] };
  if (f.sisa.length) return botFilterSalah_('rekap', f.sisa.join(' '), km) + ' ' + waKode_('rekap kemarin fwa');
  if (f.perSow || f.perKota) {
    var p = day.split('/'), ms = Date.UTC(+p[2], +p[1] - 1, +p[0]) - 8 * 3600000 + 12 * 3600000;
    return botRekapPeriode_(ms, ms, '📊 *REKAP HARIAN' + botLabelFilter_(f) + '* ' + day, botOptFilter_(f, km));
  }
  var sh = dailySheet_(), h = sheetHeader_(sh), last = sh.getLastRow();
  if (last < 2) return 'DAILY REPORT EMR masih kosong.';
  var c = { t: h.idx['tanggal'], n: h.idx['cluster name'], s: h.idx['sow'], p: h.idx['pic'], r: h.idx['ringkasan pencapaian'], a: h.idx['today activity'] };
  var width = Math.max(c.t, c.n, c.s, c.p, c.r, c.a) + 1;
  var semua = sh.getRange(2, 1, last - 1, width).getValues().filter(function (r) {
    return !/^(saldo awal|koreksi total)/i.test(String(r[c.a] || '')) && (!km || botRowLolos_(r, c, f, km));
  });
  var rows = semua.filter(function (r) { return botDmy_(r[c.t]) === day; });
  var label = [f.sow, f.kota, f.region && 'Region ' + f.region, km && botFilterGrup_(f) && 'Region ' + botGrupNama_(BOT_GRUP_CTX_)].filter(Boolean).join(' · '), catatan = '';
  if (!rows.length && !pilih) {
    // Hari ini belum ada laporan (biasanya dikirim malam): tampilkan hari terakhir yang ada laporannya.
    var kunciHari = botDmyKey_(day), akhir = '';
    semua.forEach(function (r) { var d = botDmy_(r[c.t]), k = d && botDmyKey_(d); if (k && k < kunciHari && k > (akhir ? botDmyKey_(akhir) : '')) akhir = d; });
    if (akhir) { catatan = '> Hari ini (' + day + ') belum ada laporan, ditampilkan laporan terakhir.'; day = akhir; rows = semua.filter(function (r) { return botDmy_(r[c.t]) === day; }); }
  }
  if (!rows.length) return 'Belum ada Daily Report' + (label ? ' ' + label : '') + ' tanggal ' + day + '.';
  return ['*Rekap Daily Report ' + day + '*' + (label ? ' · ' + label : '') + ' (' + rows.length + ' laporan)'].concat(catatan ? [catatan] : []).concat(rows.map(function (r, i) {
    return (i + 1) + '. ' + siteName_(r[c.n]) + (r[c.s] ? ' (' + r[c.s] + ')' : '') + (r[c.p] ? ' - ' + r[c.p] : '') +
      '\n   ' + (String(r[c.r] || '').trim() || '-').slice(0, 300);
  })).join('\n');
}

function botCatat_(arg, from) {
  if (!arg) return 'Tulis isinya, mis. \\`catat beli 2 roll cable 24C\\`.';
  var sh = sheetWithHeader_(BOT_NOTE_SHEET_, BOT_NOTE_HEADER_);
  sh.appendRow(rowByHeader_(sheetHeader_(sh), { 'Timestamp': new Date(), 'Dari': String(from || ''), 'Catatan': /^[=+\-@]/.test(arg) ? "'" + arg : arg }));
  return 'Tercatat (' + (sh.getLastRow() - 1) + ' catatan di tab ' + BOT_NOTE_SHEET_ + ').';
}

function botCatatan_(arg) {
  var ss = getWaspangSpreadsheet_(), sh = ss.getSheetByName(BOT_NOTE_SHEET_);
  if (!sh || sh.getLastRow() < 2) return 'Belum ada catatan. Mulai dengan \\`catat <teks>\\`.';
  var h = sheetHeader_(sh), q = arg.toLowerCase();
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, h.width).getValues().filter(function (r) {
    return !q || String(r[h.idx['catatan']]).toLowerCase().indexOf(q) >= 0;
  }).slice(-10);
  if (!rows.length) return 'Tidak ada catatan yang berisi "' + arg + '".';
  return ['*Catatan' + (q ? ' "' + arg + '"' : ' terakhir') + '*'].concat(rows.map(function (r) {
    var t = r[h.idx['timestamp']];
    return '- ' + (t instanceof Date ? Utilities.formatDate(t, BOT_TZ_.id, 'dd/MM HH:mm') + ' ' : '') + r[h.idx['catatan']];
  })).join('\n');
}

// "14:30 teks" (hari ini, atau besok bila jamnya sudah lewat), "besok 08:00 teks", "30m teks", "2j teks".
function botIngatkan_(arg, jid) {
  if (!jid) return 'Tujuan pengingat tidak diketahui.';
  var now = Date.now(), due = 0, text = '', m;
  if ((m = arg.match(/^(\d+)\s*(m|mnt|menit|j|jam)\s+([\s\S]+)$/i))) {
    due = now + Number(m[1]) * (/^m/i.test(m[2]) ? 60000 : 3600000);
    text = m[3];
  } else if ((m = arg.match(/^(besok\s+)?(\d{1,2})[:.](\d{2})\s+([\s\S]+)$/i))) {
    var hh = Number(m[2]), mm = Number(m[3]);
    if (hh > 23 || mm > 59) return 'Jamnya tidak valid.';
    var today = Utilities.formatDate(new Date(now), BOT_TZ_.id, 'yyyy-MM-dd');
    due = new Date(today + 'T' + ('0' + hh).slice(-2) + ':' + ('0' + mm).slice(-2) + ':00+08:00').getTime();
    if (m[1] || due <= now) due += 864e5;
    text = m[4];
  } else {
    return 'Contoh: \\`ingatkan 14:30 rapat Waspang\\`, \\`ingatkan besok 08:00 kirim BA\\`, \\`ingatkan 30m telpon mandor\\`.';
  }
  if (due - now > 30 * 864e5) return 'Pengingat paling lama 30 hari ke depan.';
  var key = WAQ_PREFIX_ + due + '_r' + Math.floor(Math.random() * 1e6);
  PropertiesService.getScriptProperties().setProperty(key, JSON.stringify({
    t: now, n: 0, last: 0, due: due, to: jid, files: [], text: waText_('⏰ Pengingat: ' + text.trim()).slice(0, 3000)
  }));
  var hari = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'][Number(Utilities.formatDate(new Date(due), BOT_TZ_.id, 'u')) - 1];
  return 'Siap, diingatkan ' + hari + ' ' + Utilities.formatDate(new Date(due), BOT_TZ_.id, 'dd/MM HH:mm') + ' ' + BOT_TZ_.label + '.';
}

function botPengingat_(jid) {
  var all = PropertiesService.getScriptProperties().getProperties(), list = [];
  Object.keys(all).filter(function (k) { return k.indexOf(WAQ_PREFIX_) === 0; }).sort().forEach(function (k) {
    try { var j = JSON.parse(all[k]); if (j.due && j.to === jid) list.push(j); } catch (e) {}
  });
  if (!list.length) return 'Tidak ada pengingat yang menunggu.';
  return ['*Pengingat menunggu*'].concat(list.map(function (j) {
    return '- ' + Utilities.formatDate(new Date(j.due), BOT_TZ_.id, 'dd/MM HH:mm') + ' ' + String(j.text).replace(/^⏰ Pengingat: /, '');
  })).join('\n');
}

// ===================== JADWAL BOT: TODAY'S PLAN 07:00 DAN PENGINGAT LAPORAN 17:30 (WITA) =====================
// Tanpa trigger Apps Script: tiap kali laptop mengambil antrean (WA_PULL, tiap 15 detik), jadwal dicek. Begitu lewat jamnya
// (dan belum lewat batas), pesan dibuat dari data terbaru lalu masuk antrean ke grup. Laptop mati sampai lewat batas = hari
// itu dilewati. Script Properties (opsional): BOT_JADWAL = off (matikan), BOT_PIC (bawaan Rama), BOT_REGION (bawaan Banjarmasin).
// Permit dikirim pemilik lewat chat pribadi ("permit" + daftar) dan dipakai di Today's Plan berikutnya.
// Nomor WA tim untuk di-tag disimpan lewat perintah "tim <nama> <nomor>" (nama = PIC di Daily Report).
var BOT_JADWAL_ = [
  { id: 'PAGI', from: '07:00', until: '10:00', perGrup: true, build: function (now) { return { text: botPagi_(now), mentions: [] }; } },
  { id: 'SIANG', from: '12:00', until: '14:00', perGrup: true, build: function (now) { return botSore_(now, 'siang'); } },   // hanya bila ada yang belum lapor
  { id: 'SORE', from: '17:30', until: '19:30', perGrup: true, build: function (now) { return botSore_(now); } },
  { id: 'MALAM', from: '19:00', until: '21:00', perGrup: true, build: function (now) { return botSore_(now, 'malam'); } },   // hanya bila masih ada yang belum
  { id: 'STOK', from: '07:00', until: '10:00', ownerOnly: true, build: function (now) { return { text: botStokMenipis_(Number(botWita_(now, 'u')) === 1), to: botOwnerJid_() }; } },   // Senin: daftar lengkap
  { id: 'MINGGU', from: '07:00', until: '10:00', day: 1, perGrup: true, build: function (now) { return { text: botMingguan_(now) }; } },
  { id: 'BULAN', from: '07:00', until: '10:00', date: 1, perGrup: true, build: function (now) { return { text: botBulanan_(now) }; } },
  { id: 'MANGKRAK', from: '07:05', until: '10:00', perGrup: true, build: function (now) { return botMangkrak_(now, Number(botWita_(now, 'u')) === 1 ? 'senin' : false); } },
  { id: 'BOQ', from: '07:05', until: '10:00', day: 1, ownerOnly: true, build: function (now) { return { text: botBoqLewat_(now), to: botOwnerJid_() }; } },   // Senin saja
  { id: 'WH', from: '08:00', until: '11:00', build: function (now) { return botWhIngat_(now); } },   // Senin, tanggal 28 dan tanggal 1
  { id: 'WHBASI', from: '07:10', until: '10:00', ownerOnly: true, build: function (now) { return { text: botWhBasi_(now), to: botOwnerJid_() }; } },
  { id: 'TAGIHAN', from: '07:15', until: '10:30', days: [1, 4], ownerOnly: true, build: function (now) { return { text: botTagihanMandor_('', true), to: botOwnerJid_() }; } }   // Senin & Kamis ke pribadi pemilik
];
var BOT_GARIS_ = new Array(38).join('≡');

function botWita_(ms, fmt) { return Utilities.formatDate(new Date(ms), BOT_TZ_.id, fmt); }

function botJadwal_() {
  var props = PropertiesService.getScriptProperties();
  if (String(props.getProperty('BOT_JADWAL') || '').trim().toLowerCase() === 'off') return;
  var now = Date.now(), hm = botWita_(now, 'HH:mm'), today = botWita_(now, 'yyyyMMdd');
  BOT_JADWAL_.forEach(function (j) {
    if (hm < j.from || hm >= j.until || props.getProperty('BOT_SENT_' + j.id) === today) return;
    if (j.day && Number(botWita_(now, 'u')) !== j.day) return;   // u: 1 = Senin
    if (j.days && j.days.indexOf(Number(botWita_(now, 'u'))) < 0) return;   // beberapa hari dalam seminggu (mis. [1, 4] = Senin & Kamis)
    if (j.date && Number(botWita_(now, 'd')) !== j.date) return;   // tanggal dalam bulan
    if (j.ownerOnly && !botOwnerJid_()) return;
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return;
    try {
      if (props.getProperty('BOT_SENT_' + j.id) === today) return;
      props.setProperty('BOT_SENT_' + j.id, today);   // dulu ditandai, supaya tidak terkirim dua kali bila gagal di tengah
      // Ada grup region (perintah "grup"): pesan grup dibuat per grup, masing-masing hanya berisi site / tim region itu.
      var ctxs = j.perGrup && botGrupAktif_() ? [''].concat(Object.keys(botGrupMap_())) : [null];
      ctxs.forEach(function (ctx) {
        if (!j.ownerOnly && botGrupMati_(ctx || '')) return;   // IRIS sedang dimatikan di grup ini
        BOT_GRUP_CTX_ = ctx;
        try {
          var msg = j.build(now);
          if (!msg || !msg.text) return;
          if ((j.ownerOnly || 'to' in msg) && !msg.to) return;
          if (ctx) msg.grup = ctx;
          waAntreBagian_(waPecah_(waText_(msg.text)), msg, '_' + j.id.toLowerCase() + (ctx ? '_' + ctx.toLowerCase().replace(/\W+/g, '') : ''));   // pesan panjang (rekap bulanan) jadi beberapa bagian
          if (!msg.to) try { botStikerJadwal_(j.id, msg, now, ctx); } catch (e) { console.error('Stiker jadwal ' + j.id + ': ' + e); }
        } catch (e) {
          console.error('Jadwal bot ' + j.id + (ctx ? ' (' + ctx + ')' : '') + ': ' + e);
        } finally {
          BOT_GRUP_CTX_ = null;
        }
      });
      if (j.id === 'PAGI') Object.keys(props.getProperties()).forEach(function (k) {   // permit / implementasi hari yang sudah lewat
        var m = k.match(/^BOT_(PERMIT|IMPL|IMPLX)_(\d{8})$/);
        if (m && m[2] < today) props.deleteProperty(k);
      });
    } catch (e) {
      console.error('Jadwal bot ' + j.id + ': ' + e);
    } finally {
      lock.releaseLock();
    }
  });
  try { botBaBaru_(); } catch (e) { console.error('BA baru: ' + e); }
}

// Baris Daily Report asli (tanpa Saldo awal / Koreksi Total) -> [{day: 'dd/MM/yyyy', site, pic, act}]
function botDailyRows_() {
  var sh = dailySheet_(), h = sheetHeader_(sh), last = sh.getLastRow();
  if (last < 2) return [];
  var c = { ts: h.idx['timestamp'], t: h.idx['tanggal'], n: h.idx['cluster name'], p: h.idx['pic'], a: h.idx['today activity'], s: h.idx['sow'] };
  var width = Math.max(c.ts, c.t, c.n, c.p, c.a, c.s === undefined ? 0 : c.s) + 1;
  var km = BOT_GRUP_CTX_ !== null ? botKotaMap_() : null;
  return sh.getRange(2, 1, last - 1, width).getValues().filter(function (r) {
    return !/^(saldo awal|koreksi total)/i.test(String(r[c.a] || '')) && (!km || botGrupSite_(r[c.n], c.s === undefined ? '' : r[c.s], km) === BOT_GRUP_CTX_);
  }).map(function (r) {
    return { day: botDmy_(r[c.t]) || botDmy_(r[c.ts]), sent: botDmy_(r[c.ts]), site: siteName_(r[c.n]), pic: String(r[c.p] || '').trim(), act: String(r[c.a] || '') };
  });
}

// "- Tanam tiang\n- Pulling cable Line B\n\nObstacle ..." -> ['Planting Pole', 'Pulling Cable Line B']
function botAktivitas_(text) {
  var out = [];
  String(text || '').split(/\r?\n/).some(function (l) {
    l = l.replace(/^[\s\-•*]+/, '').trim();
    if (/^(obstacle|kendala)/i.test(l)) return true;
    if (!l) return false;
    var line = (l.match(/\bline\s+([a-d])\b/i) || [])[1];
    if (/tanam|penanaman|planting/i.test(l)) l = 'Planting Pole';
    else if (/digging|galian/i.test(l)) l = 'Digging Pole';
    else if (/pulling|tarik(an)?\s*kabel|penarikan/i.test(l)) l = 'Pulling Cable' + (line ? ' Line ' + line.toUpperCase() : '');
    else if (/(instal+|pemasangan|pasang)\s*acc/i.test(l)) l = 'Install Accessories';
    else l = l.charAt(0).toUpperCase() + l.slice(1);
    if (out.indexOf(l) < 0) out.push(l);
    return false;
  });
  return out;
}

// Tanggal Today's Plan yang memakai permit / implementasi yang dikirim sekarang: sebelum 07:00 = hari ini, sesudahnya = besok.
function botPermitKey_(now, jenis) {
  return 'BOT_' + (jenis || 'PERMIT') + '_' + botWita_(botWita_(now, 'HH:mm') < '07:00' ? now : now + 864e5, 'yyyyMMdd');
}

// Daftar Implementasi otomatis untuk Today's Plan tanggal todayKey: site + aktivitas dari hari Daily Report terakhir sebelumnya.
function botPagiOtomatis_(todayKey) {
  var rows = botDailyRows_().filter(function (r) { return r.day && botDmyKey_(r.day) < todayKey; });
  var lastDay = rows.reduce(function (m, r) { var k = botDmyKey_(r.day); return k > m ? k : m; }, '');
  var sites = [], acts = {};
  rows.forEach(function (r) {
    if (botDmyKey_(r.day) !== lastDay || !r.site) return;
    if (!acts[r.site]) { acts[r.site] = []; sites.push(r.site); }
    botAktivitas_(r.act).forEach(function (a) { if (acts[r.site].indexOf(a) < 0) acts[r.site].push(a); });
  });
  return { sites: sites, acts: acts };
}

function botImplBuang_(key) {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(key) || '[]'); } catch (e) { return []; }
}

function botPagi_(now) {
  var props = PropertiesService.getScriptProperties(), todayKey = botWita_(now, 'yyyyMMdd');
  var oto = botPagiOtomatis_(todayKey), acts = oto.acts, buang = botImplBuang_('BOT_IMPLX_' + todayKey);
  // implementasi buang <kata>: site otomatis yang namanya memuat kata itu tidak dimasukkan
  var sites = oto.sites.filter(function (n) { return !buang.some(function (k) { return n.toLowerCase().indexOf(k) >= 0; }); });
  var reg = BOT_GRUP_CTX_ || '';   // grup region: permit / implementasi (perintah pemilik) hanya untuk grup utama
  var permit = reg ? '' : props.getProperty('BOT_PERMIT_' + todayKey) || '';
  var impl = reg ? '' : props.getProperty('BOT_IMPL_' + todayKey) || '';   // dari perintah implementasi, ditambahkan ke daftar dari Daily Report terakhir
  var s = ['» *TODAY\'S PLAN*  : ' + botWita_(now, 'dd/MM/yyyy'),
    '» *PIC*  :  ' + ((reg && props.getProperty('BOT_PIC_' + reg.toUpperCase())) || props.getProperty('BOT_PIC') || 'Rama'),
    '» *REGION*  : ' + (reg || props.getProperty('BOT_REGION') || 'Banjarmasin'),
    BOT_GARIS_];
  if (permit) s = s.concat(['*Permit*', 'Cluster :'], permit.split('\n'), ['']);   // tanpa permit malam itu = bagian Permit tidak ada
  // Daftar dari perintah implementasi digabung ke daftar otomatis: site baru ditambah di bawah.
  // Site yang sama dengan daftar otomatis: aktivitasnya diganti dengan yang dikirim pemilik.
  // Aktivitas sebelum site pertama (mis. "- Rumpiang" yang ditampilkan WhatsApp sebagai bullet) dianggap nama site.
  var cur = null;
  impl.split('\n').forEach(function (l) {
    if (!l) return;
    if (/^- /.test(l) || !cur) {
      var nm = l.replace(/^-\s*/, '').trim(), ada = sites.filter(function (x) { return x.toLowerCase() === nm.toLowerCase(); })[0];
      cur = ada || nm;
      acts[cur] = [];
      if (!ada) sites.push(nm);
    } else {
      var a = l.replace(/^-/, '').trim();
      if (a && !acts[cur].some(function (x) { return x.toLowerCase() === a.toLowerCase(); })) acts[cur].push(a);
    }
  });
  s.push('Implementasi');
  if (!sites.length) s.push('-');
  sites.forEach(function (n) {
    s.push('- ' + n);
    (acts[n].length ? acts[n] : ['-']).forEach(function (a) { s.push('-' + a); });
  });
  s.push(BOT_GARIS_, 'TERIMAKASIH');
  return s.join('\n');
}

function botTim_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('BOT_TIM') || '{}'); } catch (e) { return {}; }
}

// 17:30: tim yang belum mengirim Daily Report hari ini di-tag; yang sudah disebut namanya.
// "sore kirim [siang|malam]": pengingat laporan dikirim saat itu juga, di luar jadwal (tag yang belum lapor),
// ke grup utama dan tiap grup region, lalu stiker seperti jadwalnya (17:30 / 12:00 / 19:00).
// siang / malam hanya terkirim ke grup yang masih punya tim belum lapor.
function botSoreKirim_(jenis) {
  var now = Date.now(), id = jenis === 'siang' ? 'SIANG' : jenis === 'malam' ? 'MALAM' : 'SORE', hasil = [];
  var ctxs = botGrupAktif_() ? [''].concat(Object.keys(botGrupMap_())) : [null];
  ctxs.forEach(function (ctx, i) {
    var nama = ctx || botGrupNama_('') || 'grup';
    if (botGrupMati_(ctx || '')) { hasil.push(nama + ': dilewati (IRIS OFF)'); return; }
    BOT_GRUP_CTX_ = ctx;
    try {
      var msg = botSore_(now, jenis);
      if (!msg.text) { hasil.push('- ' + nama + ': semua sudah lapor, tidak dikirim'); return; }
      PropertiesService.getScriptProperties().setProperty(WAQ_PREFIX_ + (now + i) + '_sore' + (ctx ? '_' + ctx.toLowerCase().replace(/\W+/g, '') : ''), JSON.stringify({
        t: now + i, n: 0, last: 0, files: [], to: '', grup: ctx || '', mentions: msg.mentions || [], text: waText_(msg.text)
      }));
      try { botStikerJadwal_(id, msg, now, ctx); } catch (e) { console.error('Stiker ' + id + ': ' + e); }
      hasil.push('- ' + nama + ': terkirim' + (msg.mentions.length ? ', ' + msg.mentions.length + ' orang di-tag' : ', tidak ada yang di-tag'));
    } finally {
      BOT_GRUP_CTX_ = null;
    }
  });
  return 'Pengingat ' + (jenis || 'laporan') + ' dikirim:\n' + hasil.join('\n');
}

// jenis: (kosong) = 17:30 lengkap dengan daftar yang sudah; 'siang' (12:00) dan 'malam' (19:00) = hanya bila ada yang belum lapor.
function botSore_(now, jenis) {
  var day = botWita_(now, 'dd/MM/yyyy'), tim = botTimGrup_(BOT_GRUP_CTX_);
  var pics = botDailyRows_().filter(function (r) { return r.day === day || r.sent === day; })
    .map(function (r) { return r.pic.toLowerCase(); }).filter(Boolean);
  var sudah = [], belum = [];
  Object.keys(tim).sort().forEach(function (n) {
    var k = n.toLowerCase();
    (pics.some(function (p) { return p.indexOf(k) >= 0 || k.indexOf(p) >= 0; }) ? sudah : belum).push(n);
  });
  if (jenis && !belum.length) return { text: '', mentions: [] };   // siang / malam: semua sudah lapor (atau belum ada tim) = tidak ada pesan
  if (jenis === 'siang') return { text: ['🕛 *Pengingat Siang* · ' + day,
    '> Siang tim! Daily Report hari ini belum masuk. Kalau sempat, kirim progres pagi lewat Portal Waspang ya. 🙏', '',
    '*Belum laporan* (' + belum.length + ')'].concat(belum.map(function (n) { return '- @' + tim[n]; })).join('\n'),
    mentions: belum.map(function (n) { return tim[n]; }) };
  if (jenis === 'malam') return { text: ['🕖 *Daily Report Belum Masuk* · ' + day,
    '> Sudah jam 19:00, laporan berikut belum masuk. Mohon segera dikirim lewat Portal Waspang. 🙏', '',
    '*Belum laporan* (' + belum.length + ')'].concat(belum.map(function (n) { return '- @' + tim[n]; }),
    sudah.length ? ['', '*Sudah laporan* (' + sudah.length + '): ' + sudah.join(', ')] : []).join('\n'),
    mentions: belum.map(function (n) { return tim[n]; }) };
  var s = ['⏰ *Pengingat Laporan Harian* · ' + day, '> Mohon kirim Daily Report hari ini lewat Portal Waspang sebelum pulang.'];
  if (belum.length) s = s.concat(['', '*Belum laporan* (' + belum.length + ')'], belum.map(function (n) { return '- @' + tim[n]; }));
  if (sudah.length) s.push('', '*Sudah laporan* (' + sudah.length + '): ' + sudah.join(', ') + ' 🙏');
  if (Object.keys(tim).length && !belum.length) s.push('', 'Semua tim sudah laporan hari ini, terima kasih 🙏');
  return { text: s.join('\n'), mentions: belum.map(function (n) { return tim[n]; }) };
}

// permit <daftar, satu cluster per baris> | permit (lihat) | permit hapus
function botPermit_(arg) {
  var now = Date.now(), key = botPermitKey_(now), props = PropertiesService.getScriptProperties();
  var tgl = key.slice(-2) + '/' + key.slice(-4, -2) + '/' + key.slice(-8, -4);
  if (/^hapus$/i.test(arg)) { props.deleteProperty(key); return 'Permit untuk Today\'s Plan ' + tgl + ' dihapus.'; }
  if (!arg) {
    var cur = props.getProperty(key);
    return cur ? '*Permit ' + tgl + '*\n' + cur : 'Belum ada permit untuk ' + tgl + '. Kirim \\`permit\\` diikuti daftar cluster, satu per baris.';
  }
  var lines = arg.split(/\r?\n/).map(function (l) {
    return l.replace(/\t+/g, '  ').replace(/^[\s\-•*]+/, '').replace(/\s{3,}/g, '  ').trim();
  }).filter(function (l) { return l && !/^cluster\s*:?$/i.test(l); });
  if (!lines.length) return 'Daftar permit kosong.';
  props.setProperty(key, lines.map(function (l) { return '- ' + l; }).join('\n').slice(0, 6000));
  return 'Siap, ' + lines.length + ' permit masuk Today\'s Plan ' + tgl + ' jam 07:00.';
}

// implementasi <daftar, satu per baris> | implementasi (lihat) | implementasi hapus
// Daftar dari pemilik ditambahkan ke blok Implementasi otomatis (dari Daily Report terakhir) di Today's Plan berikutnya. Site yang namanya sama dengan daftar otomatis: aktivitasnya menimpa yang dari Daily Report.
// Format sama dengan Today's Plan: bullet tanpa spasi = aktivitas ("-Pulling Cable"); bullet + spasi ("• Rumpiang", "- Rumpiang") atau baris tanpa bullet = site.
function botImplementasi_(arg) {
  var now = Date.now(), key = botPermitKey_(now, 'IMPL'), props = PropertiesService.getScriptProperties();
  var tgl = key.slice(-2) + '/' + key.slice(-4, -2) + '/' + key.slice(-8, -4), xkey = key.replace('BOT_IMPL_', 'BOT_IMPLX_'), m;
  if (/^hapus$/i.test(arg)) {
    props.deleteProperty(key); props.deleteProperty(xkey);
    return 'Tambahan dan site yang dibuang untuk Today\'s Plan ' + tgl + ' dihapus, kembali ke daftar otomatis dari Daily Report terakhir.';
  }
  // implementasi buang <kata nama site> | implementasi buang (lihat)
  if ((m = arg.match(/^buang\b\s*([\s\S]*)$/i))) {
    var buang = botImplBuang_(xkey), kata = m[1].replace(/\s+/g, ' ').trim().toLowerCase();
    var oto = botPagiOtomatis_(key.slice(-8)).sites;
    if (!kata) return buang.length ? '*Site dibuang dari Today\'s Plan ' + tgl + '*\n' + buang.map(function (k) { return '- ' + k; }).join('\n') : 'Belum ada site yang dibuang untuk ' + tgl + '. Kirim \\`implementasi buang\\` diikuti sebagian nama site.';
    var kena = oto.filter(function (n) { return n.toLowerCase().indexOf(kata) >= 0; });
    if (!kena.length) return 'Tidak ada site di daftar otomatis Today\'s Plan ' + tgl + ' yang memuat "' + kata + '". Cek dengan \\`pagi\\`.';
    if (buang.indexOf(kata) < 0) buang.push(kata);
    props.setProperty(xkey, JSON.stringify(buang));
    return 'Siap, dibuang dari Today\'s Plan ' + tgl + ':\n' + kena.map(function (n) { return '- ' + n; }).join('\n') + '\n(implementasi hapus = kembalikan semua)';
  }
  if (!arg) {
    var cur = props.getProperty(key);
    return cur ? '*Implementasi ' + tgl + '*\n' + cur : 'Belum ada tambahan implementasi untuk ' + tgl + ' (Today\'s Plan hanya memakai Daily Report terakhir). Kirim \\`implementasi\\` diikuti daftar, satu per baris.';
  }
  var lines = arg.split(/\r?\n/).map(function (l) {
    l = l.replace(/\t+/g, '  ').replace(/\s{3,}/g, '  ').trim();
    if (!l || /^implementasi\s*:?$/i.test(l)) return '';
    // "-Pulling Cable" (bullet tanpa spasi) = aktivitas; "• Rumpiang", "- Rumpiang" (bullet + spasi, daftar WhatsApp) atau tanpa bullet = site
    var b = l.match(/^[-•·*]+(\s*)/), isi = b ? l.slice(b[0].length).trim() : l;
    if (!isi) return '';
    // "-RUMPIANG RT 01" tetap site: huruf besar semua (3 kata atau lebih) atau memuat RT/RW/CLUSTER/FEEDER/FWA/UPLINK/PERUMAHAN
    var miripSite = /(^|[^a-z])(RT|RW|CLUSTER|FEEDER|SUBFEEDER|FWA|UPLINK|PERUMAHAN)([^a-z]|$)/i.test(isi) || (isi === isi.toUpperCase() && /[A-Z]/.test(isi) && isi.split(/\s+/).length >= 3);
    return b && !b[1] && !miripSite ? '-' + isi : '- ' + isi;
  }).filter(Boolean);
  if (!lines.length) return 'Daftar implementasi kosong.';
  props.setProperty(key, lines.join('\n').slice(0, 6000));
  return 'Siap, ' + lines.length + ' baris implementasi ditambahkan ke Today\'s Plan ' + tgl + ' jam 07:00, bersama daftar dari Daily Report terakhir.';
}

// tim | tim <nama> <nomor> | tim hapus <nama>
// prop: BOT_TIM (tim lapangan, di-tag jam 17:30) atau BOT_WH (tim gudang, di-tag pengingat stok / opname).
function botTimCmd_(arg, prop) {
  prop = prop || 'BOT_TIM';
  var cmd = prop === 'BOT_WH' ? 'wh' : 'tim', props = PropertiesService.getScriptProperties(), tim = prop === 'BOT_WH' ? botWhTim_() : botTim_(), m;
  if ((m = arg.match(/^hapus\s+(.+)$/i))) {
    var hit = Object.keys(tim).filter(function (n) { return n.toLowerCase() === m[1].trim().toLowerCase(); })[0];
    if (!hit) return 'Nama "' + m[1].trim() + '" tidak ada di daftar ' + cmd + '.';
    delete tim[hit];
  } else if ((m = arg.match(/^(.+?)\s+(\+?[\d\s\-]{9,})$/))) {
    var no = m[2].replace(/\D/g, '').replace(/^0/, '62');
    if (!/^62\d{8,13}$/.test(no)) return 'Nomor tidak valid. Contoh: \\`' + cmd + ' Nazar 081234567890\\`.';
    tim[m[1].trim()] = no;
  } else if (arg) {
    return 'Contoh: \\`' + cmd + ' Nazar 081234567890\\`, \\`' + cmd + ' hapus Nazar\\`, atau \\`' + cmd + '\\` untuk melihat daftar.';
  }
  if (arg) props.setProperty(prop, JSON.stringify(tim));
  var names = Object.keys(tim).sort();
  if (!names.length) return 'Daftar ' + cmd + ' kosong. Tambah dengan \\`' + cmd + ' <nama> <nomor WA>\\`.';
  return [prop === 'BOT_WH' ? '*Tim WH yang di-tag pengingat stok*' : '*Tim yang di-tag jam 17:30*'].concat(names.map(function (n) { return '- ' + n + ': ' + tim[n]; })).join('\n');
}

// ===================== BOT: STOK MENIPIS, REKAP MINGGUAN, CEK DAILY REPORT, BA AMBIL, ALARM GATEWAY =====================
function botMatTitle_(k) {
  var i = MATERIAL_HEADERS_.map(normHeader_).indexOf(k);
  return (i >= 0 ? MATERIAL_HEADERS_[i] : k).replace(/\s*\(.*$/, '');
}

// Nomor pertama di WA_OWNER sebagai chat tujuan pesan pribadi bot ('' bila belum diisi).
function botOwnerJid_() {
  var n = String(PropertiesService.getScriptProperties().getProperty('WA_OWNER') || '').split(',')[0].replace(/\D/g, '');
  return n ? n + '@s.whatsapp.net' : '';
}

// Plan (MASTER BOQ CLUSTER) dan Total (semua Daily Report) satu site per kolom material.
function botPlanTotal_(name, sow, ctx) {
  ctx = ctx || {};
  if (!ctx.bh) {
    ctx.bsh = boqSheet_(); ctx.bh = sheetHeader_(ctx.bsh); ctx.bdata = boqData_(ctx.bsh, ctx.bh); ctx.bmats = materialCols_(ctx.bh);
    ctx.dsh = dailySheet_(); ctx.dh = sheetHeader_(ctx.dsh); ctx.dmats = materialCols_(ctx.dh);
  }
  var r = boqRowIndex_(ctx.bdata, ctx.bh, name, sow), plan = {}, pObj = r >= 0 ? planFromRow_(ctx.bh, ctx.bdata[r]) : null;
  if (r >= 0) ctx.bmats.forEach(function (m) { var v = cellNumber_(ctx.bdata[r][m.idx]); if (v) plan[m.col] = v; });
  var ct = clusterTotals_(ctx.dsh, name, pObj ? pObj.items.map(function (x) { return x.key; }) : [], sow, pObj || { skipPlan: true });
  var tot = sumByMaterial_(ct.totals);
  return { plan: plan, tot: tot, ctx: ctx };
}

// ---- Stok menipis: tiap pagi ke chat pribadi pemilik. Batas per material lewat perintah "batas". ----
var BOT_STOK_MIN_DEFAULT_ = { 'cable': 3000, 'pole': 30, 'fat': 20 };   // 'cable' / 'pole' = semua jenis kabel / tiang

function botBatas_() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty('BOT_STOK_MIN');
    return raw ? JSON.parse(raw) : JSON.parse(JSON.stringify(BOT_STOK_MIN_DEFAULT_));
  } catch (e) { return JSON.parse(JSON.stringify(BOT_STOK_MIN_DEFAULT_)); }
}

// Gudang yang dicek: Script Property BOT_STOK_GUDANG (bawaan "banjarmasin"; pisahkan koma).
// Senin dan perintah "menipis" (semua = true): daftar lengkap material di bawah batas.
// Hari lain (semua = false): hanya material yang stoknya BERKURANG sejak pengecekan kemarin (BOT_STOK_KEMARIN) dan ada di
// bawah standar (batas: semua kabel 3000, tiang 30, ...). Aksesoris (BOT_AKSESORIS_) juga dianggap kurang bila stoknya
// tidak cukup 2 minggu pemakaian (BA Ambil 4 minggu terakhir / 4 x 2), walau belum diberi batas.
var BOT_AKSESORIS_ = /suspension|pole clam|dead end|slack hanger|plat belt|stopping|buldogrip|sling|galvanis|helical|stell clamp/i;

function botStokMenipis_(semua) {
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('SALDO GUDANG');
  if (!sh || sh.getLastRow() < 4) return '';
  var props = PropertiesService.getScriptProperties(), batas = botBatas_();
  var keys = Object.keys(batas).sort(function (a, b) { return b.length - a.length; });   // paling spesifik dulu: 'cable 24c' sebelum 'cable'
  var gud = String(props.getProperty('BOT_STOK_GUDANG') || 'banjarmasin').toLowerCase()
    .split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  var kemarin = {};
  try { kemarin = JSON.parse(props.getProperty('BOT_STOK_KEMARIN') || '{}'); } catch (e) {}
  var avg = botPakaiMingguan_();
  var vals = sh.getRange(4, 1, sh.getLastRow() - 3, 7).getValues(), out = [], snap = {};
  vals.forEach(function (r) {
    var g = String(r[0] || '').trim(), d = String(r[1] || '').trim(), sal = cellNumber_(r[6]);
    if (!d || !gud.some(function (x) { return g.toLowerCase().indexOf(x) >= 0; })) return;
    var id = botGudangKey_(g).toLowerCase() + '|' + d.toLowerCase(), tempat = ' (' + botGudangKey_(g) + '): ';
    snap[id] = sal;
    var k = keys.filter(function (k) { return d.toLowerCase().indexOf(k) >= 0; })[0], acc = BOT_AKSESORIS_.test(d);
    var bawahBatas = k && sal < batas[k], kurang2mg = acc && avg[id] && sal < avg[id] * 2;
    if (!bawahBatas && !kurang2mg) return;
    var hari = avg[id] > 0 && sal > 0 ? Math.floor(sal / (avg[id] / 7)) : -1;   // perkiraan habis dari rata-rata pakai 4 minggu
    var why = ' (' + (bawahBatas ? 'batas ' + botNum_(batas[k]) : 'kurang dari 2 minggu') + (avg[id] ? ', pakai ' + botNum_(avg[id]) + '/minggu' : '')
      + (hari >= 0 ? ', habis ~' + (hari < 1 ? 'hari ini' : hari + ' hari lagi') : '') + ')';
    if (semua) out.push('- ' + d + tempat + (sal <= 0 ? '*HABIS* ' : '') + botNum_(sal) + why);
    else if (id in kemarin && sal < kemarin[id]) out.push('- ' + d + tempat + botNum_(kemarin[id]) + ' -> ' + (sal <= 0 ? '*HABIS* ' : '') + botNum_(sal) + why);
  });
  if (!semua) props.setProperty('BOT_STOK_KEMARIN', JSON.stringify(snap));
  if (!out.length) return '';
  return [semua ? '⚠️ *Stok di bawah batas* ' + botWita_(Date.now(), 'dd/MM/yyyy') + ' (rekap mingguan)'
    : '⚠️ *Stok berkurang, di bawah standar* ' + botWita_(Date.now(), 'dd/MM/yyyy')].concat(out).join('\n');
}

// "Gudang Banjarmasin" / "Banjarmasin" -> "Banjarmasin" (sama seperti pengelompokan SALDO GUDANG di Portal FTTH).
function botGudangKey_(g) { return String(g || '').replace(/^\s*gudang\s+/i, '').replace(/\s+/g, ' ').trim(); }

// Kata bulan harus awalan nama bulan (mar, maret, okt, oktober), supaya "martapura" tidak dibaca Maret.
function botNamaBulan_(w) {
  return ['januari', 'februari', 'maret', 'april', 'mei', 'juni', 'juli', 'agustus', 'september', 'oktober', 'november', 'desember',
    'january', 'february', 'march', 'may', 'june', 'july', 'august', 'october', 'december'].some(function (n) { return n.indexOf(w) === 0; });
}
var BOT_BULAN_ = { jan: 1, feb: 2, mar: 3, apr: 4, mei: 5, may: 5, jun: 6, jul: 7, agu: 8, aug: 8, sep: 9, okt: 10, oct: 10, nov: 11, des: 12, dec: 12 };

// BA TRANSAKSI "Tanggal BA" (Date, "24 Okt 2026" atau "24/10/2026") -> 'yyyyMMdd' atau ''.
function botBaTgl_(v) {
  if (v instanceof Date) return botWita_(v.getTime(), 'yyyyMMdd');
  var t = String(v || '').trim(), m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return m[3] + ('0' + m[2]).slice(-2) + ('0' + m[1]).slice(-2);
  m = t.match(/^(\d{1,2})\s+([A-Za-z]{3})\w*\s+(\d{4})/);
  var b = m && BOT_BULAN_[m[2].toLowerCase()];
  return b ? m[3] + ('0' + b).slice(-2) + ('0' + m[1]).slice(-2) : '';
}

// Rata-rata pemakaian seminggu per 'gudang|designator' (huruf kecil) = BA Ambil 28 hari terakhir / 4.
function botPakaiMingguan_() {
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('BA TRANSAKSI');
  if (!sh || sh.getLastRow() < 2) return {};
  var w = sh.getLastColumn(), v = sh.getRange(1, 1, sh.getLastRow(), w).getValues(), head = v[0].map(function (x) { return String(x).trim(); });
  var cJ = head.indexOf('Jenis Transaksi'), cG = head.indexOf('Gudang'), cT = head.indexOf('Tanggal BA');
  var c0 = head.indexOf('FAT'), c1 = head.indexOf('Galvanis'), dari = botWita_(Date.now() - 28 * 864e5, 'yyyyMMdd'), sum = {};
  if (cJ < 0 || cG < 0 || cT < 0 || c0 < 0 || c1 < c0) return {};
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][cJ]).trim() !== 'Ambil' || botBaTgl_(v[i][cT]) < dari) continue;
    var g = botGudangKey_(v[i][cG]).toLowerCase();
    for (var c = c0; c <= c1; c++) {
      var q = cellNumber_(v[i][c]);
      if (q) sum[g + '|' + head[c].toLowerCase()] = (sum[g + '|' + head[c].toLowerCase()] || 0) + q;
    }
  }
  Object.keys(sum).forEach(function (k) { sum[k] = Math.round(sum[k] / 4); });
  return sum;
}

// batas | batas <material> <angka> | batas hapus <material> | batas awal (kembali ke bawaan)
function botBatasCmd_(arg) {
  var props = PropertiesService.getScriptProperties(), b = botBatas_(), m;
  if (/^awal$/i.test(arg)) { props.deleteProperty('BOT_STOK_MIN'); b = botBatas_(); }
  else if ((m = arg.match(/^hapus\s+(.+)$/i))) { delete b[m[1].trim().toLowerCase()]; props.setProperty('BOT_STOK_MIN', JSON.stringify(b)); }
  else if ((m = arg.match(/^(.+?)\s+([\d.]+)$/))) {
    var mat = m[1].trim().toLowerCase().split(/\s+/).map(function (w) { return BOT_MATERIAL_ALIAS_[w] || w; }).join(' ');
    b[mat] = Number(m[2].replace(/\./g, ''));
    props.setProperty('BOT_STOK_MIN', JSON.stringify(b));
  } else if (arg) return 'Contoh: \\`batas cable 24c 3000\\`, \\`batas hapus fat\\`, \\`batas awal\\`, atau \\`batas\\` untuk melihat.';
  var ks = Object.keys(b).sort();
  return ['*Batas stok menipis* (rekap tiap Senin 07:00)'].concat(ks.length ? ks.map(function (k) { return '- ' + k + ': ' + botNum_(b[k]); }) : ['(kosong)']).join('\n');
}

// ---- Rekap mingguan (Senin pagi, ke grup): Senin-Minggu pekan lalu. ----
// mingguan [ini | lalu] [sow] [kota] [sow | kota]: tanpa kata periode = 7 hari terakhir s.d. kemarin (sama dengan kiriman Senin).
// ini = Senin minggu ini s.d. hari ini, lalu = Senin-Minggu minggu lalu.
function botMingguan_(now, arg) {
  var dari = now - 7 * 864e5, sampai = now - 864e5, lain = [];
  var hari = Number(botWita_(now, 'u'));   // 1 = Senin
  String(arg || '').toLowerCase().replace(/[,]/g, ' ').split(/\s+/).filter(Boolean).forEach(function (w) {
    if (w === 'ini') { dari = now - (hari - 1) * 864e5; sampai = now; }
    else if (w === 'lalu') { dari = now - (hari + 6) * 864e5; sampai = now - hari * 864e5; }
    else if (w === 'minggu' || w === 'pekan') { /* "minggu ini" / "minggu lalu" */ }
    else lain.push(w);
  });
  var km = lain.length || BOT_GRUP_CTX_ !== null ? botKotaMap_() : null, f = km ? botFilterSowKota_(lain, km) : null;
  if (f && f.sisa.length) return botFilterSalah_('mingguan', f.sisa.join(' '), km);
  return botRekapPeriode_(dari, sampai, '📊 *REKAP MINGGUAN' + (f ? botLabelFilter_(f) : '') + '* ' + botWita_(dari, 'dd/MM') + ' - ' + botWita_(sampai, 'dd/MM/yyyy'),
    f ? botOptFilter_(f, km) : {});
}
// Judul dan opsi rekap dari hasil botFilterSowKota_.
function botLabelFilter_(f) {
  var label = [f.sow && f.sow.toUpperCase(), f.kota && f.kota.toUpperCase(), f.region && 'REGION ' + f.region.toUpperCase(),
    botFilterGrup_(f) && 'REGION ' + botGrupNama_(BOT_GRUP_CTX_).toUpperCase()].filter(Boolean).join(' · ');
  var per = f.perKota && f.perSow ? ' PER KOTA & SOW' : f.perKota ? ' PER KOTA' : f.perSow && !f.sow ? ' PER SOW' : '';
  return (label ? ' · ' + label : '') + per;
}
function botOptFilter_(f, km) {
  return { sow: f.sow, kota: f.kota, region: f.region, semua: f.semua, km: km, perKota: f.perKota, perSow: f.perSow && (!f.sow || f.perKota) };
}

// Rekap Daily Report dari hari 'dari' sampai hari 'sampai' (ms, WITA, dua-duanya ikut).
// opt.sow = hanya baris SOW itu (Cluster, Subfeeder, ...); opt.perSow = ringkasan per SOW, bukan per site.
function botRekapPeriode_(dari, sampai, judul, opt) {
  opt = opt || {};
  var endKey = botWita_(sampai, 'yyyyMMdd'), startKey = botWita_(dari, 'yyyyMMdd');
  var sh = dailySheet_(), h = sheetHeader_(sh), last = sh.getLastRow(), mats = materialCols_(h);
  var c = { t: h.idx['tanggal'], ts: h.idx['timestamp'], n: h.idx['cluster name'], s: h.idx['sow'], a: h.idx['today activity'] };
  var rows = last < 2 ? [] : sh.getRange(2, 1, last - 1, h.width).getValues().filter(function (r) {
    if (/^(saldo awal|koreksi total)/i.test(String(r[c.a] || ''))) return false;
    var d = botDmy_(r[c.t]) || botDmy_(r[c.ts]), k = d && botDmyKey_(d);
    return k && k >= startKey && k <= endKey && (!opt.km ? !opt.sow || botRowSow_(r, c) === opt.sow : botRowLolos_(r, c, opt, opt.km));
  });
  var s = [judul, BOT_GARIS_];
  if (!rows.length) return s.concat(['Tidak ada Daily Report' + (opt.sow ? ' SOW ' + opt.sow : '') + (opt.kota ? ' kota ' + opt.kota : '') + (opt.region ? ' region ' + opt.region : '') + ' di periode ini.', BOT_GARIS_]).join('\n');
  var sowKey = function (r) { return botRowSow_(r, c) || 'Lainnya'; };
  if (opt.perKota && opt.perSow) return botRekapPerSow_(rows, c, mats, s, function (r) { return botRowKota_(r, c, opt.km) || 'Tanpa kota'; }, opt.km.list, 'kota', 'bulanan fwa ' + (opt.km.list[0] || 'banjarmasin').toLowerCase(), sowKey, BOT_SOW_URUT_);
  if (opt.perSow) return botRekapPerSow_(rows, c, mats, s, function (r) { return botRowSow_(r, c) || 'Lainnya'; }, BOT_SOW_URUT_, 'SOW', 'bulanan cluster');
  if (opt.perKota) return botRekapPerSow_(rows, c, mats, s, function (r) { return botRowKota_(r, c, opt.km) || 'Tanpa kota'; }, opt.km.list, 'kota', 'bulanan ' + (opt.km.list[0] || 'banjarmasin').toLowerCase());
  var sites = [], by = {}, all = {};
  rows.forEach(function (r) {
    var key = siteName_(r[c.n]) + '|' + String(r[c.s] || '');
    if (!by[key]) { by[key] = { name: siteName_(r[c.n]), sow: String(r[c.s] || ''), n: 0, sum: {} }; sites.push(key); }
    by[key].n++;
    mats.forEach(function (m) {
      var v = cellNumber_(r[m.idx]);
      if (v) { by[key].sum[m.col] = (by[key].sum[m.col] || 0) + v; all[m.col] = (all[m.col] || 0) + v; }
    });
  });
  var ctx = {};
  sites.forEach(function (key) {
    var x = by[key], pt = botPlanTotal_(x.name, x.sow, ctx);
    ctx = pt.ctx;
    s.push('', '*' + x.name + '* (' + x.sow + '), ' + x.n + ' laporan');
    var cols = Object.keys(x.sum);
    if (!cols.length) s.push('- Tidak ada volume');
    cols.forEach(function (k) {
      var p = pt.plan[k], t = Math.max(0, pt.tot[k] || 0);
      s.push('- ' + botMatTitle_(k) + ': +' + botNum_(x.sum[k]) + (p ? ' (total ' + botNum_(t) + '/' + botNum_(p) + ', ' + Math.round(t / p * 100) + '%)' : ''));
    });
  });
  var allCols = Object.keys(all);
  if (allCols.length) s.push('', '*Total pemakaian*');
  allCols.forEach(function (k) { s.push('- ' + botMatTitle_(k) + ': ' + botNum_(all[k])); });
  s.push(BOT_GARIS_);
  return s.join('\n');
}

// SOW baris Daily Report: kolom SOW, kalau kosong dari awalan id site; '' = tidak dikenali (tampil "Lainnya").
function botRowSow_(r, c) { return normSow_(r[c.s]) || sowFromId_(r[c.n]); }

// Ringkasan per kelompok (SOW atau kota): jumlah site, laporan dan total pemakaian material tiap kelompok, lalu total semua.
// sub/subUrut (opsional) = rincian kedua di dalam tiap kelompok, mis. kota -> SOW.
function botRekapPerSow_(rows, c, mats, s, kunci, urut, nama, contoh, sub, subUrut) {
  var by = {}, all = {};
  rows.forEach(function (r) {
    var k = kunci(r), x = by[k] || (by[k] = { n: 0, site: {}, sum: {}, sub: {} });
    x.n++; x.site[siteName_(r[c.n])] = 1;
    var y = null;
    if (sub) { var sk = sub(r); y = x.sub[sk] || (x.sub[sk] = { n: 0, site: {}, sum: {} }); y.n++; y.site[siteName_(r[c.n])] = 1; }
    mats.forEach(function (m) {
      var v = cellNumber_(r[m.idx]);
      if (v) { x.sum[m.col] = (x.sum[m.col] || 0) + v; all[m.col] = (all[m.col] || 0) + v; if (y) y.sum[m.col] = (y.sum[m.col] || 0) + v; }
    });
  });
  if (sub) {
    var kk = urut.filter(function (k) { return by[k]; });
    Object.keys(by).forEach(function (k) { if (kk.indexOf(k) < 0) kk.push(k); });
    kk.forEach(function (k) {
      var x = by[k];
      s.push('', '📍 *' + k + '* · ' + Object.keys(x.site).length + ' site, ' + x.n + ' laporan');
      var ss = subUrut.filter(function (q) { return x.sub[q]; });
      Object.keys(x.sub).forEach(function (q) { if (ss.indexOf(q) < 0) ss.push(q); });
      ss.forEach(function (q) {
        var y = x.sub[q], cols = Object.keys(y.sum);
        s.push('- *' + q + '* · ' + Object.keys(y.site).length + ' site, ' + y.n + ' laporan');
        s.push('   ' + (cols.length ? cols.map(function (m) { return botMatTitle_(m) + ' ' + botNum_(y.sum[m]); }).join(' · ') : '_tidak ada volume_'));
      });
    });
    var ac = Object.keys(all);
    if (ac.length) s.push('', '*Total semua ' + nama + '*');
    ac.forEach(function (m) { s.push('- ' + botMatTitle_(m) + ': ' + botNum_(all[m])); });
    s.push('', '_Rincian per site:_ ' + waKode_(contoh) + ' dst.', BOT_GARIS_);
    return s.join('\n');
  }
  var keys = urut.filter(function (k) { return by[k]; });
  Object.keys(by).forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });   // Lainnya / Tanpa kota di akhir
  keys.forEach(function (k) {
    var x = by[k], cols = Object.keys(x.sum);
    s.push('', '*' + k + '* · ' + Object.keys(x.site).length + ' site, ' + x.n + ' laporan');
    if (!cols.length) s.push('- Tidak ada volume');
    cols.forEach(function (m) { s.push('- ' + botMatTitle_(m) + ': ' + botNum_(x.sum[m])); });
  });
  var allCols = Object.keys(all);
  if (allCols.length) s.push('', '*Total semua ' + nama + '*');
  allCols.forEach(function (m) { s.push('- ' + botMatTitle_(m) + ': ' + botNum_(all[m])); });
  s.push('', '_Rincian per site:_ ' + waKode_(contoh) + ' dst.', BOT_GARIS_);
  return s.join('\n');
}

// ---- Cek Daily Report yang baru masuk; temuan dikirim ke grup (PIC di-tag bila nomornya ada di daftar tim). ----
function botCekDaily_(payload) {
  var r = payload.report || {}, cluster = payload.cluster;
  if (!cluster) return;
  var tgl = botDmy_(dmyText_(r.tanggal)), start = botDmy_(dmyText_(r.startImpl)), now = Date.now(), cek = [];
  var today = botWita_(now, 'yyyyMMdd');
  if (tgl) {
    if (start && botDmyKey_(tgl) < botDmyKey_(start)) cek.push('Tanggal laporan ' + tgl + ' lebih awal dari Start Implementation ' + start + '.');
    if (botDmyKey_(tgl) > today) cek.push('Tanggal laporan ' + tgl + ' ada di masa depan.');
    else if (botDmyKey_(tgl) < botWita_(now - 3 * 864e5, 'yyyyMMdd')) cek.push('Tanggal laporan ' + tgl + ' sudah lewat lebih dari 3 hari, mungkin salah pilih tanggal.');
  }
  var name = siteName_(cluster), sow = r.sow || payload.sow || sowFromId_(cluster);
  var today_ = payload.today || {}, todayCols = {};
  Object.keys(today_).forEach(function (k) { var col = materialColumn_(k); if (col && cellNumber_(today_[k])) todayCols[col] = true; });
  if (Object.keys(todayCols).length) {
    var pt = botPlanTotal_(name, sow);
    Object.keys(todayCols).forEach(function (k) {
      var p = pt.plan[k], t = pt.tot[k] || 0;
      if (p && t > p) cek.push(botMatTitle_(k) + ': Total ' + waKode_(botNum_(t)) + ' melebihi Plan ' + waKode_(botNum_(p)));
    });
  }
  // Laporan yang sama (site, tanggal laporan, dan angka Today sama) sudah ada = kemungkinan terkirim dobel.
  var pendek = String(name).toLowerCase(), dobel = [];
  try {
    var dsh = dailySheet_(), dh = sheetHeader_(dsh), drows = botRevisiBaris_(dsh, dh);
    var mine = drows.filter(function (x) { return x.site === name && x.sow === String(sow || ''); })
      .sort(function (a, b) { return (a.ts - b.ts) || (a.row - b.row); });
    if (mine.length) {
      dobel = botRevisiDobel_(dh, drows, mine[mine.length - 1]);
      pendek = botRevisiPendek_(name, sow, drows);
    }
  } catch (e) { console.error('Cek dobel: ' + e); }
  if (dobel.length) cek.push('Laporan ini sama persis dengan yang sudah dikirim ' +
    dobel.map(function (o) { return o.ts ? botWita_(o.ts, 'dd/MM HH:mm') : 'baris ' + o.row; }).join(', ') + ' (tanggal & angka sama): kemungkinan terkirim dobel.');
  try { botCekTagihanSaatDaily_(name, sow, String(r.pic || payload.by || '').trim(), now); } catch (e) { console.error('Cek tagihan daily: ' + e); }
  if (!cek.length) return;
  var pic = String(r.pic || payload.by || '').trim(), tim = botTim_(), no = '';
  Object.keys(tim).forEach(function (n) {
    var a = n.toLowerCase(), b = pic.toLowerCase();
    if (b && (a.indexOf(b) >= 0 || b.indexOf(a) >= 0)) no = tim[n];
  });
  var text = waText_(['⚠️ *Cek Daily Report*', '> *' + name + '* (' + sow + ')' + (pic ? ' · PIC ' + (no ? '@' + no : pic) : '')]
    .concat(cek.map(function (x, i) { return (i + 1) + '. ' + x; }))
    .concat([dobel.length ? 'Terkirim dobel? Balas ' + waKode_('!revisi ' + pendek + ' hapus dobel') :
      'Salah input? Balas ' + waKode_('!revisi ' + pendek)]).join('\n'));
  var grpCek = botGrupSite_(cluster, sow);
  if (botGrupMati_(grpCek)) return;
  PropertiesService.getScriptProperties().setProperty(WAQ_PREFIX_ + now + '_cek', JSON.stringify({ t: now, n: 0, last: 0, files: [], mentions: no ? [no] : [], text: text, grup: grpCek }));
}

// ---- BA Ambil dan BA Masuk (Pembelian / Transfer) baru di BA TRANSAKSI (Portal FTTH) diteruskan ke grup. Dicek dari WA_PULL
// (gateway tiap 15 dtk) paling sering tiap BOT_BA_CEK_DTK_ detik (dulu 5 menit, sehingga BA baru bisa menunggu sampai 5 menit;
// cek ini ringan: buka spreadsheet + getLastRow). Baris penyesuaian stok opname (ID BA berisi "-OPN-") tidak diteruskan. ----
var BOT_BA_CEK_DTK_ = 30;
function botBaBaru_() {
  try { botBaPekerjaanBaru_(); } catch (e) { console.error('Cek BA Pekerjaan baru: ' + e); }
  var cache = CacheService.getScriptCache();
  if (cache.get('bot_ba_cek')) return;
  cache.put('bot_ba_cek', '1', BOT_BA_CEK_DTK_);
  var props = PropertiesService.getScriptProperties();
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('BA TRANSAKSI');
  if (!sh) return;
  var last = sh.getLastRow(), seen = Number(props.getProperty('BOT_BA_LAST') || 0);
  if (!seen || last < seen) { props.setProperty('BOT_BA_LAST', String(last)); return; }   // pertama kali / ada baris dihapus: mulai dari sini
  if (last === seen) return;
  var width = sh.getLastColumn(), head = sh.getRange(1, 1, 1, width).getValues()[0].map(function (x) { return String(x).trim(); });
  var rows = sh.getRange(seen + 1, 1, Math.min(last - seen, 20), width).getValues();
  props.setProperty('BOT_BA_LAST', String(last));
  var ix = function (n) { return head.indexOf(n); }, first = ix('FAT'), lastMat = ix('Galvanis');
  rows.forEach(function (r, i) {
    var jenis = String(r[ix('Jenis Transaksi')] || '').trim(), masuk = /^Masuk/.test(jenis);
    if ((jenis !== 'Ambil' && !masuk) || /-OPN-/.test(String(r[ix('ID BA')] || ''))) return;
    var items = [];
    for (var c = first; c >= 0 && c <= lastMat; c++) { var v = cellNumber_(r[c]); if (v) items.push('- ' + head[c] + ': ' + botNum_(v)); }
    var lain = String(r[ix('Material Lain')] || '').trim();
    if (lain) items.push('- ' + lain);
    var tv = r[ix('Tanggal BA')];
    if (typeof tv === 'number' && tv > 30000) tv = new Date(Date.UTC(1899, 11, 30) + tv * 864e5 - 8 * 3600000);   // nomor seri tanggal (BA Masuk dari portal)
    var tgl = tv instanceof Date ? botWita_(tv.getTime(), 'dd/MM/yyyy') : String(tv || '');
    var asal = ix('Gudang Asal') >= 0 ? String(r[ix('Gudang Asal')] || '').trim() : '';
    var sup = ix('Asal / Supplier') >= 0 ? String(r[ix('Asal / Supplier')] || '').trim() : '';
    var text = (masuk ? ['📥 *BA Masuk Material* ' + tgl,
      jenis.replace(/^Masuk - /, '') + ' ke ' + String(r[ix('Gudang')] || '-') + (asal ? ' dari ' + asal : ''),
      sup ? 'Asal / Supplier: ' + sup : '',
      r[ix('Mandor / Subcont')] ? 'Penerima: ' + r[ix('Mandor / Subcont')] : ''].filter(String)
      : ['📦 *BA Ambil Material* ' + tgl,
      'Site: ' + String(r[ix('Name')] || '-') + (r[ix('SOW')] ? ' (' + r[ix('SOW')] + ')' : ''),
      'Mandor: ' + String(r[ix('Mandor / Subcont')] || '-') + ' | ' + String(r[ix('Gudang')] || '-')])
      .concat(items.length ? items : ['- (tanpa material)']).join('\n');
    // PDF BA (dibuat Portal FTTH, kolom File ID) ikut dikirim sebagai dokumen; BA tanpa PDF hanya teks.
    var fid = ix('File ID') >= 0 ? String(r[ix('File ID')] || '').trim() : '';
    var fname = (ix('Nama File PDF') >= 0 ? String(r[ix('Nama File PDF')] || '').trim() : '') || (String(r[ix('ID BA')] || 'BA') + '.pdf');
    var grpBa = botGrupSite_(r[ix('Name')], r[ix('SOW')]);
    if (botGrupMati_(grpBa)) return;
    var t = Date.now() + i;
    props.setProperty(WAQ_PREFIX_ + t + '_ba', JSON.stringify({ t: t, n: 0, last: 0, files: fid ? [{ id: fid, name: fname }] : [], mentions: [], text: waText_(text.slice(0, 3000)),
      grup: grpBa }));
  });
}

// ---- Excel stok WH dari grup (!stokwh): gateway membaca file .xlsx, Apps Script membandingkan baris "Stock Gudang" dengan
// SALDO GUDANG dan mengirim usulan selisihnya ke pemilik (WA_OWNER). Baru setelah pemilik membalas "setuju", selisihnya
// dicatat sebagai satu baris "Masuk - Pembelian" per gudang di BA TRANSAKSI (seperti penyesuaian stok opname). "batal" membuang usulan.
// Usulan disimpan di Script Property BOT_STOKWH; file berikutnya dalam 12 jam digabung ke usulan yang sama (file EMR + aksesoris).
var BOT_WH_KODE_ = { 'banjarmasin': 'BJM', 'barito kuala': 'BTK' };

// Judul kolom file WH -> kunci pembanding judul kolom BA TRANSAKSI. "HDPE Ungu (40/34)" -> "hdpe40/34", "JC Inline 48 C" -> "jc48",
// "Pipa Galvanis" -> "galvanis", "Dead End 144C" -> "deadend144".
function botWhNorm_(s) {
  var k = String(s || '').toLowerCase().replace(/\b(inline|ungu|pipa)\b/g, '').replace(/[()\s]/g, '').replace(/(\d)c$/, '$1');
  return k === 'suspension' ? 'suspension48' : k;
}

function botWhGudangs_() {
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('SALDO GUDANG'), saldo = {}, names = {};
  if (!sh || sh.getLastRow() < 4) return { saldo: saldo, names: names };
  sh.getRange(4, 1, sh.getLastRow() - 3, 7).getValues().forEach(function (r) {
    var g = botGudangKey_(r[0]), d = String(r[1] || '').trim();
    if (!g || !d) return;
    names[g.toLowerCase()] = names[g.toLowerCase()] || g;
    saldo[g.toLowerCase() + '|' + d] = cellNumber_(r[6]);
  });
  return { saldo: saldo, names: names };
}

// "BANJARMASIN" / ": BARITO KUALA" / "batola" -> kunci gudang di SALDO GUDANG ('banjarmasin') atau ''.
function botWhGudang_(text, names) {
  var t = String(text || '').replace(/^[\s:]+/, '').toLowerCase().replace(/^gudang\s+/, '').trim();
  t = BOT_GUDANG_ALIAS_[t] || t;
  if (!t) return '';
  return Object.keys(names).filter(function (k) { return k === t || k.indexOf(t) >= 0 || t.indexOf(k) >= 0; })[0] || '';
}

// excel = {name, sheets: [{name, rows: [[nomorBaris, [nilai...]]]}]} -> {g: {gudang: {designator: stok}}, skip: [], err: ''}
function botWhParse_(excel, argGudang, desig, names) {
  var byKey = {};
  desig.forEach(function (d) { byKey[botWhNorm_(d)] = d; });
  var out = { g: {}, skip: [], err: '' }, fileGudang = '';
  (excel.sheets || []).forEach(function (s) {
    (s.rows || []).forEach(function (r) {
      if (/^area$/i.test(String(r[1][0] || '').trim())) fileGudang = fileGudang || botWhGudang_(r[1].slice(1).filter(String)[0], names);
    });
  });
  var gudang = argGudang ? botWhGudang_(argGudang, names) : fileGudang;
  if (argGudang && !gudang) return { err: 'Gudang "' + argGudang + '" tidak ada di SALDO GUDANG.' };
  (excel.sheets || []).forEach(function (s) {
    var rows = s.rows || [], head = null, g = gudang;
    rows.forEach(function (r) {
      var v = r[1], first = String(v[0] || '').trim();
      if (/^area$/i.test(first) && !argGudang) g = botWhGudang_(v.slice(1).filter(String)[0], names) || g;
      if (v.filter(function (x) { return typeof x === 'string' && byKey[botWhNorm_(x)]; }).length >= 3) head = v;
      if (!/^stock gudang/i.test(first) || !head) return;
      if (!g) { out.err = out.err || 'Baris "Area" (nama gudang) tidak ada di file. Kirim ulang dengan caption mis. \\`!stokwh banjarmasin\\`.'; return; }
      var m = out.g[g] = out.g[g] || {};
      head.forEach(function (h, c) {
        if (typeof h !== 'string' || !h.trim() || c === 0 || v[c] === '' || v[c] == null) return;
        var d = byKey[botWhNorm_(h)], q = cellNumber_(v[c]);
        if (d) m[d] = q;
        else if (q && !/stock|tanggal|keterangan|status|surat|gdr/i.test(h)) out.skip.push(h.trim() + ' (' + botNum_(q) + ')');
      });
    });
  });
  if (!Object.keys(out.g).length && !out.err) out.err = 'Baris "Stock Gudang" atau judul kolom material tidak ditemukan di file ' + (excel.name || '') + '.';
  return out;
}

function botBaDesig_() {
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('BA TRANSAKSI');
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (x) { return String(x).trim(); });
  return { sh: sh, head: head, desig: head.slice(head.indexOf('FAT'), head.indexOf('Galvanis') + 1) };
}

// Pesan usulan untuk pemilik: selisih per gudang (stok file - saldo portal). ⚠️ = berubah > 30% atau stok file minus.
function botStokWhUsulan_(pend) {
  var gs = botWhGudangs_(), out = ['📥 *Usulan stok WH* (' + pend.files.join(', ') + (pend.by.length ? '; dari ' + pend.by.join(', ') : '') + ')'], ada = 0;
  Object.keys(pend.g).forEach(function (g) {
    var lines = [], sama = 0;
    Object.keys(pend.g[g]).forEach(function (d) {
      var now = gs.saldo[g + '|' + d] || 0, to = pend.g[g][d], diff = Math.round((to - now) * 100) / 100;
      if (!diff) { sama++; return; }
      var aneh = to < 0 || (now > 0 && Math.abs(diff) / now > 0.3) || (now <= 0 && to > 0);
      lines.push('- ' + (aneh ? '⚠️ ' : '') + d + ': ' + botNum_(now) + ' -> ' + botNum_(to) + ' (' + (diff > 0 ? '+' : '') + botNum_(diff) + ')');
    });
    ada += lines.length;
    out.push('', '_' + (gs.names[g] || g) + '_');
    out = out.concat(lines.length ? lines : ['(tidak ada selisih)']);
    if (sama) out.push('Sama dengan portal: ' + sama + ' item');
  });
  if (pend.skip.length) out.push('', 'Tidak ada kolomnya di portal, dilewati: ' + pend.skip.join(', '));
  if (!ada) return { ada: 0, text: out.concat(['', 'Stok file sama dengan SALDO GUDANG, tidak ada yang perlu dicatat.']).join('\n') };
  out.push('', '⚠️ = berubah lebih dari 30%, cek dulu tanggal filenya.', '> Balas \\`setuju\\` untuk mencatat penyesuaian ke BA TRANSAKSI, atau \\`batal\\`.');
  return { ada: ada, text: out.join('\n') };
}

// p.excel dari gateway. Di grup: siapa saja di grup boleh mengirim; usulan selalu dikirim ke pemilik.
function botStokWh_(p, arg, owner) {
  if (!p.excel) return 'Kirim file Excel stok WH (.xlsx) dengan caption \\`!stokwh\\` (boleh ditambah nama gudang, mis. \\`!stokwh batola\\`).';
  var props = PropertiesService.getScriptProperties(), lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var ba = botBaDesig_(), gs = botWhGudangs_();
    var r = botWhParse_(p.excel, arg, ba.desig, gs.names);
    if (r.err) return '❌ ' + r.err;
    props.setProperty('BOT_STOKWH_LAST', String(Date.now()));   // untuk peringatan Excel WH basi
    props.deleteProperty('BOT_STOKWH_WARN');
    var pend = null;
    try { pend = JSON.parse(props.getProperty('BOT_STOKWH') || 'null'); } catch (e) {}
    if (!pend || Date.now() - pend.t > 12 * 3600000) pend = { t: Date.now(), files: [], by: [], g: {}, skip: [] };
    pend.t = Date.now();
    pend.files.push(String(p.excel.name || 'file.xlsx').slice(0, 60));
    var who = String(p.fromName || p.from || '').trim();
    if (who && pend.by.indexOf(who) < 0) pend.by.push(who);
    Object.keys(r.g).forEach(function (g) {
      pend.g[g] = pend.g[g] || {};
      Object.keys(r.g[g]).forEach(function (d) { pend.g[g][d] = r.g[g][d]; });
    });
    r.skip.forEach(function (s) { if (pend.skip.indexOf(s) < 0) pend.skip.push(s); });
    var pot = botWhPotongan_(p.excel, ba.desig), gPot = arg ? botWhGudang_(arg, gs.names) : Object.keys(r.g)[0];
    if (pot && gPot) {   // info saja (tidak mengubah saldo), jadi langsung disimpan tanpa persetujuan
      var pd = botPotonganData_();
      pd[gPot] = { nama: gs.names[gPot] || gPot, file: String(p.excel.name || '').slice(0, 60), tgl: botWita_(Date.now(), 'dd/MM/yyyy'), items: pot };
      props.setProperty('BOT_POTONGAN', JSON.stringify(pd));
    }
    var u = botStokWhUsulan_(pend);
    if (u.ada) props.setProperty('BOT_STOKWH', JSON.stringify(pend));
    else props.deleteProperty('BOT_STOKWH');
    var jml = Object.keys(r.g).map(function (g) { return Object.keys(r.g[g]).length + ' item ' + (gs.names[g] || g); }).join(', ');
    if (owner && p.chat !== 'group') return u.text;
    var to = botOwnerJid_();
    if (to) {
      var t = Date.now();
      props.setProperty(WAQ_PREFIX_ + t + '_wh', JSON.stringify({ t: t, n: 0, last: 0, files: [], mentions: [], to: to, text: waText_(u.text.slice(0, 3500)) }));
    }
    return '📥 File stok WH diterima (' + jml + (pot ? ', potongan ' + Object.keys(pot).length + ' kabel' : '') + '). ' + (u.ada ? 'Selisihnya dikirim ke admin untuk disetujui.' : 'Sama dengan saldo portal, tidak ada yang berubah.');
  } finally {
    lock.releaseLock();
  }
}

// Sheet POTONGAN di Excel stok WH: per kabel kolom "POTONGAN KABEL 24 C" (panjang tiap potongan) dan "UTUH KABEL 24 C"
// (haspel utuh, biasanya 3.000 m). Dua baris terakhir file berisi total kolom dan total gabungan; keduanya dibuang.
// -> {'Cable 24C': {utuh: [3000], pot: [10, 17, ...]}} atau null bila sheet tidak ada.
function botWhPotongan_(excel, desig) {
  var byKey = {};
  desig.forEach(function (d) { byKey[botWhNorm_(d)] = d; });
  var sheet = (excel.sheets || []).filter(function (s) { return /potongan/i.test(s.name); })[0];
  if (!sheet) return null;
  var head = null, cols = {}, out = {};
  sheet.rows.forEach(function (r) {
    var v = r[1];
    if (!head) {
      v.forEach(function (h, c) {
        var m = typeof h === 'string' && h.match(/^\s*(potongan|utuh)\s+kabel\s+(.+)$/i);
        var d = m && byKey[botWhNorm_('Cable ' + m[2])];
        if (d) { cols[c] = { d: d, jenis: m[1].toLowerCase() === 'utuh' ? 'utuh' : 'pot' }; head = true; }
      });
      return;
    }
    Object.keys(cols).forEach(function (c) {
      var x = v[c];
      if (typeof x !== 'number') return;
      var o = out[cols[c].d] = out[cols[c].d] || { utuh: [], pot: [] };
      o[cols[c].jenis].push(x);
    });
  });
  var sum = function (a) { return a.reduce(function (t, x) { return t + x; }, 0); };
  Object.keys(out).forEach(function (d) {
    var o = out[d];
    if (o.utuh.length >= 1 && o.utuh[o.utuh.length - 1] === sum(o.utuh.slice(0, -1))) o.utuh.pop();   // total utuh
    var su = sum(o.utuh);
    if (o.pot.length >= 2 && o.pot[o.pot.length - 1] === o.pot[o.pot.length - 2] + su) o.pot.pop();   // total gabungan
    if (o.pot.length >= 1 && o.pot[o.pot.length - 1] === sum(o.pot.slice(0, -1))) o.pot.pop();   // total potongan
    o.utuh = o.utuh.filter(function (x) { return x > 0; });
    o.pot = o.pot.filter(function (x) { return x > 0; });
    if (!o.utuh.length && !o.pot.length) delete out[d];
  });
  return Object.keys(out).length ? out : null;
}

// Ringkasan potongan satu kabel: "1 haspel utuh (3.000 m) + 34 potongan 7.682 m, terpanjang 1.071 m, 2 potongan >= 500 m"
function botPotonganTeks_(o) {
  var s = [], su = o.utuh.reduce(function (t, x) { return t + x; }, 0), sp = o.pot.reduce(function (t, x) { return t + x; }, 0);
  if (o.utuh.length) s.push(o.utuh.length + ' haspel utuh (' + botNum_(su) + ' m)');
  if (o.pot.length) s.push(o.pot.length + ' potongan ' + botNum_(sp) + ' m, terpanjang ' + botNum_(Math.max.apply(null, o.pot)) + ' m'
    + ', ' + o.pot.filter(function (x) { return x >= 500; }).length + ' potongan >= 500 m');
  return s.join(' + ');
}

function botPotonganData_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('BOT_POTONGAN') || '{}'); } catch (e) { return {}; }
}

// potongan [kabel] [gudang] : rincian potongan kabel dari Excel WH terakhir.
function botPotongan_(arg) {
  var data = botPotonganData_(), gs = Object.keys(data);
  if (!gs.length) return 'Belum ada data potongan kabel. Kirim Excel WH yang berisi sheet POTONGAN dengan caption \\`!stokwh\\`.';
  var words = arg.toLowerCase().split(/\s+/).filter(Boolean).map(function (w) { return BOT_GUDANG_ALIAS_[w] || BOT_MATERIAL_ALIAS_[w] || w; });
  var out = ['✂️ *Potongan kabel*'];
  gs.forEach(function (g) {
    var x = data[g], gw = words.filter(function (w) { return g.indexOf(w) >= 0; });
    var mw = words.filter(function (w) { return g.indexOf(w) < 0 && w !== 'cable' && w !== 'kabel'; });
    if (words.length && !gw.length && !mw.length && words.some(function (w) { return w !== 'cable'; })) return;
    var lines = Object.keys(x.items).filter(function (d) { return !mw.length || mw.every(function (w) { return d.toLowerCase().indexOf(w) >= 0; }); });
    if (!lines.length) return;
    out.push('', '_' + (x.nama || g) + '_ (file ' + x.file + ', ' + x.tgl + ')');
    lines.forEach(function (d) {
      var o = x.items[d];
      out.push('*' + d + '*: ' + botPotonganTeks_(o));
      if (mw.length && o.pot.length) out.push('  ' + o.pot.slice().sort(function (a, b) { return b - a; }).map(botNum_).join(', '));
    });
  });
  return out.length > 1 ? out.join('\n') : 'Tidak ada data potongan untuk "' + arg + '".';
}

// Peringatan ke admin bila Excel stok WH (!stokwh) 7 hari tidak dikirim; diulang tiap 3 hari sampai ada file baru.
// BOT_STOKWH_LAST = waktu file terakhir terbaca (diisi botStokWh_); belum ada = mulai dihitung dari sekarang.
function botWhBasi_(now) {
  var props = PropertiesService.getScriptProperties(), last = Number(props.getProperty('BOT_STOKWH_LAST') || 0);
  if (!last) { props.setProperty('BOT_STOKWH_LAST', String(now)); return null; }
  var hari = Math.floor((now - last) / 864e5), warn = Number(props.getProperty('BOT_STOKWH_WARN') || 0);
  if (hari < 7 || (warn && now - warn < 3 * 864e5 - 3600000)) return null;
  props.setProperty('BOT_STOKWH_WARN', String(now));
  return ['⏳ *Excel stok WH belum dikirim ' + hari + ' hari*',
    'File terakhir: ' + botWita_(last, 'dd/MM/yyyy HH:mm') + ' WITA.',
    'Saldo portal, cek stok menipis dan data potongan kabel bisa sudah tidak sesuai gudang.',
    'Minta tim WH kirim Excel stok ke grup dengan caption \\`!stokwh\\`.'].join('\n');
}

// Cari pembuat BA di tab REGISTER (BA Gudang), fallback ke LOG HISTORY / LOG ARSIP bila kosong.
function botBaPembuat_(nomor, idBa) {
  var no = String(nomor || '').trim(), id = String(idBa || '').trim();
  if (!no && !id) return '';
  try {
    var bagId = PropertiesService.getScriptProperties().getProperty('BAG_SS_ID') || CONFIG.BAG_SPREADSHEET_ID;
    var reg = SpreadsheetApp.openById(bagId).getSheetByName('REGISTER');
    if (reg && reg.getLastRow() >= 5) {
      var width = Math.max(reg.getLastColumn(), 20);
      var hdr = reg.getRange(4, 1, 1, width).getValues()[0].map(function (x) { return String(x || '').trim().toLowerCase(); });
      var cNo = hdr.indexOf('nomor ba'); if (cNo < 0) cNo = 0;
      var cId = hdr.indexOf('id ba'); if (cId < 0) cId = 12;
      var cOleh = hdr.indexOf('dibuat dengan kode'); if (cOleh < 0) cOleh = 17;
      var vals = reg.getRange(5, 1, reg.getLastRow() - 4, width).getValues();
      for (var i = vals.length - 1; i >= 0; i--) {
        var rNo = String(vals[i][cNo] || '').trim(), rId = String(vals[i][cId] || '').trim();
        if ((no && rNo.toLowerCase() === no.toLowerCase()) || (id && rId.toLowerCase() === id.toLowerCase())) {
          var oleh = String(vals[i][cOleh] || '').trim();
          if (oleh) return oleh;
          break;
        }
      }
    }
  } catch (e) { console.error('botBaPembuat_ REGISTER: ' + e); }
  // Fallback: cari di LOG HISTORY / LOG ARSIP berdasarkan Nomor BA atau ID BA
  try {
    var keys = [no, id].filter(Boolean).map(function (s) { return s.toLowerCase(); });
    var scanLog = function (sh, startRow) {
      if (!sh || sh.getLastRow() < startRow) return '';
      var lr = sh.getLastRow(), rows = sh.getRange(startRow, 1, lr - startRow + 1, Math.min(sh.getLastColumn(), 6)).getValues();
      for (var j = rows.length - 1; j >= 0; j--) {
        var det = String(rows[j][5] || '').toLowerCase(), aksi = String(rows[j][4] || '').toLowerCase();
        if (aksi.indexOf('perintah bot wa') >= 0) continue;
        if (keys.some(function (k) { return det.indexOf(k) >= 0; })) {
          var u = String(rows[j][2] || '').trim(), r = String(rows[j][3] || '').trim();
          if (u) return u + (r ? ' (' + r + ')' : '');
        }
      }
      return '';
    };
    var logSh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName(CONFIG.LOG_SHEET_NAME);
    var hit = scanLog(logSh, 5);
    if (hit) return hit;
    var arSh = SpreadsheetApp.openById(LOG_ARSIP_SS_ID).getSheetByName(LOG_ARSIP_SH);
    hit = scanLog(arSh, 2);
    if (hit) return hit;
  } catch (e) { console.error('botBaPembuat_ LOG: ' + e); }
  return '';
}

// Format detail 1 BA berdasarkan Nomor BA / ID BA (termasuk pembuat & link PDF).
function botBaDetail_(head, r) {
  var ix = function (n) { return head.indexOf(n); };
  var no = ix('Nomor BA') >= 0 ? String(r[ix('Nomor BA')] || '').trim() : '';
  var id = ix('ID BA') >= 0 ? String(r[ix('ID BA')] || '').trim() : '';
  var oleh = botBaPembuat_(no, id);
  var out = ['📄 *Detail BA Material*', botBaRingkas_(head, r)];
  if (oleh) out.push('👤 Dibuat oleh: *' + oleh + '*');
  var ws = ix('Waktu Submit') >= 0 ? r[ix('Waktu Submit')] : '';
  if (ws instanceof Date) out.push('🕒 Waktu Submit: ' + botWita_(ws.getTime(), 'dd/MM/yyyy HH:mm') + ' ' + BOT_TZ_.label);
  else if (String(ws || '').trim()) out.push('🕒 Waktu Submit: ' + String(ws).trim());
  var ket = ix('Keterangan') >= 0 ? String(r[ix('Keterangan')] || '').trim() : '';
  if (ket) out.push('📝 Catatan: ' + (ket.length > 220 ? ket.slice(0, 217) + '...' : ket));
  var fid = ix('File ID') >= 0 ? String(r[ix('File ID')] || '').trim() : '';
  if (fid) out.push('📎 PDF: https://drive.google.com/file/d/' + fid + '/view');
  return out.join('\n');
}

// ba <site | nomor BA | ID BA> [sow] : detail BA bila mencari Nomor BA / ID BA, atau daftar BA Ambil & Pengembalian satu site + total bersih.
// Semua kata harus ada di Name. Kata terakhir yang sama dengan SOW (cluster, subfeeder, ...) = filter SOW.
function botBa_(arg) {
  if (!arg) return 'Tulis nama site, Nomor BA, atau ID BA, mis. ' + waKode_('ba penggalaman') + ', ' + waKode_('ba BA/OUT-CW/BJM/2612/007') + ', atau ' + waKode_('ba BA-261208-012838') + '.';
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('BA TRANSAKSI');
  if (!sh || sh.getLastRow() < 2) return 'BA TRANSAKSI masih kosong.';
  var vals = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
  var head = vals[0].map(function (x) { return String(x).trim(); }), ix = function (n) { return head.indexOf(n); };
  var cN = ix('Name'), cS = ix('SOW'), cJ = ix('Jenis Transaksi'), cId = ix('ID BA'), cNo = ix('Nomor BA');
  var first = ix('FAT'), lastMat = ix('Galvanis');
  // 1) Cek apakah argumen adalah Nomor BA atau ID BA (utuh atau sebagian seperti BJM/2612/007 atau 261208-012838).
  var qRaw = String(arg || '').trim(), qLow = qRaw.toLowerCase();
  if (qRaw.indexOf(' ') < 0 && (/^(ba[\/-]|msk-)/i.test(qRaw) || /[\/-]\d{3,}/.test(qRaw) || /^\d{6}-\d{4,}/.test(qRaw))) {
    var exactK = [], partK = [];
    vals.slice(1).forEach(function (r) {
      var id = cId >= 0 ? String(r[cId] || '').trim() : '';
      var no = cNo >= 0 ? String(r[cNo] || '').trim() : '';
      if (!id && !no) return;
      if (id.toLowerCase() === qLow || no.toLowerCase() === qLow) exactK.push(r);
      else if (id.toLowerCase().indexOf(qLow) >= 0 || no.toLowerCase().indexOf(qLow) >= 0) partK.push(r);
    });
    var kodeHits = exactK.length ? exactK : partK;
    if (kodeHits.length === 1) return botBaDetail_(head, kodeHits[0]);
    if (kodeHits.length > 1) {
      return ['📄 *' + kodeHits.length + ' BA cocok dengan "' + qRaw + '"*, tulis lebih lengkap:'].concat(kodeHits.slice(0, 10).map(function (r) {
        var no = cNo >= 0 ? String(r[cNo] || '').trim() : '', id = cId >= 0 ? String(r[cId] || '').trim() : '';
        var tg = botTglPendek_(botTglBa_(r[ix('Tanggal BA')]));
        var nm = String(r[cN] || r[ix('Gudang')] || '-').trim().slice(0, 40);
        return '- ' + (no || id) + (no && id ? ' (' + id + ')' : '') + ' · ' + tg + ' · ' + nm;
      })).concat(kodeHits.length > 10 ? ['... dan ' + (kodeHits.length - 10) + ' lagi.'] : []).join('\n');
    }
  }
  var rows = vals.slice(1).filter(function (r) { return /^(Ambil|Pengembalian)$/.test(String(r[cJ] || '').trim()) && String(r[cN] || '').trim(); });
  var words = arg.toLowerCase().split(/\s+/).filter(Boolean), sow = '';
  var sows = rows.map(function (r) { return String(r[cS] || '').trim().toLowerCase(); });
  if (words.length > 1 && sows.indexOf(words[words.length - 1]) >= 0) sow = words.pop();
  var hit = rows.filter(function (r) {
    var n = String(r[cN]).toLowerCase();
    return words.every(function (w) { return n.indexOf(w) >= 0; }) && (!sow || String(r[cS] || '').trim().toLowerCase() === sow);
  });
  if (!hit.length) return 'Tidak ada BA untuk "' + arg + '". Cek nama site dengan ' + waKode_('site ' + words[0]) + ', atau cari Nomor BA / ID BA (mis. ' + waKode_('ba BJM/2612/007') + ').';
  var names = [];
  hit.forEach(function (r) { var n = String(r[cN]).trim(); if (names.indexOf(n) < 0) names.push(n); });
  var exact = names.filter(function (n) { return n.toLowerCase() === words.join(' '); });
  if (names.length > 1 && exact.length) { names = exact; hit = hit.filter(function (r) { return String(r[cN]).trim() === exact[0]; }); }
  if (names.length > 1) return ['*' + names.length + ' site cocok*, perjelas nama site:'].concat(names.slice(0, 12).map(function (n) {
    return '- ' + n + ' (' + hit.filter(function (r) { return String(r[cN]).trim() === n; }).length + ' BA)';
  })).concat(names.length > 12 ? ['... dan ' + (names.length - 12) + ' lagi.'] : []).join('\n');
  var tglBa = botTglBa_;   // -> 'yyyyMMdd' untuk urutan
  hit = hit.map(function (r) { return { r: r, k: tglBa(r[ix('Tanggal BA')]) }; })
    .sort(function (a, b) { return a.k < b.k ? -1 : a.k > b.k ? 1 : 0; }).map(function (x) { x.r.k_ = x.k; return x.r; });
  var bySow = {}, order = [];
  hit.forEach(function (r) {
    var s = String(r[cS] || '').trim() || '-';
    if (!bySow[s]) { bySow[s] = { lines: [], ambil: {}, kembali: {} }; order.push(s); }
    var x = bySow[s], kembali = String(r[cJ]).trim() === 'Pengembalian', items = [];
    for (var c = first; c >= 0 && c <= lastMat; c++) {
      var v = cellNumber_(r[c]);
      if (!v) continue;
      items.push(head[c] + ' ' + botNum_(v));
      var t = kembali ? x.kembali : x.ambil;
      t[head[c]] = (t[head[c]] || 0) + v;
    }
    var lain = String(r[ix('Material Lain')] || '').trim();
    if (lain) items.push(lain);
    var no = String(r[ix('Nomor BA')] || '').trim() || String(r[ix('ID BA')] || '').trim();
    var tg = r.k_ ? r.k_.slice(6, 8) + '/' + r.k_.slice(4, 6) + '/' + r.k_.slice(2, 4) : String(r[ix('Tanggal BA')] || '-').trim();
    x.lines.push('- ' + tg + ' ' + (kembali ? '↩️ Kembali' : 'Ambil') + ' ' + no + ' (' + String(r[ix('Mandor / Subcont')] || '-').trim() + '): ' + (items.join(', ') || '-'));
  });
  var out = ['📦 *BA ' + names[0] + '*'];
  order.forEach(function (s) {
    var x = bySow[s], mats = [];
    for (var c = first; c >= 0 && c <= lastMat; c++) if (x.ambil[head[c]] || x.kembali[head[c]]) mats.push(head[c]);
    out.push('', '_' + s + '_ (' + x.lines.length + ' BA)');
    out = out.concat(x.lines.length > 15 ? ['(15 BA terakhir dari ' + x.lines.length + ')'].concat(x.lines.slice(-15)) : x.lines);
    out.push('*Total bersih (Ambil - Kembali)*');
    mats.forEach(function (m) {
      var a = x.ambil[m] || 0, k = x.kembali[m] || 0;
      out.push('- ' + m + ': ' + botNum_(a - k) + (k ? ' (ambil ' + botNum_(a) + ', kembali ' + botNum_(k) + ')' : ''));
    });
  });
  var text = out.join('\n');
  return text.length > 3400 ? text.slice(0, 3350) + '\n... (terpotong, tambahkan SOW, mis. \\`ba ' + words.join(' ') + ' cluster\\`)' : text;
}

// ===================== Perintah cek: belum, foto, izin, atp, rfs, mandor, selisih, log =====================
// Semua hanya membaca data. Daftar mengikuti grup region (BOT_GRUP_CTX_) kecuali menyebut kota / region / "semua".

// Tanggal BA (Date, nomor seri, "16 Okt 2026" atau "24/10/2026") -> 'yyyyMMdd' ('' bila tidak terbaca).
var BOT_BULAN_ = ['jan', 'feb', 'mar', 'apr', 'mei', 'jun', 'jul', 'agu', 'sep', 'okt', 'nov', 'des'];
function botTglBa_(v) {
  if (typeof v === 'number' && v > 30000) v = new Date(Date.UTC(1899, 11, 30) + v * 864e5 - 8 * 3600000);
  if (v instanceof Date) return botWita_(v.getTime(), 'yyyyMMdd');
  var t = String(v || '').trim().toLowerCase(), m = t.match(/^(\d{1,2})\s+([a-z]{3})[a-z]*\s+(\d{4})/), n;
  if (m && (n = BOT_BULAN_.indexOf(m[2] === 'aug' ? 'agu' : m[2] === 'may' ? 'mei' : m[2] === 'oct' ? 'okt' : m[2] === 'dec' ? 'des' : m[2])) >= 0) return m[3] + ('0' + (n + 1)).slice(-2) + ('0' + m[1]).slice(-2);
  if ((m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return m[3] + ('0' + m[2]).slice(-2) + ('0' + m[1]).slice(-2);
  if ((m = t.match(/^(\d{4})-(\d{2})-(\d{2})/))) return m[1] + m[2] + m[3];
  return '';
}
function botTglPendek_(k) { return k ? k.slice(6, 8) + '/' + k.slice(4, 6) + '/' + k.slice(2, 4) : '-'; }

// Satu site (nama + SOW) lolos saringan sow / kota / region / grup region?
function botSiteLolos_(name, sow, f, km) { return botRowLolos_([name, sow], { n: 0, s: 1 }, f, km); }

// Kata perintah -> {f: saringan, kata: kata nama site}. Kata SOW (cluster, sf, fwa, ...) selalu jadi saringan SOW.
// Ada kata yang bukan kota / region -> mode satu site: kata = semua kata selain SOW (nama kota ikut nama site);
// semua kata dikenali sebagai kota / region -> mode daftar dengan saringan itu (kata kosong).
function botPisahFilter_(arg, km) {
  var words = String(arg || '').toLowerCase().replace(/[,]/g, ' ').split(/\s+/).filter(Boolean), sow = '', semua = false;
  var sowW = function (w) { return BOT_SOW_ALIAS_[w] || normSow_(w); };
  var sisa = words.filter(function (w, i) {
    if (w === 'semua') { semua = true; return false; }
    if (w === 'feeder' && i > 0 && normSow_(words[i - 1] + 'feeder')) return false;
    if (words[i + 1] === 'feeder' && normSow_(w + 'feeder')) { sow = normSow_(w + 'feeder'); return false; }
    if (sowW(w)) { sow = sowW(w); return false; }
    return true;
  });
  var f = botFilterSowKota_(sisa, km);
  if (f.sisa.length) f = { sow: '', kota: '', region: '', sisa: sisa };
  f.sow = sow; f.semua = semua || f.semua;
  return { f: f, kata: f.sisa.length ? sisa : [] };
}

// Tab DATA BASE (Portal FTTH) per site + SOW. Judul dua baris: baris utama (Region, Name, SOW, ..., KOTA) dan
// baris sub judul di bawahnya (Permit Status, ATP Start, ...). Sub judul didahulukan; v(r, 'judul') = isi sel.
var wsBotDbMemo_ = null;
function botDb_() {
  if (wsBotDbMemo_) return wsBotDbMemo_;
  var out = { rows: [], col: {}, ok: false };
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('DATA BASE');
  if (!sh || sh.getLastRow() < 3) return (wsBotDbMemo_ = out);
  var vals = sh.getRange(1, 1, sh.getLastRow(), Math.min(sh.getLastColumn(), 45)).getValues(), hr = -1;
  for (var i = 0; i < Math.min(5, vals.length) && hr < 0; i++) {
    var h = vals[i].map(normHeader_);
    if (h.indexOf('name') >= 0 && h.indexOf('sow') >= 0) hr = i;
  }
  if (hr < 0) return (wsBotDbMemo_ = out);
  var sub = (vals[hr + 1] || []).map(normHeader_), adaSub = sub.indexOf('permit status') >= 0 || sub.indexOf('implementation status') >= 0;
  var col = {};
  if (adaSub) sub.forEach(function (k, c) { if (k && !(k in col)) col[k] = c; });
  vals[hr].map(normHeader_).forEach(function (k, c) { if (k && !(k in col)) col[k] = c; });
  for (var r = hr + (adaSub ? 2 : 1); r < vals.length; r++) {
    var name = cleanClusterNameForSync_(vals[r][col['name']]).replace(/\s+/g, ' ');
    if (!name) continue;
    var sowRaw = String(vals[r][col['sow']] || '').trim();
    out.rows.push({ name: name, sow: normSow_(sowRaw) || sowRaw || '-', row: vals[r] });
  }
  out.col = col; out.ok = true;
  return (wsBotDbMemo_ = out);
}
function botDbV_(db, x, judul) { var c = db.col[judul]; return c === undefined ? '' : x.row[c]; }
function botDbTeks_(v) {
  if (v === true) return '✅';
  if (v === false) return '❌';
  if (v instanceof Date) return botDmy_(v);
  var s = String(v === null || v === undefined ? '' : v).trim();
  return /^true$/i.test(s) ? '✅' : /^false$/i.test(s) ? '❌' : s;
}
function botDbBenar_(v) { return v === true || /^(true|ya|yes|done|selesai|completed|ok)$/i.test(String(v || '').trim()); }

// Pencarian nama site dari kata: tiap kata harus cocok dengan awal salah satu bagian nama (tanda baca dan _ = pemisah;
// angka harus utuh, "2" tidak cocok dengan "24c"). Urutan pilihan: nama persis > kata berurutan di nama > semua kata ada.
function botNamaBagian_(n) { return ' ' + String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' '; }
function botKataCocok_(nama, kata) {
  var b = botNamaBagian_(nama).trim().split(' ');
  return kata.every(function (w) {
    w = w.replace(/[^a-z0-9]+/g, '');
    return !w || b.some(function (t) { return t === w || (t.indexOf(w) === 0 && !(/\d$/.test(w) && /\d/.test(t.charAt(w.length)))); });
  });
}
function botPilihNama_(list, namaDari, kata) {
  var hit = list.filter(function (x) { return botKataCocok_(namaDari(x), kata); });
  if (hit.length < 2) return hit;
  var q = botNamaBagian_(kata.join(' '));
  var persis = hit.filter(function (x) { return botNamaBagian_(namaDari(x)) === q; });
  if (persis.length) return persis;
  var urut = hit.filter(function (x) { return botNamaBagian_(namaDari(x)).indexOf(q) >= 0; });
  return urut.length ? urut : hit;
}
// Site di DATA BASE yang cocok dengan kata.
function botDbCari_(db, kata) { return botPilihNama_(db.rows, function (x) { return x.name; }, kata); }
function botNamaUnik_(rows) { var o = []; rows.forEach(function (x) { if (o.indexOf(x.name) < 0) o.push(x.name); }); return o; }
function botTerlaluBanyak_(names, perintah, kata) {
  return ['*' + names.length + ' site cocok*, perjelas nama site:'].concat(names.slice(0, 12).map(function (n) { return '- ' + n; }))
    .concat(names.length > 12 ? ['... dan ' + (names.length - 12) + ' lagi.'] : [])
    .concat(['', '> Tambah kata lain dari nama site, mis. ' + waKode_('!' + perintah + ' ' + kata.join(' ') + ' <kata lain>')]).join('\n');
}
function botDaftar_(list, max) {
  max = max || 15;
  return list.slice(0, max).concat(list.length > max ? ['... dan ' + (list.length - max) + ' lagi'] : []);
}

// belum : siapa yang belum / sudah mengirim Daily Report hari ini (tanpa tag), beserta site yang dilaporkan.
function botBelum_() {
  var tim = botTimGrup_(BOT_GRUP_CTX_), names = Object.keys(tim).sort(), day = botWita_(Date.now(), 'dd/MM/yyyy');
  var rows = botDailyRows_().filter(function (r) { return r.day === day || r.sent === day; });
  if (!names.length) {
    if (!rows.length) return 'Belum ada Daily Report hari ini (' + day + ').';
    var per = {};
    rows.forEach(function (r) { var p = r.pic || '-'; (per[p] = per[p] || []).indexOf(r.site) < 0 && per[p].push(r.site); });
    return ['📝 *Daily Report hari ini* · ' + day].concat(Object.keys(per).sort().map(function (p) { return '- ' + p + ': ' + per[p].join(', '); }))
      .concat(['', '> Daftar tim belum diatur, jadi yang belum lapor tidak bisa ditampilkan.']).join('\n');
  }
  var sudah = [], belum = [];
  names.forEach(function (n) {
    var k = n.toLowerCase(), site = [];
    rows.forEach(function (r) {
      var p = String(r.pic || '').toLowerCase();
      if (p && (p.indexOf(k) >= 0 || k.indexOf(p) >= 0) && site.indexOf(r.site) < 0) site.push(r.site);
    });
    if (site.length) sudah.push('- ' + n + ': ' + site.join(', ')); else belum.push('- ' + n);
  });
  var s = ['📝 *Daily Report hari ini* · ' + day + ' · ' + botWita_(Date.now(), 'HH:mm') + ' WITA', ''];
  s.push(belum.length ? '*Belum laporan* (' + belum.length + ')' : '✅ Semua tim sudah laporan hari ini.');
  s = s.concat(belum);
  if (sudah.length) s = s.concat(['', '*Sudah laporan* (' + sudah.length + ')'], sudah);
  return s.join('\n');
}

// ---- !hapuspesan (khusus WA_OWNER, reply ke pesan IRIS): tarik pesan WA + bila laporan foto, hapus juga di LOG FOTO WASPANG, JURNAL, & Drive (Trash). ----
function botNormNote_(s) {
  return String(s || '').replace(/\r/g, '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}
function botProgCocok_(wantProg, rKat, rSub) {
  var norm = function (s) {
    return String(s || '').toLowerCase().replace(/[\/&\-–—]+/g, ' ').replace(/\s+/g, ' ').trim();
  };
  var wp = norm(wantProg), ks = norm((rKat || '') + ' ' + (rSub || ''));
  if (!wp || !ks) return true;
  if (ks.indexOf(wp) >= 0 || wp.indexOf(ks) >= 0) return true;
  // Bila caption memuat ID FAT (A01, B02, ...), ID FAT di baris wajib cocok persis.
  var wf = wp.match(/\b([abcd]\d{2})\b/);
  if (wf && ks.indexOf(wf[1]) < 0) return false;
  var toks = ks.split(' ').filter(function (w) { return w.length >= 2; });
  return toks.length > 0 && toks.every(function (w) { return wp.indexOf(w) >= 0; });
}
function botParseFotoCaption_(qt) {
  var raw = String(qt || '').replace(/\r/g, '');
  var notesM = raw.match(/Catatan\s*\*?\s*:\s*\n?([\s\S]+)$/i);
  var headRaw = notesM ? raw.slice(0, notesM.index) : raw;
  var t = headRaw.replace(/[*`]/g, '');
  if (!/LAPORAN WASPANG/i.test(t) || !/Site Name\s*:/i.test(t)) return null;
  var ambil = function (re) {
    var m = t.match(re);
    return m ? String(m[1] || '').trim() : '';
  };
  return {
    site: ambil(/Site Name\s*:\s*([^\n]+)/i),
    sow: ambil(/SOW\s*:\s*([^\n]+)/i),
    progress: ambil(/Progress\s*:\s*([^\n]+)/i),
    waspang: ambil(/Waspang\s*:\s*([^\n]+)/i),
    notes: notesM ? String(notesM[1] || '').trim() : ''
  };
}
function botDriveIdDariUrl_(u) {
  var m = String(u || '').match(/\/d\/([-\w]{20,})|[?&]id=([-\w]{20,})/);
  return m ? (m[1] || m[2] || '') : '';
}
function botHapusPesan_(p) {
  if (!p.quotedId) {
    return { status: 'success', reply: waText_('✦ ↪️ Balas (*reply*) pesan dari IRIS yang mau dihapus dengan ' + waKode_('!hapuspesan') + '.') };
  }
  var parsed = botParseFotoCaption_(p.quotedText);
  if (!parsed || !parsed.site) {
    p.cmd = 'hapuspesan';
    var msgTarik = p.quotedFromMe === false
      ? '✦ 🗑️ Permintaan tarik pesan dikirim ke WhatsApp _(berhasil hanya bila IRIS adalah admin grup)_.'
      : '✦ 🗑️ Pesan IRIS ditarik dari WhatsApp.';
    return { status: 'success', deleteQuoted: true, reply: waText_(msgTarik) };
  }
  p.cmd = 'hapuspesan';
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = getWaspangSpreadsheet_().getSheetByName('LOG FOTO WASPANG');
    if (!sh || sh.getLastRow() < 2) {
      return { status: 'success', deleteQuoted: true, reply: waText_('✦ 🗑️ Pesan WA ditarik.\n> Sheet LOG FOTO WASPANG kosong / baris sudah tidak ada.') };
    }
    var h = sheetHeader_(sh), last = sh.getLastRow(), vals = sh.getRange(2, 1, last - 1, h.width).getValues();
    var c = {
      ts: h.idx['timestamp'], site: h.idx['site name'], sow: h.idx['sow'],
      wasp: h.idx['nama waspang'], kat: h.idx['kategori pekerjaan'], sub: h.idx['subfolder / fat'],
      url: h.idx['link foto drive'], note: h.idx['catatan lapangan']
    };
    var wantSite = cleanClusterNameForSync_(parsed.site).toLowerCase();
    var wantSow = String(parsed.sow || '').trim().toLowerCase();
    var wantWasp = String(parsed.waspang || '').trim().toLowerCase();
    var wantProg = String(parsed.progress || '').trim().toLowerCase();
    var wantNote = botNormNote_(parsed.notes);
    var qTime = Number(p.quotedTime) || 0, now = Date.now(), hits = [];
    for (var i = vals.length - 1; i >= 0; i--) {
      var r = vals[i];
      var rSite = cleanClusterNameForSync_(r[c.site]).toLowerCase();
      if (!rSite || rSite !== wantSite) continue;
      if (wantSow && c.sow !== undefined && String(r[c.sow] || '').trim().toLowerCase() !== wantSow) continue;
      if (wantWasp && c.wasp !== undefined && String(r[c.wasp] || '').trim().toLowerCase() !== wantWasp) continue;
      var rTs = r[c.ts] instanceof Date ? r[c.ts].getTime() : Date.parse(String(r[c.ts] || ''));
      if (isNaN(rTs)) rTs = 0;
      if (qTime && rTs && Math.abs(rTs - qTime) > 20 * 60000) continue;
      if (!qTime && rTs && now - rTs > 72 * 3600000) continue;   // jaga agar tidak menyentuh unggahan lama > 3 hari
      if (wantNote && c.note !== undefined) {
        if (botNormNote_(r[c.note]) !== wantNote) continue;
      } else if (wantProg) {
        var rKat = c.kat !== undefined ? String(r[c.kat] || '') : '';
        var rSub = c.sub !== undefined ? String(r[c.sub] || '') : '';
        if (!botProgCocok_(wantProg, rKat, rSub)) continue;
      }
      hits.push({ idx: i, rowNum: i + 2, ts: rTs, row: r });
    }
    if (!hits.length) {
      return { status: 'success', deleteQuoted: true, reply: waText_('✦ 🗑️ Pesan WA ditarik.\n> Baris cocok di LOG FOTO WASPANG tidak ditemukan (mungkin sudah terhapus sebelumnya).') };
    }
    // Pilih batch terdekat dengan waktu pesan yang di-reply (atau terbaru bila qTime tidak tersedia), lalu ambil semua foto dalam 3 menit.
    var anchor = hits[0];
    if (qTime) {
      var bestDiff = anchor.ts ? Math.abs(anchor.ts - qTime) : Infinity;
      hits.forEach(function (x) {
        var d = x.ts ? Math.abs(x.ts - qTime) : Infinity;
        if (d < bestDiff) { bestDiff = d; anchor = x; }
      });
    }
    var anchorTs = anchor.ts;
    var batch = anchorTs ? hits.filter(function (x) { return !x.ts || Math.abs(anchorTs - x.ts) <= 3 * 60000; }) : [anchor];
    batch.sort(function (a, b) { return b.rowNum - a.rowNum; });   // hapus dari baris bawah ke atas
    var trashed = 0;
    batch.forEach(function (x) {
      if (c.url !== undefined) {
        var fid = botDriveIdDariUrl_(x.row[c.url]);
        if (fid) {
          try { DriveApp.getFileById(fid).setTrashed(true); trashed++; } catch (e) { console.error('Trash foto gagal ' + fid + ': ' + e); }
        }
      }
      try { jurnalTandai_(jurnalKunci_('LOG FOTO WASPANG', h, x.row), 'hapus'); } catch (e) { console.error('Jurnal hapus foto: ' + e); }
      sh.deleteRow(x.rowNum);
    });
    SpreadsheetApp.flush();
    return {
      status: 'success', deleteQuoted: true,
      reply: waText_(['✦ 🗑️ *Laporan foto dihapus*',
        '- Site: *' + parsed.site + '*',
        '- Pesan WA ditarik',
        '- `LOG FOTO WASPANG`: *' + batch.length + '* baris dihapus & ditandai di jurnal',
        '- Drive: *' + trashed + '* file dipindah ke Trash _(aman 30 hari)_'].join('\n'))
    };
  } finally {
    lock.releaseLock();
  }
}

// foto [site] : dokumentasi foto dari LOG FOTO WASPANG. Dengan site = jumlah foto per kategori, unggahan terakhir, folder Drive.
// Tanpa site = site yang mengunggah foto 7 hari terakhir.
function botFoto_(arg) {
  var sh = getWaspangSpreadsheet_().getSheetByName('LOG FOTO WASPANG');
  if (!sh || sh.getLastRow() < 2) return 'Belum ada log foto.';
  var h = sheetHeader_(sh), vals = sh.getRange(2, 1, sh.getLastRow() - 1, h.width).getValues();
  var c = { ts: h.idx['timestamp'], n: h.idx['site name'], s: h.idx['sow'], k: h.idx['kategori pekerjaan'], sub: h.idx['subfolder / fat'], w: h.idx['nama waspang'], d: h.idx['link folder drive'] };
  if (c.n === undefined) return 'Kolom Site Name tidak ditemukan di LOG FOTO WASPANG.';
  var km = botKotaMap_(), p = botPisahFilter_(arg, km);
  var tgl = function (r) { var v = r[c.ts]; return v instanceof Date ? botWita_(v.getTime(), 'yyyyMMdd') : botTglBa_(String(v).replace(/^(\d{4}-\d{2}-\d{2}).*/, '$1')); };
  var rows = vals.filter(function (r) { return String(r[c.n] || '').trim() && botSiteLolos_(r[c.n], normSow_(r[c.s]), p.f, km); });
  if (!p.kata.length) {
    var batas = botWita_(Date.now() - 6 * 864e5, 'yyyyMMdd'), per = {};
    rows.forEach(function (r) {
      var k = tgl(r); if (!k || k < batas) return;
      var key = String(r[c.n]).trim() + ' (' + (normSow_(r[c.s]) || '-') + ')', x = per[key] || (per[key] = { n: 0, last: '' });
      x.n++; if (k > x.last) x.last = k;
    });
    var keys = Object.keys(per).sort(function (a, b) { return per[b].last < per[a].last ? -1 : per[b].last > per[a].last ? 1 : 0; });
    if (!keys.length) return 'Tidak ada foto dokumentasi 7 hari terakhir. Cek satu site: ' + waKode_('!foto <site>') + '.';
    return ['📷 *Foto dokumentasi 7 hari terakhir* (' + keys.length + ' site)'].concat(botDaftar_(keys.map(function (k) {
      return '- ' + k + ': ' + per[k].n + ' foto, terakhir ' + botTglPendek_(per[k].last);
    }), 20)).concat(['', '> Rincian satu site: ' + waKode_('!foto <site>')]).join('\n');
  }
  if (p.f.sow) rows = rows.filter(function (r) { return normSow_(r[c.s]) === p.f.sow; });
  var semuaNama = []; rows.forEach(function (r) { var n = String(r[c.n]).trim(); if (semuaNama.indexOf(n) < 0) semuaNama.push(n); });
  var names = botPilihNama_(semuaNama, function (n) { return n; }, p.kata);
  if (!names.length) return 'Belum ada foto dokumentasi untuk "' + p.kata.join(' ') + '". Cek nama site dengan ' + waKode_('!site ' + p.kata[0]) + '.';
  if (names.length > 3) return botTerlaluBanyak_(names, 'foto', p.kata);
  var hit = rows.filter(function (r) { return names.indexOf(String(r[c.n]).trim()) >= 0; });
  var grup = {}, urut = [];
  hit.forEach(function (r) {
    var key = String(r[c.n]).trim() + '|' + (normSow_(r[c.s]) || '-');
    if (!grup[key]) { grup[key] = { kat: {}, n: 0, last: '', w: '', d: '' }; urut.push(key); }
    var x = grup[key], kat = String(r[c.k] || '-').trim() + (c.sub !== undefined && String(r[c.sub] || '').trim() && String(r[c.sub]).trim() !== String(r[c.k]).trim() ? ' / ' + String(r[c.sub]).trim() : ''), k = tgl(r);
    var kk = kat.toLowerCase();
    if (!x.nama) x.nama = {};
    if (!x.nama[kk]) x.nama[kk] = kat;
    x.n++; x.kat[kk] = (x.kat[kk] || 0) + 1;
    if (k >= x.last) { x.last = k; x.w = c.w !== undefined ? String(r[c.w] || '').trim() : ''; x.d = c.d !== undefined ? String(r[c.d] || '').trim() : ''; }
  });
  return urut.map(function (key) {
    var x = grup[key], nm = key.split('|');
    return ['📷 *' + nm[0] + '* (' + nm[1] + ')', x.n + ' foto · terakhir ' + botTglPendek_(x.last) + (x.w && x.w !== '-' ? ' oleh ' + x.w : '')]
      .concat(Object.keys(x.kat).sort().map(function (k) { return '- ' + x.nama[k] + ': ' + x.kat[k]; }))
      .concat(/^https:\/\/drive\.google\.com\//.test(x.d) ? ['Folder: ' + x.d] : []).join('\n');
  }).join('\n\n');
}

// izin [site] [sow] [kota] : perizinan dari DATA BASE. Dengan site = rincian dokumen; tanpa site = ringkasan Permit Status
// dan site yang Hold / Reject / dokumennya terlambat.
function botIzin_(arg) {
  var db = botDb_();
  if (!db.ok) return 'Tab DATA BASE tidak terbaca.';
  if (db.col['permit status'] === undefined) return 'Kolom Permit Status tidak ditemukan di DATA BASE.';
  var km = botKotaMap_(), p = botPisahFilter_(arg, km), V = function (x, j) { return botDbTeks_(botDbV_(db, x, j)); };
  if (p.kata.length) {
    var hit = botDbCari_(db, p.kata).filter(function (x) { return !p.f.sow || x.sow === p.f.sow; }), names = botNamaUnik_(hit);
    if (!hit.length) return 'Site "' + p.kata.join(' ') + '" tidak ada di DATA BASE. Cek dengan ' + waKode_('!site ' + p.kata[0]) + '.';
    if (names.length > 3) return botTerlaluBanyak_(names, 'izin', p.kata);
    var dok = [['donasi', 'Donasi'], ['tgl donasi dibayar', 'Donasi dibayar'], ['target kirim dokumen', 'Target kirim dokumen'], ['ba open', 'BA Open'],
      ['perjanjian donasi', 'Perjanjian donasi'], ['tanda terima donasi', 'Tanda terima donasi'], ['kwitansi, foto & ktp', 'Kwitansi, foto & KTP'],
      ['tgl dokumen terkirim', 'Dokumen terkirim'], ['status dokumen', 'Status dokumen']];
    return hit.map(function (x) {
      return ['📄 *Izin ' + x.name + '* (' + x.sow + ')', 'Permit: *' + (V(x, 'permit status') || 'belum diisi') + '*']
        .concat(dok.filter(function (d) { return V(x, d[0]); }).map(function (d) {
          var v = V(x, d[0]), n = d[0] === 'donasi' ? cellNumber_(botDbV_(db, x, d[0])) : 0;
          return '- ' + d[1] + ': ' + (n ? 'Rp ' + botNum_(n) : v);
        })).join('\n');
    }).join('\n\n');
  }
  var rows = db.rows.filter(function (x) { return botSiteLolos_(x.name, x.sow, p.f, km); }), hitung = {}, masalah = [], telat = [];
  rows.forEach(function (x) {
    var st = V(x, 'permit status') || 'Belum diisi';
    hitung[st] = (hitung[st] || 0) + 1;
    if (/hold|reject|tolak|tunda/i.test(st)) masalah.push('- ' + x.name + ' (' + x.sow + '): ' + st);
    var sd = V(x, 'status dokumen');
    if (/terlambat/i.test(sd)) telat.push('- ' + x.name + ' (' + x.sow + '): ' + sd);
  });
  if (!rows.length) return 'Tidak ada site yang cocok dengan saringan itu.';
  var s = ['📄 *Perizinan* · ' + rows.length + ' site' + botFilterLabel_(p.f)].concat(Object.keys(hitung).sort(function (a, b) { return hitung[b] - hitung[a]; })
    .map(function (k) { return '- ' + k + ': ' + hitung[k]; }));
  if (masalah.length) s = s.concat(['', '*Hold / Reject* (' + masalah.length + ')'], botDaftar_(masalah));
  if (telat.length) s = s.concat(['', '*Dokumen terlambat* (' + telat.length + ')'], botDaftar_(telat));
  s.push('', '> Rincian satu site: ' + waKode_('!izin <site>'));
  return s.join('\n');
}
function botFilterLabel_(f) { var t = [f.sow, f.kota, f.region].filter(Boolean); return t.length ? ' (' + t.join(', ') + ')' : ''; }

// atp [site] [sow] [kota] : ATP, RECTI, Opname dan BA Closing dari DATA BASE. Tanpa site = ringkasan + site RFS yang ATP-nya
// belum Completed + site yang ATP sudah tapi Opname / BA Closing belum.
function botAtp_(arg) {
  var db = botDb_();
  if (!db.ok) return 'Tab DATA BASE tidak terbaca.';
  var km = botKotaMap_(), p = botPisahFilter_(arg, km), V = function (x, j) { return botDbTeks_(botDbV_(db, x, j)); };
  if (p.kata.length) {
    var hit = botDbCari_(db, p.kata).filter(function (x) { return !p.f.sow || x.sow === p.f.sow; }), names = botNamaUnik_(hit);
    if (!hit.length) return 'Site "' + p.kata.join(' ') + '" tidak ada di DATA BASE. Cek dengan ' + waKode_('!site ' + p.kata[0]) + '.';
    if (names.length > 3) return botTerlaluBanyak_(names, 'atp', p.kata);
    // Status kosong + tanggal mulai ada = sedang berjalan.
    var tahap = function (x, j) {
      var st = V(x, j), mulai = V(x, j + ' start'), akhir = V(x, j + ' end');
      if (st) return st + (mulai || akhir ? ' (' + (mulai || '?') + ' s.d. ' + (akhir || '...') + ')' : '');
      return mulai ? 'sedang berjalan, mulai ' + mulai : 'belum';
    };
    return hit.map(function (x) {
      var hp = V(x, 'hp rfs');
      return ['✅ *ATP ' + x.name + '* (' + x.sow + ')',
        '- Implementasi: ' + (V(x, 'implementation status') || 'belum diisi') + (hp && hp !== '0' ? ' · HP RFS ' + hp : ''),
        '- ATP: ' + tahap(x, 'atp'),
        '- RECTI: ' + tahap(x, 'recti'),
        '- Opname: ' + (V(x, 'opname') || '-') + ' · BA Closing: ' + (V(x, 'ba closing') || '-')].join('\n');
    }).join('\n\n');
  }
  var rows = db.rows.filter(function (x) { return botSiteLolos_(x.name, x.sow, p.f, km); });
  if (!rows.length) return 'Tidak ada site yang cocok dengan saringan itu.';
  var rfs = 0, atpOk = 0, belumAtp = [], belumTutup = [];
  rows.forEach(function (x) {
    var isRfs = /^rfs/i.test(V(x, 'implementation status')), ok = /complete|selesai|done/i.test(V(x, 'atp'));
    if (isRfs) rfs++;
    if (ok) atpOk++;
    if (isRfs && !ok) belumAtp.push('- ' + x.name + ' (' + x.sow + ')');
    if (ok && (!botDbBenar_(botDbV_(db, x, 'opname')) || !botDbBenar_(botDbV_(db, x, 'ba closing')))) {
      belumTutup.push('- ' + x.name + ' (' + x.sow + '): Opname ' + (V(x, 'opname') || '-') + ', BA Closing ' + (V(x, 'ba closing') || '-'));
    }
  });
  var s = ['✅ *ATP* · ' + rows.length + ' site' + botFilterLabel_(p.f), '- RFS: ' + rfs, '- ATP Completed: ' + atpOk];
  if (belumAtp.length) s = s.concat(['', '*RFS tapi ATP belum* (' + belumAtp.length + ')'], botDaftar_(belumAtp));
  if (belumTutup.length) s = s.concat(['', '*ATP selesai, Opname / BA Closing belum* (' + belumTutup.length + ')'], botDaftar_(belumTutup));
  s.push('', '> Rincian satu site: ' + waKode_('!atp <site>'));
  return s.join('\n');
}

// rfs [sow] [kota] : status implementasi dari DATA BASE per SOW (RFS, On Going, Drop, belum), jumlah HP RFS, daftar On Going.
function botRfs_(arg) {
  var db = botDb_();
  if (!db.ok) return 'Tab DATA BASE tidak terbaca.';
  var km = botKotaMap_(), p = botPisahFilter_(arg, km);
  var rows = db.rows.filter(function (x) { return botSiteLolos_(x.name, x.sow, p.f, km) && (!p.kata.length || botKataCocok_(x.name, p.kata)); });
  if (!rows.length) return 'Tidak ada site yang cocok' + (p.kata.length ? ' dengan "' + p.kata.join(' ') + '"' : ' dengan saringan itu') + '.';
  var kel = function (st) { return /^rfs/i.test(st) ? 'RFS' : /^drop/i.test(st) ? 'Drop' : /going|progres|implement/i.test(st) ? 'On Going' : st ? st : 'Belum mulai'; };
  var per = {}, sows = [], tot = { RFS: 0 }, hp = 0, jalan = [];
  rows.forEach(function (x) {
    var st = botDbTeks_(botDbV_(db, x, 'implementation status')), k = kel(st);
    if (sows.indexOf(x.sow) < 0) sows.push(x.sow);
    var y = per[x.sow] || (per[x.sow] = {});
    y[k] = (y[k] || 0) + 1; tot[k] = (tot[k] || 0) + 1;
    if (k === 'RFS') hp += cellNumber_(botDbV_(db, x, 'hp rfs')) || 0;
    if (k === 'On Going') jalan.push('- ' + x.name + ' (' + x.sow + ')');
  });
  var urutK = ['RFS', 'On Going', 'Belum mulai', 'Drop'];
  Object.keys(tot).forEach(function (k) { if (urutK.indexOf(k) < 0) urutK.push(k); });
  var urutS = ['Cluster', 'Subfeeder', 'Hubfeeder', 'Mainfeeder', 'Uplink', 'FWA'].filter(function (x) { return sows.indexOf(x) >= 0; })
    .concat(sows.filter(function (x) { return ['Cluster', 'Subfeeder', 'Hubfeeder', 'Mainfeeder', 'Uplink', 'FWA'].indexOf(x) < 0; }));
  var ringkas = function (y) { return urutK.filter(function (k) { return y[k]; }).map(function (k) { return k + ' ' + y[k]; }).join(' · '); };
  var s = ['🚀 *Status implementasi* · ' + rows.length + ' site' + botFilterLabel_(p.f), ringkas(tot) + (hp ? ' · HP RFS ' + botNum_(hp) : ''), ''];
  s = s.concat(urutS.map(function (x) { return '- ' + x + ': ' + ringkas(per[x]); }));
  if (jalan.length) s = s.concat(['', '*On Going* (' + jalan.length + ')'], botDaftar_(jalan, 20));
  return s.join('\n');
}

// BA TRANSAKSI (Portal FTTH) -> baris Ambil / Pengembalian dengan judul kolom.
function botBaRows_() {
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('BA TRANSAKSI');
  if (!sh || sh.getLastRow() < 2) return null;
  var vals = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
  var head = vals[0].map(function (x) { return String(x).trim(); }), ix = function (n) { return head.indexOf(n); };
  var c = { n: ix('Name'), s: ix('SOW'), j: ix('Jenis Transaksi'), t: ix('Tanggal BA'), m: ix('Mandor / Subcont'), first: ix('FAT'), last: ix('Galvanis') };
  var rows = vals.slice(1).filter(function (r) { return /^(Ambil|Pengembalian)$/.test(String(r[c.j] || '').trim()) && String(r[c.n] || '').trim(); });
  return { head: head, c: c, rows: rows };
}

// mandor [nama] : mandor / subcont dari BA TRANSAKSI. Tanpa nama = semua mandor + jumlah site dan BA terakhir;
// dengan nama = site yang dipegang (dari BA) beserta BA terakhir dan status implementasi di DATA BASE.
function botMandor_(arg) {
  var ba = botBaRows_();
  if (!ba) return 'BA TRANSAKSI masih kosong.';
  var km = botKotaMap_(), p = botPisahFilter_(arg, km), c = ba.c, per = {};
  ba.rows.forEach(function (r) {
    var m = String(r[c.m] || '').trim().replace(/\s+/g, ' ');
    if (!m || m === '-') return;
    var name = String(r[c.n]).trim(), sow = normSow_(r[c.s]) || String(r[c.s] || '').trim() || '-';
    if (!botSiteLolos_(name, sow, p.f, km)) return;
    var x = per[m] || (per[m] = { site: {}, n: 0, last: '' }), k = botTglBa_(r[c.t]), key = name + ' (' + sow + ')';
    x.n++; if (k > x.last) x.last = k;
    var y = x.site[key] || (x.site[key] = { n: 0, last: '', name: name, sow: sow });
    y.n++; if (k > y.last) y.last = k;
  });
  var all = Object.keys(per);
  if (!all.length) return 'Belum ada BA dengan nama mandor' + botFilterLabel_(p.f) + '.';
  if (!p.kata.length) {
    all.sort(function (a, b) { return per[b].last < per[a].last ? -1 : per[b].last > per[a].last ? 1 : 0; });
    return ['👷 *Mandor / Subcont* (' + all.length + ')' + botFilterLabel_(p.f)].concat(all.map(function (m) {
      return '- ' + m + ': ' + Object.keys(per[m].site).length + ' site, ' + per[m].n + ' BA, terakhir ' + botTglPendek_(per[m].last);
    })).concat(['', '> Site satu mandor: ' + waKode_('!mandor <nama>')]).join('\n');
  }
  var cocok = all.filter(function (m) { return botKataCocok_(m, p.kata); });
  if (!cocok.length) return 'Mandor "' + p.kata.join(' ') + '" tidak ada di BA TRANSAKSI. Daftar mandor: ' + waKode_('!mandor') + '.';
  var db = botDb_(), stat = {};
  if (db.ok) db.rows.forEach(function (x) { stat[x.name.toLowerCase() + '|' + x.sow] = botDbTeks_(botDbV_(db, x, 'implementation status')); });
  return cocok.slice(0, 3).map(function (m) {
    var keys = Object.keys(per[m].site).sort(function (a, b) { return per[m].site[b].last < per[m].site[a].last ? -1 : 1; });
    return ['👷 *' + m + '* · ' + keys.length + ' site, ' + per[m].n + ' BA'].concat(botDaftar_(keys.map(function (k) {
      var y = per[m].site[k], st = stat[y.name.toLowerCase() + '|' + y.sow];
      return '- ' + k + ': BA terakhir ' + botTglPendek_(y.last) + (st ? ' · ' + st : '');
    }), 20)).join('\n');
  }).join('\n\n');
}

// ===================== TAGIHAN MANDOR & BA PEKERJAAN RPM (KHUSUS PEMILIK / WA_OWNER) =====================
var MANDOR_SUPABASE_DEFAULT_URL_ = 'https://vcjlfdrenrznctklbdvk.supabase.co';

function botMandorKeyCmd_(arg) {
  var props = PropertiesService.getScriptProperties();
  var v = String(arg || '').trim();
  if (!v) {
    var cur = String(props.getProperty('MANDOR_SUPABASE_KEY') || '').trim();
    return ['🔐 *Koneksi Database Mandor (Supabase)*',
      'Status: ' + (cur ? '🟢 Terhubung (' + cur.slice(0, 10) + '...)' : '⚪ Belum diisi'),
      'URL: ' + (props.getProperty('MANDOR_SUPABASE_URL') || MANDOR_SUPABASE_DEFAULT_URL_),
      '',
      '> Isi/ganti key: ' + waKode_('mandorkey <service_role_key>'),
      '> Hapus key: ' + waKode_('mandorkey hapus'),
      '> Cek tagihan & BA Pekerjaan: ' + waKode_('tagihan')].join('\n');
  }
  if (/^(hapus|reset|clear)$/i.test(v)) {
    props.deleteProperty('MANDOR_SUPABASE_KEY');
    return '🗑️ Key Supabase Database Mandor dihapus dari Script Properties.';
  }
  props.setProperty('MANDOR_SUPABASE_KEY', v);
  var sb = botMandorSupabase_();
  if (!sb.ok) {
    return '⚠️ Key disimpan, tetapi uji baca ke Supabase belum berhasil: ' + (sb.error || sb.reason || 'gagal') +
      '\nPastikan menggunakan key ' + waKode_('service_role') + ' / ' + waKode_('sb_secret_...') + ' dari proyek Supabase Database-mandor.';
  }
  return '✅ *Database Mandor terhubung!*\nTerbaca *' + sb.spk.length + ' SPK* dan *' + sb.kasbon.length + ' data kasbon mandor*. Ketik ' + waKode_('tagihan') + ' untuk melihat rekap lengkap.';
}

function botMandorSbFetchAll_(url, path, headers) {
  var out = [], step = 1000, maxPages = 20;
  for (var page = 0; page < maxPages; page++) {
    var from = page * step, to = from + step - 1;
    var h = { apikey: headers.apikey, Authorization: headers.Authorization, Range: from + '-' + to, 'Range-Unit': 'items' };
    var r = UrlFetchApp.fetch(url + path, { method: 'get', headers: h, muteHttpExceptions: true });
    var code = r.getResponseCode();
    if (code >= 300 && code !== 416) return { ok: false, error: 'HTTP ' + code, rows: out };
    if (code === 416) break;
    var chunk = JSON.parse(r.getContentText() || '[]') || [];
    if (!Array.isArray(chunk) || !chunk.length) break;
    out = out.concat(chunk);
    if (chunk.length < step) break;
  }
  return { ok: true, rows: out };
}

function botMandorSupabase_() {
  var props = PropertiesService.getScriptProperties();
  var key = String(props.getProperty('MANDOR_SUPABASE_KEY') || '').trim();
  if (!key) return { ok: false, reason: 'no_key', spk: [], kasbon: [] };
  var url = String(props.getProperty('MANDOR_SUPABASE_URL') || MANDOR_SUPABASE_DEFAULT_URL_).replace(/\/+$/, '');
  var headers = { apikey: key, Authorization: 'Bearer ' + key };
  try {
    var rSpk = botMandorSbFetchAll_(url, '/rest/v1/v_spk?select=id,no_spk,tanggal,lokasi,status,segmen1,segmen2,mandor,nilai_mandor,dibayar,kasbon,sisa_tagihan,tgl_mulai,tgl_selesai,tgl_dibayar&order=id.desc', headers);
    if (!rSpk.ok) return { ok: false, error: rSpk.error, spk: [], kasbon: [] };
    var spk = rSpk.rows, baMap = {}, warnings = [];
    try {
      var rBa = botMandorSbFetchAll_(url, '/rest/v1/spk?select=id,ba_dibuat,ba_keterangan&order=id.desc', headers);
      if (rBa.ok) {
        rBa.rows.forEach(function (x) { baMap[x.id] = x; });
      } else {
        warnings.push('spk:' + rBa.error);
        console.error('Supabase spk gagal: ' + rBa.error);
      }
    } catch (e2) {
      warnings.push('spk:' + String(e2 && e2.message || e2));
      console.error('Supabase spk error: ' + e2);
    }
    var baLoaded = !warnings.length;
    spk.forEach(function (s) {
      var b = baMap[s.id];
      s.ba_dibuat = b ? !!b.ba_dibuat : (baLoaded ? false : null);
      s.ba_keterangan = b && b.ba_keterangan ? String(b.ba_keterangan) : '';
    });
    var kasbon = [];
    try {
      var rKb = botMandorSbFetchAll_(url, '/rest/v1/v_kasbon_mandor?select=mandor,kasbon_diberi,kasbon_dipotong,saldo_kasbon&order=mandor.asc', headers);
      if (rKb.ok) kasbon = rKb.rows;
      else {
        warnings.push('kasbon:' + rKb.error);
        console.error('Supabase v_kasbon_mandor gagal: ' + rKb.error);
      }
    } catch (e3) {
      warnings.push('kasbon:' + String(e3 && e3.message || e3));
      console.error('Supabase v_kasbon_mandor error: ' + e3);
    }
    return { ok: true, spk: spk, kasbon: kasbon, warnings: warnings };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e), spk: [], kasbon: [] };
  }
}

// Migrasi satu kali (19 Nov) sudah selesai; dijadikan no-op agar cek kesehatan & baca BA PEKERJAAN 100% read-only.
function botBersihkanSungaiKupangBa100_() { return 0; }

// Hapus baris BA PEKERJAAN lewat perintah pemilik: tagihan hapus <id_ba | nama site> [progres%]
function botTagihanHapusBa_(arg) {
  var qRaw = String(arg || '').trim();
  if (!qRaw) return 'Format: ' + waKode_('tagihan hapus <ID BA atau nama site> [progres%]') + '\nContoh: ' + waKode_('tagihan hapus sungai kupang 100');
  var confirmAll = /\bkonfirmasi\s*$/i.test(qRaw);
  var q = confirmAll ? qRaw.replace(/\s+\bkonfirmasi\s*$/i, '').trim() : qRaw;
  if (!q) return 'Format: ' + waKode_('tagihan hapus <ID BA atau nama site> [progres%]');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var ss = SpreadsheetApp.openById(CONFIG.SARAN_SPREADSHEET_ID);
    var sh = ss.getSheetByName('BA PEKERJAAN');
    if (!sh || sh.getLastRow() < 5) return 'Sheet BA PEKERJAAN masih kosong.';
    var colN = Math.min(sh.getLastColumn(), 15);
    var vals = sh.getRange(5, 1, sh.getLastRow() - 4, colN).getValues();
    var mPct = q.match(/(?:^|\s)(\d{1,3})%\s*$/);
    var mNum = !mPct ? q.match(/(?:^|\s)([1-9]\d?|100)\s*$/) : null;
    var wantProg = null, qKata = q;
    if (mPct && Number(mPct[1]) <= 100) {
      wantProg = Number(mPct[1]);
      qKata = q.slice(0, mPct.index).trim();
    } else if (mNum) {
      var beforeNum = q.slice(0, mNum.index).trim();
      var prevWord = (beforeNum.match(/(\S+)\s*$/) || [])[1] || '';
      if (beforeNum && !/^(rt|rw|no|fdt|fat|olt|emr|line|blok|paket|cluster|site|bap|tahap|hp)$/i.test(prevWord)) {
        wantProg = Number(mNum[1]);
        qKata = beforeNum;
      }
    }
    function cariBaris(kataList, filterProg) {
      var out = [];
      for (var i = vals.length - 1; i >= 0; i--) {
        var r = vals[i], id = String(r[0] || '').trim(), site = siteName_(r[2]), sow = normSow_(r[3]) || String(r[3] || '').trim() || 'Cluster';
        if (!id && !site) continue;
        var pRaw = r[6];
        var prog = typeof pRaw === 'number'
          ? (pRaw > 0 && pRaw <= 1 ? Math.round(pRaw * 100) : Math.round(pRaw))
          : Math.round(Number(String(pRaw || '').replace(/[^0-9.]/g, '')) || 0);
        if (filterProg !== null && prog !== filterProg) continue;
        var gab = (id + ' ' + site + ' ' + sow + ' ' + String(r[4] || '') + ' ' + String(r[7] || '')).toLowerCase();
        if (kataList.every(function (w) { return gab.indexOf(w) >= 0; })) {
          out.push({ row: i + 5, id: id, site: site, sow: sow, jenis: String(r[4] || '').trim(), prog: prog, mandor: String(r[7] || '').trim(), raw: r });
        }
      }
      return out;
    }
    var kata = qKata.toLowerCase().split(/\s+/).filter(Boolean);
    var matches = kata.length ? cariBaris(kata, wantProg) : (wantProg !== null ? cariBaris([], wantProg) : []);
    if (!matches.length && mNum && wantProg !== null) {
      wantProg = null;
      matches = cariBaris(q.toLowerCase().split(/\s+/).filter(Boolean), null);
    }
    if (!matches.length) return 'Tidak ditemukan baris BA PEKERJAAN yang cocok dengan "' + q + '".';
    var isExactId = /^bap-\d{6}-\d{6}/i.test(q);
    if (/^bap-/i.test(q)) {
      var exactId = matches.filter(function (x) { return x.id.toLowerCase() === q.toLowerCase(); });
      if (exactId.length) matches = exactId;
    }
    if ((matches.length > 1 || !isExactId) && !confirmAll) {
      return ['Ada *' + matches.length + ' baris BA PEKERJAAN* yang cocok, pastikan lalu tambahkan ' + waKode_('konfirmasi') + ':'].concat(matches.map(function (x) {
        return '- ' + waKode_('tagihan hapus ' + (x.id || (x.site.toLowerCase() + ' ' + x.prog)) + ' konfirmasi') + ' → ' + x.site + ' (' + x.sow + (x.jenis ? ' · ' + x.jenis : '') + ') *' + x.prog + '%* · ' + x.mandor;
      })).concat(['> Hapus yang cocok di atas: ' + waKode_('tagihan hapus ' + q + ' konfirmasi')]).join('\n');
    }
    // Arsipkan ke spreadsheet LOG ARSIP sebelum menghapus baris agar selalu bisa dipulihkan.
    try {
      var arSs = SpreadsheetApp.openById(LOG_ARSIP_SS_ID), ar = arSs.getSheetByName('BA PEKERJAAN ARSIP');
      if (!ar) {
        var hdr = sh.getRange(4, 1, 1, colN).getValues()[0];
        ar = arSs.insertSheet('BA PEKERJAAN ARSIP');
        ar.getRange(1, 1, 1, colN + 2).setValues([['Dihapus Pada', 'Sumber'].concat(hdr)]).setFontWeight('bold');
        ar.setFrozenRows(1);
      }
      matches.forEach(function (x) { ar.appendRow([new Date(), 'Bot WA (tagihan hapus)'].concat(x.raw)); });
    } catch (ae) { console.error('Arsip BA PEKERJAAN: ' + ae); }
    var props = PropertiesService.getScriptProperties();
    var seen = Number(props.getProperty('BOT_BAP_LAST') || 0), dec = 0;
    matches.forEach(function (x) {
      sh.deleteRow(x.row);
      if (seen && x.row <= seen) dec++;
    });
    if (seen && dec) props.setProperty('BOT_BAP_LAST', String(Math.max(4, seen - dec)));
    logWaspangDirect_('Bot WA', 'Owner', 'Admin', 'Hapus BA Pekerjaan', matches.map(function (x) { return (x.id || x.site) + ' (' + x.prog + '%)'; }).join('; '));
    return '🗑️ Dihapus dari sheet *BA PEKERJAAN* (salinan tersimpan di LOG ARSIP):\n' + matches.map(function (x) {
      return '- ' + (x.id ? x.id + ' · ' : '') + x.site + ' (' + x.sow + (x.jenis ? ' · ' + x.jenis : '') + ') *' + x.prog + '%* · ' + x.mandor;
    }).join('\n');
  } finally {
    lock.releaseLock();
  }
}

// Baca sheet BA PEKERJAAN dari spreadsheet "RPM BMI - BA Pekerjaan" (CONFIG.SARAN_SPREADSHEET_ID).
function botBaPekerjaanRows_() {
  var out = { rows: [], bySite: {}, byMandor: {} };
  try {
    var ss = SpreadsheetApp.openById(CONFIG.SARAN_SPREADSHEET_ID);
    botBersihkanSungaiKupangBa100_(ss);
    var sh = ss.getSheetByName('BA PEKERJAAN');
    if (!sh || sh.getLastRow() < 5) return out;
    var vals = sh.getRange(5, 1, sh.getLastRow() - 4, Math.min(sh.getLastColumn(), 15)).getValues();
    vals.forEach(function (r) {
      var id = String(r[0] || '').trim(), site = siteName_(r[2]);
      if (!id && !site) return;
      var tgl = botTglBa_(r[1]);
      var sow = normSow_(r[3]) || String(r[3] || '').trim() || 'Cluster';
      var jenis = String(r[4] || '').trim() || 'Instalasi';
      var jenisKey = jenis.toLowerCase();
      var judul = String(r[5] || '').trim();
      var pRaw = r[6];
      var prog = typeof pRaw === 'number'
        ? (pRaw > 0 && pRaw <= 1 ? Math.round(pRaw * 100) : Math.round(pRaw))
        : Math.round(Number(String(pRaw || '').replace(/[^0-9.]/g, '')) || 0);
      var mandor = String(r[7] || '').trim().replace(/\s+/g, ' ') || '-';
      var item = { id: id, tgl: tgl, site: site, sow: sow, jenis: jenis, judul: judul, prog: prog, mandor: mandor };
      out.rows.push(item);
      var sk = site.toLowerCase() + '|' + sow;
      var sObj = out.bySite[sk] || (out.bySite[sk] = { name: site, sow: sow, maxProg: 0, minProg: 100, lastTgl: '', lastId: '', mandor: mandor, count: 0, byJenis: {}, items: [] });
      sObj.count++;
      sObj.items.push(item);
      if (prog >= sObj.maxProg) sObj.maxProg = prog;
      if (tgl >= sObj.lastTgl) { sObj.lastTgl = tgl; sObj.lastId = id; if (mandor && mandor !== '-') sObj.mandor = mandor; }
      var jObj = sObj.byJenis[jenisKey] || (sObj.byJenis[jenisKey] = { jenis: jenis, maxProg: 0, lastTgl: '', lastId: '', mandor: mandor, count: 0, items: [] });
      jObj.count++;
      jObj.items.push(item);
      if (prog >= jObj.maxProg) jObj.maxProg = prog;
      if (tgl >= jObj.lastTgl) { jObj.lastTgl = tgl; jObj.lastId = id; if (mandor && mandor !== '-') jObj.mandor = mandor; }
      if (mandor && mandor !== '-') {
        var mKey = mandor.toLowerCase();
        var mObj = out.byMandor[mKey] || (out.byMandor[mKey] = { mandor: mandor, sites: {}, count: 0, lastTgl: '' });
        if (mObj.mandor === mObj.mandor.toUpperCase() && mandor !== mandor.toUpperCase()) mObj.mandor = mandor;
        mObj.count++;
        if (tgl > mObj.lastTgl) mObj.lastTgl = tgl;
        var msKey = sk + '|' + jenisKey;
        var ms = mObj.sites[msKey] || (mObj.sites[msKey] = { name: site, sow: sow, jenis: jenis, maxProg: 0, lastTgl: '', count: 0 });
        ms.count++;
        if (prog > ms.maxProg) ms.maxProg = prog;
        if (tgl > ms.lastTgl) ms.lastTgl = tgl;
      }
    });
    Object.keys(out.bySite).forEach(function (sk) {
      var sObj = out.bySite[sk], jKeys = Object.keys(sObj.byJenis);
      if (!jKeys.length) { sObj.minProg = sObj.maxProg; return; }
      var minP = 100;
      jKeys.forEach(function (jk) { if (sObj.byJenis[jk].maxProg < minP) minP = sObj.byJenis[jk].maxProg; });
      sObj.minProg = minP;
    });
  } catch (e) { console.error('botBaPekerjaanRows_: ' + e); }
  return out;
}

// Peta progres fisik lapangan (MASTER BOQ CLUSTER + DAILY REPORT EMR, memakai clusterTotals_()), status DATA BASE, dan mandor dari BA TRANSAKSI.
function botFieldProgressMap_(onlyName, onlySow) {
  var map = {};
  var onlyCk = onlyName ? totalsClusterKey_(onlyName) : '';
  var onlySw = onlySow ? (normSow_(onlySow) || String(onlySow || '').trim() || 'Cluster') : '';
  function entry(name, sow) {
    sow = normSow_(sow) || String(sow || '').trim() || 'Cluster';
    var nm = siteName_(name);
    var k = nm.toLowerCase() + '|' + sow;
    return map[k] || (map[k] = { key: k, name: nm, sow: sow, pct: 0, planItems: 0, hasReport: false, lastReport: '', pic: '', impl: '', atp: '', opname: '', closing: '', mandorBa: '', lastBaMat: '' });
  }
  try {
    var db = botDb_();
    if (db.ok) db.rows.forEach(function (x) {
      var sw = normSow_(x.sow) || String(x.sow || '').trim() || 'Cluster';
      if (onlyCk && (totalsClusterKey_(x.name) !== onlyCk || (onlySw && sw !== onlySw))) return;
      var e = entry(x.name, sw);
      e.impl = botDbTeks_(botDbV_(db, x, 'implementation status'));
      e.atp = botDbTeks_(botDbV_(db, x, 'atp status'));
      e.opname = botDbTeks_(botDbV_(db, x, 'opname'));
      e.closing = botDbTeks_(botDbV_(db, x, 'ba closing'));
    });
  } catch (e) {}
  try {
    var ba = botBaRows_();
    if (ba) {
      var c = ba.c;
      ba.rows.forEach(function (r) {
        var nm = String(r[c.n] || '').trim(), sw = normSow_(r[c.s]) || String(r[c.s] || '').trim() || 'Cluster';
        if (!nm) return;
        if (onlyCk && (totalsClusterKey_(nm) !== onlyCk || (onlySw && sw !== onlySw))) return;
        var e = entry(nm, sw), m = String(r[c.m] || '').trim().replace(/\s+/g, ' '), t = botTglBa_(r[c.t]);
        if (m && m !== '-' && t >= e.lastBaMat) { e.mandorBa = m; e.lastBaMat = t; }
      });
    }
  } catch (e) {}
  try {
    var bsh = boqSheet_(), bh = sheetHeader_(bsh), bdata = boqData_(bsh, bh), bmats = materialCols_(bh);
    var dsh = dailySheet_(), dh = sheetHeader_(dsh), last = dsh.getLastRow();
    var cN = dh.idx['cluster name'], cS = dh.idx['sow'], cD = dh.idx['tanggal'] !== undefined ? dh.idx['tanggal'] : dh.idx['date'], cP = dh.idx['pic'];
    var dailyByCk = {};
    if (onlyCk) {
      var singleRows = clusterRows_(dsh, dh, onlyName, onlySw);
      singleRows.forEach(function (r) {
        var nm = siteName_(r[cN]), sw = (cS === undefined ? '' : normSow_(r[cS])) || sowFromId_(r[cN]) || onlySw || 'Cluster';
        if (!nm) return;
        var e = entry(nm, sw), pName = cP !== undefined ? String(r[cP] || '').trim() : '';
        e.hasReport = true;
        if (cD !== undefined && r[cD]) {
          var dk = botTglBa_(r[cD]);
          if (dk >= e.lastReport) { e.lastReport = dk; if (pName) e.pic = pName; }
        } else if (pName) {
          e.pic = pName;
        }
      });
    } else if (last >= 2 && cN !== undefined) {
      dsh.getRange(2, 1, last - 1, dh.width).getValues().forEach(function (r) {
        var ck = totalsClusterKey_(r[cN]);
        if (!ck) return;
        (dailyByCk[ck] = dailyByCk[ck] || []).push(r);
        var nm = siteName_(r[cN]), sw = (cS === undefined ? '' : normSow_(r[cS])) || sowFromId_(r[cN]) || 'Cluster';
        if (!nm) return;
        var e = entry(nm, sw), pName = cP !== undefined ? String(r[cP] || '').trim() : '';
        e.hasReport = true;
        if (cD !== undefined && r[cD]) {
          var dk = botTglBa_(r[cD]);
          if (dk >= e.lastReport) { e.lastReport = dk; if (pName) e.pic = pName; }
        } else if (pName) {
          e.pic = pName;
        }
      });
    }
    var bN = bh.idx['cluster name'], bS = bh.idx['sow'];
    bdata.forEach(function (row) {
      var nm = siteName_(row[bN]), sw = normSow_(row[bS]) || 'Cluster';
      if (!nm) return;
      if (onlyCk && (totalsClusterKey_(nm) !== onlyCk || (onlySw && sw !== onlySw))) return;
      var e = entry(nm, sw);
      if (!onlyCk) {
        var ck = totalsClusterKey_(nm), want = normSow_(sw) || sowFromId_(nm), memoKey = ck + '|' + (want || '*');
        if (!wsDailyRowsMemo_[memoKey]) {
          wsDailyRowsMemo_[memoKey] = (dailyByCk[ck] || []).filter(function (r) {
            var rowSow = (cS === undefined ? '' : normSow_(r[cS])) || sowFromId_(r[cN]);
            return !want || !rowSow || rowSow === want;
          });
        }
      }
      var pObj = planFromRow_(bh, row);
      var ct = clusterTotals_(dsh, nm, pObj && pObj.items ? pObj.items.map(function (x) { return x.key; }) : [], sw, pObj || { skipPlan: true });
      if (ct.found) e.hasReport = true;
      var t = sumByMaterial_(ct.totals), sumR = 0, cnt = 0;
      bmats.forEach(function (m) {
        if (/^(digging|casting) pole$/i.test(m.col)) return;
        var p = cellNumber_(row[m.idx]);
        if (p > 0) { cnt++; sumR += Math.min(1, Math.max(0, (t[m.col] || 0) / p)); }
      });
      e.planItems = cnt;
      if (cnt > 0) e.pct = Math.round(sumR / cnt * 100);
    });
  } catch (e) { console.error('botFieldProgressMap_: ' + e); }
  return map;
}

// Notifikasi real-time ke pribadi pemilik (WA_OWNER) saat Daily Report Waspang membuat progres site mencapai tahap BA 50% / 100%.
function botCekTagihanSaatDaily_(name, sow, pic, now) {
  var ownerJid = botOwnerJid_();
  if (!ownerJid || !name) return;
  var nm = siteName_(name), sw = normSow_(sow) || 'Cluster', sk = nm.toLowerCase() + '|' + sw;
  var fp = botFieldProgressMap_(nm, sw), e = fp[sk];
  if (!e || /^drop$/i.test(e.impl)) return;
  var bap = botBaPekerjaanRows_(), b = bap.bySite[sk], curBa = b ? b.minProg : 0;
  if (curBa >= 100) return;
  var isRfs = /^rfs$/i.test(e.impl) || e.pct >= 95;
  var tahap = isRfs ? 100 : (e.pct >= 50 && curBa === 0 ? 50 : 0);
  if (!tahap) return;
  var cache = CacheService.getScriptCache(), cKey = 'bap_rt_' + sk + '_' + tahap;
  if (cache.get(cKey)) return;
  cache.put(cKey, '1', 21600);
  var mandor = (b && b.mandor !== '-' ? b.mandor : '') || e.mandorBa || '-';
  var stBa = b ? ('BA Pekerjaan baru *' + curBa + '%* (' + botTglPendek_(b.lastTgl) + ')') : '*Belum ada BA Pekerjaan*';
  var msg = waText_([
    '🔔 *iRIS · Pengingat BA Pekerjaan untuk Bos*',
    '- Site: *' + name + '* (' + sw + ')',
    '- Mandor: *' + mandor + '*',
    '- Progres lapangan: *' + e.pct + '%*' + (/^rfs$/i.test(e.impl) ? ' (*RFS*)' : ''),
    '- Status BA Pekerjaan: ' + stBa,
    '',
    '👉 Progres sudah mencapai tahap *' + tahap + '%*, silakan siapkan BA Pekerjaan / tagihan mandor ya, *Bos* (' + waKode_('tagihan ' + name.toLowerCase().split(/\s+/).slice(0, 2).join(' ')) + ').'
  ].join('\n'));
  PropertiesService.getScriptProperties().setProperty(WAQ_PREFIX_ + (now + 2) + '_baprt', JSON.stringify({
    t: now + 2, n: 0, last: 0, files: [], mentions: [], to: ownerJid, text: msg
  }));
}

// Notifikasi real-time ke pribadi pemilik (WA_OWNER) saat ada BA Pekerjaan RPM baru diterbitkan di sheet BA PEKERJAAN.
function botBaPekerjaanBaru_() {
  var cache = CacheService.getScriptCache();
  if (cache.get('bot_bap_cek')) return;
  cache.put('bot_bap_cek', '1', 60);
  var ownerJid = botOwnerJid_();
  if (!ownerJid) return;
  var props = PropertiesService.getScriptProperties();
  var ss = SpreadsheetApp.openById(CONFIG.SARAN_SPREADSHEET_ID);
  botBersihkanSungaiKupangBa100_(ss);
  var sh = ss.getSheetByName('BA PEKERJAAN');
  if (!sh) return;
  var last = sh.getLastRow();
  if (last < 5) { props.setProperty('BOT_BAP_LAST', ''); return; }
  var rawSeen = String(props.getProperty('BOT_BAP_LAST') || '').trim();
  var allRows = sh.getRange(5, 1, last - 4, Math.min(sh.getLastColumn(), 15)).getValues();
  var validRows = allRows.filter(function (r) { return String(r[0] || '').trim(); });
  if (!validRows.length) return;
  var latestId = String(validRows[validRows.length - 1][0]).trim();
  // Kompatibel dengan format lama (nomor baris) maupun format baru (ID BA terakhir, tahan terhadap penghapusan baris BA lama).
  if (!rawSeen) { props.setProperty('BOT_BAP_LAST', latestId); return; }
  var rows = [];
  if (/^\d+$/.test(rawSeen)) {
    var oldRow = Number(rawSeen);
    rows = last > oldRow ? allRows.slice(Math.max(0, oldRow - 4)) : [];
  } else {
    var idxSeen = -1;
    for (var k = validRows.length - 1; k >= 0; k--) {
      if (String(validRows[k][0]).trim() === rawSeen) { idxSeen = k; break; }
    }
    if (idxSeen >= 0) rows = validRows.slice(idxSeen + 1);
    else rows = validRows.filter(function (r) { return String(r[0]).trim() > rawSeen; });
  }
  if (!rows.length) {
    if (rawSeen !== latestId) props.setProperty('BOT_BAP_LAST', latestId);
    return;
  }
  rows = rows.slice(-10);
  props.setProperty('BOT_BAP_LAST', latestId);
  rows.forEach(function (r, i) {
    var id = String(r[0] || '').trim(), site = siteName_(r[2]);
    if (!id && !site) return;
    var sow = normSow_(r[3]) || String(r[3] || '').trim() || 'Cluster';
    var jenis = String(r[4] || '').trim() || 'Instalasi';
    var pRaw = r[6];
    var prog = typeof pRaw === 'number'
      ? (pRaw > 0 && pRaw <= 1 ? Math.round(pRaw * 100) : Math.round(pRaw))
      : Math.round(Number(String(pRaw || '').replace(/[^0-9.]/g, '')) || 0);
    var mandor = String(r[7] || '').trim() || '-';
    var fid = String(r[14] || '').trim(), fname = String(r[12] || (id + '.pdf')).trim();
    var text = waText_([
      '📄 *Info untuk Bos · BA Pekerjaan Mandor Baru Terbit*',
      '- ID BA: ' + waKode_(id || '-'),
      '- Site: *' + site + '* (' + sow + ') · ' + jenis,
      '- Mandor: *' + mandor + '* · Status BA: *' + prog + '%*',
      '',
      prog >= 100
        ? '✅ Status BA Pekerjaan sudah *100%* ya, *Bos* (siap proses tagihan akhir/pelunasan dan otomatis dikeluarkan dari daftar pengingat tagihan).'
        : '⏳ Status BA Pekerjaan masih bertahap (*' + prog + '%*), tetap saya pantau di pengingat tagihan untuk *Bos* sampai mencapai 100%.'
    ].join('\n'));
    var t = Date.now() + 10 + i;
    props.setProperty(WAQ_PREFIX_ + t + '_bapnew', JSON.stringify({
      t: t, n: 0, last: 0, files: fid ? [{ id: fid, name: fname }] : [], mentions: [], to: ownerJid, text: text
    }));
  });
}

// Pengingat & cek Tagihan Mandor + BA Pekerjaan RPM + Progres Lapangan + Supabase Database-mandor.
// Site yang BA Pekerjaan-nya sudah 100% TIDAK dimasukkan lagi ke pengingat (kecuali "tagihan semua").
function botTagihanMandor_(arg, isScheduled) {
  var rawArg = String(arg || '').trim();
  if (!isScheduled && /^hapus\b/i.test(rawArg)) {
    return botTagihanHapusBa_(rawArg.replace(/^hapus\s*/i, ''));
  }
  var tampilSemua = !isScheduled && /\b(semua|100|selesai)\b/i.test(rawArg);
  var cleanArg = rawArg.replace(/\b(semua|100|selesai)\b/gi, '').replace(/\s+/g, ' ').trim();
  var now = Date.now(), todayHari = botHari_(botWita_(now, 'yyyyMMdd'));
  var bap = botBaPekerjaanRows_(), fp = botFieldProgressMap_(), sb = botMandorSupabase_();
  var km = botKotaMap_(), pf = botPisahFilter_(cleanArg, km), kata = pf.kata;
  function cocokFilter(name, sow, mandor, jenis) {
    if (!botSiteLolos_(name, sow, pf.f, km)) return false;
    if (!kata.length) return true;
    var gab = (String(name || '') + ' ' + String(sow || '') + ' ' + String(mandor || '') + ' ' + String(jenis || '')).toLowerCase();
    return kata.every(function (w) { return gab.indexOf(w) >= 0; });
  }

  // Petakan SPK Supabase ke site + SOW + Jenis Pekerjaan (segmen2: Civil/Electrical), untuk melengkapi mandor & status bayar.
  var spkBySite = {}, spkListBySite = {};
  if (sb.ok) {
    sb.spk.forEach(function (s) {
      if (s.status === 'BATAL') return;
      var lk = siteName_(s.lokasi).toLowerCase(), sw = normSow_(s.segmen1) || sowFromId_(s.lokasi) || 'Cluster';
      var jKey = String(s.segmen2 || '').trim().toLowerCase(), sk = lk + '|' + sw;
      (spkListBySite[sk] = spkListBySite[sk] || []).push(s);
      if (jKey && !spkBySite[sk + '|' + jKey]) spkBySite[sk + '|' + jKey] = s;
      if (!spkBySite[sk]) spkBySite[sk] = s;
      if (!spkBySite[lk]) spkBySite[lk] = s;
    });
  }
  function findSpk(name, sow, jenis) {
    var lk = siteName_(name).toLowerCase(), sw = normSow_(sow) || 'Cluster', jKey = String(jenis || '').trim().toLowerCase();
    return (jKey && spkBySite[lk + '|' + sw + '|' + jKey]) || spkBySite[lk + '|' + sw] || spkBySite[lk] || null;
  }

  // 1. Pekerjaan lapangan sudah jalan (>=50%) atau RFS, tapi BA Pekerjaan RPM belum dibuat / belum 100% (dipisah per Civil vs Electrical bila ada).
  var belum100Rfs = [], belum50Ongoing = [];
  Object.keys(fp).sort().forEach(function (k) {
    var e = fp[k], b = bap.bySite[k], spks = spkListBySite[k] || [];
    if (/^drop$/i.test(e.impl)) return;
    var isRfs = /^rfs$/i.test(e.impl) || e.pct >= 95;
    var jSet = {}, jKeys = [];
    if (b && b.byJenis) Object.keys(b.byJenis).forEach(function (jk) { if (!jSet[jk]) { jSet[jk] = true; jKeys.push(jk); } });
    spks.forEach(function (s) {
      var jk = String(s.segmen2 || '').trim().toLowerCase();
      if (jk && !jSet[jk]) { jSet[jk] = true; jKeys.push(jk); }
    });
    if (!jKeys.length) {
      var sp0 = findSpk(e.name, e.sow, '');
      var m0 = (b && b.mandor !== '-' ? b.mandor : '') || e.mandorBa || (sp0 && sp0.mandor) || '';
      if (!cocokFilter(e.name, e.sow, m0, '')) return;
      var mLbl0 = m0 ? ' · Mandor: *' + m0 + '*' : '';
      if (isRfs) belum100Rfs.push('- ' + e.name + ' (' + e.sow + ')' + mLbl0 + ' → *Belum ada BA Pekerjaan*');
      else if (e.pct >= 50 && (e.hasReport || e.mandorBa || sp0)) belum50Ongoing.push('- ' + e.name + ' (' + e.sow + ')' + mLbl0 + ' → *Belum ada BA Pekerjaan 50%*');
      return;
    }
    jKeys.forEach(function (jk) {
      var bj = b && b.byJenis ? b.byJenis[jk] : null;
      var curBa = bj ? bj.maxProg : 0;
      if (curBa >= 100) return;   // sudah BA 100% untuk jenis pekerjaan ini
      var sp = findSpk(e.name, e.sow, jk);
      var mandor = (bj && bj.mandor !== '-' ? bj.mandor : '') || (b && b.mandor !== '-' ? b.mandor : '') || e.mandorBa || (sp && sp.mandor) || '';
      var jLbl = (bj && bj.jenis) || (sp && sp.segmen2) || jk;
      if (!cocokFilter(e.name, e.sow, mandor, jLbl)) return;
      var showJenis = jKeys.length > 1 || (jLbl && !/^instalasi$/i.test(jLbl));
      var siteLbl = e.name + ' (' + e.sow + (showJenis ? ' · ' + jLbl : '') + ')';
      var mLabel = mandor ? ' · Mandor: *' + mandor + '*' : '';
      if (isRfs) {
        var stBa = bj ? ('BA baru *' + curBa + '%* (' + botTglPendek_(bj.lastTgl) + ')') : '*Belum ada BA Pekerjaan*';
        belum100Rfs.push('- ' + siteLbl + mLabel + ' → ' + stBa);
      } else if (e.pct >= 50 && curBa === 0 && (e.hasReport || e.mandorBa || sp)) {
        belum50Ongoing.push('- ' + siteLbl + mLabel + ' → *Belum ada BA Pekerjaan 50%*');
      }
    });
  });

  // 2. BA Pekerjaan yang masih bertahap (< 100%) per Mandor (yang sudah 100% tidak dimasukkan ke pengingat).
  var mandorLines = [], totalAktif = 0;
  Object.keys(bap.byMandor).sort().forEach(function (mKey) {
    var mo = bap.byMandor[mKey], mName = mo.mandor, sks = Object.keys(mo.sites).filter(function (k) {
      var s = mo.sites[k];
      if (!tampilSemua && s.maxProg >= 100) return false;
      return cocokFilter(s.name, s.sow, mName, s.jenis);
    });
    if (!sks.length) return;
    sks.sort(function (a, b) { return mo.sites[b].lastTgl < mo.sites[a].lastTgl ? -1 : 1; });
    var rincian = sks.map(function (k) {
      var s = mo.sites[k], sp = findSpk(s.name, s.sow, s.jenis);
      totalAktif++;
      var hr = s.lastTgl ? (todayHari - botHari_(s.lastTgl.replace(/-/g, ''))) : 0;
      var jLbl = s.jenis && !/^instalasi$/i.test(s.jenis) ? (' · ' + s.jenis) : '';
      var infoSpk = sp ? (' · SPK ' + sp.status + (Number(sp.sisa_tagihan) > 0 ? ' (sisa Rp' + botNum_(Math.round(Number(sp.sisa_tagihan))) + ')' : ' (Lunas)')) : '';
      return '  • ' + s.name + ' (' + s.sow + jLbl + '): BA *' + s.maxProg + '%* (' + botTglPendek_(s.lastTgl) + (hr > 0 ? ', ' + hr + ' hr lalu' : '') + ')' + infoSpk;
    });
    mandorLines.push('👷 *' + mName + '* (' + sks.length + ' item)\n' + botDaftar_(rincian, 12).join('\n'));
  });

  // 3. Data SPK, Termin & Kasbon dari Supabase Database-mandor (bila terhubung; lewati yang BA sudah 100%, centang BA SPK, & lunas).
  var spkTagihan = [], kasbonAktif = [];
  if (sb.ok) {
    sb.spk.forEach(function (s) {
      if (s.status === 'BATAL' || s.status === 'DRAFT') return;
      if (!cocokFilter(s.lokasi, s.segmen1, s.mandor, s.segmen2)) return;
      var sisa = Math.round(Number(s.sisa_tagihan) || 0), nilai = Math.round(Number(s.nilai_mandor) || 0), byr = Math.round(Number(s.dibayar) || 0);
      var lk = siteName_(s.lokasi).toLowerCase(), sw = normSow_(s.segmen1) || sowFromId_(s.lokasi) || 'Cluster';
      var jKey = String(s.segmen2 || '').trim().toLowerCase();
      var bSite = bap.bySite[lk + '|' + sw];
      var bj = bSite ? (jKey ? (bSite.byJenis && bSite.byJenis[jKey] ? bSite.byJenis[jKey] : null) : bSite) : null;
      var bProg = bj ? bj.maxProg : 0;
      if (!tampilSemua && bj && bProg >= 100 && sisa <= 0 && s.ba_dibuat !== false) return;
      if (tampilSemua || sisa > 0 || s.ba_dibuat === false || (bj && bProg < 100)) {
        var baInfo = bj ? ('BA RPM *' + bProg + '%*') : (s.ba_dibuat ? 'BA SPK ✓' : (s.ba_dibuat === null ? 'Status BA SPK tak terbaca' : 'Belum ada BA RPM'));
        var spkMeta = [s.no_spk, s.segmen2, s.status].filter(Boolean).join(', ');
        spkTagihan.push('- *' + s.mandor + '* · ' + s.lokasi + ' (' + spkMeta + '): ' + baInfo +
          (s.ba_dibuat === false && bj ? ' ⚠️ _belum centang BA di SPK_' : '') +
          ' · Nilai Rp' + botNum_(nilai) + ' · Dibayar Rp' + botNum_(byr) + ' · *Sisa Rp' + botNum_(sisa) + '*');
      }
    });
    sb.kasbon.forEach(function (k) {
      var saldo = Math.round(Number(k.saldo_kasbon) || 0);
      if (saldo <= 0) return;
      if (kata.length && !kata.every(function (w) { return String(k.mandor || '').toLowerCase().indexOf(w) >= 0; })) return;
      kasbonAktif.push('- *' + k.mandor + '*: Saldo kasbon *Rp' + botNum_(saldo) + '* (diberi Rp' + botNum_(Math.round(Number(k.kasbon_diberi) || 0)) + ', dipotong Rp' + botNum_(Math.round(Number(k.kasbon_dipotong) || 0)) + ')');
    });
  }

  var head = ['📋 *PENGINGAT TAGIHAN & BA PEKERJAAN MANDOR* · ' + botWita_(now, 'dd/MM/yyyy') + botFilterLabel_(pf.f),
    'Siap *Bos*, berikut pantauan status BA Pekerjaan mandor:', BOT_GARIS_];
  var body = [];

  if (belum100Rfs.length || belum50Ongoing.length) {
    body.push('🚨 *Perlu Dibuat / Di-update BA Pekerjaan RPM* (' + (belum100Rfs.length + belum50Ongoing.length) + ' item)');
    if (belum100Rfs.length) {
      body.push('_Sudah RFS / Fisik >=95% tapi BA belum 100%:_');
      body = body.concat(botDaftar_(belum100Rfs, 15));
    }
    if (belum50Ongoing.length) {
      if (belum100Rfs.length) body.push('');
      body.push('_Progres fisik >=50% tapi belum ada BA Pekerjaan:_');
      body = body.concat(botDaftar_(belum50Ongoing, 12));
    }
  } else {
    body.push('✅ *Progres vs BA Pekerjaan:* Tidak ada site RFS / progres >=50% yang tertinggal BA Pekerjaan-nya.');
  }

  if (mandorLines.length) {
    body.push('', (tampilSemua ? '📂 *Daftar BA Pekerjaan per Mandor*' : '⏳ *BA Pekerjaan Masih Bertahap / Belum 100%*') + ' (' + totalAktif + ' item)');
    body.push(mandorLines.join('\n\n'));
  } else {
    body.push('', '✅ *BA Pekerjaan Bertahap:* Tidak ada BA Pekerjaan yang menggantung di bawah 100%.');
  }

  if (sb.ok) {
    if (spkTagihan.length) {
      body.push('', '💰 *Tagihan SPK Aktif / Belum Lunas (Database Mandor)* (' + spkTagihan.length + ' SPK)');
      body = body.concat(botDaftar_(spkTagihan, 15));
    }
    if (kasbonAktif.length) {
      body.push('', '🧾 *Saldo Kasbon Mandor (Ingat Potong Saat Bayar)*');
      body = body.concat(kasbonAktif);
    }
  } else if (!isScheduled) {
    body.push('', '> 💡 _Sandingkan otomatis dengan SPK, Termin & Kasbon Database-mandor: kirim_ ' + waKode_('mandorkey <service_role_key>') + ' _di chat pribadi ini._');
  }

  body.push('', '> Filter: ' + waKode_('tagihan <mandor/site>') + ' · Lihat termasuk yang 100%: ' + waKode_('tagihan semua') + ' · Hapus baris BA: ' + waKode_('tagihan hapus <site> <progres%>'));
  return head.concat(body).join('\n');
}

// selisih <site> [sow] : material per site = BA bersih (Ambil - Pengembalian) dibanding terpasang (Total Daily Report)
// dan Plan BOQ. Sisa positif = material masih di lapangan / perlu dikembalikan; minus = terpasang melebihi BA.
function botSelisih_(arg) {
  if (!arg) return 'Tulis nama site, mis. ' + waKode_('!selisih jati baru rt 04') + '.';
  var ba = botBaRows_(), km = botKotaMap_(), p = botPisahFilter_(arg, km);
  if (!p.kata.length) return 'Tulis nama site, mis. ' + waKode_('!selisih jati baru rt 04') + '.';
  var semua = getSites_(), hit = semua.status === 'success' ? botPilihNama_(semua.sites, function (x) { return x.name; }, p.kata) : [];
  hit = hit.filter(function (s) { return !p.f.sow || s.sow === p.f.sow; });
  if (!hit.length) return 'Site "' + p.kata.join(' ') + '" tidak ada di DATA BASE. Cek dengan ' + waKode_('!site ' + p.kata[0]) + '.';
  var names = botNamaUnik_(hit);
  if (names.length > 2) return botTerlaluBanyak_(names, 'selisih', p.kata);
  var keyBa = function (judul) { var k = itemByName_()[String(judul).toLowerCase()]; return k ? materialColumn_(k) : ''; };
  var judulKolom = {};
  MATERIAL_HEADERS_.forEach(function (h) { judulKolom[normHeader_(h)] = h.replace(/\s*\(.*$/, '').trim(); });
  var bsh = boqSheet_(), bh = sheetHeader_(bsh), bdata = boqData_(bsh, bh), bmats = materialCols_(bh), dsh = dailySheet_();
  var gab = { ba: {}, ps: {} };
  var out = hit.map(function (s) {
    var bersih = {};
    if (ba) ba.rows.forEach(function (r) {
      if (String(r[ba.c.n]).trim().toLowerCase() !== s.name.toLowerCase() || (normSow_(r[ba.c.s]) || String(r[ba.c.s] || '').trim()) !== s.sow) return;
      var kembali = String(r[ba.c.j]).trim() === 'Pengembalian';
      for (var c = ba.c.first; c >= 0 && c <= ba.c.last; c++) {
        var v = cellNumber_(r[c]), col = v ? keyBa(ba.head[c]) : '';
        if (col) bersih[col] = (bersih[col] || 0) + (kembali ? -v : v);
      }
    });
    var ri = boqRowIndex_(bdata, bh, s.name, s.sow), plan = {}, pObj = ri >= 0 ? planFromRow_(bh, bdata[ri]) : null;
    if (ri >= 0) bmats.forEach(function (m) { var v = cellNumber_(bdata[ri][m.idx]); if (v) plan[m.col] = v; });
    var ct = clusterTotals_(dsh, s.name, pObj ? pObj.items.map(function (x) { return x.key; }) : [], s.sow, pObj || { skipPlan: true });
    var pasang = sumByMaterial_(ct.totals);
    Object.keys(bersih).forEach(function (k) { gab.ba[k] = (gab.ba[k] || 0) + bersih[k]; });
    Object.keys(pasang).forEach(function (k) { if (pasang[k] > 0) gab.ps[k] = (gab.ps[k] || 0) + pasang[k]; });
    var adaBa = Object.keys(bersih).length > 0;
    var cols = MATERIAL_HEADERS_.map(normHeader_).filter(function (k) { return !/^(digging|casting) pole$/.test(k) && (bersih[k] || pasang[k] > 0); });
    var head = '⚖️ *Selisih material ' + s.name + '* (' + s.sow + ')';
    if (!cols.length) return head + '\nBelum ada BA maupun material terpasang untuk site ini.';
    var lebih = 0, kurang = 0;
    var lines = cols.map(function (k) {
      var b = bersih[k] || 0, t = Math.max(0, pasang[k] || 0), d = b - t;
      if (d > 0) lebih++; if (d < 0) kurang++;
      return '- ' + judulKolom[k] + ': BA ' + botNum_(b) + ' · terpasang ' + botNum_(t) + (plan[k] ? ' / plan ' + botNum_(plan[k]) : '') +
        ' → ' + (d === 0 ? 'pas ✅' : d > 0 ? 'sisa ' + botNum_(d) : 'kurang BA ' + botNum_(-d) + ' ⚠️');
    });
    return [head].concat(adaBa ? [] : ['_Belum ada BA Ambil / Pengembalian dengan nama site ini._']).concat(lines)
      .concat(lebih || kurang ? [] : ['Semua sudah pas.']).join('\n');
  });
  // Site dengan beberapa SOW: BA kadang dicatat di SOW lain dari laporan, jadi tampilkan juga gabungannya.
  if (hit.length > 1 && names.length === 1) {
    var gk = MATERIAL_HEADERS_.map(normHeader_).filter(function (k) { return !/^(digging|casting) pole$/.test(k) && (gab.ba[k] || gab.ps[k]); });
    if (gk.length) out.push(['⚖️ *Gabungan semua SOW* ' + names[0]].concat(gk.map(function (k) {
      var d = (gab.ba[k] || 0) - (gab.ps[k] || 0);
      return '- ' + judulKolom[k] + ': BA ' + botNum_(gab.ba[k] || 0) + ' · terpasang ' + botNum_(gab.ps[k] || 0) + ' → ' + (d === 0 ? 'pas ✅' : d > 0 ? 'sisa ' + botNum_(d) : 'kurang BA ' + botNum_(-d) + ' ⚠️');
    })).join('\n'));
  }
  return out.join('\n\n') + '\n\n> *sisa* = sudah diambil (BA) tapi belum tercatat terpasang: cek lapangan / kembalikan. *kurang BA* = terpasang melebihi BA bersih: cek BA yang belum diinput.';
}

// log [jumlah] [kata] : aktivitas terakhir di LOG HISTORY (+ otomatis cari ke LOG ARSIP bila pakai kata kunci). Khusus admin.
function botLog_(arg) {
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName(CONFIG.LOG_SHEET_NAME);
  var words = String(arg || '').toLowerCase().split(/\s+/).filter(Boolean), n = 15;
  words = words.filter(function (w) { if (/^\d{1,2}$/.test(w)) { n = Math.max(1, Math.min(40, +w)); return false; } return true; });
  var semuaBot = words.indexOf('bot') >= 0;
  var cari = words.filter(function (w) { return w !== 'bot'; });
  var cocok = function (r) {
    var waktu = r[0] instanceof Date ? r[0] : String(r[0] || '').trim();
    if (!waktu || /^(waktu|keterangan|log history)$/i.test(String(waktu))) return false;
    var teks = r.map(function (x) { return String(x || ''); }).join(' ').toLowerCase();
    if (!semuaBot && /perintah bot wa/i.test(String(r[4] || ''))) return false;
    return cari.every(function (w) { return teks.indexOf(w) >= 0; });
  };
  var rows = [];
  if (sh && sh.getLastRow() >= 2) {
    var last = sh.getLastRow(), mulai = Math.max(1, last - 549);
    rows = sh.getRange(mulai, 1, last - mulai + 1, Math.min(sh.getLastColumn(), 6)).getValues().filter(cocok);
  }
  var dariArsip = false;
  if (cari.length && rows.length < n) {
    try {
      var ar = SpreadsheetApp.openById(LOG_ARSIP_SS_ID).getSheetByName(LOG_ARSIP_SH);
      if (ar && ar.getLastRow() >= 2) {
        var arRows = ar.getRange(2, 1, ar.getLastRow() - 1, Math.min(ar.getLastColumn(), 6)).getValues().filter(cocok);
        if (arRows.length) { rows = arRows.concat(rows); dariArsip = true; }
      }
    } catch (e) { console.error('botLog_ arsip: ' + e); }
  }
  if (!rows.length) return 'Tidak ada aktivitas' + (words.length ? ' yang cocok dengan "' + words.join(' ') + '"' : '') + ' di LOG HISTORY' + (cari.length ? ' maupun LOG ARSIP' : '') + '.';
  var akhir = rows.slice(-n).reverse().map(function (r) {
    var w = r[0] instanceof Date ? botWita_(r[0].getTime(), 'dd/MM/yy HH:mm') : String(r[0]).replace(/^(\d{2}) (\w{3}) \d{4} /, '$1 $2 ');
    var det = String(r[5] || '').replace(/\s+/g, ' ').trim();
    return '- ' + w + ' · ' + String(r[2] || '-').trim() + ' (' + String(r[3] || '-').trim() + '): ' + String(r[4] || '').trim() + (det ? ' · ' + (det.length > 110 ? det.slice(0, 107) + '...' : det) : '');
  });
  return ['📜 *Aktivitas portal' + (dariArsip ? ' (+ Arsip)' : ' terakhir') + '* (' + akhir.length + ')' + (words.length ? ' · "' + words.join(' ') + '"' : '')].concat(akhir)
    .concat(['', '> ' + waKode_('log 30') + ' = lebih banyak, ' + waKode_('log <kata>') + ' = cari di LOG & ARSIP, ' + waKode_('log bot') + ' = termasuk perintah bot']).join('\n');
}

// panduan : PDF panduan perintah untuk tim (tanpa perintah admin) dikirim lewat antrean gateway ke chat yang meminta.
// panduan lengkap : PDF dengan perintah admin dan jadwal ke admin, hanya untuk WA_OWNER dan selalu ke chat pribadi admin.
// PDF dibuat sekali dari daftar di bawah lalu disimpan di Drive (BOT_PANDUAN / BOT_PANDUAN_ADMIN); versi baru = BOT_PANDUAN_VERSI_ diganti.
// Script Property opsional BOT_PANDUAN_FILE = ID file PDF di Drive untuk memakai PDF tim buatan sendiri.
var BOT_PANDUAN_VERSI_ = '2026-12-15-1';
// Baris ['#Judul'] = judul kelompok di tabel perintah.
var BOT_PANDUAN_TIM_ = [
  ['#Cek data proyek'],
  ['!stok [material] [gudang]', 'Saldo gudang. Tanpa kata = semua material yang ada saldonya. Kabel ikut rincian haspel utuh + potongan.', '!stok | !stok kabel | !stok tiang batola'],
  ['!progres &lt;site&gt;', 'Total realisasi dibanding Plan BOQ material satu site.', '!progres jati baru rt 04'],
  ['!rekap [kemarin | dd/mm] [sow] [kota]', 'Isi Daily Report hari itu (rekap harian, alias !harian). Tanpa kata = hari ini. Bisa disaring SOW (cluster, subfeeder/sf, mainfeeder/mf, hubfeeder/hf, uplink, fwa) dan/atau kota (kolom KOTA di DATA BASE: banjarmasin/bjm, banjarbaru/bjb, martapura/mtp, barito kuala/batola, hulu sungai tengah/hst, tapin, tanah laut/tala, pontianak/ptk; region: kalsel, kalbar). Tambah <b>sow</b> / <b>kota</b> / <b>kota sow</b> untuk ringkasan.', '!rekap | !rekap kemarin | !rekap 24/10 cluster | !rekap kemarin kota'],
  ['!mingguan [ini | lalu] [sow] [kota]', 'Rekap 7 hari terakhir sampai kemarin; <b>ini</b> = Senin minggu ini s.d. hari ini, <b>lalu</b> = Senin-Minggu minggu lalu. Filter dan ringkasan sama dengan !bulanan.', '!mingguan | !mingguan ini fwa | !mingguan lalu kota sow'],
  ['!bulanan [sow] [kota] [bulan]', 'Rekap bulanan, rincian per site + total. Tanpa bulan = bulan lalu, <b>ini</b> = bulan berjalan, atau 10 / 10/2026 / okt. Tambah <b>sow</b> = per SOW, <b>kota</b> = per kota, <b>kota sow</b> = tiap kota dirinci per SOW.', '!bulanan fwa hulu sungai | !bulanan kota sow | !bulanan cluster martapura ini | !bulanan sow kalbar'],
  ['!site &lt;kata&gt;', 'Cari nama site di DATA BASE. Pakai ini kalau !progres atau !ba tidak menemukan site.', '!site jati baru'],
  ['!ba &lt;site | nomor BA | ID BA&gt; [sow]', 'Detail BA (+ pembuat &amp; link PDF) jika memasukkan Nomor BA / ID BA, atau daftar BA Ambil &amp; Pengembalian satu site + total bersih per material.', '!ba penggalaman | !ba BJM/2612/007 | !ba BA-261208-012838'],
  ['!ok &lt;site&gt; [alasan]', 'Jawab peringatan "Site tanpa laporan" (mis. site berhenti menunggu izin / material). Site tidak diingatkan lagi, juga di daftar Senin, sampai ada Daily Report baru. !ok = daftar, !ok hapus &lt;site&gt; = batalkan. !tunda sama dengan !ok.', '!ok EMR-32739 menunggu izin | !ok | !ok hapus EMR-32739'],
  ['!potongan [kabel] [gudang]', 'Haspel utuh + panjang potongan kabel dari Excel WH terakhir.', '!potongan 24c | !potongan cable 48 batola'],
  ['#Status site'],
  ['!belum', 'Siapa yang sudah dan belum mengirim Daily Report hari ini, beserta site yang dilaporkan. Tidak men-tag siapa pun.', '!belum'],
  ['!foto [site]', 'Foto dokumentasi dari Portal Waspang. Dengan site = jumlah foto per kategori, unggahan terakhir dan folder Drive; tanpa site = site yang mengunggah foto 7 hari terakhir.', '!foto | !foto lawahan'],
  ['!izin [site] [sow] [kota]', 'Perizinan dari DATA BASE. Dengan site = Permit Status dan kelengkapan dokumen donasi; tanpa site = jumlah per Permit Status, site Hold / Reject, dan dokumen terlambat.', '!izin | !izin jati baru rt 04 | !izin fwa'],
  ['!atp [site] [sow] [kota]', 'ATP, RECTI, Opname dan BA Closing dari DATA BASE. Tanpa site = site RFS yang ATP-nya belum, dan ATP selesai tapi Opname / BA Closing belum.', '!atp | !atp penggalaman | !atp cluster'],
  ['!rfs [sow] [kota]', 'Jumlah site per status implementasi (RFS, On Going, Belum mulai, Drop) per SOW, total HP RFS, dan daftar On Going.', '!rfs | !rfs cluster | !rfs fwa tapin'],
  ['!mandor [nama]', 'Mandor / subcont dari BA TRANSAKSI. Tanpa nama = semua mandor, jumlah site dan BA terakhir; dengan nama = site yang dipegang + status implementasi.', '!mandor | !mandor indra'],
  ['!selisih &lt;site&gt; [sow]', 'Per material: BA bersih (Ambil - Pengembalian) dibanding terpasang (Total Daily Report) dan Plan BOQ. <b>sisa</b> = sudah diambil tapi belum tercatat terpasang; <b>kurang BA</b> = terpasang melebihi BA.', '!selisih lawahan | !selisih jati baru rt 04 subfeeder'],
  ['#Daily Report'],
  ['!revisi &lt;site&gt; [dd/mm] [perubahan]', 'Perbaiki Daily Report yang sudah terkirim. Nama site cukup sebagian (mis. lawahan, atau nomor EMR 24498 32739). ' +
    'Bot menampilkan laporan terakhir site itu (atau tanggal itu) dengan item bernomor, lalu balas salah satu (boleh langsung dalam pesan yang sama dengan nama site):<br>' +
    '<b>!revisi 150</b> = laporan satu item: angka Today jadi 150 · <b>!revisi 1=150 2=0</b> = per nomor (0 = buang item) · <b>!revisi cable 24c=150</b> = lewat nama item (item baru = tambah)<br>' +
    '<b>!revisi 2040 jadi 1050</b> = angka lama → baru · <b>!revisi cable 24c</b> = bot menanyakan angka yang benar<br>' +
    '<b>!revisi tanggal 30/10</b> = ganti tanggal laporan · <b>!revisi hapus [alasan]</b> = hapus laporan; laporan yang terkirim dobel ditandai bot, cukup <b>!revisi hapus dobel</b><br>' +
    'Revisi dikonfirmasi admin, Total site ikut terkoreksi, dan grup diberi tahu. !revisi batal = batalkan permintaan sendiri.', '!revisi lawahan | !revisi 24498 32739 hapus dobel | !revisi lawahan 31/10 cable 24c=150 | !revisi 2040 jadi 1050'],
  ['#Gudang'],
  ['!hapusba &lt;nomor BA&gt; [alasan]', 'Minta hapus BA yang salah input di Portal Warehouse. Bot menampilkan isi BA dan meneruskannya ke admin; BA baru dihapus setelah admin mengonfirmasi. Saldo gudang ikut terkoreksi, lalu input ulang BA yang benar di portal.', '!hapusba HST/2610/001 salah tanggal | !hapusba BA-261026-180847'],
  ['Excel + caption !stokwh', 'Kirim file Excel stok WH (.xlsx). Selisih dengan saldo portal dikirim ke admin untuk disetujui.', '!stokwh | !stokwh batola'],
  ['#Bantuan'],
  ['!iris &lt;pertanyaan&gt;', 'Tanya apa saja dengan bahasa sehari-hari. Soal proyek: IRIS mengambil data yang cocok (progres site, rekap, stok, BA) lalu AI merangkai jawabannya; angka tetap dari data IRIS. Soal umum (istilah teknis, draf pesan, terjemahan, hitungan): dijawab dari pengetahuan AI, tanpa internet. Aktif bila admin sudah menyalakan (iris on), ada kuota per hari. !tanya sama dengan !iris.', '!iris kenapa progres lawahan lambat minggu ini? | !iris stok kabel 24c cukup? | !iris buatkan pesan sopan untuk mandor yang telat lapor'],
  ['!menu', 'Kirim polling Menu IRIS. Tekan salah satu pilihan (rekap, stok, potongan, panduan, ...) dan IRIS langsung menjawab; polling yang sama bisa dipakai lagi. Pilihan yang butuh nama site memberi contoh perintah yang perlu diketik. Admin: <b>menu admin</b> untuk status, pulihkan, backup, dll.', '!menu | menu admin'],
  ['!bantu', 'Daftar perintah singkat langsung di WhatsApp.', '!bantu'],
  ['!panduan', 'Kirim PDF panduan ini ke grup.', '!panduan']
];
var BOT_PANDUAN_JADWAL_ = [
  ['07:00', 'Setiap hari', "Today's Plan (permit + implementasi)"],
  ['07:05', 'Setiap hari', 'Site aktif 3 hari tanpa laporan, PIC di-tag sekali (Senin: diulang untuk yang belum di-!ok)'],
  ['12:00', 'Setiap hari', 'Pengingat siang, hanya bila ada tim yang belum mengirim Daily Report (di-tag)'],
  ['17:30', 'Setiap hari', 'Pengingat Daily Report, yang belum lapor di-tag'],
  ['19:00', 'Setiap hari', 'Yang masih belum mengirim Daily Report di-tag lagi (tidak dikirim bila semua sudah)'],
  ['07:00', 'Senin', 'Rekap mingguan'],
  ['08:00', 'Senin', 'Tim WH diminta kirim Excel stok (!stokwh)'],
  ['07:00', 'Tanggal 1', 'Rekap bulanan + tagih file stok opname'],
  ['07:00', 'Tanggal 28', 'Persiapan stok opname akhir bulan'],
  ['Langsung', 'Saat ada', 'Daily Report baru dicek (tanggal, Total &gt; Plan); BA Ambil dan BA Masuk baru diteruskan']
];
var BOT_PANDUAN_ADMIN_ = [
  ["#Today's Plan"],
  ['permit &lt;daftar&gt;', "Blok Permit di Today's Plan 07:00 berikutnya, satu permit per baris.", 'permit (enter) Cluster Kuin Utara | permit hapus'],
  ['implementasi &lt;daftar&gt;', "Tambah site dan aktivitas ke Today's Plan 07:00 berikutnya, digabung dengan daftar dari Daily Report terakhir.<br>" +
    '<b>• Nama Site</b> atau baris tanpa bullet = site. Site yang sama dengan daftar otomatis = aktivitasnya diganti.<br>' +
    '<b>-Aktivitas</b> (strip tanpa spasi) = aktivitas di bawah site.', 'implementasi (enter) • Jati Baru RT 04 (enter) -Pulling Cable Line A'],
  ['implementasi buang &lt;site&gt;', 'Site dari Daily Report terakhir tidak dimasukkan ke plan.', 'implementasi buang pemurus'],
  ['implementasi hapus', 'Buang semua tambahan, kembali ke daftar otomatis.', 'implementasi hapus'],
  ['pagi / sore', "Lihat contoh Today's Plan / pengingat 17:30 (tidak dikirim ke grup).", 'pagi | sore'],
  ['sore kirim [siang|malam]', 'Kirim pengingat Daily Report ke grup sekarang, plus stiker. siang / malam = teks 12:00 / 19:00 (hanya bila ada yang belum lapor).', 'sore kirim siang'],
  ['#Catatan &amp; pengingat'],
  ['catat &lt;teks&gt;', 'Simpan catatan ke sheet CATATAN BOT.', 'catat beli 2 roll cable 24C'],
  ['catatan [kata]', '10 catatan terakhir, bisa disaring kata.', 'catatan | catatan cable'],
  ['ingatkan &lt;waktu&gt; &lt;teks&gt;', 'Pengingat ke chat yang sama (maks 30 hari). Jam WITA, besok + jam, menit (m) atau jam (j).', 'ingatkan 14:30 rapat | ingatkan besok 08:00 kirim BA | ingatkan 30m telpon mandor'],
  ['pengingat', 'Daftar pengingat yang menunggu.', 'pengingat'],
  ['log [jumlah] [kata]', 'Aktivitas terakhir di LOG HISTORY (Portal FTTH dan Waspang), bawaan 15, maks 40. Perintah bot tidak ikut kecuali ditambah kata bot.', 'log | log 30 | log nazar | log ba'],
  ['#Tim'],
  ['tim &lt;nama&gt; &lt;nomor&gt;', 'Tim yang di-tag pengingat Daily Report 17:30. tim = lihat daftar.', 'tim Nazar 081234567890 | tim hapus Nazar'],
  ['wh &lt;nama&gt; &lt;nomor&gt;', 'Tim gudang yang di-tag pengingat Excel stok dan opname.', 'wh Fahreza 081234567890 | wh hapus Fahreza'],
  ['#Stok &amp; BOQ'],
  ['menipis', 'Stok di bawah standar sekarang.', 'menipis'],
  ['batas &lt;material&gt; &lt;angka&gt;', 'Standar stok menipis. batas awal = bawaan (kabel 3000, tiang 30, FAT 20).', 'batas cable 24c 3000 | batas | batas awal'],
  ['setuju / batal', 'Terima atau tolak usulan stok dari Excel WH. Hanya di chat pribadi, berlaku 12 jam.', 'setuju | batal'],
  ['hapusba &lt;nomor&gt; / ya / batal', 'Hapus BA salah input. hapusba &lt;nomor&gt; = tampilkan isi BA, hapusba ya = hapus (baris BA TRANSAKSI disalin ke tab BA TERHAPUS di spreadsheet LOG ARSIP, PDF ke tempat sampah Drive, REGISTER dikoreksi, grup diberi tahu), hapusba batal = batalkan. Permintaan dari tim juga dikonfirmasi di sini (berlaku 6 jam).', 'hapusba HST/2610/001 salah tanggal | hapusba ya | hapusba batal'],
  ['revisi ya / batal [n]', 'Konfirmasi revisi Daily Report dari tim (berlaku 6 jam). revisi ya = semua yang menunggu, revisi ya 2 = nomor itu saja, revisi = lihat daftar. Admin juga bisa merevisi sendiri: revisi &lt;site&gt;, lalu revisi 1=150 dan revisi ya. Salinan sebelum diubah masuk tab DAILY REVISI (spreadsheet LOG ARSIP).', 'revisi ya | revisi ya 2 | revisi batal'],
  ['boq', 'Item yang realisasinya melebihi Plan BOQ, kecuali site yang sudah di-OK.', 'boq'],
  ['&lt;site&gt; ok', 'Site itu tidak dilaporkan lagi di BOQ melebihi Plan. boq ok = daftar.', 'penggalaman ok | boq ok hapus penggalaman'],
  ['mangkrak', 'Semua site aktif yang 3+ hari tanpa Daily Report, termasuk yang sudah di-!ok.', 'mangkrak'],
  ['#Sistem'],
  ['status', 'Gateway, antrean pesan, jadwal hari ini, Excel WH, backup terakhir, kesehatan spreadsheet dan error hari ini.', 'status'],
  ['backup', 'Backup spreadsheet FTTH + Waspang ke Drive sekarang.', 'backup'],
  ['grup', 'Grup WhatsApp per region + ON/OFF IRIS per grup. <b>grup ptk off / on</b> (atau <b>grup utama off / on</b>): mematikan sementara semua jadwal, laporan WA, BA, dan balasan bot di grup itu tanpa menghapus pengaturan grup dan tanpa melempar laporan ke grup utama (dari dalam grup cukup <b>!grup off / on</b>). <b>grup pontianak &lt;nama grup WA&gt;</b>: atur grup region; <b>grup pontianak pic &lt;nama&gt;</b>; <b>grup pontianak tim &lt;nama&gt;</b>; <b>grup pontianak hapus</b> = hapus pemisahan region.', 'grup | grup ptk off | grup ptk on | grup pontianak Report Pontianak'],
  ['pulihkan', 'Setiap Daily Report dan log foto juga disalin ke tab JURNAL WASPANG (spreadsheet LOG ARSIP). Tiap jam IRIS mencocokkan jurnal dengan spreadsheet Waspang; baris yang hilang (mis. versi spreadsheet dikembalikan) ditulis lagi otomatis dan admin diberi tahu. Perintah ini menjalankan pengecekan sekarang. Laporan yang memang mau dihapus: pakai revisi &lt;site&gt; lalu revisi hapus.', 'pulihkan'],
  ['iris [on | off | tes | kunci | kuota &lt;n&gt; | urutan &lt;list&gt; | model [pv] &lt;id&gt;]', 'Tanya IRIS (!iris, AI gratis dengan failover otomatis Gemini -> Groq). Mendukung GEMINI_API_KEY dan GROQ_API_KEY (atau BOT_AI_KEYS / iris kunci). Bila satu AI kena limit (429), otomatis berpindah ke cadangan. iris tes = uji koneksi.', 'iris | iris tes | iris urutan gemini,groq | iris kuota 1500'],
  ['iris sapa &lt;nama&gt; [| pesannya]', 'IRIS menyapa anggota grup, mis. yang menyapa IRIS saat gateway belum bisa membaca sapaan. Di grup dibalas di grup itu; di chat pribadi dikirim ke grup utama. Disusul stiker sesuai kata.', 'iris sapa Mahmudi | salam kenal IRIS'],
  ['iris stiker jadwal / otomatis on|off', 'Stiker otomatis: setelah Today\'s Plan 07:00 (Senin/Sabtu gaspol, Selasa/Kamis semangat, Rabu/Jumat hatihati), rekap mingguan dan bulanan (mantap), 12:00 dan 19:00 (ingat, hanya bila ada yang belum lapor), 17:30 (ingat bila ada yang belum lapor, terimakasih bila semua sudah), Daily Report pertama tiap grup per hari (laporanmasuk), perkenalan (perkenalan), dan saat IRIS disapa (sesuai kata: makasih, wkwk, ngopi, otw, siap, ...). Stiker yang filenya belum ada dilewati.', 'iris stiker jadwal | iris stiker otomatis off'],
  ['iris stiker [&lt;nama&gt; [kirim]]', 'Stiker IRIS dari folder Drive IRIS Stiker (file .webp). iris stiker = daftar. Di grup langsung terkirim ke grup itu; di chat pribadi dikirim ke chat itu dulu, tambah kirim untuk ke grup utama dan grup region. Perkenalan (iris perkenalan kirim) otomatis disusul stiker halo bila ada.', 'iris stiker | iris stiker mantap | iris stiker halo kirim'],
  ['iris perkenalan [kirim]', 'IRIS memperkenalkan diri (siapa IRIS, asal nama, apa yang bisa dibantu, cara pakai). Diketik di grup = langsung tampil di grup itu. Di chat pribadi = pratinjau; iris perkenalan kirim = dikirim ke grup utama dan grup region. Hanya admin.', 'iris perkenalan | iris perkenalan kirim'],
  ['!hapuspesan (reply pesan IRIS)', 'Tarik/hapus pesan IRIS di grup WA (Delete for everyone, khusus admin). Jika yang di-reply adalah Laporan Foto (LAPORAN WASPANG), otomatis ikut menghapus barisnya di LOG FOTO WASPANG, menandai JURNAL WASPANG, dan memindahkan file fotonya di Drive ke Trash.', 'reply pesan IRIS -> !hapuspesan atau hapuspesan'],
  ['backup bersih', 'Backup lama di Drive (folder Backup Portal BMI dan BMI-FTTH Backup) dipindah ke Sampah, hanya yang terbaru per spreadsheet disisakan. Otomatis juga tiap kali backup mingguan jalan.', 'backup bersih'],
  ['panduan lengkap', 'PDF ini, selalu dikirim ke chat pribadi admin.', 'panduan lengkap']
];
var BOT_PANDUAN_JADWAL_ADMIN_ = [
  ['07:00', 'Setiap hari', 'Stok yang berkurang dan di bawah standar + perkiraan habis (Senin: daftar lengkap)'],
  ['07:05', 'Senin', 'Item yang melebihi Plan BOQ, kecuali site yang sudah di-OK'],
  ['07:10', 'Setiap hari', 'Peringatan bila Excel stok WH 7 hari tidak dikirim (diulang tiap 3 hari)'],
  ['22:00', 'Minggu', 'Backup spreadsheet ke Drive (hanya yang terbaru disimpan)'],
  ['Langsung', 'Saat ada', 'Usulan stok dari Excel !stokwh (balas setuju / batal); email bila laptop gateway mati']
];

// Tata letak memakai tabel + style inline karena konversi HTML -> PDF Drive tidak mendukung flex/grid.
function botPanduanPdf_(lengkap) {
  var biru = '#1d4ed8', gelap = '#0f172a', abu = '#64748b', garis = '#e2e8f0';
  var bagian = function (no, judul, sub, warna) {
    return '<table style="width:100%;border-collapse:collapse;margin:18px 0 6px;"><tr>' +
      '<td style="width:30px;"><div style="background:' + warna + ';color:#fff;font-weight:bold;font-size:12pt;text-align:center;width:26px;height:26px;line-height:26px;border-radius:13px;">' + no + '</div></td>' +
      '<td style="padding-left:6px;"><div style="font-size:13pt;font-weight:bold;color:' + gelap + ';">' + judul + '</div>' +
      '<div style="font-size:8.5pt;color:' + abu + ';">' + sub + '</div></td></tr></table>';
  };
  var perintah = function (rows, warna) {
    var out = ['<table style="width:100%;border-collapse:collapse;font-size:9.5pt;">'], z = 0;
    rows.forEach(function (r) {
      if (r.length === 1) {
        z = 0;
        out.push('<tr><td colspan="2" style="padding:10px 0 4px;"><span style="color:' + warna + ';font-weight:bold;font-size:10pt;letter-spacing:0.5px;">' +
          r[0].slice(1).toUpperCase() + '</span></td></tr>');
        return;
      }
      var bg = z++ % 2 ? '#ffffff' : '#f8fafc';
      out.push('<tr style="background:' + bg + ';">' +
        '<td style="width:30%;padding:7px 8px;vertical-align:top;border-bottom:1px solid ' + garis + ';border-left:3px solid ' + warna + ';">' +
        '<span style="font-family:Courier New,monospace;font-weight:bold;color:' + gelap + ';">' + r[0] + '</span></td>' +
        '<td style="padding:7px 8px;vertical-align:top;border-bottom:1px solid ' + garis + ';color:#1e293b;">' + r[1] +
        '<div style="margin-top:4px;color:' + abu + ';font-size:8.5pt;"><i>Contoh:</i> <span style="font-family:Courier New,monospace;color:' + warna + ';">' +
        r[2].split(' | ').join('</span> &nbsp;·&nbsp; <span style="font-family:Courier New,monospace;color:' + warna + ';">') + '</span></div></td></tr>');
    });
    out.push('</table>');
    return out.join('');
  };
  var jadwal = function (rows, warna) {
    return '<table style="width:100%;border-collapse:collapse;font-size:9.5pt;">' + rows.map(function (r, i) {
      return '<tr style="background:' + (i % 2 ? '#ffffff' : '#f8fafc') + ';">' +
        '<td style="width:15%;padding:6px 8px;border-bottom:1px solid ' + garis + ';"><span style="background:' + warna + ';color:#fff;font-weight:bold;padding:2px 7px;border-radius:9px;">' + r[0] + '</span></td>' +
        '<td style="width:15%;padding:6px 8px;border-bottom:1px solid ' + garis + ';color:' + abu + ';font-weight:bold;">' + r[1] + '</td>' +
        '<td style="padding:6px 8px;border-bottom:1px solid ' + garis + ';color:#1e293b;">' + r[2] + '</td></tr>';
    }).join('') + '</table>';
  };
  var tip = function (judul, isi) {
    return '<td style="width:33%;padding:8px 10px;vertical-align:top;background:#eff6ff;border-top:3px solid ' + biru + ';">' +
      '<div style="font-weight:bold;color:' + biru + ';margin-bottom:3px;">' + judul + '</div><div style="font-size:8.5pt;color:#334155;">' + isi + '</div></td>';
  };
  var no = 0;
  var h = ['<html><head><meta charset="utf-8"></head><body style="font-family:Arial,sans-serif;font-size:10pt;color:' + gelap + ';margin:0;">',
    '<table style="width:100%;border-collapse:collapse;"><tr><td style="background:' + gelap + ';padding:16px 18px;">',
    '<div style="color:#93c5fd;font-size:9pt;font-weight:bold;letter-spacing:1px;">GRUP REPORT BMI</div>',
    '<div style="color:#ffffff;font-size:20pt;font-weight:bold;margin:2px 0;">Panduan Bot IRIS · Asisten Proyek BMI</div>',
    '<div style="color:#cbd5e1;font-size:10pt;">' + (lengkap ? 'Edisi lengkap untuk admin: semua perintah dan jadwal otomatis' : 'Semua perintah yang bisa dipakai tim di grup WhatsApp') + '</div>',
    '</td><td style="background:' + gelap + ';padding:16px 18px;text-align:right;vertical-align:top;">',
    '<span style="background:' + (lengkap ? '#f59e0b' : biru) + ';color:#fff;font-size:8.5pt;font-weight:bold;padding:3px 9px;border-radius:10px;">' + (lengkap ? 'KHUSUS ADMIN' : 'TIM') + '</span>',
    '<div style="color:#94a3b8;font-size:8pt;margin-top:6px;">versi ' + BOT_PANDUAN_VERSI_ + '</div></td></tr></table>',
    '<table style="width:100%;border-collapse:separate;border-spacing:6px;margin-top:10px;"><tr>',
    tip('Awali dengan !', 'Di grup, setiap perintah diawali tanda <b>!</b>. Tanpa ! bot diam.' + (lengkap ? ' Perintah admin di chat pribadi bot tanpa !.' : '')),
    tip('Cara membaca', '<b>&lt; &gt;</b> wajib diisi, <b>[ ]</b> boleh dikosongkan. Huruf besar/kecil sama saja.'),
    tip('Singkatan', 'kabel = cable, tiang = pole, klem = clam, bjm = Banjarmasin, batola = Barito Kuala.'),
    '</tr></table>'];
  h.push(bagian(++no, lengkap ? 'Perintah untuk semua anggota grup' : 'Perintah', 'Ketik di grup, diawali !', biru), perintah(BOT_PANDUAN_TIM_, biru));
  if (lengkap) h.push(bagian(++no, 'Perintah khusus admin', 'Hanya dijawab dari nomor admin; di grup balasannya terbaca semua anggota', '#b45309'), perintah(BOT_PANDUAN_ADMIN_, '#b45309'));
  h.push(bagian(++no, 'Pesan otomatis ke grup', 'Dikirim bot sendiri, jam WITA', '#047857'), jadwal(BOT_PANDUAN_JADWAL_, '#047857'));
  if (lengkap) h.push(bagian(++no, 'Pesan otomatis ke chat pribadi admin', 'Jam WITA', '#7c3aed'), jadwal(BOT_PANDUAN_JADWAL_ADMIN_, '#7c3aed'));
  h.push('<div style="margin-top:16px;padding:8px 10px;background:#fef3c7;border-left:3px solid #f59e0b;font-size:9pt;color:#78350f;">' +
    'Bot tidak menjawab kalau laptop gateway mati.' + (lengkap ? ' Dokumen ini khusus admin, jangan diteruskan ke grup.' : ' Pertanyaan lain hubungi admin.') + '</div>',
    '<p style="text-align:center;color:' + abu + ';font-size:8pt;margin-top:14px;">© 2026 Rama · All Rights Reserved</p></body></html>');
  return Utilities.newBlob(h.join(''), 'text/html', 'panduan.html').getAs('application/pdf')
    .setName('Panduan Bot IRIS ' + (lengkap ? 'Lengkap (Admin) ' : '') + BOT_PANDUAN_VERSI_ + '.pdf');
}

function botPanduan_(p, owner, arg) {
  var lengkap = /^(lengkap|admin|full)$/i.test(arg || ''), to = p.jid || '';
  if (lengkap && !owner) return 'Panduan lengkap hanya untuk admin. Ketik \\`!panduan\\` untuk versi tim.';
  if (lengkap && p.chat === 'group') to = botOwnerJid_();   // versi admin tidak pernah dikirim ke grup
  if (!to) return 'Nomor admin (WA_OWNER) belum diatur.';
  var props = PropertiesService.getScriptProperties(), key = lengkap ? 'BOT_PANDUAN_ADMIN' : 'BOT_PANDUAN', cache = {}, file = null;
  try { cache = JSON.parse(props.getProperty(key) || '{}'); } catch (e) {}
  [lengkap ? '' : props.getProperty('BOT_PANDUAN_FILE'), cache.v === BOT_PANDUAN_VERSI_ ? cache.id : ''].some(function (id) {
    try { file = id ? DriveApp.getFileById(String(id).trim()) : null; if (file && file.isTrashed()) file = null; } catch (e) { file = null; }
    return !!file;
  });
  if (!file) {
    if (cache.id) try { DriveApp.getFileById(cache.id).setTrashed(true); } catch (e) {}   // PDF versi lama
    file = DriveApp.createFile(botPanduanPdf_(lengkap));
    props.setProperty(key, JSON.stringify({ v: BOT_PANDUAN_VERSI_, id: file.getId() }));
  }
  var t = Date.now();
  props.setProperty(WAQ_PREFIX_ + t + '_panduan', JSON.stringify({ t: t, n: 0, last: 0, to: to, mentions: [],
    files: [{ id: file.getId(), name: file.getName() }], text: '📘 Panduan perintah IRIS' + (lengkap ? ' (lengkap, khusus admin)' : '') }));
  return lengkap && p.chat === 'group' ? 'Panduan lengkap dikirim ke chat pribadi admin.' : 'Panduan PDF dikirim sebentar lagi.';
}

// "setuju": selisih dihitung ulang terhadap saldo saat ini, lalu satu baris per gudang ditulis ke BA TRANSAKSI.
// ---- hapusba: BA salah input dihapus lewat bot ----
// "hapusba <Nomor BA / ID BA> [alasan]": bot menampilkan isi BA. Dari admin (WA_OWNER) bot meminta konfirmasi "hapusba ya";
// dari anggota grup lain permintaan diteruskan ke chat pribadi admin, dan admin yang mengonfirmasi. "hapusba batal" = batalkan.
// Saat dikonfirmasi: baris BA TRANSAKSI disalin ke tab BA TERHAPUS lalu dihapus (SALDO GUDANG ikut), PDF ke tempat sampah Drive
// (bisa dipulihkan 30 hari), baris REGISTER dihapus bila nomornya yang terakhir (nomor dipakai lagi) atau diberi Status DIHAPUS,
// dan grup diberi tahu. Pesan BA lama di WhatsApp tidak bisa dihapus bot.
var BOT_BA_ARSIP_ = 'BA TERHAPUS';

function botBaCari_(kata) {
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('BA TRANSAKSI'), last = sh.getLastRow();
  var head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (x) { return String(x).trim(); });
  var ix = function (n) { return head.indexOf(n); }, cId = ix('ID BA'), cNo = ix('Nomor BA');
  if (last < 2 || cId < 0) return { sh: sh, head: head, hits: [] };
  var vals = sh.getRange(2, 1, last - 1, head.length).getValues(), k = kata.toLowerCase(), exact = [], part = [];
  vals.forEach(function (r, i) {
    var id = String(r[cId] || '').trim(), no = cNo >= 0 ? String(r[cNo] || '').trim() : '';
    if (!id && !no) return;
    var hit = { row: i + 2, r: r, id: id, nomor: no };
    if (id.toLowerCase() === k || no.toLowerCase() === k) exact.push(hit);
    else if (id.toLowerCase().indexOf(k) >= 0 || no.toLowerCase().indexOf(k) >= 0) part.push(hit);
  });
  return { sh: sh, head: head, hits: exact.length ? exact : part };
}

function botBaRingkas_(head, r) {
  var ix = function (n) { return head.indexOf(n); }, first = ix('FAT'), lastMat = ix('Galvanis'), items = [];
  for (var c = first; c >= 0 && c <= lastMat; c++) { var v = cellNumber_(r[c]); if (v) items.push('- ' + head[c] + ': ' + botNum_(v)); }
  var lain = String(r[ix('Material Lain')] || '').trim();
  if (lain) items.push('- ' + lain);
  var tv = r[ix('Tanggal BA')];
  if (typeof tv === 'number' && tv > 30000) tv = new Date(Date.UTC(1899, 11, 30) + tv * 864e5 - 8 * 3600000);
  var tgl = tv instanceof Date ? botWita_(tv.getTime(), 'dd/MM/yyyy') : String(tv || '');
  var no = ix('Nomor BA') >= 0 ? String(r[ix('Nomor BA')] || '').trim() : '';
  return ['*' + (no || r[ix('ID BA')]) + '*' + (no ? ' (' + r[ix('ID BA')] + ')' : ''),
    String(r[ix('Jenis Transaksi')] || '-') + ' · ' + tgl + ' · ' + String(r[ix('Gudang')] || '-'),
    'Site: ' + String(r[ix('Name')] || '-') + (r[ix('SOW')] ? ' (' + r[ix('SOW')] + ')' : '') + ' · Mandor: ' + String(r[ix('Mandor / Subcont')] || '-')]
    .concat(items.length ? items : ['- (tanpa material)']).join('\n');
}

function botHapusBa_(p, owner, arg) {
  var props = PropertiesService.getScriptProperties(), who = String(p.fromName || p.from || '');
  if (/^(ya|ok|setuju)$/i.test(arg)) {
    if (!owner || p.chat === 'group') return owner ? 'Konfirmasi hapus BA hanya di chat pribadi bot.' : 'Hanya admin yang bisa mengonfirmasi penghapusan BA.';
    var lock = LockService.getScriptLock();
    lock.waitLock(30000);
    var pendYa = null;
    try {
      try { pendYa = JSON.parse(props.getProperty('BOT_HAPUSBA') || 'null'); } catch (e) {}
      if (pendYa && Date.now() - pendYa.t > 6 * 3600000) { pendYa = null; props.deleteProperty('BOT_HAPUSBA'); }
      if (!pendYa) return 'Tidak ada permintaan hapus BA yang menunggu.';
      props.deleteProperty('BOT_HAPUSBA');
    } finally {
      lock.releaseLock();
    }
    return botHapusBaJalan_(pendYa, who);
  }
  var pend = null;
  try { pend = JSON.parse(props.getProperty('BOT_HAPUSBA') || 'null'); } catch (e) {}
  if (pend && Date.now() - pend.t > 6 * 3600000) { pend = null; props.deleteProperty('BOT_HAPUSBA'); }   // permintaan berlaku 6 jam
  if (/^batal$/i.test(arg)) {
    if (!pend) return 'Tidak ada permintaan hapus BA yang menunggu.';
    props.deleteProperty('BOT_HAPUSBA');
    return 'Permintaan hapus BA ' + pend.label + ' dibatalkan.';
  }
  if (!arg) return pend ? '*Menunggu konfirmasi hapus*\n' + pend.text + '\n\n> Admin: balas \\`hapusba ya\\` atau \\`hapusba batal\\`.'
    : 'Contoh: \\`' + (owner ? '' : '!') + 'hapusba BA/OUT-CW/HST/2610/001 salah tanggal\\`. Boleh pakai sebagian nomor, mis. HST/2610/001.';
  var w = arg.split(/\s+/), kata = w[0], alasan = w.slice(1).join(' ').slice(0, 200);
  var f = botBaCari_(kata);
  if (!f.hits.length) return 'BA "' + kata + '" tidak ditemukan di BA TRANSAKSI. Tulis Nomor BA atau ID BA, mis. HST/2610/001.';
  if (f.hits.length > 1) return 'Ada ' + f.hits.length + ' BA yang cocok, tulis lebih lengkap:\n' + f.hits.slice(0, 8).map(function (h) { return '- ' + (h.nomor || h.id) + (h.nomor ? ' (' + h.id + ')' : ''); }).join('\n');
  var h = f.hits[0], text = botBaRingkas_(f.head, h.r) + (alasan ? '\nAlasan: ' + alasan : '');
  pend = { t: Date.now(), id: h.id, nomor: h.nomor, label: h.nomor || h.id, alasan: alasan, by: who, text: text };
  props.setProperty('BOT_HAPUSBA', JSON.stringify(pend));
  if (owner && p.chat !== 'group') return '🗑️ *Hapus BA ini?*\n' + text + '\n\n> Balas \\`hapusba ya\\` untuk menghapus (PDF ke tempat sampah Drive, saldo gudang ikut berubah) atau \\`hapusba batal\\`.';
  var to = botOwnerJid_(), t = Date.now();
  if (to) props.setProperty(WAQ_PREFIX_ + t + '_hapusba', JSON.stringify({ t: t, n: 0, last: 0, to: to, mentions: [], files: [],
    text: waText_('🗑️ *Permintaan hapus BA* dari ' + who + '\n' + text + '\n\n> Balas \\`hapusba ya\\` untuk menghapus atau \\`hapusba batal\\`.') }));
  return 'Permintaan hapus BA ' + pend.label + ' diteruskan ke admin untuk dikonfirmasi.';
}

function botHapusBaJalan_(pend, who) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var f = botBaCari_(pend.id || pend.nomor), h = f.hits.filter(function (x) { return x.id === pend.id && x.nomor === pend.nomor; })[0];
    if (!h) return 'BA ' + pend.label + ' sudah tidak ada di BA TRANSAKSI (mungkin sudah dihapus).';
    // Arsip di spreadsheet terpisah "LOG ARSIP - Portal BMI", bukan di spreadsheet FTTH.
    var ss = SpreadsheetApp.openById(LOG_ARSIP_SS_ID), ar = ss.getSheetByName(BOT_BA_ARSIP_);
    if (!ar) { ar = ss.insertSheet(BOT_BA_ARSIP_); ar.getRange(1, 1, 1, f.head.length + 3).setValues([['Dihapus Pada', 'Dihapus Oleh', 'Alasan'].concat(f.head)]).setFontWeight('bold'); ar.setFrozenRows(1); }
    ar.appendRow([new Date(), (pend.by === who ? who : pend.by + ' (dikonfirmasi ' + who + ')'), pend.alasan || ''].concat(h.r));
    f.sh.deleteRow(h.row);
    // BOT_BA_LAST menghitung jumlah baris: baris di atasnya hilang satu, supaya BA baru berikutnya tetap diteruskan ke grup.
    var props = PropertiesService.getScriptProperties(), seen = Number(props.getProperty('BOT_BA_LAST') || 0);
    if (seen && h.row <= seen) props.setProperty('BOT_BA_LAST', String(seen - 1));
    var hasil = ['✅ BA ' + pend.label + ' dihapus dari BA TRANSAKSI (salinan di tab ' + BOT_BA_ARSIP_ + ', spreadsheet LOG ARSIP).'];
    var fid = String(h.r[f.head.indexOf('File ID')] || '').trim();
    if (fid) try { DriveApp.getFileById(fid).setTrashed(true); hasil.push('PDF dipindah ke tempat sampah Drive.'); } catch (e) { hasil.push('PDF tidak bisa dihapus: ' + e.message); }
    hasil.push(botHapusBaRegister_(pend));
    logWaspangDirect_('Bot WA', pend.by === who ? who : (pend.by + ' / ' + who), 'Admin', 'Hapus BA Material',
      pend.label + (pend.alasan ? ' - ' + pend.alasan : ''));
    var t = Date.now();
    props.setProperty(WAQ_PREFIX_ + t + '_hapusba', JSON.stringify({ t: t, n: 0, last: 0, files: [], mentions: [],
      text: waText_('🗑️ *BA dihapus*: ' + pend.label + (pend.alasan ? ' (' + pend.alasan + ')' : '') + '\nAbaikan pesan BA ini sebelumnya; saldo gudang sudah dikoreksi.') }));
    hasil.push('Grup diberi tahu. Pesan BA lama di WhatsApp hapus manual bila perlu.');
    return hasil.join('\n');
  } finally {
    lock.releaseLock();
  }
}

// REGISTER (data mulai baris 5; kolom dicari lewat header baris 4 dengan fallback 1/13/19/20). Nomor terakhir di urutannya:
// baris dihapus supaya nomor dipakai lagi oleh BA pengganti. Nomor di tengah: baris tetap ada dengan Status DIHAPUS.
function botHapusBaRegister_(pend) {
  try {
    var reg = SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('BAG_SS_ID') || CONFIG.BAG_SPREADSHEET_ID).getSheetByName('REGISTER');
    var last = reg ? reg.getLastRow() : 0;
    if (last < 5) return 'REGISTER: baris tidak ditemukan.';
    var width = Math.max(reg.getLastColumn(), 20);
    var hdr = reg.getRange(4, 1, 1, width).getValues()[0].map(function (x) { return String(x || '').trim().toLowerCase(); });
    var cNo = hdr.indexOf('nomor ba'); if (cNo < 0) cNo = 0;
    var cId = hdr.indexOf('id ba'); if (cId < 0) cId = 12;
    var cSt = hdr.indexOf('status'); if (cSt < 0) cSt = 18;
    var cCat = hdr.indexOf('catatan'); if (cCat < 0) cCat = 19;
    var vals = reg.getRange(5, 1, last - 4, width).getValues(), i = -1;
    vals.forEach(function (r, j) { if ((pend.nomor && String(r[cNo]).trim() === pend.nomor) || (pend.id && String(r[cId]).trim() === pend.id)) i = j; });
    if (i < 0) return 'REGISTER: tidak ada baris untuk BA ini (BA dari form lama / BA Masuk).';
    var no = String(vals[i][cNo]).trim(), m = no.match(/^(.*\/)(\d+)$/), terakhir = true;
    if (m) vals.forEach(function (r) { var s = String(r[cNo]).trim(); if (s.indexOf(m[1]) === 0 && parseInt(s.slice(m[1].length), 10) > +m[2]) terakhir = false; });
    if (terakhir) { reg.deleteRow(i + 5); return 'REGISTER: baris dihapus, nomor ' + no + ' akan dipakai lagi untuk BA berikutnya.'; }
    reg.getRange(i + 5, cSt + 1).setValue('DIHAPUS');
    reg.getRange(i + 5, cCat + 1).setValue(('Dihapus lewat bot ' + botWita_(Date.now(), 'dd/MM/yyyy HH:mm') + (pend.alasan ? ': ' + pend.alasan : '')).slice(0, 300));
    return 'REGISTER: status jadi DIHAPUS (sudah ada nomor sesudahnya, jadi nomor ini tidak dipakai lagi).';
  } catch (e) { return 'REGISTER tidak bisa diubah: ' + e.message; }
}

// ---- revisi: Daily Report yang sudah terkirim diperbaiki lewat bot ----
// "revisi <site> [dd/mm]" menampilkan Daily Report terakhir site itu (atau tanggal itu) dengan item bernomor; pilihan itu diingat
// per pengirim selama 6 jam. Lalu "revisi 1=150 2=0" / "revisi pole 7/3=4" (angka Today diganti, 0 = item dibuang, nama item = tambah),
// "revisi tanggal 30/10" (tanggal laporan) atau "revisi hapus [alasan]" (seluruh laporan, mis. terkirim dobel).
// Dari admin (WA_OWNER) di chat pribadi bot meminta "revisi ya"; dari grup usulan diteruskan ke chat pribadi admin, admin yang mengonfirmasi.
// Saat dikonfirmasi baris DAILY REPORT EMR diubah di tempat (kolom material, Rincian Item, Ringkasan) atau dihapus, jadi Total site
// ikut terkoreksi. Salinan baris sebelum diubah masuk tab DAILY REVISI di spreadsheet LOG ARSIP, lalu grup diberi tahu.
// Pesan laporan lama di WhatsApp tidak berubah.
var BOT_DAILY_ARSIP_ = 'DAILY REVISI';

// Baris Daily Report asli (tanpa Saldo awal / Koreksi Total) beserta isinya, tanpa kolom Teks Laporan.
function botRevisiBaris_(sh, h) {
  var last = sh.getLastRow();
  if (last < 2) return [];
  var width = h.idx['teks laporan'] === h.width - 1 && h.width > 1 ? h.width - 1 : h.width;
  var c = { ts: h.idx['timestamp'], t: h.idx['tanggal'], n: h.idx['cluster name'], s: h.idx['sow'], p: h.idx['pic'], a: h.idx['today activity'] };
  var out = [];
  sh.getRange(2, 1, last - 1, width).getValues().forEach(function (r, i) {
    if (c.a !== undefined && /^(saldo awal|koreksi total)/i.test(String(r[c.a] || ''))) return;
    var site = siteName_(r[c.n]);
    if (!site) return;
    var ts = c.ts !== undefined && r[c.ts] instanceof Date ? r[c.ts].getTime() : 0;
    out.push({ row: i + 2, r: r, site: site, sow: c.s === undefined ? '' : String(r[c.s] || '').trim(), ts: ts,
      day: botDmy_(r[c.t]) || botDmy_(r[c.ts]), pic: c.p === undefined ? '' : String(r[c.p] || '').trim() });
  });
  return out;
}

// Item Today satu baris -> {rin: {key: angka}, names: {key: nama di HP}, list: [{key, label, n}]}.
// Kolom material = patokan (sama dengan Total); Rincian Item memberi rincian per item / line.
function botRevisiItems_(h, r) {
  var cRin = h.idx['rincian item'], rin = {}, names = {};
  String(cRin === undefined ? '' : r[cRin] || '').split(';').forEach(function (part) {
    var m = part.match(/^\s*([^=]+?)\s*=\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (!m) return;
    var k = rincianKeyOf_(m[1]), nm = m[1].match(/^(.*?)\s*\(([^()]+)\)$/);
    if (nm && nm[1]) names[k] = nm[1].trim();
    rin[k] = (rin[k] || 0) + Number(m[2]);
  });
  materialCols_(h).forEach(function (mc) {
    var v = cellNumber_(r[mc.idx]), ks = Object.keys(rin).filter(function (k) { return materialColumn_(k) === mc.col; });
    if (!ks.length) { if (v) rin[mc.baseKey] = v; return; }
    var part = {};
    ks.forEach(function (k) { part[k] = rin[k]; });
    splitCell_(part, ks, v);
    ks.forEach(function (k) { rin[k] = part[k]; });
  });
  var list = Object.keys(rin).filter(function (k) { return rin[k]; }).map(function (k) {
    return { key: k, label: itemDisplayName_(k, names), n: rin[k] };
  });
  return { rin: rin, names: names, list: list };
}

// "1.244" -> 1244, "1,5" -> 1.5, selain angka -> NaN
function botRevisiAngka_(s) {
  s = String(s || '').trim();
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  s = s.replace(',', '.');
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

// "1=150 2=6" / "cable 24c line a = 150, pole 7/2,5=3" -> [{kiri, n}] ('' bila formatnya salah).
// Nama item boleh berisi koma (Pole 7/2,5), jadi pemisah antarpasangan dicari dari angka sesudah "=".
function botRevisiPasangan_(arg) {
  var parts = String(arg).split('='), out = [], kiri = parts[0];
  for (var i = 1; i < parts.length; i++) {
    var seg = parts[i], m;
    if (i < parts.length - 1) {
      m = seg.match(/^\s*(\d+(?:[.,]\d+)*?)\s*(?:[,;]\s*|\s+)(\S[\s\S]*)$/);
      if (!m) return '';
      out.push({ kiri: kiri.replace(/^[\s,;]+|\s+$/g, ''), n: botRevisiAngka_(m[1]) });
      kiri = m[2];
    } else {
      m = seg.match(/^\s*(\d+(?:[.,]\d+)*)\s*$/);
      if (!m) return '';
      out.push({ kiri: kiri.replace(/^[\s,;]+|\s+$/g, ''), n: botRevisiAngka_(m[1]) });
    }
  }
  return out.every(function (x) { return x.kiri && x.n >= 0; }) ? out : '';
}

// Kata SOW di perintah revisi boleh dipakai untuk memilih SOW, mis. "!revisi lawahan subfeeder".
var BOT_REVISI_SOW_ = { cluster: 1, subfeeder: 1, hubfeeder: 1, mainfeeder: 1, uplink: 1, fwa: 1 };

// Baris cocok bila tiap kata ada di nama site (atau sama dengan SOW-nya).
function botRevisiCocok_(rows, words) {
  return rows.filter(function (x) {
    var n = x.site.toLowerCase(), s = x.sow.toLowerCase();
    return words.every(function (w) { return n.indexOf(w) >= 0 || (BOT_REVISI_SOW_[w] && s === w); });
  });
}

// Nama pendek yang cukup untuk menemukan satu site di perintah revisi, mis. "24498 32739" atau "lawahan subfeeder".
function botRevisiPendek_(site, sow, rows) {
  var satu = function (ws) {
    var k = {};
    botRevisiCocok_(rows, ws).forEach(function (x) { k[x.site + '|' + x.sow] = 1; });
    return Object.keys(k).length === 1;
  };
  var low = site.toLowerCase(), cand = [], angka = low.match(/\d{5}/g) || [];
  if (angka.length) cand.push(angka);
  var kata = low.replace(/[\[\]]/g, ' ').split(/[\s_]+/).filter(Boolean);
  for (var i = 1; i <= Math.min(kata.length, 4); i++) cand.push(kata.slice(0, i));
  for (var j = 0; j < cand.length; j++) {
    if (satu(cand[j])) return cand[j].join(' ');
    if (sow && satu(cand[j].concat([sow.toLowerCase()]))) return cand[j].concat([sow.toLowerCase()]).join(' ');
  }
  return low;
}

// Isi Today satu laporan sebagai teks pembanding (untuk mengenali kiriman dobel).
function botRevisiTanda_(h, r) {
  return botRevisiItems_(h, r).list.map(function (o) { return o.key + '=' + o.n; }).sort().join(';');
}

// Laporan lain site yang sama, tanggal laporan sama, dan angka Today sama = kemungkinan terkirim dobel.
function botRevisiDobel_(h, rows, x) {
  var tanda = botRevisiTanda_(h, x.r);
  if (!tanda) return [];
  return rows.filter(function (o) {
    return o !== x && o.site === x.site && o.sow === x.sow && o.day === x.day && botRevisiTanda_(h, o.r) === tanda;
  });
}

// "24498 32739 hapus dobel" / "lawahan 31/10 cable 24c=150" / "jati baru rt 04":
// nama site (cukup sebagian) [tanggal] [perubahan]. Kata dari belakang dibuang sampai ketemu site, sisanya = perubahan.
// -> {sel, text, sisa} atau {err}
function botRevisiCari_(arg, g, maxK) {
  var now = Date.now(), tok = String(arg).trim().split(/\s+/).filter(Boolean);
  if (!tok.length) return { err: 'Tulis nama site (cukup sebagian), mis. \\`' + g + 'revisi lawahan\\` atau \\`' + g + 'revisi 24498 32739\\`.' };
  var sh = dailySheet_(), h = sheetHeader_(sh), semua = botRevisiBaris_(sh, h), rows = [], k;
  for (k = Math.min(tok.length, maxK || tok.length); k >= 1; k--) {
    rows = botRevisiCocok_(semua, tok.slice(0, k).map(function (w) { return w.toLowerCase(); }));
    if (rows.length) break;
  }
  var sites = {};
  rows.forEach(function (x) { sites[x.site + (x.sow ? ' (' + x.sow + ')' : '')] = x; });
  var names = Object.keys(sites);
  if (!rows.length || (names.length > 1 && k < tok.length)) {
    // Nomor EMR salah ketik satu angka? Tawarkan site dengan nomor yang mirip.
    var mirip = {}, beda = function (a, b) { var n = 0; for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };
    tok.filter(function (w) { return /^\d{5}$/.test(w); }).forEach(function (w) {
      semua.forEach(function (x) {
        (x.site.match(/\d{5}/g) || []).forEach(function (d) { if (d !== w && beda(d, w) === 1) mirip[x.site + '|' + x.sow] = x; });
      });
    });
    var saran = Object.keys(mirip).slice(0, 3).map(function (key) {
      var x = mirip[key];
      return '- ' + x.site + (x.sow ? ' (' + x.sow + ')' : '') + ': \\`' + g + 'revisi ' + botRevisiPendek_(x.site, x.sow, semua) + '\\`';
    });
    if (rows.length && !saran.length) return { ketemu: true, err: 'Ada ' + names.length + ' site yang cocok, pilih salah satu (lalu tulis perubahannya):\n' +
      names.slice(0, 10).map(function (nm) { var x = sites[nm]; return '- ' + nm + ': \\`' + g + 'revisi ' + botRevisiPendek_(x.site, x.sow, semua) + '\\`'; }).join('\n') };
    return { err: 'Belum ada Daily Report untuk site "' + arg + '".' + (saran.length ? '\nMungkin maksudnya:\n' + saran.join('\n') :
      '\n> Cukup tulis sebagian nama site, mis. \\`' + g + 'revisi lawahan\\` atau nomor EMR \\`' + g + 'revisi 24498 32739\\`.') };
  }
  if (names.length > 1) return { ketemu: true, err: 'Ada ' + names.length + ' site yang cocok, pilih salah satu:\n' + names.slice(0, 10).map(function (s) {
    var x = sites[s];
    return '- ' + s + ': \\`' + g + 'revisi ' + botRevisiPendek_(x.site, x.sow, semua) + '\\`';
  }).join('\n') };
  var sisa = tok.slice(k), day = '', m = sisa.length ? sisa[0].match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/) : null;
  if (m && +m[1] >= 1 && +m[1] <= 31 && +m[2] >= 1 && +m[2] <= 12) {
    var y = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : botWita_(now, 'yyyy');
    day = botDmy_(m[1] + '/' + m[2] + '/' + y);
    sisa = sisa.slice(1);
  }
  var pilih = day ? rows.filter(function (x) { return x.day === day; }) : rows;
  if (!pilih.length) return { ketemu: true, err: 'Tidak ada Daily Report ' + rows[0].site + ' tanggal ' + day + '. Laporan terakhir: ' +
    rows.map(function (x) { return x.day; }).filter(Boolean).slice(-3).join(', ') + '.' };
  pilih.sort(function (a, b) { return (a.ts - b.ts) || (a.row - b.row); });
  var x = pilih[pilih.length - 1], it = botRevisiItems_(h, x.r), pendek = botRevisiPendek_(x.site, x.sow, semua);
  var dobel = botRevisiDobel_(h, rows, x);
  var sel = { t: now, row: x.row, ts: x.ts, site: x.site, sow: x.sow, day: x.day, pic: x.pic, pendek: pendek,
    items: it.list.map(function (o) { return { key: o.key, label: o.label, n: o.n }; }) };
  var K = function (s) { return '\\`' + g + 'revisi ' + s + '\\`'; };
  var contoh = sel.items.length === 1 ? ['- ' + K('150') + ' ganti ' + sel.items[0].label + ' jadi 150 _(0 = buang)_'] :
    ['- ' + K('1=150') + ' ganti item nomor 1 jadi 150 _(0 = buang; beberapa: ' + K('1=150 2=6') + ')_'];
  var text = ['📝 *Daily Report ' + x.site + '*' + (x.sow ? ' (' + x.sow + ')' : ''),
    'Tanggal ' + (x.day || '-') + ' · PIC ' + (x.pic || '-') + (x.ts ? ' · dikirim ' + botWita_(x.ts, 'dd/MM HH:mm') : '')]
    .concat(sel.items.length ? sel.items.map(function (o, i) { return (i + 1) + '. ' + o.label + ' = ' + botNum_(o.n); }) : ['(tanpa angka Today)'])
    .concat(dobel.length ? ['', '⚠️ *Sepertinya terkirim dobel*: laporan yang sama (tanggal & angka sama) juga dikirim ' +
      dobel.map(function (o) { return o.ts ? botWita_(o.ts, 'dd/MM HH:mm') : 'baris ' + o.row; }).join(', ') + '.',
      'Kalau benar dobel, balas ' + K('hapus dobel') + ' (laporan ini dihapus, yang lain tetap).'] :
      pilih.length > 1 ? ['_Ada ' + pilih.length + ' laporan' + (day ? ' tanggal ini' : '') + ', ini yang terakhir dikirim._'] : [])
    .concat(['', 'Balas salah satu:'], contoh, [
      '- ' + K('pole 7/3=4') + ' tambah / ganti item lewat namanya',
      '- ' + K('tanggal 30/10') + ' ganti tanggal laporan',
      '- ' + K('hapus') + ' hapus laporan ini',
      '> Bisa juga langsung satu pesan: ' + K(pendek + ' ' + (sel.items[0] ? sel.items[0].label.toLowerCase() : 'pole 7/3') + '=150')]);
  return { sel: sel, text: text.join('\n'), sisa: sisa.join(' '), k: k };
}

// Cari item di laporan terpilih dari nama (label persis, nama katalog, atau semua kata ada di label).
function botRevisiItem_(sel, k) {
  k = String(k || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!k) return null;
  var o = sel.items.filter(function (it) { return it.label.toLowerCase() === k; })[0] || null;
  if (!o && itemByName_()[k]) {
    var key = itemByName_()[k];
    o = sel.items.filter(function (it) { return it.key === key; })[0] || { key: key, label: catalogItemName_(key), n: 0 };
  }
  if (!o) {
    var w = k.split(' '), cocok = sel.items.filter(function (it) { return w.every(function (s) { return it.label.toLowerCase().indexOf(s) >= 0; }); });
    if (cocok.length === 1) o = cocok[0];
  }
  return o;
}

// Usulan perubahan untuk laporan terpilih. Ditulis bebas:
//   "150" (laporan satu item / item yang baru ditanyakan), "1=150 2=0", "cable 24c=150", "cable 24c 150",
//   "2040 jadi 1050" / "1050=2040" / "2040 1050" (angka yang sama dengan isi laporan = angka lama), "cable 24c 2040=1050",
//   "cable 24c" (tanpa angka: bot menanyakan angkanya), "tanggal 30/10", "hapus [alasan]".
// -> {pend} | {tanya, fokus} | {err} | null (bukan perubahan, mungkin nama site)
function botRevisiUbah_(sel, arg, g) {
  var s = String(arg || '').trim(), m, K = function (x) { return '\\`' + g + 'revisi ' + x + '\\`'; };
  if (!s) return null;
  if ((m = s.match(/^tanggal\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/i))) {
    var y = m[3] ? (m[3].length === 2 ? '20' + m[3] : m[3]) : botWita_(Date.now(), 'yyyy'), baru = botDmy_(m[1] + '/' + m[2] + '/' + y);
    if (!baru || +m[1] > 31 || +m[2] > 12) return { err: 'Tanggal tidak valid. Contoh: ' + K('tanggal 30/10') + '.' };
    if (botDmyKey_(baru) > botWita_(Date.now(), 'yyyyMMdd')) return { err: 'Tanggal ' + baru + ' belum lewat.' };
    if (baru === sel.day) return { err: 'Tanggalnya sudah ' + baru + '.' };
    return { pend: { jenis: 'tanggal', baru: baru, ubah: '- Tanggal: ' + (sel.day || '-') + ' → ' + baru } };
  }
  if (/^tanggal\b/i.test(s)) return { err: 'Contoh: ' + K('tanggal 30/10') + '.' };
  if ((m = s.match(/^hapus\b\s*([\s\S]*)$/i))) {
    var alasan = m[1].trim().slice(0, 200);
    return { pend: { jenis: 'hapus', alasan: alasan, ubah: '- Hapus seluruh laporan' + (alasan ? ' (' + alasan + ')' : '') } };
  }
  var angka = function (t) { return botRevisiAngka_(t); }, isAngka = function (t) { return !isNaN(angka(t)); };
  // Hanya nama item tanpa angka: tanyakan angka yang benar.
  if (s.indexOf('=') < 0 && !s.split(/\s+/).every(isAngka)) {
    var it0 = botRevisiItem_(sel, s);
    if (it0) return { fokus: it0, tanya: '*' + it0.label + '* di laporan ini ' + botNum_(it0.n) + '. Angka yang benar berapa?\n' +
      '> Balas angkanya saja, mis. ' + K('150') + ' (' + K('0') + ' = buang item ini).' };
  }
  // "jadi / menjadi / ke / -> / → / >" di antara dua angka sama dengan "=".
  s = s.replace(/(\d)\s*(?:menjadi|jadi|ke|->|→|=>|>)\s*(\d)/gi, '$1=$2');
  var pairs, bare = null;
  if (s.indexOf('=') >= 0) {
    pairs = botRevisiPasangan_(s);
    if (!pairs) return { err: 'Format belum saya pahami. Contoh: ' + K('1=150') + ', ' + K('cable 24c=150') + ', atau ' + K('2040 jadi 1050') + '.' };
  } else {
    var t = s.split(/\s+/), nums = [];
    while (t.length && nums.length < 2 && isAngka(t[t.length - 1])) nums.unshift(t.pop());
    if (!nums.length) return null;
    var kata = t.join(' ');
    if (!kata && nums.length === 1) bare = angka(nums[0]);
    else pairs = [{ kiri: kata ? kata + (nums.length === 2 ? ' ' + nums[0] : '') : nums[0], n: angka(nums[nums.length - 1]) }];
  }
  var ubah = [], salah = [], tambah = function (o, ke) { if (o.n !== ke) ubah.push({ key: o.key, label: o.label, dari: o.n, ke: ke }); };
  if (bare !== null) {
    var f = sel.fokus || (sel.items.length === 1 ? sel.items[0] : null);
    if (!f) return { err: 'Laporan ini punya ' + sel.items.length + ' item. Tulis nomor atau nama itemnya, mis. ' + K('1=' + botNum_(bare)) +
      (sel.items[0] ? ' atau ' + K(sel.items[0].label.toLowerCase() + '=' + botNum_(bare)) : '') + '.' };
    tambah(f, bare);
  } else {
    pairs.forEach(function (x) {
      var k = x.kiri.toLowerCase().replace(/\s+/g, ' ').trim(), kn = angka(k), o = null, ke = x.n, mm;
      if (!isNaN(kn)) {
        if (/^\d+$/.test(k) && +k >= 1 && +k <= sel.items.length) o = sel.items[+k - 1];   // nomor dari daftar
        if (!o) { var v = sel.items.filter(function (it) { return it.n === kn; }); if (v.length === 1) o = v[0]; }   // "2040=1050": 2040 = angka lama
        if (!o) { var v2 = sel.items.filter(function (it) { return it.n === x.n; }); if (v2.length === 1) { o = v2[0]; ke = kn; } }   // "1050=2040"
      } else {
        o = botRevisiItem_(sel, k);
        if (!o && (mm = k.match(/^(.*\S)\s+(\d[\d.,]*)$/))) {   // "cable 24c 1050=2040" / "cable 24c 2040 1050"
          o = botRevisiItem_(sel, mm[1]);
          var lain = angka(mm[2]);
          if (o && o.n !== lain && o.n === x.n) ke = lain;
        }
      }
      if (!o) salah.push(x.kiri); else tambah(o, ke);
    });
    if (salah.length) return { err: 'Item tidak dikenal: ' + salah.join(', ') + '. Pakai nomor dari daftar, nama item (mis. *Cable 24C* / *Pole 7/3*), atau angka lama → baru, mis. ' + K('2040 jadi 1050') + '.' };
  }
  if (!ubah.length) return { err: 'Angkanya sama dengan laporan, tidak ada yang diubah.' };
  return { pend: { jenis: 'item', item: ubah, ubah: ubah.map(function (u) { return '- ' + u.label + ': ' + botNum_(u.dari) + ' → ' + botNum_(u.ke); }).join('\n') } };
}

function botRevisiJudul_(s) {
  return '*' + s.site + '*' + (s.sow ? ' (' + s.sow + ')' : '') + ' · ' + (s.day || '-') + ' · ' + (s.pic || '-');
}

function botRevisi_(p, owner, arg) {
  var props = PropertiesService.getScriptProperties(), who = String(p.fromName || p.from || ''), g = owner && p.chat !== 'group' ? '' : '!';
  var selKey = 'BOT_REVISI_SEL_' + String(p.from || '').replace(/\D/g, ''), list = [], sel = null;
  try { list = JSON.parse(props.getProperty('BOT_REVISI') || '[]'); } catch (e) {}
  try { sel = JSON.parse(props.getProperty(selKey) || 'null'); } catch (e) {}
  var segar = list.filter(function (x) { return Date.now() - x.t <= 6 * 3600000; });   // usulan berlaku 6 jam
  if (segar.length !== list.length) { list = segar; props.setProperty('BOT_REVISI', JSON.stringify(list)); }
  if (sel && Date.now() - sel.t > 6 * 3600000) sel = null;
  var simpan = function () { if (list.length) props.setProperty('BOT_REVISI', JSON.stringify(list)); else props.deleteProperty('BOT_REVISI'); };
  var daftar = function () {
    return list.map(function (x, i) { return (list.length > 1 ? (i + 1) + ') ' : '') + 'dari ' + x.by + '\n' + x.text; }).join('\n\n');
  };

  var m = arg.match(/^(ya|ok|setuju|batal)(?:\s+(\d+))?$/i);
  if (m) {
    var ya = !/^batal$/i.test(m[1]), no = m[2] ? +m[2] : 0;
    if (ya && (!owner || p.chat === 'group')) return owner ? 'Konfirmasi revisi hanya di chat pribadi bot.' : 'Hanya admin yang bisa mengonfirmasi revisi Daily Report.';
    var mine = owner ? list : list.filter(function (x) { return x.by === who; });
    if (!mine.length) return 'Tidak ada revisi Daily Report yang menunggu.';
    if (no && !list[no - 1]) return 'Nomor ' + no + ' tidak ada. Ada ' + list.length + ' revisi yang menunggu.';
    var kena = no ? [list[no - 1]] : mine;
    if (!owner && kena.some(function (x) { return x.by !== who; })) return 'Hanya admin atau yang meminta yang bisa membatalkan revisi itu.';
    list = list.filter(function (x) { return kena.indexOf(x) < 0; });
    simpan();
    if (!ya) return kena.length + ' revisi Daily Report dibatalkan.';
    return kena.map(function (x) { return botRevisiJalan_(x, who); }).join('\n\n');
  }
  if (!arg) {
    if (owner && p.chat !== 'group' && list.length) return '*Revisi Daily Report menunggu konfirmasi*\n' + daftar() +
      '\n\n> Balas \\`revisi ya\\`' + (list.length > 1 ? ' (semua) atau \\`revisi ya 1\\`' : '') + ', atau \\`revisi batal\\`.';
    return 'Ketik \\`' + g + 'revisi <site>\\` untuk melihat Daily Report terakhir site itu, mis. \\`' + g + 'revisi jati baru rt 04\\` atau \\`' + g + 'revisi jati baru rt 04 31/10\\`.';
  }

  // Pilih laporan dan/atau usulkan perubahan, boleh dalam satu pesan ("!revisi 24498 32739 hapus dobel").
  var perlu = 'Pilih laporannya dulu: \\`' + g + 'revisi <site>\\`, atau langsung satu pesan: \\`' + g + 'revisi lawahan cable 24c=150\\`.';
  var c = null, r = null, pend = null;
  var cariNomor = /^\d{4,}(\s+\d{4,})*$/.test(arg) ? botRevisiCari_(arg, g) : null;   // nomor EMR saja = nama site, bukan angka revisi
  if (cariNomor && !cariNomor.err) c = cariNomor;
  else if (sel) r = botRevisiUbah_(sel, arg, g);
  if (!c && (!r || r.err)) {
    var cc = botRevisiCari_(arg, g);
    if (!cc.err) c = cc;
    else if (r && !cc.ketemu && /=|jadi|->|→|>/i.test(arg)) {
      // Kata pertama nomor / nama item = memang perubahan yang salah tulis; selain itu kemungkinan nama site yang tidak ada.
      var awal = arg.split(/\s+/)[0];
      return !isNaN(botRevisiAngka_(awal.split('=')[0])) || botRevisiItem_(sel, awal.split('=')[0]) ? r.err : cc.err;
    }   // site ketemu tapi tanggal/pilihannya salah: pesan site lebih jelas
    else return !sel && (/^(tanggal|hapus)\b/i.test(arg) || arg.indexOf('=') >= 0 || /^\d+$/.test(arg)) ? perlu : cc.err;
  }
  if (c) {
    if (c.sisa) {
      // Kata yang ikut cocok dengan nama site (mis. "3" di "SAMPAI 03") bisa jadi bagian perubahan: coba nama yang lebih pendek.
      var coba = c, salah1 = null;
      r = null;
      while (true) {
        var rr = botRevisiUbah_(coba.sel, coba.sisa, g);
        if (rr && !rr.err) { c = coba; r = rr; break; }
        if (!salah1) salah1 = rr || { err: 'Bagian "' + coba.sisa + '" belum saya pahami, pilih dari petunjuk di atas.' };
        if (coba.k <= 1) break;
        coba = botRevisiCari_(arg, g, coba.k - 1);
        if (coba.err || !coba.sisa || coba.sel.site !== c.sel.site || coba.sel.sow !== c.sel.sow) break;
      }
      if (!r) r = salah1;
    }
    sel = c.sel;
    props.setProperty(selKey, JSON.stringify(sel));
    if (!c.sisa) return c.text;
    if (r.err) return c.text + '\n\n⚠️ ' + r.err;
  }
  if (r.tanya) {
    sel.fokus = r.fokus;
    sel.t = Date.now();
    props.setProperty(selKey, JSON.stringify(sel));
    return r.tanya;
  }
  pend = r.pend;

  pend.t = Date.now();
  pend.by = who;
  pend.sel = { row: sel.row, ts: sel.ts, site: sel.site, sow: sel.sow, day: sel.day, pic: sel.pic };
  pend.text = botRevisiJudul_(sel) + '\n' + pend.ubah;
  list = list.filter(function (x) {
    var sama = x.sel.ts === sel.ts && x.sel.row === sel.row && x.sel.site === sel.site;
    return !(sama && ((x.by === who && x.jenis === pend.jenis) || pend.jenis === 'hapus'));   // usulan ulang menggantikan yang lama; hapus menggantikan semua usulan laporan itu
  });
  list.push(pend);
  simpan();
  if (pend.jenis === 'hapus') props.deleteProperty(selKey);
  var lagi = list.length > 1 ? '\n_(' + list.length + ' revisi menunggu: \\`revisi ya\\` = semua, \\`revisi ya ' + list.length + '\\` = yang ini saja)_' : '';
  if (owner && p.chat !== 'group') return '✏️ *Revisi Daily Report ini?*\n' + pend.text + '\n\n> Balas \\`revisi ya\\` untuk menyimpan (Total site ikut berubah) atau \\`revisi batal\\`.' + lagi;
  var to = botOwnerJid_(), t = Date.now() + Math.floor(Math.random() * 1000);   // dua permintaan di milidetik yang sama tidak saling menimpa
  if (to) props.setProperty(WAQ_PREFIX_ + t + '_revisi', JSON.stringify({ t: t, n: 0, last: 0, to: to, mentions: [], files: [],
    text: waText_('✏️ *Permintaan revisi Daily Report* dari ' + who + '\n' + pend.text + '\n\n> Balas \\`revisi ya\\` atau \\`revisi batal\\`.' + lagi) }));
  return '📨 Permintaan revisi diteruskan ke admin untuk dikonfirmasi:\n' + pend.text + '\n> Salah? Kirim ulang perubahannya (menggantikan yang ini) atau ' + waKode_('!revisi batal') + '.';
}

function botRevisiJalan_(pend, who) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var sh = dailySheet_(), h = sheetHeader_(sh), s = pend.sel;
    var x = botRevisiBaris_(sh, h).filter(function (b) {
      return b.site === s.site && (s.ts ? b.ts === s.ts : b.row === s.row);
    })[0];
    if (!x) return 'Daily Report ' + s.site + ' (' + (s.day || '-') + ') sudah tidak ada atau berubah. Revisi tidak disimpan.';
    var full = sh.getRange(x.row, 1, 1, h.width).getValues()[0];
    var head = sh.getRange(1, 1, 1, h.width).getValues()[0];
    var oleh = pend.by === who ? who : pend.by + ' (dikonfirmasi ' + who + ')', jenis = { item: 'Revisi angka', tanggal: 'Revisi tanggal', hapus: 'Hapus laporan' }[pend.jenis];
    var ss = SpreadsheetApp.openById(LOG_ARSIP_SS_ID), ar = ss.getSheetByName(BOT_DAILY_ARSIP_);
    if (!ar) { ar = ss.insertSheet(BOT_DAILY_ARSIP_); ar.getRange(1, 1, 1, head.length + 4).setValues([['Waktu', 'Oleh', 'Jenis', 'Perubahan'].concat(head)]).setFontWeight('bold'); ar.setFrozenRows(1); }
    ar.appendRow([new Date(), oleh, jenis, pend.ubah.replace(/^- /gm, '')].concat(full.map(function (v) {
      return typeof v === 'string' && /^[=+\-@]/.test(v) ? "'" + v : v;
    })));

    var kapan = botWita_(Date.now(), 'dd/MM HH:mm'), grup;
    var kunciLama = jurnalKunci_('DAILY REPORT EMR', h, full);
    if (pend.jenis === 'hapus') {
      sh.deleteRow(x.row);
      jurnalTandai_(kunciLama, 'hapus');   // dihapus sengaja: tidak dipulihkan
      grup = '🗑️ *Daily Report dihapus*: ' + botRevisiJudul_(s) + (pend.alasan ? '\nAlasan: ' + pend.alasan : '') +
        '\nTotal site ikut terkoreksi; abaikan laporan itu di grup.';
    } else if (pend.jenis === 'tanggal') {
      sh.getRange(x.row, h.idx['tanggal'] + 1).setValue(dmyText_(pend.baru));
      grup = '✏️ *Daily Report direvisi*: ' + botRevisiJudul_(s) + '\n' + pend.ubah;
    } else {
      var it = botRevisiItems_(h, full), rin = it.rin;
      pend.item.forEach(function (u) { if (u.ke) rin[u.key] = u.ke; else delete rin[u.key]; });
      var byCol = sumByMaterial_(rin);
      materialCols_(h).forEach(function (mc) {
        var lama = cellNumber_(full[mc.idx]), baru = byCol[mc.col] || 0;
        if (lama !== baru) sh.getRange(x.row, mc.idx + 1).setValue(baru || '');
      });
      var cell = function (k, v) { if (h.idx[k] !== undefined) sh.getRange(x.row, h.idx[k] + 1).setValue(v); };
      cell('rincian item', rincianText_(rin, it.names));
      cell('ringkasan pencapaian', todaySummary_(rin, it.names, []) + ' (direvisi ' + kapan + ')');
      if (h.idx['teks laporan'] !== undefined) {
        cell('teks laporan', (String(full[h.idx['teks laporan']] || '') + '\n\n[Direvisi ' + kapan + ' oleh ' + oleh + ': ' +
          pend.item.map(function (u) { return u.label + ' ' + botNum_(u.dari) + ' → ' + botNum_(u.ke); }).join('; ') + ']').slice(0, 49000));
      }
      grup = '✏️ *Daily Report direvisi*: ' + botRevisiJudul_(s) + '\n' + pend.ubah + '\nTotal site ikut terkoreksi; abaikan angka itu di laporan lama.';
    }
    if (pend.jenis !== 'hapus') { SpreadsheetApp.flush(); jurnalTandai_(kunciLama, '', sh.getRange(x.row, 1, 1, h.width).getValues()[0], h); }
    // Total site ikut berubah: buang cache Total cluster ini supaya portal langsung menampilkan angka baru.
    wsDailyRowsMemo_ = {};
    if (h.idx['cluster name'] !== undefined) {
      invalidateClusterCache_(full[h.idx['cluster name']], h.idx['sow'] !== undefined ? full[h.idx['sow']] : '');
    }
    var props = PropertiesService.getScriptProperties(), t = Date.now() + Math.floor(Math.random() * 1000);
    var revGrup = botGrupSite_(s.site, s.sow), revMati = botGrupMati_(revGrup);
    if (!revMati) {
      props.setProperty(WAQ_PREFIX_ + t + '_revisi', JSON.stringify({ t: t, n: 0, last: 0, files: [], mentions: [], text: waText_(grup), grup: revGrup }));
    }
    return '✅ ' + jenis + ' disimpan: ' + botRevisiJudul_(s) + '\n' + pend.ubah +
      '\nSalinan sebelum diubah di tab ' + BOT_DAILY_ARSIP_ + ' (spreadsheet LOG ARSIP). ' +
      (revMati ? 'Grup sedang OFF (tidak dikirim ke grup).' : 'Grup diberi tahu.');
  } finally {
    lock.releaseLock();
  }
}

function botStokWhSetuju_(who) {
  var props = PropertiesService.getScriptProperties(), lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var pend = null;
    try { pend = JSON.parse(props.getProperty('BOT_STOKWH') || 'null'); } catch (e) {}
    if (!pend) return 'Tidak ada usulan stok WH yang menunggu.';
    var ba = botBaDesig_(), gs = botWhGudangs_(), sh = ba.sh, head = ba.head, ix = function (n) { return head.indexOf(n); };
    var now = new Date(), tgl = botWita_(now.getTime(), 'yyyy-MM-dd').split('-');
    var serial = (Date.UTC(+tgl[0], +tgl[1] - 1, +tgl[2]) - Date.UTC(1899, 11, 30)) / 864e5;
    var ids = sh.getLastRow() > 1 ? sh.getRange(2, ix('ID BA') + 1, sh.getLastRow() - 1, 1).getValues().map(function (r) { return String(r[0]); }) : [];
    var done = [];
    Object.keys(pend.g).forEach(function (g) {
      var row = head.map(function () { return ''; }), n = 0;
      Object.keys(pend.g[g]).forEach(function (d) {
        var diff = Math.round((pend.g[g][d] - (gs.saldo[g + '|' + d] || 0)) * 100) / 100;
        if (diff && ix(d) >= 0) { row[ix(d)] = diff; n++; }
      });
      if (!n) return;
      var kode = BOT_WH_KODE_[g] || g.replace(/[^a-z]/g, '').slice(0, 3).toUpperCase();
      var id = 'MSK-' + botWita_(now.getTime(), 'yyMMdd') + '-OPN-' + kode, base = id, seq = 1;
      while (ids.indexOf(id) >= 0) id = base + '-' + (++seq);
      ids.push(id);
      var tglTeks = botWita_(now.getTime(), 'dd/MM/yyyy');
      row[ix('Tanggal BA')] = serial;
      row[ix('Jam')] = botWita_(now.getTime(), 'HH:mm');
      row[ix('Jenis Transaksi')] = 'Masuk - Pembelian';
      row[ix('Mandor / Subcont')] = 'Tim WH';
      row[ix('Gudang')] = 'Gudang ' + (gs.names[g] || g);
      row[ix('Keterangan')] = ('Penyesuaian stok ' + tglTeks + ' dari Excel WH via WhatsApp (' + pend.files.join(', ') + ', baris Stock Gudang). Jumlah = stok file dikurangi saldo portal. Disetujui ' + who + ' ' + botWita_(now.getTime(), 'dd/MM/yyyy HH:mm') + ' WITA.').slice(0, 1000);
      row[ix('ID BA')] = id;
      row[ix('Waktu Submit')] = now;
      if (ix('Asal / Supplier') >= 0) row[ix('Asal / Supplier')] = 'Penyesuaian Stok ' + tglTeks + ' (data WH)';
      var at = sh.getLastRow() + 1;
      if (at > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
      sh.getRange(at, 1, 1, head.length).setValues([row]);
      done.push(id + ' (' + (gs.names[g] || g) + ', ' + n + ' item, baris ' + at + ')');
    });
    SpreadsheetApp.flush();
    props.deleteProperty('BOT_STOKWH');
    if (done.length) logWaspangDirect_('Bot WA', who || 'Admin', 'Admin', 'Penyesuaian Stok WH', done.join('; '));
    return done.length ? '✅ Penyesuaian dicatat di BA TRANSAKSI:\n' + done.join('\n') + '\nSALDO GUDANG langsung ikut berubah. Batalkan = hapus baris tersebut.'
      : 'Saldo portal sudah sama dengan file, tidak ada yang dicatat.';
  } finally {
    lock.releaseLock();
  }
}

function botStokWhBatal_() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('BOT_STOKWH')) return 'Tidak ada usulan stok WH yang menunggu.';
  props.deleteProperty('BOT_STOKWH');
  return 'Usulan stok WH dibuang, SALDO GUDANG tidak berubah.';
}

// ---- Fitur bot 26 Okt: site mangkrak, BOQ lewat 100%, pengingat WH + opname, rekap bulanan, backup mingguan. ----
// Pola "sekali saja": harian hanya yang BARU masuk daftar (state di Script Property), daftar lengkap tiap Senin.

// 'yyyyMMdd' -> jumlah hari sejak 1970 (untuk selisih hari).
function botHari_(key) { return Date.UTC(+key.slice(0, 4), +key.slice(4, 6) - 1, +key.slice(6, 8)) / 864e5; }

// Nomor WA dari daftar nama (BOT_TIM / BOT_WH) yang cocok dengan teks PIC, '' bila tidak ada.
function botNoPic_(pic, tim) {
  var b = String(pic || '').toLowerCase().trim(), no = '';
  if (b) Object.keys(tim).forEach(function (n) { var a = n.toLowerCase(); if (a.indexOf(b) >= 0 || b.indexOf(a) >= 0) no = tim[n]; });
  return no;
}

// DATA BASE (Portal FTTH): nama site (huruf kecil) -> true bila semua SOW-nya RFS / Drop (pekerjaan sudah selesai).
function botSiteSelesai_() {
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('DATA BASE'), out = {};
  if (!sh || sh.getLastRow() < 3) return out;
  var vals = sh.getRange(1, 1, sh.getLastRow(), Math.min(sh.getLastColumn(), 40)).getValues(), cName = -1, cSt = -1, hr = -1;
  for (var i = 0; i < Math.min(5, vals.length); i++) {
    var head = vals[i].map(normHeader_);
    if (cName < 0 && head.indexOf('name') >= 0) { cName = head.indexOf('name'); hr = i; }
    if (cSt < 0 && head.indexOf('implementation status') >= 0) { cSt = head.indexOf('implementation status'); hr = Math.max(hr, i); }
  }
  if (cName < 0 || cSt < 0) return out;
  for (var r = hr + 1; r < vals.length; r++) {
    var n = siteName_(vals[r][cName]).toLowerCase(), st = String(vals[r][cSt] || '').trim().toLowerCase();
    if (!n) continue;
    var done = /^(rfs|drop|done|selesai)/.test(st);
    out[n] = n in out ? out[n] && done : done;
  }
  return out;
}

// 2. Site mangkrak: site yang laporan terakhirnya 3-30 hari lalu dan belum RFS / Drop di DATA BASE. Tag PIC terakhir.
// Jadwal 07:05 mengingatkan satu kali per masa diam (BOT_MANGKRAK); Senin ('senin') diulang untuk site yang belum
// dikonfirmasi. Site yang dikonfirmasi (!ok / !tunda) tidak diingatkan sampai ada Daily Report baru.
// Perintah admin "mangkrak" (semua = true) menampilkan semuanya, termasuk yang sudah dikonfirmasi.
function botSiteTerakhir_() {
  var last = {};
  botDailyRows_().forEach(function (r) {
    if (!r.day || !r.site) return;
    var k = r.site.toLowerCase(), d = botHari_(botDmyKey_(r.day));
    if (!last[k] || d >= last[k].d) last[k] = { d: d, day: r.day, site: r.site, pic: r.pic || (last[k] && last[k].pic) || '' };
  });
  return last;
}

function botTundaList_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('BOT_TUNDA') || '{}'); } catch (e) { return {}; }
}

function botMangkrak_(now, semua) {
  var props = PropertiesService.getScriptProperties(), today = botHari_(botWita_(now, 'yyyyMMdd'));
  var last = botSiteTerakhir_(), selesai = botSiteSelesai_(), tim = botTim_(), tunda = botTundaList_();   // botSiteTerakhir_ ikut konteks grup
  var lama = {}, list = [], ditunda = [], mentions = [], kunci = 'BOT_MANGKRAK' + (BOT_GRUP_CTX_ ? '_' + BOT_GRUP_CTX_.toUpperCase() : '');
  try { lama = JSON.parse(props.getProperty(kunci) || '{}'); } catch (e) {}
  var baru = {};
  Object.keys(last).sort().forEach(function (k) {
    var x = last[k], idle = today - x.d;
    if (idle < 3 || idle > 30 || selesai[k]) return;
    baru[k] = x.day;
    if (tunda[k] && tunda[k].day === x.day) {   // dikonfirmasi sejak laporan terakhir ini
      if (semua === true) ditunda.push('- ' + x.site + ': ' + idle + ' hari (' + tunda[k].alasan + ')');
      return;
    }
    if (!semua && lama[k] === x.day) return;   // sudah pernah diingatkan untuk masa diam yang sama
    var no = botNoPic_(x.pic, tim);
    if (no && mentions.indexOf(no) < 0) mentions.push(no);
    list.push('- ' + x.site + ': ' + idle + ' hari tanpa laporan (terakhir ' + x.day + (x.pic ? ', ' + (no ? '@' + no : x.pic) : '') + ')');
  });
  if (semua !== true || !props.getProperty(kunci)) props.setProperty(kunci, JSON.stringify(baru));
  if (!list.length && !ditunda.length) return null;
  var s = ['🚧 *Site tanpa laporan* ' + botWita_(now, 'dd/MM/yyyy') + (semua ? ' (daftar lengkap)' : '')].concat(list);
  if (ditunda.length) s = s.concat(['', '✅ *Sudah dikonfirmasi*'], ditunda);
  if (list.length) s.push('', '> Mohon konfirmasi: balas \\`!ok <nama site> [alasan]\\`, mis. \\`!ok EMR-32739 menunggu izin\\`. Yang belum dikonfirmasi diulang tiap Senin.');
  return { text: s.join('\n'), mentions: semua === true ? [] : mentions };
}

// !ok <site> [alasan] / !tunda <site> <alasan> | !ok (daftar) | !ok hapus <site>
// Site yang dikonfirmasi tidak diingatkan "tanpa laporan" (juga di daftar Senin) sampai ada Daily Report baru
// (konfirmasi terikat ke tanggal laporan terakhir). !ok: alasan boleh kosong; !tunda: alasan wajib.
function botTunda_(arg, who, ok) {
  var c = ok ? 'ok' : 'tunda';
  var props = PropertiesService.getScriptProperties(), tunda = botTundaList_(), last = botSiteTerakhir_(), m;
  // bersihkan penundaan yang sudah tidak berlaku (sudah ada laporan baru)
  Object.keys(tunda).forEach(function (k) { if (!last[k] || last[k].day !== tunda[k].day) delete tunda[k]; });
  var cari = function (kata) {
    kata = kata.toLowerCase();
    return Object.keys(last).filter(function (k) { return k.indexOf(kata) >= 0; });
  };
  var simpan = function () { props.setProperty('BOT_TUNDA', JSON.stringify(tunda)); };
  if (!arg) {
    simpan();
    var ks = Object.keys(tunda).sort();
    return ks.length ? ['✅ *Site tanpa laporan yang sudah dikonfirmasi*'].concat(ks.map(function (k) { return '- ' + tunda[k].site + ': ' + tunda[k].alasan + ' _(' + tunda[k].by + ', ' + tunda[k].tgl + ')_'; })).join('\n')
      : 'Belum ada site yang dikonfirmasi. Contoh: \\`!' + c + ' EMR-32739 menunggu izin\\`.';
  }
  if ((m = arg.match(/^(hapus|batal)\s+(.+)$/i))) {
    var h = Object.keys(tunda).filter(function (k) { return k.indexOf(m[2].trim().toLowerCase()) >= 0; });
    if (!h.length) return 'Tidak ada site terkonfirmasi yang memuat "' + m[2].trim() + '".';
    h.forEach(function (k) { delete tunda[k]; });
    simpan();
    return 'Konfirmasi dibatalkan, site kembali diingatkan:\n' + h.map(function (k) { return '- ' + last[k].site; }).join('\n');
  }
  // Nama site = kata-kata awal sebanyak mungkin yang masih cocok dengan satu site; sisanya alasan.
  var w = arg.split(/\s+/), kena = [], n;
  for (n = w.length; n >= 1; n--) { kena = cari(w.slice(0, n).join(' ')); if (kena.length) break; }
  if (!kena.length) return 'Site "' + w[0] + '" tidak ditemukan di Daily Report. Tulis sebagian nama site, mis. \\`!' + c + ' EMR-32739 menunggu izin\\`.';
  if (kena.length > 1) return 'Ada ' + kena.length + ' site yang cocok, tulis lebih lengkap:\n' + kena.slice(0, 5).map(function (k) { return '- ' + last[k].site; }).join('\n');
  var k = kena[0], alasan = w.slice(n).join(' ').trim();
  if (!alasan && !ok) return 'Tulis alasannya juga, mis. \\`!tunda ' + w.slice(0, n).join(' ') + ' menunggu izin\\`.';
  alasan = alasan || 'OK';
  tunda[k] = { site: last[k].site, day: last[k].day, alasan: alasan.slice(0, 200), by: String(who || '').slice(0, 40), tgl: botWita_(Date.now(), 'dd/MM') };
  simpan();
  return '✅ ' + last[k].site + ' dikonfirmasi' + (tunda[k].alasan === 'OK' ? '' : ': ' + tunda[k].alasan) + '.\nTidak diingatkan lagi (juga di daftar Senin) sampai ada Daily Report baru.';
}

// 8. BOQ lewat 100%: Total Daily Report > Plan MASTER BOQ, per site + SOW + item. Ke chat pribadi pemilik tiap Senin 07:05.
// Site yang sudah dibalas "<site> ok" oleh pemilik (BOT_BOQ_OK) tidak dilaporkan lagi.
function botBoqItems_() {
  var bsh = boqSheet_(), bh = sheetHeader_(bsh), bdata = boqData_(bsh, bh), bmats = materialCols_(bh);
  var dsh = dailySheet_(), dh = sheetHeader_(dsh), dmats = materialCols_(dh), last = dsh.getLastRow(), tot = {}, out = [];
  var cN = dh.idx['cluster name'], cS = dh.idx['sow'];
  if (last >= 2) dsh.getRange(2, 1, last - 1, dh.width).getValues().forEach(function (r) {
    var k = totalsClusterKey_(r[cN]) + '|' + ((cS === undefined ? '' : normSow_(r[cS])) || sowFromId_(r[cN]) || 'Cluster');
    var t = tot[k] = tot[k] || {};
    dmats.forEach(function (m) { var v = cellNumber_(r[m.idx]); if (v) t[m.col] = (t[m.col] || 0) + v; });
  });
  var bN = bh.idx['cluster name'], bS = bh.idx['sow'];
  bdata.forEach(function (row) {
    var name = siteName_(row[bN]), sow = normSow_(row[bS]) || 'Cluster', t = tot[name.toLowerCase() + '|' + sow];
    if (!name || !t) return;
    bmats.forEach(function (m) {
      var p = cellNumber_(row[m.idx]), v = t[m.col] || 0;
      if (p && v > p) out.push({ name: name, line: '- ' + name + ' (' + sow + ') ' + botMatTitle_(m.col) + ': ' + botNum_(v) + ' / plan ' + botNum_(p) + ' (' + Math.round(v / p * 100) + '%)' });
    });
  });
  return out;
}

function botBoqOkData_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('BOT_BOQ_OK') || '{}'); } catch (e) { return {}; }
}

function botBoqLewat_(now) {
  var ok = botBoqOkData_(), skip = {};
  var list = botBoqItems_().filter(function (x) { if (ok[x.name.toLowerCase()]) { skip[x.name] = 1; return false; } return true; });
  var nSkip = Object.keys(skip).length;
  if (!list.length) return null;
  return ['📐 *Realisasi melebihi Plan BOQ* ' + botWita_(now, 'dd/MM/yyyy')].concat(list.map(function (x) { return x.line; }))
    .concat(['Cek Daily Report (salah ketik?) atau perbarui Plan di BOQ Plan.',
      '> Kalau sudah dicek, balas \\`<nama site> ok\\` supaya site itu tidak dilaporkan lagi.'])
    .concat(nSkip ? ['(' + nSkip + ' site sudah di-OK tidak ditampilkan; ketik \\`boq ok\\` untuk daftar)'] : []).join('\n').slice(0, 3800);
}

// "<site> ok" / "boq ok <site>" : site itu tidak dilaporkan lagi di BOQ melebihi Plan. "boq ok" = daftar, "boq ok hapus <site>" = batalkan.
function botBoqOk_(arg) {
  var props = PropertiesService.getScriptProperties(), ok = botBoqOkData_(), m;
  var simpan = function () { props.setProperty('BOT_BOQ_OK', JSON.stringify(ok)); };
  if (!arg) {
    var ks = Object.keys(ok);
    return ks.length ? ['*Site yang sudah di-OK* (tidak dilaporkan di BOQ melebihi Plan)'].concat(ks.map(function (k) { return '- ' + ok[k]; }))
      .concat(['Batalkan dengan \\`boq ok hapus <nama site>\\`.']).join('\n') : 'Belum ada site yang di-OK. Balas \\`<nama site> ok\\` setelah dicek.';
  }
  var words = function (t) { return t.toLowerCase().split(/\s+/).filter(Boolean); };
  var cocok = function (names, t) { var w = words(t); return names.filter(function (n) { return w.every(function (x) { return n.toLowerCase().indexOf(x) >= 0; }); }); };
  if ((m = arg.match(/^hapus\s+(.+)$/i))) {
    var hit0 = cocok(Object.keys(ok).map(function (k) { return ok[k]; }), m[1]);
    if (hit0.length !== 1) return hit0.length ? 'Lebih dari satu site cocok: ' + hit0.join(', ') + '. Perjelas namanya.' : 'Site "' + m[1] + '" tidak ada di daftar OK.';
    delete ok[hit0[0].toLowerCase()]; simpan();
    return 'Siap, ' + hit0[0] + ' dilaporkan lagi kalau melebihi Plan BOQ.';
  }
  var names = [];
  botBoqItems_().forEach(function (x) { if (names.indexOf(x.name) < 0) names.push(x.name); });
  var hit = cocok(names, arg), exact = hit.filter(function (n) { return n.toLowerCase() === arg.toLowerCase().trim(); });
  if (exact.length) hit = exact;
  if (!hit.length) return 'Tidak ada site yang melebihi Plan BOQ dengan nama "' + arg + '". Ketik \\`boq\\` untuk daftar.';
  if (hit.length > 1) return ['Lebih dari satu site cocok, perjelas namanya:'].concat(hit.slice(0, 10).map(function (n) { return '- ' + n; })).join('\n');
  ok[hit[0].toLowerCase()] = hit[0]; simpan();
  return '✅ ' + hit[0] + ' di-OK, tidak dilaporkan lagi di BOQ melebihi Plan. Batalkan dengan \\`boq ok hapus ' + hit[0].toLowerCase() + '\\`.';
}

// 12 + 17. Tim WH: Senin pengingat kirim Excel stok, tanggal 28 pengingat stok opname, tanggal 1 tagih file opname.
function botWhTim_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('BOT_WH') || '{}'); } catch (e) { return {}; }
}

function botWhIngat_(now) {
  var tgl = Number(botWita_(now, 'd')), senin = Number(botWita_(now, 'u')) === 1, wh = botWhTim_();
  var tag = Object.keys(wh).map(function (n) { return '@' + wh[n]; }).join(' '), mentions = Object.keys(wh).map(function (n) { return wh[n]; });
  var bulanLalu = botWita_(now - 2 * 864e5, 'MM/yyyy'), s;
  if (tgl === 1) s = ['📦 *Stok Opname ' + bulanLalu + '*', 'Mohon kirim Excel hasil stok opname akhir bulan ke grup ini dengan caption \\`!stokwh\\`.'];
  else if (tgl === 28) s = ['📦 *Persiapan Stok Opname Akhir Bulan*', 'Mohon jadwalkan opname fisik gudang di akhir bulan ini. File hasilnya dikirim tanggal 1 dengan caption \\`!stokwh\\`.'];
  else if (senin) s = ['📥 *Update Stok Gudang Mingguan*', 'Mohon kirim Excel stok gudang terbaru ke grup ini dengan caption \\`!stokwh\\` supaya saldo portal tetap sesuai.'];
  else return null;
  if (tag) s.push('', tag);
  return { text: s.join('\n'), mentions: mentions };
}

// 14. Rekap bulanan (tanggal 1 pagi, ke grup): bulan lalu. Isi sama dengan rekap mingguan.
// Perintah (grup dengan !, dan chat admin): bulanan [sow] [kota] [bulan] (juga mingguan, rekap)
//   sow   = cluster | subfeeder (sf) | mainfeeder (mf) | hubfeeder (hf) | uplink | fwa -> hanya site SOW itu
//         = sow -> ringkasan per SOW (jumlah site, laporan, total pemakaian per SOW) dalam satu balasan
//   kota  = kolom KOTA DATA BASE (boleh beberapa kata / singkatan: hulu sungai, hst, batola); kalsel/kalbar = Region
//         = kota -> ringkasan per kota; kota sow -> tiap kota dirinci per SOW
//   bulan = ini | lalu | 10 | 10/2026 | okt | okt 2026 (tanpa bulan = bulan lalu, sama dengan kiriman tanggal 1)
var BOT_SOW_ALIAS_ = { sf: 'Subfeeder', sub: 'Subfeeder', mf: 'Mainfeeder', main: 'Mainfeeder', hf: 'Hubfeeder', hub: 'Hubfeeder',
  cl: 'Cluster', klaster: 'Cluster', ul: 'Uplink' };
var BOT_SOW_URUT_ = ['Cluster', 'Subfeeder', 'Mainfeeder', 'Hubfeeder', 'Uplink', 'FWA'];
// Singkatan kota (kolom KOTA di DATA BASE). Region (wilayah besar) lewat kalsel / kalbar.
var BOT_KOTA_ALIAS_ = { bjm: 'banjarmasin', banjar: 'banjarmasin', ptk: 'pontianak', bjb: 'banjarbaru', mtp: 'martapura',
  batola: 'barito kuala', hst: 'hulu sungai tengah', tala: 'tanah laut' };
var BOT_REGION_ALIAS_ = { kalsel: 'Banjarmasin', kalbar: 'Pontianak' };

// ===================== GRUP WA PER REGION (perintah "grup") =====================
// Script Property BOT_GRUP_REGION = {"Pontianak": "<nama grup WA>"}. Selama kosong, semua seperti biasa (satu grup).
// Script Property BOT_GRUP_OFF = {"Pontianak": true} (atau "__utama__": true) untuk mematikan IRIS sementara di grup tertentu
// tanpa menghapus pengaturan grup dan tanpa melempar laporan region itu ke grup utama.
// Bila diisi: laporan, cek, BA, revisi, dan jadwal grup untuk site region itu dikirim ke grup region (field "grup" di
// antrean; gateway mencari grup dari namanya). Site region lain tetap ke grup utama (config.json gateway), yang dianggap
// region BOT_REGION (bawaan Banjarmasin). Perintah dari grup region otomatis tersaring ke region itu (BOT_GRUP_CTX_).
// Gateway lama yang belum mengenal "grup" tetap mengirim semuanya ke grup utama.
var BOT_GRUP_CTX_ = null;   // null = tanpa saringan grup; '' = grup utama; 'Pontianak' = grup region

function botGrupMap_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('BOT_GRUP_REGION') || '{}') || {}; } catch (e) { return {}; }
}
function botGrupOffMap_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty('BOT_GRUP_OFF') || '{}') || {}; } catch (e) { return {}; }
}
function botGrupOffKey_(ctx) {
  var c = String(ctx || '').trim();
  return c ? c.toLowerCase() : '__utama__';
}
function botGrupMati_(ctx) {
  var m = botGrupOffMap_(), k = botGrupOffKey_(ctx);
  return Object.keys(m).some(function (x) { return m[x] && x.toLowerCase() === k; });
}
function botGrupSetOff_(ctx, mati) {
  var props = PropertiesService.getScriptProperties(), m = botGrupOffMap_(), k = botGrupOffKey_(ctx);
  Object.keys(m).forEach(function (x) { if (x.toLowerCase() === k) delete m[x]; });
  if (mati) m[ctx ? String(ctx).trim() : '__utama__'] = true;
  if (Object.keys(m).length) props.setProperty('BOT_GRUP_OFF', JSON.stringify(m));
  else try { props.deleteProperty('BOT_GRUP_OFF'); } catch (e) {}
}
function botGrupAktif_() { return Object.keys(botGrupMap_()).length > 0; }
// Nama region (dari DATA BASE) -> kunci grup region yang diatur ('' = grup utama).
function botGrupDariRegion_(region, map) {
  var r = String(region || '').trim().toLowerCase();
  if (!r) return '';
  map = map || botGrupMap_();
  return Object.keys(map).filter(function (k) { return k.toLowerCase() === r; })[0] || '';
}
// Site (nama + SOW) -> kunci grup region ('' = grup utama, juga bila belum ada grup region).
function botGrupSite_(name, sow, km) {
  var map = botGrupMap_();
  if (!Object.keys(map).length || !name) return '';
  km = km || botKotaMap_();
  var n = botNamaKey_(siteName_(name)), sw = String(sow || '').trim().toLowerCase();
  return botGrupDariRegion_(km.regKey[n + '|' + sw] || km.regName[n] || '', map);
}
function botGrupNama_(ctx) {
  return ctx || PropertiesService.getScriptProperties().getProperty('BOT_REGION') || 'Banjarmasin';
}
// Grup tiap anggota tim: atur manual (BOT_TIM_GRUP) atau dari region site yang paling sering dilaporkan 45 hari terakhir.
function botTimGrupSemua_() {
  var tim = botTim_(), names = Object.keys(tim), out = {}, hit = {}, atur = {};
  try { atur = JSON.parse(PropertiesService.getScriptProperties().getProperty('BOT_TIM_GRUP') || '{}') || {}; } catch (e) {}
  if (!names.length) return out;
  var sh = dailySheet_(), h = sheetHeader_(sh), last = sh.getLastRow(), batas = botWita_(Date.now() - 45 * 864e5, 'yyyyMMdd');
  if (last >= 2 && botGrupAktif_()) {
    var c = { t: h.idx['tanggal'], ts: h.idx['timestamp'], n: h.idx['cluster name'], s: h.idx['sow'], p: h.idx['pic'] }, km = botKotaMap_();
    sh.getRange(2, 1, last - 1, h.width).getValues().forEach(function (r) {
      var d = botDmy_(r[c.t]) || botDmy_(r[c.ts]), pic = String(r[c.p] || '').trim().toLowerCase();
      if (!d || botDmyKey_(d) < batas || !pic) return;
      var g = botGrupSite_(r[c.n], c.s === undefined ? '' : r[c.s], km);
      names.forEach(function (nm) {
        var k = nm.toLowerCase();
        if (pic.indexOf(k) < 0 && k.indexOf(pic) < 0) return;
        hit[nm] = hit[nm] || {};
        hit[nm][g] = (hit[nm][g] || 0) + 1;
      });
    });
  }
  names.forEach(function (nm) {
    if (atur[nm] !== undefined) { out[nm] = atur[nm]; return; }
    var best = '', n = 0;
    Object.keys(hit[nm] || {}).forEach(function (g) { if (hit[nm][g] > n) { n = hit[nm][g]; best = g; } });
    out[nm] = best;
  });
  return out;
}
// Tim yang di-tag di grup ctx (null = semua).
function botTimGrup_(ctx) {
  var tim = botTim_();
  if (ctx === null || ctx === undefined || !botGrupAktif_()) return tim;
  var g = botTimGrupSemua_(), out = {};
  Object.keys(tim).forEach(function (n) { if ((g[n] || '') === ctx) out[n] = tim[n]; });
  return out;
}

// grup | grup <region|utama> on|off | grup <region> <nama grup WA> | grup <region> hapus | grup <region> pic <nama> | grup <region|utama> tim <nama>
function botGrupCmd_(arg, p) {
  var props = PropertiesService.getScriptProperties(), map = botGrupMap_(), utama = botGrupNama_(''), m;
  var regions = [], km = botKotaMap_();
  Object.keys(km.regName).forEach(function (n) { var r = km.regName[n]; if (regions.indexOf(r) < 0) regions.push(r); });
  var grupAlias = { bjm: 'banjarmasin', ptk: 'pontianak' };
  var cariRegion = function (w) {
    w = String(w || '').toLowerCase();
    if (BOT_REGION_ALIAS_[w]) w = BOT_REGION_ALIAS_[w].toLowerCase();
    else if (grupAlias[w]) w = grupAlias[w];
    return regions.concat(Object.keys(map)).filter(function (r) { return r.toLowerCase() === w; })[0] || '';
  };
  // Pintasan dari dalam grup: "!grup off" / "!grup on" (otomatis berlaku untuk grup tempat perintah diketik).
  if ((m = arg.match(/^(on|nyala|nyalakan|aktif|aktifkan|off|mati|matikan)$/i)) && p && p.chat === 'group') {
    var curCtx = p.grup || '', matiCur = /^(off|mati|matikan)$/i.test(m[1]);
    botGrupSetOff_(curCtx, matiCur);
    var labelCur = curCtx ? 'region *' + curCtx + '*' : 'utama (*' + utama + '*)';
    return matiCur
      ? '🔴 *IRIS dimatikan* di grup ' + labelCur + '.\n> Jadwal, laporan otomatis, BA, dan balasan bot di grup ini dihentikan sementara (data portal tetap tersimpan). Nyalakan lagi: ' + waKode_('!grup ' + (curCtx ? curCtx.toLowerCase() : 'utama') + ' on')
      : '🟢 *IRIS diaktifkan kembali* di grup ' + labelCur + '.';
  }
  if ((m = arg.match(/^(\S+)\s+(on|nyala|nyalakan|aktif|aktifkan|off|mati|matikan)$/i))) {
    var wT = m[1], matiT = /^(off|mati|matikan)$/i.test(m[2]);
    var isUtamaT = /^(utama|bawaan|banjarmasin|kalsel|bjm)$/i.test(wT) || cariRegion(wT).toLowerCase() === utama.toLowerCase();
    var targetT = isUtamaT ? '' : cariRegion(wT);
    if (!isUtamaT && (!targetT || !map[targetT])) {
      return 'Grup region "' + wT + '" belum diatur. Daftar grup aktif: ' + (['utama'].concat(Object.keys(map)).join(', ')) + '.';
    }
    botGrupSetOff_(targetT, matiT);
    var labelT = targetT ? 'region *' + targetT + '* (' + map[targetT] + ')' : 'utama (*' + utama + '*)';
    return matiT
      ? '🔴 *IRIS dimatikan (OFF)* di grup ' + labelT + '.\n> Jadwal otomatis, laporan WA, BA, dan perintah bot di grup ini dihentikan sementara (pengaturan grup tetap tersimpan, data portal tetap aman di sheet & Drive).\n> Nyalakan lagi: ' + waKode_((p && p.chat === 'group' ? '!' : '') + 'grup ' + (targetT ? targetT.toLowerCase() : 'utama') + ' on')
      : '🟢 *IRIS diaktifkan (ON)* di grup ' + labelT + '.';
  }
  if ((m = arg.match(/^(\S+)\s+tim\s+(.+)$/i))) {
    var tim = botTim_(), nm = Object.keys(tim).filter(function (n) { return n.toLowerCase() === m[2].trim().toLowerCase(); })[0];
    if (!nm) return 'Nama "' + m[2].trim() + '" belum ada di daftar tim. Tambah dulu: ' + waKode_('tim <nama> <nomor WA>') + '.';
    var isUtamaTim = /^(utama|bawaan|banjarmasin|kalsel|bjm)$/i.test(m[1]) || cariRegion(m[1]).toLowerCase() === utama.toLowerCase();
    var tg = isUtamaTim ? '' : cariRegion(m[1]);
    if (tg && !map[tg]) return 'Grup region ' + tg + ' belum diatur. Atur dulu: ' + waKode_('grup ' + tg.toLowerCase() + ' <nama grup WA>') + '.';
    if (!tg && !isUtamaTim) return 'Region "' + m[1] + '" tidak dikenal.';
    var atur = {};
    try { atur = JSON.parse(props.getProperty('BOT_TIM_GRUP') || '{}') || {}; } catch (e) {}
    atur[nm] = tg;
    props.setProperty('BOT_TIM_GRUP', JSON.stringify(atur));
    return nm + ' sekarang di-tag di grup ' + (tg ? tg : 'utama (' + utama + ')') + ' untuk pengingat 17:30.';
  }
  if ((m = arg.match(/^(\S+)\s+pic\s+(.+)$/i))) {
    var rp = cariRegion(m[1]);
    if (!rp || !map[rp]) return 'Grup region "' + m[1] + '" belum diatur.';
    props.setProperty('BOT_PIC_' + rp.toUpperCase(), m[2].trim().slice(0, 60));
    return 'PIC Today\'s Plan grup ' + rp + ': ' + m[2].trim().slice(0, 60);
  }
  if ((m = arg.match(/^(\S+)\s+hapus$/i))) {
    var rh = cariRegion(m[1]);
    if (!rh || !map[rh]) return 'Grup region "' + m[1] + '" memang belum diatur.';
    delete map[rh];
    props.setProperty('BOT_GRUP_REGION', JSON.stringify(map));
    botGrupSetOff_(rh, false);
    return 'Grup region ' + rh + ' dihapus. Laporan dan jadwal region ' + rh + ' kembali ke grup utama.';
  }
  if ((m = arg.match(/^(\S+)\s+(.+)$/))) {
    var r = cariRegion(m[1]);
    if (!r) return 'Region "' + m[1] + '" tidak ada di kolom Region DATA BASE. Region yang ada: ' + (regions.join(', ') || '-') + '.';
    if (r.toLowerCase() === utama.toLowerCase()) return r + ' adalah region grup utama (grup di config.json gateway), tidak perlu diatur.';
    map[r] = m[2].trim().slice(0, 100);
    props.setProperty('BOT_GRUP_REGION', JSON.stringify(map));
    return '✅ Grup region ' + r + ': *' + map[r] + '*\nLaporan, cek Daily Report, BA, revisi, Today\'s Plan, pengingat 17:30, rekap Senin / tanggal 1, dan site tanpa laporan untuk region ' + r +
      ' sekarang dikirim ke grup itu. Pastikan nomor IRIS sudah jadi anggota grup dan namanya persis sama.\n> Butuh IRIS Gateway versi terbaru; gateway lama tetap mengirim ke grup utama.';
  }
  if (arg) return 'Contoh: ' + waKode_('grup ptk off') + ', ' + waKode_('grup ptk on') + ', ' + waKode_('grup pontianak Report Pontianak') + ', ' + waKode_('grup pontianak hapus') + ', ' + waKode_('grup pontianak pic Andi') + ', ' + waKode_('grup pontianak tim Andi') + '.';
  var timG = botTimGrupSemua_(), baris = ['*Grup WA per region*',
    '- ' + (botGrupMati_('') ? '🔴 *OFF*' : '🟢 aktif') + ' · Utama (' + utama + '): grup di config.json gateway'];
  Object.keys(map).sort().forEach(function (k) {
    baris.push('- ' + (botGrupMati_(k) ? '🔴 *OFF*' : '🟢 aktif') + ' · ' + k + ': *' + map[k] + '*' + (props.getProperty('BOT_PIC_' + k.toUpperCase()) ? ' · PIC ' + props.getProperty('BOT_PIC_' + k.toUpperCase()) : ''));
  });
  if (!Object.keys(map).length) baris.push('_Belum ada grup region. Semua laporan ke grup utama._', 'Atur: ' + waKode_('grup pontianak <nama grup WA>'));
  else {
    var per = {};
    Object.keys(timG).forEach(function (n) { var g = timG[n] || ''; (per[g] = per[g] || []).push(n); });
    baris.push('', '*Tim yang di-tag 17:30*');
    [''].concat(Object.keys(map).sort()).forEach(function (g) { baris.push('- ' + (g || 'Utama') + ': ' + ((per[g] || []).sort().join(', ') || '-')); });
    baris.push('> On/Off IRIS di grup: ' + waKode_('grup ptk off') + ' / ' + waKode_('grup ptk on') + ' (atau ' + waKode_('grup utama off') + ')');
    baris.push('> Pindah tim: ' + waKode_('grup pontianak tim <nama>') + ' / ' + waKode_('grup utama tim <nama>'));
  }
  return baris.join('\n');
}
function botJudulKota_(t) { return String(t || '').toLowerCase().replace(/\b[a-z]/g, function (c) { return c.toUpperCase(); }); }

// Kota = kolom KOTA di tab DATA BASE (Portal FTTH), bila kosong pakai Region.
// -> {byKey: {'nama|sow': kota}, byName: {'nama': kota}, regKey/regName: sama untuk Region, list: [kota...]}
function botKotaMap_() {
  var r = getSites_(), out = { byKey: {}, byName: {}, regKey: {}, regName: {}, list: [] };
  if (r.status !== 'success') return out;
  r.sites.forEach(function (x) {
    var kota = botJudulKota_(x.kota || x.region), reg = botJudulKota_(x.region);
    var n = botNamaKey_(x.name), k = n + '|' + String(x.sow).toLowerCase();
    if (kota) { out.byKey[k] = kota; if (!out.byName[n]) out.byName[n] = kota; if (out.list.indexOf(kota) < 0) out.list.push(kota); }
    if (reg) { out.regKey[k] = reg; if (!out.regName[n]) out.regName[n] = reg; }
  });
  out.list.sort();
  return out;
}
function botNamaKey_(n) { return String(n || '').toLowerCase().replace(/\s+/g, ' ').trim(); }

// Kota satu baris Daily Report ('' bila site tidak ada di DATA BASE / KOTA dan Region kosong).
function botRowKota_(r, c, km) {
  var n = botNamaKey_(siteName_(r[c.n])), sow = botRowSow_(r, c).toLowerCase();
  return km.byKey[n + '|' + sow] || km.byName[n] || '';
}
function botRowRegion_(r, c, km) {
  var n = botNamaKey_(siteName_(r[c.n])), sow = botRowSow_(r, c).toLowerCase();
  return km.regKey[n + '|' + sow] || km.regName[n] || '';
}
// Satu baris lolos filter sow / kota / region?
function botRowLolos_(r, c, f, km) {
  return (!f.sow || botRowSow_(r, c) === f.sow) && (!f.kota || botRowKota_(r, c, km) === f.kota) &&
    (!f.region || botRowRegion_(r, c, km) === f.region) &&
    (!botFilterGrup_(f) || botGrupSite_(r[c.n], botRowSow_(r, c), km) === BOT_GRUP_CTX_);
}
// Saringan konteks grup berlaku bila perintah datang dari grup (atau jadwal per grup) dan tidak menyebut kota / region / "semua".
function botFilterGrup_(f) { return BOT_GRUP_CTX_ !== null && !f.kota && !f.region && !f.semua; }

// Kata / frasa -> nama kota yang ada di DATA BASE ('' bila bukan kota). Boleh singkatan (bjm, hst, batola) atau awalan
// 3+ huruf (ponti, hulu sungai). Nama persis didahulukan, lalu awalan yang hanya cocok satu kota.
function botCariKota_(w, km) {
  w = BOT_KOTA_ALIAS_[w] || w;
  if (w.length < 3) return '';
  var cocok = km.list.filter(function (k) { return k.toLowerCase().indexOf(w) === 0; });
  var persis = cocok.filter(function (k) { return k.toLowerCase() === w; });
  return persis[0] || (cocok.length === 1 ? cocok[0] : '');
}

// Kata-kata filter -> {sow, kota, region, perSow, perKota, sisa: [kata yang tidak dikenali]}.
// Nama kota boleh beberapa kata (hulu sungai tengah, barito kuala); "kota sow" = per kota, tiap kota dirinci per SOW.
function botFilterSowKota_(words, km) {
  var f = { sow: '', kota: '', region: '', perSow: false, perKota: false, sisa: [] }, rest = [];
  for (var i = 0; i < words.length; i++) {
    var w = words[i], k = '', pakai = 1;
    if (w === 'sow') { f.perSow = true; continue; }
    if (w === 'kota' || w === 'region') { f.perKota = true; continue; }
    if (w === 'semua') { f.semua = true; continue; }
    if (w === 'per' || w === 'tiap' || w === 'dan') continue;
    if (BOT_REGION_ALIAS_[w]) { f.region = BOT_REGION_ALIAS_[w]; continue; }
    for (var n = Math.min(3, words.length - i); n >= 1 && !k; n--) {
      var frasa = words.slice(i, i + n).join(' ');
      if (n === 1 && (BOT_SOW_ALIAS_[frasa] || normSow_(frasa))) break;   // kata SOW bukan kota
      if ((k = botCariKota_(frasa, km))) pakai = n;
    }
    if (k) { f.kota = k; i += pakai - 1; }
    else if (words[i + 1] === 'feeder' && normSow_(w + 'feeder')) { f.sow = normSow_(w + 'feeder'); i++; }   // "sub feeder"
    else if (BOT_SOW_ALIAS_[w] || normSow_(w)) f.sow = BOT_SOW_ALIAS_[w] || normSow_(w);
    else rest.push(w);
  }
  if (rest.length) {
    var restSow = !f.sow ? (BOT_SOW_ALIAS_[rest.join(' ')] || normSow_(rest.join(' ')) || normSow_(rest.join(''))) : '';
    if (restSow) f.sow = restSow;
    else f.sisa = rest;
  }
  return f;
}

function botBulanan_(now, arg) {
  var d = new Date(now + 8 * 3600000), y = d.getUTCFullYear(), m = d.getUTCMonth();   // WITA, m = 0..11 bulan ini
  var bln = m - 1, thn = y, lain = [];
  String(arg || '').toLowerCase().replace(/[,]/g, ' ').split(/\s+/).filter(Boolean).forEach(function (w) {
    var t;
    if (w === 'ini') { bln = m; thn = y; }
    else if (w === 'lalu') { bln = m - 1; thn = y; }
    else if (w === 'bulan') { /* "bulan ini" / "bulan lalu" */ }
    else if ((t = w.match(/^(\d{1,2})(?:[\/\-.](\d{2}|\d{4}))?$/)) && Number(t[1]) >= 1 && Number(t[1]) <= 12) {
      bln = Number(t[1]) - 1; thn = t[2] ? (t[2].length === 2 ? 2000 + Number(t[2]) : Number(t[2])) : (bln > m ? y - 1 : y);
    }
    else if (/^\d{4}$/.test(w)) thn = Number(w);
    else if (BOT_BULAN_[w.slice(0, 3)] && /^[a-z]+$/.test(w) && botNamaBulan_(w) && !normSow_(w) && !BOT_SOW_ALIAS_[w] && !BOT_KOTA_ALIAS_[w]) {
      bln = BOT_BULAN_[w.slice(0, 3)] - 1; thn = bln > m ? y - 1 : y;
    }
    else lain.push(w);
  });
  var km = botKotaMap_(), f = botFilterSowKota_(lain, km);
  if (f.sisa.length) return botFilterSalah_('bulanan', f.sisa.join(' '), km);
  var start = Date.UTC(thn, bln, 1) - 8 * 3600000, end = Date.UTC(thn, bln + 1, 1) - 8 * 3600000 - 1;
  if (start > now) return 'Bulan ' + botWita_(start, 'MM/yyyy') + ' belum berjalan.';
  var judul = '📊 *REKAP BULANAN' + botLabelFilter_(f) + '* ' + botWita_(start, 'MM/yyyy') +
    (end > now ? ' _(s.d. ' + botWita_(now, 'dd/MM') + ')_' : '');
  return botRekapPeriode_(start, Math.min(end, now), judul, botOptFilter_(f, km));
}

// Balasan untuk kata filter yang tidak dikenal (bukan SOW, bukan kota).
function botFilterSalah_(cmd, kata, km) {
  return '"' + kata + '" bukan SOW atau kota yang dikenal.\nSOW: ' + BOT_SOW_URUT_.map(function (x) { return x.toLowerCase(); }).join(', ') +
    '\nKota: ' + (km.list.length ? km.list.map(function (x) { return x.toLowerCase(); }).join(', ') : '(kolom Region DATA BASE kosong)') +
    '\nContoh: ' + waKode_(cmd + ' cluster') + ' ' + waKode_(cmd + ' subfeeder pontianak') + (cmd === 'bulanan' ? ' ' + waKode_(cmd + ' sow') + ' ' + waKode_(cmd + ' kota') : '');
}

// 19. Backup mingguan (Minggu >= 22:00 WITA): salinan spreadsheet Portal FTTH dan Waspang ke folder Drive
// "Backup Portal BMI (otomatis)" milik akun yang menjalankan script; hanya salinan terbaru per spreadsheet disimpan
// (BOT_BACKUP_SIMPAN), salinan lama hasil backup ini dipindah ke Sampah. Dijalankan dari trigger cekGatewayBot, jadi tidak bergantung laptop.
var BOT_BACKUP_SIMPAN = 1;   // jumlah backup terbaru per spreadsheet yang disimpan (13 Nov 2026: dari 4)
function botBackup_(paksa) {
  var props = PropertiesService.getScriptProperties(), now = Date.now(), today = botWita_(now, 'yyyyMMdd');
  if (!paksa && (Number(botWita_(now, 'u')) !== 7 || botWita_(now, 'HH:mm') < '22:00' || props.getProperty('BOT_SENT_BACKUP') === today)) return '';
  props.setProperty('BOT_SENT_BACKUP', today);
  var folder = null, fid = props.getProperty('BOT_BACKUP_FOLDER');
  try { folder = fid && DriveApp.getFolderById(fid); if (folder && folder.isTrashed()) folder = null; } catch (e) { folder = null; }
  if (!folder) {
    folder = DriveApp.createFolder('Backup Portal BMI (otomatis)');
    props.setProperty('BOT_BACKUP_FOLDER', folder.getId());
  }
  var tgl = botWita_(now, 'yyyy-MM-dd'), hasil = [];
  [['FTTH', CONFIG.FTTH_SPREADSHEET_ID], ['Waspang', CONFIG.WASPANG_SPREADSHEET_ID]].forEach(function (x) {
    try {
      DriveApp.getFileById(x[1]).makeCopy('Backup ' + x[0] + ' ' + tgl, folder);
      var lama = [], it = folder.getFiles();
      while (it.hasNext()) { var f = it.next(); if (f.getName().indexOf('Backup ' + x[0] + ' ') === 0) lama.push(f); }
      lama.sort(function (a, b) { return b.getName() < a.getName() ? -1 : 1; }).slice(BOT_BACKUP_SIMPAN).forEach(function (f) { f.setTrashed(true); });
      hasil.push('✅ ' + x[0]);
    } catch (e) { hasil.push('❌ ' + x[0] + ': ' + String(e.message || e).slice(0, 120)); }
  });
  var text = '💾 *Backup mingguan* ' + tgl + '\n' + hasil.join('\n') + '\nFolder: ' + folder.getUrl() + '\n(hanya backup terbaru yang disimpan, yang lama ke Sampah)';
  var to = botOwnerJid_();
  if (to && !paksa) props.setProperty(WAQ_PREFIX_ + now + '_backup', JSON.stringify({ t: now, n: 0, last: 0, files: [], mentions: [], to: to, text: waText_(text) }));
  return text;
}

// backup bersih (pemilik): rapikan kedua folder backup sekarang, sisakan BOT_BACKUP_SIMPAN salinan terbaru per spreadsheet.
// Folder FTTH ("BMI-FTTH Backup", backup Senin dari Portal FTTH) milik akun yang sama dengan script ini.
function botBackupBersih_() {
  var props = PropertiesService.getScriptProperties(), baris = [], total = 0;
  function rapikan(folder, prefix, nama) {
    var all = [], it = folder.getFiles();
    while (it.hasNext()) { var f = it.next(); if (f.getName().indexOf(prefix) === 0) all.push(f); }
    all.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
    var buang = all.slice(BOT_BACKUP_SIMPAN);
    buang.forEach(function (f) { f.setTrashed(true); });
    total += buang.length;
    baris.push('- ' + nama + ': ' + (all.length ? 'terbaru ' + botWita_(all[0].getDateCreated().getTime(), 'dd/MM') : 'belum ada') + (buang.length ? ' · ' + buang.length + ' ke Sampah' : ''));
  }
  try {
    var fid = props.getProperty('BOT_BACKUP_FOLDER'), fw = fid && DriveApp.getFolderById(fid);
    if (fw && !fw.isTrashed()) { rapikan(fw, 'Backup FTTH ', 'Backup FTTH (Minggu)'); rapikan(fw, 'Backup Waspang ', 'Backup Waspang'); }
    else baris.push('- Folder Backup Portal BMI belum ada');
  } catch (e) { baris.push('- Backup Portal BMI: ' + String(e.message || e).slice(0, 100)); }
  try {
    var it = DriveApp.getFoldersByName('BMI-FTTH Backup');
    if (it.hasNext()) { var ff = it.next(); rapikan(ff, 'BACKUP FTTH Utama - ', 'Backup FTTH (Senin)'); rapikan(ff, 'BACKUP Gudang BMI - ', 'Backup Gudang BMI'); }
  } catch (e) { baris.push('- BMI-FTTH Backup: ' + String(e.message || e).slice(0, 100)); }
  return '🧹 *Backup dirapikan*\n' + baris.join('\n') + '\n' + (total ? total + ' file lama dipindah ke Sampah (bisa dipulihkan 30 hari).' : 'Tidak ada backup lama.');
}

// ---- Alarm gateway mati: trigger tiap 15 menit, email ke Script Property BOT_ALARM_EMAIL (WA ikut mati, jadi lewat email). ----
// Pasang sekali dari editor Apps Script: jalankan pasangAlarmGateway lalu setujui izin (trigger + kirim email).
// status [gateway] : ringkasan untuk admin. Balasan ini sendiri lewat laptop gateway, jadi kalau bot menjawab berarti gateway hidup;
// kalau gateway mati bot diam dan yang memberi tahu adalah email alarm (cekGatewayBot).
var BOT_JADWAL_NAMA_ = { PAGI: "Today's Plan", SIANG: 'Pengingat siang (bila ada yang belum)', SORE: 'Pengingat Daily Report', MALAM: 'Tag yang belum lapor 19:00', STOK: 'Stok menipis (admin)', MINGGU: 'Rekap mingguan',
  BULAN: 'Rekap bulanan', MANGKRAK: 'Site tanpa laporan', BOQ: 'BOQ melebihi Plan (admin)', WH: 'Pengingat tim WH', WHBASI: 'Cek Excel WH basi (admin)', TAGIHAN: 'Pengingat tagihan & BA Pekerjaan mandor (admin)' };

function botStatus_() {
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), now = Date.now();
  var today = botWita_(now, 'yyyyMMdd'), hm = botWita_(now, 'HH:mm'), lalu = function (ms) {
    var m = Math.round((now - ms) / 60000);
    return m < 60 ? m + ' menit lalu' : m < 2880 ? Math.round(m / 60) + ' jam lalu' : Math.round(m / 1440) + ' hari lalu';
  };
  var out = ['🟢 *Status gateway* ' + botWita_(now, 'dd/MM/yyyy HH:mm') + ' ' + BOT_TZ_.label];
  var cache = CacheService.getScriptCache();
  var seen = cache.get('wa_pc_seen'), seenMs = seen ? Date.parse(seen) : 0;
  out.push('Gateway: hidup (balasan ini lewat laptop gateway). Mode: ' + (waPcMode_() ? 'laptop' : String(all.WA_MODE || 'bukan laptop')) +
    '. Terakhir ambil antrean: ' + (seenMs ? botWita_(seenMs, 'HH:mm') + ' (' + lalu(seenMs) + ')' : 'belum tercatat / > 6 jam'));
  var fRole = cache.get('wa_active_role'), fPrim = null, fBak = null;
  try { fPrim = JSON.parse(cache.get('wa_primary_seen') || 'null'); } catch (e) {}
  try { fBak = JSON.parse(cache.get('wa_backup_seen') || 'null'); } catch (e) {}
  if (fPrim || fBak) {
    var fInfo = [];
    if (fPrim) fInfo.push('Utama (' + (fPrim.id || 'primary') + '): ' + lalu(fPrim.t));
    if (fBak) fInfo.push('Cadangan (' + (fBak.id || 'backup') + '): ' + lalu(fBak.t));
    out.push('Failover: ' + (fRole === 'backup' ? '⚡ *Cadangan sedang ambil alih*' : '🟢 Utama aktif') + ' · ' + fInfo.join(' · '));
  }
  var tunggu = 0, gagal = 0, nanti = 0, tertua = 0;
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(WAQ_PREFIX_) !== 0) return;
    var j; try { j = JSON.parse(all[k]); } catch (e) { return; }
    if (j.due && j.due > now) { nanti++; return; }
    tunggu++;
    if (j.n) gagal++;
    if (!tertua || j.t < tertua) tertua = j.t;
  });
  out.push('Antrean: ' + tunggu + ' pesan menunggu kirim' + (gagal ? ' (' + gagal + ' gagal, dicoba ulang; dibuang setelah ' + WAQ_MAX_TRY_ + 'x)' : '') +
    (tertua ? ', tertua ' + lalu(tertua) : '') + '; ' + nanti + ' pengingat terjadwal.');
  var jadwal = BOT_JADWAL_.filter(function (j) {
    return (!j.day || Number(botWita_(now, 'u')) === j.day) && (!j.days || j.days.indexOf(Number(botWita_(now, 'u'))) >= 0) && (!j.date || Number(botWita_(now, 'd')) === j.date);
  }).sort(function (a, b) { return a.from < b.from ? -1 : a.from > b.from ? 1 : 0; }).map(function (j) {
    var done = all['BOT_SENT_' + j.id] === today;
    return (done ? '✅ ' : hm >= j.until ? '❌ ' : '⏳ ') + j.from + ' ' + (BOT_JADWAL_NAMA_[j.id] || j.id) +
      (done ? '' : hm >= j.until ? ' (terlewat, gateway mati saat jadwal?)' : ' (belum)');
  });
  out.push('', '*Jadwal hari ini*' + (String(all.BOT_JADWAL || '').trim().toLowerCase() === 'off' ? ' (BOT_JADWAL=off, semua jadwal mati)' : ''));
  out = out.concat(jadwal);
  var email = String(all.BOT_ALARM_EMAIL || '').trim(), trig = null;
  try { trig = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'cekGatewayBot'; }); } catch (e) {}
  out.push('', '*Lainnya*',
    'Alarm email gateway mati: ' + (email ? email.replace(/^(.{3}).*@/, '$1***@') : 'BOT_ALARM_EMAIL belum diisi') +
      (trig === null ? '' : trig ? ', trigger aktif' : ', trigger BELUM dipasang (jalankan pasangAlarmGateway)') + (all.BOT_GW_DOWN === '1' ? ' (status terakhir: mati)' : ''),
    'Excel WH terakhir: ' + (Number(all.BOT_STOKWH_LAST) ? botWita_(Number(all.BOT_STOKWH_LAST), 'dd/MM/yyyy HH:mm') + ' (' + lalu(Number(all.BOT_STOKWH_LAST)) + ')' : 'belum tercatat'),
    'Backup terakhir: ' + (all.BOT_SENT_BACKUP ? all.BOT_SENT_BACKUP.replace(/^(\d{4})(\d{2})(\d{2})$/, '$3/$2/$1') : 'belum pernah'));
  var cek = wsHealth_(), err = wsErrHariIni_();
  out.push('', '*Kesehatan web & spreadsheet*');
  out = out.concat(cek.items.map(function (c) { return (c.ok ? '✅ ' : '❌ ') + c.nama + ': ' + c.info; }));
  out.push(err.n ? '⚠️ Error Portal Waspang hari ini: ' + err.n + 'x (3 terakhir):' : '✅ Tidak ada error hari ini');
  out = out.concat(err.items.slice(-3).map(function (x) { return '- ' + x.jam + ' ' + x.aksi + ': ' + x.pesan; }));
  var pl = Number(all.BOT_PULIH_LAST || 0);
  out.push('🔧 Pemulihan otomatis: ' + (pl ? 'cek terakhir ' + lalu(pl) : 'belum berjalan') + (all.BOT_PULIH_INFO ? ' · ' + all.BOT_PULIH_INFO : ''));
  return out.join('\n');
}

// ---- Cek kesehatan: buka tiap spreadsheet/folder yang dipakai portal dan baca data terakhirnya. ----
// -> {ok, masalah: [teks], items: [{nama, ok, info, ms}]}
function wsHealth_() {
  var items = [], now = Date.now(), cek = function (nama, fn) {
    var t0 = Date.now();
    try { items.push({ nama: nama, ok: true, info: fn(), ms: Date.now() - t0 }); }
    catch (e) { items.push({ nama: nama, ok: false, info: String(e.message || e).slice(0, 150), ms: Date.now() - t0 }); }
  };
  var lalu = function (ms) {
    var m = Math.round((now - ms) / 60000);
    return m < 60 ? m + ' menit lalu' : m < 2880 ? Math.round(m / 60) + ' jam lalu' : Math.round(m / 1440) + ' hari lalu';
  };
  var tab = function (ss, nama) { var sh = ss.getSheetByName(nama); if (!sh) throw new Error('tab ' + nama + ' tidak ada'); return sh; };
  cek('Spreadsheet Waspang', function () {
    var ss = getWaspangSpreadsheet_(), dr = tab(ss, 'DAILY REPORT EMR'), last = dr.getLastRow();
    tab(ss, 'MASTER BOQ CLUSTER');
    var t = last >= 2 ? dr.getRange(last, 1).getValue() : null, ms = t instanceof Date ? t.getTime() : 0;
    return 'Daily Report terakhir ' + (ms ? botWita_(ms, 'dd/MM HH:mm') + ' (' + lalu(ms) + ')' : 'tidak terbaca');
  });
  cek('Spreadsheet FTTH', function () {
    var ss = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID), ba = tab(ss, 'BA TRANSAKSI'), last = ba.getLastRow();
    ['DATA BASE', 'SALDO GUDANG', CONFIG.LOG_SHEET_NAME].forEach(function (n) { tab(ss, n); });
    var r = last >= 2 ? ba.getRange(last, 3, 1, 3).getDisplayValues()[0] : null;
    return 'BA terakhir ' + (r ? r[0] + ' ' + r[1] + ' (' + r[2] + ')' : 'tidak ada');
  });
  cek('Spreadsheet RPM BMI', function () {
    var ss = SpreadsheetApp.openById(CONFIG.SARAN_SPREADSHEET_ID);
    botBersihkanSungaiKupangBa100_(ss);
    var n = tab(ss, 'USERS').getLastRow() - 1;
    tab(ss, CONFIG.SARAN_SHEET_NAME);
    return n + ' akun login';
  });
  cek('Folder dokumentasi', function () { return DriveApp.getFolderById(CONFIG.DOKUMENTASI_FOLDER_ID).getName(); });
  var masalah = items.filter(function (c) { return !c.ok; }).map(function (c) { return c.nama + ': ' + c.info; });
  if (masalah.length) wsErrCatat_('CEK_KESEHATAN', masalah.join('; '));
  return { ok: !masalah.length, masalah: masalah, items: items };
}

// ---- Hitungan error Portal Waspang per hari (Script Property WS_ERR): jumlah + 5 pesan terakhir. ----
function wsErrCatat_(aksi, pesan) {
  try {
    var props = PropertiesService.getScriptProperties(), now = Date.now(), d = botWita_(now, 'yyyyMMdd'), j = null;
    try { j = JSON.parse(props.getProperty('WS_ERR') || 'null'); } catch (e) { j = null; }
    if (!j || j.d !== d) j = { d: d, n: 0, items: [] };
    j.n++;
    j.items.push({ jam: botWita_(now, 'HH:mm'), aksi: String(aksi || '-'), pesan: String(pesan || '').replace(/\s+/g, ' ').slice(0, 160) });
    j.items = j.items.slice(-5);
    props.setProperty('WS_ERR', JSON.stringify(j));
  } catch (e) { /* mencatat error tidak boleh membuat error baru */ }
}

function wsErrHariIni_() {
  var j = null;
  try { j = JSON.parse(PropertiesService.getScriptProperties().getProperty('WS_ERR') || 'null'); } catch (e) { j = null; }
  return j && j.d === botWita_(Date.now(), 'yyyyMMdd') ? j : { n: 0, items: [] };
}

function pasangAlarmGateway() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'cekGatewayBot') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('cekGatewayBot').timeBased().everyMinutes(15).create();
  cekGatewayBot();
  console.log('Alarm gateway terpasang, email ke: ' + (PropertiesService.getScriptProperties().getProperty('BOT_ALARM_EMAIL') || '(BOT_ALARM_EMAIL belum diisi)'));
}

function cekGatewayBot() {
  try { botBackup_(); } catch (e) { console.error('Backup mingguan: ' + e); }
  try { botPulih_(false); } catch (e) { console.error('Pemulihan otomatis: ' + e); }
  var props = PropertiesService.getScriptProperties();
  if (!waPcMode_()) return;
  var to = String(props.getProperty('BOT_ALARM_EMAIL') || '').trim();
  var cache = CacheService.getScriptCache(), now = Date.now();
  var seen = cache.get('wa_pc_seen'), seenMs = seen ? Date.parse(seen) : 0;
  var pSeen = null, bSeen = null;
  try { pSeen = JSON.parse(cache.get('wa_primary_seen') || 'null'); } catch (e) {}
  try { bSeen = JSON.parse(cache.get('wa_backup_seen') || 'null'); } catch (e) {}
  if (pSeen && pSeen.t > seenMs) seenMs = pSeen.t;
  if (bSeen && bSeen.t > seenMs) seenMs = bSeen.t;
  // Pantau kesehatan server cadangan (failover 2 arah): bila server utama hidup tetapi cadangan yang sudah terdaftar
  // tidak memberi detak jantung > 45 menit, beri tahu WA_OWNER sekali saja (dan kabari lagi saat kembali siaga).
  var bakId = String(props.getProperty('BOT_GW_BAK_ID') || '').trim();
  var primAlive = !!(pSeen && pSeen.t && now - pSeen.t < 15 * 60000);
  if (bakId && primAlive) {
    var bakDown = !(bSeen && bSeen.t && now - bSeen.t < 45 * 60000);
    var wasBakDown = props.getProperty('BOT_GW_BAK_DOWN') === '1';
    if (bakDown !== wasBakDown) {
      props.setProperty('BOT_GW_BAK_DOWN', bakDown ? '1' : '0');
      var ownerJ = botOwnerJid_();
      if (ownerJ) {
        var ketBak = bSeen && bSeen.t ? (' sejak ' + botWita_(bSeen.t, 'dd/MM HH:mm') + ' ' + BOT_TZ_.label) : ' (> 45 menit)';
        props.setProperty(WAQ_PREFIX_ + now + (bakDown ? '_bak_down' : '_bak_ok'), JSON.stringify({
          t: now, n: 0, last: 0, files: [], to: ownerJ, grup: '', mentions: [],
          text: waText_(bakDown
            ? ('⚠️ *Server Cadangan IRIS Tidak Siaga*\nPC cadangan (*' + bakId + '*) tidak terhubung' + ketBak + '. Server utama tetap berjalan normal, namun failover otomatis sementara tidak siaga.')
            : ('✅ *Server Cadangan IRIS Kembali Siaga*\nPC cadangan (*' + (bSeen.id || bakId) + '*) kembali online dalam mode standby. Failover 2 arah siap.'))
        }));
      }
    }
  }
  var down = !seenMs || now - seenMs > 15 * 60000, was = props.getProperty('BOT_GW_DOWN') === '1';
  if (down === was) return;
  props.setProperty('BOT_GW_DOWN', down ? '1' : '0');
  if (!to) return;
  var jam = botWita_(now, 'dd/MM/yyyy HH:mm') + ' ' + BOT_TZ_.label;
  if (down) MailApp.sendEmail(to, '⚠️ Gateway WA mati (' + jam + ')',
    'Laptop gateway WhatsApp tidak mengambil antrean sejak ' + (seenMs ? botWita_(seenMs, 'dd/MM HH:mm') + ' ' + BOT_TZ_.label : 'lebih dari 6 jam') + '.\n' +
    'Bot tidak membalas dan laporan menunggu di antrean (paling lama 3 hari).\n\nCek laptop: nyalakan, lalu jalankan gateway.');
  else MailApp.sendEmail(to, '✅ Gateway WA jalan lagi (' + jam + ')', 'Laptop gateway sudah mengambil antrean lagi. Laporan yang menunggu akan terkirim.');
}

// Satu baris per foto, mengikuti judul kolom tab LOG FOTO WASPANG.
function logWaspangPhotoToSheet_(payload, folderUrl, saved, waOk) {
  var lock = LockService.getScriptLock(), locked = false;
  try { locked = lock.tryLock(20000); } catch (le) {}
  try {
    if (!saved.length) return;
    var sh = sheetWithHeader_('LOG FOTO WASPANG', PHOTO_LOG_HEADER_), h = sheetHeader_(sh);
    var now = new Date(), tz = wsTz_();
    var cat = payload.mainCategory || '';
    var sub = cat === 'Elektrik' ? [payload.elektrikType, payload.fatId]
      : cat === 'Pole view' ? [payload.fatId || payload.progressText]
      : cat === 'Line' ? [payload.lineName] : [payload.progressText];
    var rows = saved.map(function (f) {
      return rowByHeader_(h, {
        'Timestamp': now,
        'Tanggal Pelaporan': "'" + Utilities.formatDate(now, tz.id, 'd/M/yyyy, HH.mm.ss') + ' ' + tz.label,
        'Site Name': cleanClusterNameForSync_(payload.siteName),
        'SOW': payload.sow || '',
        'Mandor': payload.mandor || '-',
        'Nama Waspang': payload.waspang || '',
        'Kategori Pekerjaan': cat,
        'Subfolder / FAT': sub.filter(Boolean).join(' / ') || '-',
        'Nama File': f.name,
        'Koordinat GPS': payload.gps || '-',
        'Link Maps': payload.mapsUrl || '-',
        'Link Foto Drive': f.url,
        'Link Folder Drive': folderUrl,
        'Catatan Lapangan': payload.notes || '',
        'Status WhatsApp': waOk === 'GRUP_OFF' ? 'GRUP_OFF' : (waOk ? 'SENT_WA' : 'GAGAL_WA')
      });
    });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
    SpreadsheetApp.flush();
    jurnalCatat_('LOG FOTO WASPANG', h, rows);
  } catch (err) {
    console.error('Log photo to sheet error: ' + err);
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (re) {} }
  }
}

// ===================== DAILY_REPORT =====================

// Sidik jari deterministik Daily Report untuk mencegah submit ganda (double-tap / retry jaringan 4G).
function dailyReportSig_(payload, sow) {
  var r = payload.report || {};
  var todayObj = payload.today || {};
  var items = Object.keys(todayObj).sort().map(function (k) {
    var v = Number(todayObj[k]) || 0;
    return v ? (k + '=' + v) : '';
  }).filter(Boolean).join(';');
  var raw = [
    dmyText_(r.tanggal),
    totalsClusterKey_(payload.cluster || ''),
    String(sow || '').toLowerCase(),
    String(r.pic || payload.by || '').trim().toLowerCase(),
    items || String(payload.text || '').replace(/\s+/g, ' ').trim().slice(0, 300),
    String(r.todayActivity || '').replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 120)
  ].join('|');
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, raw, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + ((b + 256) % 256).toString(16)).slice(-2); }).join('');
}

function sendDailyReportEMR_(payload) {
  var text = payload.text || '';
  if (!text) {
    return { status: 'error', message: 'Teks Daily Report kosong.' };
  }
  // Catat di tab DAILY REPORT EMR dan selaraskan angka Total dari server lebih dulu sebelum dikirim ke WhatsApp,
  // supaya laporan dari HP yang cache-nya kosong/usang tidak pernah mengirim Total = 0.
  var res;
  try {
    res = recordDailyReport_(payload);
    if (res && res.syncedText) text = res.syncedText;
  } catch (err) {
    console.error('Log daily report error: ' + err);
    res = { status: 'success', totalsError: err.toString() };
  }
  // Bila terdeteksi kirim ganda dalam 5 menit, jangan kirim pesan WA dobel lagi.
  if (res && res.duplicate) {
    res.waSent = true;
    return res;
  }
  var waOk = sendDailyReportToWhatsApp_(text, botGrupSite_(payload.cluster, (payload.report || {}).sow || payload.sow));
  res.waSent = waOk;
  if (waPcMode_()) try { botCekDaily_(payload); } catch (e) { console.error('Cek Daily Report: ' + e); }
  return res;
}

// Satu baris per Daily Report di tab DAILY REPORT EMR (kolom material berisi volume Today),
// lalu Total baru cluster itu dihitung dari tab yang sama.
function recordDailyReport_(payload) {
  var lock = LockService.getScriptLock();
  lock.waitLock(45000);   // tunggu sampai giliran menulis supaya barisnya tidak hilang
  try {
    var r = payload.report || {}, sh = dailySheet_(), cluster = payload.cluster, names = payload.names || {};
    var sow = r.sow || payload.sow || sowFromId_(cluster);
    var pObj = cluster ? boqPlanForCluster_(cluster, sow, payload.local, true) : null;
    var keys = (pObj ? pObj.items.map(function (it) { return it.key; }) : []).concat(payload.keys || []);
    // Anti-double-submit (idempotensi 5 menit): cegah 1 laporan tercatat & terkirim 2x saat tombol diketuk ganda atau jaringan retry.
    var sig = dailyReportSig_(payload, sow), dedupKey = 'dr_dedup_' + sig;
    var cache = CacheService.getScriptCache(), isDup = !!cache.get(dedupKey);
    if (!isDup && sh.getLastRow() >= 2) {
      var hChk = sheetHeader_(sh), lrChk = sh.getLastRow(), nChk = Math.min(3, lrChk - 1);
      var tail = sh.getRange(lrChk - nChk + 1, 1, nChk, hChk.width).getValues();
      var normTgl = function (v) { return botDmy_(v) || String(v || '').trim().replace(/^'/, ''); };
      var wantSite = totalsClusterKey_(cluster || ''), wantTgl = normTgl(r.tanggal);
      var wantPic = String(r.pic || payload.by || '').trim().toLowerCase();
      var wantRingk = payload.today ? todaySummary_(payload.today, names, keys) : '';
      var wantAct = String(r.todayActivity || '').replace(/\s+/g, ' ').trim().toLowerCase();
      var nowMs = Date.now();
      for (var di = tail.length - 1; di >= 0; di--) {
        var tr = tail[di], tsV = hChk.idx['timestamp'] !== undefined ? tr[hChk.idx['timestamp']] : null;
        var tsMs = tsV instanceof Date ? tsV.getTime() : 0;
        if (!tsMs || nowMs - tsMs > 180000) continue;
        var tSite = hChk.idx['cluster name'] !== undefined ? totalsClusterKey_(tr[hChk.idx['cluster name']]) : '';
        var tTgl = hChk.idx['tanggal'] !== undefined ? normTgl(tr[hChk.idx['tanggal']]) : '';
        var tPic = hChk.idx['pic'] !== undefined ? String(tr[hChk.idx['pic']] || '').trim().toLowerCase() : '';
        var tRingk = hChk.idx['ringkasan pencapaian'] !== undefined ? String(tr[hChk.idx['ringkasan pencapaian']] || '').trim() : '';
        var tAct = hChk.idx['today activity'] !== undefined ? String(tr[hChk.idx['today activity']] || '').replace(/\s+/g, ' ').trim().toLowerCase() : '';
        if (tSite === wantSite && tTgl === wantTgl && tPic === wantPic && tRingk === wantRingk && tAct === wantAct) { isDup = true; break; }
      }
    }
    if (isDup) {
      var curTotals = cluster ? clusterTotals_(sh, cluster, keys, sow, pObj).totals : {};
      var curSynced = payload.text ? syncReportTextTotals_(payload.text, curTotals, pObj) : '';
      return { status: 'success', duplicate: true, totals: curTotals, syncedText: curSynced };
    }
    if (cluster) addOpeningBalance_(sh, cluster, sow, payload.base, payload.by, names, pObj);
    // Hitung Total sebelum baris ini + Today baris ini untuk menyelaraskan teks laporan bila HP mengirim Total 0/usang.
    var preTotals = cluster ? clusterTotals_(sh, cluster, keys, sow, pObj).totals : {};
    var expectedTotals = {};
    Object.keys(preTotals).forEach(function (k) { expectedTotals[k] = preTotals[k]; });
    Object.keys(payload.today || {}).forEach(function (k) {
      expectedTotals[k] = Math.max(0, (expectedTotals[k] || 0) + (Number(payload.today[k]) || 0));
    });
    var ringkasanTeks = payload.report ? (r.ringkasan || '') : (payload.text || '');
    if (cluster && ringkasanTeks) ringkasanTeks = syncReportTextTotals_(ringkasanTeks, expectedTotals, pObj);
    var syncedText = payload.text ? syncReportTextTotals_(payload.text, expectedTotals, pObj) : '';
    appendDailyRow_(sh, {
      'Tanggal': dmyText_(r.tanggal),
      'Cluster Name': siteName_(cluster),
      'SOW': sow || '',
      'Start Implementation': dmyText_(r.startImpl),
      'Topology': r.topology || '',
      'Subcont': r.subcont || '-',
      'PIC': r.pic || payload.by || '',
      'Manpower': r.manpower || '',
      'Jam Kerja': r.jamKerja || '',
      'Ringkasan Pencapaian': payload.today ? todaySummary_(payload.today, names, keys) : '',
      'Today Activity': r.todayActivity || '',
      // Halaman lama belum mengirim rincian: simpan seluruh teks laporan.
      'Teks Laporan': ringkasanTeks
    }, payload.today, names);
    // Tulis kunci dedup SETELAH baris benar-benar tersimpan agar retry saat error sementara tidak menjatuhkan laporan.
    try { cache.put(dedupKey, '1', 300); } catch (ce) {}
    if (!cluster) return { status: 'success', syncedText: syncedText };
    wsDailyRowsMemo_ = {};   // baca ulang baris cluster, termasuk baris yang baru ditulis
    var finalTotals = clusterTotals_(sh, cluster, keys, sow, pObj).totals;
    // Total "sebelum + Today" bisa terlalu besar bila item ditandai Selesai tanpa angka (Total sebelum = volume Plan sebagai
    // perkiraan, lalu Today ikut ditambahkan). Total akhir dari sheet yang dipakai; Teks Laporan di baris baru diselaraskan.
    if (payload.text) syncedText = syncReportTextTotals_(payload.text, finalTotals, pObj);
    if (ringkasanTeks) {
      var hb = sheetHeader_(sh), cTk = hb.idx['teks laporan'], rowNo = sh.getLastRow();
      var teksAkhir = syncReportTextTotals_(ringkasanTeks, finalTotals, pObj);
      if (cTk !== undefined && teksAkhir !== ringkasanTeks) {
        var baru = sh.getRange(rowNo, 1, 1, hb.width).getValues()[0];
        if (totalsClusterKey_(baru[hb.idx['cluster name']]) === totalsClusterKey_(cluster)) {
          var kunci = jurnalKunci_('DAILY REPORT EMR', hb, baru);
          sh.getRange(rowNo, cTk + 1).setValue(teksAkhir);
          baru[cTk] = teksAkhir;
          try { jurnalTandai_(kunci, '', baru, hb); } catch (e) { console.error('Jurnal teks akhir: ' + e); }
        }
      }
    }
    invalidateClusterCache_(cluster, sow);
    putCachedClusterTotals_(cluster, sow, { found: true, totals: finalTotals });
    return { status: 'success', totals: finalTotals, syncedText: syncedText };
  } finally {
    lock.releaseLock();
  }
}

// ===================== NAMA CLUSTER =====================

function cleanClusterNameForSync_(raw) {
  return String(raw || '').replace(/[\u200B-\u200D\uFEFF\u2060]/g, '').trim();
}

// Id cluster di portal bisa diberi awalan SOW (mis. "SUBFEEDER - <nama>") bila satu nama punya beberapa SOW.
var SOW_PREFIX_RE_ = /^(subfeeder|fwa|mainfeeder|hubfeeder|uplink)(\s*-\s*|\s+)/i;

// Nama site seperti di DATA BASE (tanpa awalan SOW).
function siteName_(raw) {
  return cleanClusterNameForSync_(raw).replace(SOW_PREFIX_RE_, '').trim();
}

// Teks SOW -> Cluster, Subfeeder, Mainfeeder, Hubfeeder, Uplink atau FWA ('' bila tidak dikenali).
function normSow_(v) {
  var s = String(v || '').trim().toLowerCase();
  if (!s) return '';
  if (s.indexOf('subfeeder') >= 0 || s.indexOf('sub feeder') >= 0) return 'Subfeeder';
  if (s.indexOf('mainfeeder') >= 0 || s.indexOf('main feeder') >= 0) return 'Mainfeeder';
  if (s.indexOf('hubfeeder') >= 0 || s.indexOf('hub feeder') >= 0) return 'Hubfeeder';
  if (s.indexOf('uplink') >= 0 || s.indexOf('up link') >= 0) return 'Uplink';
  if (s.indexOf('fwa') >= 0) return 'FWA';
  if (s.indexOf('cluster') >= 0) return 'Cluster';
  return '';
}

// SOW dari awalan id ('' bila tanpa awalan).
function sowFromId_(raw) {
  var m = cleanClusterNameForSync_(raw).match(SOW_PREFIX_RE_);
  return m ? normSow_(m[1]) : '';
}

// ===================== DAFTAR SITE (tab DATA BASE di spreadsheet Portal FTTH) =====================
// Kolom Name dan SOW dicari dari baris judul (baris 1-5); setiap baris di bawahnya = satu site + SOW.
// Hasil disimpan 10 menit, jadi site baru di DATA BASE muncul di portal paling lama 10 menit kemudian.

function getSites_() {
  var cache = CacheService.getScriptCache(), hit = cache.get('database_sites_v2');
  if (hit) return { status: 'success', sites: JSON.parse(hit) };
  var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName('DATA BASE');
  if (!sh) return { status: 'error', message: 'Tab DATA BASE tidak ditemukan.' };
  var last = sh.getLastRow(), width = Math.min(sh.getLastColumn(), 40);
  if (last < 2 || width < 2) return { status: 'error', message: 'Tab DATA BASE kosong.' };
  var vals = sh.getRange(1, 1, last, width).getValues();
  var hr = -1, cName = -1, cSow = -1, cReg = -1, cKota = -1;
  for (var i = 0; i < Math.min(5, vals.length) && hr < 0; i++) {
    var head = vals[i].map(normHeader_);
    if (head.indexOf('name') >= 0 && head.indexOf('sow') >= 0) {
      hr = i; cName = head.indexOf('name'); cSow = head.indexOf('sow'); cReg = head.indexOf('region'); cKota = head.indexOf('kota');
    }
  }
  if (hr < 0) return { status: 'error', message: 'Kolom Name / SOW tidak ditemukan di tab DATA BASE.' };
  var sites = [], seen = {};
  for (var r = hr + 1; r < vals.length; r++) {
    var name = cleanClusterNameForSync_(vals[r][cName]).replace(/\s+/g, ' ');
    var sowRaw = String(vals[r][cSow] || '').trim();
    if (!name || !sowRaw) continue;
    var sow = normSow_(sowRaw) || sowRaw, k = name.toLowerCase() + '|' + sow.toLowerCase();
    if (seen[k]) continue;
    seen[k] = true;
    sites.push({ name: name, sow: sow, region: cReg >= 0 ? String(vals[r][cReg] || '').trim() : '', kota: cKota >= 0 ? String(vals[r][cKota] || '').trim() : '' });
  }
  if (!sites.length) return { status: 'error', message: 'Tab DATA BASE belum berisi site.' };
  try { var json = JSON.stringify(sites); cache.put('database_sites_v2', json, 600); cache.put('database_sites_page', json, 21600); } catch (e) {}
  return { status: 'success', sites: sites };
}

// Daftar site ikut di halaman, jadi pilihan cluster langsung terisi tanpa menunggu permintaan kedua ke server.
// Salinan 6 jam boleh sedikit lama: halaman tetap meminta GET_SITES di belakang dan memperbarui daftar bila berubah.
function withSites_(out) {
  try {
    var cache = CacheService.getScriptCache(), json = cache.get('database_sites_v2') || cache.get('database_sites_page');
    if (!json) {
      var r = getSites_();
      if (r.status !== 'success') return out;
      json = JSON.stringify(r.sites);
    }
    var tag = '<script>window.WS_SITES = ' + json.replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + ';</script>\n';
    out.setContent(out.getContent().replace('</head>', function () { return tag + '</head>'; }));
  } catch (e) {
    console.error('Daftar site di halaman: ' + e);
  }
  return out;
}

// ===================== BOQ PLAN & SELESAI (tab MASTER BOQ CLUSTER) =====================
// Satu baris per Cluster Name + SOW. Kolom material berisi volume plan (item per line dijumlahkan), Rincian Item
// berisi volume per item portal, dan Selesai berisi item yang sudah ditandai selesai ("-" = belum ada).
// Semua HP membaca plan dan status dari sini saat cluster dibuka. Angka material boleh diubah langsung di sheet.

function boqSheet_() {
  return getSheetCached_('MASTER BOQ CLUSTER', MASTER_BOQ_HEADER_);
}

function boqData_(sh, h) {
  if (wsBoqDataMemo_) return wsBoqDataMemo_;
  var last = sh.getLastRow();
  return (wsBoqDataMemo_ = last >= 2 ? sh.getRange(2, 1, last - 1, h.width).getValues() : []);
}

// Indeks baris (di data) untuk Cluster Name + SOW, -1 bila belum ada.
function boqRowIndex_(data, h, name, sow) {
  var cName = h.idx['cluster name'], cSow = h.idx['sow'];
  var n = cleanClusterNameForSync_(name).toLowerCase(), so = String(sow || 'Cluster').trim().toLowerCase();
  for (var i = 0; i < data.length; i++) {
    if (cleanClusterNameForSync_(data[i][cName]).toLowerCase() === n && String(data[i][cSow]).trim().toLowerCase() === so) return i;
  }
  return -1;
}

// Cluster yang belum ada ditambahkan di bawah tabel dengan No berikutnya.
function appendBoqRow_(sh, h, data, name, sow) {
  var cNo = h.idx['no'], row = [], maxNo = 0;
  for (var j = 0; j < h.width; j++) row.push('');
  data.forEach(function (d) { maxNo = Math.max(maxNo, Number(d[cNo]) || 0); });
  if (cNo !== undefined) row[cNo] = maxNo + 1;
  row[h.idx['cluster name']] = cleanClusterNameForSync_(name);
  row[h.idx['sow']] = String(sow || 'Cluster').trim();
  data.push(row);
  sh.getRange(data.length + 1, 1, 1, h.width).setValues([row]);
  wsBoqDataMemo_ = null;
  return data.length - 1;
}

// Tulis beberapa sel di satu baris ({indeks kolom: isi}); kolom yang berurutan ditulis sekaligus.
function writeCells_(sh, rowNum, rowData, cells) {
  var cols = Object.keys(cells).map(Number).sort(function (a, b) { return a - b; });
  for (var i = 0; i < cols.length;) {
    var j = i;
    while (j + 1 < cols.length && cols[j + 1] === cols[j] + 1) j++;
    var vals = [];
    for (var k = i; k <= j; k++) {
      vals.push(cells[cols[k]]);
      if (rowData) rowData[cols[k]] = cells[cols[k]];
    }
    sh.getRange(rowNum, cols[i] + 1, 1, vals.length).setValues([vals]);
    wsBoqDataMemo_ = null;
    i = j + 1;
  }
}

// [{col: judul normal, idx: indeks kolom, baseKey}] untuk kolom material yang ada di sheet.
function materialCols_(h) {
  var out = [], seen = {};
  Object.keys(MATERIAL_COLUMNS_).forEach(function (k) {
    var col = MATERIAL_COLUMNS_[k];
    if (h.idx[col] !== undefined && !seen[col]) { seen[col] = true; out.push({ col: col, idx: h.idx[col], baseKey: k }); }
  });
  return out;
}

// Angka di kolom material = patokan. part = {key: angka per item}; selisihnya masuk ke item pertama
// (bila berkurang, dikurangi berurutan mulai item pertama).
function splitCell_(part, ks, v) {
  var sum = 0;
  ks.forEach(function (k) { sum += part[k]; });
  var diff = v - sum;
  if (diff >= 0) { part[ks[0]] += diff; return part; }
  ks.forEach(function (k) {
    var d = Math.min(-diff, Math.max(0, part[k]));
    part[k] -= d;
    diff += d;
  });
  part[ks[0]] += diff;
  return part;
}

// Item BOQ Plan -> "pole_7_4=1; cable_24c_line_a=704; mat_17=5 @Kabel Drop|meter|Lain-lain"
// (nama, satuan dan kategori hanya ditulis untuk item di luar katalog material).
function planRincianText_(items) {
  return (items || []).filter(function (it) { return it && String(it.key || '').trim(); }).map(function (it) {
    var k = String(it.key).trim(), t = rincianKey_(k) + '=' + (Number(it.volume) || 0);
    if (!materialColumn_(k) && it.name) {
      t += ' @' + [it.name, it.unit || '', it.cat || ''].map(function (x) { return String(x).replace(/[;|@=]/g, ' ').trim(); }).join('|');
    }
    return t;
  }).join('; ');
}

function parsePlanRincian_(text) {
  var out = { vols: {}, meta: {}, order: [] };
  String(text || '').split(';').forEach(function (part) {
    var m = part.match(/^\s*([^=@]+?)\s*=\s*(-?\d+(?:\.\d+)?)\s*(?:@(.*))?$/);
    if (!m) return;
    var k = m[1];
    try { k = decodeURIComponent(k); } catch (e) {}
    if (!(k in out.vols)) { out.vols[k] = 0; out.order.push(k); }
    out.vols[k] += Number(m[2]);
    if (m[3]) {
      var p = m[3].split('|');
      out.meta[k] = { name: (p[0] || '').trim(), unit: (p[1] || '').trim(), cat: (p[2] || '').trim() };
    }
  });
  return out;
}

function parseDone_(v) {
  var t = String(v == null ? '' : v).trim();
  if (!t || t === '-') return [];
  return t.split(';').map(function (k) { return k.trim(); }).filter(Boolean);
}

// Plan satu baris. local = item BOQ Plan di HP ([{key, volume}], urutan plan): dipakai untuk membagi angka material
// yang belum punya Rincian Item (mis. diketik langsung di sheet) ke item per line yang sama dengan di HP.
// -> {found, items: [{key, volume, name?, unit?, cat?}], done: [key], doneSet}
function planFromRow_(h, row, local) {
  var cRin = h.idx['rincian item'], cDone = h.idx['selesai'], mats = materialCols_(h);
  var rin = cRin === undefined ? parsePlanRincian_('') : parsePlanRincian_(row[cRin]);
  var doneRaw = cDone === undefined ? '' : String(row[cDone] == null ? '' : row[cDone]).trim();
  var plan = { found: false, items: [], done: parseDone_(doneRaw), doneSet: doneRaw !== '' };
  var hasData = rin.order.length > 0 || mats.some(function (m) { return cellNumber_(row[m.idx]) !== 0; });
  // Rincian Item "-" tanpa angka material = plan dihapus RPM: HP lain ikut menghapus salinan plan-nya.
  if (!hasData && cRin !== undefined && String(row[cRin] == null ? '' : row[cRin]).trim() === '-') plan.cleared = true;
  if (!hasData) return plan;

  var localVol = {}, localKeys = [];
  (local || []).forEach(function (it) {
    var k = it && String(it.key || '').trim();
    if (!k) return;
    if (!(k in localVol)) { localVol[k] = 0; localKeys.push(k); }
    localVol[k] += Number(it.volume) || 0;
  });
  var vol = {}, order = [];
  function put(k, n) {
    if (!(k in vol)) { vol[k] = 0; order.push(k); }
    vol[k] += n;
  }
  function noColumn(k) {
    var col = materialColumn_(k);
    return !col || h.idx[col] === undefined;
  }
  // Item tanpa kolom material di sheet: angka dari Rincian Item. Baris yang belum punya Rincian Item (plan lama)
  // tidak bisa memuat item itu, jadi item tambahan yang sudah ada di HP tetap dipakai.
  if (rin.order.length) rin.order.forEach(function (k) { if (noColumn(k)) put(k, rin.vols[k]); });
  else localKeys.forEach(function (k) { if (noColumn(k) && localVol[k]) put(k, localVol[k]); });
  mats.forEach(function (m) {
    var v = cellNumber_(row[m.idx]), part = {};
    var ks = rin.order.filter(function (k) { return materialColumn_(k) === m.col; });
    if (ks.length) ks.forEach(function (k) { part[k] = rin.vols[k]; });
    else if (v) {
      ks = localKeys.filter(function (k) { return materialColumn_(k) === m.col; });
      ks.forEach(function (k) { part[k] = localVol[k]; });
      if (!ks.length) { ks = [m.baseKey]; part[m.baseKey] = 0; }
    }
    if (!ks.length) return;
    splitCell_(part, ks, v);
    ks.forEach(function (k) { put(k, part[k]); });
  });
  // Urutan: urutan Rincian Item, lalu item lain. Item bervolume 0 hanya dipertahankan bila tercatat di Rincian Item.
  var keys = rin.order.filter(function (k) { return k in vol; })
    .concat(order.filter(function (k) { return rin.order.indexOf(k) < 0; }));
  plan.found = true;
  plan.items = keys.filter(function (k) { return vol[k] !== 0 || (k in rin.vols); }).map(function (k) {
    var it = { key: k, volume: Math.round(vol[k] * 1000) / 1000 };
    if (rin.meta[k]) { it.name = rin.meta[k].name; it.unit = rin.meta[k].unit; it.cat = rin.meta[k].cat; }
    return it;
  });
  return plan;
}

// BOQ Plan dari portal (simpan manual atau impor Excel) menggantikan plan cluster itu: kolom material diisi ulang
// (material yang tidak ada di plan dikosongkan) dan Rincian Item ditulis. Tanda Selesai tidak berubah.
function syncMasterBoqToSheet_(clusters) {
  if (!clusters || !clusters.length) {
    return { status: 'error', message: 'Tidak ada data cluster untuk disinkronkan.' };
  }
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    var sh = boqSheet_(), h = sheetHeader_(sh), mats = materialCols_(h), cRin = h.idx['rincian item'];
    var data = boqData_(sh, h);

    clusters.forEach(function (cl) {
      var name = cleanClusterNameForSync_(cl.name || cl.fullName);
      var sow = String(cl.sow || 'Cluster').trim();
      if (!name) return;
      var items = (cl.items || []).filter(function (it) { return it && String(it.key || '').trim(); });
      var vols = {};
      items.forEach(function (it) { vols[it.key] = (vols[it.key] || 0) + (Number(it.volume) || 0); });
      var byCol = sumByMaterial_(vols);

      var r = boqRowIndex_(data, h, name, sow);
      if (r === -1) r = appendBoqRow_(sh, h, data, name, sow);
      var cells = {};
      mats.forEach(function (m) { cells[m.idx] = byCol[m.col] || ''; });
      if (cRin !== undefined) cells[cRin] = planRincianText_(items);
      writeCells_(sh, r + 2, data[r], cells);
      invalidateClusterCache_(name, sow);
    });

    return { status: 'success' };
  } catch (err) {
    return { status: 'error', message: err.toString() };
  } finally {
    lock.releaseLock();
  }
}

// RPM menghapus BOQ Plan satu cluster (mis. salah unggah). Site yang ada di DATA BASE: kolom material dikosongkan dan
// Rincian Item diisi "-" (tanda plan dihapus). Nama di luar DATA BASE (baris sisa impor yang salah): barisnya dihapus.
// Tanda Selesai dan DAILY REPORT EMR tidak berubah.
function deleteBoqPlan_(payload) {
  var s = wsSession_(payload.session);
  if (!s) return { status: 'error', message: 'Sesi habis. Buka Portal Waspang lagi dari Gateway.' };
  if (s.role !== 'rpm') return { status: 'error', message: 'Hanya akun RPM yang boleh menghapus BOQ Plan.' };
  var name = siteName_(payload.name || payload.cluster), sow = String(payload.sow || 'Cluster').trim();
  if (!name) return { status: 'error', message: 'Cluster kosong.' };
  var sites = getSites_(), key = name.replace(/\s+/g, ' ').toLowerCase(), so = (normSow_(sow) || sow).toLowerCase();
  var inDb = sites.status !== 'success' || sites.sites.some(function (x) { return x.name.toLowerCase() === key && x.sow.toLowerCase() === so; });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = boqSheet_(), h = sheetHeader_(sh), data = boqData_(sh, h);
    var r = boqRowIndex_(data, h, name, sow);
    if (r === -1) return { status: 'success', found: false, removedRow: false };
    if (!inDb) {
      sh.deleteRow(r + 2);
      wsBoqDataMemo_ = null;
      invalidateClusterCache_(name, sow);
      return { status: 'success', found: true, removedRow: true };
    }
    var cells = {};
    materialCols_(h).forEach(function (m) { cells[m.idx] = ''; });
    if (h.idx['rincian item'] !== undefined) cells[h.idx['rincian item']] = '-';
    writeCells_(sh, r + 2, data[r], cells);
    invalidateClusterCache_(name, sow);
    return { status: 'success', found: true, removedRow: false };
  } finally {
    lock.releaseLock();
  }
}

// Data satu cluster untuk portal: BOQ Plan + item Selesai (MASTER BOQ CLUSTER) dan Total (DAILY REPORT EMR).
function getClusterData_(payload) {
  var t0 = new Date().getTime();
  var name = cleanClusterNameForSync_(payload.name || payload.cluster);
  if (!name) return { status: 'error', message: 'Cluster kosong.' };
  var sow = payload.sow || sowFromId_(payload.cluster || name);
  var clusterKey = payload.cluster || name;

  // Jalur cepat dari cache bila tidak dipaksa (force !== true)
  if (!payload.force) {
    var cPlan = getCachedBoqPlan_(name, sow);
    var cTot = getCachedClusterTotals_(clusterKey, sow);
    if (cPlan && cTot) {
      return { status: 'success', plan: cPlan, found: cTot.found, totals: cTot.totals, cached: true, durMs: new Date().getTime() - t0 };
    }
  }

  var plan = boqPlanForCluster_(name, sow, payload.local, !!payload.force);
  var keys = plan.items.map(function (it) { return it.key; }).concat(payload.keys || []);
  var t = clusterTotals_(dailySheet_(), clusterKey, keys, sow, plan);

  putCachedClusterTotals_(clusterKey, sow, { found: t.found, totals: t.totals });
  return { status: 'success', plan: plan, found: t.found, totals: t.totals, cached: false, durMs: new Date().getTime() - t0 };
}

function boqPlanForCluster_(clusterOrName, sow, local, bypassCache) {
  var name = siteName_(clusterOrName);
  if (!name) return { found: false, items: [], done: [], doneSet: false };
  var hasLocal = !!(local && local.length);
  if (!bypassCache && !hasLocal) {
    var cached = getCachedBoqPlan_(name, sow);
    if (cached) return cached;
  }

  var sh = boqSheet_(), h = sheetHeader_(sh), data = boqData_(sh, h);
  var r = boqRowIndex_(data, h, name, sow || sowFromId_(clusterOrName));
  if (r === -1) {
    var emptyRes = { found: false, items: [], done: [], doneSet: false };
    if (!hasLocal) putCachedBoqPlan_(name, sow, emptyRes);
    return emptyRes;
  }
  // Cache bersama hanya menyimpan BOQ murni dari sheet (tanpa overlay lokal satu perangkat agar tidak meracuni cache perangkat lain).
  var baseRes = planFromRow_(h, data[r], null);
  if (baseRes) putCachedBoqPlan_(name, sow, baseRes);
  return hasLocal ? planFromRow_(h, data[r], local) : baseRes;
}

// Tandai / buka tanda Selesai (keys = satu atau beberapa item) untuk semua HP.
function setDone_(payload) {
  var name = cleanClusterNameForSync_(payload.name || payload.cluster), sow = String(payload.sow || 'Cluster').trim();
  var keys = (payload.keys || (payload.key ? [payload.key] : [])).map(function (k) { return String(k || '').trim(); }).filter(Boolean);
  if (!name || !keys.length) return { status: 'error', message: 'Data Selesai tidak lengkap.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = boqSheet_(), h = sheetHeader_(sh), cDone = h.idx['selesai'], data = boqData_(sh, h);
    var r = boqRowIndex_(data, h, name, sow);
    if (r === -1) r = appendBoqRow_(sh, h, data, name, sow);
    var cur = parseDone_(data[r][cDone]);
    keys.forEach(function (k) {
      var i = cur.indexOf(k);
      if (payload.done && i < 0) cur.push(k);
      if (!payload.done && i >= 0) cur.splice(i, 1);
    });
    var cells = {};
    cells[cDone] = cur.length ? cur.join('; ') : '-';
    writeCells_(sh, r + 2, data[r], cells);
    invalidateClusterCache_(name, sow);
    return { status: 'success', done: cur };
  } finally {
    lock.releaseLock();
  }
}

// ===================== TOTAL (dihitung dari tab DAILY REPORT EMR) =====================
// Total per cluster & item = jumlah semua baris cluster itu di DAILY REPORT EMR, jadi semua HP memakai angka yang sama.
// Angka di sheet boleh diubah langsung (atau ditambah baris koreksi); portal membacanya saat cluster dibuka.
// Di portal hanya akun RPM (masuk lewat Gateway) yang boleh mengubah Total; perubahannya dicatat sebagai baris koreksi.

function dailySheet_() {
  return getSheetCached_('DAILY REPORT EMR', DAILY_REPORT_HEADER_);
}

function totalsClusterKey_(name) {
  return siteName_(name).toLowerCase();
}

function todayText_() {
  return Utilities.formatDate(new Date(), wsTz_().id, 'dd/MM/yyyy');   // tanggal di HP pengirim
}

// "9/10/2026" -> "'09/10/2026": teks dd/mm/yyyy, sama dengan format Timestamp.
function dmyText_(s) {
  var t = String(s || '').trim(), m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) t = ('0' + m[1]).slice(-2) + '/' + ('0' + m[2]).slice(-2) + '/' + m[3];
  return t ? "'" + t : '';
}

function cellNumber_(v) {
  if (typeof v === 'number') return v;
  var n = Number(String(v == null ? '' : v).trim());
  return isFinite(n) ? n : 0;
}

// Nama item katalog = judul kolom materialnya (+ " Line A" dst., + " FDT 2" bila per FDT), mis. "Cable 24C Line A",
// "FAT Line B FDT 2"; '' untuk item di luar katalog.
function catalogItemName_(key) {
  var p = splitItemKey_(key), col = MATERIAL_COLUMNS_[p.base];
  if (!col) return '';
  for (var i = 0; i < MATERIAL_HEADERS_.length; i++) {
    if (normHeader_(MATERIAL_HEADERS_[i]) === col) {
      return MATERIAL_HEADERS_[i].replace(/\s*\(.*$/, '').trim() + (p.line ? ' Line ' + p.line.toUpperCase() : '') +
        (p.fdt ? ' FDT ' + p.fdt : '');
    }
  }
  return '';
}

var ITEM_BY_NAME_ = null;
var ITEM_NAME_ALIASES_ = {
  'pole 7/4 or 7/5': 'pole_7_4',
  'pole 9/4 or 9/5': 'pole_9_4',
  'pole 7/2.5': 'pole_7_25',
  'digging hole': 'digging_hole',
  'hdpe 40/34': 'hdpe_40_34',
  'pole clam': 'pole_clam',
  'plate belt': 'plat_belt',
  'buldog grip': 'buldogrip',
  'slackhanger': 'slack_hanger'
};

// {nama item katalog huruf kecil: key}
function itemByName_() {
  if (ITEM_BY_NAME_) return ITEM_BY_NAME_;
  ITEM_BY_NAME_ = {};
  Object.keys(ITEM_NAME_ALIASES_).forEach(function (a) { ITEM_BY_NAME_[a] = ITEM_NAME_ALIASES_[a]; });
  Object.keys(MATERIAL_COLUMNS_).forEach(function (b) {
    ['', '_line_a', '_line_b', '_line_c', '_line_d'].forEach(function (s) {
      var n = catalogItemName_(b + s).toLowerCase();
      if (n && !(n in ITEM_BY_NAME_)) ITEM_BY_NAME_[n] = b + s;
      // Item per FDT (FDT 1-10), mis. "cable 48c line a fdt 2".
      for (var f = 1; s && f <= 10; f++) {
        var nf = catalogItemName_(b + s + '_fdt' + f).toLowerCase();
        if (nf && !(nf in ITEM_BY_NAME_)) ITEM_BY_NAME_[nf] = b + s + '_fdt' + f;
      }
    });
  });
  return ITEM_BY_NAME_;
}

// Nama item untuk ditampilkan: nama di HP, lalu nama katalog, lalu key.
function itemDisplayName_(k, names) {
  return String((names || {})[k] || '').trim() || catalogItemName_(k) || String(k);
}

// Ringkasan satu baris: item yang ada angka Today-nya (urutan BOQ Plan), mis. "Pole 7/3: 5 | Digging Pole: 10".
function todaySummary_(today, names, keys) {
  var seen = {}, out = [];
  (keys || []).concat(Object.keys(today || {})).forEach(function (k) {
    k = String(k || '').trim();
    if (!k || seen[k]) return;
    seen[k] = true;
    var n = Number((today || {})[k]) || 0;
    if (n) out.push(itemDisplayName_(k, names) + ': ' + n);
  });
  return out.length ? out.join(' | ') : 'Tidak ada progres';
}

// {key item: angka} <-> "Cable 24C Line A = 3; Kabel Drop (mat_17) = 5". Item katalog ditulis dengan namanya,
// item lain dengan nama di HP + key dalam kurung. Baris lama berformat "cable_24c_line_a=3" tetap terbaca.
function rincianText_(byKey, names) {
  return Object.keys(byKey || {}).filter(function (k) { return String(k).trim() && Number(byKey[k]); }).map(function (k) {
    return rincianLabel_(k, names) + ' = ' + Number(byKey[k]);
  }).join('; ');
}

function rincianLabel_(k, names) {
  var key = String(k).trim(), n = catalogItemName_(key);
  if (n && rincianKeyOf_(n) === key) return n;
  var given = String((names || {})[key] || '').replace(/[%;=@()]/g, ' ').replace(/\s+/g, ' ').trim();
  return given && given.toLowerCase() !== key.toLowerCase() ? given + ' (' + rincianKey_(key) + ')' : rincianKey_(key);
}

function rincianKey_(k) {
  return String(k).trim().replace(/[%;=@()]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); });
}

function rincianKeyOf_(label) {
  var t = String(label || '').trim(), map = itemByName_();
  if (map[t.toLowerCase()]) return map[t.toLowerCase()];
  var noParen = t.replace(/\s*\([^()]*\)/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (map[noParen]) return map[noParen];
  var m = t.match(/\(([^()]+)\)$/);
  if (m) t = m[1];
  try { t = decodeURIComponent(t); } catch (e) {}
  return t;
}

function parseRincian_(text) {
  var out = {};
  String(text || '').split(';').forEach(function (part) {
    var m = part.match(/^\s*([^=]+?)\s*=\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (!m) return;
    var k = rincianKeyOf_(m[1]);
    out[k] = (out[k] || 0) + Number(m[2]);
  });
  return out;
}

// vals = {judul kolom: isi}; byKey = {key item: angka} mengisi kolom material dan Rincian Item.
function appendDailyRow_(sh, vals, byKey, names) {
  vals['Timestamp'] = new Date();
  var byCol = sumByMaterial_(byKey);
  Object.keys(byCol).forEach(function (c) { vals[c] = byCol[c]; });
  vals['Rincian Item'] = rincianText_(byKey, names);
  var baris = rowByHeader_(sheetHeader_(sh), vals);
  sh.appendRow(baris);
  // Baris cluster yang sudah dibaca (memo clusterRows_) tidak memuat baris baru ini: buang supaya Total berikutnya
  // di eksekusi yang sama ikut menghitungnya (tanpa ini Total sesudah Daily Report = Total sebelum, Today tidak bertambah).
  wsDailyRowsMemo_ = {};
  jurnalCatat_('DAILY REPORT EMR', sheetHeader_(sh), [baris]);
  try { formatDailyRows_(sh, sh.getLastRow()); } catch (e) { console.error('Format DAILY REPORT EMR: ' + e); }
}

// Tampilan tab: Timestamp dd/mm/yyyy HH:mm (sama dengan Tanggal), teks panjang tidak membuat baris tinggi,
// baris Saldo awal dan Koreksi Total (RPM) berwarna kuning muda. Isi sel tidak diubah.
// onlyRow = hanya baris itu (baris baru dari appendDailyRow_); tanpa onlyRow = semua baris.
function formatDailyRows_(sh, onlyRow) {
  var h = sheetHeader_(sh), first = onlyRow || 2, n = onlyRow ? 1 : sh.getLastRow() - 1;
  if (n < 1 || first < 2) return;
  if (h.idx['timestamp'] !== undefined) sh.getRange(first, h.idx['timestamp'] + 1, n, 1).setNumberFormat('dd/mm/yyyy HH:mm');
  ['ringkasan pencapaian', 'today activity', 'rincian item', 'teks laporan'].forEach(function (k) {
    if (h.idx[k] !== undefined) sh.getRange(first, h.idx[k] + 1, n, 1).setWrapStrategy(SpreadsheetApp.WrapStrategy.CLIP);
  });
  sh.setRowHeightsForced(first, n, 21);
  highlightSaldoRows_(sh, h);   // hanya menulis aturan bila belum ada atau belum mencakup semua baris
}

// Warna baris lewat format bersyarat, karena warna selang-seling (alternating colors) di tab ini menutupi warna sel biasa.
function highlightSaldoRows_(sh, h) {
  var cAct = h.idx['today activity'];
  if (cAct === undefined) return;
  var f = '=REGEXMATCH(LOWER($' + colLetter_(cAct + 1) + '2&""),"^(saldo awal|koreksi total)")';
  var rules = sh.getConditionalFormatRules(), at = -1;
  rules.forEach(function (r, i) {
    var c = r.getBooleanCondition();
    if (c && String(c.getCriteriaValues()[0]) === f) at = i;
  });
  if (at >= 0 && rules[at].getRanges()[0].getLastColumn() >= h.width && rules[at].getRanges()[0].getLastRow() >= sh.getMaxRows()) return;
  var rule = SpreadsheetApp.newConditionalFormatRule().whenFormulaSatisfied(f).setBackground('#fff8e1')
    .setRanges([sh.getRange(2, 1, sh.getMaxRows() - 1, h.width)]).build();
  if (at >= 0) rules[at] = rule; else rules.push(rule);
  sh.setConditionalFormatRules(rules);
}

// Sekali setelah pemasangan: baris DAILY REPORT EMR yang sudah ada ikut dirapikan (hanya tampilan).
function formatDailyOnce_() {
  try {
    var props = PropertiesService.getScriptProperties();
    if (props.getProperty('DAILY_FORMAT_V') === '1') return;
    formatDailyRows_(dailySheet_());
    props.setProperty('DAILY_FORMAT_V', '1');
  } catch (e) {
    console.error('Format DAILY REPORT EMR: ' + e);
  }
}

function colLetter_(n) {
  var s = '';
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s;
  return s;
}

// Baris satu site + SOW. Baris tanpa SOW ikut dihitung untuk SOW mana pun dari nama itu.
function clusterRows_(sh, h, cluster, sow) {
  var ck = totalsClusterKey_(cluster), cName = h.idx['cluster name'], cSow = h.idx['sow'], last = sh.getLastRow();
  if (!ck || cName === undefined || last < 2) return [];
  var want = normSow_(sow) || sowFromId_(cluster);
  var memoKey = ck + '|' + (want || '*');
  if (wsDailyRowsMemo_[memoKey]) return wsDailyRowsMemo_[memoKey];

  // Scan cepat kolom Cluster Name (hanya 1 kolom vertikal) untuk menemukan baris yang cocok
  var namesCol = sh.getRange(2, cName + 1, last - 1, 1).getValues();
  var matchRowIndices = [];
  for (var i = 0; i < namesCol.length; i++) {
    if (totalsClusterKey_(namesCol[i][0]) === ck) {
      matchRowIndices.push(i + 2); // 1-based row number
    }
  }

  // Jika tidak ada baris sama sekali untuk cluster ini, selesai tanpa membaca seluruh sheet
  if (!matchRowIndices.length) {
    return (wsDailyRowsMemo_[memoKey] = []);
  }

  var minRow = matchRowIndices[0];
  var maxRow = matchRowIndices[matchRowIndices.length - 1];
  var span = maxRow - minRow + 1;

  var candidateRows = [];
  // Jika baris yang cocok berada dalam rentang wajar (<= 150 baris), baca hanya range tersebut
  if (span <= 150) {
    candidateRows = sh.getRange(minRow, 1, span, h.width).getValues();
  } else {
    candidateRows = sh.getRange(2, 1, last - 1, h.width).getValues();
  }

  var filtered = candidateRows.filter(function (r) {
    if (totalsClusterKey_(r[cName]) !== ck) return false;
    var rowSow = (cSow === undefined ? '' : normSow_(r[cSow])) || sowFromId_(r[cName]);
    return !want || !rowSow || rowSow === want;
  });

  return (wsDailyRowsMemo_[memoKey] = filtered);
}

// Baca angka <Today>/<Total>/<Plan> dari Teks Laporan atau Ringkasan Pencapaian lama, mis. "- Pole 7/3 : 0/203/203✅".
function parseLaporanTotals_(text) {
  var out = {}, fdt = '';
  String(text || '').split(/\r?\n/).forEach(function (line) {
    var mf = line.match(/^\s*\*?\s*(?:[^*]*?\()?FDT\s*(\d+)\)?\s*\*?\s*:?\s*$/i);
    if (mf) { fdt = mf[1]; return; }
    if (/^\s*\*[^*]+\*\s*:?\s*$/.test(line)) { fdt = ''; return; }
    var m = line.match(/^\s*-\s*(.+?)\s*:\s*(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)/);
    if (!m) return;
    var lbl = m[1].trim();
    if (fdt && !/\bfdt\s*\d+$/i.test(lbl)) lbl += ' FDT ' + fdt;
    var k = rincianKeyOf_(lbl);
    if (!k) return;
    out[k] = { today: Number(m[2]) || 0, total: Number(m[3]) || 0, plan: Number(m[4]) || 0 };
  });
  return out;
}

// Selaraskan baris "- <Item> : <Today>/<Total>/<Plan><Emoji>" di teks laporan dengan Total server & tanda Selesai.
function syncReportTextTotals_(text, totals, planObj) {
  if (!text || !totals) return text;
  var doneMap = {}, planMap = {};
  if (planObj) {
    (planObj.done || []).forEach(function (k) { doneMap[k] = true; });
    (planObj.items || []).forEach(function (it) { if (it && it.key) planMap[it.key] = Number(it.volume) || 0; });
  }
  var fdt = '';
  return String(text).split(/\r?\n/).map(function (line) {
    var mf = line.match(/^\s*\*?\s*(?:[^*]*?\()?FDT\s*(\d+)\)?\s*\*?\s*:?\s*$/i);
    if (mf) { fdt = mf[1]; return line; }
    if (/^\s*\*[^*]+\*\s*:?\s*$/.test(line)) { fdt = ''; return line; }
    var m = line.match(/^(\s*-\s*(.+?)\s*:\s*)(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)\s*\/\s*(-?\d+(?:\.\d+)?)(.*)$/);
    if (!m) return line;
    var lbl = m[2].trim();
    if (fdt && !/\bfdt\s*\d+$/i.test(lbl)) lbl += ' FDT ' + fdt;
    var k = rincianKeyOf_(lbl);
    if (!k || !(k in totals)) return line;
    var tVal = Number(m[3]) || 0, clientTot = Number(m[4]) || 0, pVal = Number(m[5]) || planMap[k] || 0;
    var srvTot = Math.max(tVal, Number(totals[k]) || 0);
    if (srvTot === clientTot) return line;
    var isDone = !!doneMap[k] || /✅/.test(m[6] || '');
    var emoji = isDone ? '✅' : (srvTot > 0 ? '🔄' : '❌');
    return m[1] + tVal + '/' + srvTot + '/' + pVal + emoji;
  }).join('\n');
}

// Cluster yang belum punya baris (atau item yang belum pernah tercatat di DAILY REPORT EMR):
// Total yang sudah ada di HP pelapor dicatat dulu sebagai baris saldo awal.
function addOpeningBalance_(sh, cluster, sow, base, by, names, optPlan) {
  sow = sow || sowFromId_(cluster);
  var keys = Object.keys(base || {});
  if (!keys.length) return;
  var cur = clusterTotals_(sh, cluster, keys, sow, optPlan);
  var pos = {};
  keys.forEach(function (k) {
    var n = Math.floor(Number(base[k]) || 0);
    if (n > 0 && !(cur.raw[k] > 0) && !(cur.touched && cur.touched[k])) pos[k] = n;
  });
  if (!Object.keys(pos).length) return;
  appendDailyRow_(sh, {
    'Tanggal': "'" + todayText_(),
    'Cluster Name': siteName_(cluster),
    'SOW': sow || '',
    'PIC': by || '',
    'Ringkasan Pencapaian': 'Saldo awal Total (angka yang sudah ada di HP sebelum Total dicatat di sheet)',
    'Today Activity': 'Saldo awal'
  }, pos, names);
}

var wsLegacyMemo_ = null;
function legacyTotalsForCluster_(cluster, sow) {
  var ck = totalsClusterKey_(cluster), want = normSow_(sow) || sowFromId_(cluster);
  if (!ck) return {};
  var cached = getCachedLegacyTotals_(cluster, want);
  if (cached) return cached;
  if (!wsLegacyMemo_) {
    wsLegacyMemo_ = { byCluster: {} };
    try {
      var ss = getWaspangSpreadsheet_();
      var pt = ss.getSheetByName('PROGRES TOTAL');
      if (pt && pt.getLastRow() >= 2) {
        var ph = sheetHeader_(pt), pv = pt.getRange(2, 1, pt.getLastRow() - 1, ph.width).getValues();
        var cCl = ph.idx['cluster'], cSw = ph.idx['sow'], cIt = ph.idx['item'], cTot = ph.idx['total'], cKey = ph.idx['key'];
        pv.forEach(function (r) {
          var kCl = totalsClusterKey_(r[cCl]);
          if (!kCl) return;
          var rSw = (cSw === undefined ? '' : normSow_(r[cSw])) || sowFromId_(r[cCl]);
          var ik = rincianKeyOf_(cKey !== undefined && r[cKey] ? r[cKey] : (cIt !== undefined ? r[cIt] : ''));
          var tv = cellNumber_(cTot !== undefined ? r[cTot] : 0);
          if (!ik || !(tv > 0)) return;
          var bucket = kCl + '|' + (rSw || '*');
          var map = (wsLegacyMemo_.byCluster[bucket] = wsLegacyMemo_.byCluster[bucket] || {});
          if (tv > (map[ik] || 0)) map[ik] = tv;
        });
      }
      var lg = ss.getSheetByName('LOG DAILY REPORT');
      if (lg && lg.getLastRow() >= 2) {
        var lv = lg.getRange(2, 1, lg.getLastRow() - 1, Math.min(lg.getLastColumn(), 4)).getValues();
        lv.forEach(function (r) {
          var txt = String(r[1] || r[0] || '');
          var mCl = txt.match(/Cluster\s*Name\s*:\s*([^\r\n]+)/i);
          if (!mCl) return;
          var kCl = totalsClusterKey_(mCl[1]);
          if (!kCl) return;
          var mSw = txt.match(/(?:SOW|Line\s*Cable)\s*:\s*([^\r\n]+)/i);
          var rSw = (mSw ? normSow_(mSw[1]) : '') || sowFromId_(mCl[1]);
          var lap = parseLaporanTotals_(txt), bucket = kCl + '|' + (rSw || '*');
          var map = (wsLegacyMemo_.byCluster[bucket] = wsLegacyMemo_.byCluster[bucket] || {});
          Object.keys(lap).forEach(function (ik) {
            if (lap[ik].total > (map[ik] || 0)) map[ik] = lap[ik].total;
          });
        });
      }
    } catch (e) {}
  }
  var out = {};
  ['*', want || ''].forEach(function (sw) {
    var map = wsLegacyMemo_.byCluster[ck + '|' + sw] || {};
    Object.keys(map).forEach(function (k) { if (map[k] > (out[k] || 0)) out[k] = map[k]; });
  });
  putCachedLegacyTotals_(cluster, want, out);
  return out;
}

// Total satu cluster. keys = item di HP (urutan BOQ Plan). Angka di kolom material yang tidak tercatat per item
// di Rincian Item (mis. diubah langsung di sheet) masuk ke item pertama di HP untuk material itu.
// Juga memulihkan saldo awal yang tercatat di Teks Laporan / Ringkasan Pencapaian lama atau item bertanda Selesai.
// -> {found, raw: {key: jumlah apa adanya}, totals: {key: jumlah, minimal 0}, touched: {key: bool}}
// Sejak Waspang @137 (14 Nov 2026 21:48 WITA) angka Total di Teks Laporan ditulis server (recordDailyReport_), bukan HP.
var TEKS_SINKRON_SEJAK_ = new Date('2026-11-14T21:48:00+08:00').getTime();
function teksDariServer_(ts) {
  var t = ts instanceof Date ? ts.getTime() : NaN;
  if (isNaN(t)) {
    var m = String(ts || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})/);
    if (m) t = new Date(m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) + 'T' + ('0' + m[4]).slice(-2) + ':' + m[5] + ':00+08:00').getTime();
  }
  return !isNaN(t) && t >= TEKS_SINKRON_SEJAK_;
}

function clusterTotals_(sh, cluster, keys, sow, optPlan) {
  var h = sheetHeader_(sh), rows = clusterRows_(sh, h, cluster, sow), cRin = h.idx['rincian item'];
  var cAct = h.idx['today activity'], cRinP = h.idx['ringkasan pencapaian'], cTeks = h.idx['teks laporan'], cTs = h.idx['timestamp'];
  var plan = optPlan === undefined ? boqPlanForCluster_(cluster, sow) : optPlan;
  var planKeys = (plan && plan.items ? plan.items.map(function (it) { return it.key; }) : []);
  var mats = materialCols_(h), baseKey = {};
  mats.forEach(function (m) { baseKey[m.col] = m.baseKey; });
  var amount = {}, saldoAwal = {}, openBal = {}, corrected = {}, touched = {};
  var leg = legacyTotalsForCluster_(cluster, sow);
  function add(k, n, isSaldo) {
    if (!n) return;
    amount[k] = (amount[k] || 0) + n;
    if (isSaldo) saldoAwal[k] = (saldoAwal[k] || 0) + n;
  }
  function curAmountFor(k) {
    var col = materialColumn_(k);
    if (!col) return amount[k] || 0;
    var p = splitItemKey_(k);
    if (p.line) return (amount[k] || 0) + (amount[p.base] || 0) + (amount['#' + col] || 0);
    var sum = amount['#' + col] || 0;
    Object.keys(amount).forEach(function (x) {
      if (x.charAt(0) !== '#' && materialColumn_(x) === col) sum += amount[x] || 0;
    });
    return sum;
  }
  function salAmountFor(k) {
    var col = materialColumn_(k);
    if (!col) return saldoAwal[k] || 0;
    var p = splitItemKey_(k);
    if (p.line) return (saldoAwal[k] || 0) + (saldoAwal[p.base] || 0) + (saldoAwal['#' + col] || 0);
    var sum = saldoAwal['#' + col] || 0;
    Object.keys(saldoAwal).forEach(function (x) {
      if (x.charAt(0) !== '#' && materialColumn_(x) === col) sum += saldoAwal[x] || 0;
    });
    return sum;
  }
  function splitLineAmountFor(k) {
    if (splitItemKey_(k).line) return 0;
    var sum = 0;
    Object.keys(amount).forEach(function (x) {
      var px = splitItemKey_(x);
      if (px.line && px.base === k) sum += (amount[x] || 0) - (saldoAwal[x] || 0);
    });
    return sum;
  }

  // Jumlah semua varian FDT dari satu line (mis. cable_48c_line_a_fdt1 + _fdt2) untuk key line tanpa nomor FDT.
  function lineFamilyAmount(k) {
    var p = splitItemKey_(k);
    if (!p.line || p.fdt) return 0;
    var sum = 0;
    Object.keys(amount).forEach(function (x) {
      var px = splitItemKey_(x);
      if (px.fdt && px.base === p.base && px.line === p.line) sum += amount[x] || 0;
    });
    return sum;
  }

  rows.forEach(function (r) {
    var act = cAct === undefined ? '' : String(r[cAct] || '').trim();
    var rinP = cRinP === undefined ? '' : String(r[cRinP] || '');
    var isSaldo = /^saldo awal/i.test(act);
    var isKoreksi = /^koreksi total/i.test(act);
    var isRevisi = /[\(\[]direvisi /i.test(rinP);
    var rin = cRin === undefined ? {} : parseRincian_(r[cRin]), byCol = {}, rowTouched = [];
    Object.keys(rin).forEach(function (k) {
      touched[k] = true;
      rowTouched.push(k);
      var col = materialColumn_(k);
      if (col && h.idx[col] !== undefined) (byCol[col] = byCol[col] || []).push(k);
      else add(k, rin[k], isSaldo);   // item tanpa kolom material: angka dari Rincian Item
    });
    mats.forEach(function (m) {
      var v = cellNumber_(r[m.idx]), ks = byCol[m.col] || [];
      if (v) touched[m.baseKey] = true;
      if (!ks.length) {
        if (v) { add('#' + m.col, v, isSaldo); rowTouched.push(m.baseKey); }
        return;
      }
      var part = {};
      ks.forEach(function (k) { part[k] = rin[k]; });
      splitCell_(part, ks, v);
      ks.forEach(function (k) { add(k, part[k], isSaldo); });
    });

    if (isKoreksi) {
      var mTarget = rinP.match(/menjadi\s+(-?\d+(?:\.\d+)?)\s*$/i);
      var targetVal = mTarget ? Number(mTarget[1]) : NaN;
      rowTouched.forEach(function (k) {
        corrected[k] = true;
        var col = materialColumn_(k);
        if (col) corrected['#' + col] = true;
        if (!isNaN(targetVal)) openBal[k] = targetVal - curAmountFor(k);
        else delete openBal[k];
      });
    } else if (isRevisi) {
      rowTouched.forEach(function (k) {
        corrected[k] = true;
        var col = materialColumn_(k);
        if (col) corrected['#' + col] = true;
        delete openBal[k];
      });
    } else if (!isSaldo && !teksDariServer_(cTs === undefined ? '' : r[cTs])) {
      // Saldo awal dari Teks Laporan hanya untuk laporan lama (Total ditulis HP). Teks laporan sejak TEKS_SINKRON_SEJAK_
      // ditulis server dari Total hasil hitungan ini sendiri: membacanya lagi membuat angka yang pernah salah terkunci selamanya.
      var teks = (cTeks !== undefined && r[cTeks]) ? String(r[cTeks]) : rinP;
      var lap = parseLaporanTotals_(teks);
      Object.keys(lap).forEach(function (k) {
        var totVal = lap[k].total, todayVal = lap[k].today;
        if (!(totVal > 0) || totVal < todayVal) return;
        var col = materialColumn_(k);
        if (corrected[k] || (col && corrected['#' + col])) return;
        // Teks laporan lama menulis "Cable 24C Line B" tanpa nomor FDT, sedangkan baris baru mencatat "..._fdt1": hitung semua FDT.
        var cum = curAmountFor(k) + lineFamilyAmount(k);
        if (totVal > cum) {
          var diff = totVal - cum;
          if (diff > (openBal[k] || 0)) openBal[k] = diff;
        }
      });
    }
  });

  Object.keys(leg).forEach(function (k) {
    var col = materialColumn_(k);
    if (corrected[k] || (col && corrected['#' + col])) return;
    var diff = leg[k] - curAmountFor(k);
    if (diff > (openBal[k] || 0)) openBal[k] = diff;
  });
  Object.keys(openBal).forEach(function (k) {
    var extra = corrected[k] ? openBal[k] : Math.max(0, openBal[k] - salAmountFor(k) - splitLineAmountFor(k));
    if (extra) amount[k] = (amount[k] || 0) + extra;
  });

  var list = [], known = {};
  planKeys.concat(keys || []).forEach(function (k) {
    k = String(k || '').trim();
    if (k && !known[k]) { known[k] = true; list.push(k); }
  });
  function firstKeyFor(col) {
    for (var i = 0; i < list.length; i++) if (materialColumn_(list[i]) === col) return list[i];
    return '';
  }
  var raw = {};
  Object.keys(amount).forEach(function (k) {
    var col = k.charAt(0) === '#' ? k.slice(1) : materialColumn_(k);
    var to = known[k] ? k : (col && h.idx[col] !== undefined && firstKeyFor(col)) || (k.charAt(0) === '#' ? baseKey[col] : k);
    raw[to] = (raw[to] || 0) + amount[k];
  });

  // Item yang sudah ditandai Selesai di MASTER BOQ CLUSTER namun belum tercatat di kolom material DAILY REPORT EMR
  // (karena selesai sebelum pencatatan per kolom dimulai dan belum pernah dikoreksi RPM) memakai volume BOQ Plan.
  var hasDoneTotal = false;
  if (plan && plan.done && plan.done.length && plan.items && plan.items.length) {
    var planVol = {};
    plan.items.forEach(function (it) { if (it && it.key) planVol[it.key] = Number(it.volume) || 0; });
    plan.done.forEach(function (k) {
      var col = materialColumn_(k);
      if (!(raw[k] > 0) && planVol[k] > 0 && !corrected[k] && !(col && corrected['#' + col])) {
        raw[k] = planVol[k];
        hasDoneTotal = true;
      }
    });
  }

  if (rows.length || hasDoneTotal) list.forEach(function (k) { if (!(k in raw)) raw[k] = 0; });
  var totals = {};
  Object.keys(raw).forEach(function (k) {
    raw[k] = Math.round(raw[k] * 1000) / 1000;
    totals[k] = Math.max(0, raw[k]);
  });
  return { found: rows.length > 0 || hasDoneTotal, raw: raw, totals: totals, touched: touched };
}

function getTotals_(payload) {
  if (!totalsClusterKey_(payload.cluster)) return { status: 'error', message: 'Cluster kosong.' };
  var t = clusterTotals_(dailySheet_(), payload.cluster, payload.keys, payload.sow);
  return { status: 'success', found: t.found, totals: t.totals };
}

// Masuk lewat Gateway: tiket sekali pakai ditukar dengan sesi Waspang (6 jam) berisi username & role.
function ssoLogin_(ticket) {
  var t = String(ticket || '');
  if (!/^[A-Za-z0-9]{32,80}$/.test(t)) return { status: 'error', message: 'Tiket tidak valid.' };
  var out = {};
  try {
    out = JSON.parse(UrlFetchApp.fetch(CONFIG.GATEWAY_URL + '?sso_verify=' + t, { muteHttpExceptions: true }).getContentText());
  } catch (e) {}
  if (!out.ok || !out.username) return { status: 'error', message: 'Sesi Gateway sudah habis. Silakan login lagi.' };
  var sid = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  var sess = { username: String(out.username), role: String(out.role || '').toLowerCase(), name: String(out.name || out.username) };
  CacheService.getScriptCache().put('ws_' + sid, JSON.stringify(sess), 21600);
  return { status: 'success', session: sid, role: sess.role, name: sess.name };
}

// Bantuan & Masukan: satu baris kritik/saran (hanya pengguna yang masuk lewat Gateway). Kolom sama dengan Portal FTTH:
// Tanggal | Jam | Peran | Nama (opsional) | Pesan | Status. Teks yang diawali = + - @ diberi ' supaya tidak jadi rumus.
function kirimSaran_(payload) {
  var s = wsSession_(payload.session);
  if (!s) return { status: 'error', message: 'Sesi habis. Buka Portal Waspang lagi dari FTTH Project Control Portal.' };
  var pesan = String(payload.pesan || '').trim().slice(0, 2000);
  if (!pesan) return { status: 'error', message: 'Pesan belum diisi.' };
  var nama = String(payload.nama || '').trim().slice(0, 80);
  var peran = (s.role === 'rpm' ? 'RPM' : (s.role === 'waspang' ? 'Waspang' : (s.role === 'koordinator' ? 'Koordinator' : 'Admin'))) + ' (Portal Waspang)';
  var plain = function (v) { return /^[=+\-@]/.test(v) ? "'" + v : v; };
  var ss = SpreadsheetApp.openById(CONFIG.SARAN_SPREADSHEET_ID);
  var sh = ss.getSheetByName(CONFIG.SARAN_SHEET_NAME);
  if (!sh) return { status: 'error', message: 'Tab ' + CONFIG.SARAN_SHEET_NAME + ' tidak ditemukan.' };
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var now = new Date();
    var row = Math.max(sh.getLastRow() + 1, 5);
    var tz = wsTz_();
    sh.getRange(row, 1, 1, 6).setValues([[now, Utilities.formatDate(now, tz.id, 'HH:mm') + ' ' + tz.label, peran, plain(nama), plain(pesan), 'Baru']]);
    sh.getRange(row, 1).setNumberFormat('dd mmm yyyy');
    sh.getRange(row, 1, 1, 6).setVerticalAlignment('middle').setWrap(true);
  } finally {
    lock.releaseLock();
  }
  return { status: 'success' };
}

// Catat aksi Portal Waspang yang berhasil ke LOG HISTORY (spreadsheet Portal FTTH). Nama dan peran diambil dari sesi Gateway;
// tanpa sesi dipakai nama PIC/Waspang yang diketik. Gagal mencatat tidak boleh menggagalkan aksi utamanya.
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

// Tulis catatan audit langsung ke LOG HISTORY (untuk aksi bot penting seperti hapus BA / penyesuaian stok WH).
function logWaspangDirect_(sumber, user, peran, aksi, detail) {
  try {
    var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName(CONFIG.LOG_SHEET_NAME);
    if (!sh) return;
    var plain = function (v) { v = String(v || ''); return /^[=+\-@]/.test(v) ? "'" + v : v; };
    sh.appendRow([new Date(), plain(sumber || 'Bot WA'), plain(user || '-'), plain(peran || ''), plain(aksi || ''), plain(String(detail || '').slice(0, 500))]);
    var row = sh.getLastRow(), w = Math.min(10, Math.max(1, row - 4));
    sh.getRange(row - w + 1, 1, w, 1).setNumberFormat('dd mmm yyyy HH:mm');
    sh.getRange(row - w + 1, 1, w, 6).setVerticalAlignment('middle').setWrap(true);
    logResetIfFull_(sh);
  } catch (e) { console.error('logWaspangDirect_: ' + e); }
}

function logWaspang_(p, res) {
  try {
    var aksi, detail = '', who = null, site = function (raw, sow) { var n = siteName_(raw); return n + (sow ? ' (' + sow + ')' : ''); };
    switch (p.action) {
      case 'SSO_LOGIN':
        aksi = 'Buka Portal Waspang';
        who = { name: res && res.name, role: res && res.role };
        break;
      case 'CREATE_SITE_FOLDERS':
        aksi = 'Buat Folder Site';
        detail = site(p.siteName, p.sow);
        break;
      case 'SARAN':
        // Masukan boleh tanpa nama: hanya nama yang diketik, tanpa isi pesan (isi ada di tab KRITIK DAN SARAN).
        aksi = 'Kirim Kritik & Saran';
        who = { name: String(p.nama || '').trim() || '(tanpa nama)', role: (wsSession_(p.session) || {}).role || '' };
        break;
      case 'DAILY_REPORT':
        if (res && res.duplicate) return;
        aksi = 'Daily Report';
        detail = site(p.cluster, p.sow || sowFromId_(p.cluster)) + (p.by ? ' - PIC ' + p.by : '');
        break;
      case 'UPLOAD_PHOTOS':
        aksi = 'Upload Foto';
        detail = site(p.siteName, p.sow) + ' - ' + (p.files || []).length + ' foto' + (p.mainCategory ? ', ' + p.mainCategory : '') + (p.subPath ? ', ' + p.subPath : '');
        break;
      case 'UPLOAD_PHOTOS_FINALIZE':
        aksi = 'Upload Foto';
        detail = site(p.siteName, p.sow) + ' - ' + ((res && res.count) || (p.savedFiles || []).length) + ' foto' + (p.mainCategory ? ', ' + p.mainCategory : '') + (p.subPath ? ', ' + p.subPath : '');
        break;
      case 'SYNC_BOQ_EXCEL':
        aksi = 'BOQ Plan';
        detail = (p.clusters || []).map(function (c) { return site(c.name || c.fullName, c.sow); }).join('; ');
        break;
      case 'SET_DONE':
        aksi = p.done ? 'Tandai Selesai' : 'Batal Selesai';
        detail = site(p.name || p.cluster, p.sow) + ' - ' + (p.items || p.keys || (p.key ? [p.key] : [])).join(', ');
        break;
      case 'DELETE_BOQ':
        aksi = 'Hapus BOQ Plan (RPM)';
        detail = site(p.name || p.cluster, p.sow) + (res && res.removedRow ? ' - baris dihapus (nama tidak ada di DATA BASE)' : '');
        break;
      case 'WA_CMD':
        // Hanya nama perintah (isi catatan/pengingat tidak dicatat); pesan yang tidak dijawab bot dan perintah yang
        // hanya membaca data (stok, progres, ba, status, ...) tidak dicatat, supaya LOG HISTORY tidak cepat penuh.
        if (!p.cmd || waCmdBaca_(p)) return;
        aksi = 'Perintah Bot WA';
        detail = p.cmd + (/^(catat|ingatkan|permit|implementasi|impl|tim|wh)$/.test(p.cmd) ? '' : ' ' + String(p.text || '').replace(/^[!\/]?\S+\s*/, '')).slice(0, 80);
        who = { name: String(p.fromName || '').trim() || String(p.from || ''), role: p.chat === 'group' ? 'Grup WA' : 'WA pribadi' };
        break;
      case 'SET_TOTAL':
        aksi = 'Edit Total (RPM)';
        detail = site(p.cluster, p.sow || sowFromId_(p.cluster)) + ' - ' + (p.itemName || p.key) + ' = ' + p.total;
        break;
      default:
        return;
    }
    var s = who ? null : wsSession_(p.session);
    var user = who ? (who.name || '') : s ? (s.name || s.username) : (String(p.by || p.waspang || '').trim() || '(tanpa login)');
    var peran = who ? (who.role || '') : s ? s.role : '';
    var sh = SpreadsheetApp.openById(CONFIG.FTTH_SPREADSHEET_ID).getSheetByName(CONFIG.LOG_SHEET_NAME);
    if (!sh) return;
    var plain = function (v) { v = String(v || ''); return /^[=+\-@]/.test(v) ? "'" + v : v; };
    sh.appendRow([new Date(), 'Portal Waspang', plain(user), peran, aksi, plain(String(detail).slice(0, 500))]);
    var row = sh.getLastRow(), w = Math.min(10, Math.max(1, row - 4));
    // Format 10 baris terakhir saja (baris lain bisa ditulis bersamaan oleh pemicu edit/portal lain).
    sh.getRange(row - w + 1, 1, w, 1).setNumberFormat('dd mmm yyyy HH:mm');
    sh.getRange(row - w + 1, 1, w, 6).setVerticalAlignment('middle').setWrap(true);
    logResetIfFull_(sh);
  } catch (e) { console.error('LOG HISTORY: ' + e); }
}

// Perintah bot yang hanya membaca/menampilkan data (tidak mengubah Script Properties, sheet atau mengirim ke grup).
function waCmdBaca_(p) {
  var arg = String(p.text || '').trim().replace(/^[!\/]?\S+\s*/, '');
  if (/^(bantu|bantuan|menu|help|\?|stok|stock|saldo|progres|progress|rekap|harian|site|cari|catatan|pengingat|stokmin|menipis|mingguan|mangkrak|bulanan|status|potongan|ba|panduan|pagi|belum|foto|izin|atp|rfs|mandor|selisih|log|sapa|tanya|mandorkey)$/.test(p.cmd)) return true;
  if (/^(tagihan|bapekerjaan|tagihanmandor)$/.test(p.cmd)) return !/^hapus\b/i.test(arg);
  if (p.cmd === 'iris') return !/^((on|off|nyala|mati|aktif)\b|kuota\s+\d+|model\s+\S+|sapa\b|perkenalan\b.*\bkirim\b|(stiker|sticker)\s+(?:(?:otomatis|jadwal|auto)\s+(?:on|off|nyala|mati)\b|\S+\s+kirim\b))/i.test(arg);
  if (p.cmd === 'sore') return !/^kirim\b/i.test(arg);
  if (p.cmd === 'boq') return !/^ok\b/i.test(arg);
  if (/^(tim|batas|wh|grup|group|tunda|ok)$/.test(p.cmd)) return !arg;
  return false;
}

function wsSession_(sid) {
  if (!/^[A-Za-z0-9]{32,80}$/.test(String(sid || ''))) return null;
  var raw = CacheService.getScriptCache().get('ws_' + sid);
  return raw ? JSON.parse(raw) : null;
}

// Total yang diubah RPM dicatat sebagai baris koreksi (selisihnya) di DAILY REPORT EMR.
function setTotalByRpm_(payload) {
  var s = wsSession_(payload.session);
  if (!s) return { status: 'error', message: 'Sesi habis. Buka Portal Waspang lagi dari Gateway.' };
  if (s.role !== 'rpm') return { status: 'error', message: 'Hanya akun RPM yang boleh mengubah Total.' };
  var key = String(payload.key || '').trim(), total = Number(payload.total);
  if (!totalsClusterKey_(payload.cluster) || !key || !(total >= 0)) return { status: 'error', message: 'Data Total tidak lengkap.' };
  total = Math.floor(total);
  var name = s.name || s.username, sow = payload.sow || sowFromId_(payload.cluster), names = payload.names || {};
  if (payload.itemName && !names[key]) names[key] = payload.itemName;
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = dailySheet_();
    addOpeningBalance_(sh, payload.cluster, sow, payload.base, name, names);
    var keys = (payload.keys || []).slice();
    if (keys.indexOf(key) < 0) keys.push(key);
    var cur = clusterTotals_(sh, payload.cluster, keys, sow).raw[key] || 0;
    if (total !== cur) {
      var by = {};
      by[key] = total - cur;
      appendDailyRow_(sh, {
        'Tanggal': "'" + todayText_(),
        'Cluster Name': siteName_(payload.cluster),
        'SOW': sow || '',
        'PIC': name,
        'Ringkasan Pencapaian': 'Koreksi Total oleh RPM ' + name + ': ' + (payload.itemName || key) + ' dari ' + cur + ' menjadi ' + total,
        'Today Activity': 'Koreksi Total (RPM)'
      }, by, names);
      invalidateClusterCache_(payload.cluster, sow);
    }
  } finally {
    lock.releaseLock();
  }
  return { status: 'success' };
}

// ===================== JURNAL & PEMULIHAN OTOMATIS =====================
// Setiap baris DAILY REPORT EMR dan LOG FOTO WASPANG juga disalin ke tab JURNAL WASPANG di spreadsheet LOG ARSIP
// (file terpisah). Tiap jam (trigger cekGatewayBot) jurnal dicocokkan dengan spreadsheet Waspang: baris yang hilang,
// misalnya karena versi spreadsheet dikembalikan atau terhapus tidak sengaja, ditulis lagi lalu admin diberi tahu.
// Hapus laporan yang disengaja lewat "revisi hapus" ditandai di jurnal, jadi tidak dipulihkan.
var JURNAL_SH_ = 'JURNAL WASPANG';
var JURNAL_HARI_ = 45;   // hanya baris jurnal 45 hari terakhir yang dicocokkan
var JURNAL_MAKS_OTOMATIS_ = 30;   // lebih dari ini sekali jalan = kemungkinan salah baca; tunggu perintah pulihkan
var JURNAL_TAB_ = {
  'DAILY REPORT EMR': { kolom: ['timestamp', 'cluster name', 'sow', 'pic'], sheet: function () { return dailySheet_(); }, nama: 'Daily Report' },
  'LOG FOTO WASPANG': { kolom: ['timestamp', 'site name', 'nama file'], sheet: function () { return sheetWithHeader_('LOG FOTO WASPANG', PHOTO_LOG_HEADER_); }, nama: 'log foto' }
};

function jurnalSheet_(buat) {
  var ss = SpreadsheetApp.openById(LOG_ARSIP_SS_ID), sh = ss.getSheetByName(JURNAL_SH_);
  if (!sh && buat) {
    sh = ss.insertSheet(JURNAL_SH_);
    sh.getRange(1, 1, 1, 5).setValues([['Waktu', 'Tab', 'Kunci', 'Status', 'Data']]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

function jurnalNilaiKunci_(v) {
  if (v instanceof Date) return botWita_(v.getTime(), 'yyyy-MM-dd HH:mm');
  var m = /^'?(\d{1,2})\/(\d{1,2})\/(\d{4})[ ,]+(\d{1,2})[:.](\d{2})/.exec(String(v == null ? '' : v));
  if (m) return m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) + ' ' + ('0' + m[4]).slice(-2) + ':' + m[5];
  return String(v == null ? '' : v).replace(/^'/, '').replace(/\s+/g, ' ').trim().toLowerCase();
}
function jurnalKunci_(tab, h, row) {
  var base = tab + '|' + JURNAL_TAB_[tab].kolom.map(function (k) { return h.idx[k] === undefined ? '' : jurnalNilaiKunci_(row[h.idx[k]]); }).join('|');
  // Bedakan baris Saldo awal / Koreksi Total dari Daily Report biasa di menit yang sama agar tidak bertabrakan kunci.
  if (tab === 'DAILY REPORT EMR' && h.idx['today activity'] !== undefined) {
    var act = String(row[h.idx['today activity']] || '').trim().toLowerCase();
    if (/^saldo awal/.test(act)) return base + '|saldo';
    if (/^koreksi total/.test(act)) return base + '|koreksi';
  }
  return base;
}
// Baris -> JSON {judul kolom (dinormalkan): isi}; tanggal disimpan sebagai {$d: ms}.
// dariSheet = baris hasil getValues: teks yang mirip angka/tanggal memang sel teks, jadi saat ditulis lagi diberi ' .
function jurnalData_(h, row, dariSheet) {
  var o = dariSheet ? { $s: 1 } : {};
  Object.keys(h.idx).forEach(function (k) {
    var v = row[h.idx[k]];
    if (v === '' || v == null) return;
    o[k] = v instanceof Date ? { $d: v.getTime() } : v;
  });
  return JSON.stringify(o).slice(0, 49000);
}
function jurnalBaris_(h, json) {
  var o = JSON.parse(json), teks = o.$s, row = [];
  delete o.$s;
  for (var i = 0; i < h.width; i++) row.push('');
  Object.keys(o).forEach(function (k) {
    var c = h.idx[k], v = o[k];
    if (c === undefined) return;
    if (v && typeof v === 'object' && v.$d) v = new Date(v.$d);
    else if (typeof v === 'string' && (/^[=+@]/.test(v) || (teks && /^[\d\/.,:\s+-]+$/.test(v)))) v = "'" + v;   // tetap teks
    row[c] = v;
  });
  return row;
}

function jurnalCatat_(tab, h, rows) {
  var lock = LockService.getScriptLock(), locked = false;
  try { locked = lock.tryLock(15000); } catch (le) {}
  try {
    var sh = jurnalSheet_(true), now = new Date();
    if (sh.getLastRow() < 2 && tab) jurnalAwal_(sh);   // jurnal baru: salin isi yang sudah ada dulu
    var vals = rows.map(function (r) { return [now, tab, jurnalKunci_(tab, h, r), '', jurnalData_(h, r)]; });
    if (vals.length) {
      sh.getRange(sh.getLastRow() + 1, 1, vals.length, 5).setValues(vals);
      SpreadsheetApp.flush();
    }
  } catch (e) { console.error('Jurnal: ' + e); }
  finally { if (locked) { try { lock.releaseLock(); } catch (re) {} } }
}

// Isi awal jurnal = semua baris yang sekarang ada di kedua tab (supaya baris lama juga bisa dipulihkan).
function jurnalAwal_(sh) {
  var now = new Date(), vals = [];
  Object.keys(JURNAL_TAB_).forEach(function (tab) {
    var t = JURNAL_TAB_[tab].sheet(), h = sheetHeader_(t), n = t.getLastRow() - 1;
    if (n < 1) return;
    t.getRange(2, 1, n, h.width).getValues().forEach(function (r) {
      if (r.join('') !== '') vals.push([now, tab, jurnalKunci_(tab, h, r), 'awal', jurnalData_(h, r, true)]);
    });
  });
  if (vals.length) sh.getRange(sh.getLastRow() + 1, 1, vals.length, 5).setValues(vals);
}

// Tandai baris jurnal dengan kunci itu: status 'hapus' (tidak dipulihkan) dan/atau data baru setelah revisi.
function jurnalTandai_(kunci, status, row, h) {
  try {
    var sh = jurnalSheet_(false);
    if (!sh || sh.getLastRow() < 2) return;
    var n = sh.getLastRow() - 1, ks = sh.getRange(2, 3, n, 1).getValues();
    for (var i = n - 1; i >= 0; i--) if (ks[i][0] === kunci) {
      if (status) sh.getRange(i + 2, 4).setValue(status);
      if (row && h) { sh.getRange(i + 2, 3, 1, 3).setValues([[jurnalKunci_('DAILY REPORT EMR', h, row), status || '', jurnalData_(h, row, true)]]); }
      return;
    }
  } catch (e) { console.error('Jurnal tandai: ' + e); }
}

// Cocokkan jurnal dengan spreadsheet Waspang dan tulis lagi baris yang hilang. paksa = dari perintah (selalu menjawab).
function botPulih_(paksa) {
  var props = PropertiesService.getScriptProperties(), now = Date.now();
  if (!paksa && now - Number(props.getProperty('BOT_PULIH_LAST') || 0) < 55 * 60000) return '';
  props.setProperty('BOT_PULIH_LAST', String(now));
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return paksa ? 'Pemulihan sedang berjalan, coba lagi sebentar.' : '';
  try {
    var jsh = jurnalSheet_(true);
    if (jsh.getLastRow() < 2) { jurnalAwal_(jsh); props.setProperty('BOT_PULIH_INFO', 'jurnal dimulai ' + botWita_(now, 'dd/MM')); return paksa ? '🔧 Jurnal baru dibuat dari isi spreadsheet sekarang. Pengecekan berikutnya akan memulihkan baris yang hilang setelah ini.' : ''; }
    var n = jsh.getLastRow() - 1, start = Math.max(0, n - 12000), batas = now - JURNAL_HARI_ * 864e5;
    var jr = jsh.getRange(start + 2, 1, n - start, 4).getValues(), hasil = [], total = 0, ditahan = [];   // kolom Data dibaca hanya untuk yang hilang
    Object.keys(JURNAL_TAB_).forEach(function (tab) {
      var t = JURNAL_TAB_[tab].sheet(), h = sheetHeader_(t), ada = {}, last = t.getLastRow();
      if (last > 1) t.getRange(2, 1, last - 1, h.width).getValues().forEach(function (r) { ada[jurnalKunci_(tab, h, r)] = 1; });
      var hapus = {}, hilang = [], dilihat = {};
      jr.forEach(function (j) { if (j[1] === tab && j[3] === 'hapus') hapus[j[2]] = 1; });
      jr.forEach(function (j, i) {
        if (j[1] !== tab || !j[2] || hapus[j[2]] || ada[j[2]] || dilihat[j[2]]) return;
        if (!(j[0] instanceof Date) || j[0].getTime() < batas) return;
        // Kompatibilitas kunci lama (tanpa akhiran |saldo / |koreksi) agar baris lama tidak dipulihkan dobel.
        if (tab === 'DAILY REPORT EMR' && (ada[j[2] + '|saldo'] || ada[j[2] + '|koreksi'])) {
          try {
            var oldJson = String(jsh.getRange(start + 2 + i, 5).getValue() || '');
            if (/"today activity"\s*:\s*"(?:saldo awal|koreksi total)/i.test(oldJson)) return;
          } catch (oe) {}
        }
        dilihat[j[2]] = 1; hilang.push({ i: i, j: j });
      });
      if (!hilang.length) return;
      if (!paksa && hilang.length > JURNAL_MAKS_OTOMATIS_) { ditahan.push(hilang.length + ' ' + JURNAL_TAB_[tab].nama); return; }   // terlalu banyak: tunggu admin
      var rows = hilang.map(function (x) { return jurnalBaris_(h, String(jsh.getRange(start + 2 + x.i, 5).getValue())); });
      t.getRange(t.getLastRow() + 1, 1, rows.length, h.width).setValues(rows);
      var tc = h.idx['timestamp'];
      if (tc !== undefined && t.getLastRow() > 2) t.getRange(2, 1, t.getLastRow() - 1, h.width).sort({ column: tc + 1, ascending: true });
      if (tab === 'DAILY REPORT EMR') {
        try { formatDailyRows_(t); } catch (e) {}
        // Total cluster yang barisnya dipulihkan berubah: buang cache supaya portal langsung memakai angka baru.
        wsDailyRowsMemo_ = {};
        hilang.forEach(function (x) { var k = String(x.j[2] || '').split('|'); if (k[2]) invalidateClusterCache_(k[2], k[3] || ''); });
      }
      var jam = botWita_(now, 'dd/MM HH:mm');
      hilang.forEach(function (x) { jsh.getRange(start + 2 + x.i, 4).setValue('dipulihkan ' + jam); });
      total += hilang.length;
      var contoh = hilang.slice(0, 8).map(function (x) {
        var k = x.j[2].split('|');
        return '- ' + (k[2] || '').toUpperCase().slice(0, 60) + (tab === 'LOG FOTO WASPANG' && k[3] ? ' · ' + k[3] : '') + (k[1] ? ' (' + k[1].slice(8, 10) + '/' + k[1].slice(5, 7) + ' ' + k[1].slice(11) + ')' : '');
      });
      hasil.push('*' + hilang.length + ' ' + JURNAL_TAB_[tab].nama + '* ditulis lagi:');
      hasil = hasil.concat(contoh, hilang.length > 8 ? ['- ... ' + (hilang.length - 8) + ' lagi'] : []);
    });
    var to = botOwnerJid_(), antre = function (text, id) {
      if (to && !paksa) props.setProperty(WAQ_PREFIX_ + now + '_' + id, JSON.stringify({ t: now, n: 0, last: 0, files: [], mentions: [], to: to, text: waText_(text) }));
    };
    if (ditahan.length) {
      var tahan = '⚠️ *IRIS menemukan banyak data hilang*: ' + ditahan.join(', ') + ' (lebih dari ' + JURNAL_MAKS_OTOMATIS_ + ', tidak dipulihkan otomatis supaya aman).\nCek spreadsheet Waspang, lalu ketik ' + waKode_('pulihkan') + ' untuk menulis semuanya lagi.';
      if (props.getProperty('BOT_PULIH_TAHAN') !== ditahan.join()) { antre(tahan, 'tahan'); props.setProperty('BOT_PULIH_TAHAN', ditahan.join()); }
    } else props.deleteProperty('BOT_PULIH_TAHAN');
    props.setProperty('BOT_PULIH_INFO', (total ? total + ' baris dipulihkan ' + botWita_(now, 'dd/MM HH:mm') : ditahan.length ? 'menunggu admin: ' + ditahan.join(', ') + ' hilang' : 'semua lengkap'));
    if (!total) return paksa ? '✅ Semua Daily Report dan log foto lengkap (dicocokkan dengan jurnal ' + JURNAL_HARI_ + ' hari terakhir).' : '';
    var text = '🔧 *IRIS memulihkan data yang hilang*\n' + hasil.join('\n') +
      '\n> Sumber: tab ' + JURNAL_SH_ + ' (spreadsheet LOG ARSIP). Kalau memang sengaja dihapus, hapus lagi lewat ' + waKode_('revisi <site>') + ' lalu ' + waKode_('revisi hapus') + '.';
    antre(text, 'pulih');
    return text;
  } finally {
    lock.releaseLock();
  }
}
