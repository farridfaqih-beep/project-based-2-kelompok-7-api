console.log('BookingAPI Project Based 2 - Kelompok 7 Rekayasa API');
console.log('Muhammad Fariid Faqih - F5512510007');
console.log('Muhamad Algifahri - F5512510008');
console.log('Selli Selvianti - F5512510023');
console.log('Fivian Dwi Intan - F5512510025');

// ---------- IMPORTS DAN KONFIGURASI ----------
const http = require('http');
const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');
const crypto = require('crypto');
const { buildSchema, graphql } = require('graphql');

const DATA_FILE = path.join(__dirname, 'data', 'bookings.json');
const PACKAGES_FILE = path.join(__dirname, 'data', 'packages.json');
const USERS_FILE = path.join(__dirname, 'data', 'users.json');
const KEY_FILE = path.join(__dirname, 'data', 'api-keys.json');
const ENV_FILE = path.join(__dirname, '.env');
const OPENAPI_FILE = path.join(__dirname, 'openapi.yaml');

const V1_SUNSET = 'Wed, 30 Jun 2027 00:00:00 GMT';
const VALID_STATUSES = ['menunggu', 'dikonfirmasi', 'selesai', 'dibatalkan'];
const BMKG_ATTRIBUTION = 'Sumber: BMKG (Badan Meteorologi, Klimatologi, dan Geofisika)';
const REFNUSA_ATTRIBUTION = 'Refnusa API (https://refnusa.dev/)';

const REFNUSA_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 jam
const BMKG_CACHE_TTL_MS = 30 * 60 * 1000; // 30 menit
const LOCKOUT_MAX_ATTEMPTS = 3;
const LOCKOUT_DURATION_MS = 60 * 1000; // 60 detik

// ---------- PEMBACAAN ENVIRONMENT ----------
function muatEnvFallback() {
  if (!fsSync.existsSync(ENV_FILE)) return;
  const isi = fsSync.readFileSync(ENV_FILE, 'utf8');
  for (const barisMentah of isi.split(/\r?\n/)) {
    const baris = barisMentah.trim();
    if (!baris || baris.startsWith('#')) continue;
    const idx = baris.indexOf('=');
    if (idx === -1) continue;
    const key = baris.slice(0, idx).trim();
    const val = baris.slice(idx + 1).trim();
    if (key && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

muatEnvFallback();

const PORT = Number(process.env.PORT || 4000);
const API_KEY = process.env.API_KEY;
const API_KEY_POSTMAN = process.env.API_KEY_POSTMAN;
const TOKEN_SECRET = process.env.TOKEN_SECRET;
const TOKEN_TTL_SECONDS = Number(process.env.TOKEN_TTL_SECONDS || 3600);
const BMKG_ADM4_CODE = process.env.BMKG_ADM4_CODE || '72.71.08.1002';
const BMKG_LOCATION_NAME = process.env.BMKG_LOCATION_NAME || 'Tondo, Mantikulore, Kota Palu, Sulawesi Tengah';

if (!TOKEN_SECRET) {
  console.error('TOKEN_SECRET wajib diatur pada .env. Jalankan: node --env-file=.env server-bookings.js');
  process.exit(1);
}

// ---------- DATA STORAGE ----------
let writeQueue = Promise.resolve();
let lastBookingId = 0;

function jalankanTulisBerurutan(tugas) {
  const hasil = writeQueue.then(tugas, tugas);
  writeQueue = hasil.catch(() => {});
  return hasil;
}

async function tulisJSONAtomik(filePath, data) {
  return jalankanTulisBerurutan(async () => {
    const dir = path.dirname(filePath);
    await fs.mkdir(dir, { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tempPath, JSON.stringify(data, null, 2), 'utf8');
    await fs.rename(tempPath, filePath);
  });
}

async function bacaData() {
  const isi = await fs.readFile(DATA_FILE, 'utf8');
  const data = JSON.parse(isi);
  for (const item of data) {
    if (Number.isInteger(item.id) && item.id > lastBookingId) {
      lastBookingId = item.id;
    }
  }
  return data;
}

async function simpanData(data) {
  await tulisJSONAtomik(DATA_FILE, data);
}

async function bacaPackages() {
  const isi = await fs.readFile(PACKAGES_FILE, 'utf8');
  return JSON.parse(isi);
}

async function bacaUsers() {
  try {
    const isi = await fs.readFile(USERS_FILE, 'utf8');
    return JSON.parse(isi);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

function buatIdBookingBaru(data) {
  const maxDalamFile = data.length ? Math.max(...data.map((b) => Number(b.id) || 0)) : 0;
  lastBookingId = Math.max(lastBookingId, maxDalamFile) + 1;
  return lastBookingId;
}

// ---------- HTTP HELPERS ----------
function kirimJSON(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function kirimError(res, status, pesan) {
  kirimJSON(res, status, { error: pesan });
}

function buatError(statusCode, pesan, extensions) {
  const err = new Error(pesan);
  err.statusCode = statusCode;
  if (extensions) {
    err.extensions = extensions;
  }
  return err;
}

function bacaBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';

    req.on('data', (chunk) => {
      body += chunk;
    });

    req.on('end', () => {
      if (!body.trim()) {
        return resolve(null);
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(buatError(400, 'Body request bukan JSON yang valid'));
      }
    });

    req.on('error', reject);
  });
}

// ---------- VALIDASI ----------
function isValidDateString(tanggalStr) {
  if (typeof tanggalStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(tanggalStr)) {
    return false;
  }
  const tanggal = new Date(`${tanggalStr}T00:00:00Z`);
  return !Number.isNaN(tanggal.getTime()) && tanggal.toISOString().slice(0, 10) === tanggalStr;
}

function validasiV1(input, packages) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Body harus berupa objek JSON' };
  }

  for (const field of ['nama_pelanggan', 'tanggal_booking', 'paket', 'status']) {
    if (typeof input[field] !== 'string' || !input[field].trim()) {
      return { error: `Field ${field} wajib diisi` };
    }
  }

  if (!isValidDateString(input.tanggal_booking)) {
    return { error: 'Tanggal harus menggunakan format YYYY-MM-DD yang valid' };
  }

  if (!Number.isInteger(input.jumlah_orang) || input.jumlah_orang < 1) {
    return { error: 'jumlah_orang harus berupa bilangan bulat minimal 1' };
  }

  const statusBersih = input.status.trim().toLowerCase();
  if (!VALID_STATUSES.includes(statusBersih)) {
    return { error: `Status harus salah satu dari: ${VALID_STATUSES.join(', ')}` };
  }

  const paketInput = input.paket.trim().toLowerCase();
  const pkg = packages.find((p) => p.name.toLowerCase() === paketInput);
  if (!pkg) {
    return {
      error: `Paket tidak dikenal. Pilihan tersedia: ${packages.map((p) => p.name).join(', ')}`
    };
  }

  return {
    error: null,
    data: {
      customerName: input.nama_pelanggan.trim(),
      eventDate: input.tanggal_booking,
      packageId: pkg.id,
      packageName: pkg.name,
      participantCount: input.jumlah_orang,
      status: statusBersih
    }
  };
}

function validasiV2(input, packages) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'Body harus berupa objek JSON' };
  }

  if (typeof input.customerName !== 'string' || !input.customerName.trim()) {
    return { error: 'Field customerName wajib diisi' };
  }

  if (!isValidDateString(input.eventDate)) {
    return { error: 'Field eventDate harus menggunakan format YYYY-MM-DD yang valid' };
  }

  const packageId = Number(input.packageId);
  if (!Number.isInteger(packageId) || packageId < 1) {
    return { error: 'Field packageId harus berupa bilangan bulat positif' };
  }

  const pkg = packages.find((p) => p.id === packageId);
  if (!pkg) {
    return { error: `Package dengan id ${packageId} tidak ditemukan` };
  }

  if (!Number.isInteger(input.participantCount) || input.participantCount < 1) {
    return { error: 'Field participantCount harus berupa bilangan bulat minimal 1' };
  }

  if (typeof input.status !== 'string' || !input.status.trim()) {
    return { error: 'Field status wajib diisi' };
  }

  const statusBersih = input.status.trim().toLowerCase();
  if (!VALID_STATUSES.includes(statusBersih)) {
    return { error: `Status harus salah satu dari: ${VALID_STATUSES.join(', ')}` };
  }

  return {
    error: null,
    data: {
      customerName: input.customerName.trim(),
      eventDate: input.eventDate,
      packageId: pkg.id,
      packageName: pkg.name,
      participantCount: input.participantCount,
      status: statusBersih
    }
  };
}

