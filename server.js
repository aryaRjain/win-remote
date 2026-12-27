import express from 'express';
import { createServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import qrcode from 'qrcode-terminal';
import { spawn, execFile } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, promises as fsp, unlinkSync } from 'node:fs';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import os from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import readline from 'node:readline';
import { loadMacros, saveMacrosAtomic, validateMacrosPayload, validateStep, getDefaultMacros } from './macros.js';
import { buildRoots, getMaxUploadBytes, listDirectory, resolveSafePath, handleStreamingUpload, TicketStore, sendFileWithRange } from './files.js';
import { ClipboardHistory, readSystemClipboard, writeSystemClipboard } from './clipboard.js';
import { SystemMonitor } from './system.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 3000);
const TOKEN_FILE = join(__dirname, '.remote-token');
const MACROS_FILE = join(__dirname, 'macros.json');
const CLIPBOARD_HISTORY_FILE = join(__dirname, 'clipboard-history.json');
const HELPER_PATH = join(__dirname, 'win-input.exe');
const STREAM_HELPER_PATH = join(__dirname, 'win-stream.exe');
const PUBLIC_DIR = join(__dirname, 'public');
const MAX_CLIPBOARD_LEN = 50_000;
const STREAM_MAGIC = 0x4d525346; // "MRSF"
const STREAM_BACKPRESSURE_LIMIT = 32 * 1024;
const STREAM_ACK_TIMEOUT_MS = 1000;

const ALLOWED_APPS = new Map([
  ['explorer', 'explorer.exe'],
  ['finder', 'explorer.exe'],
  ['chrome', 'chrome.exe'],
  ['google chrome', 'chrome.exe'],
  ['edge', 'msedge.exe'],
  ['safari', 'msedge.exe'],
  ['firefox', 'firefox.exe'],
  ['terminal', 'wt.exe'],
  ['powershell', 'powershell.exe'],
  ['vscode', 'code'],
  ['visual studio code', 'code'],
  ['spotify', 'spotify.exe'],
  ['music', 'spotify.exe'],
  ['notes', 'notepad.exe'],
  ['notepad', 'notepad.exe'],
  ['settings', 'ms-settings:'],
  ['activity monitor', 'taskmgr.exe'],
  ['task manager', 'taskmgr.exe'],
]);

function loadOrCreateToken() {
  if (process.env.REMOTE_TOKEN?.trim()) return process.env.REMOTE_TOKEN.trim();
  if (existsSync(TOKEN_FILE)) {
    const existing = readFileSync(TOKEN_FILE, 'utf8').trim();
    if (existing.length >= 16) return existing;
  }
  const token = randomBytes(24).toString('base64url');
  writeFileSync(TOKEN_FILE, `${token}\n`, 'utf8');
  return token;
}

const PAIRING_TOKEN = loadOrCreateToken();

function safeTokenEquals(provided) {
  if (typeof provided !== 'string' || !provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(PAIRING_TOKEN, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

const AUTH_WINDOW_MS = 60_000;
const AUTH_MAX_FAILURES = 10;
const failedAuthByIp = new Map();

function getClientIp(req) {
  const raw = req.socket?.remoteAddress || 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}
function isRateLimited(ip) {
  const now = Date.now();
  const recent = (failedAuthByIp.get(ip) || []).filter((ts) => now - ts < AUTH_WINDOW_MS);
  if (!recent.length) { failedAuthByIp.delete(ip); return false; }
  failedAuthByIp.set(ip, recent);
  return recent.length >= AUTH_MAX_FAILURES;
}
function recordAuthFailure(ip) {
  const now = Date.now();
  const recent = (failedAuthByIp.get(ip) || []).filter((ts) => now - ts < AUTH_WINDOW_MS);
  recent.push(now);
  failedAuthByIp.set(ip, recent);
}
function clearAuthFailures(ip) { failedAuthByIp.delete(ip); }

function getLanIp() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (n.family === 'IPv4' && !n.internal) return n.address;
    }
  }
  return '127.0.0.1';
}

// Helper process (`win-input.exe`).
const helperState = {
  proc: null,
  running: false,
  accessibility: true,
  displayCount: 1,
  dragging: false,
  shuttingDown: false,
  restartTimer: null,
  restartDelayMs: 500,
  displaysWaiters: [],
  cachedDisplays: [],
};

