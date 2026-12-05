const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const USER_FILE = path.join(__dirname, 'data', 'users.json');
const ROLE_SAH = ['admin', 'staff'];

const [username, password, role] = process.argv.slice(2);

if (!username || !password || !ROLE_SAH.includes(role)) {
  console.log('Cara pakai: node buat-user.js <username> <password> <admin|staff>');
  process.exit(1);
}

const usernameBersih = username.trim();
if (!usernameBersih) {
  console.log('Username tidak boleh kosong.');
  process.exit(1);
}

const dirData = path.dirname(USER_FILE);
if (!fs.existsSync(dirData)) {
  fs.mkdirSync(dirData, { recursive: true });
}

let users = [];
if (fs.existsSync(USER_FILE)) {
  const isi = fs.readFileSync(USER_FILE, 'utf8').trim();
  users = isi ? JSON.parse(isi) : [];
}

if (users.some((u) => u.username === usernameBersih)) {
  console.log(`Username ${usernameBersih} sudah terdaftar.`);
  process.exit(1);
}

const salt = crypto.randomBytes(16).toString('hex');
const passwordHash = crypto.scryptSync(password, salt, 32).toString('hex');
const idBaru = users.length === 0 ? 1 : Math.max(...users.map((u) => u.id)) + 1;

users.push({
  id: idBaru,
  username: usernameBersih,
  role,
  salt,
  passwordHash
});

fs.writeFileSync(USER_FILE, JSON.stringify(users, null, 2));
console.log(`User ${usernameBersih} dengan role ${role} berhasil dibuat.`);