# BookingAPI — Sistem Pemesanan Paket Acara Palu & Sulawesi Tengah

Proyek akhir (**Evaluasi Sub-CPMK 5 / Project Based Learning 2**) mata kuliah **Rekayasa API (F09252013)** Program Studi S1 Teknik Informatika, Universitas Tadulako oleh **Kelompok 7**.

Sistem ini menyediakan layanan **RESTful API (`/v1` & `/v2`)** dan **GraphQL (`/graphql`)** untuk pencatatan pemesanan paket acara (`Prewedding`, `Wedding`, `Graduation`, `Family`) di **Kota Palu dan Sulawesi Tengah**, lengkap dengan keamanan berlapis, dokumentasi OpenAPI 3.0.3, serta integrasi dua public API lokal/nasional.

---
## Anggota Kelompok 7

**Mata Kuliah:** Rekayasa API

| No. | Nama Anggota | NIM |
|:---:|---|:---:|
| 1 | Muhammad Fariid Faqih | F5512510007 |
| 2 | Muhamad Algifahri | F5512510008 |
| 3 | Selli Selvianti | F5512510023 |
| 4 | Fivian Dwi Intan | F5512510025 |


## 1. Spesifikasi Teknologi & Arsitektur

- **Runtime:** Node.js v24 (minimal v20.6 untuk dukungan `--env-file` dan `--watch`).
- **Tanpa Framework:** Dibangun murni di atas core module `http`, `fs/promises`, `path`, `crypto`, `readline/promises`, serta global `fetch` dengan `AbortSignal.timeout(8000)`.
- **Dependency Tunggal:** Hanya menggunakan package resmi `graphql` (`^16.15.0`).
- **Penyimpanan JSON Aman:** Menggunakan *write queue* dan penulisan atomik (`temp` + `fs.rename`) pada `data/bookings.json` dan `data/packages.json`.
- **Keamanan Berlapis (From Scratch):**
  1. **Lapis 1 (Identitas Aplikasi):** Validasi header `x-api-key` secara `crypto.timingSafeEqual` terhadap `data/api-keys.json` (kecuali `GET /openapi.yaml`).
  2. **Lapis 2 (Autentikasi Pengguna):** Password di-hash menggunakan `crypto.randomBytes(16)` (salt) + `crypto.scryptSync`, login (`POST /login`) menghasilkan **JWT `HS256`** (`HMAC-SHA256`, default masa berlaku `3600` detik), serta lockout **60 detik (`429`)** setelah 3 kali gagal login berturut-turut pada username yang sama.
  3. **Lapis 3 (Otorisasi Role):** Pembagian hak akses antara `admin` (akses penuh termasuk `DELETE`) dan `staff` (`GET`, `POST`, `PUT`; ditolak `403` pada `DELETE`).
- **Integrasi 2 Public API dengan Resilience (`Promise.allSettled`, Cache & Fallback):**
  1. **Refnusa API (`https://refnusa.dev/`):** Memeriksa status hari libur pada tanggal acara (`/v1/holidays/{date}`) dan kalender libur tahunan (`/v1/holidays?year={year}`), dengan cache in-memory 6 jam.
  2. **Data Terbuka BMKG (`https://api.bmkg.go.id/publik/prakiraan-cuaca`):** Mengambil prakiraan cuaca lokal (`adm4=72.71.08.1002` — Tondo, Mantikulore, Kota Palu, timezone `Asia/Makassar`), meratakan `data[].cuaca[][]`, mencocokkan `local_datetime`, menggunakan cache 30 menit, mengembalikan `out_of_range` jika di luar jendela ~3 hari, dan menyertakan atribusi resmi BMKG.

---

## 2. Struktur Direktori