function sendHelper(obj) {
  if (!helperState.proc?.stdin || helperState.proc.stdin.destroyed) return false;
  try {
    helperState.proc.stdin.write(`${JSON.stringify(obj)}\n`);
    return true;
  } catch {
    return false;
  }
}

function startHelper() {
  if (helperState.shuttingDown || !existsSync(HELPER_PATH)) {
    if (!existsSync(HELPER_PATH)) console.warn(`[win-input] Missing ${HELPER_PATH} (run on Windows with npm run build:helper)`);
    return;
  }
  const proc = spawn(HELPER_PATH, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  helperState.proc = proc;
  helperState.running = true;

  const rl = readline.createInterface({ input: proc.stdout });
  rl.on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (typeof msg.accessibility === 'boolean') helperState.accessibility = msg.accessibility;
      if (typeof msg.displays === 'number') helperState.displayCount = msg.displays;
      if (msg.cmd === 'displays' && Array.isArray(msg.displays)) {
        helperState.cachedDisplays = msg.displays;
        helperState.displayCount = msg.displays.length;
        for (const r of helperState.displaysWaiters.splice(0)) r(msg.displays);
      }
      if (msg.event === 'ready') {
        helperState.restartDelayMs = 500;
        console.log(`[win-input] ready (displays: ${helperState.displayCount})`);
        sendHelper({ cmd: 'displays' });
      }
    } catch {}
  });
  proc.stderr.on('data', (d) => console.warn(d.toString('utf8').trim()));
  proc.on('exit', () => {
    helperState.running = false;
    helperState.proc = null;
    if (helperState.shuttingDown) return;
    const delay = helperState.restartDelayMs;
    helperState.restartDelayMs = Math.min(delay * 2, 10_000);
    helperState.restartTimer = setTimeout(startHelper, delay);
  });
}

function stopHelper() {
  helperState.shuttingDown = true;
  if (helperState.restartTimer) clearTimeout(helperState.restartTimer);
  if (helperState.proc) {
    try { sendHelper({ cmd: 'releaseAll' }); helperState.proc.stdin.end(); helperState.proc.kill(); } catch {}
    helperState.proc = null;
  }
}

function queryDisplays() {
  return new Promise((resolve) => {
    if (!sendHelper({ cmd: 'displays' })) return resolve(helperState.cachedDisplays);
    const timer = setTimeout(() => {
      const idx = helperState.displaysWaiters.indexOf(onRes);
      if (idx !== -1) helperState.displaysWaiters.splice(idx, 1);
      resolve(helperState.cachedDisplays);
    }, 1500);
    function onRes(list) { clearTimeout(timer); resolve(list); }
    helperState.displaysWaiters.push(onRes);
  });
}

const app = express();
app.use(express.json({ limit: '256kb' }));
app.use(express.static(PUBLIC_DIR));

function extractToken(req) {
  return req.get('x-remote-token') || (typeof req.query?.token === 'string' ? req.query.token : '');
}
function requireAuth(req, res, next) {
  const ip = getClientIp(req);
  if (isRateLimited(ip)) { res.status(429).json({ ok: false, error: 'Too many failed auth attempts.' }); return; }
  if (!safeTokenEquals(extractToken(req))) { recordAuthFailure(ip); res.status(401).json({ ok: false, error: 'Unauthorized' }); return; }
  clearAuthFailures(ip);
  next();
}

let macrosData = loadMacros(MACROS_FILE, ALLOWED_APPS);
const FILE_ROOTS = buildRoots();
const MAX_UPLOAD_BYTES = getMaxUploadBytes();
const downloadTickets = new TicketStore();
const activeSockets = new Set();
const streamSubscribers = new Set();
const streamSubState = new Map();

function broadcastControlJSON(payload) {
  const raw = JSON.stringify(payload);
  for (const ws of activeSockets) {
    if (ws.readyState === WebSocket.OPEN) ws.send(raw);
  }
}

const clipboardHistory = new ClipboardHistory(CLIPBOARD_HISTORY_FILE, {
  onNewItem(item) {
    broadcastControlJSON({
      type: 'clipboardChanged',
      item: { id: item.id, text: item.text.slice(0, 2000), source: item.source, pinned: item.pinned, ts: item.ts, length: item.length },
    });
  },
});

const systemMonitor = new SystemMonitor({
  onHealth(data) { broadcastControlJSON({ type: 'systemHealth', data }); },
});

