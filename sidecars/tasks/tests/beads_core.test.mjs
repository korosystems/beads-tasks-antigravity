import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { buildExecEnv, createTasksClient, execBd, resolveBdBin } from '../beads_client.mjs';
import { defaultPaths, normalizeProject, resolveProjectContext } from '../project_resolver.mjs';

const ctx = { id: 'p', name: 'Project', repo: '/repo', bdDir: '/repo/.beads' };
function fixture() {
  const calls = [];
  const deps = {
    existsSync: () => true,
    readFileSync: () => '{"dolt_mode":"embedded"}',
    execFile: async (bin, args, options) => {
      calls.push({ bin, args, options });
      if (args[0] === 'show') return { stdout: JSON.stringify(args.slice(2).map((id) => ({ id, title: id, status: 'open' }))) };
      if (args[0] === 'list') return { stdout: JSON.stringify([{ id: 'abc-1', title: 'Example', status: 'open' }]) };
      return { stdout: '' };
    },
  };
  return { calls, deps };
}

test('pure client reads items, batches and project list with bd', async () => {
  const client = createTasksClient();
  const { calls, deps } = fixture();
  assert.equal((await client.fetchItem('abc-1', ctx, [], deps)).bead.id, 'abc-1');
  const batch = await client.fetchBatch(['abc-1', 'abc-2'], ctx, [], deps);
  assert.deepEqual(batch.items.map((i) => i.id), ['abc-1', 'abc-2']);
  const list = await client.fetchProjectList(ctx, { includeClosed: true }, deps);
  assert.equal(list.items[0].id, 'abc-1');
  assert.deepEqual(calls.map((c) => c.args), [
    ['show', '--json', 'abc-1'], ['show', '--json', 'abc-1', 'abc-2'], ['list', '--all', '--limit', '40', '--json'],
  ]);
});

test('pure client writes status, priority, notes and labels with bd', async () => {
  const client = createTasksClient();
  const { calls, deps } = fixture();
  await client.updateBeadStatus('abc-1', { status: 'closed', reason: 'done' }, ctx, deps);
  await client.updateBeadPriority('abc-1', 2, ctx, deps);
  await client.appendBeadNote('abc-1', ' note ', ctx, deps);
  await client.updateBeadLabel('abc-1', { op: 'add', label: 'test' }, ctx, deps);
  assert.deepEqual(calls.map((c) => c.args), [
    ['close', 'abc-1', '--reason', 'done'], ['update', 'abc-1', '--priority', '2'],
    ['update', 'abc-1', '--append-notes', 'note'], ['update', 'abc-1', '--add-label', 'test'],
  ]);
});

test('embedded dolt clears server settings and missing bd gives guidance', async () => {
  const { calls, deps } = fixture();
  const previous = process.env.BEADS_DOLT_SERVER_MODE;
  process.env.BEADS_DOLT_SERVER_MODE = '1';
  try {
    await execBd(['list'], ctx, deps);
    assert.equal(calls[0].options.env.BEADS_DOLT_SERVER_MODE, undefined);
    assert.equal(calls[0].options.env.BEADS_DIR, ctx.bdDir);
    await assert.rejects(execBd(['list'], ctx, { ...deps, execFile: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } }), /未检测到 bd 命令/);
  } finally {
    if (previous === undefined) delete process.env.BEADS_DOLT_SERVER_MODE;
    else process.env.BEADS_DOLT_SERVER_MODE = previous;
  }
});

test('pure project resolver reads only the beads configuration and omits extension fields', async () => {
  const expectedProjectsFile = join('/home/test', '.config', 'beads-tasks', 'projects.json');
  const paths = defaultPaths({ homedir: () => '/home/test', existsSync: () => false });
  assert.deepEqual(paths.projectsFileCandidates, [expectedProjectsFile]);
  const project = normalizeProject({ id: 'p', repo: '/repo', db: '/db', config: '/config' });
  assert.equal('db' in project, false);
  assert.equal('config' in project, false);
  const reads = [];
  const resolved = await resolveProjectContext({}, { homedir: () => '/home/test', fsApi: { existsSync: () => true, readFileSync: (p) => { reads.push(p); return JSON.stringify({ projects: [{ id: 'p', repo: '/repo', db: '/db' }] }); } } });
  assert.deepEqual(reads, [expectedProjectsFile]);
  assert.equal('db' in resolved, false);
  assert.equal('config' in resolved, false);
});

