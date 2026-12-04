const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');

const BASE_URL = 'http://localhost:4000';
const rl = readline.createInterface({ input: stdin, output: stdout });

const PILIHAN_PAKET = ['Prewedding', 'Wedding', 'Graduation', 'Family'];
const PILIHAN_STATUS = ['menunggu', 'dikonfirmasi', 'selesai', 'dibatalkan'];

// ---------- input terminal ----------

async function tanya(pesan) {
  return (await rl.question(pesan)).trim();
}

async function pilihDariDaftar(judul, daftar) {
  console.log(`\n${judul}`);
  daftar.forEach((item, index) => {
    console.log(`${index + 1}. ${item}`);
  });

  while (true) {
    const pilihan = await tanya(`Pilih nomor (1-${daftar.length}): `);
    const nomor = Number(pilihan);

    if (
      /^\d+$/.test(pilihan) &&
      nomor >= 1 &&
      nomor <= daftar.length
    ) {
      return daftar[nomor - 1];
    }

    console.log(`Pilihan tidak valid. Masukkan angka 1 sampai ${daftar.length}.`);
  }
}

async function isiDataBooking() {
  const nama = await tanya('Nama pelanggan: ');
  const tanggal = await tanya('Tanggal booking (YYYY-MM-DD): ');
  const paket = await pilihDariDaftar('Pilih jenis paket:', PILIHAN_PAKET);
  const jumlahTeks = await tanya('Jumlah orang (bilangan bulat positif): ');
  const status = await pilihDariDaftar('Pilih status booking:', PILIHAN_STATUS);

  return {
    nama_pelanggan: nama,
    tanggal_booking: tanggal,
    paket,
    jumlah_orang: jumlahTeks === '' ? null : Number(jumlahTeks),
    status
  };
}

// ---------- komunikasi HTTP ----------

