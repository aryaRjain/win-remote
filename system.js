import { execFile } from 'node:child_process';
import { statfsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROTECTED_NAMES = new Set([
  'explorer',
  'dwm',
  'csrss',
  'winlogon',
  'lsass',
  'services',
  'system',
  'smss',
]);

function execPs(script, timeout = 3500) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(err);
        resolve(String(stdout || '').trim());
      }
    );
  });
}

function isTailscaleIp(ip) {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

function cpuTotals() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  return { idle, total };
}

export class SystemMonitor {
  constructor({ onHealth = () => {} } = {}) {
    this.onHealth = onHealth;
    this.prevCpu = cpuTotals();
    this.cachedBattery = { present: false, percent: null, state: 'ac', timeRemaining: null, lowPowerMode: false };
    this.batteryAt = 0;
    this.cachedDisk = null;
    this.diskAt = 0;
    this.cachedVolume = { level: null, muted: false };
    this.timer = null;
    this.polling = false;
  }

  async readBattery() {
    const now = Date.now();
    if (now - this.batteryAt < 15_000) return this.cachedBattery;
    this.batteryAt = now;
    try {
      const out = await execPs(
        '$b = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1; if ($b) { @{pct=$b.EstimatedChargeRemaining; status=$b.BatteryStatus; mins=$b.EstimatedRunTime} | ConvertTo-Json -Compress } else { "NONE" }'
      );
      if (!out || out === 'NONE') {
        this.cachedBattery = { present: false, percent: null, state: 'ac', timeRemaining: null, lowPowerMode: false };
        return this.cachedBattery;
      }
      const parsed = JSON.parse(out);
      const state = parsed.status === 2 ? 'charging' : (parsed.pct >= 99 ? 'charged' : 'discharging');
      const mins = Number(parsed.mins);
      const timeRemaining = mins > 0 && mins < 10000 ? `${Math.floor(mins / 60)}:${String(mins % 60).padStart(2, '0')}` : null;
      this.cachedBattery = {
        present: true,
        percent: Math.max(0, Math.min(100, Number(parsed.pct) || 0)),
        state,
        timeRemaining,
        lowPowerMode: false,
      };
    } catch {
      // Keep last cached state.
    }
    return this.cachedBattery;
  }

  async readCpuPercent() {
    let prev = this.prevCpu;
    let cur = cpuTotals();
    if (cur.total - prev.total < 50) {
      await new Promise((r) => setTimeout(r, 150));
      prev = cur;
      cur = cpuTotals();
    }
    this.prevCpu = cur;
    const td = cur.total - prev.total;
    const id = cur.idle - prev.idle;
    const pct = td > 0 ? Math.max(0, Math.min(100, Math.round(((td - id) / td) * 100))) : 0;
    return { percent: pct, cores: os.cpus().length, load: [0, 0, 0] };
  }

  readMemory() {
    const totalBytes = os.totalmem();
    const freeBytes = os.freemem();
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    return {
      totalBytes,
      usedBytes,
      availableBytes: freeBytes,
      usedPercent: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0,
      pageSize: null,
      pressure: usedBytes / totalBytes > 0.9 ? 'critical' : (usedBytes / totalBytes > 0.78 ? 'warn' : 'normal'),
    };
  }

  readStorage() {
    const now = Date.now();
    if (this.cachedDisk && now - this.diskAt < 25_000) return this.cachedDisk;
    try {
      const root = path.parse(process.cwd()).root || 'C:\\';
      const st = statfsSync(root);
      const totalBytes = st.blocks * st.bsize;
      const freeBytes = st.bavail * st.bsize;
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      this.cachedDisk = {
        totalBytes,
        usedBytes,
        freeBytes,
        usedPercent: totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0,
      };
      this.diskAt = now;
    } catch {
      this.cachedDisk = this.cachedDisk || { totalBytes: 0, usedBytes: 0, freeBytes: 0, usedPercent: 0 };
    }
    return this.cachedDisk;
  }

  readNetwork() {
    let localIp = null;
    let tailscaleIp = null;
    const nets = os.networkInterfaces();
    for (const [name, list] of Object.entries(nets)) {
      for (const n of list || []) {
        if (n.family !== 'IPv4' || n.internal) continue;
        if (isTailscaleIp(n.address)) tailscaleIp = n.address;
        else if (!localIp) localIp = n.address;
        void name;
      }
    }
    return {
      iface: null,
      kind: localIp ? 'wifi' : (tailscaleIp ? 'ethernet' : 'offline'),
      localIp,
      tailscaleIp,
      ssid: null,
    };
  }

