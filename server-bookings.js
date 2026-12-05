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

const DATA_FILE = path.join(__dirname, 'data', 'bookings.json');
const PACKAGES_FILE = path.join(__dirname, 'data', 'packages.json');
const USERS_FILE = path.join(__dirname, 'data', 'users.json');
const ENV_FILE = path.join(__dirname, '.env');

const V1_SUNSET = 'Wed, 30 Jun 2027 00:00:00 GMT';
const VALID_STATUSES = ['menunggu', 'dikonfirmasi', 'selesai', 'dibatalkan'];
const LOCKOUT_MAX_ATTEMPTS = 3;
const LOCKOUT_DURATION_MS = 60 * 1000;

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
const TOKEN_SECRET = process.env.TOKEN_SECRET;
const TOKEN_TTL_SECONDS = Number(process.env.TOKEN_TTL_SECONDS || 3600);

if (!API_KEY || !TOKEN_SECRET) {
  console.error('API_KEY dan TOKEN_SECRET wajib diatur pada .env. Jalankan: node --env-file=.env server-bookings.js');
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

function buatError(statusCode, pesan) {
  const err = new Error(pesan);
  err.statusCode = statusCode;
  return err;
}

function bacaBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      if (!body.trim()) return resolve(null);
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
  const pkg = packages.find((p) => p.name.toLowerCase() === input.paket.trim().toLowerCase());
  if (!pkg) {
    return { error: `Paket tidak dikenal. Pilihan tersedia: ${packages.map((p) => p.name).join(', ')}` };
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
    throw buatError(401, 'Format token tidak valid');
  }
  const [header, payload, ttd] = bagian;
  if (!samaAman(ttd, tandaTangan(`${header}.${payload}`))) {
    throw buatError(401, 'Tanda tangan token tidak cocok');
  }
  let isi;
  try {
    isi = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw buatError(401, 'Payload token tidak valid');
  }
  if (typeof isi.exp !== 'number' || isi.exp < Math.floor(Date.now() / 1000)) {
    throw buatError(401, 'Token sudah kedaluwarsa, silakan login kembali');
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
    loginFailures.set(username, { count: nextCount, lockedUntil: Date.now() + LOCKOUT_DURATION_MS });
  } else {
    loginFailures.set(username, { count: nextCount, lockedUntil: null });
  }
}

function hapusKegagalanLogin(username) {
  loginFailures.delete(username);
}

// ---------- API KEY DAN ROLE ----------
function periksaApiKey(req) {
  const kunci = req.headers['x-api-key'];
  if (!kunci || typeof kunci !== 'string') {
    throw buatError(401, 'API key tidak disertakan. Kirim melalui header x-api-key');
  }
  if (!samaAman(kunci, API_KEY)) {
    throw buatError(401, 'API key tidak dikenal');
  }
}

function wajibLogin(pengguna) {
  if (!pengguna) {
    throw buatError(401, 'Anda belum login. Kirim token melalui header Authorization');
  }
  return pengguna;
}