async function requestAPI(endpoint, { method = 'GET', body } = {}) {
  try {
    const response = await fetch(`${BASE_URL}${endpoint}`, {
      method,
      headers: body === undefined
        ? { Accept: 'application/json' }
        : {
            Accept: 'application/json',
            'Content-Type': 'application/json'
          },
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
      console.log(`\nPermintaan gagal: HTTP ${response.status} ${response.statusText}`);
      console.log(`Pesan: ${data?.error || data?.pesan || 'Tidak ada detail kesalahan.'}`);
      return { ok: false, status: response.status, data };
    }

    return { ok: true, status: response.status, data };
  } catch (err) {
    if (err.name === 'TimeoutError' || err.name === 'AbortError') {
      console.log('\nRequest melewati batas waktu. Periksa koneksi atau server.');
    } else {
      console.log(`\nTidak dapat terhubung ke ${BASE_URL}. Pastikan server berjalan.`);
    }

    return { ok: false, status: null, data: null };
  }
}

// ---------- tampilan hasil ----------

function tampilkanData(judul, data) {
  console.log(`\n${judul}`);
  console.log(JSON.stringify(data, null, 2));
}

function ringkasInfoTanggal(info) {
  if (!info) return 'Tidak tersedia';

  return info.hari_libur
    ? `Libur: ${info.nama_hari_libur || 'Nama tidak tersedia'}`
    : 'Bukan hari libur terdaftar';
}

// ---------- operasi booking ----------

async function daftarBooking() {
  const status = await tanya('Filter status (kosongkan jika tidak digunakan): ');
  const paket = await tanya('Filter paket (kosongkan jika tidak digunakan): ');

  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (paket) params.set('paket', paket);

  const query = params.toString();
  const hasil = await requestAPI(`/bookings${query ? `?${query}` : ''}`);

  if (!hasil.ok) return;

  if (!Array.isArray(hasil.data) || hasil.data.length === 0) {
    console.log('Tidak ada booking yang sesuai.');
    return;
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

async function tambahBooking() {
  console.log('\nMasukkan data booking baru.');

  const body = await isiDataBooking();
  const hasil = await requestAPI('/bookings', {
    method: 'POST',
    body
  });

  if (hasil.ok) tampilkanData('Booking berhasil dibuat:', hasil.data);
}

async function detailBooking() {
  const id = await tanya('ID booking: ');
  if (!id) return console.log('ID wajib diisi.');

  const hasil = await requestAPI(`/bookings/${encodeURIComponent(id)}`);

  if (hasil.ok) tampilkanData('Detail booking:', hasil.data);
}

async function ubahBooking() {
  const id = await tanya('ID booking yang ingin diubah: ');
  if (!id) return console.log('ID wajib diisi.');

  console.log('\nMasukkan seluruh data baru untuk booking ini.');

  const body = await isiDataBooking();
  const hasil = await requestAPI(`/bookings/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body
  });

  if (hasil.ok) tampilkanData('Booking berhasil diperbarui:', hasil.data);
}

async function hapusBooking() {
  const id = await tanya('ID booking yang ingin dihapus: ');
  if (!id) return console.log('ID wajib diisi.');

  const konfirmasi = await tanya(`Yakin menghapus booking ID ${id}? (y/t): `);

  if (konfirmasi.toLowerCase() !== 'y') {
    return console.log('Penghapusan dibatalkan.');
  }

  const hasil = await requestAPI(`/bookings/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  });

  if (hasil.ok && hasil.status === 204) {
    console.log('Booking berhasil dihapus.');
  }
}

async function ringkasanBooking() {
  const status = await tanya('Filter status (kosongkan untuk semua): ');
  const query = status ? `?${new URLSearchParams({ status })}` : '';

  const hasil = await requestAPI(`/bookings/summary${query}`);

  if (hasil.ok) tampilkanData('Ringkasan booking:', hasil.data);
}

async function daftarHariLibur() {
  const tahunInput = await tanya(
    `Tahun kalender (default ${new Date().getFullYear()}): `
  );

  const tahun = tahunInput || String(new Date().getFullYear());
  const hasil = await requestAPI(`/holidays?year=${encodeURIComponent(tahun)}`);

  if (!hasil.ok) return;

  const kalender = hasil.data;

console.log(`\nKalender hari libur ${kalender.year} — sumber: ${kalender.source}`);
console.log(`Total entri: ${kalender.total}`);
console.log(`Sumber dokumen: ${kalender.source_url || 'Tidak tersedia'}`);

  console.table((kalender.holidays || []).map((h) => ({
    tanggal: h.date,
    nama: h.name,
    jenis: h.type
  })));
}

// ---------- menu utama ----------

function tampilkanMenu() {
  console.log('\n=== CLIENT CONSOLE BOOKING PAKET ===');
  console.log('1. Daftar booking');
  console.log('2. Tambah booking');
  console.log('3. Detail booking');
  console.log('4. Ubah booking');
  console.log('5. Hapus booking');
  console.log('6. Ringkasan booking');
  console.log('7. Kalender hari libur');
  console.log('0. Keluar');
}

async function main() {
  console.log('Project Based 1 Rekayasa API - Kelompok 7');
  console.log(`Server API: ${BASE_URL}`);
  console.log('Client menggunakan HTTP dan tidak membaca file JSON secara langsung.');

  try {
    while (true) {
      tampilkanMenu();
      const pilihan = await tanya('Pilih menu: ');

      switch (pilihan) {
        case '1': await daftarBooking(); break;
        case '2': await tambahBooking(); break;
        case '3': await detailBooking(); break;
        case '4': await ubahBooking(); break;
        case '5': await hapusBooking(); break;
        case '6': await ringkasanBooking(); break;
        case '7': await daftarHariLibur(); break;
        case '0':
          console.log('Client ditutup.');
          return;
        default:
          console.log('Pilihan tidak valid. Masukkan angka 0 sampai 7.');
      }
    }
  } catch {
    console.log('\nClient dihentikan karena input terminal ditutup atau tidak tersedia.');
  } finally {
    rl.close();
  }
}

main();