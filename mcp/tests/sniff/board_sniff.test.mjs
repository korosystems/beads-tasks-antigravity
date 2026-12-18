import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createStdioMcpClient, startMcpAppSession } from './host_harness.mjs';
import { assertNoRuntimeErrors, assertNotBlank, assertInspectorMatches, assertActionHasEffect } from './sniff_core.mjs';

const ROOT = resolve(import.meta.dirname, '../../..');

async function createMockBoardFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'tasks-sniff-'));
  const dist = join(dir, 'mcp/dist');
  const side = join(dir, 'sidecars/tasks');
  await mkdir(dist, { recursive: true });
  await mkdir(side, { recursive: true });
  await copyFile(resolve(ROOT, 'mcp/dist/server.mjs'), join(dist, 'server.mjs'));
  await copyFile(process.env.SNIFF_APP_HTML || resolve(ROOT, 'mcp/dist/app.html'), join(dist, 'app.html'));
  await copyFile(resolve(ROOT, 'sidecars/tasks/settings.mjs'), join(side, 'settings.mjs'));

  await writeFile(join(side, 'project_resolver.mjs'), `
    const PROJECTS = [
      { id: 'p1', name: 'Project Alpha', repo: '/tmp/p1' },
      { id: 'p2', name: 'Project Beta', repo: '/tmp/p2' },
    ];
    export async function resolveProjectContext(args = {}) {
      return PROJECTS.find((p) => p.id === args.project) || PROJECTS[0];
    }
    export async function listKnownProjects(args = {}) {
      const active = PROJECTS.find((p) => p.id === args.project) || PROJECTS[0];
      return { projects: PROJECTS, activeProjectId: active.id };
    }
  `);

  await writeFile(join(side, 'beads_client.mjs'), `
    const ITEMS = {
      p1: [
        { id: 'p1-a', title: 'Alpha Ready Card', status: 'open', priority: 1, issue_type: 'task', labels: ['frontend'], description: 'Ready card description', acceptance_criteria: 'Accept A' },
        { id: 'p1-b', title: 'Alpha InProgress Card', status: 'in_progress', priority: 0, issue_type: 'bug', labels: ['backend'], description: 'In progress description', acceptance_criteria: 'Accept B' },
        { id: 'p1-c', title: 'Alpha Blocked Card', status: 'blocked', priority: 2, issue_type: 'feature', labels: ['ci'], description: 'Blocked description', dependencies: [{ id: 'p1-a', title: 'Alpha Ready Card', status: 'open' }] },
        { id: 'p1-d', title: 'Alpha Closed Card', status: 'closed', priority: 2, issue_type: 'task', labels: ['docs'], description: 'Closed description' },
        { id: 'p1-def', title: 'Alpha Deferred Card', status: 'deferred', priority: 3, issue_type: 'task', labels: ['backlog'], description: 'Deferred item' },
        { id: 'p1-eph', title: 'Alpha Ephemeral Card', status: 'open', priority: 4, issue_type: 'task', ephemeral: true, labels: ['wip'], description: 'Ephemeral item' },
        { id: 'p1-epic', title: 'Alpha Epic Root', status: 'open', priority: 1, issue_type: 'epic', labels: ['epic'], description: 'Epic root' },
        { id: 'p1-e1', title: 'Epic Child 1', status: 'open', priority: 1, issue_type: 'task', parent: 'p1-epic', description: 'Child 1' },
        { id: 'err-1', title: 'Broken Read Card', status: 'open', priority: 1, issue_type: 'bug', labels: ['broken'], description: 'Will fail on fetchItem' },
      ],
      p2: [
        { id: 'p2-x', title: 'Beta Primary Task', status: 'open', priority: 1, issue_type: 'task', labels: ['beta'], description: 'Beta description' },
      ],
    };

    function allItems() {
      return [...ITEMS.p1, ...ITEMS.p2];
    }

    export function createTasksClient() {
      return {
        async fetchItem(id) {
          if (id === 'err-1') return { ok: false, error: 'Simulated read failure for err-1' };
          const projId = ITEMS.p2.some((x) => x.id === id) ? 'p2' : 'p1';
          const found = allItems().find((x) => x.id === id);
          if (!found) return { ok: false, error: 'Not found: ' + id };
          return {
            ok: true,
            id: found.id,
            project: { id: projId, name: projId === 'p1' ? 'Project Alpha' : 'Project Beta' },
            bead: found,
            taskDetail: found.id === 'p1-b' ? { task: { id: 'tsk-1', status: 'running' }, steps: [{ status: 'done', label: 'plan' }, { status: 'running', label: 'impl' }] } : null,
          };
        },
        async fetchBatch(ids) {
          const items = [];
          for (const id of ids) {
            const projId = ITEMS.p2.some((x) => x.id === id) ? 'p2' : 'p1';
            const found = allItems().find((x) => x.id === id);
            if (found) items.push({ ok: true, id: found.id, project: { id: projId, name: projId === 'p1' ? 'Project Alpha' : 'Project Beta' }, bead: found });
          }
          return { ok: true, items, counts: { total: items.length, open: items.length } };
        },
        async fetchProjectList(ctx, opts = {}) {
          const projId = ctx?.id === 'p2' ? 'p2' : 'p1';
          let items = ITEMS[projId].slice();
          if (opts.type) items = items.filter((it) => it.issue_type === opts.type);
          if (!opts.includeEphemeral) items = items.filter((it) => !it.ephemeral);
          if (opts.query) {
            const q = String(opts.query).toLowerCase();
            items = items.filter((it) => (it.id + ' ' + it.title).toLowerCase().includes(q));
          }
          return {
            ok: true,
            project: { id: projId, name: projId === 'p1' ? 'Project Alpha' : 'Project Beta' },
            items,
            closedLoaded: Boolean(opts.includeClosed),
            closedCounts: { omitted_total: 0, omitted_non_ephemeral: 0 },
          };
        },
        async updateBeadStatus() {},
        async updateBeadPriority() {},
        async appendBeadNote() {},
        async updateBeadLabel() {},
      };
    }
  `);

  await writeFile(join(side, 'clipboard.mjs'), 'export const MAX_CLIPBOARD_LEN=10000; export async function writeSystemClipboard(){};');

  const mcpClient = createStdioMcpClient(process.execPath, [join(dist, 'server.mjs'), `--data-dir=${join(dir, 'data')}`], {
    cwd: dir,
    env: { BEADS_TASKS_SETTINGS_FILE: join(dir, 'settings.json'), BOOASTRUM_MCP_APP_HTML: '' },
  });
  await mcpClient.initialize();
  t.after(async () => {
    await mcpClient.close();
    await rm(dir, { recursive: true, force: true });
  });

  return { dir, appHtmlPath: join(dist, 'app.html'), mcpClient };
}