// ---------- CRYPTO DAN AUTENTIKASI ----------
const loginFailures = new Map();

function samaAman(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function passwordCocok(password, user) {
  const hash = crypto.scryptSync(password, user.salt, 32).toString('hex');
  return samaAman(hash, user.passwordHash);
}

function keBase64Url(data) {
  return Buffer.from(JSON.stringify(data)).toString('base64url');
}

function tandaTangan(teks) {
  return crypto.createHmac('sha256', TOKEN_SECRET).update(teks).digest('base64url');
}

function buatToken(user) {
  const now = Math.floor(Date.now() / 1000);
  const header = keBase64Url({ alg: 'HS256', typ: 'JWT' });
  const payload = keBase64Url({
    sub: String(user.id),
    username: user.username,
    role: user.role,
    iat: now,
    exp: now + TOKEN_TTL_SECONDS
  });
  const ttd = tandaTangan(`${header}.${payload}`);
  return `${header}.${payload}.${ttd}`;
}

function bacaToken(token) {
  const bagian = token.split('.');
  if (bagian.length !== 3) {
    throw buatError(401, 'Format token tidak valid', {
      code: 'UNAUTHENTICATED',
      httpStatus: 401
    });
  }

  const [header, payload, ttd] = bagian;
  if (!samaAman(ttd, tandaTangan(`${header}.${payload}`))) {
    throw buatError(401, 'Tanda tangan token tidak cocok', {
      code: 'UNAUTHENTICATED',
      httpStatus: 401
    });
  }

  let isi;
  try {
    isi = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw buatError(401, 'Payload token tidak valid', {
      code: 'UNAUTHENTICATED',
      httpStatus: 401
    });
  }

  if (typeof isi.exp !== 'number' || isi.exp < Math.floor(Date.now() / 1000)) {
    throw buatError(401, 'Token sudah kedaluwarsa, silakan login kembali', {
      code: 'UNAUTHENTICATED',
      httpStatus: 401
    });
  }

  return isi;
}

function bacaPengguna(req) {
  const nilai = req.headers['authorization'];
  if (!nilai || !nilai.startsWith('Bearer ')) {
    return null;
  }
  return bacaToken(nilai.slice(7).trim());
}

function periksaLockout(username) {
  const state = loginFailures.get(username);
  if (!state || !state.lockedUntil) return;
  const sisaMs = state.lockedUntil - Date.now();
  if (sisaMs > 0) {
    const sisaDetik = Math.ceil(sisaMs / 1000);
    throw buatError(429, `Terlalu banyak percobaan login gagal. Coba lagi dalam ${sisaDetik} detik.`);
  }
  loginFailures.delete(username);
}

function catatKegagalanLogin(username) {
  const prev = loginFailures.get(username) || { count: 0, lockedUntil: null };
  const nextCount = prev.count + 1;
  if (nextCount >= LOCKOUT_MAX_ATTEMPTS) {
    loginFailures.set(username, {
      count: nextCount,
      lockedUntil: Date.now() + LOCKOUT_DURATION_MS
    });
  } else {
    loginFailures.set(username, { count: nextCount, lockedUntil: null });
  }
}

function hapusKegagalanLogin(username) {
  loginFailures.delete(username);
}

// ---------- API KEY DAN ROLE ----------
function validasiDaftarApiKeys(daftar) {
  if (!Array.isArray(daftar) || daftar.length === 0) {
    throw new Error('File data/api-keys.json harus berupa array JSON yang tidak kosong');
  }
  const seen = new Set();
  for (const item of daftar) {
    if (!item || typeof item.client !== 'string' || !item.client.trim() || typeof item.key !== 'string' || !item.key.trim()) {
      throw new Error('Setiap entri pada data/api-keys.json wajib memiliki field client dan key');
    }
    if (seen.has(item.key)) {
      throw new Error('Ditemukan nilai API key duplikat pada data/api-keys.json');
    }
    seen.add(item.key);
  }
  return daftar;
}

async function bacaApiKeys() {
  let isi;
  try {
    isi = await fs.readFile(KEY_FILE, 'utf8');
  } catch (err) {
    throw buatError(500, 'Registry API key tidak tersedia di server');
  }

  let parsed;
  try {
    parsed = JSON.parse(isi);
    return validasiDaftarApiKeys(parsed);
  } catch {
    throw buatError(500, 'Format file data/api-keys.json rusak atau tidak valid');
  }
}

async function inisialisasiApiKeys() {
  await fs.mkdir(path.dirname(KEY_FILE), { recursive: true });

  if (fsSync.existsSync(KEY_FILE)) {
    const isi = await fs.readFile(KEY_FILE, 'utf8');
    const parsed = JSON.parse(isi);
    validasiDaftarApiKeys(parsed);
    return;
  }

  const keyConsole = (API_KEY && API_KEY.trim()) || crypto.randomBytes(32).toString('hex');
  let keyPostman = (API_KEY_POSTMAN && API_KEY_POSTMAN.trim()) || crypto.randomBytes(32).toString('hex');
  if (keyPostman === keyConsole) {
    keyPostman = crypto.randomBytes(32).toString('hex');
  }

  const keysAwal = [
    { client: 'BookingAPI Client Console', key: keyConsole },
    { client: 'BookingAPI Postman', key: keyPostman }
  ];

  await tulisJSONAtomik(KEY_FILE, keysAwal);
  console.log('File data/api-keys.json berhasil diinisialisasi.');
}

async function periksaApiKey(req) {
  const kunci = req.headers['x-api-key'];
  if (!kunci || typeof kunci !== 'string' || !kunci.trim()) {
    throw buatError(401, 'API key tidak disertakan. Kirim melalui header x-api-key');
  }

  const daftarKey = await bacaApiKeys();
  const pemilik = daftarKey.find((k) => samaAman(k.key, kunci.trim()));
  if (!pemilik) {
    throw buatError(401, 'API key tidak dikenal');
  }

  console.log(`  aplikasi: ${pemilik.client}`);
  return pemilik;
}

function wajibLogin(pengguna) {
  if (!pengguna) {
    throw buatError(401, 'Anda belum login. Kirim token melalui header Authorization', {
      code: 'UNAUTHENTICATED',
      httpStatus: 401
    });
  }
  return pengguna;
}

function wajibRole(pengguna, roleYangBoleh) {
  wajibLogin(pengguna);
  if (!roleYangBoleh.includes(pengguna.role)) {
    throw buatError(403, `Role ${pengguna.role} tidak berhak melakukan tindakan ini`, {
      code: 'FORBIDDEN',
      httpStatus: 403
    });
  }
  return pengguna;
}

async function tanganiLogin(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return kirimError(res, 405, 'Endpoint /login hanya menerima method POST');
  }

  const input = await bacaBody(req);
  const lengkap = input !== null
    && typeof input.username === 'string'
    && input.username.trim() !== ''
    && typeof input.password === 'string'
    && input.password !== '';

  if (!lengkap) {
    return kirimError(res, 400, 'Body harus memuat username dan password');
  }

  const username = input.username.trim();
  periksaLockout(username);

  const users = await bacaUsers();
  const user = users.find((u) => u.username === username);

  if (!user || !passwordCocok(input.password, user)) {
    catatKegagalanLogin(username);
    return kirimError(res, 401, 'Username atau password salah');
  }

  hapusKegagalanLogin(username);

  return kirimJSON(res, 200, {
    token: buatToken(user),
    tokenType: 'Bearer',
    expiresIn: TOKEN_TTL_SECONDS
  });
}

