import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveProjectFromRepo } from './project_resolver.mjs';
import { HttpResponse, registerTasksRoutes } from './routes.mjs';

const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);

function createBodyError(message, status) {
  return Object.assign(new Error(message), { status });
}

function readJsonBody(req, maxBodyBytes = DEFAULT_MAX_BODY_BYTES) {
  return new Promise((done, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBodyBytes) {
        chunks.length = 0;
        fail(createBodyError('request body too large', 413));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', (err) => fail(err));
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        done({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(createBodyError('invalid json body', 400));
          return;
        }
        done(parsed);
      } catch {
        reject(createBodyError('invalid json body', 400));
      }
    });
  });
}

function applyCors(res, allowCorsOrigin) {
  if (!allowCorsOrigin) return;
  res.setHeader('Access-Control-Allow-Origin', allowCorsOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res, status, payload, isHead = false) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(isHead ? undefined : JSON.stringify(payload));
}

function isResponseLike(value) {
  return value instanceof HttpResponse || (
    value && typeof value === 'object' &&
    value.body !== undefined &&
    ('status' in value || 'contentType' in value || 'headers' in value)
  );
}

function extractRefererConversationId(req) {
  const referer = req?.headers?.referer;
  if (typeof referer !== 'string' || !referer) return '';
  try {
    return (new URL(referer).searchParams.get('conversationId') || '').trim();
  } catch {
    return '';
  }
}

export function createStandaloneApp(options = {}) {
  const routes = new Map();
  const maxBodyBytes = Number.isFinite(options.maxBodyBytes) && options.maxBodyBytes > 0
    ? options.maxBodyBytes
    : DEFAULT_MAX_BODY_BYTES;
  const allowCorsOrigin = typeof options.allowCorsOrigin === 'string' && options.allowCorsOrigin.trim()
    ? options.allowCorsOrigin.trim()
    : '';

  const register = (pathname, method, entry) => {
    const key = String(method || 'GET').toUpperCase();
    let byMethod = routes.get(pathname);
    if (!byMethod) {
      byMethod = new Map();
      routes.set(pathname, byMethod);
    }
    byMethod.set(key, entry);
  };

  const app = {
    config: { conversationId: typeof options.conversationId === 'string' ? options.conversationId.trim() : '' },
    page(pathname, handler) {
      register(pathname, 'GET', { kind: 'page', handler });
    },
    api(pathname, handler, method = 'GET') {
      register(pathname, method, { kind: 'api', handler });
    },
  };

  const inferredCaps = typeof options.onSendAgentMessage === 'function'
    ? { sendMessage: true, newConversation: true }
    : undefined;
  const effectiveHostCapabilities = options.hostCapabilities ?? inferredCaps;
  const effectiveUiConfig = (options.uiConfig || effectiveHostCapabilities)
    ? {
      ...(options.uiConfig || {}),
      ...(effectiveHostCapabilities ? { hostCapabilities: effectiveHostCapabilities } : {}),
    }
    : undefined;

  app.api('/preload.js', (data, req) => {
    const convId = (typeof data?.conversationId === 'string' ? data.conversationId.trim() : '')
      || extractRefererConversationId(req)
      || app.config.conversationId
      || '';
    const safeConvId = JSON.stringify(convId).replace(/</g, '\\u003c');
    return new HttpResponse(`window.sidecar = { conversationId: ${safeConvId} };\n`, {
      contentType: 'application/javascript; charset=utf-8',
      headers: { 'Cache-Control': 'no-store' },
    });
  }, 'GET');

  app.api('/favicon.ico', () => new HttpResponse('', { status: 204 }), 'GET');

  const helpers = registerTasksRoutes(app, {
    ...options,
    Response: options.Response || HttpResponse,
    uiConfig: effectiveUiConfig,
  });

  async function handleRequest(req, res) {
    applyCors(res, allowCorsOrigin);
    const method = String(req.method || 'GET').toUpperCase();
    if (method === 'OPTIONS' && allowCorsOrigin) {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const byMethod = routes.get(url.pathname);
    if (!byMethod) {
      sendJson(res, 404, { ok: false, error: 'not found' }, method === 'HEAD');
      return;
    }

    const lookupMethod = method === 'HEAD' ? 'GET' : method;
    const entry = byMethod.get(lookupMethod);
    if (!entry) {
      res.setHeader('Allow', [...byMethod.keys()].join(', '));
      sendJson(res, 405, { ok: false, error: 'method not allowed' }, method === 'HEAD');
      return;
    }

    const queryData = Object.fromEntries(url.searchParams.entries());
    let data = queryData;
    if (BODY_METHODS.has(method)) {
      try {
        const bodyData = await readJsonBody(req, maxBodyBytes);
        data = { ...queryData, ...bodyData };
      } catch (err) {
        const status = err?.status || 400;
        if (status === 413) res.setHeader('Connection', 'close');
        sendJson(res, status, { ok: false, error: err?.message || 'invalid json body' });
        return;
      }
    }

    try {
      const out = await entry.handler(data, req);
      const isHead = method === 'HEAD';
      if (isResponseLike(out)) {
        const status = out.status ?? 200;
        const headers = { ...(out.headers || {}) };
        if (out.contentType && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) {
          headers['Content-Type'] = out.contentType;
        }
        res.writeHead(status, headers);
        res.end(isHead || status === 204 ? undefined : out.body);
        return;
      }
      if (entry.kind === 'page' && typeof out === 'string') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(isHead ? undefined : out);
        return;
      }
      sendJson(res, 200, out, isHead);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || String(err) }, method === 'HEAD');
    }
  }

  return { app, helpers, handleRequest };
}

