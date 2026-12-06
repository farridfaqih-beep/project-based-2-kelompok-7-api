// ---------- KONFIGURASI DAN ENVIRONMENT ----------
const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');
const fsSync = require('node:fs');
const path = require('node:path');

function muatEnvFallback() {
  const envPath = path.join(__dirname, '.env');
  if (!fsSync.existsSync(envPath)) return;
  const isi = fsSync.readFileSync(envPath, 'utf8');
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

const PORT = process.env.PORT || '4000';
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const API_KEY = process.env.API_KEY || '';
const DEFAULT_ADM4 = process.env.BMKG_ADM4_CODE || '72.71.08.1002';

const rl = readline.createInterface({ input: stdin, output: stdout });
const PILIHAN_STATUS = ['menunggu', 'dikonfirmasi', 'selesai', 'dibatalkan'];

// ---------- STATE SESI (IN-MEMORY) ----------
let sessionToken = null;
let sessionUser = null;

// ---------- INPUT TERMINAL ----------
async function tanya(pesan) {
  return (await rl.question(pesan)).trim();
}

async function pilihDariDaftar(judul, daftar, labelFn = (x) => String(x)) {
  console.log(`\n${judul}`);
  daftar.forEach((item, index) => {
    console.log(`${index + 1}. ${labelFn(item)}`);
  });

  while (true) {
    const pilihan = await tanya(`Pilih nomor (1-${daftar.length}): `);
    const nomor = Number(pilihan);

    if (/^\d+$/.test(pilihan) && nomor >= 1 && nomor <= daftar.length) {
      return daftar[nomor - 1];
    }

    console.log(`Pilihan tidak valid. Masukkan angka 1 sampai ${daftar.length}.`);
  }
}

// ---------- HTTP REQUEST HELPER ----------
async function requestAPI(endpoint, { method = 'GET', body, pakaiToken = false } = {}) {
  const headers = {
    Accept: 'application/json'
  };

  if (API_KEY) {
    headers['x-api-key'] = API_KEY;
  }

  if (pakaiToken && sessionToken) {
    headers['Authorization'] = `Bearer ${sessionToken}`;
  }

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  try {
    const response = await fetch(`${BASE_URL}${endpoint}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000)
    });

    const teks = await response.text();
    let data = null;

    if (teks) {
      try {
        data = JSON.parse(teks);
      } catch {
        data = { pesan: teks };
      }
    }

    if (!response.ok) {
      if (response.status === 401) {
        console.log(`\n[401 Unauthorized] ${data?.error || 'API key atau token tidak sah. Silakan login terlebih dahulu.'}`);
      } else if (response.status === 403) {
        console.log(`\n[403 Forbidden] ${data?.error || 'Role akun Anda tidak berhak melakukan tindakan ini.'}`);
      } else {
        console.log(`\nPermintaan gagal: HTTP ${response.status} ${response.statusText}`);
        console.log(`Pesan: ${data?.error || data?.pesan || 'Tidak ada detail kesalahan.'}`);
      }
      return { ok: false, status: response.status, headers: response.headers, data };
    }

    return { ok: true, status: response.status, headers: response.headers, data };
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      console.log('\nRequest melewati batas waktu. Periksa koneksi atau server.');
    } else {
      console.log(`\nTidak dapat terhubung ke ${BASE_URL}. Pastikan server berjalan.`);
    }

    return { ok: false, status: null, headers: null, data: null };
  }
}

// ---------- LOGIN DAN PROFIL ----------
async function loginMenu() {
  const username = await tanya('Username: ');
  const password = await tanya('Password: ');

  if (!username || !password) {
    console.log('Username dan password wajib diisi.');
    return;
  }

  const hasil = await requestAPI('/login', {
    method: 'POST',
    body: { username, password }
  });

  if (!hasil.ok) return;

  sessionToken = hasil.data.token;
  const me = await requestAPI('/me', { pakaiToken: true });
  sessionUser = me.ok ? me.data : { username };

  console.log(`\nLogin berhasil sebagai ${sessionUser.username} (role: ${sessionUser.role || '-'}).`);
  console.log(`Token disimpan di memori sesi (berlaku ${hasil.data.expiresIn} detik).`);
}

async function profilSaya() {
  const hasil = await requestAPI('/me', { pakaiToken: true });
  if (hasil.ok) {
    console.log('\nProfil Pengguna Saat Ini:');
    console.log(JSON.stringify(hasil.data, null, 2));
  }
}

function logoutMenu() {
  sessionToken = null;
  sessionUser = null;
  console.log('\nLogout berhasil. Token sesi telah dihapus dari memori.');
}

// ---------- TAMPILAN RINGKASAN ----------
function ringkasInfoTanggal(info) {
  if (!info) return 'Tidak tersedia';
  if (info.status_data === 'fallback') return 'Fallback (Refnusa tidak tersedia)';
  return info.hari_libur
    ? `Libur: ${info.nama_hari_libur || 'Hari libur'}`
    : 'Bukan hari libur';
}

function ringkasInfoCuaca(info) {
  if (!info) return 'Tidak tersedia';
  if (info.status_data === 'out_of_range') return 'Di luar jangkauan BMKG (~3 hari)';
  if (info.status_data === 'fallback') return 'Fallback (BMKG tidak tersedia)';
  if (!info.cuaca) return `Status: ${info.status_data}`;
  return `${info.cuaca.weather_desc || '-'}, ${info.cuaca.temperature_c ?? '-'}°C`;
}

// ---------- MENU BOOKING V2 & V1 ----------
async function ambilDaftarPackage() {
  const hasil = await requestAPI('/v2/packages');
  if (!hasil.ok || !Array.isArray(hasil.data) || hasil.data.length === 0) {
    console.log('Gagal mengambil daftar package.');
    return null;
  }
  return hasil.data;
}

async function isiDataBookingV2() {
  const packages = await ambilDaftarPackage();
  if (!packages) return null;

  const customerName = await tanya('Nama pelanggan: ');
  const eventDate = await tanya('Tanggal acara (YYYY-MM-DD): ');
  const pkg = await pilihDariDaftar('Pilih jenis paket acara:', packages, (p) => `${p.name} (ID: ${p.id})`);
  const jumlahTeks = await tanya('Jumlah peserta (bilangan bulat positif): ');
  const status = await pilihDariDaftar('Pilih status booking:', PILIHAN_STATUS);

  return {
    customerName,
    eventDate,
    packageId: pkg.id,
    participantCount: jumlahTeks === '' ? null : Number(jumlahTeks),
    status
  };
}

async function daftarBookingV2() {
  const status = await tanya('Filter status (kosongkan jika tidak digunakan): ');
  const packageId = await tanya('Filter packageId (kosongkan jika tidak digunakan): ');

  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (packageId) params.set('packageId', packageId);

  const query = params.toString();
  const hasil = await requestAPI(`/v2/bookings${query ? `?${query}` : ''}`);
  if (!hasil.ok) return;

  if (!Array.isArray(hasil.data) || hasil.data.length === 0) {
    console.log('Tidak ada booking yang sesuai.');
    return;
  }

  console.table(hasil.data.map((b) => ({
    id: b.id,
    customerName: b.customerName,
    eventDate: b.eventDate,
    package: b.package ? `${b.package.name} (#${b.packageId})` : `#${b.packageId}`,
    participantCount: b.participantCount,
    status: b.status,
    holidayInfo: ringkasInfoTanggal(b.holidayInfo),
    weatherInfo: ringkasInfoCuaca(b.weatherInfo)
  })));
}