```text
project-based-2-kelompok-7-api/
├── data/
│   ├── bookings.json                 # [COMMIT] Data pemesanan paket acara
│   ├── packages.json                 # [COMMIT] Data 4 kategori paket acara
│   ├── api-keys.example.json         # [COMMIT] Template registry API key (aman)
│   ├── api-keys.json                 # [IGNORE] Registry aplikasi & x-api-key lokal
│   └── users.json                    # [IGNORE] Akun pengguna (salt + scrypt hash)
├── postman/
│   ├── collections/
│   │   ├── BookingAPI Project Based 2/  # [COMMIT] Collection v3 YAML PBL 2 (29 request)
│   │   └── Project Based 1/             # [COMMIT] Arsip collection PBL 1
│   ├── environments/
│   │   └── local.environment.yaml       # [COMMIT] Environment v3 YAML (placeholder kosong)
│   └── globals/
│       └── workspace.globals.yaml       # [COMMIT] Konfigurasi global Postman
├── buat-user.js                      # [COMMIT] CLI pendaftaran akun lokal (admin/staff)
├── client-bookings.js                # [COMMIT] Client console interaktif (V1/V2, Auth, GraphQL)
├── openapi.yaml                      # [COMMIT] Dokumentasi kontrak OpenAPI 3.0.3
├── server-bookings.js                # [COMMIT] Server utama REST v1/v2 + Auth + GraphQL
├── .env.example                      # [COMMIT] Template environment variable
├── .env                              # [IGNORE] Konfigurasi PORT, API_KEY, TOKEN_SECRET, BMKG
├── .gitignore                        # [COMMIT] Pengabaian .env, users.json, api-keys.json, node_modules
├── package.json                      # [COMMIT] Konfigurasi & scripts (hanya graphql@16)
├── package-lock.json                 # [COMMIT] Lockfile dependency
├── README.md                         # [COMMIT] Modul pengerjaan ulang tim (Orang 1–4)
└── README_UTAMA.md                   # [COMMIT] Dokumentasi utama API
```

---

## 3. Persiapan File Lokal (Setelah `git clone`)

Demi keamanan, file `.env`, `data/api-keys.json`, dan `data/users.json` **tidak disertakan ke dalam repository Git**. Ikuti langkah berikut sebelum menyalakan server:

### Langkah 1 — Pasang Dependency
```bash
npm install
```
*(Pada Windows PowerShell dengan ExecutionPolicy terbatas, gunakan `npm.cmd install`.)*

### Langkah 2 — Buat File `.env`
Salin `.env.example` menjadi `.env` di root proyek, lalu isi nilai lokal Anda (jangan gunakan secret contoh):
```dotenv
PORT=4000
API_KEY=GANTI_DENGAN_API_KEY_CLIENT_CONSOLE
API_KEY_POSTMAN=GANTI_DENGAN_API_KEY_POSTMAN
TOKEN_SECRET=GANTI_DENGAN_SECRET_RANDOM_MINIMAL_32_KARAKTER
TOKEN_TTL_SECONDS=3600
BMKG_ADM4_CODE=72.71.08.1002
BMKG_LOCATION_NAME=Tondo, Mantikulore, Kota Palu, Sulawesi Tengah
```

### Langkah 3 — Inisialisasi `data/api-keys.json`
Saat `server-bookings.js` dijalankan pertama kali dan `data/api-keys.json` belum ada, server otomatis membuatnya dengan dua aplikasi terdaftar (`BookingAPI Client Console` dan `BookingAPI Postman`). Anda juga dapat membuat key acak secara manual:
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

### Langkah 4 — Daftarkan Akun Pengguna lewat CLI (`data/users.json`)
Jalankan perintah berikut pada terminal untuk membuat akun `admin` dan `staff`:
```bash
node buat-user.js admin <PASSWORD_ADMIN_LOKAL> admin
node buat-user.js staff <PASSWORD_STAFF_LOKAL> staff
```

---

## 4. Menjalankan Server & Client Console

### Menjalankan Server Utama
```bash
npm start
# atau mode auto-reload saat pengembangan:
npm run dev
```

### Menjalankan Aplikasi Client Console
Buka terminal kedua dan jalankan:
```bash
npm run client
```
Client console mendukung pemilihan versi REST aktif (**`V1 - Legacy`** atau **`V2 - Current`**, default V2), login sesi di memori, manajemen booking, daftar paket, kalender Refnusa, cuaca BMKG, serta uji GraphQL.

### Memeriksa Sintaks Kode
```bash
npm run check
```

---

## 5. Daftar Versi API, Matriks Keamanan & Contoh Request