async function tanganiMe(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return kirimError(res, 405, 'Endpoint /me hanya menerima method GET');
  }

  const pengguna = wajibRole(bacaPengguna(req), ['admin', 'staff']);
  const sisaDetik = Math.max(0, pengguna.exp - Math.floor(Date.now() / 1000));

  return kirimJSON(res, 200, {
    id: Number(pengguna.sub) || pengguna.sub,
    username: pengguna.username,
    role: pengguna.role,
    expiresIn: sisaDetik
  });
}

// ---------- REFNUSA ----------
const refnusaDateCache = new Map();
const refnusaYearCache = new Map();

async function cekHariLibur(tanggal) {
  const now = Date.now();
  const cached = refnusaDateCache.get(tanggal);
  if (cached && now - cached.fetchedAt < REFNUSA_CACHE_TTL_MS) {
    return { ...cached.value, status_data: 'live' };
  }

  try {
    const response = await fetch(
      `https://refnusa.dev/v1/holidays/${encodeURIComponent(tanggal)}`,
      { signal: AbortSignal.timeout(8000) }
    );

    if (!response.ok) {
      throw new Error(`Refnusa HTTP ${response.status}`);
    }

    const hasil = await response.json();
    if (!hasil || typeof hasil.is_holiday !== 'boolean') {
      throw new Error('Format respons Refnusa tidak valid');
    }

    const nilai = {
      hari_libur: hasil.is_holiday,
      nama_hari_libur: hasil.name || 'Tidak ada',
      jenis_hari_libur: hasil.type || 'hari_biasa',
      keterangan: hasil.is_holiday
        ? `Tanggal acara bertepatan dengan ${hasil.name || 'hari libur'}.`
        : 'Tanggal acara bukan hari libur yang tercatat di Refnusa.',
      sumber: REFNUSA_ATTRIBUTION
    };

    refnusaDateCache.set(tanggal, { value: nilai, fetchedAt: now });
    return { ...nilai, status_data: 'live' };
  } catch {
    if (cached) {
      return { ...cached.value, status_data: 'stale_cache' };
    }
    return {
      hari_libur: null,
      nama_hari_libur: null,
      jenis_hari_libur: null,
      keterangan: 'Informasi hari libur sedang tidak tersedia (fallback).',
      sumber: REFNUSA_ATTRIBUTION,
      status_data: 'fallback'
    };
  }
}

