import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';

export const ALLOWED_MODS = new Set(['cmd', 'ctrl', 'opt', 'shift', 'win', 'alt']);
export const ALLOWED_GESTURES = new Set(['mission', 'expose', 'spaceLeft', 'spaceRight']);
export const ALLOWED_MEDIA = new Set(['playpause', 'next', 'prev']);
export const ALLOWED_SYS = new Set(['sleep', 'lock']);

export const ALLOWED_KEYS = new Set([
  'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm',
  'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z',
  '0', '1', '2', '3', '4', '5', '6', '7', '8', '9',
  'minus', '-', 'equal', '=', 'leftbracket', '[', 'rightbracket', ']',
  'backslash', '\\', 'semicolon', ';', 'quote', "'", 'grave', '`',
  'comma', ',', 'period', '.', 'slash', '/',
  'enter', 'return', 'tab', 'space', ' ', 'backspace',
  'delete', 'forwarddelete', 'esc', 'escape', 'capslock',
  'left', 'arrowleft', 'right', 'arrowright', 'up', 'arrowup', 'down', 'arrowdown',
  'home', 'end', 'pageup', 'pagedown',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
]);

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;

export function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048 || trimmed.startsWith('-')) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function validateStep(step, allowedAppsMap) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) return { ok: false, error: 'Each step must be an object.' };
  const { type } = step;
  switch (type) {
    case 'key': {
      if (typeof step.key !== 'string') return { ok: false, error: 'key step requires string "key".' };
      const k = step.key.toLowerCase();
      if (!ALLOWED_KEYS.has(k)) return { ok: false, error: `Unsupported key: ${step.key}` };
      const mods = [];
      for (const m of (Array.isArray(step.mods) ? step.mods : [])) {
        const nm = String(m).toLowerCase();
        if (!ALLOWED_MODS.has(nm)) return { ok: false, error: `Invalid modifier: ${m}` };
        if (!mods.includes(nm)) mods.push(nm);
      }
      return { ok: true, step: { type: 'key', key: k, mods } };
    }
    case 'type':
      if (typeof step.text !== 'string' || !step.text.length || step.text.length > 1000) return { ok: false, error: 'type step requires text (1-1000 chars).' };
      return { ok: true, step: { type: 'type', text: step.text } };
    case 'paste':
      if (typeof step.text !== 'string' || !step.text.length || step.text.length > 10000) return { ok: false, error: 'paste step requires text (1-10000 chars).' };
      return { ok: true, step: { type: 'paste', text: step.text, submitEnter: Boolean(step.submitEnter) } };
    case 'open': {
      const appKey = String(step.app || '').trim().toLowerCase();
      if (!allowedAppsMap.has(appKey)) return { ok: false, error: `App not in allowlist: ${step.app || ''}` };
      return { ok: true, step: { type: 'open', app: appKey } };
    }
    case 'url':
      if (!isSafeHttpUrl(step.url)) return { ok: false, error: 'url step requires a valid http:// or https:// URL.' };
      return { ok: true, step: { type: 'url', url: step.url.trim() } };
    case 'volume':
      if (step.mute === true) return { ok: true, step: { type: 'volume', mute: true } };
      if (!Number.isFinite(Number(step.delta)) || Number(step.delta) === 0 || Math.abs(Number(step.delta)) > 25) {
        return { ok: false, error: 'volume step requires mute:true or delta between -25 and 25.' };
      }
      return { ok: true, step: { type: 'volume', delta: Math.round(Number(step.delta)) } };
    case 'media': {
      const action = String(step.action || '').toLowerCase();
      if (!ALLOWED_MEDIA.has(action)) return { ok: false, error: `Invalid media action: ${step.action || ''}` };
      return { ok: true, step: { type: 'media', action } };
    }
    case 'gesture': {
      const name = String(step.name || '');
      if (!ALLOWED_GESTURES.has(name)) return { ok: false, error: `Invalid gesture name: ${name}` };
      return { ok: true, step: { type: 'gesture', name } };
    }
    case 'sys': {
      const action = String(step.action || '').toLowerCase();
      if (!ALLOWED_SYS.has(action)) return { ok: false, error: `Invalid sys action: ${step.action || ''}` };
      return { ok: true, step: { type: 'sys', action } };
    }
    case 'delay': {
      const ms = Number(step.ms);
      if (!Number.isInteger(ms) || ms < 50 || ms > 5000) return { ok: false, error: 'delay step requires integer ms between 50 and 5000.' };
      return { ok: true, step: { type: 'delay', ms } };
    }
    default:
      return { ok: false, error: `Unsupported step type: ${String(type)}` };
  }
}

