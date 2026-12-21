(() => {
  const formatBeadNotesForDisplay = window.__tasksUiExt?.formatNotes ||
    window.__tasksNotesFormat?.formatBeadNotesForDisplay ||
    ((notes) => typeof notes === 'string' ? notes.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '') : '');
  const inPageSearch = window.__tasksInPageSearch || {
    MAX_FIND_MARKS: 2000,
    normalizeFindQuery: (raw) => String(raw ?? '').trim(),
    splitTextByMatches: (text) => ({ segments: text ? [{ text: String(text), matched: false }] : [], truncated: false }),
    nextMatchIndex: (cur, total, delta = 1) => {
      if (!total || total <= 0) return -1;
      if (cur < 0 || cur >= total) return delta < 0 ? total - 1 : 0;
      return (((cur + delta) % total) + total) % total;
    },
    shouldHandleFindShortcut: () => null,
  };
  const {
    MAX_FIND_MARKS,
    normalizeFindQuery,
    splitTextByMatches,
    nextMatchIndex,
    shouldHandleFindShortcut,
  } = inPageSearch;
  const $ = (id) => document.getElementById(id);
  const bridge = window.__tasksMcpBridge;
  const ext = window.__tasksUiExt || {};
  if (window.__tasksUiConfig?.title) { document.title = window.__tasksUiConfig.title; $('view-title').textContent = window.__tasksUiConfig.title; }
  const apiFetch = bridge ? bridge.fetch.bind(bridge) : window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;

  // Shared project color palette
  const PROJECT_COLORS = [
    '#5b9dff',
    '#f0a44a',
    '#5fd0a6',
    '#d879e3',
    '#f26d6d',
    '#4fc4d8',
    '#b7c95b',
    '#a991f7',
  ];

  const INLINE_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/i;
  const initialParams = new URLSearchParams(location.search);
  const state = {
    id: (initialParams.get('id') || '').trim(),
    ids: parseIds(initialParams.get('ids')),
    title: (initialParams.get('title') || '').trim(),
    repo: (initialParams.get('repo') || '').trim(),
    project: (initialParams.get('project') || '').trim(),
    conversationId: window.sidecar?.conversationId || initialParams.get('conversationId') || '',
    projects: [],
    activeProjectId: '',
    batchStatusFilter: '',
    mcpInline: false,
    inlineExpandedDetail: false,
    inlineOrigin: null,
    inlineSource: null,
    inlineSearchOpen: false,
    inlineSearchValue: '',
    inlineContextAttached: false,
    listStatusFilter: '',
    listType: (initialParams.get('view') === 'epics' || initialParams.get('type') === 'epic') ? 'epic' : '',
    showEmptyEpics: false,
    epicChildFilter: '',
    listQuery: '',
    surface: '',
    boardLayout: '',
    boardMode: 'beads',
    boardPriorities: [],
    boardTypes: [],
    boardEnv: 'all',
    boardShowDeferred: false,
    boardShowEphemeral: false,
    boardLoadAllClosed: false,
    showDoneEpics: false,
    selectedEpicId: '',
    waveChainFocusId: '',
    waveShowClosed: false,
    inspectorId: '',
    busy: false,
    settingsOpen: false,
    settings: { version: 1, emitSidecarLinks: true, locale: 'auto' },
    settingsPath: '',
  };

  const diagnostics = (typeof window !== 'undefined' && window.__tasksDiagnostics?.createDiagnosticsTracker)
    ? window.__tasksDiagnostics.createDiagnosticsTracker({
        getStateSummary: () => ({
          id: state.id,
          inspectorId: state.inspectorId,
          project: state.project || state.activeProjectId,
          surface: state.surface,
          boardLayout: state.boardLayout,
          boardMode: state.boardMode,
          mcpInline: state.mcpInline,
        }),
        report: (entry) => apiFetch('/api/diagnostics', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(entry),
        }),
      })
    : {
        recordBreadcrumb() {},
        emitEvent() {},
        installGlobalHandlers() {},
        armBlankWatchdog() {},
        disarmBlankWatchdog() {},
        getSnapshot() { return { eventCount: 0, events: [], breadcrumbs: [] }; },
        exportText() { return '{}'; },
      };
  diagnostics.installGlobalHandlers();
  if (typeof window !== 'undefined') window.__tasksDiagnosticsInstance = diagnostics;

  const i18n = window.__tasksI18n;
  let locale = 'en';
  let t = i18n.createTranslator(locale);
  function applyLocale() {
    locale = i18n.resolveLocale({ setting: state.settings.locale, hostLocale: bridge?.getHostContext?.()?.locale, configLocale: window.__tasksUiConfig?.locale, navigatorLocale: navigator.language });
    t = i18n.createTranslator(locale);
    document.documentElement.lang = locale;
    const fields = {
      'project-select': { 'aria-label': t('选择项目') }, 'btn-find': { title: t('页内搜索 (⌘F / Ctrl+F)'), 'aria-label': t('页内搜索') },
      'btn-home': { title: t('项目任务总览') }, 'btn-epics': { title: t('Epics') }, 'btn-refresh': { title: t('刷新') }, 'btn-settings': { title: t('设置'), 'aria-label': t('设置') },
      'find-bar': { 'aria-label': t('页内搜索') }, 'find-input': { placeholder: t('页内搜索…'), 'aria-label': t('页内搜索关键词') },
      'btn-find-clear': { title: t('清空关键词'), 'aria-label': t('清空关键词') }, 'btn-find-filter': { title: t('仅显示包含匹配项的任务卡片') },
      'btn-find-prev': { title: t('上一处 (Shift+Enter)'), 'aria-label': t('上一处') }, 'btn-find-next': { title: t('下一处 (Enter)'), 'aria-label': t('下一处') },
      'btn-find-close': { title: t('关闭页内搜索 (Esc)'), 'aria-label': t('关闭页内搜索') },
    };
    for (const [id, attrs] of Object.entries(fields)) for (const [attr, key] of Object.entries(attrs)) $(id)?.setAttribute(attr, t(key));
    $('btn-home').querySelector('.btn-label').textContent = t('总览');
    if ($('btn-epics')) $('btn-epics').querySelector('.btn-label').textContent = t('Epics');
    $('btn-refresh').querySelector('.btn-label').textContent = t('刷新');
    $('btn-find-filter').textContent = t('仅匹配');
    renderProjectSelector();
  }
  window.addEventListener('tasks-host-context', () => {
    if (state.settings.locale !== 'auto') return;
    const old = locale;
    applyLocale();
    if (old !== locale) void renderCurrentView();
  });
  const { queueNeighbors, shouldHandleQueueShortcut, shouldRestoreSavedQueue } = window.__tasksReviewQueue;
  const storageKey = window.__tasksUiConfig?.storageKey || 'beads-tasks-review-queue';
  let queue = { ids: [], metaById: {}, source: 'batch', title: '', project: '', repo: '', visitedIds: [] };
  const visitedIds = new Set();
  const detailCache = new Map();
  const inflightItemRequests = new Map();
  const cacheVersions = new Map();
  let detailRequestSeq = 0;
  let viewRequestSeq = 0;
  let scopeRefreshPending = false;
  let initialQueuePending = !initialParams.has('ids') && Boolean(state.id);
  let restoredQueue = null;
  let restoredQueueProject = '';
  let lastDetailId = '';
  let listPosition = null;
  let lastViewedId = '';
  let restorePosition = false;
  let visibleItems = [];
  let visibleSource = '';
  let boardMutatedHandler = null;
  let boardOpenInspectorHandler = null;

  function saveQueue() {
    queue.visitedIds = [...visitedIds];
    queue.conversationId = state.conversationId;
    queue.activeProjectId = state.activeProjectId;
    if (bridge) { void bridge.saveReviewQueue(queue).catch(() => {}); return; }
    try { sessionStorage.setItem(storageKey, JSON.stringify(queue)); } catch { /* storage may be unavailable */ }
  }

  function restoreQueue(params) {
    let saved;
    if (typeof bridge !== 'undefined' && bridge) saved = restoredQueue;
    else { try { saved = JSON.parse(sessionStorage.getItem(storageKey)); } catch { return; } }
    if (!params.has('ids') && shouldRestoreSavedQueue(saved, { id: state.id, project: state.project, repo: state.repo, conversationId: state.conversationId, activeProjectId: state.activeProjectId })) {
      queue = saved;
      restoredQueue = saved;
      restoredQueueProject = saved.project || saved.activeProjectId || '';
      if (saved.source === 'batch') state.ids = saved.batchIds || saved.ids;
      state.title = saved.title || '';
      for (const id of saved.visitedIds || []) visitedIds.add(id);
    }
  }

  function discardConflictingRestoredQueue(data) {
    if (queue !== restoredQueue || !restoredQueue) return false;
    const queueProject = restoredQueueProject;
    const detailProject = data.project?.id;
    if (!queueProject || !detailProject || queueProject === detailProject) return false;
    queue = { ids: [], metaById: {}, source: 'list', visitedIds: [] };
    restoredQueue = null;
    state.ids = [];
    state.title = '';
    visitedIds.clear();
    try { sessionStorage.removeItem(storageKey); } catch { /* storage may be unavailable */ }
    return true;
  }

  function cacheKey(id) { return `${state.conversationId}::${state.project}::${state.activeProjectId}::${state.repo}::${id}`; }
  function rememberItem(item) {
    const task = item.taskDetail?.task || item.relatedTasks?.[0] || item.task;
    queue.metaById[item.id] = { id: item.id, title: item.bead?.title || item.title || task?.title || item.id, status: item.bead?.status || item.status || task?.status || '', priority: item.bead?.priority ?? item.priority ?? null };
  }
  function cacheItem(item, key = cacheKey(item.id)) {
    detailCache.set(key, { data: item, fetchedAt: Date.now() });
    rememberItem(item);
  }
  function getCachedDetail(id, maxAgeMs = 30000) {
    if (!id) return null;
    const entry = detailCache.get(cacheKey(id));
    if (!entry || !entry.data || entry.data.ok === false) return null;
    if (Date.now() - entry.fetchedAt >= maxAgeMs) return null;
    return entry.data;
  }
  function fetchDetail(id, force = false) {
    const key = cacheKey(id);
    if (!force && inflightItemRequests.has(key)) return inflightItemRequests.get(key);
    if (force) cacheVersions.set(key, (cacheVersions.get(key) || 0) + 1);
    const version = cacheVersions.get(key) || 0;
    const request = requestJson(`/api/item?${buildScopeQuery({ id, force: force ? 1 : '' })}`).then((data) => {
      if ((cacheVersions.get(key) || 0) === version) detailCache.set(key, { data, fetchedAt: Date.now() });
      return data;
    }).finally(() => { if (inflightItemRequests.get(key) === request) inflightItemRequests.delete(key); });
    inflightItemRequests.set(key, request);
    return request;
  }
  function prefetchNeighbors(id) {
    const { prev, next } = queueNeighbors(id, queue);
    for (const neighbor of [prev, next]) {
      if (!neighbor) continue;
      const cached = detailCache.get(cacheKey(neighbor));
      if (!cached || Date.now() - cached.fetchedAt >= 30000) void fetchDetail(neighbor).catch(() => {});
    }
  }
  function activateQueue(items, source) {
    const ids = items.map((item) => item.id);
    queue = { ids, metaById: {}, source, title: state.title, project: state.project, repo: state.repo, batchIds: source === 'batch' ? [...state.ids] : [], visitedIds: [...visitedIds] };
    items.forEach(rememberItem);
    saveQueue();
  }
  function openFromList(id) {
    const visibleIds = new Set([...$('app-root').querySelectorAll('[data-open-id]:not(.find-card-hidden)')].map((card) => card.dataset.openId));
    const filtered = visibleItems.filter((item) => visibleIds.has(item.id));
    const items = filtered.length ? filtered : visibleItems;
    if (!items.length) {
      if (id) jumpToItem(id);
      return;
    }
    listPosition = { windowY: window.scrollY, rootY: $('app-root').scrollTop };
    activateQueue(items, visibleSource);
    jumpToItem(id || items.find((item) => !visitedIds.has(item.id))?.id || items[0].id);
  }
  function jumpToItem(id) {
    if (!id) return;
    state.id = id;
    syncUrl();
    void renderCurrentView();
  }
  function backToList() {
    if (queue.source === 'epic' && queue.parentEpicId) {
      const parentId = queue.parentEpicId;
      lastViewedId = state.id;
      state.id = parentId;
      state.ids = [];
      queue = { ids: [], metaById: {}, source: 'list', visitedIds: [] };
      syncUrl();
      void renderCurrentView();
      return;
    }
    lastViewedId = state.id;
    state.id = '';
    if (queue.source === 'list') state.ids = [];
    else if (queue.batchIds?.length) state.ids = [...queue.batchIds];
    restorePosition = true;
    syncUrl();
    void renderCurrentView();
  }
  function restoreListPosition() {
    if (!restorePosition) return;
    restorePosition = false;
    const card = [...$('app-root').querySelectorAll('[data-open-id]')].find((el) => el.dataset.openId === lastViewedId);
    if (card) {
      card.classList.add('is-last-viewed');
      setTimeout(() => card.classList.remove('is-last-viewed'), 2200);
    }
    if (listPosition) {
      $('app-root').scrollTop = listPosition.rootY;
      window.scrollTo(0, listPosition.windowY);
    }
    card?.scrollIntoView({ block: 'nearest' });
  }
  if (state.ids.length) queue = { ...queue, ids: [...state.ids], batchIds: [...state.ids], title: state.title, project: state.project, repo: state.repo };

  const findState = {
    open: false,
    query: '',
    filterCards: false,
    marks: [],
    activeIndex: -1,
    truncated: false,
    composing: false,
  };

  function parseIds(raw) {
    if (!raw) return [];
    const seen = new Set();
    const out = [];
    for (const part of String(raw).split(',')) {
      const s = part.trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function projectColorFor(projectId) {
    const id = String(projectId ?? '');
    if (!id) return PROJECT_COLORS[0];
    let hash = 0;
    for (let i = 0; i < id.length; i += 1) {
      hash = (hash * 31 + id.charCodeAt(i)) % 1000003;
    }
    return PROJECT_COLORS[hash % PROJECT_COLORS.length];
  }

  function statusClass(status) {
    const s = String(status || '').toLowerCase().replace(/[^a-z0-9_]/g, '_');
    return `st-${s || 'unknown'}`;
  }

  function eventToneClass(val) {
    const s = String(val || '').toLowerCase();
    if (['working', 'running', 'dispatching', 'in_progress', 'active'].includes(s)) return 'ev-working';
    if (['blocked', 'needs_human', 'waiting_approval', 'action', 'deferred'].includes(s)) return 'ev-warn';
    if (['done', 'closed', 'review', 'approved'].includes(s)) return 'ev-ok';
    if (['failed', 'error', 'cancelled', 'invalid'].includes(s)) return 'ev-err';
    return 'ev-muted';
  }

  function fmtTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString(locale, { hour12: false });
  }

  function formatShortTime(iso) {
    if (!iso) return '';
    const ms = typeof iso === 'number' ? (iso > 1e12 ? iso : iso * 1000) : Date.parse(String(iso));
    if (Number.isNaN(ms)) return String(iso);
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function formatElapsed(iso) {
    if (!iso) return '';
    const ms = typeof iso === 'number' ? (iso > 1e12 ? iso : iso * 1000) : Date.parse(String(iso));
    if (Number.isNaN(ms)) return '';
    const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (sec < 60) return `${sec}s`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ${sec % 60}s`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ${min % 60}m`;
    return `${Math.floor(hr / 24)}d ${hr % 24}h`;
  }

  function sanitizeLinkUrl(rawUrl) {
    const trimmed = String(rawUrl || '').trim();
    if (/^(https?:\/\/|sidecar:\/\/)/i.test(trimmed)) {
      return trimmed;
    }
    return '';
  }

  function formatInlineMarkdown(escapedText) {
    const codeTokens = [];
    let out = escapedText.replace(/`([^`\n]+)`/g, (_m, code) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${code}</code>`);
      return `@@INLINE_CODE_${idx}@@`;
    });

    out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label, rawHref) => {
      const unescapedHref = rawHref
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
      const safe = sanitizeLinkUrl(unescapedHref);
      if (!safe) return `${label} (${rawHref})`;
      return `<a href="${esc(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });

    out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');

    out = out.replace(/@@INLINE_CODE_(\d+)@@/g, (_m, idx) => codeTokens[Number(idx)] ?? '');
    return out;
  }

  function renderMarkdown(raw) {
    const src = String(raw ?? '').replace(/\r\n?/g, '\n');
    if (!src.trim()) return '';

    const codeBlocks = [];
    const tokenized = src.replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_m, lang, code) => {
      const idx = codeBlocks.length;
      const cls = lang ? ` class="lang-${esc(lang)}"` : '';
      codeBlocks.push(`<pre><code${cls}>${esc(code.replace(/\n$/, ''))}</code></pre>`);
      return `\n@@CODE_BLOCK_${idx}@@\n`;
    });

    const lines = tokenized.split('\n');
    const html = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      const blockMatch = /^@@CODE_BLOCK_(\d+)@@$/.exec(trimmed);
      if (blockMatch) {
        html.push(codeBlocks[Number(blockMatch[1])] || '');
        i += 1;
        continue;
      }

      if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
        html.push('<hr />');
        i += 1;
        continue;
      }

      const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (hMatch) {
        const level = hMatch[1].length;
        html.push(`<h${level}>${formatInlineMarkdown(esc(hMatch[2]))}</h${level}>`);
        i += 1;
        continue;
      }

      if (/^>\s?/.test(trimmed)) {
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          quoteLines.push(formatInlineMarkdown(esc(lines[i].trim().replace(/^>\s?/, ''))));
          i += 1;
        }
        html.push(`<blockquote>${quoteLines.join('<br />')}</blockquote>`);
        continue;
      }

      if (/^[-*]\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
          items.push(`<li>${formatInlineMarkdown(esc(lines[i].trim().replace(/^[-*]\s+/, '')))}</li>`);
          i += 1;
        }
        html.push(`<ul>${items.join('')}</ul>`);
        continue;
      }

      if (/^\d+\.\s+/.test(trimmed)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          items.push(`<li>${formatInlineMarkdown(esc(lines[i].trim().replace(/^\d+\.\s+/, '')))}</li>`);
          i += 1;
        }
        html.push(`<ol>${items.join('')}</ol>`);
        continue;
      }

      const paraLines = [];
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (
          !curTrim ||
          /^@@CODE_BLOCK_(\d+)@@$/.test(curTrim) ||
          /^(-{3,}|\*{3,})$/.test(curTrim) ||
          /^(#{1,4})\s+/.test(curTrim) ||
          /^>\s?/.test(curTrim) ||
          /^[-*]\s+/.test(curTrim) ||
          /^\d+\.\s+/.test(curTrim)
        ) {
          break;
        }
        paraLines.push(formatInlineMarkdown(esc(cur)));
        i += 1;
      }
      if (paraLines.length) {
        html.push(`<p>${paraLines.join('<br />')}</p>`);
      }
    }

    return html.join('');
  }

  function buildScopeQuery(extra = {}) {
    const q = new URLSearchParams();
    if (state.conversationId) q.set('conversationId', state.conversationId);
    if (state.project) q.set('project', state.project);
    if (state.repo) q.set('repo', state.repo);
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null && String(v) !== '') {
        q.set(k, String(v));
      }
    }
    return q.toString();
  }

  if (!bridge) window.addEventListener('message', (event) => {
    const cssVariables = event.data?.payload?.cssVariables;
    if (event.data?.type !== 'theme-change' || !cssVariables || typeof cssVariables !== 'object' ||
        ![Object.prototype, null].includes(Object.getPrototypeOf(cssVariables))) return;
    try { writeViewStorage(`${storageKey}:theme`, JSON.stringify({ cssVariables, dataTheme: document.documentElement.dataset.theme || '' })); } catch { /* storage may be unavailable */ }
  });

  function viewStorageKey(suffix = 'view') {
    return `${storageKey}:${suffix}:${state.conversationId || '_default'}`;
  }

  function readViewStorage(key) {
    try { const value = sessionStorage.getItem(key); if (value != null) return value; } catch { /* unavailable */ }
    try { if (typeof localStorage !== 'undefined') return localStorage.getItem(key); } catch { /* unavailable */ }
    return null;
  }

  function writeViewStorage(key, value) {
    try { sessionStorage.setItem(key, value); } catch { /* unavailable */ }
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(key, value); } catch { /* unavailable */ }
  }

  function saveViewPaint() {
    if (bridge) return;
    try {
      const badge = $('project-badge');
      const nav = $('batch-nav');
      const serialized = JSON.stringify({
        conversationId: state.conversationId,
        title: $('view-title')?.textContent || '',
        projectBadgeText: badge?.textContent || '',
        projectBadgeHidden: badge?.classList.contains('hidden') ?? true,
        projectBadgeColor: badge?.style?.getPropertyValue('--project-color') || '',
        batchNavHtml: nav?.innerHTML || '',
        batchNavHidden: nav?.classList.contains('hidden') ?? true,
        appRootHtml: $('app-root')?.innerHTML || '',
        settingsPressed: $('btn-settings')?.getAttribute('aria-pressed') || 'false',
      });
      writeViewStorage(viewStorageKey('view-paint'), new Blob([serialized]).size <= 256 * 1024 ? serialized : 'null');
    } catch { /* storage may be unavailable */ }
  }

  function saveViewScroll() {
    if (bridge || !state.id || state.settingsOpen) return;
    try { writeViewStorage(viewStorageKey('scroll'), JSON.stringify({ id: state.id, scrollY: window.scrollY || 0, rootScrollTop: $('app-root')?.scrollTop || 0 })); } catch { /* storage may be unavailable */ }
  }

  function readViewScroll() {
    try {
      const saved = JSON.parse(readViewStorage(viewStorageKey('scroll')));
      return saved?.id === state.id ? saved : null;
    } catch { return null; }
  }

  function saveView() {
    if (bridge) return;
    const { id, ids, title, project, repo, settingsOpen, activeProjectId, projects, listStatusFilter, listType, showEmptyEpics, listQuery, batchStatusFilter, conversationId } = state;
    try { writeViewStorage(viewStorageKey(), JSON.stringify({ id, ids, title, project, repo, settingsOpen, activeProjectId, projects, listStatusFilter, listType, showEmptyEpics, listQuery, batchStatusFilter, conversationId })); } catch { /* storage may be unavailable */ }
  }

  function saveViewData(snapshot) {
    if (bridge) return;
    try {
      const serialized = JSON.stringify(snapshot);
      if (new Blob([serialized]).size <= 512 * 1024) writeViewStorage(viewStorageKey('view-data'), serialized);
      else writeViewStorage(viewStorageKey('view-data'), 'null');
    } catch { /* storage may be unavailable */ }
  }

  function restoreView() {
    let saved;
    try { saved = JSON.parse(readViewStorage(viewStorageKey())); } catch { return; }
    if (!saved || String(saved.conversationId || '') !== String(state.conversationId || '')) return;
    state.id = typeof saved.id === 'string' ? saved.id : '';
    state.ids = Array.isArray(saved.ids) ? saved.ids.filter(id => typeof id === 'string') : [];
    state.title = typeof saved.title === 'string' ? saved.title : '';
    state.project = typeof saved.project === 'string' ? saved.project : '';
    state.repo = typeof saved.repo === 'string' ? saved.repo : '';
    state.settingsOpen = Boolean(saved.settingsOpen);
    state.activeProjectId = typeof saved.activeProjectId === 'string' ? saved.activeProjectId : '';
    state.projects = Array.isArray(saved.projects) ? saved.projects : [];
    state.listStatusFilter = typeof saved.listStatusFilter === 'string' ? saved.listStatusFilter : '';
    state.listType = typeof saved.listType === 'string' ? saved.listType : '';
    state.showEmptyEpics = Boolean(saved.showEmptyEpics);
    state.listQuery = typeof saved.listQuery === 'string' ? saved.listQuery : '';
    state.batchStatusFilter = typeof saved.batchStatusFilter === 'string' ? saved.batchStatusFilter : '';
    initialQueuePending = !state.ids.length && Boolean(state.id);
    if (state.ids.length) queue = { ids: [...state.ids], batchIds: [...state.ids], metaById: {}, source: 'batch', title: state.title, project: state.project, repo: state.repo, visitedIds: [] };
  }

  function syncUrl() {
    if (bridge) return;
    saveView();
    const q = new URLSearchParams();
    if (state.id) q.set('id', state.id);
    if (state.ids.length && !(state.id && queue.ids.includes(state.id))) q.set('ids', state.ids.join(','));
    if (!state.id && !state.ids.length && state.listType === 'epic') q.set('view', 'epics');
    if (state.title) q.set('title', state.title);
    if (state.project) q.set('project', state.project);
    if (state.repo) q.set('repo', state.repo);
    const search = q.toString();
    history.replaceState(null, '', search ? `${location.pathname}?${search}` : location.pathname);
  }

  function setRefreshing(active) {
    const btn = $('btn-refresh');
    const icon = btn?.querySelector('.btn-icon');
    if (icon) {
      icon.classList.toggle('is-spinning', Boolean(active));
    }
  }

  let toastTimer = null;
  function showToast(msg, kind = 'ok') {
    const el = $('toast');
    el.textContent = msg;
    el.className = `toast ${kind === 'err' ? 'toast-err' : 'toast-ok'}`;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.className = 'toast hidden';
    }, 3500);
  }

  async function requestJson(url, options = {}) {
    const shortUrl = String(url).split('?')[0];
    diagnostics.recordBreadcrumb('api', { url: shortUrl, method: options.method || 'GET' });
    const res = await apiFetch(url, options);
    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      diagnostics.recordBreadcrumb('api_parse_err', { url: shortUrl, status: res.status });
      throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    if (!res.ok || parsed?.ok === false) {
      const err = new Error(parsed?.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = parsed;
      diagnostics.recordBreadcrumb('api_err', { url: shortUrl, status: res.status, error: err.message });
      throw err;
    }
    return parsed;
  }

  async function postJson(url, body) {
    return requestJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        conversationId: state.conversationId,
        project: state.project,
        repo: state.repo,
        ...body,
      }),
    });
  }

  function resolveCopyTarget(params) {
    const raw = (params.get('clip') || params.get('copy') || params.get('©') || '').trim();
    if (!raw) return '';
    if (raw === '1' || raw.toLowerCase() === 'true') {
      return (params.get('id') || '').trim();
    }
    if (/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(raw)) {
      return raw;
    }
    return '';
  }

  function isCopyOnlyNavigation(params) {
    return Boolean(resolveCopyTarget(params)) && !(params.get('id') || '').trim() && !(params.get('ids') || '').trim();
  }

  async function writeClipboardViaNative(text) {
    await postJson('/api/clipboard', { text });
  }

  async function copyText(text, triggerEl = null, label = t('已复制'), options = {}) {
    if (!text) return false;
    const preferNative = Boolean(options?.preferNative);
    const channels = preferNative
      ? [() => writeClipboardViaNative(text), () => navigator.clipboard.writeText(text)]
      : [() => navigator.clipboard.writeText(text), () => writeClipboardViaNative(text)];

    let copied = false;
    const errors = [];
    for (const writeFn of channels) {
      try {
        await writeFn();
        copied = true;
        break;
      } catch (err) {
        errors.push(err?.message || String(err));
      }
    }

    if (!copied) {
      console.error('[tasks] clipboard copy failed:', errors);
      showToast(t('复制失败，请手动选中复制'), 'err');
      return false;
    }

    showToast(`${label}: ${text.length > 72 ? `${text.slice(0, 69)}…` : text}`, 'ok');
    if (triggerEl) {
      if (!triggerEl.dataset.origHtml) {
        const clone = triggerEl.cloneNode(true);
        for (const m of clone.querySelectorAll('mark.find-mark')) {
          m.replaceWith(document.createTextNode(m.textContent || ''));
        }
        clone.normalize();
        triggerEl.dataset.origHtml = clone.innerHTML;
      }
      if (triggerEl._copyTimer) clearTimeout(triggerEl._copyTimer);
      const origText = triggerEl.textContent.trim();
      if (origText.endsWith('⎘')) {
        triggerEl.textContent = origText.replace(/⎘$/, '✓');
      } else {
        triggerEl.textContent = '✓';
      }
      triggerEl._copyTimer = setTimeout(() => {
        if (triggerEl.isConnected && triggerEl.dataset.origHtml) {
          triggerEl.innerHTML = triggerEl.dataset.origHtml;
        }
      }, 1500);
    }
    return true;
  }

  function renderProjectSelector() {
    const sel = $('project-select');
    if (!state.projects.length) {
      sel.innerHTML = `<option value="">${t('默认项目')}</option>`;
      return;
    }
    const current = (state.project && state.projects.some((p) => p.id === state.project) ? state.project : '')
      || state.activeProjectId
      || state.projects[0]?.id
      || '';
    sel.innerHTML = state.projects
      .map((p) => `<option value="${esc(p.id)}" ${p.id === current ? 'selected' : ''}>${esc(p.name)}</option>`)
      .join('');
  }

  function applyProjectsMeta(meta) {
    if (!Array.isArray(meta?.projects)) return;
    state.projects = meta.projects;
    state.activeProjectId = meta.activeProjectId || '';
    renderProjectSelector();
  }

  function renderProjectBadge(projectInfo) {
    if (!projectInfo?.name) return '';
    const color = projectColorFor(projectInfo.id || projectInfo.name);
    return `<span class="badge project-chip" style="--proj-color:${esc(color)}"><span class="project-dot"></span>${esc(projectInfo.name)}</span>`;
  }

  function renderStatusBadge(status, extraText = '') {
    const label = extraText || status || 'unknown';
    return `<span class="badge ${statusClass(status)}"><span class="status-dot"></span>${esc(label)}</span>`;
  }

  function renderPriorityBadge(priority) {
    if (priority === null || priority === undefined || priority === '') return '';
    const n = Number(priority);
    const cls = Number.isInteger(n) && n >= 0 && n <= 4 ? `prio-${n}` : 'prio-3';
    return `<span class="badge ${cls}">P${esc(priority)}</span>`;
  }

  function labelClass(lbl) {
    const s = String(lbl || '');
    const extensionClass = ext.classifyLabel?.(s);
    if (extensionClass) return extensionClass;
    if (s === 'needs-review') return 'lbl-review';
    if (s.startsWith('env:')) return 'lbl-env';
    if (s === 'ephemeral' || s === 'wip') return 'lbl-ephemeral';
    return 'lbl-default';
  }

  function buildCardChips(labels = [], options = {}) {
    const chips = options.projectInfo?.name ? [renderProjectBadge(options.projectInfo)] : [];
    const result = ext.buildExtraChips?.({ labels, ...options }, { esc }) || {};
    chips.push(...(result.chips || []));
    for (const label of result.labels || labels) chips.push(`<span class="chip ${labelClass(label)}">${esc(label)}</span>`);
    return chips.join('');
  }

  function syncStickyOffsets() {
    if (typeof document === 'undefined') return;
    const topbar = document.querySelector?.('.topbar');
    const topbarHeight = topbar ? Math.floor(topbar.getBoundingClientRect().height) : 0;
    document.documentElement?.style?.setProperty('--rt-topbar-height', `${topbarHeight}px`);
    const toolbar = document.querySelector?.('#app-root .toolbar-stack');
    const toolbarHeight = toolbar ? Math.ceil(toolbar.getBoundingClientRect().height) : 0;
    document.documentElement?.style?.setProperty('--rt-toolbar-height', `${toolbarHeight}px`);
  }

  function syncToolbarStuck() {
    if (typeof document === 'undefined') return;
    const toolbar = document.querySelector?.('#app-root .toolbar-stack');
    if (!toolbar) return;
    const scrollTop = Math.max(window.scrollY || 0, $('app-root')?.scrollTop || 0);
    toolbar.classList.toggle('is-stuck', scrollTop > 4);
  }

  function isBoardKanbanActive() {
    const isBoardSurface = state.boardLayout === 'board' || (state.boardLayout === '' && state.surface === 'board');
    if (!isBoardSurface) return false;
    return (
      !state.mcpInline &&
      !state.settingsOpen &&
      !state.id &&
      !state.ids.length &&
      state.listType !== 'epic'
    );
  }

  function syncBoardBodyClass() {
    if (typeof document === 'undefined' || !document.body?.classList) return;
    document.body.classList.toggle('is-board-kanban', isBoardKanbanActive());
  }

  function renderHeader(titleText, projectInfo) {
    syncBoardBodyClass();
    $('view-title').textContent = titleText || 'Tasks';
    const epicsActive = !state.settingsOpen && !state.id && !state.ids.length && (state.listType === 'epic' || (isBoardKanbanActive() && state.boardMode === 'epics'));
    $('btn-epics')?.setAttribute('aria-pressed', String(epicsActive));
    const badge = $('project-badge');
    const sel = $('project-select');
    const selectedName = sel.selectedOptions[0]?.textContent;
    if (projectInfo?.name && projectInfo.id !== sel.value && projectInfo.name !== selectedName) {
      const color = projectColorFor(projectInfo.id || projectInfo.name);
      badge.style.setProperty('--proj-color', color);
      badge.innerHTML = `<span class="project-dot"></span>${esc(projectInfo.name)}`;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }

    const batchNav = $('batch-nav');
    if (state.id && queue.ids.includes(state.id)) {
      const { index, total, prev, next, visitedCount } = queueNeighbors(state.id, queue);
      const backLabel = queue.source === 'epic' && queue.parentEpicId
        ? `← ${esc(queue.parentEpicId)} (${total})`
        : `← ${queue.source === 'list' ? t('总览') : t('列表')} (${total})`;
      batchNav.classList.remove('hidden');
      batchNav.innerHTML = `
        <div class="queue-head"><div class="batch-nav-group">
          <button type="button" class="btn btn-xs" id="btn-back-batch">${backLabel}</button>
          <span class="muted">${index + 1} / ${total} · ${t('已看')} ${visitedCount}</span>
        </div><div class="batch-nav-group">
          <button type="button" class="btn btn-xs" id="btn-prev-item" title="← / [" ${prev ? '' : 'disabled'}>‹ ${t('上一条')}</button>
          <button type="button" class="btn btn-xs" id="btn-next-item" title="→ / ]" ${next ? '' : 'disabled'}>${t('下一条')} ›</button>
        </div></div>
        <div class="queue-rail">${queue.ids.map((id) => `<button type="button" class="btn btn-xs mono ${id === state.id ? 'is-active' : visitedIds.has(id) ? 'is-visited' : ''}" data-queue-id="${esc(id)}" title="${esc(queue.metaById?.[id]?.title || id)}">${id === state.id ? '● ' : visitedIds.has(id) ? '✓ ' : ''}${esc(id.length > 20 ? `${id.slice(0, 17)}…` : id)}</button>`).join('')}</div>`;
      $('btn-back-batch').onclick = backToList;
      $('btn-prev-item').onclick = () => jumpToItem(prev);
      $('btn-next-item').onclick = () => jumpToItem(next);
      for (const btn of batchNav.querySelectorAll('[data-queue-id]')) btn.onclick = () => jumpToItem(btn.dataset.queueId);
      batchNav.querySelector('.queue-rail .is-active')?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    } else {
      batchNav.classList.add('hidden');
      batchNav.innerHTML = '';
    }
    if (typeof syncStickyOffsets === 'function') syncStickyOffsets();
  }

  function renderCardIdBadges({ beadId = '', taskId = '', fallbackId = '' }) {
    const badges = [];
    if (beadId) {
      badges.push(`<button type="button" class="id-badge" data-copy="${esc(beadId)}" title="${t('点击复制 Bead ID')}">${esc(beadId)} ⎘</button>`);
    }
    if (taskId) {
      const label = beadId ? `#${taskId.slice(0, 8)}` : `#${taskId}`;
      badges.push(`<button type="button" class="id-badge-task" data-copy="${esc(taskId)}" title="${t('点击复制 Task ID')}">${esc(label)} ⎘</button>`);
    }
    if (!badges.length && fallbackId) {
      badges.push(`<button type="button" class="id-badge" data-copy="${esc(fallbackId)}" title="${t('点击复制 ID')}">${esc(fallbackId)} ⎘</button>`);
    }
    return badges.join('');
  }

  function bindCardListInteractions(container) {
    if (!container) return;
    for (const btn of container.querySelectorAll('[data-copy]')) {
      btn.onclick = (e) => {
        e.stopPropagation();
        copyText(btn.getAttribute('data-copy') || '', btn);
      };
    }
    for (const btn of container.querySelectorAll('[data-jump-id]')) {
      btn.onclick = (e) => {
        e.stopPropagation();
        const targetId = btn.getAttribute('data-jump-id') || '';
        if (targetId) jumpToItem(targetId);
      };
    }
    const openCard = (card) => {
      openFromList(card.getAttribute('data-open-id') || '');
    };
    for (const card of container.querySelectorAll('[data-open-id]')) {
      card.onclick = (e) => {
        if (e.target?.closest?.('[data-copy], [data-jump-id]')) return;
        openCard(card);
      };
      card.onkeydown = (e) => {
        if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          openCard(card);
        }
      };
    }
  }

  function inlineParts(item) {
    const bead = item.bead || {};
    const detail = item.taskDetail || {};
    const task = detail.task || item.relatedTasks?.[0] || item.task || {};
    const steps = Array.isArray(detail.steps) ? detail.steps : [];
    const total = steps.length || task.steps_total || 0;
    const done = steps.length ? steps.filter((step) => step.status === 'done').length : (task.steps_done || 0);
    const current = steps.find((step) => ['running', 'waiting_approval', 'needs_human', 'failed'].includes(step.status));
    return { bead, detail, task, steps, total, done, current, id: item.id || bead.id || task.id || '', title: bead.title || task.title || item.title || t('(无标题)') };
  }

  function buildTaskContextSummary(item) {
    const { bead, task, steps, id, title } = inlineParts(item);
    const truncate = (value, limit, suffix) => typeof value === 'string' && value.length > limit ? `${value.slice(0, limit)}${suffix}` : value;
    return [
      `## ${id}: ${title}`,
      t('状态: {status} · 优先级: {priority}', { status: bead.status || task.status || 'unknown', priority: bead.priority ?? 'unknown' }),
      bead.description && `### ${t('Description')}\n${truncate(bead.description, 800, t('…（完整内容请查看任务详情）'))}`,
      bead.acceptance_criteria && `### ${t('Acceptance Criteria')}\n${truncate(bead.acceptance_criteria, 500, '…')}`,
      ...(ext.buildConversationPromptExtras?.(item, { inlineParts }) || []),
    ].filter(Boolean).join('\n\n');
  }

  function inlineSummary(item) {
    return buildTaskContextSummary(item);
  }

  function inlinePreview(item) {
    const { bead } = inlineParts(item);
    const description = bead.description || item.summary || '';
    return `${description ? `<div class="inline-description">${esc(description)}</div>` : ''}${ext.renderInlineMeta?.(item, { inlineParts, esc, renderStatusBadge }) || ''}`;
  }

  function inlineActions(container, item, { fullLink = false } = {}) {
    const caps = bridge.getHostCapabilities() || {};
    const add = (label, action) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-xs';
      button.textContent = label;
      button.onclick = async (event) => {
        event.stopPropagation();
        try { const result = await action(); if (result !== false) showToast(result?.conversationId ? t('已新开后台会话 ({id})', { id: result.conversationId }) : t('操作成功')); }
        catch (err) { showToast(err.message, 'err'); }
      };
      container.append(button);
    };
    if (caps.updateModelContext) {
      add(t('附到对话'), async () => { await bridge.updateModelContext(inlineSummary(item)); state.inlineContextAttached = true; renderActions(); return false; });
      if (state.inlineContextAttached) add(t('清除上下文'), async () => { await bridge.clearModelContext(); state.inlineContextAttached = false; renderActions(); return false; });
    }
    if (caps.message) {
      add(t('发到当前对话'), () => bridge.sendMessage(`${t('请继续处理任务：')}\n${inlineSummary(item)}`));
      add(t('新开会话'), () => bridge.sendMessage(`${t('请继续处理任务：')}\n${inlineSummary(item)}`, { newConversation: true }));
    }
    ext.collectInlineActions?.(item, { inlineParts, bridge, fullLink, add });
    add(fullLink ? t('在卡片内看完整详情') : t('展开完整详情'), () => {
      if (!state.id) state.inlineSource = inlineSnapshot();
      state.id = item.id;
      state.inlineExpandedDetail = true;
      if (fullLink) void renderCurrentView({ force: true });
      else renderDetailItem(item);
      return false;
    });
    function renderActions() { container.replaceChildren(); inlineActions(container, item, { fullLink }); }
  }

  function inlineLine(item) {
    const { bead, task, id, title } = inlineParts(item);
    return `${renderStatusBadge(bead.status || task.status || item.status || 'unknown')}${renderPriorityBadge(bead.priority ?? item.priority)}<span class="inline-id mono">${esc(id)}</span><button type="button" class="btn btn-xs inline-copy" data-copy="${esc(id)}" aria-label="${t('复制 ID')}" title="${t('复制 ID')}">⎘</button><span class="inline-title" title="${esc(title)}">${esc(title)}</span>${ext.renderInlineProgress?.(item, { inlineParts }) || ''}`;
  }

  function bindInlineCopy(root) {
    for (const button of root.querySelectorAll('[data-copy]')) button.onclick = (event) => { event.stopPropagation(); copyText(button.dataset.copy, button); };
  }

  function inlineSnapshot() {
    return { view: state.id ? 'detail' : state.ids.length ? 'batch' : 'list', id: state.id, ids: [...state.ids], title: state.title, status: state.listStatusFilter, query: state.listQuery };
  }

  function restoreInlineView(snapshot) {
    if (!snapshot) return;
    state.id = snapshot.id || '';
    state.ids = [...snapshot.ids];
    state.title = snapshot.title;
    state.listStatusFilter = snapshot.status;
    state.listQuery = snapshot.query;
    state.inlineSearchValue = snapshot.query;
    state.inlineSearchOpen = false;
    state.inlineExpandedDetail = false;
    state.inlineSource = null;
    void renderCurrentView();
  }

  function inlineControls() {
    const current = inlineSnapshot();
    const origin = state.inlineOrigin;
    const changed = origin && (current.view !== origin.view || current.id !== origin.id || current.ids.join('\n') !== origin.ids.join('\n') || (current.view === 'list' && (current.status !== origin.status || current.query !== origin.query)));
    return `<div class="inline-controls">${changed ? `<button type="button" class="btn btn-xs inline-back">← ${t('返回')}</button>` : ''}${current.view !== 'list' ? `<button type="button" class="btn btn-xs inline-show-list">${t('列表')}</button>` : ''}<button type="button" class="btn btn-xs inline-search-toggle" title="${t('搜索 / 直达 Beads ID')}" aria-label="${t('搜索 / 直达 Beads ID')}">🔍</button><button type="button" class="btn btn-xs inline-refresh" title="${t('刷新')}" aria-label="${t('刷新')}">↻</button></div>`;
  }

  function inlineSearchBar() {
    const visible = state.inlineSearchOpen || (!state.id && !state.ids.length && state.listQuery);
    return `<div class="inline-search-bar${visible ? '' : ' hidden'}"><input class="inline-search-input" type="search" placeholder="${t('输入 Beads ID 直达，或关键词搜索…')}" value="${esc(state.inlineSearchValue)}" /><button type="button" class="btn btn-xs inline-search-submit">${t('打开/搜索')}</button><button type="button" class="btn btn-xs inline-search-list">${t('搜列表')}</button><button type="button" class="btn btn-xs inline-search-close" aria-label="${t('关闭搜索')}">×</button></div>`;
  }

  function bindInlineControls(root) {
    const bar = root.querySelector('.inline-search-bar');
    const input = bar.querySelector('input');
    const submit = bar.querySelector('.inline-search-submit');
    const listSearch = (q) => {
      state.id = ''; state.ids = []; state.listQuery = q; state.inlineSearchValue = q;
      state.inlineExpandedDetail = false; state.inlineSearchOpen = false;
      void renderCurrentView();
    };
    const close = () => {
      state.inlineSearchOpen = false;
      if (!state.id && !state.ids.length && state.listQuery) listSearch('');
      else bar.classList.add('hidden');
    };
    root.querySelector('.inline-back')?.addEventListener('click', () => restoreInlineView(state.inlineOrigin));
    root.querySelector('.inline-show-list')?.addEventListener('click', () => {
      state.id = ''; state.ids = []; state.inlineExpandedDetail = false; state.inlineSearchOpen = false;
      void renderCurrentView();
    });
    root.querySelector('.inline-refresh').onclick = () => renderCurrentView({ force: true });
    root.querySelector('.inline-search-toggle').onclick = () => {
      if (!bar.classList.contains('hidden')) { close(); return; }
      state.inlineSearchOpen = true; bar.classList.remove('hidden'); input.focus();
    };
    input.oninput = () => { state.inlineSearchValue = input.value; };
    bar.querySelector('.inline-search-close').onclick = close;
    bar.querySelector('.inline-search-list').onclick = () => listSearch(input.value.trim());
    submit.onclick = async () => {
      const q = input.value.trim();
      if (!q) {
        if (!state.id && !state.ids.length) listSearch('');
        else showToast(t('请输入 ID 或关键词'), 'err');
        return;
      }
      if (!INLINE_ID_RE.test(q)) { listSearch(q); return; }
      submit.disabled = true;
      const seq = viewRequestSeq;
      try {
        const data = await requestJson(`/api/item?${buildScopeQuery({ id: q })}`);
        if (seq !== viewRequestSeq) return;
        if (data && data.ok !== false && (data.bead || data.taskDetail || data.relatedTasks?.length)) {
          detailCache.set(cacheKey(q), { data, fetchedAt: Date.now() });
          if (!state.id) state.inlineSource = inlineSnapshot();
          state.id = q; state.ids = []; state.inlineExpandedDetail = false; state.inlineSearchOpen = false;
          void renderCurrentView();
          return;
        }
      } catch (err) {
        if (seq !== viewRequestSeq) return;
        if (err.status !== 404 && err.data?.ok !== false) { showToast(err.message, 'err'); return; }
      } finally { submit.disabled = false; }
      listSearch(q);
      showToast(t('未找到精确 ID，已按关键词搜索列表'));
    };
    input.onkeydown = (event) => {
      if (event.key === 'Enter') { event.preventDefault(); if (!submit.disabled) void submit.onclick(); }
      if (event.key === 'Escape') { event.preventDefault(); close(); }
    };
    if (state.inlineSearchOpen) input.focus();
  }

  function inlineRows(items) {
    return `<div class="inline-list">${items.length ? items.map((item, index) => `<div class="inline-row-wrap"><div class="inline-row" role="button" tabindex="0" aria-expanded="false" data-index="${index}">${inlineLine(item)}</div><div class="inline-row-expand hidden">${inlinePreview(item)}<div class="inline-actions"></div></div></div>`).join('') : `<div class="empty-state">${t('没有匹配的任务')}</div>`}</div>`;
  }

  function bindInlineRows(root, items) {
    bindInlineCopy(root);
    for (const row of root.querySelectorAll('.inline-row')) {
      const item = items[Number(row.dataset.index)];
      const expand = row.nextElementSibling;
      const actions = expand.querySelector('.inline-actions');
      const open = document.createElement('button');
      open.type = 'button'; open.className = 'btn btn-xs'; open.textContent = t('打开单卡');
      open.onclick = () => { state.inlineSource = inlineSnapshot(); state.id = item.id; state.ids = []; state.inlineExpandedDetail = false; void renderCurrentView(); };
      actions.append(open);
      inlineActions(actions, item, { fullLink: true });
      const toggle = () => { expand.classList.toggle('hidden'); row.setAttribute('aria-expanded', String(!expand.classList.contains('hidden'))); };
      row.onclick = toggle;
      row.onkeydown = (event) => { if (event.target === row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); toggle(); } };
    }
  }

  function renderInlineCard(item) {
    const root = $('app-root');
    root.innerHTML = `<section class="inline-card"><div class="inline-card-line">${inlineLine(item)}${inlineControls()}</div>${inlineSearchBar()}${inlinePreview(item)}<div class="inline-actions"></div></section>`;
    bindInlineCopy(root);
    bindInlineControls(root);
    inlineActions(root.querySelector('.inline-actions'), item);
  }

  function renderInlineBatch(data) {
    const root = $('app-root');
    const counts = Object.entries(data.counts || {}).filter(([key, value]) => !['total', 'found'].includes(key) && typeof value === 'number' && value > 0);
    root.innerHTML = `<div class="inline-header"><strong>${esc(state.title || t('本轮任务'))}</strong><span class="badge chip-neutral">${esc(data.counts?.total ?? data.items.length)}</span>${counts.map(([key, value]) => `<span class="badge chip-neutral">${esc(key)} ${value}</span>`).join('')}${inlineControls()}</div>${inlineSearchBar()}${inlineRows(data.items)}${data.missing?.length ? `<div class="inline-meta">${t('未找到')}: ${data.missing.map((item) => esc(item.id)).join(', ')}</div>` : ''}`;
    bindInlineControls(root);
    bindInlineRows(root, data.items);
  }

  function renderInlineList(data) {
    const root = $('app-root');
    const items = data.items || [];
    const statuses = ['', 'open', 'in_progress', 'blocked', 'closed'];
    root.innerHTML = `<div class="inline-header"><strong>${t('任务列表')}</strong><span class="badge chip-neutral">${esc(data.total ?? data.counts?.total ?? items.length)}</span>${inlineControls()}</div>${inlineSearchBar()}<div class="inline-filters">${statuses.map((status) => `<button type="button" class="btn btn-xs ${state.listStatusFilter === status ? 'active' : ''}" data-inline-status="${status}">${status || t('全部')}</button>`).join('')}${state.listQuery ? `<button type="button" class="btn btn-xs inline-clear-query">${esc(state.listQuery)} ×</button>` : ''}</div>${inlineRows(items)}`;
    bindInlineControls(root);
    bindInlineRows(root, items);
    for (const button of root.querySelectorAll('[data-inline-status]')) button.onclick = () => { state.listStatusFilter = button.dataset.inlineStatus; void loadListView(); };
    root.querySelector('.inline-clear-query')?.addEventListener('click', () => { state.listQuery = ''; state.inlineSearchValue = ''; void loadListView(); });
  }

  function renderBatchCard(item) {
    const b = item.bead;
    const td = item.taskDetail;
    const task = td?.task || item.relatedTasks?.[0] || null;
    const beadId = b?.id || '';
    const taskId = task?.id || '';
    const idBadgesHtml = renderCardIdBadges({ beadId, taskId, fallbackId: item.id });
    const title = b?.title || task?.title || t('(无标题)');
    const status = b?.status || task?.status || 'unknown';
    const labels = Array.isArray(b?.labels) ? b.labels : [];
    const steps = Array.isArray(td?.steps) ? td.steps : [];
    const curStep = steps.find((s) => ['running', 'waiting_approval', 'needs_human', 'failed'].includes(s.status)) || steps[steps.length - 1] || null;
    const stepsDone = steps.length ? steps.filter((s) => s.status === 'done').length : (task?.steps_done ?? 0);
    const stepsTotal = steps.length || (task?.steps_total ?? 0);
    const ts = b?.updated_at || task?.updated_at || b?.created_at || task?.created_at || '';

    const modelVal = ext.resolveDispatchModelLabel?.(b, task, steps, item.dispatchModel?.label || '') || '';
    const parentId = b?.parent || '';
    const parentType = item.parentInfo?.issue_type || '';
    const parentTitle = item.parentInfo?.title || '';
    const parentChipText = parentType === 'epic' ? `↑ Epic: ${parentId}` : `↑ ${parentId}`;
    const parentChipTip = `${t('查看 Epic')}: ${parentId}${parentTitle ? ` · ${parentTitle}` : ''}`;
    const epicStats = item.epicStats || null;
    const chipsHtml = buildCardChips(labels, {
      projectInfo: item.project,
      formula: task?.formula_name || '',
      env: task?.resolved_env || '',
      model: modelVal,
      taskStatus: task?.status || '',
      beadStatus: b?.status || '',
    });

    return `
      <div class="task-card" role="button" tabindex="0" data-open-id="${esc(item.id)}">
        ${visitedIds.has(item.id) ? `<span class="visited-badge">${t('已看')}</span>` : ''}
        <div class="task-card-top">
          <div class="meta-row">
            ${b?.ephemeral ? '<span class="chip lbl-ephemeral">ephemeral</span>' : ''}
            ${renderPriorityBadge(b?.priority)}
            ${idBadgesHtml}
            ${b?.issue_type ? `<span class="chip chip-neutral">${esc(b.issue_type)}</span>` : ''}
            ${parentId ? `<button type="button" class="chip chip-epic-link mono" data-jump-id="${esc(parentId)}" title="${esc(parentChipTip)}">${esc(parentChipText)}</button>` : ''}
          </div>
          <div class="meta-row">
            ${renderStatusBadge(status)}
            ${task && b && task.status !== b.status ? renderStatusBadge(task.status, `task:${task.status}`) : ''}
            ${ts ? `<span class="task-card-time">${esc(formatShortTime(ts))}</span>` : ''}
          </div>
        </div>
        <div class="task-card-title">${esc(title)}</div>
        ${item.summary ? `<div class="task-card-summary">${esc(String(item.summary).slice(0, 160))}</div>` : ''}
        ${chipsHtml ? `<div class="meta-row">${chipsHtml}</div>` : ''}
        ${b?.issue_type === 'epic' && epicStats ? renderEpicProgressHtml(epicStats) : ''}
        ${ext.renderCardExtras?.(item, { esc }) || ''}
      </div>
    `;
  }

  async function loadBatchView({ force = false } = {}) {
    const seq = ++viewRequestSeq;
    const ids = [...state.ids];
    const requestQuery = buildScopeQuery({ ids: ids.join(','), force: force ? 1 : '' });
    renderHeader(state.title || `${t('本轮任务列表')} (${state.ids.length})`, null);
    const root = $('app-root');
    clearFindStateForLoading();
    root.innerHTML = `<div class="card-list">${ids.map((id) => `<div class="task-card is-skeleton"><span class="id-badge">${esc(id)}</span><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`).join('')}</div>`;
    if (!state.mcpInline) openFindBar({ captureSelection: false });
    setRefreshing(true);
    try {
      const data = await requestJson(`/api/batch?${requestQuery}`);
      if (seq !== viewRequestSeq) return;
      applyProjectsMeta(data);
      renderHeader(state.title || `${t('本轮任务列表')} (${data.counts?.found || 0}/${data.counts?.total || state.ids.length})`, data.primaryProject);

      data.items.forEach((item) => cacheItem(item));
      renderBatchViewData(data);
      saveView();
      saveViewData({ kind: 'batch', ids: [...state.ids], title: state.title, project: state.project, repo: state.repo, data });
    } catch (err) {
      if (seq !== viewRequestSeq) return;
      applyProjectsMeta(err?.data);
      clearFindStateForLoading();
      root.innerHTML = `<div class="empty-state is-error">${t('批量加载失败')}: ${esc(err.message)}</div>`;
    } finally {
      if (seq === viewRequestSeq) setRefreshing(false);
    }
  }

  function renderBatchViewData(data) {
    const root = $('app-root');
    if (state.mcpInline) {
      renderInlineBatch(data);
      return;
    }
    const renderFiltered = () => {
        const items = data.items.filter((it) => {
          if (!state.batchStatusFilter) return true;
          const st = it.bead?.status || it.taskDetail?.task?.status || '';
          return st === state.batchStatusFilter;
        });

        visibleItems = items;
        visibleSource = 'batch';
        const statuses = ['open', 'in_progress', 'blocked', 'deferred', 'closed'];
        const filterTabs = [
          `<button type="button" class="segment-tab ${state.batchStatusFilter === '' ? 'active' : ''}" data-batch-st="">${t('全部')} <span class="seg-count">${data.items.length}</span></button>`,
          ...statuses
            .filter((s) => (data.counts?.[s] || 0) > 0)
            .map((s) => `<button type="button" class="segment-tab ${state.batchStatusFilter === s ? 'active' : ''}" data-batch-st="${s}">${s} <span class="seg-count">${data.counts[s]}</span></button>`),
        ].join('');

        const missingHtml = data.missing?.length
          ? `
            <div class="section-block">
              <div class="section-head"><span class="section-title">${t('未找到的 ID')} (${data.missing.length})</span></div>
              <div class="panel-box panel-box-tight">
                <div class="meta-row">${data.missing.map((m) => `<button type="button" class="badge st-failed mono chip-btn" data-copy="${esc(m.id)}" title="${esc(m.error)} ${t('（点击复制）')}">${esc(m.id)} ⎘</button>`).join('')}</div>
              </div>
            </div>
          `
          : '';

        root.innerHTML = `
          <div class="toolbar-stack">
            <div class="toolbar">
              <div class="segment-tabs segment-tabs-status" role="tablist">${filterTabs}</div>
              ${items.length ? `<button type="button" class="btn btn-review-list toolbar-action-end" id="btn-review-list">${t('逐条查看 ▶')}</button>` : ''}
            </div>
          </div>
          ${items.length ? `<div class="card-list">${items.map(renderBatchCard).join('')}</div>` : `<div class="empty-state">${t('当前筛选条件下无匹配任务')}</div>`}
          ${missingHtml}
        `;

        for (const btn of root.querySelectorAll('[data-batch-st]')) {
          btn.onclick = () => {
            state.batchStatusFilter = btn.getAttribute('data-batch-st') || '';
            saveView();
            renderFiltered();
          };
        }
        bindCardListInteractions(root);
        if ($('btn-review-list')) $('btn-review-list').onclick = () => openFromList('');
        syncInPageFind({ scroll: false });
        restoreListPosition();
        if (typeof syncStickyOffsets === 'function') syncStickyOffsets();
        if (typeof syncToolbarStuck === 'function') syncToolbarStuck();
        saveViewPaint();
      };

    renderFiltered();
  }

  function renderEpicProgressHtml(stats, { showBreakdown = false } = {}) {
    if (!stats || typeof stats.total !== 'number') return '';
    const total = Math.max(0, Number(stats.total) || 0);
    const closed = Math.max(0, Number(stats.closed) || 0);
    const pct = typeof stats.pct === 'number'
      ? Math.max(0, Math.min(100, stats.pct))
      : (total > 0 ? Math.round((closed / total) * 100) : 0);
    const fillCls = pct === 100 ? 'pf-ok' : '';
    const countsParts = [];
    if (showBreakdown) {
      if (stats.in_progress) countsParts.push(`in_progress ${stats.in_progress}`);
      if (stats.open) countsParts.push(`open ${stats.open}`);
      if (stats.blocked) countsParts.push(`blocked ${stats.blocked}`);
      if (stats.deferred) countsParts.push(`deferred ${stats.deferred}`);
    }
    return `
      <div class="progress-wrap">
        <div class="progress-head">
          <span class="progress-step-label mono">${closed}/${total} (${pct}%)${countsParts.length ? ` · ${esc(countsParts.join(' · '))}` : ''}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill ${fillCls}" style="width:${pct}%"></div>
        </div>
      </div>
    `;
  }

  function isEpicItemDone(ep) {
    if (!ep) return false;
    if (ep.status === 'closed') return true;
    const stats = ep.epic_stats;
    return Boolean(stats && stats.total > 0 && stats.closed >= stats.total);
  }

  function isEpicItemEmpty(ep) {
    const stats = ep?.epic_stats;
    return stats ? stats.total <= 0 : false;
  }

  function renderEpicCard(it) {
    const stats = it.epic_stats || { total: 0, closed: 0, pct: it.status === 'closed' ? 100 : 0 };
    const total = Math.max(0, Number(stats.total) || 0);
    const closed = Math.max(0, Number(stats.closed) || 0);
    const pct = typeof stats.pct === 'number'
      ? Math.max(0, Math.min(100, stats.pct))
      : (total > 0 ? Math.round((closed / total) * 100) : (it.status === 'closed' ? 100 : 0));
    const fillCls = pct === 100 ? 'pf-ok' : '';
    const chipsHtml = buildCardChips(it.labels || [], { beadStatus: it.status || '' });
    const breakdown = [];
    if (stats.in_progress) breakdown.push(`in_progress ${stats.in_progress}`);
    if (stats.open) breakdown.push(`open ${stats.open}`);
    if (stats.blocked) breakdown.push(`blocked ${stats.blocked}`);
    if (stats.deferred) breakdown.push(`deferred ${stats.deferred}`);

    return `
      <div class="task-card epic-card" role="button" tabindex="0" data-open-id="${esc(it.id)}">
        ${visitedIds.has(it.id) ? `<span class="visited-badge">${t('已看')}</span>` : ''}
        <div class="task-card-top">
          <div class="meta-row">
            ${renderPriorityBadge(it.priority)}
            ${renderCardIdBadges({ beadId: it.id })}
            ${renderStatusBadge(it.status)}
          </div>
          <div class="meta-row">
            <span class="epic-card-stats mono">${closed}/${total} (${pct}%)</span>
          </div>
        </div>
        <div class="task-card-title">${esc(it.title)}</div>
        <div class="progress-wrap epic-card-progress">
          <div class="progress-track epic-progress-track">
            <div class="progress-fill ${fillCls}" style="width:${pct}%"></div>
          </div>
        </div>
        ${(chipsHtml || breakdown.length || it.updated_at) ? `
          <div class="epic-card-foot">
            <div class="meta-row">
              ${breakdown.map((text) => `<span class="chip chip-neutral mono">${esc(text)}</span>`).join('')}
              ${chipsHtml}
            </div>
            ${it.updated_at ? `<span class="task-card-time">${esc(formatShortTime(it.updated_at))}</span>` : ''}
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderListCard(it) {
    if (state.listType === 'epic' || it.issue_type === 'epic') {
      if (state.listType === 'epic') return renderEpicCard(it);
    }
    const task = it.task;
    const isTaskOnly = it.kind === 'task' && !it.id.includes('-');
    const idBadgesHtml = renderCardIdBadges(
      task && it.kind === 'both'
        ? { beadId: it.id, taskId: task.id }
        : isTaskOnly
          ? { taskId: it.id }
          : { beadId: it.id },
    );

    const chipsHtml = buildCardChips(it.labels || [], {
      formula: task?.formula_name || (it.kind === 'task' ? it.issue_type : ''),
      env: task?.resolved_env || '',
      model: it.dispatch_model_label || '',
      taskStatus: task?.status || '',
      beadStatus: it.status || '',
    });

    return `
      <div class="task-card" role="button" tabindex="0" data-open-id="${esc(it.id)}">
        ${visitedIds.has(it.id) ? `<span class="visited-badge">${t('已看')}</span>` : ''}
        <div class="task-card-top">
          <div class="meta-row">
            ${renderPriorityBadge(it.priority)}
            ${idBadgesHtml}
            ${it.issue_type && it.kind !== 'task' ? `<span class="chip chip-neutral">${esc(it.issue_type)}</span>` : ''}
            ${it.parent ? `<button type="button" class="chip chip-epic-link mono" data-jump-id="${esc(it.parent)}" title="${esc(`${t('查看 Epic')}: ${it.parent}${it.parent_title ? ` · ${it.parent_title}` : ''}`)}">${esc(it.parent_type === 'epic' ? `↑ Epic: ${it.parent}` : `↑ ${it.parent}`)}</button>` : ''}
          </div>
          <div class="meta-row">
            ${renderStatusBadge(it.status)}
            ${task && it.kind === 'both' && task.status !== it.status ? renderStatusBadge(task.status, `task:${task.status}`) : ''}
            ${it.updated_at ? `<span class="task-card-time">${esc(formatShortTime(it.updated_at))}</span>` : ''}
          </div>
        </div>
        <div class="task-card-title">${esc(it.title)}</div>
        ${it.summary ? `<div class="task-card-summary">${esc(String(it.summary).slice(0, 160))}</div>` : ''}
        ${chipsHtml ? `<div class="meta-row">${chipsHtml}</div>` : ''}
        ${it.issue_type === 'epic' && it.epic_stats ? renderEpicProgressHtml(it.epic_stats) : ''}
        ${ext.renderCardExtras?.(it, { esc }) || ''}
      </div>
    `;
  }

  async function loadListView({ force = false } = {}) {
    if (state.mcpInline) {
      const seq = ++viewRequestSeq;
      const root = $('app-root');
      root.innerHTML = `<div class="empty-state">${t('加载中…')}</div>`;
      setRefreshing(true);
      try {
        const data = await requestJson(`/api/list?${buildScopeQuery({ status: state.listType === 'epic' ? 'all' : state.listStatusFilter, type: state.listType, q: state.listQuery, limit: state.listType === 'epic' ? 100 : 40, force: force ? 1 : '' })}`);
        if (seq !== viewRequestSeq) return;
        applyProjectsMeta(data);
        renderInlineList(data);
      } catch (err) {
        if (seq !== viewRequestSeq) return;
        applyProjectsMeta(err?.data);
        root.innerHTML = `<div class="empty-state is-error">${t('列表加载失败')}: ${esc(err.message)}</div>`;
      } finally { if (seq === viewRequestSeq) setRefreshing(false); }
      return;
    }
    await renderListViewFromSnapshot(null, force);
  }

  function renderListViewFromSnapshot(snapshot, force = false) {
    if (findState.open && !normalizeFindQuery(findState.query)) closeFindBar({ restoreFocus: false });
    ++viewRequestSeq;
    const isEpicsMode = state.listType === 'epic';
    renderHeader(isEpicsMode ? t('Epics') : t('项目任务总览'), null);
    const root = $('app-root');
    const statuses = isEpicsMode
      ? [
          { value: '', label: t('进行中') },
          { value: 'done', label: t('已完成') },
          { value: 'all', label: t('全部') },
        ]
      : [
          { value: '', label: t('全部') },
          { value: 'open', label: 'open' },
          { value: 'in_progress', label: 'in_progress' },
          { value: 'blocked', label: 'blocked' },
          { value: 'deferred', label: 'deferred' },
          { value: 'closed', label: 'closed' },
        ];

    if (typeof isBoardKanbanActive === 'function' && isBoardKanbanActive()) {
      renderBoardKanbanView(snapshot, force);
      return;
    }

    root.innerHTML = `
      <div class="toolbar-stack">
        <div class="toolbar">
          <div class="search-box">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5"></circle>
              <path d="M10.5 10.5L14 14"></path>
            </svg>
            <input id="search-input" class="search-input" type="search" placeholder="${isEpicsMode ? t('搜索 Epic ID / 标题 / 标签…') : t('搜索 ID / 标题 / 标签…')}" value="${esc(state.listQuery)}" />
            <button id="btn-clear-search" class="search-clear ${state.listQuery ? '' : 'hidden'}" type="button" title="${t('清除搜索')}">
              <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round">
                <path d="M4 4l8 8M12 4l-8 8"></path>
              </svg>
            </button>
          </div>
          <button id="btn-search" class="btn btn-primary btn-search" type="button">${t('搜索')}</button>
        </div>
        <div class="toolbar">
          <div id="list-mode-tabs" class="segment-tabs segment-tabs-mode" role="tablist">
            <button type="button" class="segment-tab ${!isEpicsMode ? 'active' : ''}" data-list-type="">${t('任务')}</button>
            <button type="button" class="segment-tab ${isEpicsMode ? 'active' : ''}" data-list-type="epic">${t('Epics')}</button>
          </div>
          <div id="status-tabs" class="segment-tabs segment-tabs-status" role="tablist">
            ${statuses.map((s) => `<button type="button" class="segment-tab ${state.listStatusFilter === s.value ? 'active' : ''}" data-list-st="${s.value}">${s.label}</button>`).join('')}
          </div>
          ${isEpicsMode ? `<label class="epic-toggle-label"><input type="checkbox" id="chk-show-empty-epics" ${state.showEmptyEpics ? 'checked' : ''} /><span>${t('显示 0 子任务')}</span></label>` : ''}
          ${state.surface === 'board' && !isEpicsMode ? `<button type="button" class="btn btn-xs" id="btn-switch-board" title="${t('看板')}">${t('看板')}</button>` : ''}
          <button type="button" class="btn btn-review-list hidden toolbar-action-end" id="btn-review-list">${t('逐条查看 ▶')}</button>
        </div>
      </div>
      <div id="list-container"></div>
    `;
    const switchBoardBtn = $('btn-switch-board');
    if (switchBoardBtn) {
      switchBoardBtn.onclick = () => {
        state.boardLayout = 'board';
        syncBoardBodyClass();
        void renderCurrentView();
      };
    }
    if (typeof syncStickyOffsets === 'function') syncStickyOffsets();
    if (typeof syncToolbarStuck === 'function') syncToolbarStuck();

    let lastEpicsData = snapshot || null;

    const fetchAndRender = async (forceRefresh = false) => {
      const seq = ++viewRequestSeq;
      const requestQuery = buildScopeQuery({
        status: isEpicsMode ? 'all' : state.listStatusFilter,
        type: state.listType,
        q: state.listQuery,
        limit: isEpicsMode ? 100 : 40,
        force: forceRefresh ? 1 : '',
      });
      const container = $('list-container');
      clearFindStateForLoading();
      container.innerHTML = `<div class="empty-state">${t('加载中…')}</div>`;
      setRefreshing(true);
      try {
        const data = await requestJson(`/api/list?${requestQuery}`);
        if (seq !== viewRequestSeq) return;
        if (isEpicsMode) lastEpicsData = data;
        renderListData(data);
        saveView();
        saveViewData({ kind: 'list', project: state.project, repo: state.repo, listStatusFilter: state.listStatusFilter, listType: state.listType, listQuery: state.listQuery, data });
      } catch (err) {
        if (seq !== viewRequestSeq) return;
        applyProjectsMeta(err?.data);
        clearFindStateForLoading();
        container.innerHTML = `<div class="empty-state is-error">${t('列表加载失败')}: ${esc(err.message)}</div>`;
      } finally {
        if (seq === viewRequestSeq) setRefreshing(false);
      }
    };

    const searchInput = $('search-input');
    const clearBtn = $('btn-clear-search');
    const syncClearBtn = () => {
      clearBtn.classList.toggle('hidden', !searchInput.value.trim());
    };

    searchInput.oninput = syncClearBtn;
    clearBtn.onclick = () => {
      searchInput.value = '';
      state.listQuery = '';
      syncClearBtn();
      fetchAndRender();
    };
    $('btn-search').onclick = () => {
      state.listQuery = searchInput.value.trim();
      fetchAndRender();
    };
    searchInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        state.listQuery = searchInput.value.trim();
        fetchAndRender();
      }
    };

    for (const tab of root.querySelectorAll('[data-list-type]')) {
      tab.onclick = () => {
        const nextType = tab.getAttribute('data-list-type') || '';
        if (nextType === state.listType) return;
        state.listType = nextType;
        state.listStatusFilter = '';
        syncUrl();
        void renderCurrentView();
      };
    }

    for (const tab of root.querySelectorAll('[data-list-st]')) {
      tab.onclick = () => {
        state.listStatusFilter = tab.getAttribute('data-list-st') || '';
        for (const other of root.querySelectorAll('[data-list-st]')) {
          other.classList.toggle('active', other === tab);
        }
        if (isEpicsMode && lastEpicsData) {
          saveView();
          renderListData(lastEpicsData);
        } else {
          fetchAndRender();
        }
      };
    }

    const emptyChk = $('chk-show-empty-epics');
    if (emptyChk) {
      emptyChk.onchange = () => {
        state.showEmptyEpics = Boolean(emptyChk.checked);
        saveView();
        if (lastEpicsData) renderListData(lastEpicsData);
      };
    }

    if (snapshot) renderListData(snapshot);
    else return fetchAndRender(force);
  }

  function renderListData(data) {
    const container = $('list-container');
    applyProjectsMeta(data);
    const isEpicsMode = state.listType === 'epic';
    renderHeader(isEpicsMode ? t('Epics') : t('项目任务总览'), data.project);
    let items = data.items || [];
    if (isEpicsMode) {
      // Defensive client filter: never leak non-epic tasks into Epics mode even if backend cache is stale.
      const allEpics = items.filter((it) => String(it.issue_type || '').toLowerCase() === 'epic');
      const activeCount = allEpics.filter((ep) => !isEpicItemDone(ep) && (state.showEmptyEpics || !isEpicItemEmpty(ep))).length;
      const doneCount = allEpics.filter((ep) => isEpicItemDone(ep)).length;
      for (const tab of $('app-root')?.querySelectorAll('[data-list-st]') || []) {
        const key = tab.getAttribute('data-list-st') || '';
        const label = key === '' ? t('进行中') : key === 'done' ? t('已完成') : t('全部');
        const count = key === '' ? activeCount : key === 'done' ? doneCount : allEpics.length;
        tab.innerHTML = `${esc(label)} <span class="seg-count">${count}</span>`;
      }
      items = allEpics.filter((ep) => {
        if (state.listStatusFilter === 'done') return isEpicItemDone(ep);
        if (state.listStatusFilter === 'all') return true;
        return !isEpicItemDone(ep) && (state.showEmptyEpics || !isEpicItemEmpty(ep));
      });
    }
    visibleItems = items;
    visibleSource = 'list';
    visibleItems.forEach(rememberItem);
    $('btn-review-list').classList.toggle('hidden', !visibleItems.length);
    $('btn-review-list').onclick = () => openFromList('');
    if (!visibleItems.length) {
      clearFindStateForLoading();
      const emptyMsg = isEpicsMode
        ? t('暂无 Epic')
        : (window.__tasksUiConfig?.emptyTasksText || t('暂无匹配的 Beads 任务'));
      container.innerHTML = `<div class="empty-state">${esc(emptyMsg)}</div>`;
      saveViewPaint();
      return;
    }
    container.innerHTML = `<div class="card-list">${visibleItems.map(renderListCard).join('')}</div>`;
    bindCardListInteractions(container);
    syncInPageFind({ scroll: false });
    restoreListPosition();
    saveViewPaint();
  }

  const BEADS_BOARD_COLUMNS = [
    { key: 'backlog', label: 'Backlog', accent: 'warn', emptyText: 'No deferred beads' },
    { key: 'ready', label: 'Ready', accent: 'ok', emptyText: 'No ready beads' },
    { key: 'in_progress', label: 'In Progress', accent: 'working', emptyText: 'No beads in progress' },
    { key: 'blocked', label: 'Blocked', accent: 'err', emptyText: 'No blocked beads' },
    { key: 'closed', label: 'Closed', accent: 'done', emptyText: 'No closed beads' },
  ];

  function getBoardModes() {
    const extra = Array.isArray(ext.boardModes) ? ext.boardModes : [];
    const modes = [
      {
        id: 'beads',
        label: 'Beads',
        supportsEnvFilter: false,
        supportsEphemeralToggle: Boolean(ext.supportsEphemeralToggle),
        columns: BEADS_BOARD_COLUMNS,
        classifyItem(it) {
          if (!it || String(it.issue_type || '').toLowerCase() === 'epic') return null;
          if (it.status === 'closed') return 'closed';
          if (it.status === 'deferred' || it.status === 'backlog') return 'backlog';
          if (it.status === 'in_progress') return 'in_progress';
          if (it.status === 'blocked' || it.is_blocked) return 'blocked';
          return 'ready';
        },
      },
      ...extra,
      {
        id: 'epics',
        label: 'Epics',
        isEpics: true,
        supportsEnvFilter: false,
        supportsEphemeralToggle: false,
        columns: BEADS_BOARD_COLUMNS,
        classifyItem(it) {
          if (!it || String(it.issue_type || '').toLowerCase() !== 'epic') return null;
          if (isEpicItemDone(it)) return 'closed';
          if (it.status === 'deferred' || it.status === 'backlog') return 'backlog';
          if (it.status === 'blocked' || it.is_blocked) return 'blocked';
          const stats = it.epic_stats || {};
          if (it.status === 'in_progress' || (stats.in_progress || 0) > 0 || (stats.closed || 0) > 0) return 'in_progress';
          return 'ready';
        },
      },
    ];
    return modes;
  }

  function renderBoardSwitch({ id, label, checked, count }) {
    return `
      <button type="button" class="board-switch${checked ? ' is-on' : ''}" id="${esc(id)}" role="switch" aria-checked="${checked ? 'true' : 'false'}">
        <span class="board-switch-track" aria-hidden="true"><span class="board-switch-thumb"></span></span>
        <span class="board-switch-label">${esc(label)}${count !== undefined ? ` <span class="board-switch-count">(${count})</span>` : ''}</span>
      </button>
    `;
  }

  function renderBoardCard(it) {
    const isEpic = String(it.issue_type || '').toLowerCase() === 'epic';
    const task = it.task;
    const isTaskOnly = it.kind === 'task' && !String(it.id).includes('-');
    const cardIdText = task && it.kind === 'both' ? `${it.id} · #${String(task.id).slice(0, 8)}` : it.id;
    const selected = state.inspectorId && state.inspectorId === it.id;
    const { chips: extChips, labels: userLabels } = ext.buildExtraChips
      ? ext.buildExtraChips(
          {
            labels: it.labels || [],
            formula: task?.formula_name || (it.kind === 'task' ? it.issue_type : ''),
            env: task?.resolved_env || '',
            model: it.dispatch_model_label || '',
            taskStatus: task?.status || '',
            beadStatus: it.status || '',
          },
          { esc },
        )
      : { chips: [], labels: Array.isArray(it.labels) ? it.labels : [] };
    const extraChips = [];
    if (it.ephemeral) extraChips.push('<span class="chip lbl-ephemeral">ephemeral</span>');
    if (it.parent) {
      extraChips.push(`<button type="button" class="chip chip-epic-link mono" data-jump-id="${esc(it.parent)}" title="${esc(`${t('查看 Epic')}: ${it.parent}${it.parent_title ? ` · ${it.parent_title}` : ''}`)}">${esc(it.parent_type === 'epic' ? `epic:${it.parent}` : it.parent)}</button>`);
    }
    if (it.is_blocked || it.status === 'blocked') {
      const n = Array.isArray(it.blocked_by) && it.blocked_by.length ? it.blocked_by.length : 1;
      extraChips.push(`<span class="chip lbl-failed">blocked (${n})</span>`);
    }
    if (it.status === 'deferred') {
      extraChips.push('<span class="chip lbl-deferred">deferred</span>');
    }
    if (isEpic && it.epic_stats) {
      const st = it.epic_stats;
      if (st.in_progress) extraChips.push(`<span class="chip chip-neutral mono">in_progress ${st.in_progress}</span>`);
      if (st.open) extraChips.push(`<span class="chip chip-neutral mono">open ${st.open}</span>`);
      if (st.blocked) extraChips.push(`<span class="chip chip-neutral mono">blocked ${st.blocked}</span>`);
    }
    const maxLabels = 3;
    const shownLabels = userLabels.slice(0, maxLabels).map((l) => `<span class="chip ${labelClass(l)}">${esc(l)}</span>`);
    if (userLabels.length > maxLabels) {
      shownLabels.push(`<span class="chip chip-neutral">+${userLabels.length - maxLabels}</span>`);
    }
    const allChips = [...extraChips, ...extChips, ...shownLabels].join('');
    const progressHtml = isEpic
      ? renderEpicProgressHtml(it.epic_stats || { total: 0, closed: 0, pct: it.status === 'closed' ? 100 : 0 })
      : (ext.renderCardExtras?.(it, { esc }) || '');

    return `
      <div class="task-card kanban-card${selected ? ' is-selected' : ''}" role="button" tabindex="0" data-open-id="${esc(it.id)}">
        <div class="task-card-top kanban-card-top">
          <div class="meta-row">
            ${renderPriorityBadge(it.priority)}
            <span class="mono kanban-card-id" title="${esc(cardIdText)}">${esc(cardIdText)}</span>
            ${it.issue_type && !isTaskOnly && !isEpic ? `<span class="chip chip-neutral">${esc(it.issue_type)}</span>` : ''}
          </div>
          <button type="button" class="btn btn-xs btn-card-copy" data-copy="${esc(it.id)}" title="${t('复制 ID')}">${t('Copy')}</button>
        </div>
        <div class="task-card-title">${esc(it.title)}</div>
        ${allChips ? `<div class="meta-row">${allChips}</div>` : ''}
        ${progressHtml}
      </div>
    `;
  }

  function computeDependencyWaves(items) {
    const byId = new Map();
    for (const it of items) {
      if (it?.id) byId.set(it.id, it);
    }
    const blockersOf = new Map();
    const unlocksOf = new Map();
    for (const key of byId.keys()) {
      blockersOf.set(key, new Set());
      unlocksOf.set(key, new Set());
    }
    for (const it of items) {
      const id = it?.id;
      if (!id) continue;
      const deps = Array.isArray(it.dep_blocks) ? it.dep_blocks : (Array.isArray(it.blocked_by) ? it.blocked_by : []);
      for (const bid of deps) {
        if (bid && bid !== id && byId.has(bid)) {
          blockersOf.get(id).add(bid);
          unlocksOf.get(bid).add(id);
        }
      }
    }
    const inDegree = new Map();
    for (const [id, deps] of blockersOf.entries()) {
      inDegree.set(id, deps.size);
    }
    const waves = [];
    const placed = new Set();
    let frontier = [];
    for (const [id, deg] of inDegree.entries()) {
      if (deg === 0) frontier.push(id);
    }
    const sortIds = (ids) =>
      ids.sort((a, b) => {
        const ia = byId.get(a);
        const ib = byId.get(b);
        const pa = ia?.priority === null || ia?.priority === undefined ? 99 : Number(ia.priority);
        const pb = ib?.priority === null || ib?.priority === undefined ? 99 : Number(ib.priority);
        if (pa !== pb) return pa - pb;
        return a < b ? -1 : a > b ? 1 : 0;
      });
    let waveIndex = 0;
    while (frontier.length > 0) {
      sortIds(frontier);
      waves.push({
        index: waveIndex,
        label: `Wave ${waveIndex}`,
        items: frontier.map((id) => byId.get(id)),
      });
      const nextFrontier = [];
      for (const id of frontier) {
        placed.add(id);
        for (const child of unlocksOf.get(id) ?? []) {
          const nextDeg = (inDegree.get(child) ?? 1) - 1;
          inDegree.set(child, nextDeg);
          if (nextDeg === 0 && !placed.has(child)) {
            nextFrontier.push(child);
          }
        }
      }
      frontier = nextFrontier;
      waveIndex += 1;
    }
    const remaining = [...byId.keys()].filter((id) => !placed.has(id));
    if (remaining.length > 0) {
      sortIds(remaining);
      waves.push({
        index: waveIndex,
        label: `Wave ${waveIndex} (Cycle)`,
        items: remaining.map((id) => byId.get(id)),
      });
    }
    return {
      waves,
      blockersOf: new Map([...blockersOf.entries()].map(([k, v]) => [k, [...v]])),
      unlocksOf: new Map([...unlocksOf.entries()].map(([k, v]) => [k, [...v]])),
    };
  }

  function collectDependencyChain(rootId, blockersOf, unlocksOf) {
    const upstream = new Set();
    const downstream = new Set();
    if (!rootId) return { upstream, downstream };
    const walk = (start, map, out) => {
      const stack = [...(map.get(start) ?? [])];
      while (stack.length > 0) {
        const cur = stack.pop();
        if (out.has(cur) || cur === rootId) continue;
        out.add(cur);
        for (const next of map.get(cur) ?? []) {
          if (!out.has(next)) stack.push(next);
        }
      }
    };
    walk(rootId, blockersOf, upstream);
    walk(rootId, unlocksOf, downstream);
    return { upstream, downstream };
  }

  function renderBoardKanbanView(snapshot, force = false) {
    if (findState.open && !normalizeFindQuery(findState.query)) closeFindBar({ restoreFocus: false });
    ++viewRequestSeq;
    const modes = getBoardModes();
    if (!modes.some((m) => m.id === state.boardMode)) state.boardMode = modes[0].id;
    renderHeader(state.boardMode === 'epics' ? t('Epics') : t('项目任务总览'), null);
    const root = $('app-root');
    let lastTasksBoardData = snapshot && state.boardMode !== 'epics' ? snapshot : null;
    let lastEpicsBoardData = snapshot && state.boardMode === 'epics' ? snapshot : null;
    let inspectorSeq = 0;

    root.innerHTML = `
      <div id="board-filter-bar" class="board-filter-bar"></div>
      <div class="board-workspace">
        <div id="kanban-board" class="kanban-board">
          <div class="empty-state">${t('加载中…')}</div>
        </div>
        <aside id="board-inspector" class="board-inspector ${state.inspectorId ? '' : 'hidden'}" aria-label="Task detail">
          <div class="board-inspector-head">
            <span id="board-inspector-id" class="mono muted">${esc(state.inspectorId)}</span>
            <div class="meta-row">
              <button type="button" class="btn btn-xs" id="btn-inspector-full">${t('全页查看')}</button>
              <button type="button" class="btn btn-xs btn-icon-only" id="btn-inspector-close" title="${t('关闭详情')} (Esc)" aria-label="${t('关闭详情')}">×</button>
            </div>
          </div>
          <div id="board-inspector-body" class="board-inspector-body"></div>
        </aside>
      </div>
    `;

    const closeInspector = () => {
      state.inspectorId = '';
      boardMutatedHandler = null;
      boardOpenInspectorHandler = null;
      diagnostics.disarmBlankWatchdog('board-inspector');
      $('board-inspector')?.classList.add('hidden');
      for (const c of $('kanban-board')?.querySelectorAll('.kanban-card.is-selected') || []) {
        c.classList.remove('is-selected');
      }
    };

    const openInspector = async (id, { forceDetail = false } = {}) => {
      if (!id) return;
      if (typeof window !== 'undefined' && window.innerWidth < 960) {
        openFromList(id);
        return;
      }
      state.inspectorId = id;
      const aside = $('board-inspector');
      const body = $('board-inspector-body');
      const idLabel = $('board-inspector-id');
      if (!aside || !body) {
        openFromList(id);
        return;
      }
      aside.classList.remove('hidden');
      if (idLabel) idLabel.textContent = id;
      for (const c of $('kanban-board')?.querySelectorAll('.kanban-card') || []) {
        c.classList.toggle('is-selected', c.getAttribute('data-open-id') === id);
      }
      boardOpenInspectorHandler = (targetId) => void openInspector(targetId);
      boardMutatedHandler = () => { void fetchBoard(true); };
      const seq = ++inspectorSeq;
      diagnostics.recordBreadcrumb('inspector', { id, forceDetail: Boolean(forceDetail) });
      diagnostics.armBlankWatchdog('board-inspector', () => $('board-inspector-body'), {
        isStillActive: () => Boolean(state.inspectorId === id && isBoardKanbanActive() && !$('board-inspector')?.classList.contains('hidden')),
      });
      try {
        const cached = !forceDetail ? getCachedDetail(id) : null;
        if (cached) {
          renderDetailItem(cached, { targetRoot: body, embedded: true });
          diagnostics.disarmBlankWatchdog('board-inspector');
          return;
        }
        body.innerHTML = `<div class="empty-state">${t('加载中…')}</div>`;
        const data = await fetchDetail(id, Boolean(forceDetail));
        if (seq !== inspectorSeq || state.inspectorId !== id) return;
        if (!data || data.ok === false) {
          body.innerHTML = `<div class="empty-state is-error">${esc(data?.error || t('读取失败'))}</div>`;
          diagnostics.disarmBlankWatchdog('board-inspector');
          return;
        }
        rememberItem(data);
        renderDetailItem(data, { targetRoot: body, embedded: true });
        diagnostics.disarmBlankWatchdog('board-inspector');
      } catch (err) {
        if (seq !== inspectorSeq || state.inspectorId !== id) return;
        body.innerHTML = `<div class="empty-state is-error">${t('读取失败')}: ${esc(err?.message || String(err))}</div>`;
        diagnostics.disarmBlankWatchdog('board-inspector');
      }
    };

    if ($('btn-inspector-close')) $('btn-inspector-close').onclick = closeInspector;
    if ($('btn-inspector-full')) $('btn-inspector-full').onclick = () => {
      const target = state.inspectorId;
      closeInspector();
      if (target) openFromList(target);
    };

    const activeBoardData = () => (state.boardMode === 'epics' ? lastEpicsBoardData : lastTasksBoardData);

    const bindFilterHeaderHandlers = (filterBar) => {
      for (const btn of filterBar.querySelectorAll('[data-board-mode]')) {
        btn.onclick = () => {
          const next = btn.getAttribute('data-board-mode') || 'beads';
          if (next === state.boardMode) return;
          state.boardMode = next;
          renderHeader(next === 'epics' ? t('Epics') : t('项目任务总览'), activeBoardData()?.project || null);
          if ((next === 'epics' && (!lastEpicsBoardData || !lastTasksBoardData)) || (next !== 'epics' && !lastTasksBoardData)) {
            void fetchBoard(false);
          } else {
            renderBoardColumnsAndFilters();
          }
        };
      }
      for (const btn of filterBar.querySelectorAll('[data-board-proj]')) {
        btn.onclick = () => {
          const projId = btn.getAttribute('data-board-proj') || '';
          if (!projId || projId === state.project) return;
          state.project = projId;
          state.repo = '';
          state.selectedEpicId = '';
          state.waveChainFocusId = '';
          lastTasksBoardData = null;
          lastEpicsBoardData = null;
          closeInspector();
          renderProjectSelector();
          syncUrl();
          void fetchBoard(true);
        };
      }
      const listLayoutBtn = $('btn-board-layout-list');
      if (listLayoutBtn) {
        listLayoutBtn.onclick = () => {
          state.boardLayout = 'list';
          if (state.boardMode === 'epics') state.listType = 'epic';
          closeInspector();
          syncBoardBodyClass();
          void renderCurrentView();
        };
      }
      const reviewBtn = $('btn-board-review');
      if (reviewBtn) reviewBtn.onclick = () => openFromList('');
    };

    const renderEpicsDepsView = (filterBar, boardEl, projPills) => {
      const epicsData = lastEpicsBoardData || { items: [] };
      const tasksData = lastTasksBoardData || { items: [] };
      const allEpics = (Array.isArray(epicsData.items) ? epicsData.items : [])
        .filter((it) => String(it.issue_type || '').toLowerCase() === 'epic');
      const allTasks = (Array.isArray(tasksData.items) ? tasksData.items : [])
        .filter((it) => String(it.issue_type || '').toLowerCase() !== 'epic');

      const visibleEpics = allEpics.filter((ep) => {
        if (isEpicItemDone(ep)) return state.showDoneEpics;
        if (isEpicItemEmpty(ep)) return state.showEmptyEpics;
        return true;
      });
      if (state.selectedEpicId && !visibleEpics.some((ep) => ep.id === state.selectedEpicId)) {
        state.selectedEpicId = '';
        state.waveChainFocusId = '';
      }
      const selectedEpic = state.selectedEpicId
        ? visibleEpics.find((ep) => ep.id === state.selectedEpicId) || null
        : null;

      // Accurate All Issues summary counts (incorporating omitted closed items if not all closed are loaded)
      const activeNonEpicCount = allTasks.filter((it) => it.status !== 'closed' && (state.boardShowEphemeral || !it.ephemeral)).length;
      const loadedClosedCount = allTasks.filter((it) => it.status === 'closed' && (state.boardShowEphemeral || !it.ephemeral)).length;
      const omittedClosed = tasksData.closedCounts && !tasksData.closedLoaded
        ? (state.boardShowEphemeral ? Number(tasksData.closedCounts.omitted_total || 0) : Number(tasksData.closedCounts.omitted_non_ephemeral || 0))
        : 0;
      const totalClosedCount = loadedClosedCount + omittedClosed;
      const totalAllIssuesCount = activeNonEpicCount + totalClosedCount;
      const allIssuesPct = totalAllIssuesCount > 0 ? Math.round((totalClosedCount / totalAllIssuesCount) * 100) : 0;

      const query = state.listQuery.trim().toLowerCase();
      const scopedItems = allTasks.filter((it) => {
        if (!state.boardShowEphemeral && it.ephemeral) return false;
        if (!state.boardShowDeferred && (it.status === 'deferred' || it.status === 'backlog')) return false;
        if (!state.waveShowClosed && it.status === 'closed') return false;
        if (selectedEpic) {
          const inEpic = it.parent === selectedEpic.id || String(it.id).startsWith(`${selectedEpic.id}.`);
          if (!inEpic) return false;
        }
        if (query) {
          const hay = `${it.id} ${it.title} ${(it.labels || []).join(' ')} ${it.parent || ''} ${it.task?.id || ''}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      const { waves, blockersOf, unlocksOf } = computeDependencyWaves(scopedItems);
      if (state.waveChainFocusId && !scopedItems.some((it) => it.id === state.waveChainFocusId)) {
        state.waveChainFocusId = '';
      }
      const activeChainId = state.waveChainFocusId || '';
      const { upstream, downstream } = collectDependencyChain(activeChainId, blockersOf, unlocksOf);

      visibleItems = waves.flatMap((w) => w.items);
      visibleSource = 'list';
      visibleItems.forEach(rememberItem);

      if (filterBar) {
        filterBar.innerHTML = `
          <div class="board-filter-row">
            <div class="segment-tabs segment-tabs-mode" role="tablist">
              ${modes.map((m) => `<button type="button" class="segment-tab ${state.boardMode === m.id ? 'active' : ''}" data-board-mode="${esc(m.id)}">${esc(t(m.label))}</button>`).join('')}
            </div>
            ${projPills}
            <div class="board-row-actions">
              <button type="button" class="btn btn-xs" id="btn-board-layout-list">${t('列表')}</button>
              ${visibleItems.length ? `<button type="button" class="btn btn-xs btn-primary" id="btn-board-review">${t('逐条查看 ▶')}</button>` : ''}
            </div>
          </div>
        `;
        bindFilterHeaderHandlers(filterBar);
      }

      if (boardEl) {
        boardEl.classList.add('is-deps-mode');
        const epicFilteredCount = visibleEpics.length !== allEpics.length
          ? `${visibleEpics.length}/${allEpics.length}`
          : `${allEpics.length}`;
        const showEphToggle = Boolean(ext.supportsEphemeralToggle);

        const renderEpicSidebarCard = (ep) => {
          const st = ep.epic_stats || { total: 0, closed: 0, pct: ep.status === 'closed' ? 100 : 0 };
          const total = Math.max(0, Number(st.total) || 0);
          const closed = Math.max(0, Number(st.closed) || 0);
          const pct = typeof st.pct === 'number' ? Math.max(0, Math.min(100, st.pct)) : (total > 0 ? Math.round((closed / total) * 100) : 0);
          const active = state.selectedEpicId === ep.id;
          return `
            <div class="deps-epic-card${active ? ' is-active' : ''}" role="button" tabindex="0" data-select-epic="${esc(ep.id)}">
              <div class="deps-epic-card-top">
                <span class="mono deps-epic-id">${esc(ep.id)}</span>
                <span class="mono deps-epic-stat">${closed}/${total} (${pct}%)</span>
              </div>
              <div class="deps-epic-title">${esc(ep.title || ep.id)}</div>
              <div class="progress-track epic-progress-track">
                <div class="progress-fill${pct === 100 ? ' pf-ok' : ''}" style="width:${pct}%"></div>
              </div>
            </div>
          `;
        };

        const renderWaveCard = (it) => {
          const isFocused = activeChainId === it.id;
          const isUpstream = upstream.has(it.id);
          const isDownstream = downstream.has(it.id);
          const dimmed = Boolean(activeChainId) && !isFocused && !isUpstream && !isDownstream;
          const blockers = blockersOf.get(it.id) ?? [];
          const unlocks = unlocksOf.get(it.id) ?? [];
          const waveStatus = it.task?.has_running_step
            ? 'running'
            : (it.task?.waiting_step_status || (it.is_blocked ? 'blocked' : it.status || 'open'));
          const cls = [
            'task-card',
            'wave-node',
            isFocused ? 'is-focused' : '',
            isUpstream ? 'is-upstream' : '',
            isDownstream ? 'is-downstream' : '',
            dimmed ? 'is-dimmed' : '',
            state.inspectorId === it.id ? 'is-selected' : '',
          ].filter(Boolean).join(' ');

          return `
            <div class="${cls}" role="button" tabindex="0" data-open-id="${esc(it.id)}">
              <div class="task-card-top kanban-card-top">
                <div class="meta-row">
                  <span class="mono deps-wave-node-id">${esc(it.id)}</span>
                  ${renderPriorityBadge(it.priority)}
                  ${it.ephemeral ? '<span class="chip lbl-ephemeral">ephemeral</span>' : ''}
                </div>
                ${renderStatusBadge(waveStatus)}
              </div>
              <div class="task-card-title">${esc(it.title || it.id)}</div>
              ${isUpstream ? `<div class="wave-chain-tag is-upstream">↑ ${t('上游阻塞')}</div>` : ''}
              ${isDownstream ? `<div class="wave-chain-tag is-downstream">↓ ${t('下游解锁')}</div>` : ''}
              ${blockers.length ? `
                <div class="wave-rel-row">
                  <span class="wave-rel-label">${t('被阻塞于')}:</span>
                  ${blockers.map((bid) => `<button type="button" class="wave-chip wave-chip-blocker mono" data-wave-jump="${esc(bid)}">${esc(bid)}</button>`).join('')}
                </div>
              ` : ''}
              ${unlocks.length ? `
                <div class="wave-rel-row">
                  <span class="wave-rel-label">${t('解锁')}:</span>
                  ${unlocks.map((uid) => `<button type="button" class="wave-chip wave-chip-unlocks mono" data-wave-jump="${esc(uid)}">${esc(uid)}</button>`).join('')}
                </div>
              ` : ''}
            </div>
          `;
        };

        boardEl.innerHTML = `
          <div class="deps-layout">
            <aside class="deps-epic-sidebar">
              <header class="deps-panel-head">
                <div class="meta-row">
                  <span class="deps-panel-title">${t('Epics')}</span>
                  <span class="mono muted deps-panel-count">${esc(epicFilteredCount)}</span>
                </div>
              </header>
              <div class="deps-sidebar-controls">
                ${renderBoardSwitch({ id: 'btn-deps-show-done', label: t('显示已完成'), checked: state.showDoneEpics })}
                ${renderBoardSwitch({ id: 'btn-deps-show-empty', label: t('显示 0 子任务'), checked: state.showEmptyEpics })}
              </div>
              <div class="deps-epic-list">
                <div class="deps-epic-card${!state.selectedEpicId ? ' is-active' : ''}" role="button" tabindex="0" data-select-epic="">
                  <div class="deps-epic-card-top">
                    <span class="deps-epic-all-title">${t('全部任务')}</span>
                    <span class="mono deps-epic-stat">${totalClosedCount}/${totalAllIssuesCount}</span>
                  </div>
                  <div class="progress-track epic-progress-track">
                    <div class="progress-fill${allIssuesPct === 100 ? ' pf-ok' : ''}" style="width:${allIssuesPct}%"></div>
                  </div>
                </div>
                ${visibleEpics.map(renderEpicSidebarCard).join('')}
                ${visibleEpics.length === 0 ? `<div class="kanban-col-empty">${esc(allEpics.length ? t('暂无进行中的 Epic，可勾选上方“显示已完成”或“显示 0 子任务”') : t('暂无 Epic'))}</div>` : ''}
              </div>
            </aside>
            <section class="deps-waves-panel">
              <header class="deps-panel-head deps-waves-head">
                <div class="meta-row">
                  <span class="deps-panel-title">${t('依赖波次')} · ${esc(selectedEpic ? selectedEpic.id : t('全部任务'))}</span>
                  <span class="mono muted deps-panel-count">${scopedItems.length} ${t('个节点')} · ${waves.length} ${t('个波次')}</span>
                </div>
                <div class="deps-waves-controls">
                  <div class="search-box board-search-box deps-wave-search">
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <circle cx="7" cy="7" r="4.5"></circle>
                      <path d="M10.5 10.5L14 14"></path>
                    </svg>
                    <input id="board-search-input" class="search-input" type="search" placeholder="${t('搜索 ID / 标题 / 标签…')}" value="${esc(state.listQuery)}" />
                    <button id="btn-board-clear-search" class="search-clear ${state.listQuery ? '' : 'hidden'}" type="button" title="${t('清除搜索')}">×</button>
                  </div>
                  ${showEphToggle ? renderBoardSwitch({ id: 'btn-wave-ephemeral', label: t('显示临时'), checked: state.boardShowEphemeral }) : ''}
                  ${renderBoardSwitch({ id: 'btn-wave-deferred', label: t('显示延迟'), checked: state.boardShowDeferred })}
                  ${renderBoardSwitch({ id: 'btn-wave-closed', label: t('显示已关闭'), checked: state.waveShowClosed })}
                </div>
              </header>
              <div class="deps-waves-board">
                ${waves.length ? waves.map((wave) => `
                  <section class="wave-col" data-wave-index="${wave.index}">
                    <header class="kanban-col-head">
                      <span class="kanban-col-title">${esc(wave.label)}</span>
                      <span class="kanban-col-count mono">${wave.items.length}</span>
                    </header>
                    <div class="kanban-col-body">
                      ${wave.items.map(renderWaveCard).join('')}
                    </div>
                  </section>
                `).join('') : `<div class="empty-state">${t('当前筛选条件下无依赖节点')}</div>`}
              </div>
            </section>
          </div>
        `;

        const doneSwitch = $('btn-deps-show-done');
        if (doneSwitch) {
          doneSwitch.onclick = () => {
            state.showDoneEpics = !state.showDoneEpics;
            renderBoardColumnsAndFilters();
          };
        }
        const emptySwitch = $('btn-deps-show-empty');
        if (emptySwitch) {
          emptySwitch.onclick = () => {
            state.showEmptyEpics = !state.showEmptyEpics;
            saveView();
            renderBoardColumnsAndFilters();
          };
        }
        const waveEph = $('btn-wave-ephemeral');
        if (waveEph) {
          waveEph.onclick = () => {
            state.boardShowEphemeral = !state.boardShowEphemeral;
            void fetchBoard(true);
          };
        }
        const waveDef = $('btn-wave-deferred');
        if (waveDef) {
          waveDef.onclick = () => {
            state.boardShowDeferred = !state.boardShowDeferred;
            renderBoardColumnsAndFilters();
          };
        }
        const waveClosed = $('btn-wave-closed');
        if (waveClosed) {
          waveClosed.onclick = () => {
            state.waveShowClosed = !state.waveShowClosed;
            if (state.waveShowClosed && !tasksData.closedLoaded) {
              void fetchBoard(true);
            } else {
              renderBoardColumnsAndFilters();
            }
          };
        }
        const searchInput = $('board-search-input');
        const clearBtn = $('btn-board-clear-search');
        if (searchInput) {
          searchInput.oninput = () => {
            state.listQuery = searchInput.value;
            clearBtn?.classList.toggle('hidden', !searchInput.value.trim());
            const selStart = searchInput.selectionStart;
            const selEnd = searchInput.selectionEnd;
            renderBoardColumnsAndFilters();
            const nextInput = $('board-search-input');
            if (nextInput) {
              nextInput.focus();
              if (typeof selStart === 'number') nextInput.setSelectionRange(selStart, selEnd);
            }
          };
        }
        if (clearBtn) {
          clearBtn.onclick = () => {
            state.listQuery = '';
            renderBoardColumnsAndFilters();
            $('board-search-input')?.focus();
          };
        }

        for (const epCard of boardEl.querySelectorAll('[data-select-epic]')) {
          const selectEpic = () => {
            const epId = epCard.getAttribute('data-select-epic') || '';
            if (!epId) {
              state.selectedEpicId = '';
              state.waveChainFocusId = '';
              renderBoardColumnsAndFilters();
              return;
            }
            if (state.selectedEpicId !== epId) {
              state.selectedEpicId = epId;
              state.waveChainFocusId = '';
              renderBoardColumnsAndFilters();
              void openInspector(epId);
            } else if (state.inspectorId !== epId) {
              renderBoardColumnsAndFilters();
              void openInspector(epId);
            } else {
              state.selectedEpicId = '';
              state.waveChainFocusId = '';
              closeInspector();
              renderBoardColumnsAndFilters();
            }
          };
          epCard.onclick = selectEpic;
          epCard.onkeydown = (e) => {
            if (e.target === epCard && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              selectEpic();
            }
          };
        }

        for (const jumpBtn of boardEl.querySelectorAll('[data-wave-jump]')) {
          jumpBtn.onclick = (e) => {
            e.stopPropagation();
            const targetId = jumpBtn.getAttribute('data-wave-jump') || '';
            if (!targetId) return;
            state.waveChainFocusId = targetId;
            renderBoardColumnsAndFilters();
            void openInspector(targetId);
          };
        }

        for (const card of boardEl.querySelectorAll('.wave-node[data-open-id]')) {
          const handleOpen = () => {
            const nodeId = card.getAttribute('data-open-id') || '';
            state.waveChainFocusId = state.waveChainFocusId === nodeId ? '' : nodeId;
            renderBoardColumnsAndFilters();
            void openInspector(nodeId);
          };
          card.onclick = (e) => {
            if (e.target?.closest?.('[data-wave-jump]')) return;
            handleOpen();
          };
          card.onkeydown = (e) => {
            if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              handleOpen();
            }
          };
        }
      }
      syncInPageFind({ scroll: false });
    };

    const renderBoardColumnsAndFilters = () => {
      const activeMode = modes.find((m) => m.id === state.boardMode) || modes[0];
      const isEpicsBoard = Boolean(activeMode.isEpics);
      const activeId = state.project || state.activeProjectId;
      const projPills = state.projects.length > 1
        ? `<div class="board-pill-group">
            ${state.projects.map((p) => {
              const selected = (p.id === activeId) || (p.name === state.project);
              const color = projectColorFor(p.id || p.name);
              return `<button type="button" class="filter-pill ${selected ? 'active' : ''}" data-board-proj="${esc(p.id)}"><span class="project-dot" style="background:${color};"></span>${esc(p.name)}</button>`;
            }).join('')}
          </div>`
        : '';

      const filterBar = $('board-filter-bar');
      const boardEl = $('kanban-board');

      if (isEpicsBoard) {
        renderEpicsDepsView(filterBar, boardEl, projPills);
        return;
      }

      boardEl?.classList.remove('is-deps-mode');
      const data = activeBoardData() || { items: [], envs: [] };
      const allItems = Array.isArray(data.items) ? data.items : [];
      const showEnvBar = Boolean(activeMode.supportsEnvFilter && Array.isArray(data.envs) && data.envs.length > 0);
      const showEphToggle = Boolean(activeMode.supportsEphemeralToggle || ext.supportsEphemeralToggle);

      // Available issue types (excluding epic, and excluding ephemeral/standalone task formulas when ephemeral is OFF)
      const preferredTypes = ['bug', 'feature', 'task', 'chore', 'decision'];
      const typeSet = new Set();
      for (const it of allItems) {
        const tp = String(it.issue_type || '').toLowerCase();
        if (!tp || tp === 'epic') continue;
        if (!state.boardShowEphemeral && (it.ephemeral || it.kind === 'task')) continue;
        typeSet.add(tp);
      }
      const typeOptions = [...typeSet].sort((a, b) => {
        const ai = preferredTypes.indexOf(a);
        const bi = preferredTypes.indexOf(b);
        return (ai < 0 ? preferredTypes.length : ai) - (bi < 0 ? preferredTypes.length : bi) || a.localeCompare(b);
      });
      state.boardTypes = state.boardTypes.filter((tp) => typeSet.has(tp));
      if (showEnvBar && state.boardEnv !== 'all' && !data.envs.some((e) => e.name === state.boardEnv)) {
        state.boardEnv = 'all';
      }

      const deferredCount = allItems.filter((it) => {
        if (String(it.issue_type || '').toLowerCase() === 'epic') return false;
        if (!state.boardShowEphemeral && it.ephemeral) return false;
        return it.status === 'deferred' || it.status === 'backlog';
      }).length;

      const query = state.listQuery.trim().toLowerCase();
      const filteredItems = allItems.filter((it) => {
        if (String(it.issue_type || '').toLowerCase() === 'epic') return false;
        if (!state.boardShowEphemeral && it.ephemeral) return false;
        if (!state.boardShowDeferred && (it.status === 'deferred' || it.status === 'backlog')) return false;
        if (state.boardPriorities.length && (it.priority === null || it.priority === undefined || !state.boardPriorities.includes(Number(it.priority)))) {
          return false;
        }
        if (state.boardTypes.length && !state.boardTypes.includes(String(it.issue_type || '').toLowerCase())) {
          return false;
        }
        if (showEnvBar && state.boardEnv !== 'all') {
          const itemEnv = it.task?.resolved_env || '';
          if (itemEnv !== state.boardEnv) return false;
        }
        if (query) {
          const hay = `${it.id} ${it.title} ${(it.labels || []).join(' ')} ${it.parent || ''} ${it.task?.id || ''} ${it.task?.formula_name || ''} ${it.dispatch_model_label || ''}`.toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });

      const columns = activeMode.columns.filter((col) => state.boardShowDeferred || col.key !== 'backlog');
      const grouped = Object.fromEntries(columns.map((col) => [col.key, []]));
      for (const it of filteredItems) {
        const colKey = activeMode.classifyItem(it);
        if (colKey && grouped[colKey]) grouped[colKey].push(it);
      }
      for (const col of columns) {
        grouped[col.key].sort((a, b) => {
          if (col.key !== 'closed') {
            const pa = a.priority === null || a.priority === undefined ? 99 : Number(a.priority);
            const pb = b.priority === null || b.priority === undefined ? 99 : Number(b.priority);
            if (pa !== pb) return pa - pb;
          }
          return String(b.updated_at || '').localeCompare(String(a.updated_at || ''));
        });
      }

      visibleItems = columns.flatMap((col) => grouped[col.key]);
      visibleSource = 'list';
      visibleItems.forEach(rememberItem);

      const hasActiveFilters =
        state.boardPriorities.length > 0 ||
        state.boardTypes.length > 0 ||
        (showEnvBar && state.boardEnv !== 'all') ||
        Boolean(query);

      if (filterBar) {
        const runningLimitInfo = (() => {
          if (!showEnvBar) return null;
          const envs = data.envs || [];
          const scoped = state.boardEnv === 'all' ? envs : envs.filter((e) => e.name === state.boardEnv);
          const maxTotal = scoped.reduce((sum, e) => sum + (Number(e.max_running) || 0), 0);
          const curTotal = scoped.reduce((sum, e) => sum + (Number(e.running_work_steps) || 0), 0);
          return maxTotal > 0 ? { cur: curTotal, max: maxTotal, atCap: curTotal >= maxTotal } : null;
        })();

        filterBar.innerHTML = `
          <div class="board-filter-row">
            <div class="segment-tabs segment-tabs-mode" role="tablist">
              ${modes.map((m) => `<button type="button" class="segment-tab ${state.boardMode === m.id ? 'active' : ''}" data-board-mode="${esc(m.id)}">${esc(t(m.label))}</button>`).join('')}
            </div>
            ${projPills}
            <div class="board-row-actions">
              <button type="button" class="btn btn-xs" id="btn-board-layout-list">${t('列表')}</button>
              ${visibleItems.length ? `<button type="button" class="btn btn-xs btn-primary" id="btn-board-review">${t('逐条查看 ▶')}</button>` : ''}
            </div>
          </div>
          <div class="board-filter-row">
            ${showEnvBar ? `
              <div class="segment-tabs segment-tabs-filter" role="group" aria-label="Env">
                <button type="button" class="segment-tab ${state.boardEnv === 'all' ? 'active' : ''}" data-board-env="all">${t('全部环境')}</button>
                ${data.envs.map((e) => `<button type="button" class="segment-tab ${state.boardEnv === e.name ? 'active' : ''}" data-board-env="${esc(e.name)}">${esc(e.name)}</button>`).join('')}
              </div>
            ` : ''}
            <div class="board-switches-group">
              ${showEphToggle ? renderBoardSwitch({ id: 'btn-board-ephemeral', label: t('临时'), checked: state.boardShowEphemeral }) : ''}
              ${renderBoardSwitch({ id: 'btn-board-deferred', label: t('延迟'), checked: state.boardShowDeferred, count: deferredCount })}
            </div>
            <div class="board-search-wrap">
              <div class="search-box board-search-box">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.5"></circle>
                  <path d="M10.5 10.5L14 14"></path>
                </svg>
                <input id="board-search-input" class="search-input" type="search" placeholder="${t('搜索 ID / 标题 / 标签…')}" value="${esc(state.listQuery)}" />
                <button id="btn-board-clear-search" class="search-clear ${state.listQuery ? '' : 'hidden'}" type="button" title="${t('清除搜索')}">×</button>
              </div>
            </div>
          </div>
          <div class="board-filter-row board-filter-row-secondary">
            <div class="board-pill-group">
              <span class="board-filter-label">${t('优先级')}</span>
              <div class="segment-tabs segment-tabs-filter" role="group" aria-label="${t('优先级')}">
                <button type="button" class="segment-tab ${state.boardPriorities.length === 0 ? 'active' : ''}" data-board-prio="all">${t('全部')}</button>
                ${[0, 1, 2, 3, 4].map((p) => `<button type="button" class="segment-tab ${state.boardPriorities.includes(p) ? 'active' : ''}" data-board-prio="${p}">P${p}</button>`).join('')}
              </div>
            </div>
            ${typeOptions.length ? `
              <div class="board-pill-group">
                <span class="board-filter-label">${t('类型')}</span>
                <div class="segment-tabs segment-tabs-filter" role="group" aria-label="${t('类型')}">
                  <button type="button" class="segment-tab ${state.boardTypes.length === 0 ? 'active' : ''}" data-board-type="all">${t('全部')}</button>
                  ${typeOptions.map((tp) => `<button type="button" class="segment-tab ${state.boardTypes.includes(tp) ? 'active' : ''}" data-board-type="${esc(tp)}">${esc(tp)}</button>`).join('')}
                </div>
              </div>
            ` : ''}
            ${hasActiveFilters ? `<button type="button" class="btn btn-xs btn-ghost" id="btn-board-reset">${t('重置筛选')}</button>` : ''}
          </div>
        `;

        bindFilterHeaderHandlers(filterBar);

        const defBtn = $('btn-board-deferred');
        if (defBtn) {
          defBtn.onclick = () => {
            state.boardShowDeferred = !state.boardShowDeferred;
            renderBoardColumnsAndFilters();
          };
        }
        const ephBtn = $('btn-board-ephemeral');
        if (ephBtn) {
          ephBtn.onclick = () => {
            state.boardShowEphemeral = !state.boardShowEphemeral;
            void fetchBoard(true);
          };
        }
        const searchInput = $('board-search-input');
        const clearBtn = $('btn-board-clear-search');
        if (searchInput) {
          searchInput.oninput = () => {
            state.listQuery = searchInput.value;
            clearBtn?.classList.toggle('hidden', !searchInput.value.trim());
            const selStart = searchInput.selectionStart;
            const selEnd = searchInput.selectionEnd;
            renderBoardColumnsAndFilters();
            const nextInput = $('board-search-input');
            if (nextInput) {
              nextInput.focus();
              if (typeof selStart === 'number') nextInput.setSelectionRange(selStart, selEnd);
            }
          };
        }
        if (clearBtn) {
          clearBtn.onclick = () => {
            state.listQuery = '';
            renderBoardColumnsAndFilters();
            $('board-search-input')?.focus();
          };
        }

        for (const btn of filterBar.querySelectorAll('[data-board-env]')) {
          btn.onclick = () => {
            state.boardEnv = btn.getAttribute('data-board-env') || 'all';
            renderBoardColumnsAndFilters();
          };
        }
        for (const btn of filterBar.querySelectorAll('[data-board-prio]')) {
          btn.onclick = () => {
            const val = btn.getAttribute('data-board-prio');
            if (val === 'all') state.boardPriorities = [];
            else {
              const num = Number(val);
              state.boardPriorities = state.boardPriorities.includes(num)
                ? state.boardPriorities.filter((p) => p !== num)
                : [...state.boardPriorities, num];
            }
            renderBoardColumnsAndFilters();
          };
        }
        for (const btn of filterBar.querySelectorAll('[data-board-type]')) {
          btn.onclick = () => {
            const val = btn.getAttribute('data-board-type');
            if (val === 'all') state.boardTypes = [];
            else {
              state.boardTypes = state.boardTypes.includes(val)
                ? state.boardTypes.filter((tp) => tp !== val)
                : [...state.boardTypes, val];
            }
            renderBoardColumnsAndFilters();
          };
        }
        const resetBtn = $('btn-board-reset');
        if (resetBtn) {
          resetBtn.onclick = () => {
            state.boardPriorities = [];
            state.boardTypes = [];
            state.boardEnv = 'all';
            state.listQuery = '';
            renderBoardColumnsAndFilters();
          };
        }

        if (boardEl) {
          const omitted = data.closedCounts
            ? (state.boardShowEphemeral ? Number(data.closedCounts.omitted_total || 0) : Number(data.closedCounts.omitted_non_ephemeral || 0))
            : 0;
          boardEl.innerHTML = columns.map((col) => {
            const colItems = grouped[col.key] || [];
            const isClosed = col.key === 'closed';
            const canLoadAll = isClosed && !data.closedLoaded && !state.boardLoadAllClosed && (omitted > 0 || data.closedCounts?.truncated || colItems.length >= 30);
            const countLabel = isClosed && omitted > 0 && !data.closedLoaded
              ? `${colItems.length} / ${colItems.length + omitted}`
              : (isClosed && !data.closedLoaded && data.closedCounts?.truncated ? `${colItems.length}+` : String(colItems.length));
            const capChip = col.key === 'running' && runningLimitInfo
              ? `<span class="kanban-cap-chip ${runningLimitInfo.atCap ? 'is-cap' : ''}">${runningLimitInfo.cur}/${runningLimitInfo.max}</span>`
              : '';
            const loadAllBtn = canLoadAll
              ? `<button type="button" class="btn btn-xs btn-board-load-closed" data-load-closed="all">${t('加载全部')}</button>`
              : (isClosed && state.boardLoadAllClosed
                  ? `<button type="button" class="btn btn-xs btn-board-load-closed" data-load-closed="recent">${t('最近')}</button>`
                  : '');
            return `
              <section class="kanban-col" data-col-key="${esc(col.key)}">
                <header class="kanban-col-head">
                  <div class="kanban-col-title-wrap">
                    <span class="kanban-dot dot-${esc(col.accent)}"></span>
                    <span class="kanban-col-title">${esc(col.label)}</span>
                  </div>
                  <div class="kanban-col-meta">
                    ${capChip}
                    ${loadAllBtn}
                    <span class="kanban-col-count mono">${esc(countLabel)}</span>
                  </div>
                </header>
                <div class="kanban-col-body">
                  ${colItems.length ? colItems.map(renderBoardCard).join('') : `<div class="kanban-col-empty">${esc(t(col.emptyText) || t('该泳道暂无任务'))}</div>`}
                </div>
              </section>
            `;
          }).join('');

          for (const btn of boardEl.querySelectorAll('[data-load-closed]')) {
            btn.onclick = () => {
              state.boardLoadAllClosed = btn.getAttribute('data-load-closed') === 'all';
              void fetchBoard(true);
            };
          }
          for (const btn of boardEl.querySelectorAll('[data-copy]')) {
            btn.onclick = (e) => {
              e.stopPropagation();
              copyText(btn.getAttribute('data-copy') || '', btn);
            };
          }
          for (const btn of boardEl.querySelectorAll('[data-jump-id]')) {
            btn.onclick = (e) => {
              e.stopPropagation();
              const targetId = btn.getAttribute('data-jump-id') || '';
              if (targetId) void openInspector(targetId);
            };
          }
          for (const card of boardEl.querySelectorAll('[data-open-id]')) {
            const handleOpen = () => void openInspector(card.getAttribute('data-open-id') || '');
            card.onclick = (e) => {
              if (e.target?.closest?.('[data-copy], [data-jump-id]')) return;
              handleOpen();
            };
            card.onkeydown = (e) => {
              if (e.target === card && (e.key === 'Enter' || e.key === ' ')) {
                e.preventDefault();
                handleOpen();
              }
            };
          }
        }
      }
      syncInPageFind({ scroll: false });
    };

    const fetchBoard = async (forceRefresh = false) => {
      const seq = ++viewRequestSeq;
      const isEpicsBoard = state.boardMode === 'epics';
      const boardEl = $('kanban-board');
      if ((!activeBoardData() || (isEpicsBoard && !lastTasksBoardData)) && boardEl) {
        boardEl.innerHTML = `<div class="empty-state">${t('加载中…')}</div>`;
      }
      setRefreshing(true);
      try {
        const tasksQuery = buildScopeQuery({
          limit: isEpicsBoard ? 500 : 250,
          closedLimit: (state.boardLoadAllClosed || (isEpicsBoard && state.waveShowClosed)) ? '' : 30,
          includeClosed: (state.boardLoadAllClosed || (isEpicsBoard && state.waveShowClosed)) ? 1 : '',
          includeEphemeral: state.boardShowEphemeral ? 1 : '',
          force: forceRefresh ? 1 : '',
        });
        if (isEpicsBoard) {
          const epicsQuery = buildScopeQuery({
            type: 'epic',
            status: 'all',
            limit: 250,
            force: forceRefresh ? 1 : '',
          });
          const [epicsData, tasksData] = await Promise.all([
            (!lastEpicsBoardData || forceRefresh) ? requestJson(`/api/list?${epicsQuery}`) : Promise.resolve(lastEpicsBoardData),
            (!lastTasksBoardData || forceRefresh) ? requestJson(`/api/list?${tasksQuery}`) : Promise.resolve(lastTasksBoardData),
          ]);
          if (seq !== viewRequestSeq) return;
          applyProjectsMeta(epicsData);
          renderHeader(t('Epics'), epicsData.project);
          lastEpicsBoardData = epicsData;
          lastTasksBoardData = tasksData;
        } else {
          const data = await requestJson(`/api/list?${tasksQuery}`);
          if (seq !== viewRequestSeq) return;
          applyProjectsMeta(data);
          renderHeader(t('项目任务总览'), data.project);
          lastTasksBoardData = data;
        }
        renderBoardColumnsAndFilters();
        saveView();
        if (state.inspectorId) void openInspector(state.inspectorId, { forceDetail: forceRefresh });
      } catch (err) {
        if (seq !== viewRequestSeq) return;
        applyProjectsMeta(err?.data);
        if (boardEl) boardEl.innerHTML = `<div class="empty-state is-error">${t('列表加载失败')}: ${esc(err.message)}</div>`;
      } finally {
        if (seq === viewRequestSeq) setRefreshing(false);
      }
    };

    if (activeBoardData() && (!isEpicsActive() || lastTasksBoardData) && !force) {
      renderBoardColumnsAndFilters();
    } else {
      void fetchBoard(force);
    }
    function isEpicsActive() {
      return state.boardMode === 'epics';
    }
  }

  function extractLatestReply(td, steps) {
    if (td?.reply && String(td.reply).trim()) return String(td.reply);
    if (td?.task?.reply && String(td.task.reply).trim()) return String(td.task.reply);
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const s = steps[i];
      const attempts = Array.isArray(s.attempts) ? s.attempts : [];
      for (let j = attempts.length - 1; j >= 0; j -= 1) {
        if (attempts[j]?.reply && String(attempts[j].reply).trim()) {
          return String(attempts[j].reply);
        }
      }
      if (s.current_attempt?.reply && String(s.current_attempt.reply).trim()) {
        return String(s.current_attempt.reply);
      }
    }
    return '';
  }

  function extractStructuredSummary(data, td, steps) {
    const candidates = [data?.summary, td?.summary, td?.task?.summary];
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const s = steps[i];
      if (s?.current_attempt?.summary) candidates.push(s.current_attempt.summary);
      const attempts = Array.isArray(s?.attempts) ? s.attempts : [];
      for (let j = attempts.length - 1; j >= 0; j -= 1) {
        if (attempts[j]?.summary) candidates.push(attempts[j].summary);
      }
    }
    const found = candidates.find((val) => typeof val === 'string' && val.trim());
    return found ? found.trim() : '';
  }

  function buildMetaRows(b, td, t, steps, projectInfo, fallbackModel = '') {
    if (ext.buildMetaRows) return ext.buildMetaRows(b, td, t, steps, projectInfo, fallbackModel, { fmtTime });
    const rows = [];
    if (projectInfo?.name) rows.push({ k: 'Project', v: projectInfo.name });
    if (b?.assignee) rows.push({ k: 'Assignee', v: `@${b.assignee}` });
    for (const [key, label] of [['created_at', 'Created'], ['updated_at', 'Updated'], ['closed_at', 'Closed']]) {
      if (b?.[key]) rows.push({ k: label, v: fmtTime(b[key]) });
    }
    return rows;
  }

  // Sidecar/standalone action bar: send the task context into the bound conversation
  // or open a new session when the host supports it.
  function renderAgentSendBar(summary, opts = {}) {
    const { itemId = '', canSendCurrent = true, canStartNew = false } = opts;
    const bar = document.createElement('div');
    bar.className = 'toolbar agent-send-bar';

    const makeButton = (label, extraClass = 'btn') => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = extraClass;
      button.textContent = label;
      return button;
    };

    // 12px linear paper-plane icon, inherits the button text color.
    const sendIcon = '<svg class="btn-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4Z"/></svg>';

    const sendBtn = canSendCurrent ? makeButton(t('发到当前对话'), 'btn btn-agent-primary') : null;
    if (sendBtn) sendBtn.insertAdjacentHTML('afterbegin', sendIcon);
    const noteBtn = canSendCurrent ? makeButton(t('带说明发送'), 'btn btn-agent-secondary') : null;
    const newBtn = canStartNew ? makeButton(t('新开会话处理'), 'btn btn-agent-secondary') : null;
    if (sendBtn) bar.append(sendBtn);
    if (noteBtn) bar.append(noteBtn);
    if (newBtn) bar.append(newBtn);

    const box = canSendCurrent ? document.createElement('div') : null;
    const input = canSendCurrent ? document.createElement('input') : null;
    const noteSend = canSendCurrent ? makeButton(t('发送'), 'btn btn-primary btn-xs') : null;
    const noteCancel = canSendCurrent ? makeButton(t('取消'), 'btn btn-ghost btn-xs') : null;
    if (box && input && noteSend && noteCancel) {
      box.className = 'agent-send-box hidden';
      input.type = 'text';
      input.className = 'input agent-send-input';
      input.placeholder = t('补充说明 / 驳回意见…');
      box.append(input, noteSend, noteCancel);
      bar.append(box);
    }

    const setBusy = (busy) => {
      if (sendBtn) sendBtn.disabled = busy;
      if (noteBtn) noteBtn.disabled = busy;
      if (newBtn) newBtn.disabled = busy;
      if (noteSend) noteSend.disabled = busy;
      if (noteCancel) noteCancel.disabled = busy;
    };
    const openBox = () => {
      if (!box || !noteBtn || !input) return;
      box.classList.remove('hidden');
      noteBtn.classList.add('is-active');
      input.focus();
    };
    const closeBox = () => {
      if (!box || !noteBtn || !input) return;
      box.classList.add('hidden');
      noteBtn.classList.remove('is-active');
      input.value = '';
    };

    const send = async (prompt, { newConversation = false } = {}) => {
      setBusy(true);
      try {
        const res = await postJson('/api/agent/send', {
          prompt,
          ...(newConversation ? { newConversation: true } : {}),
          ...(itemId ? { itemId } : {}),
          ...(state.project || state.activeProjectId ? { project: state.project || state.activeProjectId } : {}),
          ...(state.repo ? { repo: state.repo } : {}),
        });
        if (newConversation && res?.conversationId) {
          showToast(t('已新开后台会话 ({id})', { id: res.conversationId }));
        } else {
          showToast(newConversation ? t('操作成功') : t('已发送到当前对话'));
        }
        return true;
      } catch (err) {
        showToast(err.message, 'err');
        return false;
      } finally {
        setBusy(false);
      }
    };

    if (sendBtn) sendBtn.onclick = () => { void send(`${t('请继续处理以下任务：')}\n${summary}`); };
    if (newBtn) newBtn.onclick = () => { void send(`${t('请继续处理以下任务：')}\n${summary}`, { newConversation: true }); };
    if (noteBtn && box) {
      noteBtn.onclick = () => {
        if (box.classList.contains('hidden')) openBox();
        else closeBox();
      };
    }
    if (input && noteSend && noteCancel) {
      const sendWithNote = async () => {
        const note = input.value.trim();
        if (!note) {
          showToast(t('请先输入说明内容，或直接用「发到当前对话」'), 'err');
          input.focus();
          return;
        }
        if (await send(`${note}\n\n${summary}`)) closeBox();
      };
      noteSend.onclick = () => { void sendWithNote(); };
      noteCancel.onclick = () => { closeBox(); };
      input.onkeydown = (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          void sendWithNote();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          closeBox();
        }
      };
    }
    return bar;
  }

  // Minimal 12px linear icons for bead status actions; inherit the button text color.
  const BEAD_REOPEN_ICON = '<svg class="btn-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 12a9 9 0 1 0 3.2-6.9"/><path d="M3 4v5h5"/></svg>';
  const BEAD_CLOSE_ICON = '<svg class="btn-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.5"/><path d="M8.4 12.3l2.5 2.5 4.7-5"/></svg>';

  function renderDetailItem(data, { targetRoot = null, embedded = false } = {}) {
    if (!embedded && state.mcpInline && !state.inlineExpandedDetail) {
      renderInlineCard(data);
      return;
    }
    const b = data.bead;
    const td = data.taskDetail;
    const actionCacheKey = cacheKey(data.id);
    const task = td?.task || null;
    const root = targetRoot || $('app-root');
    const steps = Array.isArray(td?.steps) ? td.steps : [];
    const events = Array.isArray(td?.events) ? td.events : [];
    const related = Array.isArray(data.relatedTasks) ? data.relatedTasks : [];

    const headId = b?.id || task?.id || data.id;
    if (!embedded) renderHeader(headId, data.project);

    const labels = Array.isArray(b?.labels) ? b.labels : [];
    const deps = Array.isArray(b?.dependencies) ? b.dependencies : [];
    const dependents = Array.isArray(b?.dependents) ? b.dependents : [];
    const isEpic = b?.issue_type === 'epic';
    const epicChildren = isEpic && Array.isArray(data.epicChildren) ? data.epicChildren : [];
    const epicStats = isEpic ? (data.epicStats || { total: epicChildren.length, closed: epicChildren.filter((c) => c.status === 'closed').length, pct: 0 }) : null;
    const parentInfo = data.parentInfo || (b?.parent ? (() => {
      const depMatch = deps.find((d) => (d?.id || d?.depends_on_id) === b.parent);
      return { id: b.parent, title: depMatch?.title || '', status: depMatch?.status || '', issue_type: depMatch?.issue_type || '' };
    })() : null);
    const parentIsEpic = parentInfo?.issue_type === 'epic';
    const titleText = b?.title || task?.title || headId;
    const metaRows = buildMetaRows(b, td, task, steps, data.project, data.dispatchModel?.label || '');
    const latestReply = extractLatestReply(td, steps);
    const structuredSummary = extractStructuredSummary(data, td, steps);
    const displayNotes = b?.notes ? formatBeadNotesForDisplay(b.notes) : '';
    const notesHasStructuredSummary = String(b?.notes || '').includes('**\u5904\u7406\u7b80\u4ecb**');

    // Header quick actions
    const quickActions = ext.renderDetailActions?.(data, { esc }) || [];
    if (b && b.status !== 'closed') {
      quickActions.push(`<button type="button" class="btn btn-bead-close" id="btn-quick-close">${BEAD_CLOSE_ICON}${t('Close Bead')}</button>`);
    } else if (b && b.status === 'closed') {
      quickActions.push(`<button type="button" class="btn btn-bead-reopen" id="btn-quick-reopen">${BEAD_REOPEN_ICON}${t('Reopen Bead')}</button>`);
    }

    const blocks = [];

    // 1. Detail Header Block (inspector.js fixed header style)
    blocks.push(`
      <section class="detail-header">
        <div class="detail-header-top">
          <div class="meta-row">
            ${b ? `<button type="button" class="id-badge" data-copy="${esc(b.id)}" title="${t('点击复制 Bead ID')}">${esc(b.id)} ⎘</button>` : ''}
            ${task ? `<button type="button" class="id-badge-task" data-copy="${esc(task.id)}" title="${t('点击复制 Task ID')}">#${esc(task.id)} ⎘</button>` : ''}
            ${renderProjectBadge(data.project)}
            ${b ? renderPriorityBadge(b.priority) : ''}
            ${b?.ephemeral ? '<span class="chip lbl-ephemeral">ephemeral</span>' : ''}
            ${b ? renderStatusBadge(b.status) : ''}
            ${task ? renderStatusBadge(task.status, b ? `task:${task.status}` : task.status) : ''}
            ${b?.issue_type ? `<span class="chip chip-neutral">${esc(b.issue_type)}</span>` : ''}
            ${epicStats ? `<span class="badge chip-neutral mono">${epicStats.closed}/${epicStats.total} (${epicStats.pct}%)</span>` : ''}
          </div>
        </div>
        <h2 class="detail-title">${esc(titleText)}</h2>
        ${parentInfo ? `
          <div class="meta-row">
            <button type="button" class="epic-parent-link" data-jump-id="${esc(parentInfo.id)}" title="${esc(`${parentIsEpic ? 'Epic' : t('Parent')}: ${parentInfo.id}${parentInfo.title ? ` · ${parentInfo.title}` : ''}`)}">
              <span style="flex:none;">↑ ${parentIsEpic ? 'Epic' : esc(t('Parent'))}:</span>
              <span class="mono" style="flex:none;">${esc(parentInfo.id)}</span>
              ${parentInfo.title ? `<span class="epic-parent-title">· ${esc(parentInfo.title)}</span>` : ''}
              ${parentInfo.epic_stats ? `<span class="badge chip-neutral mono" style="flex:none;">${parentInfo.epic_stats.closed}/${parentInfo.epic_stats.total}</span>` : ''}
            </button>
          </div>
        ` : ''}
        ${task?.bead_id && !b ? `<div class="meta-row"><button type="button" class="id-badge" data-jump-id="${esc(task.bead_id)}">bead: ${esc(task.bead_id)}</button></div>` : ''}
        ${b ? `
          <div class="meta-row">
            ${labels.map((l) => `
              <span class="chip ${labelClass(l)}">#${esc(l)}
                <button type="button" class="chip-remove" data-remove-label="${esc(l)}" title="${t('移除标签')}">×</button>
              </span>
            `).join('')}
            <div class="control-inline">
              <input id="new-label-input" class="input" type="text" placeholder="${t('新增标签…')}" style="width:112px;height:22px;font-size:11px;" />
              <button id="btn-add-label" class="btn btn-xs" type="button">${t('+ 标签')}</button>
            </div>
          </div>
        ` : ''}
        ${quickActions.length ? `<div class="detail-actions">${quickActions.join('')}</div>` : ''}
      </section>
    `);

    // 2. Metadata Grid
    if (metaRows.length) {
      blocks.push(`
        <section class="section-block">
          <div class="panel-box panel-box-tight">
            <div class="meta-grid">
              ${metaRows.map((row) => `
                <div class="meta-key">${esc(t(row.k))}</div>
                <div class="meta-val">
                  ${row.copyable
                    ? `<div class="meta-val-row"><span>${esc(row.v)}</span><button type="button" class="btn btn-xs" data-copy="${esc(row.v)}">${t('Copy')}</button></div>`
                    : esc(row.v)}
                </div>
              `).join('')}
            </div>
          </div>
        </section>
      `);
    }

    // 3. Structured processing summary (when notes do not already embed one)
    if (structuredSummary && !notesHasStructuredSummary) {
      blocks.push(`
        <section class="section-block">
          <div class="section-head">
            <span class="section-title">${t('Summary')}</span>
            <button type="button" class="btn btn-xs" data-copy="${esc(structuredSummary)}">${t('Copy')}</button>
          </div>
          <div class="panel-box md-body summary-box">${renderMarkdown(structuredSummary)}</div>
        </section>
      `);
    }

    // 4. Description
    if (b?.description) {
      blocks.push(`
        <section class="section-block">
          <div class="section-head">
            <span class="section-title">${t('Description')}</span>
          </div>
          <div class="panel-box md-body">${renderMarkdown(b.description)}</div>
        </section>
      `);
    }

    // 5. Acceptance Criteria
    if (b?.acceptance_criteria) {
      blocks.push(`
        <section class="section-block">
          <div class="section-head">
            <span class="section-title">${t('Acceptance Criteria')}</span>
          </div>
          <div class="panel-box md-body">${renderMarkdown(b.acceptance_criteria)}</div>
        </section>
      `);
    }

    // 5.5. Epic Subtasks & Progress
    if (isEpic) {
      const childFilter = state.epicChildFilter || '';
      const filteredChildren = epicChildren.filter((c) => {
        if (childFilter === 'open') return c.status !== 'closed';
        if (childFilter === 'closed') return c.status === 'closed';
        return true;
      });
      const openCount = epicChildren.filter((c) => c.status !== 'closed').length;
      const closedCount = epicChildren.filter((c) => c.status === 'closed').length;
      blocks.push(`
        <section class="section-block epic-children-section">
          <div class="section-head">
            <span class="section-title">${t('子任务')} (${epicStats.closed}/${epicStats.total})</span>
            ${filteredChildren.length ? `<button type="button" class="btn btn-xs" id="btn-epic-review">${t('逐条查看 ▶')}</button>` : ''}
          </div>
          <div class="panel-box epic-progress-card">
            ${renderEpicProgressHtml(epicStats, { showBreakdown: true })}
            ${epicChildren.length ? `
              <div class="epic-children-toolbar">
                <div class="segment-tabs" role="tablist">
                  <button type="button" class="segment-tab ${childFilter === '' ? 'active' : ''}" data-epic-child-filter="">${t('全部')} <span class="seg-count">${epicChildren.length}</span></button>
                  <button type="button" class="segment-tab ${childFilter === 'open' ? 'active' : ''}" data-epic-child-filter="open">${t('未完成')} <span class="seg-count">${openCount}</span></button>
                  <button type="button" class="segment-tab ${childFilter === 'closed' ? 'active' : ''}" data-epic-child-filter="closed">${t('已完成')} <span class="seg-count">${closedCount}</span></button>
                </div>
              </div>
              ${filteredChildren.length ? `
                <div class="epic-children-list">
                  ${filteredChildren.map((ch) => `
                    <div class="epic-child-row" role="button" tabindex="0" data-epic-child-id="${esc(ch.id)}">
                      <div class="epic-child-main">
                        ${renderPriorityBadge(ch.priority)}
                        <span class="epic-child-id mono">${esc(ch.id)}</span>
                        <span class="epic-child-title" title="${esc(ch.title)}">${esc(ch.title || t('(无标题)'))}</span>
                      </div>
                      <div class="epic-child-meta">
                        ${renderStatusBadge(ch.status)}
                        ${ch.task?.status && ch.task.status !== ch.status ? renderStatusBadge(ch.task.status, `task:${ch.task.status}`) : ''}
                      </div>
                    </div>
                  `).join('')}
                </div>
              ` : `<div class="empty-state">${t('该筛选条件下暂无子任务')}</div>`}
            ` : `<div class="empty-state">${t('该 Epic 下暂无子任务')}</div>`}
          </div>
        </section>
      `);
    }

    // 5. Relations
    if (b && (b.parent || deps.length || dependents.length)) {
      blocks.push(`
        <section class="section-block">
          <div class="section-head">
            <span class="section-title">${t('Relations')}</span>
          </div>
          <div class="panel-box panel-box-tight">
            <div class="meta-row">
              ${b.parent ? `<button type="button" class="chip chip-neutral chip-btn mono" data-jump-id="${esc(b.parent)}">${t('Parent')}: ${esc(b.parent)}</button>` : ''}
              ${deps.map((d) => {
                const depId = d.id || d.depends_on_id;
                if (!depId || depId === b.parent) return '';
                return `<button type="button" class="chip chip-neutral chip-btn mono" data-jump-id="${esc(depId)}">${d.status ? '<span class="status-dot"></span>' : ''}${esc(d.type || 'dep')}: ${esc(depId)}${d.status ? ` [${esc(d.status)}]` : ''}</button>`;
              }).join('')}
              ${dependents.map((d) => {
                const depId = d.id || d.issue_id;
                if (!depId) return '';
                return `<button type="button" class="chip chip-neutral chip-btn mono" data-jump-id="${esc(depId)}">${d.status ? '<span class="status-dot"></span>' : ''}${t('Child')}: ${esc(depId)}${d.status ? ` [${esc(d.status)}]` : ''}</button>`;
              }).join('')}
            </div>
          </div>
        </section>
      `);
    }

    blocks.push(ext.renderDetailExtras?.(data, { esc, renderStatusBadge, formatElapsed, formatShortTime, renderMarkdown, eventToneClass }) || '');

    // 8. Latest Reply
    if (latestReply) {
      blocks.push(`
        <section class="section-block">
          <div class="section-head">
            <span class="section-title">${t('Latest Reply')}</span>
            <button type="button" class="btn btn-xs" data-copy="${esc(latestReply)}">${t('Copy')}</button>
          </div>
          <div class="panel-box md-body">${renderMarkdown(latestReply)}</div>
        </section>
      `);
    }

    // 9. Notes & Close Reason
    if (b?.close_reason || displayNotes) {
      blocks.push(`
        <section class="section-block">
          <div class="section-head">
            <span class="section-title">${t('Notes')}</span>
          </div>
          ${b.close_reason ? `<div class="close-reason-banner">${t('Close reason')}: ${esc(b.close_reason)}</div>` : ''}
          ${displayNotes ? `<div class="panel-box md-body">${renderMarkdown(displayNotes)}</div>` : ''}
        </section>
      `);
    }

    // 10. Status, Priority & Append Note Form
    if (b) {
      blocks.push(`
        <section class="section-block">
          <div class="section-head">
            <span class="section-title">${t('状态与备注')}</span>
          </div>
          <div class="panel-box" style="display:flex;flex-direction:column;gap:10px;">
            <div class="controls-grid">
              <div class="control-group">
                <label class="control-label" for="bead-status-select">${t('状态更新')}</label>
                <div class="control-inline">
                  <select id="bead-status-select" class="select">
                    ${['open', 'in_progress', 'blocked', 'deferred', 'closed'].map((s) => `<option value="${s}" ${b.status === s ? 'selected' : ''}>${s}</option>`).join('')}
                  </select>
                  <button id="btn-save-status" class="btn btn-primary" type="button">${t('更新')}</button>
                </div>
              </div>
              <div class="control-group">
                <label class="control-label" for="bead-priority-select">${t('优先级')}</label>
                <div class="control-inline">
                  <select id="bead-priority-select" class="select">
                    ${[0, 1, 2, 3, 4].map((p) => `<option value="${p}" ${Number(b.priority) === p ? 'selected' : ''}>P${p}</option>`).join('')}
                  </select>
                  <button id="btn-save-priority" class="btn" type="button">${t('应用')}</button>
                </div>
              </div>
            </div>

            <div id="status-reason-row" class="control-group hidden">
              <input id="status-reason-input" class="input" type="text" placeholder="${t('可选：关闭或重开原因 (--reason)…')}" />
            </div>

            <div class="control-group">
              <label class="control-label" for="note-input">${t('追加备注 (bd note / --append-notes)')}</label>
              <textarea id="note-input" class="textarea" placeholder="${t('输入备注内容…')}"></textarea>
              <div>
                <button id="btn-append-note" class="btn btn-primary" type="button">${t('追加 Note')}</button>
              </div>
            </div>
          </div>
        </section>
      `);
    }

    if (!embedded && queue.ids.includes(state.id)) {
      const { prev, next } = queueNeighbors(state.id, queue);
      const preview = (id) => `<span class="queue-preview-id">${esc(id)}</span>`;
      blocks.push(`<section class="detail-queue-footer"><button type="button" class="btn queue-footer-btn" id="footer-prev" ${prev ? '' : 'disabled'}><span class="queue-preview-label">← ${t('上一条')}</span>${prev ? preview(prev) : ''}</button><button type="button" class="btn btn-primary queue-footer-btn" id="footer-next"><span class="queue-preview-label">${next ? `${t('下一条')} →` : t('已到队尾 · 返回列表')}</span>${next ? preview(next) : ''}</button></section>`);
    }
    root.innerHTML = blocks.join('');
    if (bridge && state.mcpInline && state.inlineExpandedDetail) {
      const bar = document.createElement('div');
      bar.className = 'inline-actions';
      const collapse = document.createElement('button');
      collapse.type = 'button'; collapse.className = 'btn btn-xs'; collapse.textContent = `← ${t('收起为简介')}`;
      collapse.onclick = () => { state.inlineExpandedDetail = false; renderInlineCard(data); };
      bar.append(collapse);
      const source = state.inlineSource || (['batch', 'list'].includes(state.inlineOrigin?.view) ? state.inlineOrigin : null);
      if (source) {
        const back = document.createElement('button');
        back.type = 'button'; back.className = 'btn btn-xs'; back.textContent = `← ${source.view === 'batch' ? t('返回批处理') : t('返回列表')}`;
        back.onclick = () => restoreInlineView(source);
        bar.append(back);
      }
      root.prepend(bar);
    }
    if (bridge && !state.mcpInline) {
      const caps = bridge.getHostCapabilities() || {};
      const bar = document.createElement('div');
      bar.className = 'toolbar';
      const summary = buildTaskContextSummary(data);
      const add = (label, action) => { const button = document.createElement('button'); button.className = 'btn'; button.textContent = label; button.onclick = async () => { try { const result = await action(); showToast(result?.conversationId ? t('已新开后台会话 ({id})', { id: result.conversationId }) : t('操作成功')); } catch (err) { showToast(err.message, 'err'); } }; bar.append(button); };
      if (caps.updateModelContext) { add(t('附到对话'), () => bridge.updateModelContext(summary)); add(t('清除上下文'), () => bridge.clearModelContext()); }
      if (caps.message) { add(t('发到当前对话'), () => bridge.sendMessage(`${t('请继续处理任务：')}\n${summary}`)); add(t('新开会话处理'), () => bridge.sendMessage(`${t('请继续处理任务：')}\n${summary}`, { newConversation: true })); }
      ext.collectInlineActions?.(data, { inlineParts, bridge, fullLink: false, add });
      bar.classList.add('detail-host-bar');
      if (bar.childNodes.length) {
        const detailHeader = root.querySelector('.detail-header');
        (detailHeader || root).append(bar);
      }
    } else if (!bridge && !state.mcpInline) {
      const hostCaps = window.__tasksUiConfig?.hostCapabilities || {};
      if (state.conversationId || hostCaps.sendMessage || hostCaps.newConversation) {
        const detailHeader = root.querySelector('.detail-header');
        (detailHeader || root).append(renderAgentSendBar(buildTaskContextSummary(data), {
          itemId: data.id,
          canSendCurrent: Boolean(state.conversationId || hostCaps.sendMessage),
          canStartNew: Boolean(hostCaps.newConversation),
        }));
      }
    }
    const neighbors = queueNeighbors(state.id, queue);
    if ($('footer-prev')) $('footer-prev').onclick = () => jumpToItem(neighbors.prev);
    if ($('footer-next')) $('footer-next').onclick = () => neighbors.next ? jumpToItem(neighbors.next) : backToList();
    const applyActionItem = (item) => {
      if (!item?.ok) return;
      cacheVersions.set(actionCacheKey, (cacheVersions.get(actionCacheKey) || 0) + 1);
      inflightItemRequests.delete(actionCacheKey);
      detailCache.set(actionCacheKey, { data: item, fetchedAt: Date.now() });
      if (embedded) {
        rememberItem(item);
        renderDetailItem(item, { targetRoot: root, embedded: true });
        boardMutatedHandler?.(item);
        return;
      }
      if (state.id === data.id && cacheKey(data.id) === actionCacheKey) {
        detailRequestSeq += 1;
        viewRequestSeq += 1;
        setRefreshing(false);
        rememberItem(item);
        renderDetailItem(item);
        if (queue.ids.includes(state.id)) saveQueue();
      }
    };

    for (const btn of root.querySelectorAll('[data-copy]')) {
      btn.onclick = (e) => {
        e.stopPropagation();
        copyText(btn.getAttribute('data-copy') || '', btn);
      };
    }
    for (const btn of root.querySelectorAll('[data-jump-id]')) {
      btn.onclick = () => {
        const targetId = btn.getAttribute('data-jump-id') || '';
        if (embedded && boardOpenInspectorHandler && targetId) {
          boardOpenInspectorHandler(targetId);
          return;
        }
        state.id = targetId;
        syncUrl();
        renderCurrentView();
      };
    }
    if (isEpic) {
      const openEpicQueue = (targetChildId = '') => {
        const childFilter = state.epicChildFilter || '';
        const list = epicChildren.filter((c) => {
          if (childFilter === 'open') return c.status !== 'closed';
          if (childFilter === 'closed') return c.status === 'closed';
          return true;
        });
        if (!list.length) return;
        queue = {
          ids: list.map((c) => c.id),
          metaById: {},
          source: 'epic',
          parentEpicId: b.id,
          title: b.title || b.id,
          project: state.project,
          repo: state.repo,
          batchIds: [],
          visitedIds: [...visitedIds],
        };
        list.forEach((c) => {
          queue.metaById[c.id] = { id: c.id, title: c.title || c.id, status: c.status || '', priority: c.priority ?? null };
        });
        saveQueue();
        const nextId = targetChildId || list.find((c) => !visitedIds.has(c.id))?.id || list[0].id;
        jumpToItem(nextId);
      };
      const reviewBtn = $('btn-epic-review');
      if (reviewBtn) reviewBtn.onclick = () => openEpicQueue('');
      for (const tab of root.querySelectorAll('[data-epic-child-filter]')) {
        tab.onclick = () => {
          state.epicChildFilter = tab.getAttribute('data-epic-child-filter') || '';
          renderDetailItem(data);
        };
      }
      for (const row of root.querySelectorAll('[data-epic-child-id]')) {
        const childId = row.getAttribute('data-epic-child-id') || '';
        row.onclick = () => openEpicQueue(childId);
        row.onkeydown = (e) => {
          if (e.target === row && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            openEpicQueue(childId);
          }
        };
      }
    }

    if (b) {
      const statusSelect = $('bead-status-select');
      const reasonRow = $('status-reason-row');
      const toggleReason = () => {
        const next = statusSelect.value;
        if (next === 'closed' || (next === 'open' && b.status === 'closed')) {
          reasonRow.classList.remove('hidden');
        } else {
          reasonRow.classList.add('hidden');
        }
      };
      statusSelect.onchange = toggleReason;
      toggleReason();

      const updateStatusAction = async (targetStatus, triggerBtn) => {
        try {
          if (triggerBtn) triggerBtn.disabled = true;
          const res = await postJson('/api/bead/status', {
            id: b.id,
            status: targetStatus,
            currentStatus: b.status,
            reason: $('status-reason-input')?.value.trim() || '',
          });
          showToast(t('状态已更新为 {status}', { status: targetStatus }));
          applyActionItem(res.item);
        } catch (err) {
          showToast(t('状态更新失败: {error}', { error: err.message }), 'err');
        } finally {
          if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false;
        }
      };

      $('btn-save-status').onclick = () => updateStatusAction(statusSelect.value, $('btn-save-status'));

      const quickCloseBtn = $('btn-quick-close');
      if (quickCloseBtn) {
        quickCloseBtn.onclick = () => updateStatusAction('closed', quickCloseBtn);
      }
      const quickReopenBtn = $('btn-quick-reopen');
      if (quickReopenBtn) {
        quickReopenBtn.onclick = () => updateStatusAction('open', quickReopenBtn);
      }

      $('btn-save-priority').onclick = async () => {
        try {
          $('btn-save-priority').disabled = true;
          const prio = Number($('bead-priority-select').value);
          const res = await postJson('/api/bead/priority', { id: b.id, priority: prio });
          showToast(t('优先级已更新为 P{priority}', { priority: prio }));
          applyActionItem(res.item);
        } catch (err) {
          showToast(t('优先级更新失败: {error}', { error: err.message }), 'err');
        } finally {
          if ($('btn-save-priority')) $('btn-save-priority').disabled = false;
        }
      };

      $('btn-append-note').onclick = async () => {
        const text = $('note-input').value.trim();
        if (!text) {
          showToast(t('备注内容不能为空'), 'err');
          return;
        }
        try {
          $('btn-append-note').disabled = true;
          const res = await postJson('/api/bead/note', { id: b.id, text });
          showToast(t('已追加备注'));
          applyActionItem(res.item);
        } catch (err) {
          showToast(t('追加备注失败: {error}', { error: err.message }), 'err');
        } finally {
          if ($('btn-append-note')) $('btn-append-note').disabled = false;
        }
      };

      const addLabelAction = async () => {
        const label = $('new-label-input').value.trim();
        if (!label) return;
        try {
          $('btn-add-label').disabled = true;
          const res = await postJson('/api/bead/label', { id: b.id, op: 'add', label });
          showToast(t('已添加标签 #{label}', { label }));
          applyActionItem(res.item);
        } catch (err) {
          showToast(t('添加标签失败: {error}', { error: err.message }), 'err');
        } finally {
          if ($('btn-add-label')) $('btn-add-label').disabled = false;
        }
      };
      $('btn-add-label').onclick = addLabelAction;
      $('new-label-input').onkeydown = (e) => {
        if (e.key === 'Enter') addLabelAction();
      };

      for (const btn of root.querySelectorAll('[data-remove-label]')) {
        btn.onclick = async () => {
          const label = btn.getAttribute('data-remove-label');
          try {
            const res = await postJson('/api/bead/label', { id: b.id, op: 'remove', label });
            showToast(t('已移除标签 #{label}', { label }));
            applyActionItem(res.item);
          } catch (err) {
            showToast(t('移除标签失败: {error}', { error: err.message }), 'err');
          }
        };
      }
    }

    ext.bindDetailExtras?.(root, data, { postJson, showToast, applyActionItem });
    if (!embedded) {
      syncInPageFind({ scroll: false });
      saveViewPaint();
    }
  }

  const FIND_SKIP_SELECTOR =
    'script, style, noscript, textarea, input, select, option, svg, .hidden, .find-empty-banner';

  function clearFindHighlights(root = $('app-root')) {
    if (root) {
      for (const banner of root.querySelectorAll('.find-empty-banner')) {
        banner.remove();
      }
      for (const card of root.querySelectorAll('.task-card.find-card-hidden')) {
        card.classList.remove('find-card-hidden');
      }
      const parents = new Set();
      for (const mark of root.querySelectorAll('mark.find-mark')) {
        if (mark.parentNode) parents.add(mark.parentNode);
        mark.replaceWith(document.createTextNode(mark.textContent || ''));
      }
      for (const parent of parents) {
        parent.normalize();
      }
    }
    findState.marks = [];
    findState.activeIndex = -1;
    findState.truncated = false;
  }

  function updateFindToolbarControls({ hasCards = false, matchedCardCount = 0 } = {}) {
    const findBtn = $('btn-find');
    const findBar = $('find-bar');
    const findInput = $('find-input');
    const clearBtn = $('btn-find-clear');
    const filterBtn = $('btn-find-filter');
    const prevBtn = $('btn-find-prev');
    const nextBtn = $('btn-find-next');
    const countEl = $('find-count');

    if (findBtn) {
      findBtn.classList.toggle('is-active', findState.open);
      findBtn.setAttribute('aria-pressed', findState.open ? 'true' : 'false');
    }
    if (findBar) {
      findBar.classList.toggle('hidden', !findState.open);
      if (typeof syncStickyOffsets === 'function') syncStickyOffsets();
    }
    if (clearBtn && findInput) {
      clearBtn.classList.toggle('hidden', !findInput.value.trim());
    }
    if (filterBtn) {
      filterBtn.classList.toggle('hidden', !hasCards);
      filterBtn.classList.toggle('is-active', Boolean(findState.filterCards));
      filterBtn.setAttribute('aria-pressed', findState.filterCards ? 'true' : 'false');
    }

    const query = normalizeFindQuery(findState.query);
    const total = findState.marks.length;
    if (prevBtn) prevBtn.disabled = !findState.open || !query || total === 0;
    if (nextBtn) nextBtn.disabled = !findState.open || !query || total === 0;

    if (countEl) {
      if (!findState.open || !query) {
        countEl.textContent = '';
        countEl.classList.remove('is-empty');
      } else if (total === 0) {
        countEl.textContent = '0 / 0';
        countEl.classList.add('is-empty');
      } else {
        const displayIdx = findState.activeIndex >= 0 ? findState.activeIndex + 1 : 1;
        const suffix = findState.truncated ? '+' : '';
        const cardNote = findState.filterCards && hasCards ? ` · ${t('{count}项', { count: matchedCardCount })}` : '';
        countEl.textContent = `${displayIdx} / ${total}${suffix}${cardNote}`;
        countEl.classList.remove('is-empty');
      }
    }
  }

  function clearFindStateForLoading() {
    clearFindHighlights($('app-root'));
    updateFindToolbarControls({ hasCards: false, matchedCardCount: 0 });
  }

  function openAncestorDetails(el, root) {
    let cur = el?.parentElement || null;
    while (cur && cur !== root) {
      if (cur.tagName === 'DETAILS' && !cur.open) {
        cur.open = true;
      }
      cur = cur.parentElement;
    }
  }

  function setActiveFindMatch(index, { scroll = true, hasCards = false, matchedCardCount = 0 } = {}) {
    const total = findState.marks.length;
    if (total === 0) {
      findState.activeIndex = -1;
      updateFindToolbarControls({ hasCards, matchedCardCount });
      return;
    }

    const prev = findState.marks[findState.activeIndex];
    if (prev && prev.isConnected) {
      prev.classList.remove('is-active');
    }

    const nextIdx = Math.max(0, Math.min(total - 1, index));
    findState.activeIndex = nextIdx;
    const active = findState.marks[nextIdx];
    if (active) {
      active.classList.add('is-active');
      openAncestorDetails(active, $('app-root'));
      if (scroll) {
        active.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    }

    updateFindToolbarControls({ hasCards, matchedCardCount });
  }

  function runInPageFind({ scroll = true } = {}) {
    const root = $('app-root');
    if (!root) return;

    clearFindHighlights(root);
    const cards = Array.from(root.querySelectorAll('.task-card'));
    const hasCards = cards.length > 0;
    const query = normalizeFindQuery(findState.query);

    if (!findState.open || !query) {
      updateFindToolbarControls({ hasCards, matchedCardCount: cards.length });
      return;
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || parent.closest(FIND_SKIP_SELECTOR)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const textNodes = [];
    let currentNode;
    while ((currentNode = walker.nextNode())) {
      textNodes.push(currentNode);
    }

    for (const textNode of textNodes) {
      const remaining = MAX_FIND_MARKS - findState.marks.length;
      if (remaining <= 0) {
        findState.truncated = true;
        break;
      }

      const { segments, truncated } = splitTextByMatches(textNode.nodeValue, query, { maxMatches: remaining });
      if (truncated) findState.truncated = true;
      if (!segments.some((seg) => seg.matched)) continue;

      const frag = document.createDocumentFragment();
      for (const seg of segments) {
        if (!seg.text) continue;
        if (seg.matched) {
          const mark = document.createElement('mark');
          mark.className = 'find-mark';
          mark.textContent = seg.text;
          frag.appendChild(mark);
          findState.marks.push(mark);
        } else {
          frag.appendChild(document.createTextNode(seg.text));
        }
      }
      textNode.replaceWith(frag);
    }

    let matchedCardCount = cards.length;
    if (findState.filterCards && hasCards) {
      matchedCardCount = 0;
      for (const card of cards) {
        const matched = card.querySelector('mark.find-mark') !== null;
        card.classList.toggle('find-card-hidden', !matched);
        if (matched) matchedCardCount += 1;
      }
      if (matchedCardCount === 0) {
        const cardList = root.querySelector('.card-list');
        if (cardList && cardList.parentNode) {
          const banner = document.createElement('div');
          banner.className = 'empty-state find-empty-banner';
          banner.textContent = t('当前页内无匹配 “{query}” 的任务', { query });
          cardList.insertAdjacentElement('afterend', banner);
        }
      }
    }

    if (findState.marks.length === 0) {
      updateFindToolbarControls({ hasCards, matchedCardCount });
      return;
    }

    setActiveFindMatch(0, { scroll, hasCards, matchedCardCount });
  }

  function syncInPageFind({ scroll = false } = {}) {
    if (findState.open) {
      runInPageFind({ scroll });
      return;
    }
    const root = $('app-root');
    const hasCards = Boolean(root && root.querySelector('.task-card'));
    updateFindToolbarControls({ hasCards, matchedCardCount: 0 });
  }

  function stepFindMatch(delta) {
    if (!findState.open || !findState.marks.length) return;
    const root = $('app-root');
    const cards = root ? Array.from(root.querySelectorAll('.task-card')) : [];
    const hasCards = cards.length > 0;
    const matchedCardCount =
      findState.filterCards && hasCards
        ? cards.filter((c) => !c.classList.contains('find-card-hidden')).length
        : cards.length;
    const nextIdx = nextMatchIndex(findState.activeIndex, findState.marks.length, delta);
    if (nextIdx >= 0) {
      setActiveFindMatch(nextIdx, { scroll: true, hasCards, matchedCardCount });
    }
  }

  function openFindBar({ deferFocus = false, captureSelection = true } = {}) {
    const input = $('find-input');
    findState.open = true;
    if (input) {
      const sel = captureSelection ? window.getSelection?.()?.toString().trim() || '' : '';
      if (sel && !sel.includes('\n') && sel.length <= 80 && !input.value.trim()) {
        input.value = sel;
        findState.query = sel;
      } else {
        findState.query = input.value;
      }
    }
    runInPageFind({ scroll: Boolean(normalizeFindQuery(findState.query)) });
    if (input) {
      const focusInput = () => {
        if (!findState.open || document.activeElement === input) return;
        input.focus({ preventScroll: true });
        input.select();
      };
      if (deferFocus) {
        setTimeout(focusInput, 0);
      } else {
        focusInput();
      }
    }
  }

  function closeFindBar({ restoreFocus = false } = {}) {
    findState.open = false;
    clearFindHighlights($('app-root'));
    const hasCards = Boolean($('app-root')?.querySelector('.task-card'));
    updateFindToolbarControls({ hasCards, matchedCardCount: 0 });
    if (restoreFocus) {
      $('btn-find')?.focus();
    }
  }

  function isEditableTarget(target) {
    if (!target || !(target instanceof Element)) return false;
    if (target.isContentEditable) return true;
    const tag = target.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  async function loadDetailView({ force = false } = {}) {
    if (findState.open && !normalizeFindQuery(findState.query)) closeFindBar({ restoreFocus: false });
    const id = state.id;
    const key = cacheKey(id);
    const seq = ++detailRequestSeq;
    const viewSeq = ++viewRequestSeq;
    const root = $('app-root');
    if (lastDetailId !== id) {
      root.scrollTop = 0;
      window.scrollTo(0, 0);
      lastDetailId = id;
    }
    visitedIds.add(id);
    const cached = !force && detailCache.get(key);
    if (cached) {
      renderDetailItem(cached.data);
    }
    else {
      renderHeader(id, null);
      clearFindStateForLoading();
      root.innerHTML = `<div class="empty-state">${t('正在读取')} <span class="mono">${esc(id)}</span>…</div>`;
    }
    setRefreshing(true);
    try {
      const data = await fetchDetail(id, force);
      if (viewSeq !== viewRequestSeq || seq !== detailRequestSeq || state.id !== id || cacheKey(id) !== key) return;
      applyProjectsMeta(data);
      detailCache.set(cacheKey(id), { data, fetchedAt: Date.now() });
      if (initialQueuePending) {
        initialQueuePending = false;
        restoreQueue(initialParams);
      }
      const discarded = discardConflictingRestoredQueue(data);
      rememberItem(data);
      if (queue.ids.includes(id)) saveQueue();
      prefetchNeighbors(id);
      if (discarded || !cached || JSON.stringify(cached.data) !== JSON.stringify(data)) {
        const y = window.scrollY, rootY = root.scrollTop;
        renderDetailItem(data);
        if (cached) { root.scrollTop = rootY; window.scrollTo(0, y); }
      }
      saveView();
      saveViewData({ kind: 'detail', id, project: state.project, repo: state.repo, data, scrollY: window.scrollY || 0, rootScrollTop: root.scrollTop || 0 });
    } catch (err) {
      if (viewSeq !== viewRequestSeq || seq !== detailRequestSeq || state.id !== id || cacheKey(id) !== key) return;
      applyProjectsMeta(err?.data);
      if (!cached) {
        clearFindStateForLoading();
        root.innerHTML = `<div class="empty-state is-error">${t('读取失败')} (${esc(id)}): ${esc(err.message)}</div>`;
      }
    } finally {
      if (viewSeq === viewRequestSeq && seq === detailRequestSeq) setRefreshing(false);
    }
  }

  async function renderSettingsView() {
    const seq = ++viewRequestSeq;
    detailRequestSeq += 1;
    setRefreshing(false);
    $('batch-nav').classList.add('hidden');
    renderHeader(`${window.__tasksUiConfig?.title || 'Beads Tasks'} ${t('设置')}`, null);
    const root = $('app-root');
    root.innerHTML = `<div class="empty-state">${t('加载设置中…')}</div>`;
    try {
      const data = await requestJson('/api/settings');
      if (seq !== viewRequestSeq || !state.settingsOpen) return;
      renderSettingsContent(data);
      saveViewData({ kind: 'settings', data });
    } catch (err) {
      if (seq === viewRequestSeq && state.settingsOpen) root.innerHTML = `<div class="empty-state is-error">${t('读取设置失败')}: ${esc(err.message)}</div>`;
    }
  }

  function renderSettingsContent(data) {
      $('batch-nav').classList.add('hidden');
      renderHeader(`${window.__tasksUiConfig?.title || 'Beads Tasks'} ${t('设置')}`, null);
      const root = $('app-root');
      state.settings = data.settings;
      state.settingsPath = data.path;
      applyLocale();
      root.innerHTML = `<div class="settings-page">
        <div class="settings-head"><button type="button" class="btn btn-ghost settings-back">← ${t('返回')}</button><h2>Beads Tasks ${t('设置')}</h2></div>
        <section class="settings-card"><div class="settings-row"><label for="settings-locale">${t('界面语言')}</label><select id="settings-locale" class="select"><option value="auto" ${state.settings.locale === 'auto' ? 'selected' : ''}>${t('自动')}</option><option value="en" ${state.settings.locale === 'en' ? 'selected' : ''}>English</option><option value="zh-CN" ${state.settings.locale === 'zh-CN' ? 'selected' : ''}>${t('简体中文')}</option></select></div></section>
        <section class="settings-card"><h3 class="settings-group-title">${t('聊天输出与链接')}</h3>
          <div class="settings-row"><div><strong>${t('输出时携带 Sidecar 链接')}</strong><p>${t('开启时，Agent 回复中的任务 ID 会附带 [⧉] / [↗] 与底部侧栏入口链接；关闭后仅输出纯行内代码（MCP Inline 卡片不受影响），无需重启、下一轮对话即生效。')}</p></div>
          <button type="button" role="switch" aria-label="${t('输出时携带 Sidecar 链接')}" aria-checked="${state.settings.emitSidecarLinks}" class="toggle-switch${state.settings.emitSidecarLinks ? ' is-on' : ''}"><span></span></button></div></section>
        <div class="settings-footer"><div class="settings-meta"><span>${t('配置文件')}</span><code>${esc(state.settingsPath)}</code><button type="button" class="btn btn-ghost settings-copy">${t('复制路径')}</button><button type="button" id="btn-copy-diagnostics" class="btn btn-ghost">${t('复制诊断日志')} (${diagnostics.getSnapshot().eventCount})</button></div></div></div>`;
      root.querySelector('#settings-locale').onchange = async (event) => {
        event.target.disabled = true;
        try { const result = await postJson('/api/settings', { locale: event.target.value }); state.settings = result.settings; state.settingsPath = result.path; applyLocale(); await renderCurrentView(); }
        catch (err) { event.target.value = state.settings.locale; showToast(err.message, 'err'); event.target.disabled = false; }
      };
      root.querySelector('.settings-back').onclick = () => { state.settingsOpen = false; void renderCurrentView(); };
      root.querySelector('.settings-copy').onclick = (event) => void copyText(state.settingsPath, event.currentTarget, t('已复制路径'));
      root.querySelector('#btn-copy-diagnostics').onclick = (event) => void copyText(diagnostics.exportText(), event.currentTarget, t('已复制诊断日志'));
      const toggle = root.querySelector('.toggle-switch');
      toggle.onclick = async () => {
        const previous = state.settings.emitSidecarLinks;
        const next = !previous;
        toggle.disabled = true;
        toggle.classList.toggle('is-on', next);
        toggle.setAttribute('aria-checked', String(next));
        try {
          const result = await postJson('/api/settings', { emitSidecarLinks: next });
          state.settings = result.settings;
          state.settingsPath = result.path;
          saveViewData({ kind: 'settings', data: result });
          showToast(next ? t('已开启输出 Sidecar 链接（下一轮对话生效）') : t('已关闭输出 Sidecar 链接（下一轮对话生效）'));
        } catch (err) {
          toggle.classList.toggle('is-on', previous);
          toggle.setAttribute('aria-checked', String(previous));
          showToast(t('设置保存失败: {error}', { error: err.message }), 'err');
        } finally { toggle.disabled = false; saveViewPaint(); }
      };
      saveViewPaint();
  }

  function restoreRenderedSnapshot() {
    try {
      const snapshot = JSON.parse(readViewStorage(viewStorageKey('view-data')));
      if (!snapshot || !snapshot.data) return false;
      const kind = state.settingsOpen ? 'settings' : state.id ? 'detail' : state.ids.length ? 'batch' : 'list';
      if (snapshot.kind !== kind) return false;
      if (kind !== 'settings' && (snapshot.project !== state.project || snapshot.repo !== state.repo)) return false;
      if (kind === 'detail' && snapshot.id !== state.id) return false;
      if (kind === 'batch' && (JSON.stringify(snapshot.ids) !== JSON.stringify(state.ids) || snapshot.title !== state.title)) return false;
      if (kind === 'list' && (snapshot.listStatusFilter !== state.listStatusFilter || (snapshot.listType || '') !== (state.listType || '') || snapshot.listQuery !== state.listQuery)) return false;
      $('btn-settings').setAttribute('aria-pressed', String(state.settingsOpen));
      if (kind === 'detail') {
        const data = snapshot.data;
        detailCache.set(cacheKey(state.id), { data, fetchedAt: Date.now() });
        applyProjectsMeta(data);
        rememberItem(data);
        if (initialQueuePending) { initialQueuePending = false; restoreQueue(initialParams); }
        lastDetailId = state.id;
        renderDetailItem(data);
        const position = readViewScroll() || snapshot;
        $('app-root').scrollTop = position.rootScrollTop || 0;
        window.scrollTo(0, position.scrollY || 0);
      } else if (kind === 'batch') {
        applyProjectsMeta(snapshot.data);
        renderHeader(state.title || `${t('本轮任务列表')} (${snapshot.data.counts?.found || 0}/${snapshot.data.counts?.total || state.ids.length})`, snapshot.data.primaryProject);
        snapshot.data.items.forEach(cacheItem);
        renderBatchViewData(snapshot.data);
      } else if (kind === 'list') {
        renderListViewFromSnapshot(snapshot.data);
      } else {
        renderSettingsContent(snapshot.data);
      }
      return true;
    } catch { return false; }
  }

  async function renderCurrentView(options = {}) {
    saveView();
    diagnostics.recordBreadcrumb('view', { id: state.id, ids: state.ids.length, boardMode: state.boardMode, boardLayout: state.boardLayout, settingsOpen: state.settingsOpen });
    $('btn-settings').setAttribute('aria-pressed', String(state.settingsOpen));
    if (state.settingsOpen) {
      await renderSettingsView();
    } else if (state.id) {
      await loadDetailView(options);
    } else if (state.ids.length > 0) {
      detailRequestSeq += 1;
      lastDetailId = '';
      await loadBatchView(options);
    } else {
      detailRequestSeq += 1;
      lastDetailId = '';
      await loadListView(options);
    }
  }

  function handlePendingCopy(params) {
    const target = resolveCopyTarget(params);
    if (!target) return;
    syncUrl();
    void copyText(target, null, t('已复制 ID'), { preferNative: true });
  }

  async function refreshProjectsScope(seq) {
    try {
      const proj = await requestJson(`/api/projects?${buildScopeQuery()}`);
      if (seq !== viewRequestSeq) return;
      state.projects = Array.isArray(proj.projects) ? proj.projects : [];
      state.activeProjectId = proj.activeProjectId || '';
    } catch {
      if (seq !== viewRequestSeq) return;
      state.activeProjectId = '';
    }
    renderProjectSelector();
  }

  async function initMcpBridge() {
    let received = false;
    let fallbackTimer;
    const applyPayload = (payload) => {
      if (!payload) return;
      received = true;
      clearTimeout(fallbackTimer);
      state.id = payload.id || '';
      state.ids = Array.isArray(payload.ids) ? payload.ids : [];
      state.title = payload.title || '';
      state.project = payload.project || '';
      state.repo = payload.repo || '';
      state.listStatusFilter = payload.status || '';
      state.listType = payload.type || '';
      state.listQuery = payload.query || '';
      if (payload.view === 'batch' || state.ids.length) {
        queue = { ids: [...state.ids], batchIds: [...state.ids], metaById: {}, source: 'batch', title: state.title, project: state.project, repo: state.repo, visitedIds: [] };
        visitedIds.clear();
      }
      state.projects = payload.projects || [];
      state.activeProjectId = payload.activeProjectId || '';
      state.surface = payload.surface || 'board';
      state.mcpInline = Boolean(bridge && payload.surface === 'inline');
      if (state.surface === 'board' && payload.view === 'list' && state.boardLayout !== 'list') {
        if (!state.boardLayout) state.boardLayout = 'board';
        if (payload.type === 'epic') {
          state.boardMode = 'epics';
          state.listType = '';
        }
      }
      state.inlineExpandedDetail = false;
      state.inlineOrigin = inlineSnapshot();
      state.inlineSource = null;
      state.inlineSearchOpen = false;
      state.inlineSearchValue = state.listQuery;
      document.body.classList.toggle('is-mcp-inline', state.mcpInline);
      syncBoardBodyClass();
      renderProjectSelector();
      void renderCurrentView();
    };
    bridge.onToolResult(applyPayload);
    bridge.onToolInput(() => {
      ++viewRequestSeq;
      $('app-root').innerHTML = `<div class="empty-state">${t('加载中…')}</div>`;
    });
    try { restoredQueue = await bridge.loadReviewQueue(); } catch { /* queue persistence is optional */ }
    const initial = bridge.getInitialPayload();
    if (!received && initial) applyPayload(initial);
    if (!received) fallbackTimer = setTimeout(() => { if (!received) void renderCurrentView(); }, 1500);
  }

  async function init() {
    applyLocale();
    let restoredFromSnapshot = false;
    if (!bridge && isCopyOnlyNavigation(initialParams)) {
      const copyTarget = resolveCopyTarget(initialParams);
      restoreView();
      syncUrl();
      renderProjectSelector();
      void copyText(copyTarget, null, t('已复制 ID'), { preferNative: true });
      restoredFromSnapshot = restoreRenderedSnapshot();
    } else {
      handlePendingCopy(initialParams);
    }
    try { const data = await requestJson('/api/settings'); state.settings = data.settings; state.settingsPath = data.path; applyLocale(); } catch { /* use defaults if settings are unavailable */ }
    $('project-select').onchange = (e) => {
      state.settingsOpen = false;
      state.project = e.target.value;
      state.repo = '';
      queue = { ids: [], metaById: {}, source: 'list', visitedIds: [] };
      visitedIds.clear();
      try { sessionStorage.removeItem(storageKey); } catch { /* unavailable */ }
      if (bridge) void bridge.clearReviewQueue().catch(() => {});
      syncUrl();
      renderCurrentView();
    };
    $('btn-home').onclick = () => {
      state.settingsOpen = false;
      state.id = '';
      state.ids = [];
      state.title = '';
      state.listType = '';
      state.listStatusFilter = '';
      if (state.boardMode === 'epics') state.boardMode = 'beads';
      queue = { ids: [], metaById: {}, source: 'list', visitedIds: [] };
      visitedIds.clear();
      try { sessionStorage.removeItem(storageKey); } catch { /* unavailable */ }
      if (bridge) void bridge.clearReviewQueue().catch(() => {});
      syncUrl();
      renderCurrentView();
    };
    if ($('btn-epics')) {
      $('btn-epics').onclick = () => {
        state.settingsOpen = false;
        state.id = '';
        state.ids = [];
        state.title = '';
        if (state.boardLayout === 'board' || (state.boardLayout === '' && state.surface === 'board')) {
          state.boardMode = 'epics';
          state.listType = '';
        } else {
          state.listType = 'epic';
        }
        state.listStatusFilter = '';
        queue = { ids: [], metaById: {}, source: 'list', visitedIds: [] };
        visitedIds.clear();
        try { sessionStorage.removeItem(storageKey); } catch { /* unavailable */ }
        if (bridge) void bridge.clearReviewQueue().catch(() => {});
        syncUrl();
        renderCurrentView();
      };
    }
    $('btn-settings').onclick = () => {
      state.settingsOpen = !state.settingsOpen;
      void renderCurrentView();
    };
    $('btn-refresh').onclick = () => {
      renderCurrentView({ force: true });
    };

    const findInput = $('find-input');
    $('btn-find').onclick = () => {
      if (findState.open) {
        closeFindBar({ restoreFocus: false });
      } else {
        openFindBar();
      }
    };
    $('btn-find-clear').onclick = () => {
      if (findInput) findInput.value = '';
      findState.query = '';
      runInPageFind({ scroll: false });
      findInput?.focus();
    };
    $('btn-find-filter').onclick = () => {
      findState.filterCards = !findState.filterCards;
      runInPageFind({ scroll: true });
    };
    $('btn-find-prev').onclick = () => stepFindMatch(-1);
    $('btn-find-next').onclick = () => stepFindMatch(1);
    $('btn-find-close').onclick = () => closeFindBar({ restoreFocus: true });

    if (findInput) {
      findInput.addEventListener('compositionstart', () => {
        findState.composing = true;
      });
      findInput.addEventListener('compositionend', () => {
        findState.composing = false;
        findState.query = findInput.value;
        runInPageFind({ scroll: true });
      });
      findInput.addEventListener('input', () => {
        findState.query = findInput.value;
        if (findState.composing) {
          updateFindToolbarControls({
            hasCards: Boolean($('app-root')?.querySelector('.task-card')),
          });
          return;
        }
        runInPageFind({ scroll: true });
      });
      findInput.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229 || findState.composing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          stepFindMatch(e.shiftKey ? -1 : 1);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeFindBar({ restoreFocus: true });
        }
      });
    }

    window.addEventListener('keydown', (e) => {
      const action = shouldHandleFindShortcut(e, {
        isEditable: isEditableTarget(e.target),
        findOpen: findState.open,
        hasQuery: Boolean(normalizeFindQuery(findState.query)),
      });
      if (action) {
        e.preventDefault();
        if (action === 'open') openFindBar({ deferFocus: e.key === '/' });
        else if (action === 'next') stepFindMatch(1);
        else if (action === 'prev') stepFindMatch(-1);
        else if (action === 'close') closeFindBar({ restoreFocus: true });
        return;
      }
      if (e.defaultPrevented) return;
      if (e.key === 'Escape' && state.inspectorId && isBoardKanbanActive() && !isEditableTarget(e.target) && !findState.open) {
        e.preventDefault();
        $('btn-inspector-close')?.click();
        return;
      }
      const queueAction = shouldHandleQueueShortcut(e, {
        view: state.id ? 'detail' : 'list', hasQueue: queue.ids.includes(state.id),
        isEditable: isEditableTarget(e.target), composing: findState.composing,
        findOpen: findState.open, hasSelection: Boolean(window.getSelection?.()?.toString()),
      });
      if (!queueAction) return;
      e.preventDefault();
      const { prev, next } = queueNeighbors(state.id, queue);
      if (queueAction === 'prev') jumpToItem(prev);
      else if (queueAction === 'next') jumpToItem(next);
      else if (queueAction === 'back') backToList();
      else if (queueAction === 'copy') void copyText(state.id);
    });

    if (typeof syncStickyOffsets === 'function') syncStickyOffsets();
    if (typeof syncToolbarStuck === 'function') syncToolbarStuck();
    if (typeof ResizeObserver === 'function' && typeof document !== 'undefined') {
      const topbarEl = document.querySelector?.('.topbar');
      if (topbarEl) new ResizeObserver(() => { if (typeof syncStickyOffsets === 'function') syncStickyOffsets(); }).observe(topbarEl);
    }
    window.addEventListener?.('resize', () => { if (typeof syncStickyOffsets === 'function') syncStickyOffsets(); }, { passive: true });
    let stickyScrollFrame = false;
    const scheduleStickySync = () => {
      if (stickyScrollFrame) return;
      if (typeof window.requestAnimationFrame !== 'function') {
        if (typeof syncToolbarStuck === 'function') syncToolbarStuck();
        return;
      }
      stickyScrollFrame = true;
      window.requestAnimationFrame(() => {
        stickyScrollFrame = false;
        if (typeof syncToolbarStuck === 'function') syncToolbarStuck();
      });
    };
    window.addEventListener?.('scroll', scheduleStickySync, { passive: true });
    $('app-root')?.addEventListener?.('scroll', scheduleStickySync, { passive: true });

    if (bridge) {
      await initMcpBridge();
      return;
    }
    let scrollFramePending = false;
    const saveDetailPosition = () => {
      if (scrollFramePending || !state.id || state.settingsOpen) return;
      if (typeof window.requestAnimationFrame !== 'function') { saveViewScroll(); return; }
      scrollFramePending = true;
      window.requestAnimationFrame(() => { scrollFramePending = false; saveViewScroll(); });
    };
    window.addEventListener('scroll', saveDetailPosition, { passive: true });
    $('app-root').addEventListener('scroll', saveDetailPosition, { passive: true });
    window.addEventListener('popstate', async () => {
      const p = new URLSearchParams(location.search);
      if (isCopyOnlyNavigation(p)) {
        void copyText(resolveCopyTarget(p), null, t('已复制 ID'), { preferNative: true });
        syncUrl();
        return;
      }
      initialQueuePending = false;
      const seq = ++viewRequestSeq;
      const project = (p.get('project') || '').trim();
      const repo = (p.get('repo') || '').trim();
      const conversationId = window.sidecar?.conversationId || p.get('conversationId') || '';
      const scopeChanged = project !== state.project || repo !== state.repo || conversationId !== state.conversationId;
      state.id = (p.get('id') || '').trim();
      state.ids = parseIds(p.get('ids'));
      state.title = (p.get('title') || '').trim();
      state.listType = (p.get('view') === 'epics' || p.get('type') === 'epic') ? 'epic' : '';
      state.project = project;
      state.repo = repo;
      state.conversationId = conversationId;
      if (scopeChanged || scopeRefreshPending) {
        scopeRefreshPending = true;
        state.activeProjectId = '';
        await refreshProjectsScope(seq);
        if (seq !== viewRequestSeq) return;
        scopeRefreshPending = false;
      }
      if (state.ids.length) queue = { ids: [...state.ids], batchIds: [...state.ids], metaById: {}, source: 'batch', title: state.title, project: state.project, repo: state.repo, visitedIds: [...visitedIds] };
      else {
        queue = { ids: [], metaById: {}, source: 'list', visitedIds: [] };
        restoreQueue(p);
      }
      renderProjectSelector();
      handlePendingCopy(p);
      renderCurrentView();
    });

    if (restoredFromSnapshot) return;

    await renderCurrentView();
  }

  init().catch((err) => {
    console.error('[tasks] init failed:', err);
    const root = $('app-root');
    if (root) {
      root.innerHTML = `<div class="empty-state is-error">${t('初始化失败')}: ${esc(err?.message || String(err))}</div>`;
    }
  });
})();