async function ambilKalenderTahun(tahun) {
  const now = Date.now();
  const cached = refnusaYearCache.get(tahun);
  if (cached && now - cached.fetchedAt < REFNUSA_CACHE_TTL_MS) {
    return { ...cached.value, status_data: 'live' };
  }

  try {
    const response = await fetch(
      `https://refnusa.dev/v1/holidays?year=${encodeURIComponent(tahun)}`,
      { signal: AbortSignal.timeout(8000) }
    );

    if (!response.ok) {
      throw new Error(`Refnusa HTTP ${response.status}`);
    }

    const hasil = await response.json();
    if (!hasil || !Array.isArray(hasil.holidays)) {
      throw new Error('Format respons Refnusa tidak valid');
    }

    const nilai = {
      year: hasil.year || tahun,
      source: REFNUSA_ATTRIBUTION,
      total: hasil.holidays.length,
      source_url: hasil.source_url || null,
      holidays: hasil.holidays
    };

    refnusaYearCache.set(tahun, { value: nilai, fetchedAt: now });
    return { ...nilai, status_data: 'live' };
  } catch {
    if (cached) {
      return { ...cached.value, status_data: 'stale_cache' };
    }
    return {
      year: tahun,
      source: REFNUSA_ATTRIBUTION,
      total: 0,
      source_url: null,
      holidays: [],
      status_data: 'fallback',
      keterangan: 'Kalender hari libur sedang tidak tersedia (fallback).'
    };
  }
}

// ---------- BMKG ----------
const bmkgCache = new Map();

function ratakanSlotBMKG(json) {
  const lokasi = json.lokasi || (Array.isArray(json.data) && json.data[0]?.lokasi) || null;
  const slots = [];

  if (Array.isArray(json.data)) {
    for (const item of json.data) {
      if (!item || !Array.isArray(item.cuaca)) continue;
      for (const kelompokHari of item.cuaca) {
        if (!Array.isArray(kelompokHari)) continue;
        for (const slot of kelompokHari) {
          if (slot && typeof slot === 'object') {
            slots.push(slot);
          }
        }
      }
    }
  }

  return { lokasi, slots };
}

function formatSlotCuaca(slot) {
  return {
    local_datetime: slot.local_datetime || null,
    utc_datetime: slot.utc_datetime || null,
    temperature_c: slot.t ?? null,
    humidity_pct: slot.hu ?? null,
    weather_desc: slot.weather_desc || null,
    weather_desc_en: slot.weather_desc_en || null,
    wind_speed_kmh: slot.ws ?? null,
    wind_direction: slot.wd || null,
    cloud_cover_pct: slot.tcc ?? null,
    precipitation_mm: slot.tp ?? null,
    visibility_text: slot.vs_text || null,
    image: slot.image || null
  };
}

async function ambilDataBMKG(adm4 = BMKG_ADM4_CODE) {
  const kode = String(adm4 || BMKG_ADM4_CODE).trim();
  const now = Date.now();
  const cached = bmkgCache.get(kode);

  if (cached && now - cached.fetchedAt < BMKG_CACHE_TTL_MS) {
    return { ...cached.value, status_data: 'live' };
  }

  try {
    const response = await fetch(
      `https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=${encodeURIComponent(kode)}`,
      { signal: AbortSignal.timeout(8000) }
    );

    if (!response.ok) {
      throw new Error(`BMKG HTTP ${response.status}`);
    }

    const json = await response.json();
    if (!json || !Array.isArray(json.data) || json.data.length === 0) {
      throw new Error('Struktur JSON BMKG tidak valid');
    }

    const { lokasi, slots } = ratakanSlotBMKG(json);
    const nilai = {
      adm4: lokasi?.adm4 || kode,
      lokasi: lokasi
        ? {
            adm4: lokasi.adm4 || kode,
            provinsi: lokasi.provinsi || null,
            kotkab: lokasi.kotkab || null,
            kecamatan: lokasi.kecamatan || null,
            desa: lokasi.desa || null,
            lon: lokasi.lon ?? null,
            lat: lokasi.lat ?? null,
            timezone: lokasi.timezone || 'Asia/Makassar'
          }
        : {
            adm4: kode,
            label: BMKG_LOCATION_NAME,
            timezone: 'Asia/Makassar'
          },
      timezone: lokasi?.timezone || 'Asia/Makassar',
      slots: slots.map(formatSlotCuaca),
      sumber: BMKG_ATTRIBUTION
    };

    bmkgCache.set(kode, { value: nilai, fetchedAt: now });
    return { ...nilai, status_data: 'live' };
  } catch {
    if (cached) {
      return { ...cached.value, status_data: 'stale_cache' };
    }
    return {
      adm4: kode,
      lokasi: {
        adm4: kode,
        label: BMKG_LOCATION_NAME,
        timezone: 'Asia/Makassar'
      },
      timezone: 'Asia/Makassar',
      slots: [],
      sumber: BMKG_ATTRIBUTION,
      status_data: 'fallback'
    };
  }
}