export function validateMacrosPayload(payload, allowedAppsMap) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, error: 'Payload must be an object.' };
  const autoSwitch = typeof payload.autoSwitch === 'boolean' ? payload.autoSwitch : true;
  if (!Array.isArray(payload.decks) || payload.decks.length === 0 || payload.decks.length > 20) return { ok: false, error: 'decks must be an array (1-20).' };

  const decks = [];
  const seenDeckIds = new Set();
  const seenMacroIds = new Set();

  for (const d of payload.decks) {
    const id = String(d?.id || '').trim();
    const name = String(d?.name || '').trim();
    if (!id || id.length > 64 || seenDeckIds.has(id)) return { ok: false, error: `Invalid or duplicate deck id: ${id}` };
    if (!name || name.length > 40) return { ok: false, error: `Deck "${id}" requires a name (1-40 chars).` };
    seenDeckIds.add(id);
    const match = (Array.isArray(d.match) ? d.match : []).map((m) => String(m || '').trim().toLowerCase()).filter((m) => m && m.length <= 128).slice(0, 20);
    if (!Array.isArray(d.macros) || d.macros.length > 60) return { ok: false, error: `Deck "${name}" macros must be an array (max 60).` };

    const macros = [];
    for (const m of d.macros) {
      const mid = String(m?.id || '').trim();
      const label = String(m?.label || '').trim();
      if (!mid || mid.length > 64 || seenMacroIds.has(mid)) return { ok: false, error: `Invalid or duplicate macro id: ${mid}` };
      if (!label || label.length > 36) return { ok: false, error: `Macro "${mid}" requires a label (1-36 chars).` };
      seenMacroIds.add(mid);
      if (!Array.isArray(m.steps) || m.steps.length === 0 || m.steps.length > 20) return { ok: false, error: `Macro "${label}" requires 1-20 steps.` };
      const steps = [];
      for (const s of m.steps) {
        const res = validateStep(s, allowedAppsMap);
        if (!res.ok) return { ok: false, error: `Macro "${label}": ${res.error}` };
        steps.push(res.step);
      }
      macros.push({
        id: mid,
        label,
        icon: String(m.icon || '').trim().slice(0, 8),
        color: typeof m.color === 'string' && COLOR_RE.test(m.color) ? m.color : '#6366f1',
        confirm: Boolean(m.confirm),
        steps,
      });
    }
    decks.push({ id, name, match, macros });
  }
  return { ok: true, data: { autoSwitch, decks } };
}

