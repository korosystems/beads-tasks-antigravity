import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { listKnownProjects, resolveProjectContext } from '../project_resolver.mjs';
import { HttpResponse, registerTasksRoutes } from '../routes.mjs';
import { createStandaloneApp, createStandaloneServer, parseCliArgs } from '../standalone.mjs';

function createMockClient() {
  const calls = [];
  const sampleItem = (id = 'demo-1', projectId = 'proj-a') => ({
    ok: true,
    id,
    project: { id: projectId, name: projectId === 'proj-a' ? 'Project A' : 'Extra Repo' },
    bead: { id, title: `Task ${id}`, status: 'open', priority: 2, labels: [] },
    taskDetail: null,
    relatedTasks: [],
  });
  return {
    calls,
    async fetchItem(id, primary, fallbacks = []) {
      calls.push(['fetchItem', id, primary?.id]);
      const proj = [primary, ...fallbacks].find(Boolean);
      return sampleItem(id, proj?.id || 'proj-a');
    },
    async fetchBatch(ids, primary) {
      calls.push(['fetchBatch', ids, primary?.id]);
      const list = Array.isArray(ids) ? ids : String(ids || '').split(',').filter(Boolean);
      return { ok: true, items: list.map((id) => sampleItem(id, primary?.id)), counts: { total: list.length, open: list.length } };
    },
    async fetchProjectList(ctx, opts) {
      calls.push(['fetchProjectList', ctx?.id, opts]);
      return { ok: true, project: ctx, items: [sampleItem('demo-1', ctx?.id)], counts: { total: 1, open: 1 } };
    },
    async updateBeadStatus(id, opts, ctx) {
      calls.push(['updateBeadStatus', id, opts, ctx?.id]);
    },
    async appendBeadNote(id, text, ctx) {
      calls.push(['appendBeadNote', id, text, ctx?.id]);
    },
    async updateBeadPriority(id, priority, ctx) {
      calls.push(['updateBeadPriority', id, priority, ctx?.id]);
    },
    async updateBeadLabel(id, opts, ctx) {
      calls.push(['updateBeadLabel', id, opts, ctx?.id]);
    },
  };
}

test('routes.mjs and standalone.mjs expose expected exports without sidecar_sdk', () => {
  assert.equal(typeof registerTasksRoutes, 'function');
  assert.equal(typeof HttpResponse, 'function');
  assert.equal(typeof createStandaloneApp, 'function');
  assert.equal(typeof createStandaloneServer, 'function');
  assert.equal(typeof parseCliArgs, 'function');
});

test('project_resolver supports extraProjects array and async function with deduplication', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tasks-extra-proj-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projectsFile = join(dir, 'projects.json');
  const repoA = join(dir, 'repo-a');
  const repoB = join(dir, 'repo-b');
  const repoC = join(dir, 'repo-c');
  await writeFile(projectsFile, JSON.stringify({
    activeProject: 'proj-a',
    projects: [{ id: 'proj-a', name: 'Configured A', repo: repoA }],
  }));

  const extraArray = [
    { id: 'proj-a', name: 'Duplicate ID', repo: join(dir, 'other') },
    { id: 'dup-repo', name: 'Duplicate Repo', repo: repoA },
    { id: 'proj-b', name: 'Extra B', repo: repoB },
    null,
    {},
  ];
  const knownArr = await listKnownProjects({}, { projectsFile, extraProjects: extraArray });
  assert.deepEqual(knownArr.projects.map((p) => p.id), ['proj-a', 'proj-b']);
  assert.equal(knownArr.projects[0].name, 'Configured A');
  assert.equal(knownArr.activeProjectId, 'proj-a');

  const resolvedExtra = await resolveProjectContext({ project: 'proj-b' }, { projectsFile, extraProjects: extraArray });
  assert.equal(resolvedExtra.id, 'proj-b');
  assert.equal(resolvedExtra.source, 'param:project');

  const extraFn = async () => [
    { id: 'proj-a', name: 'Ignored', repo: join(dir, 'ignored') },
    { id: 'proj-c', name: 'Dynamic C', repo: repoC },
  ];
  const knownFn = await listKnownProjects({}, { projectsFile, extraProjects: extraFn });
  assert.deepEqual(knownFn.projects.map((p) => p.id), ['proj-a', 'proj-c']);

  const resolvedRepo = await resolveProjectContext({ repo: join(repoC, 'sub') }, { projectsFile, extraProjects: extraFn });
  assert.equal(resolvedRepo.id, 'proj-c');
  assert.equal(resolvedRepo.source, 'param:repo');
});

