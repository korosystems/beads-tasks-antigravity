import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = resolve(__dirname, '../../..');

function loadMcpDeps(root = DEFAULT_ROOT) {
  const candidates = [
    resolve(root, 'mcp/package.json'),
    resolve(DEFAULT_ROOT, 'mcp/package.json'),
  ];
  for (const pkgPath of candidates) {
    if (!existsSync(pkgPath)) continue;
    try {
      const req = createRequire(pkgPath);
      const { chromium } = req('playwright-core');
      const esbuild = req('esbuild');
      return { chromium, esbuild, nodeModulesDir: dirname(req.resolve('playwright-core/package.json')) };
    } catch {
      // try next
    }
  }
  throw new Error('host_harness: playwright-core and esbuild must be installed in mcp/node_modules');
}

export function resolveChromiumPath() {
  if (process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH && existsSync(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)) {
    return process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  }
  const cacheDir = join(homedir(), 'Library/Caches/ms-playwright');
  if (existsSync(cacheDir)) {
    const entries = readdirSync(cacheDir).sort().reverse();
    for (const entry of entries) {
      if (entry.startsWith('chromium-')) {
        for (const arch of ['chrome-mac-arm64', 'chrome-mac']) {
          const bin = join(cacheDir, entry, arch, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
          if (existsSync(bin)) return bin;
        }
      }
      if (entry.startsWith('chromium_headless_shell-')) {
        for (const arch of ['chrome-headless-shell-mac-arm64', 'chrome-headless-shell-mac']) {
          const bin = join(cacheDir, entry, arch, 'chrome-headless-shell');
          if (existsSync(bin)) return bin;
        }
      }
    }
  }
  const systemChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  if (existsSync(systemChrome)) return systemChrome;
  return undefined;
}

export function createStdioMcpClient(command, args = [], { cwd, env = {} } = {}) {
  const proc = spawn(command, args, {
    cwd,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...env },
  });
  let stderr = '';
  proc.stderr.on('data', (chunk) => { stderr += chunk; });
  const pending = new Map();
  let nextId = 0;

  createInterface({ input: proc.stdout }).on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }
    if (msg.id != null && pending.has(msg.id)) {
      const handler = pending.get(msg.id);
      pending.delete(msg.id);
      handler(msg);
    }
  });

  const call = (method, params = {}, timeoutMs = 15000) => new Promise((res, rej) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      rej(new Error(`MCP stdio timeout (${timeoutMs}ms) on ${method}: ${stderr.slice(-500)}`));
    }, timeoutMs);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.error) rej(new Error(`MCP error on ${method}: ${msg.error.message || JSON.stringify(msg.error)}`));
      else res(msg.result);
    });
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });

  return {
    proc,
    getStderr: () => stderr,
    async initialize() {
      const res = await call('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'sniff-host', version: '0.1.0' },
      });
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
      return res;
    },
    callTool(name, argsObj = {}, timeoutMs = 15000) {
      return call('tools/call', { name, arguments: argsObj }, timeoutMs);
    },
    listTools() {
      return call('tools/list', {});
    },
    readResource(uri) {
      return call('resources/read', { uri });
    },
    async close() {
      try { proc.stdin.end(); } catch {}
      if (proc.exitCode === null) {
        proc.kill();
        await new Promise((done) => proc.once('exit', done));
      }
    },
  };
}

let cachedHostJs = null;
async function buildHostBridgeBundle(esbuild, root) {
  if (cachedHostJs) return cachedHostJs;
  const nodePaths = [
    resolve(root, 'mcp/node_modules'),
    resolve(DEFAULT_ROOT, 'mcp/node_modules'),
  ].filter((p) => existsSync(p));

  const hostEntry = `
    import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

    const iframe = document.getElementById('mcp-app-frame');
    const initialCtx = window.__INITIAL_HOST_CONTEXT__ || { theme: 'light', locale: 'zh-CN' };
    const bridge = new AppBridge(
      null,
      { name: 'SniffHost', version: '0.1.0' },
      { openLinks: {}, serverTools: {}, logging: {} },
      { hostContext: initialCtx }
    );

    window.__hostState = {
      initialized: false,
      modelContextUpdates: [],
      openedLinks: [],
      sentMessages: [],
      auxPaneRequests: [],
    };

    bridge.oncalltool = async (params) => {
      const resp = await fetch('/__host/tool', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: params.name, arguments: params.arguments || {} }),
      });
      return await resp.json();
    };
    bridge.onupdatemodelcontext = async (params) => {
      window.__hostState.modelContextUpdates.push(params);
      return {};
    };
    bridge.onopenlink = async (params) => {
      window.__hostState.openedLinks.push(params);
      return {};
    };
    bridge.onmessage = async (params) => {
      window.__hostState.sentMessages.push(params);
      return {};
    };
    bridge.onrequestteardown = async () => ({});
    bridge.oninitialized = () => {
      window.__hostState.initialized = true;
    };

    window.__hostBridge = {
      sendToolInput: (args) => bridge.sendToolInput({ arguments: args || {} }),
      sendToolResult: (result) => bridge.sendToolResult(result),
      setHostContext: (ctx) => bridge.setHostContext(ctx),
    };

    iframe.addEventListener('load', async () => {
      const transport = new PostMessageTransport(iframe.contentWindow, iframe.contentWindow);
      await bridge.connect(transport);
    }, { once: true });
    iframe.src = '/app.html';
  `;

  const result = await esbuild.build({
    stdin: { contents: hostEntry, resolveDir: root, loader: 'js' },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'esm',
    target: 'es2022',
    nodePaths,
  });
  cachedHostJs = result.outputFiles[0].text;
  return cachedHostJs;
}

