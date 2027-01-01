'use strict';

const $ = (id) => document.getElementById(id);

let currentSlot = 1;
let selectedDeckId = 0;
let autoRefresh = true;
let onTop = false;
let timer = null;
let inFlightCount = 0;
let refreshSeq = 0;
let initialized = false;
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
    ['0', '自动跟随（战斗中实时 / 当前编队）'],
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
  $('speed-note').textContent = res.source === 'battle'
    ? '战斗实时数值（含全被动）'
    : '编队静态面板（条件/自私被动请进战斗或练习赛刷新）';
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
    if (m.level) {
      const lvEl = document.createElement('span');
      lvEl.className = 'char-attr';
      lvEl.textContent = `Lv.${m.level}`;
      nameWrap.append(lvEl);
    }

    const rankEl = document.createElement('span');
    rankEl.className = 'rank-chip';
    rankEl.textContent = `速 ${ordinal(m.speedRank || 1)}`;

    head.append(pos, img, nameWrap, rankEl);

    const st = m.stats || {};
    const critDetail = m.critDetail || null;
    const critVal = critDetail && Number.isFinite(Number(critDetail.total))
      ? Number(critDetail.total)
      : (Number.isFinite(Number(st.crit)) ? Number(st.crit) : null);
    const critText = critVal !== null ? `${Number.isInteger(critVal) ? critVal : critVal.toFixed(1)}%` : '--';
    const critTip = (critDetail && critDetail.tooltip) || (critVal !== null ? `暴击率 ${critText}` : '');

    const grid = document.createElement('div');
    grid.className = 'stat-grid';
    const cells = [
      ['HP', formatNum(st.hp), '', ''],
      ['ATK', formatNum(st.atk), '', ''],
      ['MATK', formatNum(st.matk), '', ''],
      ['DEF', formatNum(st.def), '', ''],
      ['MDEF', formatNum(st.mdef), '', ''],
      ['SPD', formatNum(st.spd), 'spd', ''],
      ['MIND', formatNum(st.mind), '', ''],
      ['暴击率', critText, 'crit', critTip],
    ];
    for (const [k, v, cls, tip] of cells) {
      const cell = document.createElement('div');
      cell.className = cls ? `stat-cell ${cls}` : 'stat-cell';
      if (tip) cell.title = tip;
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

function resetStatusForSwitch(slotId) {
  const dot = $('status-dot');
  const statusText = $('status-text');
  const speedBar = $('speed-bar');
  const cards = $('cards');
  if (dot) dot.classList.add('offline');
  if (statusText) statusText.textContent = `正在读取账号 ${slotId} 队伍属性…`;
  if (speedBar) speedBar.hidden = true;
  if (cards) {
    const msg = document.createElement('div');
    msg.className = 'empty-msg';
    msg.textContent = `正在切换至账号 ${slotId}…`;
    cards.replaceChildren(msg);
  }
}

async function refreshNow(options = {}) {
  const force = Boolean(options && options.force);
  if (!force && inFlightCount > 0) return;
  const reqSeq = ++refreshSeq;
  const reqSlot = currentSlot;
  const reqDeck = selectedDeckId;
  inFlightCount += 1;
  try {
    const res = await window.helperApi.getPartyStatus({ deckId: reqDeck }, reqSlot);
    if (reqSeq !== refreshSeq || reqSlot !== currentSlot || reqDeck !== selectedDeckId) return;
    renderStatus(res);
  } catch (err) {
    if (reqSeq !== refreshSeq || reqSlot !== currentSlot || reqDeck !== selectedDeckId) return;
    renderStatus({ ok: false, error: err && err.message ? err.message : String(err) });
  } finally {
    inFlightCount = Math.max(0, inFlightCount - 1);
  }
}

function resetAutoTimer() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (autoRefresh) {
    timer = setInterval(() => void refreshNow({ force: false }), 3000);
  }
}

$('btn-refresh').addEventListener('click', () => {
  void refreshNow({ force: true });
});

$('btn-auto').addEventListener('click', () => {
  autoRefresh = !autoRefresh;
  $('btn-auto').dataset.active = String(autoRefresh);
  resetAutoTimer();
  if (autoRefresh) void refreshNow({ force: true });
});

$('btn-ontop').addEventListener('click', async () => {
  onTop = !onTop;
  const actual = await window.helperApi.setPartyStatusOnTop(onTop);
  onTop = Boolean(actual);
  $('btn-ontop').dataset.active = String(onTop);
});

$('deck-select').addEventListener('change', (e) => {
  selectedDeckId = Number(e.target.value) || 0;
  void refreshNow({ force: true });
});

$('slot-select').addEventListener('change', (e) => {
  currentSlot = Number(e.target.value) || 1;
  selectedDeckId = 0;
  resetStatusForSwitch(currentSlot);
  void refreshNow({ force: true });
});

function applyAppState(st, { triggerRefresh = true } = {}) {
  const cfg = (st && st.config) || {};
  if (cfg.theme === 'light' || cfg.theme === 'dark') {
    document.documentElement.dataset.theme = cfg.theme;
  }
  const count = Number(cfg.slotCount) || 1;
  const visible = Array.isArray(st && st.visibleSlots) && st.visibleSlots.length
    ? st.visibleSlots.map(Number).filter((n) => n >= 1 && n <= 4)
    : Array.from({ length: Math.min(4, Math.max(1, count)) }, (_, i) => i + 1);
  const slotSel = $('slot-select');
  slotSel.hidden = visible.length <= 1;
  for (const opt of slotSel.options) {
    opt.hidden = !visible.includes(Number(opt.value));
  }
  const prevSlot = currentSlot;
  if (!visible.includes(currentSlot)) {
    const fallback = Number(cfg.activeSlot);
    currentSlot = visible.includes(fallback) ? fallback : (visible[visible.length - 1] || 1);
    slotSel.value = String(currentSlot);
  } else if (visible.length <= 1) {
    currentSlot = visible[0] || 1;
    slotSel.value = String(currentSlot);
  }
  if (triggerRefresh && initialized && currentSlot !== prevSlot) {
    selectedDeckId = 0;
    resetStatusForSwitch(currentSlot);
    void refreshNow({ force: true });
  }
}

window.helperApi.onState((st) => {
  applyAppState(st, { triggerRefresh: true });
});

(async () => {
  try {
    const st = await window.helperApi.getState();
    applyAppState(st, { triggerRefresh: false });
    if (st && st.config && st.config.activeSlot) {
      const candidate = Number(st.config.activeSlot) || 1;
      const opt = [...$('slot-select').options].find((o) => Number(o.value) === candidate && !o.hidden);
      if (opt) {
        currentSlot = candidate;
        $('slot-select').value = String(currentSlot);
      }
    }
  } catch {}
  initialized = true;
  await refreshNow({ force: true });
  resetAutoTimer();
})();
