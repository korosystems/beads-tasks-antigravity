import assert from 'node:assert/strict';

function formatContextDump(session) {
  const recentActions = session.actions.slice(-10).map((a) => `${a.label}${a.selector ? ` (${a.selector})` : ''}`);
  const recentTools = session.toolCalls.slice(-10).map((t) => `#${t.seq} ${t.name}(${JSON.stringify(t.args)}) -> ${t.ok ? 'ok' : 'ERR'} (${t.durationMs}ms)`);
  return `\nRecent actions:\n  ${recentActions.join('\n  ') || '(none)'}\nRecent MCP calls:\n  ${recentTools.join('\n  ') || '(none)'}`;
}

export async function assertNoRuntimeErrors(session, label = 'check') {
  const frameErrors = await session.getFrameRuntimeErrors().catch(() => []);
  const allErrors = [...session.errors, ...frameErrors];
  if (allErrors.length > 0) {
    const formatted = allErrors.map((e) => `[${e.kind}] ${e.message}`).join('\n  ');
    assert.fail(`Runtime errors detected at "${label}":\n  ${formatted}${formatContextDump(session)}`);
  }
}

export async function assertNotBlank(frame, selector, { timeoutMs = 5000, allowErrorState = false } = {}) {
  const loc = frame.locator(selector).first();
  try {
    await loc.waitFor({ state: 'visible', timeout: timeoutMs });
  } catch (err) {
    const rootHtml = await frame.locator('#app-root').innerHTML().catch(() => '');
    throw new Error(`${err.message}\n#app-root innerHTML: ${rootHtml.slice(0, 500)}`);
  }
  const deadline = Date.now() + timeoutMs;
  let lastInfo = null;
  while (Date.now() < deadline) {
    lastInfo = await loc.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const text = (el.innerText || '').trim();
      const hasError = Boolean(el.querySelector('.empty-state.is-error')) || el.classList.contains('is-error');
      return {
        width: rect.width,
        height: rect.height,
        textLen: text.length,
        textHead: text.slice(0, 120),
        hasError,
      };
    });
    const isLoadingOnly = /^(加载中…|Loading…)$/i.test(lastInfo.textHead);
    if (lastInfo.width > 0 && lastInfo.height > 0 && lastInfo.textLen > 0 && !isLoadingOnly) {
      if (lastInfo.hasError && !allowErrorState) {
        assert.fail(`Container ${selector} rendered an error state: ${lastInfo.textHead}`);
      }
      return lastInfo;
    }
    await frame.waitForTimeout(80);
  }
  assert.fail(`Container ${selector} remained blank or stuck loading: ${JSON.stringify(lastInfo)}`);
}

export async function assertInspectorMatches(frame, expectedId, expectedTitleSnippet = '', { timeoutMs = 5000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastState = null;
  while (Date.now() < deadline) {
    lastState = await frame.evaluate((id) => {
      const aside = document.getElementById('board-inspector');
      const idEl = document.getElementById('board-inspector-id');
      const bodyEl = document.getElementById('board-inspector-body');
      const selected = [...document.querySelectorAll('#kanban-board .kanban-card.is-selected')].map((el) => el.getAttribute('data-open-id'));
      const bodyText = (bodyEl?.innerText || '').trim();
      const bodyRect = bodyEl?.getBoundingClientRect();
      return {
        asideHidden: !aside || aside.classList.contains('hidden'),
        inspectorId: idEl?.textContent?.trim() || '',
        bodyLen: bodyText.length,
        bodyHead: bodyText.slice(0, 180),
        bodyFull: bodyText,
        bodyHeight: bodyRect?.height || 0,
        selectedIds: selected,
        hasTargetIdInBody: bodyText.includes(id),
      };
    }, expectedId);

    const isLoading = /^(加载中…|Loading…)$/i.test(lastState.bodyHead);
    const hasTitle = !expectedTitleSnippet || lastState.bodyFull.includes(expectedTitleSnippet);
    if (!lastState.asideHidden && lastState.inspectorId === expectedId && lastState.bodyLen > 0 && lastState.bodyHeight > 0 && !isLoading && lastState.hasTargetIdInBody && hasTitle) {
      assert.deepEqual(lastState.selectedIds, [expectedId], `Selected kanban card mismatch for ${expectedId}`);
      return lastState;
    }
    await frame.waitForTimeout(80);
  }
  assert.fail(`Inspector did not match "${expectedId}" (${expectedTitleSnippet}) within ${timeoutMs}ms. Last state: ${JSON.stringify(lastState)}`);
}

export async function assertActionHasEffect(frame, session, { selector, label, waitMs = 300 }) {
  session.recordAction(label, { selector });
  const before = await frame.evaluate((sel) => {
    const root = document.getElementById('app-root');
    const inspector = document.getElementById('board-inspector');
    const inspectorBody = document.getElementById('board-inspector-body');
    const target = document.querySelector(sel);
    return {
      rootLen: (root?.innerHTML || '').length,
      rootText: (root?.innerText || '').slice(0, 200),
      inspectorHidden: inspector?.classList.contains('hidden') ?? true,
      inspectorId: document.getElementById('board-inspector-id')?.textContent || '',
      inspectorBodyLen: (inspectorBody?.innerHTML || '').length,
      targetClass: target?.className || '',
      targetPressed: target?.getAttribute('aria-pressed') || '',
    };
  }, selector);
  const toolCountBefore = session.toolCalls.length;

  await frame.locator(selector).first().click();
  await frame.waitForTimeout(waitMs);

  const after = await frame.evaluate((sel) => {
    const root = document.getElementById('app-root');
    const inspector = document.getElementById('board-inspector');
    const inspectorBody = document.getElementById('board-inspector-body');
    const target = document.querySelector(sel);
    return {
      rootLen: (root?.innerHTML || '').length,
      rootText: (root?.innerText || '').slice(0, 200),
      inspectorHidden: inspector?.classList.contains('hidden') ?? true,
      inspectorId: document.getElementById('board-inspector-id')?.textContent || '',
      inspectorBodyLen: (inspectorBody?.innerHTML || '').length,
      targetClass: target?.className || '',
      targetPressed: target?.getAttribute('aria-pressed') || '',
    };
  }, selector);
  const toolCountAfter = session.toolCalls.length;

  const changed =
    before.rootLen !== after.rootLen ||
    before.rootText !== after.rootText ||
    before.inspectorHidden !== after.inspectorHidden ||
    before.inspectorId !== after.inspectorId ||
    before.inspectorBodyLen !== after.inspectorBodyLen ||
    before.targetClass !== after.targetClass ||
    before.targetPressed !== after.targetPressed ||
    toolCountAfter !== toolCountBefore;

  assert.ok(changed, `Dead control detected: clicking "${label}" (${selector}) produced zero observable DOM, state, or MCP tool effect.${formatContextDump(session)}`);
}
