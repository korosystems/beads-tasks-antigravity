export function createDiagnosticsTracker(options = {}) {
  const {
    maxBreadcrumbs = 30,
    maxEvents = 20,
    throttleMs = 10000,
    report = null,
    getStateSummary = null,
  } = options;

  const breadcrumbs = [];
  const events = [];
  const lastReportedAt = new Map();
  const activeWatchdogs = new Map();
  let installed = false;

  function pushBounded(list, max, item) {
    list.push(item);
    if (list.length > max) list.splice(0, list.length - max);
  }

  function recordBreadcrumb(type, detail = {}) {
    pushBounded(breadcrumbs, maxBreadcrumbs, {
      ts: new Date().toISOString(),
      type: String(type || 'info'),
      ...detail,
    });
  }

  function buildContext() {
    let stateSummary = {};
    if (typeof getStateSummary === 'function') {
      try { stateSummary = getStateSummary() || {}; } catch {}
    }
    const viewport = typeof window !== 'undefined'
      ? { width: window.innerWidth || 0, height: window.innerHeight || 0 }
      : null;
    return {
      url: typeof location !== 'undefined' ? location.pathname + location.search : '',
      viewport,
      state: stateSummary,
    };
  }

  function emitEvent(kind, info = {}) {
    const message = String(info.message || kind || 'unknown');
    const label = String(info.label || '');
    const stack = info.stack ? String(info.stack).slice(0, 1500) : '';
    const entry = {
      ts: new Date().toISOString(),
      kind: String(kind || 'error'),
      label,
      message: message.slice(0, 500),
      stack,
      context: info.context || buildContext(),
      breadcrumbs: breadcrumbs.slice(-15),
    };
    pushBounded(events, maxEvents, entry);

    if (typeof report === 'function') {
      const sig = `${entry.kind}::${entry.label}::${entry.message.slice(0, 120)}`;
      const now = Date.now();
      const prev = lastReportedAt.get(sig) || 0;
      if (now - prev >= throttleMs) {
        lastReportedAt.set(sig, now);
        try {
          Promise.resolve(report(entry)).catch(() => {});
        } catch {
          // Diagnostics must never throw
        }
      }
    }
    return entry;
  }

  function describeTarget(target) {
    if (!target || typeof target.tagName !== 'string') return '';
    const tag = target.tagName.toLowerCase();
    const id = target.id ? `#${target.id}` : '';
    const openId = target.getAttribute?.('data-open-id');
    const mode = target.getAttribute?.('data-board-mode');
    const proj = target.getAttribute?.('data-board-proj');
    const attrs = [
      openId ? `[data-open-id=${openId}]` : '',
      mode ? `[data-board-mode=${mode}]` : '',
      proj ? `[data-board-proj=${proj}]` : '',
    ].filter(Boolean).join('');
    return `${tag}${id}${attrs}`.slice(0, 120);
  }

  function installGlobalHandlers() {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    window.addEventListener('error', (event) => {
      emitEvent('error', {
        label: 'window.error',
        message: event?.error?.message || event?.message || 'Uncaught error',
        stack: event?.error?.stack || `${event?.filename || ''}:${event?.lineno || 0}:${event?.colno || 0}`,
      });
    });
    window.addEventListener('unhandledrejection', (event) => {
      const reason = event?.reason;
      emitEvent('unhandledrejection', {
        label: 'window.unhandledrejection',
        message: reason?.message || String(reason || 'Unhandled promise rejection'),
        stack: reason?.stack || '',
      });
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('click', (event) => {
        const el = event?.target?.closest?.('[data-open-id], [data-board-mode], [data-board-proj], button, a, [role="button"]') || event?.target;
        const desc = describeTarget(el);
        if (desc) recordBreadcrumb('click', { target: desc });
      }, { capture: true, passive: true });
    }
  }

  function disarmBlankWatchdog(label) {
    const key = String(label || 'default');
    const timer = activeWatchdogs.get(key);
    if (timer) {
      clearTimeout(timer);
      activeWatchdogs.delete(key);
    }
  }

  function armBlankWatchdog(label, getContainer, opts = {}) {
    const key = String(label || 'default');
    disarmBlankWatchdog(key);
    if (typeof setTimeout !== 'function') return;
    const { timeoutMs = 2500, isStillActive = null } = opts;
    const timer = setTimeout(() => {
      activeWatchdogs.delete(key);
      try {
        if (typeof isStillActive === 'function' && !isStillActive()) return;
        const container = typeof getContainer === 'function' ? getContainer() : null;
        if (!container) return;
        if (container.classList?.contains('hidden')) return;
        if (container.querySelector?.('.empty-state.is-error')) return;
        const text = (container.innerText || container.textContent || '').trim();
        const isLoading = /^(加载中…|Loading…)$/i.test(text);
        const isLegitEmpty = Boolean(container.querySelector?.('.empty-state')) && !isLoading && text.length > 0;
        if (isLegitEmpty) return;
        if (text.length === 0 || isLoading) {
          emitEvent('watchdog_blank', {
            label: key,
            message: text.length === 0 ? `Container "${key}" remained blank after ${timeoutMs}ms` : `Container "${key}" stuck loading after ${timeoutMs}ms`,
          });
        }
      } catch {
        // Watchdog must never throw
      }
    }, timeoutMs);
    activeWatchdogs.set(key, timer);
  }

  function getSnapshot() {
    return {
      generatedAt: new Date().toISOString(),
      ...buildContext(),
      eventCount: events.length,
      events: events.slice(),
      breadcrumbs: breadcrumbs.slice(),
    };
  }

  function exportText() {
    return JSON.stringify(getSnapshot(), null, 2);
  }

  return {
    recordBreadcrumb,
    emitEvent,
    installGlobalHandlers,
    armBlankWatchdog,
    disarmBlankWatchdog,
    getSnapshot,
    exportText,
  };
}