function wajibRole(pengguna, roleYangBoleh) {
  wajibLogin(pengguna);
  if (!roleYangBoleh.includes(pengguna.role)) {
    throw buatError(403, `Role ${pengguna.role} tidak berhak melakukan tindakan ini`);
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
    && typeof input.username === 'string' && input.username.trim() !== ''
    && typeof input.password === 'string' && input.password !== '';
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

// ---------- REFNUSA (SEMENTARA DARI PBL 1) ----------
async function cekHariLibur(tanggal) {
  try {
    const response = await fetch(`https://refnusa.dev/v1/holidays/${tanggal}`, {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return null;
    const hasil = await response.json();
    if (typeof hasil.is_holiday !== 'boolean') return null;
    return {
      hari_libur: hasil.is_holiday,
      nama_hari_libur: hasil.name || 'Tidak ada',
      jenis_hari_libur: hasil.type || 'hari_biasa',
      keterangan: hasil.is_holiday
        ? `Tanggal acara bertepatan dengan ${hasil.name || 'hari libur'}.`
        : 'Tanggal acara bukan hari libur yang tercatat di Refnusa.'
    };
  } catch {
    return null;
  }
}

async function kalenderHariLibur(req, res, url) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return kirimError(res, 405, 'Method tidak didukung');
  }
  const tahun = Number(url.searchParams.get('year') || new Date().getFullYear());
  if (!Number.isInteger(tahun) || tahun < 2000 || tahun > 2100) {
    return kirimError(res, 400, 'Tahun kalender tidak valid');
  }
  try {
    const response = await fetch(`https://refnusa.dev/v1/holidays?year=${tahun}`, {
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) return kirimError(res, 502, 'Gagal mengambil kalender hari libur');
    const hasil = await response.json();
    return kirimJSON(res, 200, {
      year: hasil.year || tahun,
      source: 'Refnusa API',
      total: Array.isArray(hasil.holidays) ? hasil.holidays.length : 0,
      source_url: hasil.source_url || null,
      holidays: hasil.holidays || []
    });
  } catch {
    return kirimError(res, 502, 'Tidak dapat menghubungi Refnusa API');
  }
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

async function buatBookingBersama(dataValid) {
  const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
  const id = buatIdBookingBaru(data);
  const holidayInfo = await cekHariLibur(dataValid.eventDate);
  const recordBaru = {
    id,
    nama_pelanggan: dataValid.customerName,
    tanggal_booking: dataValid.eventDate,
    package_id: dataValid.packageId,
    paket: dataValid.packageName,
    jumlah_orang: dataValid.participantCount,
    status: dataValid.status,
    informasi_tanggal: holidayInfo,
    informasi_cuaca: null
  };
  data.push(recordBaru);
  await simpanData(data);
  return { record: recordBaru, packages };
}

async function ubahBookingBersama(id, dataValid) {
  const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
  const index = data.findIndex((b) => b.id === id);
  if (index === -1) throw buatError(404, `Booking dengan id ${id} tidak ditemukan`);
  const holidayInfo = await cekHariLibur(dataValid.eventDate);
  data[index] = {
    id,
    nama_pelanggan: dataValid.customerName,
    tanggal_booking: dataValid.eventDate,
    package_id: dataValid.packageId,
    paket: dataValid.packageName,
    jumlah_orang: dataValid.participantCount,
    status: dataValid.status,
    informasi_tanggal: holidayInfo,
    informasi_cuaca: null
  };
  await simpanData(data);
  return { record: data[index], packages };
}

async function hapusBookingBersama(id) {
  const data = await bacaData();
  const index = data.findIndex((b) => b.id === id);
  if (index === -1) throw buatError(404, `Booking dengan id ${id} tidak ditemukan`);
  data.splice(index, 1);
  await simpanData(data);
  return true;
}

// ---------- REST V1 ----------
async function tanganiRestV1(req, res, url, alamat) {
  if (alamat[0] === 'holidays' && alamat.length === 1) {
    return kalenderHariLibur(req, res, url);
  }
  if (alamat[0] !== 'bookings' || alamat.length > 2) {
    return kirimError(res, 404, 'Endpoint tidak ditemukan');
  }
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
  if (alamat[0] === 'packages' && alamat.length <= 2) {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return kirimError(res, 405, `Method ${req.method} tidak didukung pada endpoint ini`);
    }
    const packages = await bacaPackages();
    if (alamat.length === 1) return kirimJSON(res, 200, packages);
    const pkgId = Number(alamat[1]);
    if (!Number.isInteger(pkgId) || pkgId < 1) {
      return kirimError(res, 400, 'ID package harus berupa bilangan bulat positif');
    }
    const pkg = packages.find((p) => p.id === pkgId);
    if (!pkg) return kirimError(res, 404, `Package dengan id ${pkgId} tidak ditemukan`);
    return kirimJSON(res, 200, pkg);
  }
  if (alamat[0] !== 'bookings' || alamat.length > 2) {
    return kirimError(res, 404, 'Endpoint tidak ditemukan');
  }
  if (alamat.length === 1) {
    if (req.method === 'GET') {
      const [data, packages] = await Promise.all([bacaData(), bacaPackages()]);
      let hasil = data.map((b) => keBentukV2(b, packages, true));
      const status = url.searchParams.get('status');
      const packageIdParam = url.searchParams.get('packageId');
      if (status) hasil = hasil.filter((b) => b.status === status);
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

// ---------- MAIN ROUTER ----------
async function router(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const segmen = url.pathname.split('/').filter(Boolean);

  if (segmen[0] === 'v1') {
    res.setHeader('Sunset', V1_SUNSET);
  }

  periksaApiKey(req);

  if (segmen[0] === 'login' && segmen.length === 1) {
    return tanganiLogin(req, res);
  }
  if (segmen[0] === 'me' && segmen.length === 1) {
    return tanganiMe(req, res);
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
    if (err.statusCode) return kirimError(res, err.statusCode, err.message);
    console.error(err.message);
    return kirimError(res, 500, 'Terjadi kesalahan pada server');
  }
});

async function mulaiServer() {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await bacaData();
  server.listen(PORT, () => {
    console.log(`Server BookingAPI berjalan di http://localhost:${PORT}`);
  });
}

mulaiServer();