# IRIS WA Gateway: Integrasi MCP & Auto-Failover Anti Mati Lampu

Panduan ini menjelaskan dua fitur baru yang tergabung langsung di `IRIS WA Gateway` tanpa biaya bulanan tambahan:
1. **MCP WhatsApp Terintegrasi** (`wa-gateway/mcp-server.mjs`) — memakai 1 sesi WhatsApp yang sama dengan IRIS.
2. **Auto-Failover Primary / Backup** — cadangan otomatis mengambil alih bila PC kantor mati listrik / internet putus.

---

## 1. Menyalakan MCP di Antigravity / Claude / Cursor

`gateway.mjs` otomatis membuka jembatan lokal `POST http://127.0.0.1:8737/api/mcp` yang dilindungi token (`mcpToken` atau `secret` dari `config.json`).

Tambahkan konfigurasi berikut pada pengaturan MCP klien AI Anda:

```json
{
  "mcpServers": {
    "iris-whatsapp": {
      "command": "node",
      "args": ["C:/path/ke/IRIS-Gateway/app/mcp-server.mjs"],
      "env": {
        "IRIS_DATA": "C:/path/ke/IRIS-Gateway/data",
        "IRIS_GATEWAY_URL": "http://127.0.0.1:8737",
        "IRIS_BACKUP_GATEWAY_URL": ""
      }
    }
  }
}
```

### Tool yang Tersedia
- `iris_status` — cek status koneksi WA, mode Primary/Backup, antrean, & statistik harian.
- `wa_list_chats` — daftar grup & kontak terbaru beserta JID-nya.
- `wa_read_messages` — baca pesan terakhir (bisa filter nama grup/kontak & waktu).
- `wa_search_messages` — cari pesan berdasarkan kata kunci atau pengirim.
- `iris_ask` — jalankan perintah baca bot IRIS (`rekap`, `progres <site>`, `stok`, `status`, `iris <pertanyaan>`).
- `wa_send_message` — kirim pesan WA (**dimatikan secara bawaan** demi keamanan anti *prompt-injection*).

### Opsi Keamanan di `config.json` (opsional)
- `"mcpToken"`: token rahasia khusus MCP (minimal 16 karakter; bila kosong otomatis memakai `secret`).
- `"mcpAllowSend": true`: baru aktifkan jika memang ingin mengizinkan AI mengirim pesan WA.
- `"mcpAllowedJids": ["Report Waspang", "62812..."]`: batasi tujuan yang boleh dikirimi pesan oleh MCP.
- `"mcpOwner": "62812..."`: nomor pemilik yang dipakai saat `iris_ask` memanggil perintah admin baca.

---

## 2. Backup Otomatis Anti Mati Lampu (Rp 0/bulan)

Jalankan `IRIS WA Gateway` di **2 perangkat terpisah** (misal PC kantor sebagai **Utama** + laptop rumah atau **HP Android bekas pakai Termux** sebagai **Cadangan**):

### A. Di Perangkat Utama (PC Kantor)
Tidak perlu ubah apa-apa (`role` bawaan adalah `"primary"`). Opsional tambahkan di `config.json`:
```json
"role": "primary",
"instance": "pc-kantor"
```

### B. Di Perangkat Cadangan (Laptop Rumah / HP Android Termux / Oracle Cloud Free)
1. Salin folder `wa-gateway` (**JANGAN** salin folder `data/auth` dari PC kantor — hapus `data/auth` agar ditautkan sebagai Perangkat Tertaut ke-2 di WhatsApp!).
2. Di `data/config.json` perangkat cadangan, pakai `url`, `secret`, dan `group` yang sama persis, lalu tambahkan:
   ```json
   "role": "backup",
   "instance": "backup-rumah",
   "failoverTimeout": 180
   ```
3. Jalankan `node gateway.mjs` lalu scan QR dari HP WhatsApp (sebagai Perangkat Tertaut ke-2).

### Cara Kerja Otomatis
- Saat PC kantor menyala normal: perangkat cadangan tetap tersambung ke WA dalam mode **Standby** (diam, **tidak** mengambil antrean & **tidak** membalas `!` dobel).
- Saat listrik kantor padam > **180 detik**: perangkat cadangan **otomatis mengambil alih**, langsung melayani antrean & perintah `!`, lalu mengirim notifikasi `⚡ Failover IRIS Aktif` ke WA pemilik.
- Saat listrik kantor nyala lagi: PC kantor otomatis mengambil alih kembali, perangkat cadangan kembali ke **Standby**, dan pemilik menerima notifikasi `✅ Server Utama IRIS Pulih`.

### Tips Singkat HP Android Bekas (Termux, Gratis + Baterai Sendiri)
1. Pasang **Termux** (dari F-Droid / GitHub, bukan Play Store lama).
2. Jalankan:
   ```bash
   pkg update && pkg install -y nodejs git
   termux-wake-lock
   git clone https://github.com/buanamenara/portal-ftth.git
   cd portal-ftth/wa-gateway && npm install
   ```
3. Buat `../data/config.json` dengan `"role": "backup"`, lalu jalankan `node gateway.mjs` dan scan QR.
