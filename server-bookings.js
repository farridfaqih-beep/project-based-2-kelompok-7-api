console.log('Kelompok 7 - Project Based 1 Rekayasa API');
console.log('Muhammad Fariid Faqih - F5512510007');
console.log('Muhamad Algifahri - F5512510008');
console.log('Selli Selvianti - F5512510023');
console.log('Fivian Dwi Intan - F5512510025');

const http = require('http');
const fs = require('fs/promises');
const path = require('path');

const PORT = 4000;
const DATA_FILE = path.join(__dirname, 'data', 'bookings.json');

// ---------- helper ----------
function kirimJSON(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8'
  });
  res.end(JSON.stringify(data));
}

function kirimError(res, status, pesan) {
  kirimJSON(res, status, { error: pesan });
}

async function bacaData() {
  return JSON.parse(await fs.readFile(DATA_FILE, 'utf8'));
}

async function simpanData(data) {
  await fs.writeFile(DATA_FILE, JSON.stringify(data, null, 2));
}

function bacaBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';

    req.on('data', (chunk) => body += chunk);

    req.on('end', () => {
      try {
        resolve(JSON.parse(body));
      } catch {
        const err = new Error('Body request bukan JSON yang valid');
        err.statusCode = 400;
        reject(err);
      }
    });

    req.on('error', reject);
  });
}

// ---------- validasi ----------
function validasi(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return 'Body harus berupa objek JSON';
  }

  for (const field of ['nama_pelanggan', 'tanggal_booking', 'paket', 'status']) {
    if (typeof input[field] !== 'string' || !input[field].trim()) {
      return `Field ${field} wajib diisi`;
    }
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.tanggal_booking)) {
    return 'Tanggal harus menggunakan format YYYY-MM-DD';
  }

  const tanggal = new Date(input.tanggal_booking);

  if (
    Number.isNaN(tanggal.getTime()) ||
    tanggal.toISOString().slice(0, 10) !== input.tanggal_booking
  ) {
    return 'Tanggal booking tidak valid';
  }

  if (!Number.isInteger(input.jumlah_orang) || input.jumlah_orang < 1) {
    return 'jumlah_orang harus berupa bilangan bulat minimal 1';
  }

  return null;
}

// ---------- integrasi Refnusa API ----------
async function cekHariLibur(tanggal) {
  let response;

  try {
    response = await fetch(
      `https://refnusa.dev/v1/holidays/${tanggal}`,
      { signal: AbortSignal.timeout(8000) }
    );
  } catch {
    const err = new Error('Refnusa API tidak dapat dihubungi');
    err.statusCode = 502;
    throw err;
  }

  if (!response.ok) {
    const err = new Error('Informasi tanggal tidak tersedia di Refnusa API');
    err.statusCode = 502;
    throw err;
  }

  const hasil = await response.json();

  if (typeof hasil.is_holiday !== 'boolean') {
    const err = new Error('Respons Refnusa API tidak valid');
    err.statusCode = 502;
    throw err;
  }

  return {
    hari_libur: hasil.is_holiday,
    nama_hari_libur: hasil.name || 'Tidak ada',
    jenis_hari_libur: hasil.type || 'hari_biasa',
    keterangan: hasil.is_holiday
      ? `Tanggal booking bertepatan dengan ${hasil.name || 'hari libur'}.`
      : 'Tanggal booking bukan hari libur yang tercatat di Refnusa.'
  };
}

// ---------- kalender hari libur ----------
async function kalenderHariLibur(req, res, url) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return kirimError(res, 405, 'Method tidak didukung');
  }

  const tahun = Number(
    url.searchParams.get('year') || new Date().getFullYear()
  );

  if (!Number.isInteger(tahun) || tahun < 2000 || tahun > 2100) {
    return kirimError(res, 400, 'Tahun kalender tidak valid');
  }

  try {
    const response = await fetch(
      `https://refnusa.dev/v1/holidays?year=${tahun}`,
      { signal: AbortSignal.timeout(8000) }
    );

    if (!response.ok) {
      return kirimError(res, 502, 'Gagal mengambil kalender hari libur');
    }

    const hasil = await response.json();

    if (!Array.isArray(hasil.holidays)) {
      return kirimError(res, 502, 'Format respons Refnusa tidak valid');
    }

    return kirimJSON(res, 200, {
      year: hasil.year || tahun,
      source: 'Refnusa API',
      total: hasil.holidays.length,
      source_url: hasil.source_url || null,
      holidays: hasil.holidays
    });
  } catch {
    return kirimError(res, 502, 'Tidak dapat menghubungi Refnusa API');
  }
}