async function tambahBookingV2() {
  console.log('\nMasukkan data booking baru (v2).');
  const body = await isiDataBookingV2();
  if (!body) return;

  const hasil = await requestAPI('/v2/bookings', {
    method: 'POST',
    body,
    pakaiToken: true
  });

  if (hasil.ok) {
    console.log('\nBooking v2 berhasil dibuat:');
    console.log(JSON.stringify(hasil.data, null, 2));
  }
}

async function detailBookingV2() {
  const id = await tanya('ID booking: ');
  if (!id) return console.log('ID wajib diisi.');

  const hasil = await requestAPI(`/v2/bookings/${encodeURIComponent(id)}`);
  if (hasil.ok) {
    console.log('\nDetail booking (v2):');
    console.log(JSON.stringify(hasil.data, null, 2));
  }
}

async function ubahBookingV2() {
  const id = await tanya('ID booking yang ingin diubah: ');
  if (!id) return console.log('ID wajib diisi.');

  console.log('\nMasukkan seluruh data baru untuk booking ini (v2).');
  const body = await isiDataBookingV2();
  if (!body) return;

  const hasil = await requestAPI(`/v2/bookings/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body,
    pakaiToken: true
  });

  if (hasil.ok) {
    console.log('\nBooking v2 berhasil diperbarui:');
    console.log(JSON.stringify(hasil.data, null, 2));
  }
}

async function hapusBookingV2() {
  const id = await tanya('ID booking yang ingin dihapus: ');
  if (!id) return console.log('ID wajib diisi.');

  const konfirmasi = await tanya(`Yakin menghapus booking ID ${id}? (y/t): `);
  if (konfirmasi.toLowerCase() !== 'y') {
    return console.log('Penghapusan dibatalkan.');
  }

  const hasil = await requestAPI(`/v2/bookings/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    pakaiToken: true
  });

  if (hasil.ok && hasil.status === 204) {
    console.log('Booking berhasil dihapus.');
  }
}

