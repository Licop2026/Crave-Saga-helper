'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const listEl = $('log-list');
  const countEl = $('log-count');
  const autoScrollEl = $('chk-autoscroll');
  const filterGroupEl = $('log-filter-group');

  let allLogs = [];
  let activeSlotFilter = 'all';

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
  }

  function matchFilter(entry) {
    if (activeSlotFilter === 'all') return true;
    return String(entry && entry.slotId) === activeSlotFilter;
  }

  function createLogLi(entry) {
    const li = document.createElement('li');
    li.className = `log-level-${entry.level || 'info'}`;
    const time = document.createElement('time');
    time.textContent = entry.time || '';
    li.append(time);
    if (entry.slotId === 1 || entry.slotId === 2 || entry.slotId === 3) {
      const badge = document.createElement('span');
      badge.className = 'log-slot-tag';
      badge.dataset.slot = String(entry.slotId);
      badge.textContent = `号${entry.slotId}`;
      li.append(badge);
    }
    const span = document.createElement('span');
    span.textContent = entry.text || '';
    li.append(span);
    return li;
  }

  function renderAll() {
    const filtered = allLogs.filter(matchFilter);
    countEl.textContent = `${filtered.length} 条`;
    if (!filtered.length) {
      const empty = document.createElement('li');
      empty.className = 'log-win-empty';
      empty.textContent = '暂无执行记录';
      listEl.replaceChildren(empty);
      return;
    }
    const nearBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 48;
    listEl.replaceChildren(...filtered.map(createLogLi));
    if (autoScrollEl.checked && nearBottom) {
      listEl.scrollTop = listEl.scrollHeight;
    }
  }

  function appendOne(entry) {
    allLogs.push(entry);
    if (allLogs.length > 240) allLogs = allLogs.slice(-240);
    if (!matchFilter(entry)) return;
    if (listEl.firstElementChild && listEl.firstElementChild.classList.contains('log-win-empty')) {
      listEl.replaceChildren();
    }
    const nearBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight < 48;
    listEl.append(createLogLi(entry));
    while (listEl.children.length > 240) {
      listEl.removeChild(listEl.firstChild);
    }
    countEl.textContent = `${listEl.children.length} 条`;
    if (autoScrollEl.checked && nearBottom) {
      listEl.scrollTop = listEl.scrollHeight;
    }
  }

  filterGroupEl.addEventListener('click', (e) => {
    const btn = e.target.closest('.log-filter-btn');
    if (!btn) return;
    activeSlotFilter = btn.dataset.slot || 'all';
    for (const el of filterGroupEl.querySelectorAll('.log-filter-btn')) {
      el.classList.toggle('active', el === btn);
    }
    renderAll();
    if (autoScrollEl.checked) {
      listEl.scrollTop = listEl.scrollHeight;
    }
  });

  $('btn-clear-logs').addEventListener('click', () => {
    allLogs = [];
    renderAll();
    if (window.helperApi && typeof window.helperApi.clearLogs === 'function') {
      window.helperApi.clearLogs();
    }
  });

  $('btn-copy-logs').addEventListener('click', async () => {
    const btn = $('btn-copy-logs');
    const filtered = allLogs.filter(matchFilter);
    const text = filtered
      .map((e) => {
        const tag = e.slotId === 1 || e.slotId === 2 || e.slotId === 3 ? `[号${e.slotId}] ` : '';
        return `${e.time || ''} ${tag}${e.text || ''}`.trim();
      })
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
      const prev = btn.textContent;
      btn.textContent = '已复制';
      setTimeout(() => {
        btn.textContent = prev;
      }, 1200);
    } catch {}
  });

  if (window.helperApi) {
    if (typeof window.helperApi.onLog === 'function') {
      window.helperApi.onLog((entry) => {
        if (entry) appendOne(entry);
      });
    }
    if (typeof window.helperApi.onState === 'function') {
      window.helperApi.onState((st) => {
        if (!st) return;
        if (st.config && st.config.theme) applyTheme(st.config.theme);
        if (Array.isArray(st.logs)) {
          allLogs = st.logs.slice(-240);
          renderAll();
        }
      });
    }
    if (typeof window.helperApi.getState === 'function') {
      window.helperApi.getState().then((st) => {
        if (!st) return;
        if (st.config && st.config.theme) applyTheme(st.config.theme);
        if (Array.isArray(st.logs)) {
          allLogs = st.logs.slice(-240);
          renderAll();
          listEl.scrollTop = listEl.scrollHeight;
        }
      }).catch(() => {});
    }
  }
})();
