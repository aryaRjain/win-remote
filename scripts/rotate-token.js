import { writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import qrcode from 'qrcode-terminal';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const TOKEN_FILE = join(rootDir, '.remote-token');
const PORT = Number(process.env.PORT || 3000);

let lanIp = '127.0.0.1';
for (const list of Object.values(os.networkInterfaces())) {
  for (const n of list || []) {
    if (n.family === 'IPv4' && !n.internal) { lanIp = n.address; break; }
  }
}

const token = randomBytes(24).toString('base64url');
writeFileSync(TOKEN_FILE, `${token}\n`, 'utf8');
const url = `http://${lanIp}:${PORT}/?token=${token}`;
console.log('\n=== WinRemote Token Rotated ===');
console.log(`New Token: ${token}`);
console.log(`Pair URL:  ${url}\n`);
qrcode.generate(url, { small: true });
console.log('');