async function ringkasanBookingV2() {
  const status = await tanya('Filter status (kosongkan untuk semua): ');
  const query = status ? `?${new URLSearchParams({ status })}` : '';
  const hasil = await requestAPI(`/v2/bookings/summary${query}`);
  if (hasil.ok) {
    console.log('\nRingkasan booking (v2):');
    console.log(JSON.stringify(hasil.data, null, 2));
  }
}

async function daftarBookingV1() {
  const hasil = await requestAPI('/v1/bookings');
  if (!hasil.ok) return;

  const sunset = hasil.headers.get('sunset');
  if (sunset) {
    console.log(`\n[Peringatan Deprecation] Endpoint /v1 akan dihentikan pada: ${sunset}`);
  }

  console.table(hasil.data.map((b) => ({
    id: b.id,
    nama_pelanggan: b.nama_pelanggan,
    tanggal_booking: b.tanggal_booking,
    paket: b.paket,
    jumlah_orang: b.jumlah_orang,
    status: b.status,
    informasi_tanggal: ringkasInfoTanggal(b.informasi_tanggal)
  })));
}

// ---------- MENU PACKAGE, REFNUSA, BMKG, GRAPHQL ----------
async function daftarPackageMenu() {
  const hasil = await requestAPI('/v2/packages');
  if (hasil.ok) {
    console.log('\nDaftar Paket Acara:');
    console.table(hasil.data);
  }
}

async function kalenderHariLiburMenu() {
  const tahunInput = await tanya(`Tahun kalender (default ${new Date().getFullYear()}): `);
  const tahun = tahunInput || String(new Date().getFullYear());
  const hasil = await requestAPI(`/v2/holidays?year=${encodeURIComponent(tahun)}`);
  if (!hasil.ok) return;

  const kalender = hasil.data;
  console.log(`\nKalender Hari Libur ${kalender.year} — Sumber: ${kalender.source}`);
  console.log(`Status data: ${kalender.status_data} | Total entri: ${kalender.total}`);

  if (Array.isArray(kalender.holidays) && kalender.holidays.length > 0) {
    console.table(kalender.holidays.map((h) => ({
      tanggal: h.date,
      nama: h.name,
      jenis: h.type
    })));
  } else {
    console.log(kalender.keterangan || 'Tidak ada data hari libur yang ditampilkan.');
  }
}

async function prakiraanCuacaBMKGMenu() {
  const adm4Input = await tanya(`Kode wilayah ADM4 (default ${DEFAULT_ADM4}): `);
  const dateInput = await tanya('Tanggal acara YYYY-MM-DD (kosongkan untuk semua slot): ');

  const params = new URLSearchParams();
  params.set('adm4', adm4Input || DEFAULT_ADM4);
  if (dateInput) params.set('date', dateInput);

  const hasil = await requestAPI(`/v2/weather?${params.toString()}`);
  if (!hasil.ok) return;

  const w = hasil.data;
  console.log(`\nPrakiraan Cuaca BMKG — ${w.sumber}`);
  console.log(`Lokasi ADM4: ${w.adm4} | Timezone: ${w.timezone} | Status data: ${w.status_data}`);
  if (w.keterangan) console.log(`Keterangan: ${w.keterangan}`);

  if (Array.isArray(w.slots) && w.slots.length > 0) {
    console.table(w.slots.slice(0, 12).map((s) => ({
      local_datetime: s.local_datetime,
      suhu_C: s.temperature_c,
      kelembapan_pct: s.humidity_pct,
      cuaca: s.weather_desc,
      angin_kmh: s.wind_speed_kmh
    })));
  } else {
    console.log('Tidak ada slot prakiraan cuaca untuk ditampilkan.');
  }
}