### Kebijakan Versioning (`/v1` vs `/v2`)
- **Versi `/v1` (`Deprecated`):** Melayani `/v1/bookings`, `/v1/bookings/summary`, `/v1/bookings/{id}`, dan `/v1/holidays` dengan format *snake_case* (`nama_pelanggan`, `tanggal_booking`, `paket`, `jumlah_orang`). Seluruh response `/v1` menyertakan header `Sunset: Wed, 30 Jun 2027 00:00:00 GMT`.
- **Versi `/v2` (`Aktif`):** Menerapkan *breaking change* ke *camelCase* (`customerName`, `eventDate`, `packageId`, `package`, `participantCount`, `holidayInfo`, `weatherInfo`), serta menyediakan `/v2/packages`, `/v2/holidays`, dan `/v2/weather`.
- **Endpoint di Luar Versi:** `POST /login`, `GET /me`, `POST /graphql`, dan `GET /openapi.yaml` (publik tanpa `x-api-key`).

### Matriks Keamanan Endpoint

| Endpoint / Operasi | `x-api-key` | Bearer Token | Role Diizinkan | Status Gagal |
| :--- | :---: | :---: | :--- | :--- |
| `GET /openapi.yaml` | Tidak | Tidak | Publik | `404`, `405` |
| `POST /login` | Wajib | Tidak | Semua (`429` setelah 3x gagal) | `400`, `401`, `405`, `429` |
| `GET /me` | Wajib | Wajib | `admin`, `staff` | `401`, `405` |
| `GET /v1/*`, `GET /v2/*` | Wajib | Tidak | Semua | `400`, `401`, `404`, `405` |
| `POST` & `PUT` (`/v1/bookings`, `/v2/bookings`) | Wajib | Wajib | `admin`, `staff` | `400`, `401`, `404`, `405` |
| `DELETE` (`/v1/bookings/{id}`, `/v2/bookings/{id}`) | Wajib | Wajib | `admin` saja | `400`, `401`, `403`, `404`, `405` |
| `POST /graphql` (Query `bookings`, `packages`, `holidays`, `weather`) | Wajib | Tidak | Semua | `401` (API Key), `errors` |
| `POST /graphql` (Mutation `createBooking`, `updateBooking`) | Wajib | Wajib | `admin`, `staff` | HTTP `200` + `errors` (`401`) |
| `POST /graphql` (Mutation `deleteBooking`) | Wajib | Wajib | `admin` saja | HTTP `200` + `errors` (`401`/`403`) |

### Contoh Request Singkat

```bash
# 1. Login untuk memperoleh Bearer token
curl -X POST http://localhost:4000/login \
  -H "x-api-key: <API_KEY_LOKAL>" \
  -H "Content-Type: application/json" \
  -d '{"username":"staff","password":"<PASSWORD_STAFF>"}'

# 2. Tambah booking V2 (butuh x-api-key + Bearer token staff/admin)
curl -i -X POST http://localhost:4000/v2/bookings \
  -H "x-api-key: <API_KEY_LOKAL>" \
  -H "Authorization: Bearer <TOKEN_JWT>" \
  -H "Content-Type: application/json" \
  -d '{"customerName":"Nadia Palu","eventDate":"2026-12-25","packageId":2,"participantCount":4,"status":"menunggu"}'

# 3. Query GraphQL dengan argumen dan relasi Package
curl -X POST http://localhost:4000/graphql \
  -H "x-api-key: <API_KEY_LOKAL>" \
  -H "Content-Type: application/json" \
  -d '{"query":"query { bookings(packageId: 2) { id customerName package { id name } } }"}'
```

---

## 6. Dokumentasi OpenAPI & Pengujian Otomatis Postman

1. **Validasi Swagger Editor:** Buka `https://editor.swagger.io`, salin seluruh isi `openapi.yaml` (atau akses `http://localhost:4000/openapi.yaml`), dan pastikan spesifikasi OpenAPI `3.0.3` tampil bersih tanpa error.
2. **Postman Collection Runner (Postman v12 Local View):**
   - Buka folder proyek ini pada **Postman Desktop (v12+ Local View)** sehingga `postman/collections/BookingAPI Project Based 2/` dan `postman/environments/local.environment.yaml` (**BookingAPI PBL2 Local**) terbaca otomatis.
   - Isi **Current Value** lokal pada `api_key`, `api_key_postman`, `admin_password`, dan `staff_password`.
   - Pastikan server berjalan di `http://localhost:4000`, lalu klik kanan **BookingAPI Project Based 2** $\rightarrow$ **Run**.
   - Seluruh skenario uji (`01`–`23`) berjalan berurutan dan bersifat *idempotent* (data uji dari `07` dan `19a` otomatis dihapus oleh `10` dan `19b` sehingga dapat dijalankan berulang kali).