async function ambilPrakiraanCuacaUntukTanggal(eventDate, adm4 = BMKG_ADM4_CODE) {
  const data = await ambilDataBMKG(adm4);

  if (data.status_data === 'fallback') {
    return {
      status_data: 'fallback',
      adm4: data.adm4,
      timezone: data.timezone,
      lokasi: data.lokasi,
      cuaca: null,
      slots: [],
      sumber: BMKG_ATTRIBUTION,
      keterangan: 'Prakiraan cuaca BMKG sedang tidak tersedia (fallback).'
    };
  }

  const slotCocok = data.slots.filter(
    (s) => typeof s.local_datetime === 'string' && s.local_datetime.slice(0, 10) === eventDate
  );

  if (slotCocok.length === 0) {
    return {
      status_data: 'out_of_range',
      adm4: data.adm4,
      timezone: data.timezone,
      lokasi: data.lokasi,
      cuaca: null,
      slots: [],
      sumber: BMKG_ATTRIBUTION,
      keterangan: `Tanggal ${eventDate} berada di luar jendela prakiraan BMKG (~3 hari).`
    };
  }

  return {
    status_data: data.status_data,
    adm4: data.adm4,
    timezone: data.timezone,
    lokasi: data.lokasi,
    cuaca: slotCocok[0],
    slots: slotCocok,
    sumber: BMKG_ATTRIBUTION,
    keterangan: `Prakiraan cuaca tersedia untuk tanggal ${eventDate} (${data.timezone}).`
  };
}

// ---------- BOOKING DAN PACKAGE ----------
function cariPackageUntukRecord(record, packages) {
  if (Number.isInteger(record.package_id)) {
    const byId = packages.find((p) => p.id === record.package_id);
    if (byId) return byId;
  }
  if (typeof record.paket === 'string') {
    const nama = record.paket.trim().toLowerCase();
    const byName = packages.find((p) => p.name.toLowerCase() === nama);
    if (byName) return byName;
  }
  return null;
}

function keBentukV1(record) {
  return {
    id: record.id,
    nama_pelanggan: record.nama_pelanggan,
    tanggal_booking: record.tanggal_booking,
    paket: record.paket,
    jumlah_orang: record.jumlah_orang,
    status: record.status,
    informasi_tanggal: record.informasi_tanggal || null
  };
}

function keBentukV2(record, packages, sertakanObjekPackage = true) {
  const pkg = cariPackageUntukRecord(record, packages);
  const hasil = {
    id: record.id,
    customerName: record.nama_pelanggan,
    eventDate: record.tanggal_booking,
    packageId: pkg ? pkg.id : (record.package_id || null),
    participantCount: record.jumlah_orang,
    status: record.status,
    holidayInfo: record.informasi_tanggal || null,
    weatherInfo: record.informasi_cuaca || null
  };
  if (sertakanObjekPackage) {
    hasil.package = pkg ? { id: pkg.id, name: pkg.name } : null;
  }
  return hasil;
}

async function ambilIntegrasiUntukTanggal(eventDate) {
  const [liburRes, cuacaRes] = await Promise.allSettled([
    cekHariLibur(eventDate),
    ambilPrakiraanCuacaUntukTanggal(eventDate, BMKG_ADM4_CODE)
  ]);

  const holidayInfo = liburRes.status === 'fulfilled'
    ? liburRes.value
    : {
        hari_libur: null,
        nama_hari_libur: null,
        jenis_hari_libur: null,
        keterangan: 'Informasi hari libur sedang tidak tersedia (fallback).',
        sumber: REFNUSA_ATTRIBUTION,
        status_data: 'fallback'
      };

  const weatherInfo = cuacaRes.status === 'fulfilled'
    ? cuacaRes.value
    : {
        status_data: 'fallback',
        adm4: BMKG_ADM4_CODE,
        timezone: 'Asia/Makassar',
        cuaca: null,
        slots: [],
        sumber: BMKG_ATTRIBUTION,
        keterangan: 'Prakiraan cuaca BMKG sedang tidak tersedia (fallback).'
      };

  return { holidayInfo, weatherInfo };
}

async function buatBookingBersama(dataValid) {
  const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
  const id = buatIdBookingBaru(data);
  const { holidayInfo, weatherInfo } = await ambilIntegrasiUntukTanggal(dataValid.eventDate);

  const recordBaru = {
    id,
    nama_pelanggan: dataValid.customerName,
    tanggal_booking: dataValid.eventDate,
    package_id: dataValid.packageId,
    paket: dataValid.packageName,
    jumlah_orang: dataValid.participantCount,
    status: dataValid.status,
    informasi_tanggal: holidayInfo,
    informasi_cuaca: weatherInfo
  };

  data.push(recordBaru);
  await simpanData(data);
  return { record: recordBaru, packages };
}

async function ubahBookingBersama(id, dataValid) {
  const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
  const index = data.findIndex((b) => b.id === id);
  if (index === -1) {
    throw buatError(404, `Booking dengan id ${id} tidak ditemukan`);
  }

  const { holidayInfo, weatherInfo } = await ambilIntegrasiUntukTanggal(dataValid.eventDate);

  data[index] = {
    id,
    nama_pelanggan: dataValid.customerName,
    tanggal_booking: dataValid.eventDate,
    package_id: dataValid.packageId,
    paket: dataValid.packageName,
    jumlah_orang: dataValid.participantCount,
    status: dataValid.status,
    informasi_tanggal: holidayInfo,
    informasi_cuaca: weatherInfo
  };

  await simpanData(data);
  return { record: data[index], packages };
}

async function hapusBookingBersama(id) {
  const data = await bacaData();
  const index = data.findIndex((b) => b.id === id);
  if (index === -1) {
    throw buatError(404, `Booking dengan id ${id} tidak ditemukan`);
  }
  data.splice(index, 1);
  await simpanData(data);
  return true;
}