const activeAppState = { name: null, bundleId: null, timer: null, polling: false };
async function pollActiveAppOnce() {
  if (activeAppState.polling || activeSockets.size === 0) return;
  activeAppState.polling = true;
  try {
    const next = await systemMonitor.detectActiveApp();
    if (next.name !== activeAppState.name || next.bundleId !== activeAppState.bundleId) {
      activeAppState.name = next.name;
      activeAppState.bundleId = next.bundleId;
      broadcastControlJSON({ type: 'activeApp', name: next.name, bundleId: next.bundleId });
    }
  } finally {
    activeAppState.polling = false;
  }
}
function startActiveAppPolling() {
  if (activeAppState.timer) return;
  pollActiveAppOnce();
  activeAppState.timer = setInterval(pollActiveAppOnce, 2000);
}
function stopActiveAppPolling() {
  if (activeAppState.timer) { clearInterval(activeAppState.timer); activeAppState.timer = null; }
}

// REST Endpoints (identical to MacRemote)
app.get('/api/health', requireAuth, (_req, res) => {
  sendHelper({ cmd: 'status' });
  res.json({
    ok: true,
    hostname: os.hostname(),
    arch: os.arch(),
    macosVersion: `Windows ${os.release()}`,
    accessibility: true,
    displayCount: helperState.displayCount,
    helperRunning: helperState.running,
    streamAvailable: existsSync(STREAM_HELPER_PATH),
    uptime: Math.floor(process.uptime()),
  });
});

app.get('/api/displays', requireAuth, async (_req, res) => {
  res.json({ ok: true, displays: await queryDisplays() });
});

const SCREEN_TMP_FILE = join(os.tmpdir(), `winremote-screen-${process.pid}.jpg`);
let screenCaptureInFlight = null;

async function captureScreen({ displayIndex, maxW, quality }) {
  const safeIdx = Math.max(1, Math.min(8, Math.floor(displayIndex || 1)));
  const safeMaxW = Math.max(320, Math.min(2560, Math.floor(maxW || 960)));
  const q = quality === 'crisp' ? '0.82' : '0.70';
  await new Promise((resolve, reject) => {
    execFile(STREAM_HELPER_PATH, ['--display', String(safeIdx), '--max-w', String(safeMaxW), '--quality', q, '--snapshot', SCREEN_TMP_FILE], { timeout: 6000 }, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
  return readFileSync(SCREEN_TMP_FILE);
}

app.get('/api/screen', requireAuth, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!existsSync(STREAM_HELPER_PATH)) {
    res.status(503).json({ ok: false, error: 'win-stream.exe not compiled yet. Run npm run build:helper on Windows.' });
    return;
  }
  if (screenCaptureInFlight) { res.status(429).json({ ok: false, code: 'BUSY', error: 'Capture already in progress.' }); return; }
  const displayIndex = Number(req.query.display || 1);
  const preset = String(req.query.quality || 'fast').toLowerCase();
  const maxW = Number(req.query.maxW || (preset === 'crisp' ? 1440 : 960));
  screenCaptureInFlight = captureScreen({ displayIndex, maxW, quality: preset });
  try {
    const buf = await screenCaptureInFlight;
    res.setHeader('Content-Type', 'image/jpeg');
    res.send(buf);
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  } finally {
    screenCaptureInFlight = null;
  }
});

app.get('/api/clipboard', requireAuth, async (_req, res) => {
  try {
    const stdout = await readSystemClipboard();
    res.json({ ok: true, text: stdout.slice(0, MAX_CLIPBOARD_LEN), truncated: stdout.length > MAX_CLIPBOARD_LEN });
  } catch {
    res.status(500).json({ ok: false, error: 'Failed to read clipboard' });
  }
});

app.post('/api/clipboard', requireAuth, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text : null;
  if (text === null) { res.status(400).json({ ok: false, error: 'Missing text' }); return; }
  try {
    await writeSystemClipboard(text);
    if (req.body?.paste) sendHelper({ cmd: 'key', key: 'v', mods: ['ctrl'] });
    clipboardHistory.record(text, 'phone');
    res.json({ ok: true, pasted: Boolean(req.body?.paste), length: text.length });
  } catch {
    res.status(500).json({ ok: false, error: 'Failed to write clipboard' });
  }
});

