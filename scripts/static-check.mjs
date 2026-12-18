import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const BROWSER_GLOBALS = {
  // ES / Web standard globals
  window: 'readonly',
  self: 'readonly',
  globalThis: 'readonly',
  document: 'readonly',
  location: 'readonly',
  history: 'readonly',
  navigator: 'readonly',
  console: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  requestAnimationFrame: 'readonly',
  cancelAnimationFrame: 'readonly',
  queueMicrotask: 'readonly',
  structuredClone: 'readonly',
  fetch: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  Event: 'readonly',
  CustomEvent: 'readonly',
  MessageEvent: 'readonly',
  ErrorEvent: 'readonly',
  PromiseRejectionEvent: 'readonly',
  ResizeObserver: 'readonly',
  MutationObserver: 'readonly',
  IntersectionObserver: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  Blob: 'readonly',
  File: 'readonly',
  Headers: 'readonly',
  Response: 'readonly',
  Request: 'readonly',
  DOMParser: 'readonly',
  Node: 'readonly',
  Element: 'readonly',
  HTMLElement: 'readonly',
  NodeFilter: 'readonly',
  localStorage: 'readonly',
  sessionStorage: 'readonly',
  crypto: 'readonly',
  atob: 'readonly',
  btoa: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
  Intl: 'readonly',
  performance: 'readonly',
  getComputedStyle: 'readonly',
  matchMedia: 'readonly',
  CSS: 'readonly',
  confirm: 'readonly',
  alert: 'readonly',
  prompt: 'readonly',
};

function loadEslintLinter(root) {
  const candidates = [
    resolve(root, 'mcp/package.json'),
    resolve(defaultRoot, 'mcp/package.json'),
  ];
  for (const pkgPath of candidates) {
    if (!existsSync(pkgPath)) continue;
    try {
      const req = createRequire(pkgPath);
      const { Linter } = req('eslint');
      return Linter;
    } catch {
      // try next candidate
    }
  }
  throw new Error('static-check: eslint is not installed in mcp/node_modules (run npm install --save-dev eslint in mcp/)');
}

export async function runStaticChecks(options = {}) {
  const {
    root = defaultRoot,
    webDir = 'sidecars/tasks/web',
    bridgeEntry = 'mcp/web/bridge.mjs',
    extraScripts = [],
    allowedDynamicIds = [],
  } = options;

  const Linter = loadEslintLinter(root);
  const linter = new Linter({ configType: 'flat' });
  const webRoot = resolve(root, webDir);

  const targets = [];
  const appJs = resolve(webRoot, 'app.js');
  if (existsSync(appJs)) targets.push({ file: appJs, sourceType: 'script' });

  for (const name of ['i18n.mjs', 'notes_format.mjs', 'in_page_search.mjs', 'review_queue.mjs', 'diagnostics.mjs']) {
    const p = resolve(webRoot, name);
    if (existsSync(p)) targets.push({ file: p, sourceType: 'module' });
  }

  const bridgePath = resolve(root, bridgeEntry);
  if (existsSync(bridgePath)) targets.push({ file: bridgePath, sourceType: 'module' });

  for (const extra of extraScripts) {
    const p = resolve(root, extra);
    if (existsSync(p)) targets.push({ file: p, sourceType: 'script' });
  }

  const errors = [];

  for (const { file, sourceType } of targets) {
    const code = await readFile(file, 'utf8');
    const messages = linter.verify(code, [{
      languageOptions: {
        ecmaVersion: 2022,
        sourceType,
        globals: BROWSER_GLOBALS,
      },
      rules: {
        'no-undef': 'error',
        'no-dupe-keys': 'error',
        'no-unreachable': 'error',
      },
    }]);
    for (const msg of messages) {
      if (msg.severity >= 2) {
        errors.push(`${relative(root, file)}:${msg.line}:${msg.column} [${msg.ruleId || 'parse'}] ${msg.message}`);
      }
    }
  }

  // DOM ID Cross-Check: every $('literal') or document.getElementById('literal') must exist in index.html or templates.
  const indexHtmlPath = resolve(webRoot, 'index.html');
  const declaredIds = new Set(allowedDynamicIds);
  const idSources = [indexHtmlPath, appJs, ...extraScripts.map((p) => resolve(root, p))];
  for (const srcPath of idSources) {
    if (!existsSync(srcPath)) continue;
    const text = await readFile(srcPath, 'utf8');
    for (const m of text.matchAll(/\bid\s*=\s*["']([a-zA-Z0-9_-]+)["']/g)) {
      declaredIds.add(m[1]);
    }
    for (const m of text.matchAll(/\bid\s*:\s*["']([a-zA-Z0-9_-]+)["']/g)) {
      declaredIds.add(m[1]);
    }
    for (const m of text.matchAll(/\.id\s*=\s*["']([a-zA-Z0-9_-]+)["']/g)) {
      declaredIds.add(m[1]);
    }
  }

  for (const srcPath of [appJs, ...extraScripts.map((p) => resolve(root, p))]) {
    if (!existsSync(srcPath)) continue;
    const text = await readFile(srcPath, 'utf8');
    const lines = text.split('\n');
    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx];
      for (const m of line.matchAll(/(?:\$|document\.getElementById)\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g)) {
        const id = m[1];
        if (!declaredIds.has(id)) {
          errors.push(`${relative(root, srcPath)}:${idx + 1} [dom-id] Queried DOM id "#${id}" is never declared in index.html or templates`);
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`static-check failed (${errors.length} issue${errors.length === 1 ? '' : 's'}):\n  ${errors.join('\n  ')}`);
  }
  return { checkedFiles: targets.length, declaredIds: declaredIds.size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const extraScripts = [];
  let root = defaultRoot;
  let webDir = 'sidecars/tasks/web';
  let bridgeEntry = 'mcp/web/bridge.mjs';
  for (const arg of args) {
    if (arg.startsWith('--root=')) root = resolve(arg.slice(7));
    else if (arg.startsWith('--web-dir=')) webDir = arg.slice(10);
    else if (arg.startsWith('--bridge-entry=')) bridgeEntry = arg.slice(15);
    else if (arg.startsWith('--extra-script=')) extraScripts.push(arg.slice(15));
  }
  try {
    const res = await runStaticChecks({ root, webDir, bridgeEntry, extraScripts });
    console.log(`static-check: passed (${res.checkedFiles} files, ${res.declaredIds} DOM ids)`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
