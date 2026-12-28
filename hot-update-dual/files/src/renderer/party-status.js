'use strict';

const $ = (id) => document.getElementById(id);

let currentSlot = 1;
let selectedDeckId = 0;
let autoRefresh = true;
let onTop = false;
let timer = null;
let loading = false;
const iconCache = new Map();

function formatNum(n) {
  const v = Number(n);
  return Number.isFinite(v) ? v.toLocaleString('en-US') : '--';
}

function formatTime(ts) {
  const d = new Date(ts || Date.now());
  const pad = (x) => String(x).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function ordinal(rank) {
  if (rank === 1) return '1st';
  if (rank === 2) return '2nd';
  if (rank === 3) return '3rd';
  return `${rank}th`;
}

function loadAvatar(imgEl, url) {
  if (!imgEl || !url) return;
  const cached = iconCache.get(url);
  if (cached) {
    imgEl.src = cached;
    imgEl.hidden = false;
    return;
  }
  imgEl.dataset.iconUrl = url;
  window.helperApi
    .getAssetIcon(url, currentSlot)
    .then((res) => {
      if (res && res.ok && res.dataUrl) {
        iconCache.set(url, res.dataUrl);
        if (imgEl.dataset.iconUrl === url) {
          imgEl.src = res.dataUrl;
          imgEl.hidden = false;
        }
      }
    })
    .catch(() => {});
}

function syncDeckOptions(decks) {
  const sel = $('deck-select');
  const rows = [
    ['0', '自动跟随（战斗中实时 / 主力队）'],
    ...(decks || []).map((d) => [
      String(d.id),
      `G${d.group} · #${d.id} · ${d.name}${d.isDefault ? '（主力）' : ''}`,
    ]),
  ];
  const sig = JSON.stringify(rows);
  if (sel.dataset.sig !== sig) {
    sel.replaceChildren(...rows.map(([val, label]) => new Option(label, val)));
    sel.dataset.sig = sig;
  }
  sel.value = String(selectedDeckId || 0);
}

function renderStatus(res) {
  const dot = $('status-dot');
  const statusText = $('status-text');
  const speedBar = $('speed-bar');
  const speedList = $('speed-order-list');
  const cards = $('cards');

  if (!res || !res.ok) {
    dot.classList.add('offline');
    statusText.textContent = (res && res.error) || '游戏尚未进入主页，等待连接…';
    speedBar.hidden = true;
    const msg = document.createElement('div');
    msg.className = 'empty-msg';
    msg.textContent = (res && res.error) || '游戏尚未进入主页，进入后自动读取当前队伍属性';
    cards.replaceChildren(msg);
    if (res && Array.isArray(res.availableDecks)) syncDeckOptions(res.availableDecks);
    return;
  }

  if (Array.isArray(res.availableDecks)) syncDeckOptions(res.availableDecks);

  dot.classList.remove('offline');
  statusText.textContent = `${res.sourceLabel || res.deckName || 'Team'} · ${formatTime(res.updatedAt)}`;

  const members = Array.isArray(res.members) ? res.members : [];
  if (!members.length) {
    speedBar.hidden = true;
    const msg = document.createElement('div');
    msg.className = 'empty-msg';
    msg.textContent = '当前所选编队暂无上阵魂友';
    cards.replaceChildren(msg);
    return;
  }

  // Render speed order strip
  const order = Array.isArray(res.speedOrder) ? res.speedOrder : [];
  speedBar.hidden = order.length === 0;
  $('speed-note').textContent = res.source === 'battle' ? '战斗实时数值' : '含武器+神器面板';
  const orderNodes = [];
  order.forEach((item, idx) => {
    if (idx > 0) {
      const arr = document.createElement('span');
      arr.className = 'arrow';
      arr.textContent = '→';
      orderNodes.push(arr);
    }
    const pill = document.createElement('span');
    pill.className = 'speed-pill';
    const rk = document.createElement('span');
    rk.className = 'speed-rank-tag';
    rk.textContent = ordinal(item.rank);
    const nm = document.createElement('span');
    nm.textContent = item.name;
    const sp = document.createElement('b');
    sp.textContent = formatNum(item.spd);
    pill.append(rk, nm, sp);
    orderNodes.push(pill);
  });
  speedList.replaceChildren(...orderNodes);

  // Render member stat cards
  const cardNodes = members.map((m) => {
    const card = document.createElement('div');
    card.className = 'char-card';

    const head = document.createElement('div');
    head.className = 'char-head';

    const pos = document.createElement('span');
    pos.className = 'pos-badge';
    pos.textContent = String(m.position || '');

    const img = document.createElement('img');
    img.className = 'char-avatar';
    img.alt = m.name || '';
    img.hidden = true;
    if (m.iconUrl) loadAvatar(img, m.iconUrl);

    const nameWrap = document.createElement('div');
    nameWrap.className = 'char-name-wrap';
    const nameEl = document.createElement('span');
    nameEl.className = 'char-name';
    nameEl.textContent = m.name || '魂友';
    nameWrap.append(nameEl);
    if (m.attr && m.attr !== '无') {
      const attrEl = document.createElement('span');
      attrEl.className = 'char-attr';
      attrEl.textContent = m.attr;
      nameWrap.append(attrEl);
    }

    const rankEl = document.createElement('span');
    rankEl.className = 'rank-chip';
    rankEl.textContent = `速 ${ordinal(m.speedRank || 1)}`;

    head.append(pos, img, nameWrap, rankEl);

    const st = m.stats || {};
    const grid = document.createElement('div');
    grid.className = 'stat-grid';
    const cells = [
      ['HP', formatNum(st.hp), false],
      ['ATK', formatNum(st.atk), false],
      ['MATK', formatNum(st.matk), false],
      ['DEF', formatNum(st.def), false],
      ['MDEF', formatNum(st.mdef), false],
      ['SPD', formatNum(st.spd), true],
      ['MIND', formatNum(st.mind), false],
      ['LV / 武', m.level ? `Lv.${m.level}${m.equipCount ? ` · 武${m.equipCount}` : ''}` : '--', false],
    ];
    for (const [k, v, isSpd] of cells) {
      const cell = document.createElement('div');
      cell.className = isSpd ? 'stat-cell spd' : 'stat-cell';
      const kEl = document.createElement('span');
      kEl.className = 'stat-k';
      kEl.textContent = k;
      const vEl = document.createElement('span');
      vEl.className = 'stat-v';
      vEl.textContent = v;
      cell.append(kEl, vEl);
      grid.append(cell);
    }

    card.append(head, grid);
    return card;
  });
  cards.replaceChildren(...cardNodes);
}

async function refreshNow() {
  if (loading) return;
  loading = true;
  try {
    const res = await window.helperApi.getPartyStatus({ deckId: selectedDeckId }, currentSlot);
    renderStatus(res);
  } catch (err) {
    renderStatus({ ok: false, error: err && err.message ? err.message : String(err) });
  } finally {
    loading = false;
  }
}

function resetAutoTimer() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (autoRefresh) {
    timer = setInterval(refreshNow, 3000);
  }
}