test('pure client supports epic list, epic children detail, and parentInfo', async () => {
  const client = createTasksClient();
  const deps = {
    existsSync: () => true,
    readFileSync: () => '{"dolt_mode":"embedded"}',
    execFile: async (_bin, args) => {
      if (args[0] === 'show' && args[2] === 'ep-1') {
        return { stdout: JSON.stringify([{ id: 'ep-1', title: 'Epic One', status: 'open', issue_type: 'epic', priority: 1 }]) };
      }
      if (args[0] === 'show' && args[2] === 'ep-1.2') {
        return {
          stdout: JSON.stringify([{
            id: 'ep-1.2',
            title: 'Child Two',
            status: 'open',
            parent: 'ep-1',
            dependencies: [{ id: 'ep-1', title: 'Epic One', status: 'open', issue_type: 'epic', dependency_type: 'parent-child' }],
          }]),
        };
      }
      if (args[0] === 'list' && args.includes('--parent')) {
        return {
          stdout: JSON.stringify([
            { id: 'ep-1.10', title: 'Tenth', status: 'open', priority: 2, parent: 'ep-1' },
            { id: 'ep-1.2', title: 'Second', status: 'closed', priority: 1, parent: 'ep-1' },
          ]),
        };
      }
      if (args[0] === 'list' && args.includes('--type')) {
        return {
          stdout: JSON.stringify([{ id: 'ep-2', title: 'Empty Epic', status: 'open', issue_type: 'epic', priority: 2 }]),
        };
      }
      if (args[0] === 'epic' && args[1] === 'status') {
        return {
          stdout: JSON.stringify([
            { epic: { id: 'ep-1', title: 'Epic One', status: 'open', issue_type: 'epic', priority: 1 }, total_children: 4, closed_children: 3, eligible_for_close: false },
          ]),
        };
      }
      return { stdout: '[]' };
    },
  };

  const epicDetail = await client.fetchItem('ep-1', ctx, [], deps);
  assert.equal(epicDetail.ok, true);
  assert.deepEqual(epicDetail.epicChildren.map((c) => c.id), ['ep-1.2', 'ep-1.10']);
  assert.deepEqual(epicDetail.epicStats, { total: 2, closed: 1, open: 1, in_progress: 0, blocked: 0, deferred: 0, pct: 50 });

  const childDetail = await client.fetchItem('ep-1.2', ctx, [], deps);
  assert.deepEqual(childDetail.parentInfo, { id: 'ep-1', title: 'Epic One', status: 'open', issue_type: 'epic' });

  const epics = await client.fetchProjectList(ctx, { type: 'epic' }, deps);
  assert.equal(epics.ok, true);
  assert.equal(epics.items.length, 2);
  const ep1 = epics.items.find((i) => i.id === 'ep-1');
  assert.equal(ep1.epic_stats.total, 4);
  assert.equal(ep1.epic_stats.closed, 3);
  assert.equal(ep1.epic_stats.pct, 75);
});

test('pure client resolves parentInfo via bd show fallback when dependencies omit parent metadata', async () => {
  const client = createTasksClient();
  const deps = {
    existsSync: () => true,
    readFileSync: () => '{"dolt_mode":"embedded"}',
    execFile: async (_bin, args) => {
      if (args[0] === 'show' && args[2] === 'ep-1.3') {
        return {
          stdout: JSON.stringify([{
            id: 'ep-1.3',
            title: 'Child Three',
            status: 'open',
            parent: 'ep-1',
            dependencies: [{ issue_id: 'ep-1.3', depends_on_id: 'ep-1', type: 'parent-child' }],
          }]),
        };
      }
      if (args[0] === 'show' && args[2] === 'ep-1') {
        return { stdout: JSON.stringify([{ id: 'ep-1', title: 'Epic One', status: 'open', issue_type: 'epic' }]) };
      }
      return { stdout: '[]' };
    },
  };

  const detail = await client.fetchItem('ep-1.3', ctx, [], deps);
  assert.deepEqual(detail.parentInfo, { id: 'ep-1', title: 'Epic One', status: 'open', issue_type: 'epic' });
});

