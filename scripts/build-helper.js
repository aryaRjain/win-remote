import { existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, '..');

function findCsc() {
  const winDir = process.env.WINDIR || 'C:\\Windows';
  const candidates = [
    join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

if (process.platform !== 'win32') {
  console.log('Not running on Windows — skipping C# helper build.');
  process.exit(0);
}

const csc = findCsc();
if (!csc) {
  console.error('Could not find built-in .NET Framework csc.exe.');
  console.error('Enable ".NET Framework 4.x" in Windows Features or install .NET Framework 4.8 Developer Pack.');
  process.exit(1);
}

function buildHelper(name, refs = []) {
  const src = join(rootDir, `${name}.cs`);
  const out = join(rootDir, `${name}.exe`);
  if (!existsSync(src)) {
    console.warn(`Missing source: ${src}`);
    return;
  }
  let needsBuild = !existsSync(out);
  if (!needsBuild) {
    if (statSync(src).mtimeMs > statSync(out).mtimeMs) needsBuild = true;
  }
  if (!needsBuild) {
    console.log(`${name}.exe is up to date.`);
    return;
  }
  console.log(`Compiling ${name}.cs -> ${name}.exe ...`);
  const args = ['/nologo', '/optimize+', '/target:exe', `/out:${out}`, ...refs.map((r) => `/r:${r}`), src];
  execFileSync(csc, args, { cwd: rootDir, stdio: 'inherit' });
  console.log(`Compiled ${name}.exe successfully.`);
}

try {
  buildHelper('win-input', ['System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll']);
  buildHelper('win-stream', ['System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.Extensions.dll']);
} catch (err) {
  console.error('Failed to compile Windows helpers:', err.message);
  process.exit(1);
}