app.get('/api/clipboard/history', requireAuth, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, ...clipboardHistory.query({ q: String(req.query.q || ''), pinnedOnly: req.query.pinned === '1', limit: Number(req.query.limit || 100) }) });
});
app.post('/api/clipboard/history/:id/copy', requireAuth, async (req, res) => {
  const item = clipboardHistory.getById(req.params.id);
  if (!item) { res.status(404).json({ ok: false, error: 'Not found' }); return; }
  clipboardHistory.lastObserved = item.text;
  await writeSystemClipboard(item.text);
  if (req.body?.paste) sendHelper({ cmd: 'key', key: 'v', mods: ['ctrl'] });
  res.json({ ok: true, pasted: Boolean(req.body?.paste) });
});
app.patch('/api/clipboard/history/:id', requireAuth, (req, res) => {
  const item = clipboardHistory.setPinned(req.params.id, Boolean(req.body?.pinned));
  if (!item) { res.status(404).json({ ok: false, error: 'Not found' }); return; }
  res.json({ ok: true, item });
});
app.delete('/api/clipboard/history/:id', requireAuth, (req, res) => {
  res.status(clipboardHistory.deleteById(req.params.id) ? 200 : 404).json({ ok: true });
});
app.delete('/api/clipboard/history', requireAuth, (req, res) => {
  res.json({ ok: true, remaining: clipboardHistory.clear({ all: req.query.all === '1' }) });
});
app.put('/api/clipboard/settings', requireAuth, (req, res) => {
  res.json({ ok: true, settings: clipboardHistory.updateSettings({ paused: req.body?.paused, persist: req.body?.persist }) });
});

app.get('/api/macros', requireAuth, (_req, res) => res.json({ ok: true, ...macrosData }));
app.put('/api/macros', requireAuth, (req, res) => {
  const v = validateMacrosPayload(req.body, ALLOWED_APPS);
  if (!v.ok) { res.status(400).json({ ok: false, error: v.error }); return; }
  saveMacrosAtomic(MACROS_FILE, v.data);
  macrosData = v.data;
  res.json({ ok: true, ...macrosData });
});
app.post('/api/macros/reset', requireAuth, (_req, res) => {
  const d = getDefaultMacros();
  saveMacrosAtomic(MACROS_FILE, d);
  macrosData = d;
  res.json({ ok: true, ...macrosData });
});
app.get('/api/active-app', requireAuth, async (_req, res) => res.json({ ok: true, ...(await systemMonitor.detectActiveApp()) }));