function formatHostForUrl(host) {
  const clean = String(host || '127.0.0.1');
  if (clean.includes(':') && !clean.startsWith('[')) return `[${clean}]`;
  return clean;
}

export function createStandaloneServer(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = options.port ?? 0;
  const { app, helpers, handleRequest } = createStandaloneApp(options);
  const server = createServer(handleRequest);
  let boundUrl = '';

  return {
    server,
    app,
    helpers,
    handleRequest,
    url: () => boundUrl,
    start() {
      return new Promise((done, reject) => {
        const onError = (err) => reject(err);
        server.once('error', onError);
        server.listen(port, host, () => {
          server.removeListener('error', onError);
          const addr = server.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          const actualHost = typeof addr === 'object' && addr ? addr.address : host;
          boundUrl = `http://${formatHostForUrl(actualHost)}:${actualPort}`;
          done({ host: actualHost, port: actualPort, url: boundUrl });
        });
      });
    },
    stop() {
      return new Promise((done, reject) => {
        if (!server.listening) {
          done();
          return;
        }
        server.close((err) => (err ? reject(err) : done()));
      });
    },
  };
}

export function parseCliArgs(argv = process.argv.slice(2), env = process.env) {
  const result = {
    help: false,
    host: env.BEADS_TASKS_HOST?.trim() || '127.0.0.1',
    port: env.BEADS_TASKS_PORT !== undefined && env.BEADS_TASKS_PORT.trim() !== ''
      ? Number(env.BEADS_TASKS_PORT.trim())
      : 3456,
    repos: [],
    project: '',
    projectsFile: '',
    title: 'Beads Tasks',
    conversationId: '',
  };

  const valueAfterEq = (arg, prefix) => arg.slice(prefix.length);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      result.help = true;
    } else if (arg.startsWith('--host=')) {
      result.host = valueAfterEq(arg, '--host=').trim();
    } else if (arg === '--host' && i + 1 < argv.length) {
      result.host = argv[++i].trim();
    } else if (arg.startsWith('--port=')) {
      result.port = Number(valueAfterEq(arg, '--port=').trim());
    } else if (arg === '--port' && i + 1 < argv.length) {
      result.port = Number(argv[++i].trim());
    } else if (arg.startsWith('--repo=')) {
      const val = valueAfterEq(arg, '--repo=').trim();
      if (val) result.repos.push(resolve(val));
    } else if (arg === '--repo' && i + 1 < argv.length) {
      const val = argv[++i].trim();
      if (val) result.repos.push(resolve(val));
    } else if (arg.startsWith('--project=')) {
      result.project = valueAfterEq(arg, '--project=').trim();
    } else if (arg === '--project' && i + 1 < argv.length) {
      result.project = argv[++i].trim();
    } else if (arg.startsWith('--projects-file=')) {
      result.projectsFile = resolve(valueAfterEq(arg, '--projects-file=').trim());
    } else if (arg === '--projects-file' && i + 1 < argv.length) {
      result.projectsFile = resolve(argv[++i].trim());
    } else if (arg.startsWith('--title=')) {
      result.title = valueAfterEq(arg, '--title=').trim() || result.title;
    } else if (arg === '--title' && i + 1 < argv.length) {
      result.title = argv[++i].trim() || result.title;
    } else if (arg.startsWith('--conversation-id=')) {
      result.conversationId = valueAfterEq(arg, '--conversation-id=').trim();
    } else if (arg === '--conversation-id' && i + 1 < argv.length) {
      result.conversationId = argv[++i].trim();
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (!Number.isInteger(result.port) || result.port < 0 || result.port > 65535) {
    throw new Error(`Invalid port: ${result.port} (must be an integer between 0 and 65535)`);
  }
  if (!result.host) {
    throw new Error('Invalid host: must be non-empty');
  }
  return result;
}

const USAGE = `Usage: node sidecars/tasks/standalone.mjs [options]

Options:
  --host=<addr>            Bind address (default: BEADS_TASKS_HOST or 127.0.0.1)
  --port=<num>             Bind port, 0 for ephemeral (default: BEADS_TASKS_PORT or 3456)
  --repo=<path>            Add a Beads repository (repeatable)
  --project=<id>           Default project hint for printed URL
  --projects-file=<path>   Override projects.json path
  --title=<text>           Page title (default: Beads Tasks)
  --conversation-id=<id>   Default conversation id for /preload.js
  -h, --help               Show this help
`;

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = parseCliArgs();
  if (args.help) {
    process.stdout.write(USAGE);
    process.exit(0);
  }
  const extraProjects = args.repos.map((repo) => deriveProjectFromRepo(repo));
  const srv = createStandaloneServer({
    host: args.host,
    port: args.port,
    defaultTitle: args.title,
    conversationId: args.conversationId,
    extraProjects: extraProjects.length ? extraProjects : undefined,
    projectDeps: args.projectsFile ? { projectsFile: args.projectsFile } : undefined,
  });
  const info = await srv.start();
  const query = new URLSearchParams();
  if (args.project) query.set('project', args.project);
  else if (args.repos.length > 0) query.set('repo', args.repos[0]);
  const urlWithHint = query.toString() ? `${info.url}/?${query}` : info.url;
  console.log(`Beads Tasks standalone server listening on ${urlWithHint}`);

  const shutdown = () => {
    srv.stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