test('pure client fetchProjectList supports closedLimit and computes blocked_by/is_blocked', async () => {
  const client = createTasksClient();
  const deps = {
    existsSync: () => true,
    readFileSync: () => '{"dolt_mode":"embedded"}',
    execFile: async (_bin, args) => {
      if (args.includes('--status') && args.includes('closed')) {
        return { stdout: JSON.stringify([{ id: 'b-closed', title: 'Closed', status: 'closed', priority: 2, issue_type: 'task', updated_at: '2026-12-09T00:00:00Z' }]) };
      }
      return {
        stdout: JSON.stringify([
          { id: 'b-open', title: 'Open', status: 'open', priority: 1, issue_type: 'task', updated_at: '2026-12-10T01:00:00Z' },
          { id: 'b-blocked', title: 'Blocked', status: 'open', priority: 2, issue_type: 'task', dependencies: [{ issue_id: 'b-blocked', depends_on_id: 'b-open', type: 'blocks' }], updated_at: '2026-12-10T00:00:00Z' },
        ]),
      };
    },
  };

  const res = await client.fetchProjectList(ctx, { limit: 250, closedLimit: 30 }, deps);
  assert.equal(res.ok, true);
  assert.equal(res.closedLoaded, false);
  assert.equal(res.items.length, 3);
  const blocked = res.items.find((i) => i.id === 'b-blocked');
  assert.equal(blocked.is_blocked, true);
  assert.deepEqual(blocked.blocked_by, ['b-open']);
  assert.ok(res.items.some((i) => i.id === 'b-closed'));
});

test('resolveBdBin and buildExecEnv support both win32 and posix environments', () => {
  // Windows 探测 bd.exe、BD_BIN 优先级及 Path 大小写键去重
  const npmBd = 'C:\\Users\\demo\\AppData\\Roaming\\npm\\node_modules\\@beads\\bd\\bin\\bd.exe';
  assert.equal(resolveBdBin({
    platform: 'win32',
    homedir: () => 'C:\\Users\\demo',
    env: { APPDATA: 'C:\\Users\\demo\\AppData\\Roaming', Path: 'C:\\Windows\\System32' },
    existsSync: (p) => p === npmBd,
  }), npmBd);
  assert.equal(resolveBdBin({
    platform: 'win32',
    env: { BD_BIN: 'D:\\tools\\bd.exe' },
    existsSync: () => false,
  }), 'D:\\tools\\bd.exe');

  const winEnv = buildExecEnv({
    platform: 'win32',
    homedir: () => 'C:\\Users\\demo',
    env: { Path: 'C:\\Windows\\System32', OTHER: '1' },
  });
  assert.equal('PATH' in winEnv, false);
  assert.equal(winEnv.Path, 'C:\\Users\\demo\\.local\\bin;C:\\Users\\demo\\.local\\share\\mise\\shims;C:\\Windows\\System32');
  assert.equal(winEnv.BD_JSON_ENVELOPE, '0');

  // POSIX 保持原有候选路径与冒号分隔符
  assert.equal(resolveBdBin({
    platform: 'darwin',
    homedir: () => '/Users/demo',
    env: {},
    existsSync: (p) => p === '/opt/homebrew/bin/bd',
  }), '/opt/homebrew/bin/bd');
  const macEnv = buildExecEnv({
    platform: 'darwin',
    homedir: () => '/Users/demo',
    env: { PATH: '/usr/bin' },
  });
  assert.equal(macEnv.PATH, '/Users/demo/.local/bin:/Users/demo/.local/share/mise/shims:/opt/homebrew/bin:/usr/local/bin:/usr/bin');
});

test('resolveProjectContext matches subdirectories and nested beads repos across path separators', async () => {
  const parentRepo = resolve('/work/parent');
  const subDir = join(parentRepo, 'packages', 'web');
  const nestedRepo = join(parentRepo, 'packages', 'nested');
  const nestedSubDir = join(nestedRepo, 'src');
  const projectsJson = JSON.stringify({
    projects: [{ id: 'parent', name: 'Parent', repo: parentRepo, bdDir: join(parentRepo, '.beads') }],
  });
  const fsApi = {
    existsSync: (p) => p === 'projects.json' || p === join(nestedRepo, '.beads'),
    readFileSync: (p) => (p === 'projects.json' ? projectsJson : '{"project_id":"nested-1"}'),
  };

  const matchedSub = await resolveProjectContext({ repo: subDir }, { projectsFile: 'projects.json', fsApi });
  assert.equal(matchedSub.id, 'parent');
  assert.equal(matchedSub.source, 'param:repo');

  const matchedNested = await resolveProjectContext({ repo: nestedSubDir }, { projectsFile: 'projects.json', fsApi });
  assert.equal(matchedNested.repo, nestedRepo);
  assert.equal(matchedNested.source, 'param:repo-derived');
});