export function getDefaultMacros() {
  return {
    autoSwitch: true,
    decks: [
      {
        id: 'general',
        name: 'General',
        match: [],
        macros: [
          { id: 'gen-taskview', label: 'Task View', icon: '🪟', color: '#6366f1', confirm: false, steps: [{ type: 'gesture', name: 'mission' }] },
          { id: 'gen-desktop', label: 'Desktop', icon: '🖥', color: '#3b82f6', confirm: false, steps: [{ type: 'gesture', name: 'expose' }] },
          { id: 'gen-desk-l', label: 'Desk ←', icon: '◀', color: '#475569', confirm: false, steps: [{ type: 'gesture', name: 'spaceLeft' }] },
          { id: 'gen-desk-r', label: 'Desk →', icon: '▶', color: '#475569', confirm: false, steps: [{ type: 'gesture', name: 'spaceRight' }] },
          { id: 'gen-snip', label: 'Snip', icon: '📸', color: '#0ea5e9', confirm: false, steps: [{ type: 'key', key: 's', mods: ['win', 'shift'] }] },
          { id: 'gen-taskmgr', label: 'Task Mgr', icon: '📊', color: '#8b5cf6', confirm: false, steps: [{ type: 'key', key: 'esc', mods: ['ctrl', 'shift'] }] },
          { id: 'gen-vol-d', label: 'Vol −', icon: '🔉', color: '#334155', confirm: false, steps: [{ type: 'volume', delta: -6 }] },
          { id: 'gen-mute', label: 'Mute', icon: '🔇', color: '#64748b', confirm: false, steps: [{ type: 'volume', mute: true }] },
          { id: 'gen-vol-u', label: 'Vol +', icon: '🔊', color: '#334155', confirm: false, steps: [{ type: 'volume', delta: 6 }] },
          { id: 'gen-lock', label: 'Lock PC', icon: '🔒', color: '#ef4444', confirm: true, steps: [{ type: 'sys', action: 'lock' }] },
          { id: 'gen-sleep', label: 'Sleep PC', icon: '💤', color: '#dc2626', confirm: true, steps: [{ type: 'sys', action: 'sleep' }] },
        ],
      },
      {
        id: 'browser',
        name: 'Browser',
        match: ['chrome', 'msedge', 'edge', 'firefox', 'brave'],
        macros: [
          { id: 'br-new', label: 'New Tab', icon: '➕', color: '#10b981', confirm: false, steps: [{ type: 'key', key: 't', mods: ['ctrl'] }] },
          { id: 'br-close', label: 'Close Tab', icon: '✕', color: '#ef4444', confirm: false, steps: [{ type: 'key', key: 'w', mods: ['ctrl'] }] },
          { id: 'br-reload', label: 'Reload', icon: '↻', color: '#3b82f6', confirm: false, steps: [{ type: 'key', key: 'r', mods: ['ctrl'] }] },
          { id: 'br-url', label: 'Address', icon: '🔗', color: '#6366f1', confirm: false, steps: [{ type: 'key', key: 'l', mods: ['ctrl'] }] },
          { id: 'br-find', label: 'Find', icon: '🔎', color: '#8b5cf6', confirm: false, steps: [{ type: 'key', key: 'f', mods: ['ctrl'] }] },
          { id: 'br-copy', label: 'Copy', icon: '📋', color: '#0ea5e9', confirm: false, steps: [{ type: 'key', key: 'c', mods: ['ctrl'] }] },
          { id: 'br-paste', label: 'Paste', icon: '📥', color: '#0ea5e9', confirm: false, steps: [{ type: 'key', key: 'v', mods: ['ctrl'] }] },
          { id: 'br-undo', label: 'Undo', icon: '↩', color: '#f59e0b', confirm: false, steps: [{ type: 'key', key: 'z', mods: ['ctrl'] }] },
        ],
      },
      {
        id: 'vscode',
        name: 'VS Code',
        match: ['code', 'visual studio code'],
        macros: [
          { id: 'vs-save', label: 'Save', icon: '💾', color: '#10b981', confirm: false, steps: [{ type: 'key', key: 's', mods: ['ctrl'] }] },
          { id: 'vs-open', label: 'Quick Open', icon: '📄', color: '#3b82f6', confirm: false, steps: [{ type: 'key', key: 'p', mods: ['ctrl'] }] },
          { id: 'vs-pal', label: 'Palette', icon: '⌘', color: '#6366f1', confirm: false, steps: [{ type: 'key', key: 'p', mods: ['ctrl', 'shift'] }] },
          { id: 'vs-find', label: 'Find', icon: '🔎', color: '#8b5cf6', confirm: false, steps: [{ type: 'key', key: 'f', mods: ['ctrl'] }] },
          { id: 'vs-comment', label: 'Comment', icon: '//', color: '#475569', confirm: false, steps: [{ type: 'key', key: '/', mods: ['ctrl'] }] },
          { id: 'vs-undo', label: 'Undo', icon: '↩', color: '#f59e0b', confirm: false, steps: [{ type: 'key', key: 'z', mods: ['ctrl'] }] },
        ],
      },
      {
        id: 'media',
        name: 'Media',
        match: ['spotify', 'vlc', 'music'],
        macros: [
          { id: 'med-prev', label: 'Prev', icon: '⏮', color: '#475569', confirm: false, steps: [{ type: 'media', action: 'prev' }] },
          { id: 'med-play', label: 'Play / Pause', icon: '⏯', color: '#10b981', confirm: false, steps: [{ type: 'media', action: 'playpause' }] },
          { id: 'med-next', label: 'Next', icon: '⏭', color: '#475569', confirm: false, steps: [{ type: 'media', action: 'next' }] },
          { id: 'med-vd', label: 'Vol −', icon: '🔉', color: '#334155', confirm: false, steps: [{ type: 'volume', delta: -6 }] },
          { id: 'med-mute', label: 'Mute', icon: '🔇', color: '#64748b', confirm: false, steps: [{ type: 'volume', mute: true }] },
          { id: 'med-vu', label: 'Vol +', icon: '🔊', color: '#334155', confirm: false, steps: [{ type: 'volume', delta: 6 }] },
        ],
      },
    ],
  };
}

export function loadMacros(macrosPath, allowedAppsMap) {
  if (existsSync(macrosPath)) {
    try {
      const parsed = JSON.parse(readFileSync(macrosPath, 'utf8'));
      const validated = validateMacrosPayload(parsed, allowedAppsMap);
      if (validated.ok) return validated.data;
    } catch {}
  }
  const defaults = getDefaultMacros();
  saveMacrosAtomic(macrosPath, defaults);
  return defaults;
}

export function saveMacrosAtomic(macrosPath, data) {
  const tmp = `${macrosPath}.tmp.${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmp, macrosPath);
}