// ---------- router dan CRUD ----------
async function router(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const bagian = url.pathname.split('/').filter(Boolean);

  // TAMBAHAN: routing kalender untuk client console
  if ([
    '/holidays',
    '/calendar',
    '/bookings/holidays',
    '/bookings/calendar'
  ].includes(url.pathname)) {
    return kalenderHariLibur(req, res, url);
  }

  if (bagian[0] !== 'bookings' || bagian.length > 2) {
    return kirimError(res, 404, 'Endpoint tidak ditemukan');
  }

  const data = await bacaData();

  // GET /bookings dan POST /bookings
  if (bagian.length === 1) {
    if (req.method === 'GET') {
      let hasil = data;
      const status = url.searchParams.get('status');
      const paket = url.searchParams.get('paket');

      if (status) hasil = hasil.filter((b) => b.status === status);
      if (paket) hasil = hasil.filter((b) => b.paket === paket);

      return kirimJSON(res, 200, hasil);
    }

    if (req.method === 'POST') {
      const input = await bacaBody(req);
      const pesan = validasi(input);

      if (pesan) return kirimError(res, 400, pesan);

      const id = data.length
        ? Math.max(...data.map((b) => b.id)) + 1
        : 1;

      const informasi = await cekHariLibur(input.tanggal_booking);

      const booking = {
        id,
        nama_pelanggan: input.nama_pelanggan.trim(),
        tanggal_booking: input.tanggal_booking,
        paket: input.paket.trim(),
        jumlah_orang: input.jumlah_orang,
        status: input.status.trim(),
        informasi_tanggal: informasi
      };

      data.push(booking);
      await simpanData(data);

      res.setHeader('Location', `/bookings/${id}`);
      return kirimJSON(res, 201, booking);
    }

    res.setHeader('Allow', 'GET, POST');
    return kirimError(res, 405, 'Method tidak didukung');
  }


  // GET /bookings/summary
if (bagian[1] === 'summary') {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return kirimError(res, 405, 'Method tidak didukung');
  }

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

  // GET, PUT, DELETE /bookings/:id
  const id = Number(bagian[1]);

  if (!Number.isInteger(id) || id < 1) {
    return kirimError(res, 400, 'ID harus berupa bilangan bulat positif');
  }

  const index = data.findIndex((b) => b.id === id);

  if (req.method === 'GET') {
    if (index === -1) {
      return kirimError(res, 404, 'Booking tidak ditemukan');
    }

    return kirimJSON(res, 200, data[index]);
  }

  if (req.method === 'PUT') {
    if (index === -1) {
      return kirimError(res, 404, 'Booking tidak ditemukan');
    }

    const input = await bacaBody(req);
    const pesan = validasi(input);

    if (pesan) return kirimError(res, 400, pesan);

    const informasi = await cekHariLibur(input.tanggal_booking);

    data[index] = {
      id,
      nama_pelanggan: input.nama_pelanggan.trim(),
      tanggal_booking: input.tanggal_booking,
      paket: input.paket.trim(),
      jumlah_orang: input.jumlah_orang,
      status: input.status.trim(),
      informasi_tanggal: informasi
    };

    await simpanData(data);
    return kirimJSON(res, 200, data[index]);
  }

  if (req.method === 'DELETE') {
    if (index === -1) {
      return kirimError(res, 404, 'Booking tidak ditemukan');
    }

    data.splice(index, 1);
    await simpanData(data);

    res.writeHead(204);
    return res.end();
  }

  res.setHeader('Allow', 'GET, PUT, DELETE');
  return kirimError(res, 405, 'Method tidak didukung');
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  console.log(`${req.method} ${req.url}`);

  try {
    await router(req, res);
  } catch (err) {
    if (err.statusCode) {
      return kirimError(res, err.statusCode, err.message);
    }

    console.error(err.message);
    kirimError(res, 500, 'Terjadi kesalahan pada server');
  }
});

async function mulaiServer() {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });

  try {
    await fs.access(DATA_FILE);
  } catch {
    await fs.writeFile(DATA_FILE, '[]');
  }

  server.listen(PORT, () => {
    console.log(`Server berjalan di http://localhost:${PORT}`);
  });
}

mulaiServer();