test('standalone HTTP server serves pages, static assets, APIs, send hook, and error codes', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tasks-standalone-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const projectsFile = join(dir, 'projects.json');
  const settingsFile = join(dir, 'settings.json');
  const diagnosticsFile = join(dir, 'diag.jsonl');
  await writeFile(projectsFile, JSON.stringify({
    activeProject: 'proj-a',
    projects: [{ id: 'proj-a', name: 'Project A', repo: join(dir, 'repo-a') }],
  }));

  const client = createMockClient();
  const sent = [];
  const srv = createStandaloneServer({
    host: '127.0.0.1',
    port: 0,
    defaultTitle: 'Standalone Test Board',
    client,
    settingsDeps: { settingsFile },
    projectDeps: { projectsFile },
    extraProjects: [{ id: 'proj-b', name: 'Extra B', repo: join(dir, 'repo-b') }],
    diagnosticsFile,
    maxBodyBytes: 256,
    onSendAgentMessage: async (payload) => {
      sent.push(payload);
      if (payload.newConversation) return { conversationId: 'thread-new-1' };
      return { conversationId: payload.conversationId };
    },
  });

  const { url } = await srv.start();
  t.after(() => srv.stop());

  // Pages and static assets
  const home = await fetch(`${url}/`);
  assert.equal(home.status, 200);
  const homeHtml = await home.text();
  assert.match(homeHtml, /<title>Standalone Test Board<\/title>/);
  assert.match(homeHtml, /"hostCapabilities":\{"sendMessage":true,"newConversation":true\}/);

  const preload = await fetch(`${url}/preload.js?conversationId=conv-42`);
  assert.equal(preload.status, 200);
  assert.match(preload.headers.get('content-type') || '', /javascript/);
  const preloadJs = await preload.text();
  assert.equal(preloadJs, 'window.sidecar = { conversationId: "conv-42" };\n');

  for (const [asset, expectedType] of [
    ['/styles.css?v=13', /text\/css/],
    ['/app.js?v=11', /javascript/],
    ['/i18n.js?v=9', /javascript/],
    ['/diagnostics.js?v=1', /javascript/],
  ]) {
    const res = await fetch(`${url}${asset}`);
    assert.equal(res.status, 200, asset);
    assert.match(res.headers.get('content-type') || '', expectedType, asset);
  }

  const fav = await fetch(`${url}/favicon.ico`);
  assert.equal(fav.status, 204);

  // Read APIs
  const projects = await (await fetch(`${url}/api/projects`)).json();
  assert.equal(projects.ok, true);
  assert.deepEqual(projects.projects.map((p) => p.id), ['proj-a', 'proj-b']);

  const list = await (await fetch(`${url}/api/list?project=proj-a&limit=5`)).json();
  assert.equal(list.ok, true);
  assert.equal(list.items.length, 1);

  const item = await (await fetch(`${url}/api/item?id=demo-1`)).json();
  assert.equal(item.ok, true);
  assert.equal(item.id, 'demo-1');

  const batch = await (await fetch(`${url}/api/batch?ids=demo-1,demo-2`)).json();
  assert.equal(batch.ok, true);
  assert.equal(batch.items.length, 2);

  const settingsGet = await (await fetch(`${url}/api/settings`)).json();
  assert.equal(settingsGet.ok, true);
  const settingsPost = await (await fetch(`${url}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ locale: 'zh-CN' }),
  })).json();
  assert.equal(settingsPost.ok, true);
  assert.equal(settingsPost.settings.locale, 'zh-CN');

  // Write APIs
  const statusRes = await (await fetch(`${url}/api/bead/status`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'demo-1', status: 'in_progress' }),
  })).json();
  assert.equal(statusRes.ok, true);

  const prioRes = await (await fetch(`${url}/api/bead/priority`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'demo-1', priority: 1 }),
  })).json();
  assert.equal(prioRes.ok, true);

  const noteRes = await (await fetch(`${url}/api/bead/note`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'demo-1', text: 'hello' }),
  })).json();
  assert.equal(noteRes.ok, true);

  const labelRes = await (await fetch(`${url}/api/bead/label`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'demo-1', op: 'add', label: 'triage' }),
  })).json();
  assert.equal(labelRes.ok, true);

  assert.ok(client.calls.some((c) => c[0] === 'updateBeadStatus' && c[1] === 'demo-1'));
  assert.ok(client.calls.some((c) => c[0] === 'updateBeadPriority' && c[1] === 'demo-1'));
  assert.ok(client.calls.some((c) => c[0] === 'appendBeadNote' && c[1] === 'demo-1'));
  assert.ok(client.calls.some((c) => c[0] === 'updateBeadLabel' && c[1] === 'demo-1'));

  // /api/agent/send hook
  const sendCur = await (await fetch(`${url}/api/agent/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId: 'conv-1', prompt: 'work on demo-1', itemId: 'demo-1' }),
  })).json();
  assert.deepEqual(sendCur, { ok: true, conversationId: 'conv-1' });

  const sendNew = await (await fetch(`${url}/api/agent/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'spawn demo-1', newConversation: true, itemId: 'demo-1', project: 'proj-b' }),
  })).json();
  assert.deepEqual(sendNew, { ok: true, conversationId: 'thread-new-1' });
  assert.equal(sent.length, 2);
  assert.equal(sent[1].newConversation, true);
  assert.equal(sent[1].project, 'proj-b');

  const sendEmpty = await fetch(`${url}/api/agent/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId: 'conv-1', prompt: '   ' }),
  });
  assert.equal(sendEmpty.status, 400);

  const sendNoConv = await fetch(`${url}/api/agent/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'missing conv' }),
  });
  assert.equal(sendNoConv.status, 400);

  // Error responses
  const badJson = await fetch(`${url}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{broken',
  });
  assert.equal(badJson.status, 400);

  const notFound = await fetch(`${url}/api/does-not-exist`);
  assert.equal(notFound.status, 404);

  const wrongMethod = await fetch(`${url}/api/projects`, { method: 'POST' });
  assert.equal(wrongMethod.status, 405);

  const tooLarge = await fetch(`${url}/api/bead/note`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'demo-1', text: 'x'.repeat(400) }),
  });
  assert.equal(tooLarge.status, 413);
});