// ---------- REST V1 ----------
async function tanganiRestV1(req, res, url, alamat) {
  // /v1/holidays
  if (alamat[0] === 'holidays' && alamat.length === 1) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
    }
    const tahun = Number(url.searchParams.get('year') || new Date().getFullYear());
    if (!Number.isInteger(tahun) || tahun < 2000 || tahun > 2100) {
      return kirimError(res, 400, 'Tahun kalender tidak valid');
    }
    const kalender = await ambilKalenderTahun(tahun);
    return kirimJSON(res, 200, kalender);
  }

  if (alamat[0] !== 'bookings' || alamat.length > 2) {
    return kirimError(res, 404, 'Endpoint tidak ditemukan');
  }

  // /v1/bookings
  if (alamat.length === 1) {
    if (req.method === 'GET') {
      const data = await bacaData();
      let hasil = data;
      const status = url.searchParams.get('status');
      const paket = url.searchParams.get('paket');
      if (status) hasil = hasil.filter((b) => b.status === status);
      if (paket) hasil = hasil.filter((b) => b.paket === paket);
      return kirimJSON(res, 200, hasil.map(keBentukV1));
    }

    if (req.method === 'POST') {
      wajibRole(bacaPengguna(req), ['admin', 'staff']);
      const [input, packages] = await Promise.all([bacaBody(req), bacaPackages()]);
      const { error, data: dataValid } = validasiV1(input, packages);
      if (error) return kirimError(res, 400, error);

      const { record } = await buatBookingBersama(dataValid);
      res.setHeader('Location', `/v1/bookings/${record.id}`);
      return kirimJSON(res, 201, keBentukV1(record));
    }

    res.setHeader('Allow', 'GET, POST');
    return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
  }

  // /v1/bookings/summary
  if (alamat[1] === 'summary') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
    }
    const data = await bacaData();
    const status = url.searchParams.get('status');
    const ringkasan = data
      .filter((b) => !status || b.status === status)
      .map((b) => ({
        id: b.id,
        nama_pelanggan: b.nama_pelanggan,
        tanggal_booking: b.tanggal_booking,
        status: b.status,
        informasi_tanggal: b.informasi_tanggal || null
      }));
    return kirimJSON(res, 200, ringkasan);
  }

  // /v1/bookings/:id
  const id = Number(alamat[1]);
  if (!Number.isInteger(id) || id < 1) {
    return kirimError(res, 400, 'ID harus berupa bilangan bulat positif');
  }

  if (req.method === 'GET') {
    const data = await bacaData();
    const item = data.find((b) => b.id === id);
    if (!item) return kirimError(res, 404, 'Booking tidak ditemukan');
    return kirimJSON(res, 200, keBentukV1(item));
  }

  if (req.method === 'PUT') {
    wajibRole(bacaPengguna(req), ['admin', 'staff']);
    const [input, packages] = await Promise.all([bacaBody(req), bacaPackages()]);
    const { error, data: dataValid } = validasiV1(input, packages);
    if (error) return kirimError(res, 400, error);

    const { record } = await ubahBookingBersama(id, dataValid);
    return kirimJSON(res, 200, keBentukV1(record));
  }

  if (req.method === 'DELETE') {
    wajibRole(bacaPengguna(req), ['admin']);
    await hapusBookingBersama(id);
    res.writeHead(204);
    return res.end();
  }

  res.setHeader('Allow', 'GET, PUT, DELETE');
  return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
}

// ---------- REST V2 ----------
async function tanganiRestV2(req, res, url, alamat) {
  // /v2/packages dan /v2/packages/:id
  if (alamat[0] === 'packages' && alamat.length <= 2) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
    }
    const packages = await bacaPackages();
    if (alamat.length === 1) {
      return kirimJSON(res, 200, packages);
    }
    const pkgId = Number(alamat[1]);
    if (!Number.isInteger(pkgId) || pkgId < 1) {
      return kirimError(res, 400, 'ID package harus berupa bilangan bulat positif');
    }
    const pkg = packages.find((p) => p.id === pkgId);
    if (!pkg) return kirimError(res, 404, `Package dengan id ${pkgId} tidak ditemukan`);
    return kirimJSON(res, 200, pkg);
  }

  // /v2/holidays dan /v2/holidays/:date
  if (alamat[0] === 'holidays' && alamat.length <= 2) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
    }
    if (alamat.length === 1) {
      const tahun = Number(url.searchParams.get('year') || new Date().getFullYear());
      if (!Number.isInteger(tahun) || tahun < 2000 || tahun > 2100) {
        return kirimError(res, 400, 'Parameter year harus berupa tahun valid (2000-2100)');
      }
      const kalender = await ambilKalenderTahun(tahun);
      return kirimJSON(res, 200, kalender);
    }
    const dateParam = alamat[1];
    if (!isValidDateString(dateParam)) {
      return kirimError(res, 400, 'Tanggal harus menggunakan format YYYY-MM-DD yang valid');
    }
    const info = await cekHariLibur(dateParam);
    return kirimJSON(res, 200, { date: dateParam, ...info });
  }

  // /v2/weather?adm4=...&date=...
  if (alamat[0] === 'weather' && alamat.length === 1) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
    }
    const adm4 = url.searchParams.get('adm4') || BMKG_ADM4_CODE;
    const date = url.searchParams.get('date');
    if (date) {
      if (!isValidDateString(date)) {
        return kirimError(res, 400, 'Parameter date harus menggunakan format YYYY-MM-DD yang valid');
      }
      const cuacaTanggal = await ambilPrakiraanCuacaUntukTanggal(date, adm4);
      return kirimJSON(res, 200, cuacaTanggal);
    }
    const cuacaUmum = await ambilDataBMKG(adm4);
    return kirimJSON(res, 200, cuacaUmum);
  }

  if (alamat[0] !== 'bookings' || alamat.length > 2) {
    return kirimError(res, 404, 'Endpoint tidak ditemukan');
  }

  // /v2/bookings
  if (alamat.length === 1) {
    if (req.method === 'GET') {
      const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
      let hasil = data.map((b) => keBentukV2(b, packages, true));
      const status = url.searchParams.get('status');
      const packageIdParam = url.searchParams.get('packageId');

      if (status) {
        hasil = hasil.filter((b) => b.status === status);
      }
      if (packageIdParam !== null) {
        const pkgId = Number(packageIdParam);
        if (!Number.isInteger(pkgId) || pkgId < 1) {
          return kirimError(res, 400, 'Parameter packageId harus berupa bilangan bulat positif');
        }
        hasil = hasil.filter((b) => b.packageId === pkgId);
      }

      return kirimJSON(res, 200, hasil);
    }

    if (req.method === 'POST') {
      wajibRole(bacaPengguna(req), ['admin', 'staff']);
      const [input, packages] = await Promise.all([bacaBody(req), bacaPackages()]);
      const { error, data: dataValid } = validasiV2(input, packages);
      if (error) return kirimError(res, 400, error);

      const { record, packages: pkgs } = await buatBookingBersama(dataValid);
      res.setHeader('Location', `/v2/bookings/${record.id}`);
      return kirimJSON(res, 201, keBentukV2(record, pkgs, true));
    }

    res.setHeader('Allow', 'GET, POST');
    return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
  }

  // /v2/bookings/summary
  if (alamat[1] === 'summary') {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
    }
    const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
    const status = url.searchParams.get('status');
    const ringkasan = data
      .filter((b) => !status || b.status === status)
      .map((b) => {
        const v2 = keBentukV2(b, packages, true);
        return {
          id: v2.id,
          customerName: v2.customerName,
          eventDate: v2.eventDate,
          packageId: v2.packageId,
          package: v2.package,
          status: v2.status,
          holidayInfo: v2.holidayInfo,
          weatherInfo: v2.weatherInfo
        };
      });
    return kirimJSON(res, 200, ringkasan);
  }

  // /v2/bookings/:id
  const id = Number(alamat[1]);
  if (!Number.isInteger(id) || id < 1) {
    return kirimError(res, 400, 'ID harus berupa bilangan bulat positif');
  }

  if (req.method === 'GET') {
    const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
    const item = data.find((b) => b.id === id);
    if (!item) return kirimError(res, 404, `Booking dengan id ${id} tidak ditemukan`);
    return kirimJSON(res, 200, keBentukV2(item, packages, true));
  }

  if (req.method === 'PUT') {
    wajibRole(bacaPengguna(req), ['admin', 'staff']);
    const [input, packages] = await Promise.all([bacaBody(req), bacaPackages()]);
    const { error, data: dataValid } = validasiV2(input, packages);
    if (error) return kirimError(res, 400, error);

    const { record, packages: pkgs } = await ubahBookingBersama(id, dataValid);
    return kirimJSON(res, 200, keBentukV2(record, pkgs, true));
  }

  if (req.method === 'DELETE') {
    wajibRole(bacaPengguna(req), ['admin']);
    await hapusBookingBersama(id);
    res.writeHead(204);
    return res.end();
  }

  res.setHeader('Allow', 'GET, PUT, DELETE');
  return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
}