app.get('/api/files/roots', requireAuth, (_req, res) => {
  res.json({ ok: true, maxUploadMb: Math.round(MAX_UPLOAD_BYTES / (1024 * 1024)), roots: FILE_ROOTS.map(({ id, label, writable, deletable }) => ({ id, label, writable, deletable })) });
});
app.get('/api/files/list', requireAuth, async (req, res) => {
  const r = await listDirectory(FILE_ROOTS, String(req.query.root || 'inbox'), String(req.query.path || ''));
  res.status(r.ok ? 200 : (r.status || 400)).json(r);
});
app.post('/api/files/upload', requireAuth, async (req, res) => {
  const r = await handleStreamingUpload(req, FILE_ROOTS, MAX_UPLOAD_BYTES);
  res.status(r.ok ? 200 : (r.status || 400)).json(r);
});
app.post('/api/files/ticket', requireAuth, async (req, res) => {
  const resolved = await resolveSafePath(FILE_ROOTS, String(req.body?.root || 'inbox'), String(req.body?.path || ''));
  if (!resolved.ok) { res.status(resolved.status || 400).json({ ok: false, error: resolved.error }); return; }
  const ticket = downloadTickets.issue({ realTarget: resolved.realTarget, inline: Boolean(req.body?.inline) });
  res.json({ ok: true, ticket, expiresInMs: 30_000 });
});
app.get('/api/files/download', async (req, res) => {
  const t = typeof req.query.ticket === 'string' ? req.query.ticket : '';
  const inline = req.query.inline === '1';
  if (t) {
    const entry = downloadTickets.consume(t);
    if (!entry) { res.status(401).json({ ok: false, error: 'Invalid or expired ticket' }); return; }
    await sendFileWithRange(req, res, entry.realTarget, inline || entry.inline);
    return;
  }
  if (!safeTokenEquals(req.get('x-remote-token') || '')) { res.status(401).json({ ok: false, error: 'Unauthorized' }); return; }
  const resolved = await resolveSafePath(FILE_ROOTS, String(req.query.root || 'inbox'), String(req.query.path || ''));
  if (!resolved.ok) { res.status(resolved.status || 400).json({ ok: false, error: resolved.error }); return; }
  await sendFileWithRange(req, res, resolved.realTarget, inline);
});
app.delete('/api/files', requireAuth, async (req, res) => {
  const resolved = await resolveSafePath(FILE_ROOTS, String(req.query.root || 'inbox'), String(req.query.path || ''));
  if (!resolved.ok || !resolved.root.deletable || resolved.realTarget === resolved.realRoot) { res.status(403).json({ ok: false, error: 'Forbidden' }); return; }
  const st = await fsp.stat(resolved.realTarget);
  if (st.isDirectory()) await fsp.rmdir(resolved.realTarget);
  else await fsp.unlink(resolved.realTarget);
  res.json({ ok: true });
});
app.post('/api/files/reveal', requireAuth, async (req, res) => {
  const resolved = await resolveSafePath(FILE_ROOTS, String(req.body?.root || 'inbox'), String(req.body?.path || ''));
  if (!resolved.ok) { res.status(resolved.status || 400).json({ ok: false, error: resolved.error }); return; }
  execFile('explorer.exe', [`/select,${resolved.realTarget}`], () => res.json({ ok: true }));
});
app.post('/api/files/copy-path', requireAuth, async (req, res) => {
  const resolved = await resolveSafePath(FILE_ROOTS, String(req.body?.root || 'inbox'), String(req.body?.path || ''));
  if (!resolved.ok) { res.status(resolved.status || 400).json({ ok: false, error: resolved.error }); return; }
  await writeSystemClipboard(resolved.realTarget);
  res.json({ ok: true, path: resolved.realTarget });
});

app.get('/api/system/health', requireAuth, async (_req, res) => res.json({ ok: true, ...(await systemMonitor.getSnapshot()) }));
app.get('/api/system/apps', requireAuth, async (_req, res) => res.json({ ok: true, apps: await systemMonitor.listRunningApps() }));
app.post('/api/system/apps/switch', requireAuth, async (req, res) => {
  const r = await systemMonitor.switchToApp(req.body?.bundleId);
  res.status(r.ok ? 200 : (r.status || 400)).json(r);
});
app.post('/api/system/apps/quit', requireAuth, async (req, res) => {
  const r = await systemMonitor.quitApp({ bundleId: req.body?.bundleId, pid: req.body?.pid, force: Boolean(req.body?.force) });
  res.status(r.ok ? 200 : (r.status || 400)).json(r);
});

// Stream relay (`win-stream.exe` -> `/ws-stream`) with ack conflation.
const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });
const streamWss = new WebSocketServer({ noServer: true, perMessageDeflate: false });

const streamState = { proc: null, configKey: '', meta: null, rxChunks: [], rxOffset: 0, rxTotal: 0 };

function trySendLatestFrame(ws) {
  const st = streamSubState.get(ws);
  if (!st || ws.readyState !== WebSocket.OPEN || !st.latestFrame) return;
  if (st.awaitingAck && Date.now() - st.ackSince < STREAM_ACK_TIMEOUT_MS) return;
  if (ws.bufferedAmount > STREAM_BACKPRESSURE_LIMIT) return;
  const buf = st.latestFrame;
  st.latestFrame = null;
  st.awaitingAck = true;
  st.ackSince = Date.now();
  ws.send(buf, { binary: true });
}

function parseStreamChunk(chunk) {
  streamState.rxChunks.push(chunk);
  streamState.rxTotal += chunk.length;
  const combined = Buffer.concat(streamState.rxChunks);
  let off = 0;
  while (combined.length - off >= 8) {
    if (combined.readUInt32BE(off) !== STREAM_MAGIC) { off += 1; continue; }
    const len = combined.readUInt32BE(off + 4);
    if (len === 0 || len > 16 * 1024 * 1024) { off += 8; continue; }
    if (combined.length - off < 8 + len) break;
    const frame = combined.subarray(off + 8, off + 8 + len);
    off += 8 + len;
    for (const ws of streamSubscribers) {
      const st = streamSubState.get(ws);
      if (st) { st.latestFrame = frame; trySendLatestFrame(ws); }
    }
  }
  streamState.rxChunks = off < combined.length ? [combined.subarray(off)] : [];
  streamState.rxTotal = streamState.rxChunks[0]?.length || 0;
}