test('parseCliArgs parses flags, env fallbacks, and rejects invalid ports', () => {
  const parsed = parseCliArgs([
    '--host=0.0.0.0',
    '--port=4000',
    '--repo=./repo-one',
    '--repo', '/tmp/repo-two',
    '--project=proj-x',
    '--projects-file=./projects.json',
    '--title=My Board',
    '--conversation-id=conv-9',
  ], {});
  assert.equal(parsed.host, '0.0.0.0');
  assert.equal(parsed.port, 4000);
  assert.deepEqual(parsed.repos, [resolve('./repo-one'), '/tmp/repo-two']);
  assert.equal(parsed.project, 'proj-x');
  assert.equal(parsed.projectsFile, resolve('./projects.json'));
  assert.equal(parsed.title, 'My Board');
  assert.equal(parsed.conversationId, 'conv-9');

  const fromEnv = parseCliArgs([], { BEADS_TASKS_HOST: '127.0.0.2', BEADS_TASKS_PORT: '5555' });
  assert.equal(fromEnv.host, '127.0.0.2');
  assert.equal(fromEnv.port, 5555);

  assert.throws(() => parseCliArgs(['--port=99999'], {}), /Invalid port/);
  assert.throws(() => parseCliArgs(['--port=abc'], {}), /Invalid port/);
  assert.throws(() => parseCliArgs(['--unknown'], {}), /Unknown option/);
});