// ---------- GRAPHQL SCHEMA ----------
const schema = buildSchema(`
  type Package {
    id: ID!
    name: String!
  }

  type HolidayInfo {
    hari_libur: Boolean
    nama_hari_libur: String
    jenis_hari_libur: String
    keterangan: String
    sumber: String
    status_data: String
  }

  type WeatherSlot {
    local_datetime: String
    utc_datetime: String
    temperature_c: Float
    humidity_pct: Float
    weather_desc: String
    weather_desc_en: String
    wind_speed_kmh: Float
    wind_direction: String
  }

  type WeatherLocation {
    adm4: String
    provinsi: String
    kotkab: String
    kecamatan: String
    desa: String
    timezone: String
  }

  type WeatherInfo {
    status_data: String!
    adm4: String
    timezone: String
    lokasi: WeatherLocation
    cuaca: WeatherSlot
    slots: [WeatherSlot]
    sumber: String
    keterangan: String
  }

  type HolidayEntry {
    date: String
    name: String
    type: String
  }

  type HolidayCalendar {
    year: Int!
    source: String!
    total: Int!
    status_data: String!
    holidays: [HolidayEntry]
  }

  type Booking {
    id: ID!
    customerName: String!
    eventDate: String!
    packageId: Int
    package: Package
    participantCount: Int!
    status: String!
    holidayInfo: HolidayInfo
    weatherInfo: WeatherInfo
  }

  input BookingInput {
    customerName: String!
    eventDate: String!
    packageId: Int!
    participantCount: Int!
    status: String!
  }

  type Query {
    bookings(status: String, packageId: Int): [Booking]
    booking(id: ID!): Booking
    packages: [Package]
    package(id: ID!): Package
    holidays(year: Int): HolidayCalendar
    weather(adm4: String, date: String): WeatherInfo
  }

  type Mutation {
    createBooking(input: BookingInput!): Booking
    updateBooking(id: ID!, input: BookingInput!): Booking
    deleteBooking(id: ID!): Boolean
  }
`);

// ---------- GRAPHQL RESOLVERS ----------
function lengkapiBookingGraphQL(record, packages) {
  const v2 = keBentukV2(record, packages, false);
  return {
    ...v2,
    package: async () => {
      const pkgs = await bacaPackages();
      return pkgs.find((p) => p.id === v2.packageId) || null;
    }
  };
}

function periksaAuthGraphQL(context, roles) {
  if (context.authError) {
    throw context.authError;
  }
  return wajibRole(context.pengguna, roles);
}

