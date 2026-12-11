import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, posix, win32 } from 'node:path';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

export const ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
export const ALLOWED_STATUSES = new Set(['open', 'in_progress', 'blocked', 'deferred', 'closed']);
export const LABEL_RE = /^[a-z0-9][a-z0-9:._/-]{0,63}$/i;
export const MAX_BATCH_IDS = 50;

export function resolveBdBin(deps = {}) {
  const env = deps.env || process.env;
  if (env.BD_BIN) return env.BD_BIN;
  const fsExists = deps.existsSync || existsSync;
  const home = deps.homedir ? deps.homedir() : homedir();
  const isWin = (deps.platform || process.platform) === 'win32';
  const pathFn = isWin ? win32 : posix;
  let candidates;
  if (isWin) {
    // Windows 下 npm 全局安装生成的 bd.cmd 无法被 execFile 直接执行，优先定位原生 bd.exe
    const pathEntry = Object.entries(env).find(([key]) => key.toLowerCase() === 'path');
    const pathDirs = (pathEntry?.[1] || '')
      .split(deps.pathDelimiter || ';')
      .map((dir) => dir.trim())
      .filter(Boolean);
    candidates = [
      pathFn.join(home, '.local', 'bin', 'bd.exe'),
      pathFn.join(home, '.local', 'share', 'mise', 'shims', 'bd.exe'),
      pathFn.join(env.LOCALAPPDATA || pathFn.join(home, 'AppData', 'Local'), 'Programs', 'bd', 'bd.exe'),
      pathFn.join(env.APPDATA || pathFn.join(home, 'AppData', 'Roaming'), 'npm', 'node_modules', '@beads', 'bd', 'bin', 'bd.exe'),
      pathFn.join(env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node_modules', '@beads', 'bd', 'bin', 'bd.exe'),
      ...pathDirs.flatMap((dir) => [
        pathFn.join(dir, 'bd.exe'),
        pathFn.join(dir, 'node_modules', '@beads', 'bd', 'bin', 'bd.exe'),
      ]),
    ];
  } else {
    candidates = [
      pathFn.join(home, '.local', 'bin', 'bd'),
      pathFn.join(home, '.local', 'share', 'mise', 'shims', 'bd'),
      '/opt/homebrew/bin/bd',
      '/usr/local/bin/bd',
    ];
  }
  for (const p of candidates) {
    if (fsExists(p)) return p;
  }
  return 'bd';
}

export function buildExecEnv(deps = {}) {
  const baseEnv = deps.env || process.env;
  const home = deps.homedir ? deps.homedir() : homedir();
  const isWin = (deps.platform || process.platform) === 'win32';
  const sep = deps.pathDelimiter || (isWin ? ';' : ':');
  const pathFn = isWin ? win32 : posix;
  const extraDirs = [
    pathFn.join(home, '.local', 'bin'),
    pathFn.join(home, '.local', 'share', 'mise', 'shims'),
    ...(isWin ? [] : ['/opt/homebrew/bin', '/usr/local/bin']),
  ];
  const extraPath = extraDirs.join(sep);
  const env = { ...baseEnv };
  // Windows 环境变量常见 Path 大小写键，复用原键名避免出现 Path 与 PATH 双重定义
  const pathKey = isWin
    ? (Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH')
    : 'PATH';
  const currentPath = env[pathKey] || '';
  env[pathKey] = currentPath ? `${extraPath}${sep}${currentPath}` : extraPath;
  // Force the v1 JSON shape; a user-enabled v2 envelope would break parsing.
  env.BD_JSON_ENVELOPE = '0';
  return env;
}

function extractBalancedJson(text, start) {
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === open) {
      depth += 1;
    } else if (ch === close) {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return '';
}

export function parseJsonFromOutput(stdout) {
  const text = String(stdout || '');
  const idxArr = text.indexOf('[');
  const idxObj = text.indexOf('{');
  let start = -1;
  if (idxArr !== -1 && idxObj !== -1) start = Math.min(idxArr, idxObj);
  else start = Math.max(idxArr, idxObj);
  if (start === -1) {
    throw new Error('command did not emit JSON');
  }
  // `bd --json` may print `NOTE:` / `Showing ...` hints before or after the
  // payload, so slice out the first fully balanced JSON value.
  const balanced = extractBalancedJson(text, start);
  if (balanced) {
    try {
      return JSON.parse(balanced);
    } catch {
      // fall through to the legacy slice-and-parse below
    }
  }
  return JSON.parse(text.slice(start).trim());
}

const DOLT_SERVER_ENV_KEYS = [
  'BEADS_DOLT_SERVER_MODE',
  'BEADS_DOLT_SERVER_HOST',
  'BEADS_DOLT_SERVER_PORT',
  'BEADS_DOLT_SERVER_USER',
  'BEADS_DOLT_PASSWORD',
  'BEADS_DOLT_AUTO_START',
  'BEADS_DOLT_SHARED_SERVER',
  'BEADS_DOLT_PROXIED_SERVER',
  'BEADS_DOLT_SERVER_DATABASE',
  'BEADS_DOLT_SERVER_SOCKET',
  'BEADS_DOLT_SERVER_TLS',
];

/**
 * Read `<bdDir>/metadata.json` and return its `dolt_mode`, or null when the file
 * is missing/unparsable. Injected `deps.readFileSync` keeps the tests hermetic.
 */
function readBeadsDoltMode(bdDir, deps = {}) {
  if (!bdDir) return null;
  const readFile = deps.readFileSync || readFileSync;
  try {
    const raw = readFile(join(bdDir, 'metadata.json'), 'utf8');
    const meta = JSON.parse(String(raw));
    const mode = meta?.dolt_mode;
    return typeof mode === 'string' ? mode : null;
  } catch {
    return null;
  }
}

/**
 * A host-wide `BEADS_DOLT_SERVER_MODE=1` overrides `<bdDir>/metadata.json` and makes
 * embedded-Dolt projects fail with `database "<name>" not found on Dolt server`,
 * so drop the server variables for embedded (or any non-server) mode.
 */
export function applyDoltModeEnv(env, bdDir, deps = {}) {
  const mode = readBeadsDoltMode(bdDir, deps);
  if (!mode || mode.trim().toLowerCase() === 'server') return env;
  for (const key of DOLT_SERVER_ENV_KEYS) delete env[key];
  return env;
}

/**
 * Direct Beads CLI invocation.
 */
export async function execBd(bdArgs, projectCtx, deps = {}, timeout = 15000) {
  const bin = resolveBdBin(deps);
  const runExec = deps.execFile || execFileAsync;
  const env = buildExecEnv(deps);
  const fsExists = deps.existsSync || existsSync;
  if (projectCtx?.bdDir) {
    env.BEADS_DIR = projectCtx.bdDir;
    applyDoltModeEnv(env, projectCtx.bdDir, deps);
  }
  let cwd;
  if (projectCtx?.repo && fsExists(projectCtx.repo)) cwd = projectCtx.repo;
  else if (projectCtx?.bdDir) cwd = dirname(projectCtx.bdDir);
  try {
    return await runExec(bin, bdArgs, {
      cwd,
      env,
      timeout,
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch (err) {
    if (isEnoentError(err)) {
      const wrapped = new Error('未检测到 bd 命令（Beads CLI），请先安装 bd 并确保其在 PATH 中');
      wrapped.code = 'ENOENT';
      wrapped.cause = err;
      throw wrapped;
    }
    throw err;
  }
}

export function formatExecError(err) {
  const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : '';
  if (stderr) return stderr;
  return err?.message || String(err);
}

export function isEnoentError(err) {
  if (!err) return false;
  if (err.code === 'ENOENT') return true;
  return /spawn .* ENOENT|command not found|not found as a command|no such file or directory: .*|executable file not found/i.test(String(err.message || ''));
}

export function isNotFoundError(msg) {
  return /not found|no issue|no such|unknown task|does not exist|0 rows/i.test(String(msg || ''));
}

export function normalizeIdList(rawIds) {
  const list = Array.isArray(rawIds)
    ? rawIds
    : String(rawIds || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const id = String(raw || '').trim();
    if (!id || seen.has(id) || !ID_RE.test(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= MAX_BATCH_IDS) break;
  }
  return out;
}

function pickBead(parsed) {
  const bead = Array.isArray(parsed) ? parsed[0] : parsed;
  return bead && bead.id ? bead : null;
}

async function showBeadEphemeralViaBd(id, projectCtx, deps = {}) {
  try {
    const { stdout } = await execBd(['list', '--include-ephemeral', '--id', id, '--json'], projectCtx, deps);
    const parsed = parseJsonFromOutput(stdout);
    const list = Array.isArray(parsed) ? parsed : parsed?.issues || parsed?.beads || [];
    return list.find((b) => b?.id === id) || null;
  } catch {
    return null;
  }
}

async function showBeadViaBd(id, projectCtx, deps = {}) {
  let missing = false;
  try {
    const { stdout } = await execBd(['show', '--json', id], projectCtx, deps);
    const bead = pickBead(parseJsonFromOutput(stdout));
    if (bead) return bead;
    missing = true;
  } catch (err) {
    const msg = formatExecError(err);
    if (!isNotFoundError(msg)) throw new Error(msg);
    missing = true;
  }
  if (missing && deps.ephemeralFallback !== false) {
    return showBeadEphemeralViaBd(id, projectCtx, deps);
  }
  return null;
}

async function showBeadsBatchViaBd(ids, projectCtx, deps = {}) {
  const fetchOne = async (id) => {
    try {
      return await showBeadViaBd(id, projectCtx, deps);
    } catch {
      return null;
    }
  };
  if (ids.length === 1) {
    const bead = await fetchOne(ids[0]);
    return new Map(bead ? [[bead.id, bead]] : []);
  }
  try {
    const { stdout } = await execBd(['show', '--json', ...ids], projectCtx, deps);
    const parsed = parseJsonFromOutput(stdout);
    const list = (Array.isArray(parsed) ? parsed : [parsed]).filter((b) => b?.id);
    return new Map(list.map((b) => [b.id, b]));
  } catch (err) {
    const msg = formatExecError(err);
    // Older `bd show` only accepts a single id; fall back to per-id lookups.
    const perIdFallback = /requires exactly one bead id|exactly one bead|too many arguments|unexpected argument|unrecognized argument|usage:/i.test(msg);
    if (perIdFallback || isNotFoundError(msg)) {
      const beads = await mapLimit(ids, 6, fetchOne);
      return new Map(beads.filter(Boolean).map((b) => [b.id, b]));
    }
    throw new Error(msg);
  }
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let idx = 0;
  async function next() {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await worker(items[current], current);
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(runners);
  return results;
}

export function summarizeProject(ctx) {
  if (!ctx) return null;
  return {
    id: ctx.id,
    name: ctx.name,
    repo: ctx.repo || '',
    bdDir: ctx.bdDir || '',
    source: ctx.source || '',
  };
}

async function updateBeadStatus(id, { status, currentStatus, reason, force } = {}, projectCtx, deps = {}) {
  if (!ID_RE.test(id)) throw new Error('invalid bead id');
  if (!ALLOWED_STATUSES.has(status)) throw new Error(`unsupported status: ${status}`);

  const cleanReason = typeof reason === 'string' ? reason.trim() : '';
  let bdArgs;

  if (status === 'closed') {
    bdArgs = ['close', id];
    if (cleanReason) bdArgs.push('--reason', cleanReason);
    if (force) bdArgs.push('--force');
  } else if (status === 'open' && currentStatus === 'closed') {
    bdArgs = ['reopen', id];
    if (cleanReason) bdArgs.push('--reason', cleanReason);
  } else {
    bdArgs = ['update', id, '--status', status];
  }

  try {
    await execBd(bdArgs, projectCtx, deps);
    invalidateCaches(projectCtx);
  } catch (err) {
    throw new Error(formatExecError(err));
  }
}

async function appendBeadNote(id, text, projectCtx, deps = {}) {
  if (!ID_RE.test(id)) throw new Error('invalid bead id');
  const noteText = typeof text === 'string' ? text.trim() : '';
  if (!noteText) throw new Error('note text cannot be empty');
  if (noteText.length > 4000) throw new Error('note text exceeds 4000 characters');

  try {
    await execBd(['update', id, '--append-notes', noteText], projectCtx, deps);
    invalidateCaches(projectCtx);
  } catch (err) {
    throw new Error(formatExecError(err));
  }
}

async function updateBeadPriority(id, priority, projectCtx, deps = {}) {
  if (!ID_RE.test(id)) throw new Error('invalid bead id');
  const num = Number(priority);
  if (!Number.isInteger(num) || num < 0 || num > 4) {
    throw new Error('priority must be an integer between 0 and 4');
  }
  try {
    await execBd(['update', id, '--priority', String(num)], projectCtx, deps);
    invalidateCaches(projectCtx);
  } catch (err) {
    throw new Error(formatExecError(err));
  }
}

async function updateBeadLabel(id, { op, label } = {}, projectCtx, deps = {}) {
  if (!ID_RE.test(id)) throw new Error('invalid bead id');
  const cleanLabel = typeof label === 'string' ? label.trim() : '';
  if (!LABEL_RE.test(cleanLabel)) throw new Error('invalid label');
  if (op !== 'add' && op !== 'remove') throw new Error('op must be add or remove');

  const flag = op === 'add' ? '--add-label' : '--remove-label';
  try {
    await execBd(['update', id, flag, cleanLabel], projectCtx, deps);
    invalidateCaches(projectCtx);
  } catch (err) {
    throw new Error(formatExecError(err));
  }
}


export function invalidateCaches() {}

function contexts(primary, fallbacks) {
  const seen = new Set();
  return [primary, ...fallbacks].filter((ctx) => {
    if (!ctx || seen.has(ctx.bdDir)) return false;
    seen.add(ctx.bdDir);
    return true;
  });
}
export function compareNaturalIds(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  const pa = sa.split('.');
  const pb = sb.split('.');
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= pa.length) return -1;
    if (i >= pb.length) return 1;
    const xa = pa[i];
    const xb = pb[i];
    const na = /^\d+$/.test(xa) ? Number(xa) : NaN;
    const nb = /^\d+$/.test(xb) ? Number(xb) : NaN;
    if (!Number.isNaN(na) && !Number.isNaN(nb)) {
      if (na !== nb) return na - nb;
    } else if (xa !== xb) {
      return xa.localeCompare(xb);
    }
  }
  return 0;
}

export function computeEpicStats(children = [], epicStatus = '') {
  const stats = { total: 0, closed: 0, open: 0, in_progress: 0, blocked: 0, deferred: 0, pct: 0 };
  for (const child of Array.isArray(children) ? children : []) {
    stats.total += 1;
    const st = String(child?.status || '').toLowerCase();
    if (st === 'closed') stats.closed += 1;
    else if (st === 'in_progress') stats.in_progress += 1;
    else if (st === 'blocked') stats.blocked += 1;
    else if (st === 'deferred') stats.deferred += 1;
    else stats.open += 1;
  }
  stats.pct = stats.total > 0 ? Math.round((stats.closed / stats.total) * 100) : (epicStatus === 'closed' ? 100 : 0);
  return stats;
}

export function extractParentInfo(bead) {
  const parentId = typeof bead?.parent === 'string' ? bead.parent.trim() : '';
  if (!parentId) return null;
  const deps = Array.isArray(bead?.dependencies) ? bead.dependencies : [];
  const match = deps.find((d) => (d?.id || d?.depends_on_id) === parentId);
  return {
    id: parentId,
    title: match?.title || '',
    status: match?.status || '',
    issue_type: match?.issue_type || '',
  };
}

export function normalizeEpicChild(child, parentId = '') {
  return {
    id: child.id,
    title: child.title || '',
    status: child.status || 'open',
    priority: child.priority ?? null,
    issue_type: child.issue_type || 'task',
    labels: Array.isArray(child.labels) ? child.labels : [],
    parent: child.parent || parentId || '',
    updated_at: child.updated_at || child.created_at || '',
    task: null,
  };
}

function item(id, ctx, bead, extra = {}) {
  return {
    ok: true,
    id,
    kind: 'bead',
    project: summarizeProject(ctx),
    bead,
    parentInfo: extractParentInfo(bead),
    ...extra,
    taskDetail: null,
    relatedTasks: [],
    summary: '',
    structuredSummary: '',
    dispatchModel: { provider: '', model: '', label: '' },
  };
}
async function showBead(id, ctx, deps = {}) {
  if (!ID_RE.test(id)) throw new Error('invalid bead id');
  if (ctx?.bdDir && !(deps.existsSync || existsSync)(ctx.bdDir)) return null;
  return showBeadViaBd(id, ctx, deps);
}
async function showBeadsBatch(rawIds, ctx, deps = {}) {
  const ids = normalizeIdList(rawIds);
  if (!ids.length || !ctx?.bdDir || !(deps.existsSync || existsSync)(ctx.bdDir)) return new Map();
  return showBeadsBatchViaBd(ids, ctx, deps);
}
async function fetchEpicChildrenViaBd(epicId, ctx, deps = {}) {
  if (!ctx?.bdDir || !(deps.existsSync || existsSync)(ctx.bdDir)) return [];
  try {
    const { stdout } = await execBd(['list', '--all', '--parent', epicId, '--json'], ctx, deps);
    const parsed = parseJsonFromOutput(stdout);
    const list = Array.isArray(parsed) ? parsed : [];
    return list
      .filter((b) => b?.id && b.id !== epicId)
      .map((b) => normalizeEpicChild(b, epicId))
      .sort((a, b) => compareNaturalIds(a.id, b.id));
  } catch {
    return [];
  }
}
async function fetchItem(id, primary, fallbacks = [], deps = {}) {
  const cleanId = String(id || '').trim();
  if (!ID_RE.test(cleanId)) return { ok: false, id: cleanId, error: 'invalid task or bead id' };
  let error = '';
  for (const ctx of contexts(primary, fallbacks)) {
    try {
      const bead = await showBead(cleanId, ctx, deps);
      if (bead) {
        const extra = {};
        if (bead.issue_type === 'epic') {
          const epicChildren = await fetchEpicChildrenViaBd(bead.id, ctx, deps);
          extra.epicChildren = epicChildren;
          extra.epicStats = computeEpicStats(epicChildren, bead.status);
        } else if (bead.parent && bead.parent !== bead.id && ID_RE.test(bead.parent)) {
          const info = extractParentInfo(bead);
          if (info && (!info.title || !info.issue_type)) {
            const parentBead = await showBead(bead.parent, ctx, deps).catch(() => null);
            if (parentBead) {
              extra.parentInfo = {
                id: info.id,
                title: parentBead.title || info.title || '',
                status: parentBead.status || info.status || '',
                issue_type: parentBead.issue_type || info.issue_type || '',
              };
            }
          }
        }
        return item(cleanId, ctx, bead, extra);
      }
    } catch (err) { error = formatExecError(err); }
  }
  return { ok: false, id: cleanId, project: summarizeProject(primary), error: error || `未找到任务或 Bead: ${cleanId}` };
}
async function fetchBatch(rawIds, primary, fallbacks = [], deps = {}) {
  const ids = normalizeIdList(rawIds);
  if (!ids.length) return { ok: false, error: 'no valid ids provided', items: [], missing: [] };
  const found = new Map();
  for (const ctx of contexts(primary, fallbacks)) {
    const remaining = ids.filter((id) => !found.has(id));
    if (!remaining.length) break;
    const beads = await showBeadsBatch(remaining, ctx, deps).catch(() => new Map());
    for (const id of remaining) if (beads.has(id)) found.set(id, item(id, ctx, beads.get(id)));
  }
  const items = [], missing = [];
  const counts = { total: ids.length, found: 0, open: 0, in_progress: 0, blocked: 0, closed: 0, deferred: 0, other: 0 };
  for (const id of ids) {
    const hit = found.get(id);
    if (!hit) { missing.push({ id, error: `未找到任务或 Bead: ${id}` }); continue; }
    items.push(hit); counts.found++;
    const status = hit.bead.status || 'other';
    if (Object.hasOwn(counts, status)) counts[status]++; else counts.other++;
  }
  return { ok: true, primaryProject: summarizeProject(primary), items, missing, counts };
}
async function fetchEpicStatusMapViaBd(ctx, deps = {}) {
  if (!ctx?.bdDir || !(deps.existsSync || existsSync)(ctx.bdDir)) return new Map();
  try {
    const { stdout } = await execBd(['epic', 'status', '--json'], ctx, deps);
    const parsed = parseJsonFromOutput(stdout);
    const rows = Array.isArray(parsed) ? parsed : [];
    const map = new Map();
    for (const row of rows) {
      const ep = row?.epic;
      if (!ep?.id) continue;
      const total = Number(row.total_children) || 0;
      const closed = Number(row.closed_children) || 0;
      const pct = total > 0 ? Math.round((closed / total) * 100) : (ep.status === 'closed' ? 100 : 0);
      map.set(ep.id, { epic: ep, stats: { total, closed, pct, eligible_for_close: Boolean(row.eligible_for_close) } });
    }
    return map;
  } catch {
    return new Map();
  }
}
async function fetchProjectList(ctx, opts = {}, deps = {}) {
  if (!ctx) return { ok: false, error: 'no project context resolved', items: [] };
  const limit = Math.max(1, Math.min(500, Number(opts.limit) || 40));
  const closedLimit = Math.max(0, Math.min(500, Number(opts.closedLimit) || 0));
  const status = typeof opts.status === 'string' ? opts.status.trim() : '';
  const typeFilter = typeof opts.type === 'string' ? opts.type.trim().toLowerCase() : '';
  const query = typeof opts.query === 'string' ? opts.query.trim().toLowerCase() : '';
  const closedLoaded = status === 'closed' || status === 'all' || Boolean(opts.includeClosed) || Boolean(query);
  const wantRecentClosed = !closedLoaded && closedLimit > 0;
  let beads = [];
  let epicStatusMap = new Map();
  if (ctx.bdDir && (deps.existsSync || existsSync)(ctx.bdDir)) {
    try {
      if (typeFilter === 'epic') {
        const listArgs = closedLoaded
          ? ['list', '--all', '--type', 'epic', '--limit', String(limit), '--json']
          : ['list', '--type', 'epic', '--limit', String(limit), '--json'];
        const [listRes, statusRes] = await Promise.all([
          execBd(listArgs, ctx, deps),
          fetchEpicStatusMapViaBd(ctx, deps),
        ]);
        const parsed = parseJsonFromOutput(listRes.stdout);
        beads = Array.isArray(parsed) ? parsed : [];
        epicStatusMap = statusRes;
        const seen = new Set(beads.map((b) => b?.id).filter(Boolean));
        for (const [id, entry] of epicStatusMap.entries()) {
          if (!seen.has(id) && entry.epic) beads.push(entry.epic);
        }
      } else if (wantRecentClosed) {
        const [activeRes, closedRes] = await Promise.all([
          execBd(['list', '--limit', String(limit), '--json'], ctx, deps),
          execBd(['list', '--status', 'closed', '--limit', String(closedLimit), '--json'], ctx, deps),
        ]);
        const activeParsed = parseJsonFromOutput(activeRes.stdout);
        const closedParsed = parseJsonFromOutput(closedRes.stdout);
        const byId = new Map();
        for (const b of Array.isArray(activeParsed) ? activeParsed : []) {
          if (b?.id) byId.set(b.id, b);
        }
        for (const b of Array.isArray(closedParsed) ? closedParsed : []) {
          if (b?.id && !byId.has(b.id)) byId.set(b.id, b);
        }
        beads = [...byId.values()];
      } else {
        const args = closedLoaded ? ['list', '--all', '--limit', String(limit), '--json'] : ['list', '--limit', String(limit), '--json'];
        const parsed = parseJsonFromOutput((await execBd(args, ctx, deps)).stdout);
        if (Array.isArray(parsed)) beads = parsed;
      }
    } catch (err) { return { ok: false, project: summarizeProject(ctx), error: formatExecError(err), items: [] }; }
  }
  const issueById = new Map(beads.filter((b) => b?.id).map((b) => [b.id, b]));
  const openIssueIds = new Set(beads.filter((b) => b && b.status !== 'closed').map((b) => b.id));
  const items = beads.map((b) => {
    const epicEntry = epicStatusMap.get(b.id);
    const parentBead = b.parent ? issueById.get(b.parent) : null;
    const epicStats = epicEntry?.stats || (typeFilter === 'epic' && b.issue_type === 'epic' ? { total: 0, closed: 0, pct: b.status === 'closed' ? 100 : 0 } : null);
    const rawBlocks = (Array.isArray(b.dependencies) ? b.dependencies : [])
      .filter((d) => (d?.type || d?.dep_type) === 'blocks')
      .map((d) => d?.depends_on_id || d?.id)
      .filter(Boolean);
    const blockedBy = b.status === 'closed' ? [] : rawBlocks.filter((depId) => openIssueIds.has(depId));
    const isBlocked = b.status !== 'closed' && (b.status === 'blocked' || blockedBy.length > 0);
    return {
      id: b.id,
      kind: 'bead',
      title: b.title,
      status: b.status,
      priority: b.priority,
      issue_type: b.issue_type,
      parent: b.parent || '',
      parent_title: parentBead?.title || '',
      parent_type: parentBead?.issue_type || '',
      labels: Array.isArray(b.labels) ? b.labels : [],
      blocked_by: blockedBy,
      dep_blocks: rawBlocks,
      is_blocked: isBlocked,
      ephemeral: Boolean(b.ephemeral),
      updated_at: b.updated_at || b.created_at || '',
      summary: '',
      dispatch_provider: '',
      dispatch_model: '',
      dispatch_model_label: '',
      ...(epicStats ? { epic_stats: epicStats } : {}),
      task: null,
    };
  })
    .sort((a,b) => String(b.updated_at).localeCompare(String(a.updated_at)))
    .filter((b) => (closedLoaded || wantRecentClosed || b.status !== 'closed') && (!status || status === 'all' || b.status === status) && (!typeFilter || String(b.issue_type || '').toLowerCase() === typeFilter) && (!query || `${b.id} ${b.title} ${b.labels.join(' ')} ${b.parent || ''}`.toLowerCase().includes(query)));
  if (wantRecentClosed) {
    const activeItems = items.filter((b) => b.status !== 'closed').slice(0, limit);
    const closedItems = items.filter((b) => b.status === 'closed').slice(0, closedLimit);
    return {
      ok: true,
      project: summarizeProject(ctx),
      closedLoaded,
      closedCounts: { loaded: closedItems.length, truncated: closedItems.length >= closedLimit },
      items: [...activeItems, ...closedItems],
    };
  }
  return { ok: true, project: summarizeProject(ctx), closedLoaded, items: items.slice(0, limit) };
}
export function createTasksClient(provider = null) {
  const defaults = { showBead, showBeadsBatch, fetchItem, fetchBatch, fetchProjectList, updateBeadStatus, appendBeadNote, updateBeadPriority, updateBeadLabel, invalidateCaches };
  return Object.fromEntries(Object.entries(defaults).map(([name, fn]) => [name, provider?.[name] ? provider[name].bind(provider) : fn]));
}

export { showBead, showBeadsBatch, fetchItem, fetchBatch, fetchProjectList, updateBeadStatus, appendBeadNote, updateBeadPriority, updateBeadLabel };

export function createCacheTools() {
  const cacheVersions = new WeakMap();
  let cacheGeneration = 0;
  function invalidateInflight(...inflight) {
    cacheGeneration += 1;
    for (const requests of inflight) requests.clear();
  }
function cachedRequest(cache, inflight, key, deps, freshTtl, staleTtl, load) {
  const now = () => deps.now ? deps.now() : Date.now();
  const cached = cache.get(key);
  const age = now() - (cached?.at ?? -Infinity);
  const refresh = () => {
    const flightKey = deps.noCache ? `${key}::force` : key;
    if (inflight.has(flightKey)) return inflight.get(flightKey);
    let versions = cacheVersions.get(cache);
    if (!versions) { versions = new Map(); cacheVersions.set(cache, versions); }
    if (deps.noCache) {
      versions.set(key, (versions.get(key) || 0) + 1);
      inflight.delete(key);
    }
    const version = versions.get(key) || 0;
    const generation = cacheGeneration;
    const promise = (async () => {
      const data = await load();
      if (data !== null && generation === cacheGeneration && (versions.get(key) || 0) === version) cache.set(key, { at: now(), data });
      return data;
    })().finally(() => { if (inflight.get(flightKey) === promise) inflight.delete(flightKey); });
    inflight.set(flightKey, promise);
    return promise;
  };
  if (!deps.noCache && cached && age < freshTtl) return Promise.resolve(cached.data);
  if (!deps.noCache && cached && age < staleTtl) {
    void refresh().catch(() => {});
    return Promise.resolve(cached.data);
  }
  return refresh();
}


  return { cachedRequest, invalidateInflight };
}
