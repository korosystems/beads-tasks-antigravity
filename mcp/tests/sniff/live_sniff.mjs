import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStdioMcpClient, startMcpAppSession } from './host_harness.mjs';
import { assertNoRuntimeErrors, assertNotBlank, assertInspectorMatches } from './sniff_core.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(__dirname, '../../..');

const ALLOWED_READ_TOOLS = new Set([
  'open_tasks_board',
  'ui_get_projects',
  'ui_get_settings',
  'ui_list_tasks',
  'ui_get_item',
  'ui_get_batch',
]);

function parseArgs(argv) {
  const opts = {
    appHtml: resolve(DEFAULT_ROOT, 'mcp/dist/app.html'),
    server: resolve(DEFAULT_ROOT, 'mcp/dist/server.mjs'),
    projects: '',
    sample: 4,
    out: '',
    timeout: 15000,
  };
  for (const arg of argv) {
    if (arg.startsWith('--app-html=')) opts.appHtml = resolve(arg.slice(11));
    else if (arg.startsWith('--server=')) opts.server = resolve(arg.slice(9));
    else if (arg.startsWith('--projects=')) opts.projects = arg.slice(11).trim();
    else if (arg.startsWith('--sample=')) opts.sample = Math.max(1, Number(arg.slice(9)) || 4);
    else if (arg.startsWith('--out=')) opts.out = resolve(arg.slice(6));
    else if (arg.startsWith('--timeout=')) opts.timeout = Math.max(3000, Number(arg.slice(10)) || 15000);
  }
  return opts;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const capturedDiagnostics = [];

  const mcpClient = createStdioMcpClient(process.execPath, [opts.server], {
    cwd: dirname(dirname(opts.server)),
  });
  await mcpClient.initialize();

  let session;
  const results = {
    startedAt: new Date().toISOString(),
    appHtml: opts.appHtml,
    server: opts.server,
    projects: [],
    latenciesMs: [],
    diagnosticsEvents: [],
    errors: [],
  };

  try {
    session = await startMcpAppSession({
      root: resolve(dirname(opts.server), '../..'),
      appHtmlPath: opts.appHtml,
      mcpClient,
      viewport: { width: 1440, height: 900 },
      hostContext: { theme: 'light', locale: 'zh-CN' },
      interceptToolCall: async (name, args, next) => {
        if (name === 'ui_report_diagnostics') {
          capturedDiagnostics.push({ ts: new Date().toISOString(), ...args });
          return { content: [{ type: 'text', text: 'captured' }], structuredContent: { ok: true } };
        }
        if (name === 'ui_review_queue' && args?.op === 'get') {
          return next();
        }
        if (!ALLOWED_READ_TOOLS.has(name)) {
          throw new Error(`[READ-ONLY FIREWALL] Blocked mutating MCP tool call: ${name}(${JSON.stringify(args)})`);
        }
        return next();
      },
    });

    const { frame } = session;
    await assertNotBlank(frame, '#kanban-board', { timeoutMs: opts.timeout });
    await assertNoRuntimeErrors(session, 'initial live board load');

    const projPills = await frame.evaluate(() => {
      return [...document.querySelectorAll('#board-filter-bar [data-board-proj]')].map((el) => ({
        id: el.getAttribute('data-board-proj') || '',
        label: (el.textContent || '').trim(),
        active: el.classList.contains('active'),
      })).filter((p) => p.id);
    });

    let targetProjects;
    if (opts.projects === 'all') {
      targetProjects = projPills;
    } else if (opts.projects) {
      const wanted = new Set(opts.projects.split(',').map((s) => s.trim()).filter(Boolean));
      targetProjects = projPills.filter((p) => wanted.has(p.id) || wanted.has(p.label));
      if (!targetProjects.length) {
        throw new Error(`No matching projects found for --projects=${opts.projects}. Available: ${projPills.map((p) => p.id).join(', ')}`);
      }
    } else {
      const activeFirst = [...projPills.filter((p) => p.active), ...projPills.filter((p) => !p.active)];
      targetProjects = activeFirst.slice(0, 3);
    }

    for (const proj of targetProjects) {
      const projReport = { id: proj.id, label: proj.label, sampledCards: [], epicsChecked: false, ok: true };
      const isActive = await frame.locator(`[data-board-proj="${proj.id}"]`).evaluate((el) => el.classList.contains('active'));
      if (!isActive) {
        session.recordAction(`switch project ${proj.id}`);
        await frame.locator(`[data-board-proj="${proj.id}"]`).click();
        await frame.waitForTimeout(300);
        await assertNotBlank(frame, '#kanban-board', { timeoutMs: opts.timeout });
      }

      // Sample cards round-robin across columns for diversity
      const sampledIds = await frame.evaluate((limit) => {
        const cols = [...document.querySelectorAll('#kanban-board .kanban-col')];
        const queues = cols.map((col) => [...col.querySelectorAll('[data-open-id]')].map((el) => el.getAttribute('data-open-id')).filter(Boolean));
        const picked = [];
        const seen = new Set();
        let round = 0;
        while (picked.length < limit) {
          let added = false;
          for (const q of queues) {
            if (round < q.length) {
              const id = q[round];
              if (!seen.has(id)) {
                seen.add(id);
                picked.push(id);
                added = true;
                if (picked.length >= limit) break;
              }
            }
          }
          if (!added) break;
          round += 1;
        }
        return picked;
      }, opts.sample);

      for (const cardId of sampledIds) {
        session.recordAction(`click card ${cardId}`, { project: proj.id });
        const t0 = Date.now();
        await frame.locator(`[data-open-id="${cardId}"]`).first().click();
        await assertInspectorMatches(frame, cardId, '', { timeoutMs: opts.timeout });
        const durationMs = Date.now() - t0;
        results.latenciesMs.push(durationMs);
        projReport.sampledCards.push({ id: cardId, durationMs });
      }

      // Close inspector if open, then test Epics tab
      const closeBtn = frame.locator('#btn-inspector-close');
      if (await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.click();
      }
      const epicsTab = frame.locator('[data-board-mode="epics"]');
      if (await epicsTab.count() > 0) {
        session.recordAction(`epics tab in ${proj.id}`);
        await epicsTab.first().click();
        await frame.waitForTimeout(250);
        await assertNotBlank(frame, '#kanban-board', { timeoutMs: opts.timeout });
        projReport.epicsChecked = true;
        await frame.locator('[data-board-mode="beads"]').first().click();
        await frame.waitForTimeout(200);
      }

      await assertNoRuntimeErrors(session, `project ${proj.id}`);
      results.projects.push(projReport);
    }

    const inAppDiag = await frame.evaluate(() => window.__tasksDiagnosticsInstance?.getSnapshot?.() || { eventCount: 0, events: [] });
    results.diagnosticsEvents = [...capturedDiagnostics, ...(inAppDiag.events || [])];
    if (results.diagnosticsEvents.length > 0) {
      throw new Error(`Diagnostics recorded ${results.diagnosticsEvents.length} event(s): ${JSON.stringify(results.diagnosticsEvents)}`);
    }

    const sorted = [...results.latenciesMs].sort((a, b) => a - b);
    const p50 = percentile(sorted, 50);
    const p95 = percentile(sorted, 95);
    const max = sorted.length ? sorted[sorted.length - 1] : 0;

    console.log(`live_sniff: PASS (${results.projects.length} project(s), ${sorted.length} card(s))`);
    for (const p of results.projects) {
      console.log(`  - ${p.id}: ${p.sampledCards.map((c) => `${c.id}(${c.durationMs}ms)`).join(', ') || 'no cards'} | epics=${p.epicsChecked}`);
    }
    console.log(`  latency: p50=${p50}ms p95=${p95}ms max=${max}ms | runtimeErrors=0 | diagnosticsEvents=0`);

    if (opts.out) {
      await mkdir(dirname(opts.out), { recursive: true });
      await writeFile(opts.out, JSON.stringify({ ...results, summary: { p50, p95, max } }, null, 2));
    }
  } catch (err) {
    results.errors.push(err.message);
    if (opts.out) {
      await mkdir(dirname(opts.out), { recursive: true });
      await writeFile(opts.out, JSON.stringify(results, null, 2)).catch(() => {});
    }
    console.error(`live_sniff: FAIL\n${err.stack || err.message}`);
    process.exitCode = 1;
  } finally {
    if (session) await session.close();
    await mcpClient.close();
  }
}

await main();