const resolver = {
  bookings: async (args) => {
    const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
    let hasil = data.map((b) => lengkapiBookingGraphQL(b, packages));
    if (args.status) {
      hasil = hasil.filter((b) => b.status === args.status);
    }
    if (args.packageId !== undefined && args.packageId !== null) {
      hasil = hasil.filter((b) => b.packageId === args.packageId);
    }
    return hasil;
  },

  booking: async (args) => {
    const id = Number(args.id);
    const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
    const item = data.find((b) => b.id === id);
    if (!item) {
      throw buatError(404, `Booking dengan id ${args.id} tidak ditemukan`, {
        code: 'NOT_FOUND',
        httpStatus: 404
      });
    }
    return lengkapiBookingGraphQL(item, packages);
  },

  packages: async () => {
    return bacaPackages();
  },

  package: async (args) => {
    const id = Number(args.id);
    const packages = await bacaPackages();
    const pkg = packages.find((p) => p.id === id);
    if (!pkg) {
      throw buatError(404, `Package dengan id ${args.id} tidak ditemukan`, {
        code: 'NOT_FOUND',
        httpStatus: 404
      });
    }
    return pkg;
  },

  holidays: async (args) => {
    const tahun = args.year || new Date().getFullYear();
    return ambilKalenderTahun(tahun);
  },

  weather: async (args) => {
    const adm4 = args.adm4 || BMKG_ADM4_CODE;
    if (args.date) {
      if (!isValidDateString(args.date)) {
        throw buatError(400, 'Format date harus YYYY-MM-DD', {
          code: 'BAD_USER_INPUT',
          httpStatus: 400
        });
      }
      return ambilPrakiraanCuacaUntukTanggal(args.date, adm4);
    }
    return ambilDataBMKG(adm4);
  },

  createBooking: async (args, context) => {
    periksaAuthGraphQL(context, ['admin', 'staff']);
    const packages = await bacaPackages();
    const { error, data: dataValid } = validasiV2(args.input, packages);
    if (error) {
      throw buatError(400, error, {
        code: 'BAD_USER_INPUT',
        httpStatus: 400
      });
    }
    const { record, packages: pkgs } = await buatBookingBersama(dataValid);
    return lengkapiBookingGraphQL(record, pkgs);
  },

  updateBooking: async (args, context) => {
    periksaAuthGraphQL(context, ['admin', 'staff']);
    const id = Number(args.id);
    if (!Number.isInteger(id) || id < 1) {
      throw buatError(400, 'ID harus berupa bilangan bulat positif', {
        code: 'BAD_USER_INPUT',
        httpStatus: 400
      });
    }
    const packages = await bacaPackages();
    const { error, data: dataValid } = validasiV2(args.input, packages);
    if (error) {
      throw buatError(400, error, {
        code: 'BAD_USER_INPUT',
        httpStatus: 400
      });
    }
    const { record, packages: pkgs } = await ubahBookingBersama(id, dataValid);
    return lengkapiBookingGraphQL(record, pkgs);
  },

  deleteBooking: async (args, context) => {
    periksaAuthGraphQL(context, ['admin']);
    const id = Number(args.id);
    if (!Number.isInteger(id) || id < 1) {
      throw buatError(400, 'ID harus berupa bilangan bulat positif', {
        code: 'BAD_USER_INPUT',
        httpStatus: 400
      });
    }
    return hapusBookingBersama(id);
  }
};

// ---------- GRAPHQL HANDLER ----------
async function tanganiGraphQL(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return kirimError(res, 405, 'Endpoint /graphql hanya menerima method POST');
  }

  let pengguna = null;
  let authError = null;
  try {
    pengguna = bacaPengguna(req);
  } catch (err) {
    authError = err;
  }

  const body = await bacaBody(req);
  if (body === null || typeof body.query !== 'string') {
    return kirimError(res, 400, 'Body harus berupa JSON yang memiliki field query');
  }

  const hasil = await graphql({
    schema,
    source: body.query,
    rootValue: resolver,
    contextValue: { pengguna, authError },
    variableValues: body.variables || undefined
  });

  return kirimJSON(res, 200, hasil);
}

// ---------- OPENAPI HANDLER ----------
async function tanganiOpenAPI(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return kirimError(res, 405, 'Endpoint /openapi.yaml hanya menerima method GET');
  }

  try {
    const isi = await fs.readFile(OPENAPI_FILE, 'utf8');
    res.writeHead(200, {
      'Content-Type': 'text/yaml; charset=utf-8',
      'Content-Length': Buffer.byteLength(isi)
    });
    return res.end(isi);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return kirimError(res, 404, 'File openapi.yaml tidak ditemukan');
    }
    throw err;
  }
}

// ---------- MAIN ROUTER ----------
async function router(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const segmen = url.pathname.split('/').filter(Boolean);

  // Pasang header Sunset pada seluruh response /v1 (termasuk error)
  if (segmen[0] === 'v1') {
    res.setHeader('Sunset', V1_SUNSET);
  }

  // Pengecualian khusus dokumentasi OpenAPI (tanpa API key)
  if (segmen[0] === 'openapi.yaml' && segmen.length === 1) {
    return tanganiOpenAPI(req, res);
  }

  // Pemeriksaan API key untuk seluruh endpoint lain
  await periksaApiKey(req);

  if (segmen[0] === 'login' && segmen.length === 1) {
    return tanganiLogin(req, res);
  }

  if (segmen[0] === 'me' && segmen.length === 1) {
    return tanganiMe(req, res);
  }

  if (segmen[0] === 'graphql' && segmen.length === 1) {
    return tanganiGraphQL(req, res);
  }

  const versi = segmen[0];
  if (versi !== 'v1' && versi !== 'v2') {
    return kirimError(res, 404, 'Endpoint tidak ditemukan. Gunakan awalan /v1 atau /v2');
  }

  const alamat = segmen.slice(1);
  if (versi === 'v1') {
    return tanganiRestV1(req, res, url, alamat);
  }

  return tanganiRestV2(req, res, url, alamat);
}

// ---------- SERVER INITIALIZATION ----------
const server = http.createServer(async (req, res) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);

  try {
    await router(req, res);
  } catch (err) {
    if (err.statusCode) {
      return kirimError(res, err.statusCode, err.message);
    }

    console.error(err.message);
    return kirimError(res, 500, 'Terjadi kesalahan pada server');
  }
});

async function mulaiServer() {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });

  for (const [file, defaultVal] of [
    [DATA_FILE, '[]'],
    [PACKAGES_FILE, '[]']
  ]) {
    try {
      await fs.access(file);
    } catch {
      await fs.writeFile(file, defaultVal, 'utf8');
    }
  }

  await inisialisasiApiKeys();
  await bacaData();

  server.listen(PORT, () => {
    console.log(`Server BookingAPI berjalan di http://localhost:${PORT}`);
  });
}

mulaiServer();