export async function startMcpAppSession({
  root = DEFAULT_ROOT,
  appHtmlPath,
  appHtmlText,
  mcpClient,
  initialToolCall = { name: 'open_tasks_board', arguments: {} },
  viewport = { width: 1440, height: 900 },
  hostContext = { theme: 'light', locale: 'zh-CN' },
  interceptToolCall = null,
} = {}) {
  const { chromium, esbuild } = loadMcpDeps(root);
  const htmlContent = appHtmlText ?? await readFile(appHtmlPath, 'utf8');
  const hostJs = await buildHostBridgeBundle(esbuild, root);

  let activeInterceptor = interceptToolCall;
  const toolCalls = [];
  const errors = [];
  const actions = [];
  let seq = 0;

  const invokeMcpTool = async (name, args) => {
    const callSeq = ++seq;
    const startedAt = Date.now();
    const rawNext = () => mcpClient.callTool(name, args);
    try {
      const result = activeInterceptor
        ? await activeInterceptor(name, args, rawNext)
        : await rawNext();
      const durationMs = Date.now() - startedAt;
      const sc = result?.structuredContent;
      toolCalls.push({
        seq: callSeq,
        name,
        args,
        durationMs,
        isError: Boolean(result?.isError),
        ok: sc?.ok ?? !result?.isError,
      });
      return result;
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      toolCalls.push({
        seq: callSeq,
        name,
        args,
        durationMs,
        isError: true,
        ok: false,
        error: err.message,
      });
      return {
        isError: true,
        content: [{ type: 'text', text: err.message }],
        structuredContent: { ok: false, error: err.message },
      };
    }
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
<head><meta charset="utf-8" /><title>MCP Sniff Host</title></head>
<body style="margin:0;padding:0;overflow:hidden;">
  <iframe id="mcp-app-frame" style="width:100vw;height:100vh;border:0;display:block;"></iframe>
  <script>window.__INITIAL_HOST_CONTEXT__ = ${JSON.stringify(hostContext)};</script>
  <script type="module" src="/host.js"></script>
</body>
</html>`);
      return;
    }
    if (url.pathname === '/host.js') {
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(hostJs);
      return;
    }
    if (url.pathname === '/app.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(htmlContent);
      return;
    }
    if (url.pathname === '/__host/tool' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const result = await invokeMcpTool(body.name, body.arguments || {});
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const port = server.address().port;
  const hostUrl = `http://127.0.0.1:${port}/`;

  const executablePath = resolveChromiumPath();
  const browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({ viewport });

  // Zero-error sentinel in both host page and app iframe
  await context.addInitScript(() => {
    window.__sniffRuntimeErrors = [];
    window.addEventListener('error', (event) => {
      const msg = event?.error?.stack || event?.message || String(event);
      window.__sniffRuntimeErrors.push({ kind: 'error', message: msg, ts: Date.now() });
      console.error('[sniff:error]', msg);
    });
    window.addEventListener('unhandledrejection', (event) => {
      const reason = event?.reason;
      const msg = reason?.stack || reason?.message || String(reason);
      window.__sniffRuntimeErrors.push({ kind: 'unhandledrejection', message: msg, ts: Date.now() });
      console.error('[sniff:unhandledrejection]', msg);
    });
  });

  const page = await context.newPage();
  page.on('pageerror', (err) => {
    errors.push({ kind: 'pageerror', message: err.stack || err.message, ts: Date.now() });
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      errors.push({ kind: 'console.error', message: msg.text(), ts: Date.now() });
    }
  });

  await page.goto(hostUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__hostState?.initialized === true, { timeout: 10000 });
  const appFrame = page.frames().find((f) => f.url().endsWith('/app.html'));
  if (!appFrame) throw new Error('host_harness: failed to locate /app.html iframe');

  if (initialToolCall) {
    const initialResult = await invokeMcpTool(initialToolCall.name, initialToolCall.arguments || {});
    await page.evaluate(async ({ args, result }) => {
      await window.__hostBridge.sendToolInput(args);
      await window.__hostBridge.sendToolResult(result);
    }, { args: initialToolCall.arguments || {}, result: initialResult });
  }

  return {
    page,
    frame: appFrame,
    toolCalls,
    errors,
    actions,
    setInterceptor(fn) { activeInterceptor = fn; },
    recordAction(label, extra = {}) {
      actions.push({ label, ts: Date.now(), ...extra });
    },
    async setHostContext(ctx) {
      await page.evaluate((nextCtx) => window.__hostBridge.setHostContext(nextCtx), ctx);
    },
    async triggerToolResult(name, args = {}) {
      const res = await invokeMcpTool(name, args);
      await page.evaluate(async ({ a, r }) => {
        await window.__hostBridge.sendToolInput(a);
        await window.__hostBridge.sendToolResult(r);
      }, { a: args, r: res });
      return res;
    },
    async getFrameRuntimeErrors() {
      return await appFrame.evaluate(() => window.__sniffRuntimeErrors || []);
    },
    async close() {
      await browser.close().catch(() => {});
      await new Promise((done) => server.close(done));
    },
  };
}