  invalidateVolume() {}

  async getSnapshot() {
    const [battery, cpu] = await Promise.all([this.readBattery(), this.readCpuPercent()]);
    return {
      hostname: os.hostname(),
      arch: os.arch(),
      macosVersion: `Windows ${os.release()}`,
      uptime: Math.floor(process.uptime()),
      osUptime: Math.floor(os.uptime()),
      battery,
      cpu,
      memory: this.readMemory(),
      storage: this.readStorage(),
      network: this.readNetwork(),
      volume: this.cachedVolume,
      ts: Date.now(),
    };
  }

  async pollOnce() {
    if (this.polling) return;
    this.polling = true;
    try {
      this.onHealth(await this.getSnapshot());
    } finally {
      this.polling = false;
    }
  }

  startPolling() {
    if (this.timer) return;
    this.pollOnce();
    this.timer = setInterval(() => this.pollOnce(), 4000);
  }

  stopPolling() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async listRunningApps() {
    try {
      const out = await execPs(
        'Get-Process | Where-Object { $_.MainWindowTitle -ne "" } | Select-Object Id, ProcessName, MainWindowTitle | ConvertTo-Json -Compress'
      );
      if (!out) return [];
      const raw = JSON.parse(out);
      const list = Array.isArray(raw) ? raw : [raw];
      return list.map((p) => {
        const procName = String(p.ProcessName || '');
        const pid = Number(p.Id);
        const isProtected = PROTECTED_NAMES.has(procName.toLowerCase()) || pid === process.pid || pid === process.ppid;
        return {
          name: String(p.MainWindowTitle || procName),
          bundleId: procName,
          pid,
          isFront: false,
          protected: isProtected,
          isHostApp: pid === process.pid || pid === process.ppid,
          canQuit: !isProtected,
        };
      });
    } catch {
      return [];
    }
  }

  async detectActiveApp() {
    try {
      const out = await execPs(
        'Add-Type -TypeDefinition "using System; using System.Runtime.InteropServices; public class Fg { [DllImport(\\"user32.dll\\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\\"user32.dll\\")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p); }"; $p=0; $h=[Fg]::GetForegroundWindow(); [void][Fg]::GetWindowThreadProcessId($h,[ref]$p); $pr=Get-Process -Id $p -ErrorAction SilentlyContinue; if($pr){$pr.ProcessName}'
      );
      return { name: out || null, bundleId: out || null };
    } catch {
      return { name: null, bundleId: null };
    }
  }

  async switchToApp(bundleId) {
    const apps = await this.listRunningApps();
    const match = apps.find((a) => a.bundleId.toLowerCase() === String(bundleId || '').toLowerCase());
    if (!match) return { ok: false, status: 404, error: 'App is not currently running.' };
    try {
      await execPs(`$ws = New-Object -ComObject WScript.Shell; [void]$ws.AppActivate(${match.pid})`);
      return { ok: true, app: { name: match.name, bundleId: match.bundleId } };
    } catch (err) {
      return { ok: false, status: 500, error: err.message };
    }
  }

  async quitApp({ bundleId, pid, force = false }) {
    const numericPid = Number(pid);
    if (!Number.isInteger(numericPid) || numericPid <= 4) return { ok: false, status: 400, error: 'Invalid pid.' };
    const apps = await this.listRunningApps();
    const match = apps.find((a) => a.pid === numericPid && a.bundleId.toLowerCase() === String(bundleId || '').toLowerCase());
    if (!match) return { ok: false, status: 400, error: 'App PID/name does not match a running window.' };
    if (match.protected) return { ok: false, status: 403, error: 'This app is protected.' };
    if (match.isHostApp && force) return { ok: false, status: 403, error: 'Cannot force-quit the host app.' };
    return new Promise((resolve) => {
      const args = force ? ['/PID', String(numericPid), '/F'] : ['/PID', String(numericPid)];
      execFile('taskkill', args, { timeout: 3000 }, (err) => {
        if (err) resolve({ ok: false, status: 500, error: `Failed to quit ${match.name}` });
        else resolve({ ok: true, forced: Boolean(force), name: match.name });
      });
    });
  }
}