function stopStreamHelper() {
  const p = streamState.proc;
  streamState.proc = null;
  streamState.configKey = '';
  streamState.rxChunks = [];
  streamState.rxTotal = 0;
  if (p) { try { p.stdin?.end(); p.kill(); } catch {} }
}

function startStreamHelper(opts = {}) {
  if (!existsSync(STREAM_HELPER_PATH)) {
    for (const ws of streamSubscribers) {
      ws.send(JSON.stringify({ op: 'fallback', code: 'STREAM_UNAVAILABLE', message: 'win-stream.exe not compiled.' }));
    }
    return;
  }
  const maxW = opts.maxW === 1920 ? 1920 : 1280;
  const fps = Math.max(1, Math.min(30, Math.round(Number(opts.fps) || 15)));
  const quality = Math.max(0.2, Math.min(0.95, Number(opts.quality) || 0.62));
  const displayId = Number(opts.displayId) > 0 ? String(Math.floor(Number(opts.displayId))) : '1';
  const key = `${displayId}|${maxW}|${fps}|${quality}`;
  if (streamState.proc && streamState.configKey === key) return;
  stopStreamHelper();
  const p = spawn(STREAM_HELPER_PATH, ['--display', displayId, '--max-w', String(maxW), '--fps', String(fps), '--quality', quality.toFixed(2)], { stdio: ['pipe', 'pipe', 'pipe'] });
  streamState.proc = p;
  streamState.configKey = key;
  p.stdout.on('data', (c) => { if (streamState.proc === p) parseStreamChunk(c); });
  p.on('exit', () => { if (streamState.proc === p) { streamState.proc = null; streamState.configKey = ''; } });
}

function handleVolume(msg) {
  if (msg.mute || msg.action === 'mute') { sendHelper({ cmd: 'key', key: 'volumemute', mods: [] }); return; }
  const delta = Number(msg.delta || 0);
  const steps = Math.max(0, Math.min(10, Math.round(Math.abs(delta) / 2)));
  const key = delta >= 0 ? 'volumeup' : 'volumedown';
  for (let i = 0; i < Math.max(1, steps); i += 1) sendHelper({ cmd: 'key', key, mods: [] });
}
function handleMedia(msg) {
  const map = { playpause: 'mediaplaypause', next: 'medianext', prev: 'mediaprev' };
  if (map[msg.action]) sendHelper({ cmd: 'key', key: map[msg.action], mods: [] });
}

function isAllowedHostOrOrigin(req) {
  const h = String(req.headers.host || '').split(':')[0].toLowerCase();
  const okHost = (x) => x === 'localhost' || x === '127.0.0.1' || x === '::1' || x.endsWith('.local') || x.endsWith('.ts.net') || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x);
  if (h && !okHost(h)) return false;
  if (req.headers.origin) {
    try { return okHost(new URL(req.headers.origin).hostname.toLowerCase()); } catch { return false; }
  }
  return true;
}

server.on('upgrade', (req, socket, head) => {
  if (!isAllowedHostOrOrigin(req)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  if (url.pathname !== '/ws' && url.pathname !== '/ws-stream') { socket.destroy(); return; }
  const token = url.searchParams.get('token') || req.headers['x-remote-token'] || '';
  if (!safeTokenEquals(String(token))) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return; }
  socket.setNoDelay?.(true);
  const target = url.pathname === '/ws-stream' ? streamWss : wss;
  target.handleUpgrade(req, socket, head, (ws) => target.emit('connection', ws, req));
});

streamWss.on('connection', (ws) => {
  ws.isAlive = true;
  const st = { awaitingAck: false, ackSince: 0, latestFrame: null };
  streamSubState.set(ws, st);
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.op === 'ack') { st.awaitingAck = false; trySendLatestFrame(ws); }
      else if (msg.op === 'start') { streamSubscribers.add(ws); startStreamHelper(msg); }
      else if (msg.op === 'stop') { streamSubscribers.delete(ws); if (!streamSubscribers.size) stopStreamHelper(); }
    } catch {}
  });
  ws.on('close', () => { streamSubState.delete(ws); streamSubscribers.delete(ws); if (!streamSubscribers.size) stopStreamHelper(); });
});