$('btn-refresh').addEventListener('click', () => {
  void refreshNow();
});

$('btn-auto').addEventListener('click', () => {
  autoRefresh = !autoRefresh;
  $('btn-auto').dataset.active = String(autoRefresh);
  resetAutoTimer();
  if (autoRefresh) void refreshNow();
});

$('btn-ontop').addEventListener('click', async () => {
  onTop = !onTop;
  const actual = await window.helperApi.setPartyStatusOnTop(onTop);
  onTop = Boolean(actual);
  $('btn-ontop').dataset.active = String(onTop);
});

$('deck-select').addEventListener('change', (e) => {
  selectedDeckId = Number(e.target.value) || 0;
  void refreshNow();
});

$('slot-select').addEventListener('change', (e) => {
  currentSlot = Number(e.target.value) || 1;
  selectedDeckId = 0;
  void refreshNow();
});

function applyAppState(st) {
  const cfg = (st && st.config) || {};
  if (cfg.theme === 'light' || cfg.theme === 'dark') {
    document.documentElement.dataset.theme = cfg.theme;
  }
  const count = Number(cfg.slotCount) || 1;
  const slotSel = $('slot-select');
  slotSel.hidden = count <= 1;
  for (const opt of slotSel.options) {
    opt.hidden = Number(opt.value) > count;
  }
  if (Number(cfg.activeSlot) >= 1 && Number(cfg.activeSlot) <= count && count <= 1) {
    currentSlot = Number(cfg.activeSlot);
    slotSel.value = String(currentSlot);
  }
}

window.helperApi.onState((st) => {
  applyAppState(st);
});

(async () => {
  try {
    const st = await window.helperApi.getState();
    applyAppState(st);
    if (st && st.config && st.config.activeSlot) {
      currentSlot = Number(st.config.activeSlot) || 1;
      $('slot-select').value = String(currentSlot);
    }
  } catch {}
  await refreshNow();
  resetAutoTimer();
})();
