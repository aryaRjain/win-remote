import { existsSync } from 'node:fs';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');
const winDir = process.env.WINDIR || 'C:\\Windows';
const csc64 = join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
const csc32 = join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe');

console.log('\n=== WinRemote Doctor ===\n');
console.log(`Platform:       ${process.platform} (${os.arch()})`);
console.log(`Node.js:        ${process.version}`);
console.log(`csc.exe:        ${existsSync(csc64) ? csc64 : (existsSync(csc32) ? csc32 : 'NOT FOUND')}`);
console.log(`win-input.exe:  ${existsSync(join(rootDir, 'win-input.exe')) ? 'COMPILED' : 'Missing (run npm run build:helper on Windows)'}`);
console.log(`win-stream.exe: ${existsSync(join(rootDir, 'win-stream.exe')) ? 'COMPILED' : 'Missing (run npm run build:helper on Windows)'}`);
console.log('');