wss.on('connection', (ws) => {
  activeSockets.add(ws);
  ws.isAlive = true;
  startActiveAppPolling();
  clipboardHistory.startWatching();
  systemMonitor.startPolling();

  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString('utf8'));
      const op = msg.op || msg.cmd || msg.type;
      if (op === 'ping') ws.send(JSON.stringify({ op: 'pong', ts: Date.now() }));
      else if (op === 'status') { sendHelper({ cmd: 'status' }); ws.send(JSON.stringify({ op: 'status', accessibility: true, displayCount: helperState.displayCount, helperRunning: helperState.running })); }
      else if (op === 'move' || op === 'tapAbs' || op === 'click' || op === 'down' || op === 'up' || op === 'scroll' || op === 'key' || op === 'type' || op === 'releaseAll') sendHelper({ ...msg, cmd: op });
      else if (op === 'gesture') sendHelper({ cmd: msg.action || msg.name });
      else if (op === 'volume') handleVolume(msg);
      else if (op === 'media') handleMedia(msg);
      else if (op === 'lock') sendHelper({ cmd: 'lock' });
      else if (op === 'sleep') execFile('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], () => {});
      else if (op === 'open') {
        const appTarget = ALLOWED_APPS.get(String(msg.app || '').toLowerCase());
        if (appTarget) execFile('cmd.exe', ['/c', 'start', '', appTarget], () => {});
      } else if (op === 'runMacro') {
        let steps = null;
        if (typeof msg.id === 'string' && !Array.isArray(msg.steps)) {
          for (const d of macrosData.decks) {
            const m = d.macros.find((x) => x.id === msg.id);
            if (m) { steps = m.steps; break; }
          }
        } else if (Array.isArray(msg.steps)) {
          steps = msg.steps;
        }
        if (steps) {
          (async () => {
            for (const rawStep of steps) {
              const check = validateStep(rawStep, ALLOWED_APPS);
              if (!check.ok) continue;
              const s = check.step;
              if (s.type === 'key') sendHelper({ cmd: 'key', key: s.key, mods: s.mods });
              else if (s.type === 'type') sendHelper({ cmd: 'type', text: s.text });
              else if (s.type === 'paste') {
                await writeSystemClipboard(s.text);
                sendHelper({ cmd: 'key', key: 'v', mods: ['ctrl'] });
                if (s.submitEnter) sendHelper({ cmd: 'key', key: 'enter', mods: [] });
              } else if (s.type === 'open') {
                const target = ALLOWED_APPS.get(s.app);
                if (target) execFile('cmd.exe', ['/c', 'start', '', target], () => {});
              } else if (s.type === 'url') {
                execFile('cmd.exe', ['/c', 'start', '', s.url], () => {});
              } else if (s.type === 'volume') handleVolume(s);
              else if (s.type === 'media') handleMedia(s);
              else if (s.type === 'gesture') sendHelper({ cmd: s.name });
              else if (s.type === 'sys') {
                if (s.action === 'lock') sendHelper({ cmd: 'lock' });
                else if (s.action === 'sleep') execFile('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], () => {});
              } else if (s.type === 'delay') {
                await new Promise((r) => setTimeout(r, s.ms));
              }
            }
          })();
        }
      }
    } catch {}
  });
  ws.on('close', () => {
    activeSockets.delete(ws);
    if (!activeSockets.size) {
      stopActiveAppPolling();
      clipboardHistory.stopWatching();
      systemMonitor.stopPolling();
      sendHelper({ cmd: 'releaseAll' });
    }
  });
});

function shutdown() {
  stopActiveAppPolling();
  clipboardHistory.stopWatching();
  systemMonitor.stopPolling();
  stopStreamHelper();
  stopHelper();
  try { unlinkSync(SCREEN_TMP_FILE); } catch {}
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

startHelper();
server.listen(PORT, HOST, () => {
  const ip = getLanIp();
  const url = `http://${ip}:${PORT}/?token=${PAIRING_TOKEN}`;
  console.log('\n=== WinRemote ===');
  console.log(`Listening:  http://${HOST}:${PORT}`);
  console.log(`Token:      ${PAIRING_TOKEN}`);
  console.log(`Pair URL:   ${url}\n`);
  qrcode.generate(url, { small: true });
  console.log('');
});