test('board sniff: wide viewport invariants, card switching, race condition, refresh, error state, controls, narrow viewport & theme', async (t) => {
  const { appHtmlPath, mcpClient } = await createMockBoardFixture(t);
  const session = await startMcpAppSession({
    root: ROOT,
    appHtmlPath,
    mcpClient,
    viewport: { width: 1440, height: 900 },
    hostContext: { theme: 'light', locale: 'zh-CN' },
  });
  t.after(async () => { await session.close(); });

  const { frame } = session;

  // 1. Initial board render non-blank & zero errors
  await assertNoRuntimeErrors(session, '1a. initial handshake');
  await assertNotBlank(frame, '#kanban-board');
  await frame.locator('[data-open-id="p1-a"]').waitFor({ state: 'visible', timeout: 5000 });
  await assertNoRuntimeErrors(session, '1. initial board render');

  // 2. First card click -> inspector opens and renders A
  session.recordAction('click card p1-a');
  await frame.locator('[data-open-id="p1-a"]').click();
  await assertInspectorMatches(frame, 'p1-a', 'Alpha Ready Card');
  await assertNoRuntimeErrors(session, '2. first card click');

  // 3. Second card click -> inspector updates to B (not stuck on A)
  session.recordAction('click card p1-b');
  await frame.locator('[data-open-id="p1-b"]').click();
  await assertInspectorMatches(frame, 'p1-b', 'Alpha InProgress Card');
  await assertNoRuntimeErrors(session, '3. second card click');

  // 4. Rapid click race: A slow (450ms), B fast (30ms) -> must settle on B
  session.setInterceptor(async (name, args, next) => {
    if (name === 'ui_get_item' && args?.id === 'p1-a') await new Promise((r) => setTimeout(r, 450));
    if (name === 'ui_get_item' && args?.id === 'p1-c') await new Promise((r) => setTimeout(r, 30));
    return next();
  });
  session.recordAction('race click p1-a then p1-c');
  await frame.locator('[data-open-id="p1-a"]').click();
  await frame.waitForTimeout(40);
  await frame.locator('[data-open-id="p1-c"]').click();
  await frame.waitForTimeout(600);
  await assertInspectorMatches(frame, 'p1-c', 'Alpha Blocked Card');
  session.setInterceptor(null);
  await assertNoRuntimeErrors(session, '4. rapid click race');

  // 5. Refresh while inspector open -> then click card p1-a (forceDetail: false)
  await assertActionHasEffect(frame, session, { selector: '#btn-refresh', label: 'refresh board with inspector open', waitMs: 400 });
  await assertInspectorMatches(frame, 'p1-c', 'Alpha Blocked Card');
  session.recordAction('click p1-a after refresh');
  await frame.locator('[data-open-id="p1-a"]').click();
  await assertInspectorMatches(frame, 'p1-a', 'Alpha Ready Card');
  await assertNoRuntimeErrors(session, '5. click after refresh');

  // 6. Failed item fetch -> shows error state, not blank, zero unhandled rejections
  session.recordAction('click failing card err-1');
  await frame.locator('[data-open-id="err-1"]').click();
  await assertNotBlank(frame, '#board-inspector-body', { allowErrorState: true });
  await frame.locator('#board-inspector-body .empty-state.is-error').waitFor({ state: 'visible', timeout: 4000 });
  await assertNoRuntimeErrors(session, '6. failed item fetch');

  // Recover to p1-a before testing controls
  await frame.locator('[data-open-id="p1-a"]').click();
  await assertInspectorMatches(frame, 'p1-a', 'Alpha Ready Card');

  // 7. Dead-button / control probe
  await assertActionHasEffect(frame, session, { selector: '[data-board-prio="1"]', label: 'filter P1' });
  await assertActionHasEffect(frame, session, { selector: '[data-board-prio="all"]', label: 'reset priority filter' });
  await assertActionHasEffect(frame, session, { selector: '[data-board-type="bug"]', label: 'filter type bug' });
  await assertActionHasEffect(frame, session, { selector: '[data-board-type="all"]', label: 'reset type filter' });
  await assertActionHasEffect(frame, session, { selector: '#btn-board-deferred', label: 'toggle deferred' });
  if (await frame.locator('#btn-board-ephemeral').count() > 0) {
    await assertActionHasEffect(frame, session, { selector: '#btn-board-ephemeral', label: 'toggle ephemeral' });
  }

  // Epics tab & back to Beads
  await assertActionHasEffect(frame, session, { selector: '[data-board-mode="epics"]', label: 'switch to Epics mode' });
  await assertNotBlank(frame, '#kanban-board');
  await assertActionHasEffect(frame, session, { selector: '[data-board-mode="beads"]', label: 'switch back to Beads mode' });

  // Project switch pill p2 -> p1
  await assertActionHasEffect(frame, session, { selector: '[data-board-proj="p2"]', label: 'switch project to p2', waitMs: 400 });
  await frame.locator('[data-open-id="p2-x"]').waitFor({ state: 'visible', timeout: 4000 });
  await assertActionHasEffect(frame, session, { selector: '[data-board-proj="p1"]', label: 'switch project back to p1', waitMs: 400 });
  await frame.locator('[data-open-id="p1-a"]').waitFor({ state: 'visible', timeout: 4000 });

  // Open inspector then click 全页查看 (#btn-inspector-full)
  await frame.locator('[data-open-id="p1-a"]').click();
  await assertInspectorMatches(frame, 'p1-a', 'Alpha Ready Card');
  await assertActionHasEffect(frame, session, { selector: '#btn-inspector-full', label: '全页查看', waitMs: 400 });
  await assertNotBlank(frame, '#app-root');
  const fullText = await frame.locator('#app-root').innerText();
  assert.ok(fullText.includes('p1-a'), 'Full page view must show p1-a');

  // Back to board via #btn-home
  await assertActionHasEffect(frame, session, { selector: '#btn-home', label: 'return to overview', waitMs: 400 });
  await frame.locator('[data-open-id="p1-a"]').waitFor({ state: 'visible', timeout: 4000 });

  // 逐条查看 ▶ (#btn-board-review)
  await assertActionHasEffect(frame, session, { selector: '#btn-board-review', label: '逐条查看', waitMs: 400 });
  await assertNotBlank(frame, '#app-root');
  await frame.locator('#btn-home').click();
  await frame.locator('[data-open-id="p1-a"]').waitFor({ state: 'visible', timeout: 4000 });

  // 列表 (#btn-board-layout-list) & back to board (#btn-switch-board)
  await assertActionHasEffect(frame, session, { selector: '#btn-board-layout-list', label: 'switch to list layout', waitMs: 400 });
  await frame.locator('.task-card').first().waitFor({ state: 'visible', timeout: 4000 });
  await assertActionHasEffect(frame, session, { selector: '#btn-switch-board', label: 'switch back to board layout', waitMs: 400 });
  await frame.locator('[data-open-id="p1-a"]').waitFor({ state: 'visible', timeout: 4000 });

  // Close inspector via #btn-inspector-close
  await frame.locator('[data-open-id="p1-a"]').click();
  await assertInspectorMatches(frame, 'p1-a', 'Alpha Ready Card');
  await assertActionHasEffect(frame, session, { selector: '#btn-inspector-close', label: 'close inspector' });
  assert.equal(await frame.locator('#board-inspector').evaluate((el) => el.classList.contains('hidden')), true);
  await assertNoRuntimeErrors(session, '7. controls & navigation');

  // 8. Narrow viewport (<960px): clicking kanban card jumps to full detail view
  await session.page.setViewportSize({ width: 800, height: 700 });
  await frame.waitForTimeout(150);
  session.recordAction('narrow viewport click p1-b');
  await frame.locator('[data-open-id="p1-b"]').click();
  await frame.waitForTimeout(400);
  await assertNotBlank(frame, '#app-root');
  const narrowText = await frame.locator('#app-root').innerText();
  assert.ok(narrowText.includes('p1-b'), 'Narrow viewport card click must open full detail for p1-b');
  await frame.locator('#btn-home').click();
  await frame.locator('[data-open-id="p1-a"]').waitFor({ state: 'visible', timeout: 4000 });
  await session.page.setViewportSize({ width: 1440, height: 900 });
  await assertNoRuntimeErrors(session, '8. narrow viewport');

  // 9. Theme switch (dark <-> light)
  await session.setHostContext({ theme: 'dark', locale: 'zh-CN' });
  await frame.waitForTimeout(150);
  assert.equal(await frame.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await assertNotBlank(frame, '#kanban-board');
  await session.setHostContext({ theme: 'light', locale: 'zh-CN' });
  await frame.waitForTimeout(150);
  assert.equal(await frame.evaluate(() => document.documentElement.dataset.theme), 'light');
  await assertNoRuntimeErrors(session, '9. theme switch');

  // 10. Blackbox diagnostics & blank-screen watchdog
  const diagBefore = await frame.evaluate(() => window.__tasksDiagnosticsInstance.getSnapshot().eventCount);
  assert.equal(diagBefore, 0, 'Diagnostics eventCount should be 0 on clean run');

  // Simulate a stalled/blank container watchdog firing and verify ui_report_diagnostics is called
  await frame.evaluate(() => {
    const fake = document.createElement('div');
    fake.id = 'sniff-blank-probe';
    document.body.appendChild(fake);
    window.__tasksDiagnosticsInstance.armBlankWatchdog('sniff-probe', () => fake, { timeoutMs: 40 });
  });
  await frame.waitForTimeout(200);
  const diagSnap = await frame.evaluate(() => {
    document.getElementById('sniff-blank-probe')?.remove();
    return window.__tasksDiagnosticsInstance.getSnapshot();
  });
  assert.equal(diagSnap.eventCount, 1);
  assert.equal(diagSnap.events[0].kind, 'watchdog_blank');
  assert.equal(diagSnap.events[0].label, 'sniff-probe');
  assert.ok(diagSnap.breadcrumbs.length > 0, 'Diagnostics must capture interaction breadcrumbs');
  assert.ok(session.toolCalls.some((c) => c.name === 'ui_report_diagnostics' && c.ok), 'ui_report_diagnostics MCP tool must be invoked');

  // Verify settings exposes #btn-copy-diagnostics
  await frame.locator('#btn-settings').click();
  await frame.locator('#btn-copy-diagnostics').waitFor({ state: 'visible', timeout: 4000 });
  const copyBtnText = await frame.locator('#btn-copy-diagnostics').innerText();
  assert.match(copyBtnText, /\(1\)/);
  await frame.locator('.settings-back').click();
  await assertNoRuntimeErrors(session, '10. diagnostics watchdog & settings');
});