async function menuGraphQL() {
  console.log('\n=== MENU GRAPHQL ===');
  console.log('1. Query daftar booking beserta package');
  console.log('2. Query daftar package');
  console.log('3. Query prakiraan cuaca BMKG via GraphQL');
  console.log('4. Mutation createBooking (butuh login admin/staff)');
  const pilih = await tanya('Pilih aksi GraphQL (1-4): ');

  let query = '';
  let variables = {};
  let pakaiToken = false;

  if (pilih === '1') {
    query = `query { bookings { id customerName eventDate status package { id name } } }`;
  } else if (pilih === '2') {
    query = `query { packages { id name } }`;
  } else if (pilih === '3') {
    query = `query($adm4: String) { weather(adm4: $adm4) { status_data adm4 timezone sumber slots { local_datetime temperature_c weather_desc } } }`;
    variables = { adm4: DEFAULT_ADM4 };
  } else if (pilih === '4') {
    const body = await isiDataBookingV2();
    if (!body) return;
    query = `mutation($input: BookingInput!) { createBooking(input: $input) { id customerName eventDate status package { id name } } }`;
    variables = { input: body };
    pakaiToken = true;
  } else {
    console.log('Pilihan GraphQL tidak valid.');
    return;
  }

  const hasil = await requestAPI('/graphql', {
    method: 'POST',
    body: { query, variables },
    pakaiToken
  });

  if (!hasil.ok) return;

  if (Array.isArray(hasil.data?.errors) && hasil.data.errors.length > 0) {
    console.log('\nGraphQL mengembalikan errors:');
    console.log(JSON.stringify(hasil.data.errors, null, 2));
  }
  if (hasil.data?.data) {
    console.log('\nHasil GraphQL:');
    console.log(JSON.stringify(hasil.data.data, null, 2));
  }
}

// ---------- MENU UTAMA ----------
function tampilkanMenu() {
  const statusLogin = sessionUser
    ? `Login: ${sessionUser.username} (${sessionUser.role})`
    : 'Belum login';

  console.log(`\n=== CLIENT CONSOLE BOOKINGAPI PBL2 (${statusLogin}) ===`);
  console.log('1. Login');
  console.log('2. Profil saya (GET /me)');
  console.log('3. Logout');
  console.log('4. Daftar booking (v2)');
  console.log('5. Tambah booking (v2)');
  console.log('6. Detail booking (v2)');
  console.log('7. Ubah booking (v2)');
  console.log('8. Hapus booking (v2 - admin)');
  console.log('9. Ringkasan booking (v2)');
  console.log('10. Daftar booking (v1 legacy + header Sunset)');
  console.log('11. Daftar paket acara (v2/packages)');
  console.log('12. Kalender hari libur (Refnusa)');
  console.log('13. Prakiraan cuaca lokal (BMKG)');
  console.log('14. Uji endpoint GraphQL');
  console.log('0. Keluar');
}

async function main() {
  console.log('BookingAPI Project Based 2 - Client Console');
  console.log(`Server API: ${BASE_URL}`);
  console.log(`API Key terkonfigurasi: ${API_KEY ? 'Ya' : 'Tidak (set API_KEY di .env)'}`);

  try {
    while (true) {
      tampilkanMenu();
      const pilihan = await tanya('Pilih menu: ');

      switch (pilihan) {
        case '1': await loginMenu(); break;
        case '2': await profilSaya(); break;
        case '3': logoutMenu(); break;
        case '4': await daftarBookingV2(); break;
        case '5': await tambahBookingV2(); break;
        case '6': await detailBookingV2(); break;
        case '7': await ubahBookingV2(); break;
        case '8': await hapusBookingV2(); break;
        case '9': await ringkasanBookingV2(); break;
        case '10': await daftarBookingV1(); break;
        case '11': await daftarPackageMenu(); break;
        case '12': await kalenderHariLiburMenu(); break;
        case '13': await prakiraanCuacaBMKGMenu(); break;
        case '14': await menuGraphQL(); break;
        case '0':
          console.log('Client ditutup.');
          return;
        default:
          console.log('Pilihan tidak valid. Masukkan angka 0 sampai 14.');
      }
    }
  } catch {
    console.log('\nClient dihentikan karena input terminal ditutup atau tidak tersedia.');
  } finally {
    rl.close();
  }
}

main();