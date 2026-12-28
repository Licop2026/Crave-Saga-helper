'use strict';

const $ = (id) => document.getElementById(id);

let meta = { theme: 'light', dualMode: false, activeSlot: 1, slot2Active: false, dict: {}, cache: {} };
let currentSlot = 1;
let currentSection = 'account';
let wikiData = null;
let wikiHistory = [];
let currentDetail = null;
let detailSeq = 0;
let unitNames = {};
let canTranslateWiki = false;
let lastRenderedTexts = [];
let compareList = []; // [{ kind, id, name }]
let effectSearchQuery = '';
let effectSearchResults = null;
let scheduleData = null;
let scheduleLoadedSlot = 0;
let scheduleSubTab = 'updates'; // 'updates' | 'timeline' | 'events' | 'gachas' | 'notices'
let scheduleQuery = '';
let scheduleStatusFilter = 'all'; // 'all' | 'active' | 'upcoming' | 'ended' | 'rerun'
let gachaPaidFilter = 'all'; // 'all' | 'normal' | 'paid'
const iconDataCache = new Map();
let iconObserver = null;
let drawerIconObserver = null;

function fmt(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '--';
  return Number(n).toLocaleString('zh-CN');
}

function escHtml(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeHtml(str) {
  return escHtml(str);
}

function trLocalPlain(text) {
  if (!text) return '';
  const k = String(text).trim();
  const local = unitNames[k] || meta.dict?.[k];
  if (local && !/[\u3041-\u3096\u30a1-\u30fa]/.test(local)) return local;
  return (meta.cache?.[k] !== k && meta.cache?.[k]) || local || k;
}

function trLocal(text) {
  return escHtml(trLocalPlain(text));
}

const WIKI_T2S_MAP = new Map([
  ['絆', '绊'], ['導', '导'], ['師', '师'], ['劍', '剑'], ['槍', '枪'], ['錘', '锤'], ['雙', '双'], ['單', '单'],
  ['風', '风'], ['闇', '暗'], ['屬', '属'], ['強', '强'], ['體', '体'], ['戰', '战'], ['鬥', '斗'], ['擊', '击'],
  ['禦', '御'], ['護', '护'], ['療', '疗'], ['復', '复'], ['覺', '觉'], ['聖', '圣'], ['龍', '龙'], ['竜', '龙'],
  ['獸', '兽'], ['獣', '兽'], ['靈', '灵'], ['霊', '灵'], ['術', '术'], ['藝', '艺'], ['裝', '装'], ['備', '备'],
  ['飾', '饰'], ['環', '环'], ['練', '练'], ['鍛', '锻'], ['鑄', '铸'], ['鐵', '铁'], ['鉄', '铁'], ['銀', '银'],
  ['銅', '铜'], ['寶', '宝'], ['書', '书'], ['藥', '药'], ['薬', '药'], ['幣', '币'], ['錢', '钱'], ['萬', '万'],
  ['億', '亿'], ['無', '无'], ['極', '极'], ['絕', '绝'], ['終', '终'], ['開', '开'], ['關', '关'], ['門', '门'],
  ['間', '间'], ['時', '时'], ['機', '机'], ['會', '会'], ['員', '员'], ['隊', '队'], ['編', '编'], ['組', '组'],
  ['總', '总'], ['統', '统'], ['級', '级'], ['階', '阶'], ['質', '质'], ['類', '类'], ['種', '种'], ['個', '个'],
  ['條', '条'], ['項', '项'], ['點', '点'], ['數', '数'], ['連', '连'], ['續', '续'], ['斷', '断'], ['異', '异'],
  ['狀', '状'], ['態', '态'], ['變', '变'], ['轉', '转'], ['換', '换'], ['進', '进'], ['勝', '胜'], ['敗', '败'],
  ['討', '讨'], ['遠', '远'], ['獎', '奖'], ['勵', '励'], ['禮', '礼'], ['贈', '赠'], ['領', '领'], ['獲', '获'],
  ['買', '买'], ['賣', '卖'], ['儲', '储'], ['庫', '库'], ['國', '国'], ['區', '区'], ['島', '岛'], ['嶺', '岭'],
  ['淵', '渊'], ['獄', '狱'], ['紅', '红'], ['藍', '蓝'], ['綠', '绿'], ['黃', '黄'], ['蒼', '苍'], ['緋', '绯'],
  ['輝', '辉'], ['閃', '闪'], ['燿', '耀'], ['嵐', '岚'], ['燼', '烬'], ['焔', '焰'], ['氷', '冰'], ['凍', '冻'],
  ['砕', '碎'], ['斬', '斩'], ['滅', '灭'], ['殲', '歼'], ['覇', '霸'], ['鎮', '镇'], ['喚', '唤'], ['奧', '奥'],
  ['義', '义'], ['傳', '传'], ['說', '说'], ['記', '记'], ['錄', '录'], ['歷', '历'], ['劇', '剧'], ['節', '节'],
  ['話', '话'], ['語', '语'], ['詞', '词'], ['譯', '译'], ['漢', '汉'], ['簡', '简'], ['實', '实'], ['驗', '验'],
  ['試', '试'], ['習', '习'], ['學', '学'], ['長', '长'], ['團', '团'], ['軍', '军'], ['騎', '骑'], ['衛', '卫'],
  ['獵', '猎'], ['賊', '贼'], ['賢', '贤'], ['醫', '医'], ['廚', '厨'], ['樂', '乐']
]);

function normWikiText(s) {
  const out = String(s || '').normalize('NFKC').toLowerCase().replace(/\s+/g, '');
  let res = '';
  for (const ch of out) {
    res += WIKI_T2S_MAP.get(ch) || ch;
  }
  return res;
}

function matchKeyword(rawText, kw) {
  if (!kw) return true;
  const q = normWikiText(kw);
  if (!q) return true;
  if (normWikiText(rawText).includes(q)) return true;
  return normWikiText(trLocalPlain(rawText)).includes(q);
}

const WIKI_FAV_KEY = 'wiki_favorites_v1';
const WIKI_RECENT_KEY = 'wiki_recent_v1';

function getWikiAccountScopeKey() {
  const fp = wikiData && wikiData.account && wikiData.account.accountFingerprint;
  return fp ? String(fp) : `slot_${currentSlot}`;
}

function getScopedWikiKey(baseKey) {
  return `${baseKey}:${getWikiAccountScopeKey()}`;
}

function loadWikiSavedList(key) {
  try {
    const raw = window.localStorage.getItem(getScopedWikiKey(key));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveWikiSavedList(key, list) {
  try {
    window.localStorage.setItem(getScopedWikiKey(key), JSON.stringify(list));
  } catch {
    // ignore storage quota errors
  }
}

function isWikiFav(kind, id) {
  return loadWikiSavedList(WIKI_FAV_KEY).some((x) => x.kind === kind && Number(x.id) === Number(id));
}

function toggleWikiFav(kind, id, name) {
  const list = loadWikiSavedList(WIKI_FAV_KEY);
  const idx = list.findIndex((x) => x.kind === kind && Number(x.id) === Number(id));
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.unshift({ kind, id: Number(id), name: String(name || '') });
  }
  saveWikiSavedList(WIKI_FAV_KEY, list.slice(0, 40));
  return idx < 0;
}

function recordWikiRecent(kind, id, name) {
  if (!kind || !id) return;
  const list = loadWikiSavedList(WIKI_RECENT_KEY).filter((x) => !(x.kind === kind && Number(x.id) === Number(id)));
  list.unshift({ kind, id: Number(id), name: String(name || '') });
  saveWikiSavedList(WIKI_RECENT_KEY, list.slice(0, 12));
}

let activeWikiConfirmResolver = null;

function closeWikiConfirmModal(result = false) {
  const modal = $('wiki-confirm-modal');
  if (modal) modal.hidden = true;
  if (activeWikiConfirmResolver) {
    const resolve = activeWikiConfirmResolver;
    activeWikiConfirmResolver = null;
    resolve(Boolean(result));
  }
}

function openWikiConfirmModal({ title = '确认操作', bodyHtml = '', okText = '确认执行', infoOnly = false } = {}) {
  const modal = $('wiki-confirm-modal');
  if (!modal) return Promise.resolve(true);
  if (activeWikiConfirmResolver) closeWikiConfirmModal(false);
  $('wiki-confirm-title').textContent = title;
  $('wiki-confirm-body').innerHTML = bodyHtml;
  const okBtn = $('btn-wiki-confirm-ok');
  const cancelBtn = $('btn-wiki-confirm-cancel');
  const closeBtn = $('btn-wiki-confirm-close');
  okBtn.textContent = okText;
  cancelBtn.hidden = Boolean(infoOnly);
  modal.hidden = false;
  return new Promise((resolve) => {
    activeWikiConfirmResolver = resolve;
    okBtn.onclick = () => closeWikiConfirmModal(true);
    cancelBtn.onclick = () => closeWikiConfirmModal(false);
    closeBtn.onclick = () => closeWikiConfirmModal(false);
  });
}

function buildIconUrl(iconPath) {
  if (!iconPath) return '';
  if (/^https:\/\//i.test(iconPath)) return iconPath;
  if (!wikiData?.assetHostUrl) return '';
  return wikiData.assetHostUrl.replace(/\/?$/, '/') + iconPath.replace(/^\/+/, '');
}

async function hydrateIconContainer(boxEl) {
  const url = boxEl && boxEl.dataset ? boxEl.dataset.iconUrl : '';
  if (!url || boxEl.dataset.loaded === '1') return;
  boxEl.dataset.loaded = '1';

  const slot = currentSlot;
  const key = slot + ':' + url;
  let dataUrl = iconDataCache.get(key);
  if (!dataUrl) {
    dataUrl = await window.wikiApi.getIcon(url, slot).catch(() => null);
    if (dataUrl) iconDataCache.set(key, dataUrl);
  }
  if (dataUrl && boxEl.isConnected && slot === currentSlot && boxEl.dataset.iconUrl === url) {
    const imgEl = boxEl.querySelector('img');
    const fbEl = boxEl.querySelector('.thumb-fb');
    if (imgEl) {
      imgEl.src = dataUrl;
      imgEl.hidden = false;
    }
    if (fbEl) fbEl.hidden = true;
  } else if (!dataUrl && boxEl.isConnected && boxEl.classList.contains('schedule-banner')) {
    boxEl.hidden = true;
  }
}

function observeLazyIcons(container) {
  if (!container) return;
  const boxes = container.querySelectorAll('[data-icon-url]');
  if (!boxes.length) return;
  const isInDrawer = Boolean(container.id === 'detail-body' || (container.closest && container.closest('#detail-body')));
  const rootEl = isInDrawer ? $('detail-body') : $('wiki-content');
  if (isInDrawer) {
    if (drawerIconObserver) drawerIconObserver.disconnect();
    drawerIconObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            drawerIconObserver.unobserve(entry.target);
            void hydrateIconContainer(entry.target);
          }
        }
      },
      { root: rootEl, rootMargin: '200px' }
    );
    boxes.forEach((box, idx) => {
      if (idx < 24) void hydrateIconContainer(box);
      else drawerIconObserver.observe(box);
    });
    return;
  }
  if (iconObserver) iconObserver.disconnect();
  iconObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          iconObserver.unobserve(entry.target);
          void hydrateIconContainer(entry.target);
        }
      }
    },
    { root: rootEl, rootMargin: '160px' }
  );
  for (const box of boxes) iconObserver.observe(box);
}

function thumbHtml(iconPath, fallbackChar, cls = 'entry-thumb') {
  const url = buildIconUrl(iconPath);
  if (!url) {
    return `<div class="${cls}"><span class="thumb-fb">${fallbackChar}</span></div>`;
  }
  return `<div class="${cls}" data-icon-url="${url}"><img alt="" hidden><span class="thumb-fb">${fallbackChar}</span></div>`;
}

let wikiLoadSeq = 0;
let loadedSlot = null;
let wikiRefreshTimer = null;

function scheduleWikiRefresh(expectedSlot, expectedSeq, delayMs) {
  if (wikiRefreshTimer) {
    clearTimeout(wikiRefreshTimer);
    wikiRefreshTimer = null;
  }
  wikiRefreshTimer = setTimeout(() => {
    wikiRefreshTimer = null;
    if (currentSlot === expectedSlot && wikiLoadSeq === expectedSeq) {
      loadWikiData(expectedSlot);
    }
  }, delayMs);
}

function resetWikiNavCounts() {
  const ids = [
    'nav-cnt-account',
    'nav-cnt-characters',
    'nav-cnt-summons',
    'nav-cnt-equipments',
    'nav-cnt-rings',
    'nav-cnt-items',
    'nav-cnt-events',
    'nav-cnt-schedule',
    'nav-cnt-weaponPieces',
    'nav-cnt-pieces',
  ];
  for (const id of ids) {
    if ($(id)) $(id).textContent = '--';
  }
}

// Only public unit names, never account fields. Paid translation stays opt-in.
async function fillMissingUnitNames(seq) {
  const names = [...new Set([...(wikiData.characters || []), ...(wikiData.summons || [])]
    .map(u => String(u.name || '').trim())
    .filter(n => n && /[\u3041-\u3096\u30a1-\u30fa]/.test(trLocal(n))))];
  for (let i = 0; i < names.length && seq === wikiLoadSeq; i += 24) {
    const batch = names.slice(i, i + 24);
    const result = await window.wikiApi.translateTexts(batch, {automatic:true}).catch(() => null);
    if (seq !== wikiLoadSeq || !result?.map) return;
    for (const name of batch) {
      const value = result.map[name];
      if (typeof value === 'string' && value !== name && !/[<>]/.test(value)) meta.cache[name] = value;
    }
    if (result.ok === false) break;
  }
  if (names.length && seq === wikiLoadSeq) {
    if (['characters', 'summons', 'account', 'pieces', 'events', 'weaponPieces'].includes(currentSection)) renderCurrentSection();
    if (currentDetail) $('detail-name').textContent = trLocalPlain(currentDetail.name);
  }
}

async function loadWikiData(slotId) {
  if (wikiRefreshTimer) {
    clearTimeout(wikiRefreshTimer);
    wikiRefreshTimer = null;
  }
  const seq = ++wikiLoadSeq;
  closeDetail();
  closeWikiConfirmModal();
  if ($('compare-modal')) $('compare-modal').hidden = true;
  compareList = [];
  if (typeof renderCompareDock === 'function') renderCompareDock();
  effectSearchResults = null;
  scheduleData = null;
  scheduleLoadedSlot = 0;
  detailCache.clear();
  unitNames = {};
  canTranslateWiki = false;
  $('btn-wiki-translate-page').hidden = true;
  const targetSlot = slotId || currentSlot;
  currentSlot = targetSlot;
  wikiData = null;
  wikiHistory = [];
  loadedSlot = null;
  resetWikiNavCounts();
  $('wiki-status').textContent = `正在同步账号 ${targetSlot} 实时数据…`;
  $('wiki-content').innerHTML = `<div class="empty-state">正在读取账号 ${targetSlot} 实时数据…</div>`;
  $('btn-wiki-refresh').disabled = true;
  for (const btn of document.querySelectorAll('#wiki-slot-pills .pill-btn')) {
    btn.dataset.active = String(Number(btn.dataset.slot) === targetSlot);
  }
  try {
    const res = await window.wikiApi.getData(targetSlot);
    if (seq !== wikiLoadSeq || targetSlot !== currentSlot) {
      return;
    }
    if (!res || !res.ok) {
      wikiData = null;
      wikiHistory = [];
      loadedSlot = null;
      resetWikiNavCounts();
      $('wiki-status').textContent = (res && res.error) || '请先在主窗口进入游戏主页';
      $('wiki-content').innerHTML = `<div class="empty-state">${(res && res.error) || '游戏尚未进入主页，请登录进入游戏后点击右上角「刷新数据」。'}</div>`;
      return;
    }
    wikiData = res.data;
    unitNames = res.unitNames || {};
    meta.cache ||= {};
    canTranslateWiki = res.region === 'jp' && res.canTranslate !== false;
    $('btn-wiki-translate-page').hidden = !canTranslateWiki;
    wikiHistory = Array.isArray(res.history) ? res.history : [];
    loadedSlot = targetSlot;
    const acc = wikiData.account || {};
    $('wiki-status').textContent = `账号 ${targetSlot} · ${acc.name || '导师'} (Rank ${acc.level || '--'})`;
    $('nav-cnt-account').textContent = `Lv.${acc.level || '--'}`;
    $('nav-cnt-characters').textContent = `${acc.charOwned}/${acc.charTotal}`;
    $('nav-cnt-summons').textContent = `${acc.summonOwned}/${acc.summonTotal}`;
    $('nav-cnt-equipments').textContent = `${wikiData.equipments.length}`;
    $('nav-cnt-rings').textContent = `${wikiData.ringEffects.length}`;
    $('nav-cnt-items').textContent = `${wikiData.items.length}`;
    if ($('nav-cnt-events')) $('nav-cnt-events').textContent = `${(wikiData.activeEvents || []).length}`;
    $('nav-cnt-weaponPieces').textContent = String(wikiData.weaponPieces?.length || 0);
    if ($('nav-cnt-pieces')) $('nav-cnt-pieces').textContent = `${(wikiData.pieces || []).length}`;
    renderCurrentSection();
    if (res.region === 'jp' && res.autoTranslateNames) void fillMissingUnitNames(seq);
  } finally {
    if (seq === wikiLoadSeq) {
      $('btn-wiki-refresh').disabled = false;
    }
  }
}

function renderAccountSection() {
  const acc = wikiData && wikiData.account;
  if (!acc) {
    $('wiki-content').innerHTML = '<div class="empty-state">暂无账号数据，请先进入游戏后点击刷新。</div>';
    return;
  }
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
  const charPct = pct(acc.charOwned, acc.charTotal);
  const sumPct = pct(acc.summonOwned, acc.summonTotal);
  const ssrChar = acc.charByRarity[4] || { owned: 0, total: 0 };
  const ssrSum = acc.summonByRarity[4] || { owned: 0, total: 0 };
  const attrs = [
    [1, '火属性'], [2, '水属性'], [3, '风属性'], [4, '土属性'], [5, '光属性'], [6, '暗属性'],
  ];

  const charMetaById = new Map((wikiData.characters || []).map((c) => [c.id, c]));
  const todoHtml = (list) => {
    if (!list || !list.length) return '<span style="color:var(--ink-muted);font-size:12px;">全部已持有 SSR 魂友均已达 Lv.80+！</span>';
    return `<div class="card-grid">${list
      .map((u) => {
        const cm = charMetaById.get(u.id);
        const ic = (cm && cm.iconPath) || '';
        const attrCode = (cm && cm.attrCode) || 0;
        const attrTag = attrCode ? `<span class="tag tag-attr-${attrCode}">${u.attr}</span>` : `<span class="tag">${u.attr}</span>`;
        const typeTag = cm && cm.statusTypeLabel ? `<span class="tag">${cm.statusTypeLabel}</span>` : '';
        return `<div class="entry-card" data-kind="character" data-id="${u.id}">
          ${thumbHtml(ic, u.attr)}
          <div class="entry-info">
            <div class="entry-top">
              <div style="display:flex;gap:4px;align-items:center;">
                <span class="tag tag-ssr">SSR</span>
                ${attrTag}
                ${typeTag}
              </div>
              <span class="tag">Lv.${u.level} / 突${u.exceedLimit}</span>
            </div>
            <div class="entry-name">${trLocal(u.name)}</div>
            <div class="entry-meta">
              <button type="button" class="cmp-mini-btn" data-quick-upgrade="${u.id}" title="仅消耗魂友经验书一键拉满当前等级上限">一键升级</button>
            </div>
          </div>
        </div>`;
      })
      .join('')}</div>`;
  };

  const eqc = acc.equipRarityCounts || {};
  const fg = acc.freeGemSummary || { totalGems: acc.unreadStoryGems || 0, claimableNowGems: acc.unreadStoryGems || 0, sources: [] };
  const freeGemRowsHtml = (fg.sources || []).length
    ? `<table class="data-table">
        <thead><tr><th>来源分类</th><th>具体获取途径</th><th>剩余数量</th><th style="text-align:right;">可获免费石</th></tr></thead>
        <tbody>${fg.sources
          .map(
            (s) => `<tr>
              <td><span class="tag ${s.claimableNow ? 'tag-owned' : ''}">${s.category}</span></td>
              <td><strong>${s.label}</strong>${s.category === '剧情挖矿' ? ' <button type="button" class="cmp-mini-btn" data-quick-mine="1" style="margin-left:6px;">立即挖矿</button>' : ''}</td>
              <td style="color:var(--ink-sub);">${s.countText}</td>
              <td style="text-align:right;font-weight:700;color:var(--gold);">+${fmt(s.gems)}</td>
            </tr>`
          )
          .join('')}</tbody>
      </table>`
    : '<div class="empty-state" style="padding:14px 0;">当前所有可统计的剧情、关卡、RAID 首通与任务免费石均已拿满！</div>';

  // Render 30-day Gem Growth SVG Trend Card
  const renderGemHistoryCard = () => {
    const pts = (wikiHistory || []).filter((x) => x && x.date);
    if (pts.length === 0) return '';
    const first = pts[0];
    const last = pts[pts.length - 1];
    const delta = Number(last.totalGem || 0) - Number(first.totalGem || 0);
    const deltaStr = delta >= 0 ? `+${fmt(delta)}` : `${fmt(delta)}`;
    if (pts.length === 1) {
      return `<div class="section-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <h2 style="margin:0;">攒石与养号成长曲线</h2>
          <span class="tag">已记录首日基线：${first.date} · ${fmt(first.totalGem)} 石（明天起自动绘制趋势折线）</span>
        </div>
      </div>`;
    }
    const vals = pts.map((x) => Number(x.totalGem || 0));
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = Math.max(1, maxV - minV);
    const W = 520;
    const H = 88;
    const padX = 12;
    const padY = 12;
    const coords = pts.map((x, idx) => {
      const px = padX + (idx / (pts.length - 1)) * (W - padX * 2);
      const py = H - padY - ((Number(x.totalGem || 0) - minV) / span) * (H - padY * 2);
      return [px.toFixed(1), py.toFixed(1)];
    });
    const linePoints = coords.map((c) => c.join(',')).join(' ');
    const areaPoints = `${coords[0][0]},${H - padY} ${linePoints} ${coords[coords.length - 1][0]},${H - padY}`;
    return `<div class="section-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;">
        <h2 style="margin:0;">攒石与养号成长曲线（近 ${pts.length} 天记录）</h2>
        <span class="tag ${delta >= 0 ? 'tag-owned' : ''}">期间神绊石净变化：${deltaStr}</span>
      </div>
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="92" style="display:block;overflow:visible;">
        <polygon points="${areaPoints}" fill="var(--accent-soft)" opacity="0.65"></polygon>
        <polyline points="${linePoints}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"></polyline>
        ${coords.map(([cx, cy], i) => `<circle cx="${cx}" cy="${cy}" r="3.2" fill="var(--accent)"><title>${pts[i].date}: ${fmt(pts[i].totalGem)} 石 (Rank ${pts[i].level || '--'})</title></circle>`).join('')}
      </svg>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ink-muted);margin-top:4px;">
        <span>${first.date}（${fmt(first.totalGem)} 石 · Rank ${first.level || '--'}）</span>
        <span>${last.date}（${fmt(last.totalGem)} 石 · Rank ${last.level || '--'}）</span>
      </div>
    </div>`;
  };

  $('wiki-content').innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <span class="k-label">导师名 / Rank</span>
        <span class="k-val">${acc.name}</span>
        <span class="k-sub">Rank ${acc.level} · ${acc.joinedGuild ? '已加入公会' : '未入公会'}</span>
      </div>
      <div class="kpi-card">
        <span class="k-label">神绊石资产</span>
        <span class="k-val" style="color:var(--gold);">${fmt(acc.totalGem)}</span>
        <span class="k-sub">免费 ${fmt(acc.freeGem)} · 付费 ${fmt(acc.paidGem)}</span>
      </div>
      <div class="kpi-card">
        <span class="k-label">体力 / 救援 / 药水</span>
        <span class="k-val">${acc.ap}/${acc.maxAp} · RP ${acc.bp}/${acc.maxBp}</span>
        <span class="k-sub">AP药 ${fmt(acc.apPotions)} · RP药 ${fmt(acc.bpPotions)} · 扫荡券 ${fmt(acc.skipTickets)}</span>
      </div>
      <div class="kpi-card">
        <span class="k-label">还可免费获取神绊石</span>
        <span class="k-val" style="color:var(--accent);">+${fmt(fg.totalGems)}</span>
        <span class="k-sub">立即可挖/领 ≈ ${fmt(fg.claimableNowGems)} 石 · 金币 ${fmt(acc.gold)}</span>
      </div>
    </div>

    <div class="section-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;">
        <h2 style="margin:0;">还可免费获取神绊石统计（按来源明细）</h2>
        <span class="tag tag-ssr" style="font-size:12px;">总计可获 +${fmt(fg.totalGems)} 石（约 ${Math.floor(fg.totalGems / 300)} 抽）</span>
      </div>
      ${freeGemRowsHtml}
    </div>

    ${renderGemHistoryCard()}

    <div class="section-card">
      <h2>图鉴收集进度</h2>
      <div class="progress-row">
        <span class="p-name">全魂友图鉴</span>
        <div class="progress-bar"><div class="progress-fill" style="width:${charPct}%"></div></div>
        <span class="p-num">${acc.charOwned} / ${acc.charTotal} (${charPct}%)</span>
      </div>
      <div class="progress-row">
        <span class="p-name">SSR 魂友</span>
        <div class="progress-bar"><div class="progress-fill" style="width:${pct(ssrChar.owned, ssrChar.total)}%;background:var(--gold)"></div></div>
        <span class="p-num">${ssrChar.owned} / ${ssrChar.total} (${pct(ssrChar.owned, ssrChar.total)}%)</span>
      </div>
      <div class="progress-row">
        <span class="p-name">全神器图鉴</span>
        <div class="progress-bar"><div class="progress-fill" style="width:${sumPct}%"></div></div>
        <span class="p-num">${acc.summonOwned} / ${acc.summonTotal} (${sumPct}%)</span>
      </div>
      <div class="progress-row">
        <span class="p-name">SSR 神器</span>
        <div class="progress-bar"><div class="progress-fill" style="width:${pct(ssrSum.owned, ssrSum.total)}%;background:var(--gold)"></div></div>
        <span class="p-num">${ssrSum.owned} / ${ssrSum.total} (${pct(ssrSum.owned, ssrSum.total)}%)</span>
      </div>
    </div>

    <div class="section-card">
      <h2>已持有魂友六属性分布 & 仓库资产</h2>
      <div class="attr-grid" style="margin-bottom:11px;">
        ${attrs.map(([code, label]) => `<div class="attr-pill attr-pill-${code}">${label}<strong>${acc.charByAttr[code] || 0}</strong></div>`).join('')}
      </div>
      <div style="font-size:12px;color:var(--ink-sub);display:flex;gap:16px;flex-wrap:wrap;line-height:1.7;">
        <span>武器仓库：<strong>${acc.equipOwnedCount} / ${acc.equipMaxCount || '--'}</strong>（SSR×${eqc[4] || 0} / SR×${eqc[3] || 0} / R×${eqc[2] || 0} / N×${eqc[1] || 0}）</span>
        <span>洗练书：<strong>${fmt(acc.ringBooksTotal)}</strong> 本（攻${acc.ringBooksByGroup[1] || 0} / 防${acc.ringBooksByGroup[2] || 0} / 支${acc.ringBooksByGroup[3] || 0} / 他${acc.ringBooksByGroup[4] || 0}）</span>
        <span>背包高阶词条(R3+)：<strong>${fmt(acc.ownedHighRankAbilities)}</strong> 个</span>
      </div>
    </div>

    <div class="section-card">
      <h2>待养成提醒（未满 Lv.80 的已持有 SSR 魂友）</h2>
      ${todoHtml(acc.ssrTodoChars)}
    </div>

    ${(() => {
      const favs = loadWikiSavedList(WIKI_FAV_KEY);
      const recents = loadWikiSavedList(WIKI_RECENT_KEY);
      if (!favs.length && !recents.length) return '';
      const kindLabel = (k) => (k === 'character' ? '魂友' : k === 'summon' ? '神器' : '武器');
      const chipList = (arr) => arr.map((x) => `<button type="button" class="preset-chip" data-kind="${x.kind}" data-id="${x.id}">${kindLabel(x.kind)} · ${trLocal(x.name)}</button>`).join('');
      return `<div class="section-card">
        ${favs.length ? `<h2>我的收藏（${favs.length}）</h2><div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:${recents.length ? '10px' : '0'};">${chipList(favs)}</div>` : ''}
        ${recents.length ? `<h2>最近查看</h2><div style="display:flex;flex-wrap:wrap;gap:6px;">${chipList(recents)}</div>` : ''}
      </div>`;
    })()}
  `;

  for (const el of $('wiki-content').querySelectorAll('.entry-card[data-kind], .preset-chip[data-kind]')) {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-quick-upgrade]')) return;
      openDetail(el.dataset.kind, Number(el.dataset.id));
    });
  }
  const dataSlot = loadedSlot;
  const renderSeq = wikiLoadSeq;
  for (const btn of $('wiki-content').querySelectorAll('[data-quick-mine]')) {
    btn.addEventListener('click', async () => {
      if (!wikiData || loadedSlot !== currentSlot || dataSlot !== currentSlot) return;
      btn.disabled = true;
      btn.textContent = '已启动…';
      const r = await window.wikiApi.quickMine(dataSlot);
      btn.textContent = r && r.ok ? '挖矿中 ✓' : (r && r.error) || '失败';
    });
  }
  const accountFp = (wikiData && wikiData.account && wikiData.account.accountFingerprint) || '';
  for (const btn of $('wiki-content').querySelectorAll('[data-quick-upgrade]')) {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!wikiData || loadedSlot !== currentSlot || dataSlot !== currentSlot) return;
      const uid = Number(btn.dataset.quickUpgrade);
      btn.disabled = true;
      btn.textContent = '预览中…';
      const prev = await window.wikiApi.previewUpgrade(dataSlot, 'character', uid, accountFp);
      if (renderSeq !== wikiLoadSeq || dataSlot !== currentSlot) return;
      if (!prev || !prev.ok || !prev.canExecute) {
        btn.textContent = (prev && (prev.reason || prev.error)) || '素材不足';
        btn.disabled = false;
        return;
      }
      const matHtml = (prev.materials || [])
        .map((m) => `<li>${escHtml(m.name)} × <strong>${fmt(m.count)}</strong></li>`)
        .join('');
      const confirmed = await openWikiConfirmModal({
        title: `确认升级：${trLocalPlain(prev.name)}`,
        bodyHtml: `
          <div>账号：<strong>${escHtml((wikiData.account && wikiData.account.name) || `槽位 ${dataSlot}`)}</strong></div>
          <div>等级变化：Lv.${prev.curLv} → 上限 Lv.${prev.maxLv}</div>
          <div style="margin-top:6px;">预计消耗强化材料：</div>
          <ul style="margin:4px 0 0 18px;">${matHtml}</ul>
        `,
        okText: '确认升级',
      });
      if (!confirmed || renderSeq !== wikiLoadSeq || dataSlot !== currentSlot) {
        btn.textContent = '一键升级';
        btn.disabled = false;
        return;
      }
      btn.textContent = '升级中…';
      const r = await window.wikiApi.upgradeUnit(dataSlot, 'character', uid, prev.accountFingerprint || accountFp);
      if (renderSeq !== wikiLoadSeq || dataSlot !== currentSlot) return;
      if (r && r.ok && r.status === 'done') {
        btn.textContent = '已满级 ✓';
        detailCache.clear();
        scheduleWikiRefresh(dataSlot, renderSeq, 500);
      } else {
        btn.textContent = (r && (r.summary || r.error)) || '素材不足';
        btn.disabled = false;
      }
    });
  }
  observeLazyIcons($('wiki-content'));
}

function renderListSection() {
  if (!wikiData) {
    $('wiki-content').innerHTML = '<div class="empty-state">请先点击「刷新数据」读取游戏信息。</div>';
    return;
  }
  const kw = ($('wiki-search').value || '').trim();
  const attr = Number($('wiki-filter-attr').value || 0);
  const statusType = Number(($('wiki-filter-status-type') && $('wiki-filter-status-type').value) || 0);
  const rarity = Number($('wiki-filter-rarity').value || 0);
  const ownedMode = $('wiki-filter-owned').value || 'all';

  if (currentSection === 'characters' || currentSection === 'summons' || currentSection === 'equipments') {
    const kind = currentSection === 'characters' ? 'character' : currentSection === 'summons' ? 'summon' : 'equipment';
    const raw = wikiData[currentSection] || [];
    const filtered = raw.filter((item) => {
      if (attr > 0 && item.attrCode !== attr) return false;
      if (currentSection === 'characters' && statusType > 0 && item.statusType !== statusType) return false;
      if (rarity > 0 && item.rarity !== rarity) return false;
      if (ownedMode === 'owned' && item.owned !== true) return false;
      if (ownedMode === 'unowned' && item.owned !== false) return false;
      if (kw && !matchKeyword(item.name, kw) && !(item.weaponLabel && item.weaponLabel.includes(kw)) && !(item.statusTypeLabel && item.statusTypeLabel.includes(kw))) return false;
      return true;
    });
    const sortBy = ($('wiki-sort-by') && $('wiki-sort-by').value) || 'default';
    if (sortBy !== 'default' && (currentSection === 'characters' || currentSection === 'summons')) {
      filtered.sort((a, b) => Number(b[sortBy] || 0) - Number(a[sortBy] || 0));
    }
    $('wiki-result-count').textContent = `${filtered.length} 项`;
    if (filtered.length === 0) {
      $('wiki-content').innerHTML = '<div class="empty-state">没有符合筛选条件的条目</div>';
      return;
    }
    const html = filtered
      .slice(0, 240)
      .map((it) => {
        const rightTag = it.owned === null
          ? '<span class="tag">库存未知</span>'
          : it.owned
            ? `<span class="tag tag-owned">${kind === 'equipment' ? (it.ownedCount === null ? '库存未知' : `持有×${it.ownedCount}`) : `Lv.${it.level}`}</span>`
            : '<span class="tag">未持有</span>';
        const attrTag = it.attrCode ? `<span class="tag tag-attr-${it.attrCode}">${it.attr}</span>` : '';
        const typeTag = it.statusTypeLabel ? `<span class="tag">${it.statusTypeLabel}</span>` : '';
        const weaponTag = it.weaponLabel ? `<span class="tag">${it.weaponLabel}</span>` : '';
        const awakeTag = it.isAwake ? '<span class="tag tag-ssr">专武</span>' : '';
        const isPicked = compareList.some((c) => c.kind === kind && c.id === it.id);
        const statSub = sortBy !== 'default' && it[sortBy] ? `${sortBy.toUpperCase()} ${fmt(it[sortBy])}` : (it.total ? `战力 ${fmt(it.total)}` : '');
        return `<div class="entry-card" data-owned="${it.owned}" data-kind="${kind}" data-id="${it.id}">
          ${thumbHtml(it.iconPath, it.attr || it.rarityLabel)}
          <div class="entry-info">
            <div class="entry-top">
              <div style="display:flex;gap:4px;align-items:center;min-width:0;flex-wrap:wrap;">
                <span class="tag ${it.rarity >= 4 ? 'tag-ssr' : ''}">${it.rarityLabel}</span>
                ${attrTag}
                ${typeTag}
                ${weaponTag}
                ${awakeTag}
              </div>
              ${rightTag}
            </div>
            <div class="entry-name" title="${escHtml(it.name)}">${trLocal(it.name)}</div>
            <div class="entry-meta">
              <span style="flex:1;">${statSub}</span>
              <button type="button" class="cmp-mini-btn" data-cmp-kind="${kind}" data-cmp-id="${it.id}" data-cmp-name="${escHtml(it.name)}" data-picked="${isPicked}">${isPicked ? '已选' : '+对比'}</button>
            </div>
          </div>
        </div>`;
      })
      .join('');
    $('wiki-content').innerHTML = `<div class="card-grid">${html}</div>`;
    for (const el of $('wiki-content').querySelectorAll('.entry-card')) {
      el.addEventListener('click', (e) => {
        if (e.target && e.target.closest('.cmp-mini-btn')) return;
        openDetail(el.dataset.kind, Number(el.dataset.id));
      });
    }
    for (const cbtn of $('wiki-content').querySelectorAll('.cmp-mini-btn')) {
      cbtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleCompareItem(cbtn.dataset.cmpKind, Number(cbtn.dataset.cmpId), cbtn.dataset.cmpName);
      });
    }
    observeLazyIcons($('wiki-content'));
    return;
  }

  if (currentSection === 'rings') {
    const filtered = (wikiData.ringEffects || []).filter((r) => {
      if (rarity > 0 && r.rank !== rarity) return false;
      if (ownedMode === 'owned' && (r.ownedCount === null || r.ownedCount <= 0)) return false;
      if (ownedMode === 'unowned' && (r.ownedCount === null || r.ownedCount > 0)) return false;
      if (kw && !matchKeyword(r.name, kw) && !r.groupLabel.includes(kw) && !r.unitLabel.includes(kw)) return false;
      return true;
    });
    $('wiki-result-count').textContent = `${filtered.length} 条`;
    const rows = filtered
      .slice(0, 300)
      .map(
        (r) => `<tr>
          <td><span class="tag ${r.rank >= 4 ? 'tag-ssr' : ''}">R${r.rank}</span></td>
          <td>${escHtml(r.unitLabel)} · ${escHtml(r.groupLabel)}</td>
          <td><strong>${trLocal(r.name)}</strong>${trLocal(r.name) !== escHtml(r.name) ? `<div style="font-size:11px;color:var(--ink-muted)">${escHtml(r.name)}</div>` : ''}</td>
          <td style="text-align:right;font-weight:650;">${r.ownedCount === null ? '未知' : (r.ownedCount > 0 ? `×${r.ownedCount}` : '0')}</td>
        </tr>`
      )
      .join('');
    $('wiki-content').innerHTML = `<table class="data-table"><thead><tr><th>品质</th><th>适用/分类</th><th>词条效果</th><th style="text-align:right">背包库存</th></tr></thead><tbody>${rows}</tbody></table>`;
    return;
  }

  if (currentSection === 'items') {
    const filtered = (wikiData.items || []).filter((it) => {
      if (ownedMode === 'owned' && (it.count === null || it.count <= 0)) return false;
      if (ownedMode === 'unowned' && (it.count === null || it.count > 0)) return false;
      if (kw && !matchKeyword(it.name, kw) && !matchKeyword(it.description, kw)) return false;
      return true;
    });
    $('wiki-result-count').textContent = `${filtered.length} 件`;
    const rows = filtered
      .slice(0, 300)
      .map(
        (it) => `<tr>
          <td>
            <div class="item-cell-flex">
              ${thumbHtml(it.iconPath, '物', 'item-mini-thumb')}
              <div>
                <strong>${trLocal(it.name)}</strong>
                ${trLocal(it.name) !== escHtml(it.name) ? `<div style="font-size:11px;color:var(--ink-muted)">${escHtml(it.name)}</div>` : ''}
              </div>
            </div>
          </td>
          <td style="color:var(--ink-sub);">${trLocal(it.description) || '-'}</td>
          <td style="text-align:right;font-weight:650;white-space:nowrap;">${it.count === null ? '未知' : (it.count > 0 ? fmt(it.count) : '0')}</td>
          <td style="text-align:right;white-space:nowrap;"><button type="button" class="btn-ghost" data-drop-type="${it.itemType}" data-drop-id="${it.id}" data-drop-name="${escHtml(it.name)}">查掉落</button></td>
        </tr>`
      )
      .join('');
    $('wiki-content').innerHTML = `<table class="data-table"><thead><tr><th>道具 / 素材</th><th>说明</th><th style="text-align:right">持有数</th><th style="text-align:right">获取途径</th></tr></thead><tbody>${rows}</tbody></table>`;
    for (const dbtn of $('wiki-content').querySelectorAll('button[data-drop-id]')) {
      dbtn.addEventListener('click', () => openItemDrops(Number(dbtn.dataset.dropType), Number(dbtn.dataset.dropId), dbtn.dataset.dropName));
    }
    observeLazyIcons($('wiki-content'));
  }
}

function renderEffectSearchSection() {
  const presets = ['降防', '回血', '护盾', '减伤', '驱散', '净化', '充能', '暴击', '全体', '异常', '增伤', '加速'];
  const listHtml = (() => {
    if (!effectSearchResults) {
      return '<div class="empty-state">点击上方预设标签或输入效果关键词（如 降防 / 回血 / 驱散 / 全体），秒搜全图鉴魂友、神器与武器</div>';
    }
    if (effectSearchResults.length === 0) {
      return `<div class="empty-state">未找到包含「${effectSearchQuery}」效果的单位</div>`;
    }
    return `<table class="data-table"><thead><tr><th>类型</th><th>名称</th><th>属性/稀有度</th><th>命中技能与效果</th><th>状态</th></tr></thead><tbody>${effectSearchResults
      .map(
        (r) => `<tr style="cursor:pointer;" data-kind="${r.kind}" data-id="${r.id}">
          <td><span class="tag">${r.kindLabel}</span></td>
          <td><strong>${trLocal(r.name)}</strong></td>
          <td><span class="tag ${r.rarity >= 4 ? 'tag-ssr' : ''}">${r.rarityLabel}</span> <span class="tag">${r.attr}</span></td>
          <td><div style="font-weight:600;">${trLocal(r.matchedSkill)}</div><div style="font-size:11px;color:var(--ink-sub);">${trLocal(r.matchedDesc)}</div></td>
          <td><span class="tag ${r.owned ? 'tag-owned' : ''}">${r.owned ? '已持有' : '未持有'}</span></td>
        </tr>`
      )
      .join('')}</tbody></table>`;
  })();

  $('wiki-content').innerHTML = `
    <div class="effect-search-bar">
      <input id="effect-search-input" type="search" value="${effectSearchQuery}" placeholder="输入中文或日文效果词（如：降防、回血、驱散、神絆ゲージ、全体）…">
      <button type="button" class="btn-primary" id="btn-effect-search">反查全图鉴</button>
    </div>
    <div class="preset-chips">
      ${presets.map((p) => `<button type="button" class="preset-chip" data-preset="${p}">${p}</button>`).join('')}
    </div>
    ${listHtml}
  `;

  const trigger = async (q) => {
    const query = String(q || '').trim();
    if (!query) return;
    const loadSeq = wikiLoadSeq;
    const reqSlot = currentSlot;
    effectSearchQuery = query;
    $('btn-effect-search').disabled = true;
    $('btn-effect-search').textContent = '检索中…';
    const res = await window.wikiApi.searchEffect(reqSlot, query);
    if (loadSeq !== wikiLoadSeq || reqSlot !== currentSlot) return;
    effectSearchResults = (res && res.results) || [];
    renderEffectSearchSection();
  };

  $('btn-effect-search').addEventListener('click', () => trigger($('effect-search-input').value));
  $('effect-search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') trigger($('effect-search-input').value);
  });
  for (const chip of $('wiki-content').querySelectorAll('.preset-chip')) {
    chip.addEventListener('click', () => trigger(chip.dataset.preset));
  }
  for (const tr of $('wiki-content').querySelectorAll('tr[data-kind]')) {
    tr.addEventListener('click', () => openDetail(tr.dataset.kind, Number(tr.dataset.id)));
  }
}

function renderEventsSection() {
  if (!wikiData) {
    $('wiki-content').innerHTML = '<div class="empty-state">请先刷新数据</div>';
    return;
  }
  const evs = wikiData.activeEvents || [];
  const exs = wikiData.exchanges || [];
  const evHtml = evs.length
    ? evs
        .map(
          (ev) => `<div class="section-card">
            <h2>${trLocal(ev.name)} <span style="font-size:11px;font-weight:400;color:var(--ink-muted);margin-left:8px;">${ev.toDate ? `截止 ${ev.toDate}` : ''}</span></h2>
            ${
              ev.boostUnits && ev.boostUnits.length
                ? `<div style="display:flex;flex-wrap:wrap;gap:6px;">${ev.boostUnits
                    .map(
                      (u) => `<button type="button" class="preset-chip" data-kind="${u.kind}" data-id="${u.id}" style="${u.owned ? 'border-color:var(--ok);color:var(--ok);background:var(--ok-soft);' : ''}">${u.kind === 'summon' ? '神器' : '魂友'} · ${trLocal(u.name)}${u.owned ? ' ✓' : ''}</button>`
                    )
                    .join('')}</div>`
                : '<span style="font-size:12px;color:var(--ink-muted);">该活动无特定倍率加成角色</span>'
            }
          </div>`
        )
        .join('')
    : '<div class="section-card"><div class="empty-state">当前没有开放中的限时活动</div></div>';

  const exHtml = exs.length
    ? exs
        .map(
          (ex) => `<div class="section-card">
            <h2>交换所：${trLocal(ex.name)}</h2>
            <table class="data-table">
              <thead><tr><th>可兑换道具</th><th>消耗</th><th style="text-align:right">剩余可换</th></tr></thead>
              <tbody>${ex.items
                .map(
                  (it) => `<tr style="${it.highValue ? 'background:var(--gold-soft);' : ''}">
                    <td><strong>${trLocal(it.name)}</strong>${it.highlightTag ? ` <span class="tag tag-ssr" style="margin-left:5px;">${it.highlightTag}</span>` : ''}</td>
                    <td style="color:var(--ink-sub);">${trLocal(it.costName) || '货币'} ×${fmt(it.costCount)}（持有 ${fmt(it.ownedCost)}）</td>
                    <td style="text-align:right;font-weight:650;">${it.remain < 0 ? '不限' : `余 ${it.remain}/${it.limit}`}</td>
                  </tr>`
                )
                .join('')}</tbody>
            </table>
          </div>`
        )
        .join('')
    : '';

  $('wiki-content').innerHTML = evHtml + exHtml;
  for (const btn of $('wiki-content').querySelectorAll('button[data-kind]')) {
    btn.addEventListener('click', () => openDetail(btn.dataset.kind, Number(btn.dataset.id)));
  }
}

function renderWeaponPieces() {
  const parent = $('wiki-content');
  const kw = $('wiki-search').value.trim();
  const attr = Number($('wiki-filter-attr').value);
  const owned = $('wiki-filter-owned').value;
  const mode = $('wiki-weapon-status').value;
  const rows = (wikiData?.weaponPieces || []).filter(w => {
    if (attr && w.attrCode !== attr) return false;
    if (owned !== 'all' && w.owned !== (owned === 'owned')) return false;
    if (kw && !matchKeyword(w.name,kw) && !matchKeyword(w.weaponName,kw)) return false;
    if (mode === 'ready') return w.exchanged === false && w.count >= 100;
    if (mode === 'missing') return w.exchanged === false && w.count != null && w.count < 100;
    if (mode !== 'all') return w.unlocked === (mode === 'unlocked');
    return true;
  }).sort((a,b) => (b.count ?? -1) - (a.count ?? -1));
  $('wiki-result-count').textContent = rows.length + ' 项';
  parent.replaceChildren();
  const grid = document.createElement('div');
  grid.className = 'card-grid';
  for (const w of rows) {
    const card = document.createElement('div');
    card.className = 'section-card wp-card';
    for (const weapon of [false,true]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const id = weapon ? w.equipmentId : w.unitId;
      btn.disabled = !id;
      btn.innerHTML = thumbHtml(weapon ? w.weaponIcon : w.icon, weapon ? '武' : w.attr);
      const text = document.createElement('span');
      const name = document.createElement('strong');
      const subtitle = document.createElement('small');
      name.textContent = trLocalPlain(weapon ? w.weaponName : w.name) || '专武';
      subtitle.textContent = weapon
        ? [w.unlocked == null ? '解锁未知' : w.unlocked ? '已解锁' : '未解锁',
           w.exchanged == null ? '兑换未知' : w.exchanged ? '已兑换' : '未兑换'].join(' · ')
        : w.attr + ' · ' + (w.owned == null ? '持有未知' : w.owned ? '已持有' : '未持有');
      text.append(name, subtitle);
      btn.append(text);
      btn.addEventListener('click', () => openDetail(weapon ? 'equipment' : w.kind,id));
      card.append(btn);
    }
    const progress = document.createElement('progress');
    progress.max = 100;
    progress.value = w.count ?? 0;
    const note = document.createElement('small');
    note.textContent = w.count == null ? '碎片库存未知' : w.count + ' / 100 片 · ' +
      (w.count < 100 ? '还差 ' + (100-w.count) + ' 片' : w.exchanged === false ? '已达兑换目标' : '已达目标');
    card.append(progress,note);
    grid.append(card);
  }
  if (!rows.length) grid.textContent = '暂无匹配的专武，请调整筛选或刷新数据。';
  parent.append(grid);
  observeLazyIcons(parent);
}

function renderPiecesSection() {
  if (!wikiData) {
    $('wiki-content').innerHTML = '<div class="empty-state">请先刷新数据</div>';
    return;
  }
  const readyList = wikiData.breakthroughReady || [];
  const kw = ($('wiki-search').value || '').trim();
  const filtered = (wikiData.pieces || []).filter((p) => {
    if (kw && !matchKeyword(p.name, kw) && !p.kindLabel.includes(kw)) return false;
    return true;
  });
  $('wiki-result-count').textContent = `${filtered.length} 种（可突破 ${readyList.length}）`;

  const btCardHtml = readyList.length
    ? `<div class="section-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;">
          <div>
            <h2 style="margin:0;">专属碎片可突破清单（${readyList.length} 位）</h2>
            <div style="font-size:11.5px;color:var(--ink-muted);margin-top:2px;">仅消耗对应单位专属碎片与金币，绝不动用通用突破石与神绊石</div>
          </div>
          <button type="button" class="btn-primary" id="btn-bt-all">一键全部用专属碎片突破</button>
        </div>
        <div class="card-grid">${readyList
          .map(
            (u) => `<div class="entry-card" data-kind="${u.kind}" data-id="${u.id}">
              ${thumbHtml(u.iconPath, u.attr)}
              <div class="entry-info">
                <div class="entry-top">
                  <div style="display:flex;gap:4px;align-items:center;">
                    <span class="tag ${u.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${u.rarityLabel || u.kindLabel}</span>
                    <span class="tag tag-attr-${u.attrCode}">${u.attr}</span>
                  </div>
                  <span class="tag tag-owned">突${u.curEx} → 突${u.curEx + 1}</span>
                </div>
                <div class="entry-name" title="${u.name}">${trLocal(u.name)}</div>
                <div class="entry-meta">
                  <span>碎片 ${u.ownedPieces}/${u.needPieces}</span>
                  <button type="button" class="cmp-mini-btn" data-bt-one="${u.kind}:${u.id}">突破</button>
                </div>
              </div>
            </div>`
          )
          .join('')}</div>
      </div>`
    : `<div class="section-card"><div style="font-size:12.5px;color:var(--ink-muted);">当前没有专属碎片已攒够的待突破魂友或神器。</div></div>`;

  const html = filtered
    .slice(0, 240)
    .map(
      (p) => `<div class="entry-card" data-kind="${p.kind}" data-id="${p.id}">
        ${thumbHtml(p.iconPath, '碎')}
        <div class="entry-info">
          <div class="entry-top">
            <span class="tag">${p.kindLabel}</span>
            <span class="tag ${p.ownedUnit ? 'tag-owned' : ''}">${p.ownedUnit ? '已持有本体' : '未持有本体'}</span>
          </div>
          <div class="entry-name" title="${p.name}">${trLocal(p.name)}</div>
          <div class="entry-meta"><span>碎片库存：<strong>×${fmt(p.count)}</strong></span></div>
        </div>
      </div>`
    )
    .join('');
  $('wiki-content').innerHTML = `${btCardHtml}<div class="card-grid">${html || '<div class="empty-state">仓库暂无匹配的碎片</div>'}</div>`;

  for (const el of $('wiki-content').querySelectorAll('.entry-card')) {
    if (['character', 'summon', 'equipment'].includes(el.dataset.kind)) {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-bt-one]')) return;
        openDetail(el.dataset.kind, Number(el.dataset.id));
      });
    }
  }
  const piecesDataSlot = loadedSlot;
  const piecesRenderSeq = wikiLoadSeq;
  const piecesAccountFp = (wikiData && wikiData.account && wikiData.account.accountFingerprint) || '';
  for (const btn of $('wiki-content').querySelectorAll('[data-bt-one]')) {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!wikiData || loadedSlot !== currentSlot || piecesDataSlot !== currentSlot) return;
      const [k, i] = btn.dataset.btOne.split(':');
      btn.disabled = true;
      btn.textContent = '预览中…';
      const prev = await window.wikiApi.previewBreakthrough(piecesDataSlot, k, Number(i), piecesAccountFp);
      if (piecesRenderSeq !== wikiLoadSeq || piecesDataSlot !== currentSlot) return;
      if (!prev || !prev.ok || !prev.canExecute) {
        btn.textContent = (prev && (prev.reason || prev.error)) || '不可突破';
        btn.disabled = false;
        return;
      }
      const confirmed = await openWikiConfirmModal({
        title: `确认突破：${trLocalPlain(prev.name)}`,
        bodyHtml: `
          <div>账号：<strong>${escHtml((wikiData.account && wikiData.account.name) || `槽位 ${piecesDataSlot}`)}</strong></div>
          <div>突破进度：${prev.curEx} 突 → <strong>${prev.nextEx} 突</strong>（上限 ${prev.maxEx} 突）</div>
          <div>消耗专属碎片：<strong>${fmt(prev.needPiece)}</strong>（当前持有 ${fmt(prev.ownedPiece)}，绝不消耗万能突破石）</div>
          <div>消耗金币：<strong>${fmt(prev.price)}</strong>（当前持有 ${fmt(prev.gold)}）</div>
        `,
        okText: '确认突破',
      });
      if (!confirmed || piecesRenderSeq !== wikiLoadSeq || piecesDataSlot !== currentSlot) {
        btn.textContent = '突破';
        btn.disabled = false;
        return;
      }
      btn.textContent = '突破中…';
      const r = await window.wikiApi.breakthroughUnit(piecesDataSlot, k, Number(i), prev.accountFingerprint || piecesAccountFp);
      if (piecesRenderSeq !== wikiLoadSeq || piecesDataSlot !== currentSlot) return;
      if (r && r.ok && r.status === 'done') {
        btn.textContent = '已突破 ✓';
        detailCache.clear();
        scheduleWikiRefresh(piecesDataSlot, piecesRenderSeq, 450);
      } else {
        btn.textContent = (r && (r.summary || r.error)) || '失败';
        btn.disabled = false;
      }
    });
  }
  const btAllBtn = $('btn-bt-all');
  if (btAllBtn) {
    btAllBtn.addEventListener('click', async () => {
      if (!wikiData || loadedSlot !== currentSlot || piecesDataSlot !== currentSlot) return;
      const totalGold = readyList.reduce((s, u) => s + Number(u.price || 0), 0);
      const listPreviewHtml = readyList
        .map((u) => `<li>${escHtml(u.kindLabel)} <strong>${trLocal(u.name)}</strong>：${u.curEx}→${u.curEx + 1} 突，消耗专属碎片 ${fmt(u.needPieces)}、金币 ${fmt(u.price)}</li>`)
        .join('');
      const confirmed = await openWikiConfirmModal({
        title: `确认批量突破 (${readyList.length} 项)`,
        bodyHtml: `
          <div>账号：<strong>${escHtml((wikiData.account && wikiData.account.name) || `槽位 ${piecesDataSlot}`)}</strong></div>
          <div>预计总消耗金币：<strong>${fmt(totalGold)}</strong>（仅消耗各单位专属碎片，绝不消耗万能石）</div>
          <ul style="margin:8px 0 0 18px;max-height:220px;overflow:auto;">${listPreviewHtml}</ul>
        `,
        okText: '确认批量突破',
      });
      if (!confirmed || piecesRenderSeq !== wikiLoadSeq || piecesDataSlot !== currentSlot) return;
      btAllBtn.disabled = true;
      btAllBtn.textContent = `正在依次突破 (${readyList.length})…`;
      const r = await window.wikiApi.breakthroughAll(
        piecesDataSlot,
        readyList.map((u) => ({ kind: u.kind, id: u.id, name: u.name })),
        piecesAccountFp
      );
      if (piecesRenderSeq !== wikiLoadSeq || piecesDataSlot !== currentSlot) return;
      const modified = (r && Array.isArray(r.modified)) ? r.modified : [];
      const failed = (r && Array.isArray(r.failed)) ? r.failed : [];
      if (failed.length > 0 || (r && r.aborted)) {
        btAllBtn.textContent = `完成 ${modified.length} / 失败 ${failed.length}`;
        const modHtml = modified.length
          ? `<div style="margin-top:6px;"><strong>已修改项目（${modified.length}）：</strong><ul style="margin:4px 0 0 18px;">${modified.map((m) => `<li>${escHtml(m.summary || m.name)}</li>`).join('')}</ul></div>`
          : '<div style="margin-top:6px;">已修改项目：无</div>';
        const failHtml = failed.length
          ? `<div style="margin-top:8px;color:var(--danger,#c0392b);"><strong>失败 / 未确认项目（${failed.length}）：</strong><ul style="margin:4px 0 0 18px;">${failed.map((f) => `<li>${escHtml(f.name)}：${escHtml(f.error)}</li>`).join('')}</ul></div>`
          : '';
        await openWikiConfirmModal({
          title: r && r.aborted ? '批量突破已中止（请核对已修改项目）' : '批量突破部分失败（请核对明细）',
          bodyHtml: `${modHtml}${failHtml}`,
          okText: '知道了',
          infoOnly: true,
        });
      } else {
        btAllBtn.textContent = r && r.ok ? `已完成 ${r.doneCount} 位突破 ✓` : '突破失败';
      }
      detailCache.clear();
      scheduleWikiRefresh(piecesDataSlot, piecesRenderSeq, 600);
    });
  }
  observeLazyIcons($('wiki-content'));
}

async function openItemDrops(itemType, itemId, itemName) {
  const seq = ++detailSeq;
  $('btn-detail-translate').hidden = true;
  $('detail-backdrop').hidden = false;
  $('wiki-detail').hidden = false;
  $('detail-name').textContent = trLocalPlain(itemName);
  $('detail-tags').innerHTML = '<span class="tag">掉落反查</span>';
  $('detail-avatar').hidden = true;
  $('detail-avatar-fallback').hidden = false;
  $('detail-avatar-fallback').textContent = '落';
  $('detail-body').innerHTML = '<div class="empty-state">正在全图鉴检索掉落关卡与 RAID…</div>';
  currentDetail = null;

  const res = await window.wikiApi.findDrops(currentSlot, itemType, itemId);
  if (seq !== detailSeq) return;
  const sources = (res && res.sources) || [];
  if (sources.length === 0) {
    $('detail-body').innerHTML = '<div class="empty-state">暂未在主线/日常/常驻与活动 RAID 中检索到该道具的直接掉落（可能来自商店/交换所/活动任务或抽箱）。</div>';
    return;
  }
  $('detail-body').innerHTML = `<table class="data-table"><thead><tr><th>分类</th><th>关卡 / RAID 名称</th><th>说明</th></tr></thead><tbody>${sources
    .map((s) => `<tr><td><span class="tag">${s.category}</span></td><td><strong>${trLocal(s.stageName)}</strong></td><td style="color:var(--ink-sub);">${s.detail}</td></tr>`)
    .join('')}</tbody></table>`;
}

function toggleCompareItem(kind, id, name) {
  const idx = compareList.findIndex((x) => x.kind === kind && x.id === id);
  if (idx >= 0) {
    compareList.splice(idx, 1);
  } else {
    if (compareList.length >= 3) compareList.shift();
    compareList.push({ kind, id, name });
  }
  renderCompareDock();
  renderCurrentSection();
}

function renderCompareDock() {
  const dock = $('compare-dock');
  if (!dock) return;
  if (compareList.length === 0) {
    dock.hidden = true;
    return;
  }
  dock.hidden = false;
  $('compare-dock-items').innerHTML = compareList
    .map((c) => `<span class="compare-chip">${trLocal(c.name)} <button type="button" class="cmp-mini-btn" data-rm="${c.kind}:${c.id}">✕</button></span>`)
    .join('');
  for (const rm of $('compare-dock-items').querySelectorAll('[data-rm]')) {
    rm.addEventListener('click', () => {
      const [k, i] = rm.dataset.rm.split(':');
      toggleCompareItem(k, Number(i), '');
    });
  }
}

async function openCompareModal() {
  if (compareList.length === 0) return;
  const loadSeq = wikiLoadSeq;
  const reqSlot = currentSlot;
  const listSnap = compareList.slice();
  $('compare-modal').hidden = false;
  $('compare-modal-body').innerHTML = '<div class="empty-state">正在加载对比单位的完整面板与技能…</div>';
  const details = [];
  for (const item of listSnap) {
    const res = await window.wikiApi.getDetail(reqSlot, item.kind, item.id);
    if (loadSeq !== wikiLoadSeq || reqSlot !== currentSlot) return;
    if (res && res.ok && res.detail) details.push(res.detail);
  }
  if (loadSeq !== wikiLoadSeq || reqSlot !== currentSlot) return;
  if (details.length === 0) {
    $('compare-modal-body').innerHTML = '<div class="empty-state">加载失败，请重试</div>';
    return;
  }
  const statKeys = ['total', 'hp', 'atk', 'matk', 'def', 'mdef', 'spd', 'mind'];
  const maxByKey = {};
  for (const k of statKeys) {
    maxByKey[k] = Math.max(...details.map((d) => (d.stats ? Number(d.stats[k] || 0) : 0)));
  }
  $('compare-modal-body').innerHTML = `<div class="compare-cols">${details
    .map((d) => {
      const s = d.stats || {};
      const cell = (label, key) => {
        const val = Number(s[key] || 0);
        const best = details.length > 1 && val > 0 && val === maxByKey[key];
        return `<div class="stat-cell">${label}<strong class="${best ? 'stat-best' : ''}">${fmt(val)}</strong></div>`;
      };
      return `<div class="compare-col">
        <div><strong>${trLocal(d.name)}</strong><div style="font-size:11px;color:var(--ink-muted);margin-top:2px;">${[d.rarityLabel, d.attr, d.statusTypeLabel, d.weaponLabel].filter(Boolean).join(' · ')}</div></div>
        ${d.stats ? `<div class="stat-table">${cell('战力', 'total')}${cell('HP', 'hp')}${cell('物攻', 'atk')}${cell('魔攻', 'matk')}${cell('物防', 'def')}${cell('魔防', 'mdef')}${cell('速度', 'spd')}${cell('回复', 'mind')}</div>` : ''}
        ${(d.skills || []).map((sk) => `<div class="skill-box"><div class="skill-box-head"><span class="tag">${escHtml(sk.kind)}</span><span>${trLocal(sk.name)}</span></div><p>${trLocal(sk.description)}</p></div>`).join('')}
      </div>`;
    })
    .join('')}</div>`;
}

function renderGuideSection() {
  const glossary = [
    ['オルトー', '欧特', '魂绊导精灵'],
    ['タストロ', '塔斯特洛', '官方固定译名'],
    ['グロースレクトロ', '格洛斯雷特洛', '简称格洛斯校长'],
    ['ボンショウ', '梵钟', '赤瞳恋人 梵钟'],
    ['マゲイロ', '马盖洛', '真心致圣夜 马盖洛'],
    ['エルベア / ノーチェ / アイギス', '艾尔贝 / 诺切 / 埃癸斯', '官方译名'],
    ['アルケー / カラハ / ゴットフリート', '阿尔基 / 卡拉赫 / 戈特弗里德', '官方译名'],
    ['エクスカリバー / カリバーン', '王者之剑 / 湖中剑', '神器官译'],
    ['セルドア / ガブ', '西奥多 / 葛卜', '官方译名'],
    ['ヴェストリア / テサロニア / クサン', '维斯托利亚 / 堤沙罗尼亚 / 库桑', '世界观地名'],
    ['スティリア / キンシュー / ラピマニア / イルヴァルド', '斯蒂利亚 / 畿州 / 拉皮玛尼亚 / 伊尔瓦尔德', '四大地区/魔法学校'],
  ];
  $('wiki-content').innerHTML = `
    <div class="section-card">
      <h2>六属性克制速查</h2>
      <div style="font-size:13px;line-height:1.9;color:var(--ink);">
        <div><strong>四元素循环：</strong> 火 → 克制 风 → 克制 土（日服原 THUNDER 图标） → 克制 水 → 克制 火</div>
        <div><strong>光暗互克：</strong> 光 ↔ 暗（互相克制，对彼此造成更高伤害）</div>
        <div style="color:var(--ink-sub);font-size:12px;">助手的「智能属性克制挑队」与「一键六属性队」均严格遵循此克制关系自动选队。</div>
      </div>
    </div>
    <div class="section-card">
      <h2>《神绊的导师》官译专有名词对照表</h2>
      <table class="data-table">
        <thead><tr><th>日文原名</th><th>简体中文官译</th><th>备注</th></tr></thead>
        <tbody>${glossary.map(([jp, zh, note]) => `<tr><td>${jp}</td><td><strong>${zh}</strong></td><td>${note}</td></tr>`).join('')}</tbody>
      </table>
    </div>
  `;
}

function renderCurrentSection() {
  const showToolbar = !['account', 'effectSearch', 'events', 'schedule'].includes(currentSection);
  $('wiki-toolbar').hidden = !showToolbar;
  $('wiki-filter-attr').hidden = ['rings', 'items', 'pieces'].includes(currentSection);
  if ($('wiki-filter-status-type')) $('wiki-filter-status-type').hidden = currentSection !== 'characters';
  $('wiki-filter-rarity').hidden = ['items', 'pieces', 'weaponPieces'].includes(currentSection);
  $('wiki-weapon-status').hidden = currentSection !== 'weaponPieces';
  $('wiki-filter-owned').hidden = currentSection === 'pieces';
  if ($('wiki-sort-by')) $('wiki-sort-by').hidden = !['characters', 'summons'].includes(currentSection);

  if (currentSection === 'account') renderAccountSection();
  else if (currentSection === 'effectSearch') renderEffectSearchSection();
  else if (currentSection === 'events') renderEventsSection();
  else if (currentSection === 'schedule') renderScheduleSection();
  else if (currentSection === 'weaponPieces') renderWeaponPieces();
  else if (currentSection === 'pieces') renderPiecesSection();
  else renderListSection();
}

function formatRemainingText(nowMs, fromTs, toTs, status) {
  if (status === 'upcoming' && fromTs > nowMs) {
    const days = Math.ceil((fromTs - nowMs) / 86400000);
    return days <= 1 ? '即将开启' : `${days} 天后开启`;
  }
  if (status === 'active') {
    if (toTs > nowMs) {
      const diffH = Math.ceil((toTs - nowMs) / 3600000);
      return diffH < 48 ? `剩余 ${diffH} 小时` : `剩余 ${Math.ceil(diffH / 24)} 天`;
    }
    return '当前开放中';
  }
  if (status === 'ended' && toTs > 0) {
    const ago = Math.max(0, Math.floor((nowMs - toTs) / 86400000));
    return ago === 0 ? '今日已结束' : `${ago} 天前结束`;
  }
  if (status === 'permanent') return '常驻开放';
  return '主表未附带日期';
}

function renderScheduleStatusBadge(status) {
  if (status === 'active') return '<span class="tag tag-owned">进行中</span>';
  if (status === 'upcoming') return '<span class="tag tag-ssr">即将开放</span>';
  if (status === 'permanent') return '<span class="tag">常驻</span>';
  if (status === 'unknown') return '<span class="tag">往期归档</span>';
  return '<span class="tag">已结束</span>';
}

function openImageLightbox(imgSrc, caption) {
  if (!imgSrc) return;
  const existing = document.getElementById('wiki-portrait-lightbox');
  if (existing) existing.remove();
  const overlay = document.createElement('div');
  overlay.id = 'wiki-portrait-lightbox';
  overlay.className = 'portrait-lightbox';
  overlay.innerHTML = `
    <div class="portrait-lightbox-bar">
      <span>${escHtml(caption || '官方图片预览')}</span>
      <button type="button" class="portrait-lightbox-close">关闭 (Esc)</button>
    </div>
    <img class="portrait-lightbox-img" src="${escHtml(imgSrc)}" alt="${escHtml(caption || '')}">
  `;
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onEsc);
  };
  const onEsc = (ev) => {
    if (ev.key === 'Escape') close();
  };
  overlay.addEventListener('click', (ev) => {
    if (ev.target === overlay || ev.target.classList.contains('portrait-lightbox-close')) close();
  });
  document.addEventListener('keydown', onEsc);
  document.body.appendChild(overlay);
}

function mountDrawerImageGallery(container, urls, captionPrefix) {
  const cleanUrls = (urls || []).filter(Boolean);
  if (!container || cleanUrls.length === 0) return;
  const slot = currentSlot;
  let activeIdx = 0;
  const stage = container.querySelector('.sch-gallery-stage');
  const img = container.querySelector('.sch-gallery-img');
  const loading = container.querySelector('.sch-gallery-loading');
  const zoomBtn = container.querySelector('.sch-gallery-zoom');
  const tabs = container.querySelectorAll('.sch-gallery-tab');

  const showAt = async (idx, autoAdvance = false) => {
    activeIdx = idx;
    for (const t of tabs) t.dataset.active = String(Number(t.dataset.gidx) === idx);
    if (img) img.hidden = true;
    if (loading) {
      loading.hidden = false;
      loading.textContent = '官方图片加载中…';
    }
    const rawUrl = buildIconUrl(cleanUrls[idx]);
    if (!rawUrl) {
      if (autoAdvance && idx + 1 < cleanUrls.length) return showAt(idx + 1, true);
      if (autoAdvance) container.hidden = true;
      return;
    }
    try {
      let dataUrl = iconDataCache.get(rawUrl);
      if (dataUrl === undefined) {
        dataUrl = await window.wikiApi.getIcon(rawUrl, slot);
        iconDataCache.set(rawUrl, dataUrl || '');
      }
      if (activeIdx !== idx) return;
      if (dataUrl && img) {
        img.src = dataUrl;
        img.hidden = false;
        if (loading) loading.hidden = true;
      } else if (autoAdvance && idx + 1 < cleanUrls.length) {
        return showAt(idx + 1, true);
      } else if (autoAdvance) {
        container.hidden = true;
      } else if (loading) {
        loading.textContent = '该图片暂不可用';
      }
    } catch {
      if (autoAdvance && idx + 1 < cleanUrls.length) return showAt(idx + 1, true);
      if (autoAdvance) container.hidden = true;
      else if (activeIdx === idx && loading) loading.textContent = '图片加载失败';
    }
  };

  for (const t of tabs) {
    t.addEventListener('click', () => void showAt(Number(t.dataset.gidx) || 0, false));
  }
  const triggerZoom = () => {
    if (img && !img.hidden && img.src) {
      openImageLightbox(img.src, `${captionPrefix}（图 ${activeIdx + 1}/${cleanUrls.length}）`);
    }
  };
  if (stage) stage.addEventListener('click', triggerZoom);
  if (zoomBtn) zoomBtn.addEventListener('click', triggerZoom);
  void showAt(0, true);
}

function buildGalleryBlockHtml(urls, label) {
  const list = (urls || []).filter(Boolean);
  if (list.length === 0) return '';
  const tabsHtml =
    list.length > 1
      ? `<div class="portrait-tabs">${list
          .map((_, i) => `<button type="button" class="portrait-tab-btn sch-gallery-tab" data-gidx="${i}" data-active="${i === 0}">${label} ${i + 1}</button>`)
          .join('')}</div>`
      : `<span class="tag">${label}</span>`;
  return `
    <div class="portrait-card" id="sch-detail-gallery">
      <div class="portrait-card-head">
        ${tabsHtml}
        <button type="button" class="cmp-mini-btn sch-gallery-zoom">放大查看</button>
      </div>
      <div class="portrait-stage sch-gallery-stage" style="min-height:140px;max-height:280px;" title="点击放大查看原图">
        <div class="portrait-loading sch-gallery-loading">官方图片加载中…</div>
        <img class="sch-gallery-img" alt="" hidden style="max-height:264px;">
      </div>
    </div>
  `;
}

function renderScheduleUnitCardHtml(u, extraBadge = '', rateMode = 'percent') {
  const attrTag = u.attrCode ? `<span class="tag tag-attr-${u.attrCode}">${u.attr}</span>` : '';
  const ownedTag = u.owned === true ? '<span class="tag tag-owned">已持有</span>' : u.owned === false ? '<span class="tag">未持有</span>' : '';
  let rateTag = '';
  if (u.rate != null && Number.isFinite(Number(u.rate)) && Number(u.rate) > 0 && Number(u.rate) <= 100) {
    const pctStr = Number(u.rate).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    rateTag = `<span class="tag tag-ssr">${rateMode === 'weight_share' ? `占比 ${pctStr}%` : `${pctStr}%`}</span>`;
  }
  const puTag = u.isPickup ? '<span class="tag tag-ssr">UP</span>' : '';
  const dateTag = u.fromDate ? `<span class="tag">${u.fromDate.slice(0, 10)}</span>` : '';
  return `<div class="entry-card sch-unit-card" data-kind="${u.kind}" data-id="${u.id}">
    ${thumbHtml(u.iconPath, u.attr)}
    <div class="entry-info">
      <div class="entry-top">
        <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
          ${puTag}
          ${u.rarityLabel ? `<span class="tag ${u.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${u.rarityLabel}</span>` : ''}
          ${attrTag}
          ${rateTag}
          ${extraBadge}
        </div>
        ${ownedTag || dateTag}
      </div>
      <div class="entry-name" title="${escHtml(u.name)}">${trLocal(u.name)}</div>
    </div>
  </div>`;
}

function openScheduleEventDetail(ev) {
  if (!ev) return;
  detailSeq++;
  currentDetail = null;
  $('btn-detail-translate').hidden = true;
  $('detail-backdrop').hidden = false;
  $('wiki-detail').hidden = false;
  $('wiki-detail').classList.remove('unit-detail');
  $('wiki-detail').classList.add('schedule-detail');
  $('detail-body').scrollTop = 0;

  $('detail-name').textContent = trLocalPlain(ev.name);
  const rerunTag = ev.isRerun
    ? `<span class="tag tag-rerun">${ev.runIndex > 1 ? `第 ${ev.runIndex - 1} 次复刻` : '复刻活动'}</span>`
    : '<span class="tag">初次举办</span>';
  $('detail-tags').innerHTML = [
    renderScheduleStatusBadge(ev.status),
    `<span class="tag">${escHtml(ev.typeLabel || '限时活动')}</span>`,
    rerunTag,
    `<span class="tag">ID #${ev.eventId}</span>`,
  ].join('');

  const avatarImg = $('detail-avatar');
  const avatarFb = $('detail-avatar-fallback');
  if (avatarImg) avatarImg.hidden = true;
  if (avatarFb) {
    avatarFb.hidden = false;
    avatarFb.textContent = '活';
  }

  const nowMs = (scheduleData && scheduleData.nowMs) || Date.now();
  const remText = formatRemainingText(nowMs, ev.fromTs, ev.toTs, ev.status);
  const blocks = [];

  if (Array.isArray(ev.banners) && ev.banners.length > 0) {
    blocks.push(buildGalleryBlockHtml(ev.banners, '活动宣传图'));
  }

  blocks.push(`
    <div class="skill-box">
      <div class="skill-box-head"><span class="tag">举办时间与周期</span></div>
      <div class="gap-row"><span>开始时间</span><strong>${escHtml(ev.fromDate || '未标注')}</strong></div>
      <div class="gap-row"><span>结束时间</span><strong>${escHtml(ev.toDate || '未标注')}</strong></div>
      <div class="gap-row"><span>持续天数 / 当前状态</span><strong>${ev.durationDays ? `${ev.durationDays} 天 · ` : ''}${escHtml(remText)}</strong></div>
      ${ev.daysSincePrevRun ? `<div class="gap-row"><span>距上次复刻间隔</span><strong>${ev.daysSincePrevRun} 天</strong></div>` : ''}
    </div>
  `);

  if (ev.description) {
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag">活动详细说明</span></div>
        <p style="white-space:pre-wrap;line-height:1.6;">${trLocal(ev.description)}</p>
      </div>
    `);
  }

  if (Array.isArray(ev.newUnits) && ev.newUnits.length > 0) {
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag tag-ssr">当期实装角色与神器（${ev.newUnits.length}，点击看立绘与技能）</span></div>
        <div class="card-grid" style="margin-top:8px;">
          ${ev.newUnits.map((u) => renderScheduleUnitCardHtml(u, `<span class="tag">${u.kind === 'summon' ? '神器' : '魂友'}</span>`)).join('')}
        </div>
      </div>
    `);
  }

  if (Array.isArray(ev.boostUnits) && ev.boostUnits.length > 0) {
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag">活动特效 / 加成单位（${ev.boostUnits.length}，点击看立绘与技能）</span></div>
        <div class="card-grid" style="margin-top:8px;">
          ${ev.boostUnits.map((u) => renderScheduleUnitCardHtml(u, `<span class="tag">${u.kind === 'summon' ? '神器' : '魂友'}</span>`)).join('')}
        </div>
      </div>
    `);
  }

  if (Array.isArray(ev.linkedGachas) && ev.linkedGachas.length > 0) {
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag">同期关联卡池（${ev.linkedGachas.length}，点击查看 UP 与可抽取阵容）</span></div>
        ${ev.linkedGachas
          .map(
            (g) => `<div class="gap-row clickable" data-jump-gacha="${g.gachaId}" style="cursor:pointer;">
              <span>${renderScheduleStatusBadge(g.status)} <strong>${trLocal(g.name)}</strong></span>
              <span style="font-size:11px;color:var(--accent);white-space:nowrap;">查看卡池 →</span>
            </div>`
          )
          .join('')}
      </div>
    `);
  }

  if (Array.isArray(ev.seriesRuns) && ev.seriesRuns.length > 0) {
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag">历次举办与复刻记录（共 ${ev.seriesRuns.length} 次）</span></div>
        ${ev.seriesRuns
          .map((r) => {
            const isCur = r.eventId === ev.eventId;
            const runLabel = r.runIndex === 1 ? '初次举办' : `第 ${r.runIndex - 1} 次复刻`;
            const interval = r.daysSincePrevRun ? `（间隔 ${r.daysSincePrevRun} 天）` : '';
            const timeStr = r.fromDate || r.toDate ? `${r.fromDate || '--'} ～ ${r.toDate || '--'}` : '主表未附带具体日期';
            return `<div class="gap-row sch-series-row ${isCur ? 'is-current' : ''}" data-open-ev="${r.eventId}" style="cursor:pointer;">
              <span>${renderScheduleStatusBadge(r.status)} <strong>${runLabel}</strong> ${trLocal(r.name)}${interval}</span>
              <span style="font-size:11px;color:var(--ink-muted);white-space:nowrap;">${escHtml(timeStr)}</span>
            </div>`;
          })
          .join('')}
      </div>
    `);
  }

  if (Array.isArray(ev.stories) && ev.stories.length > 0) {
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag">活动剧情章节（${ev.stories.length}）</span></div>
        ${ev.stories
          .slice(0, 12)
          .map((st, idx) => `<div class="gap-row"><span>第 ${idx + 1} 话 · ${trLocal(st.name)}</span><span class="tag">#${st.storyId}</span></div>`)
          .join('')}
      </div>
    `);
  }

  if (Array.isArray(ev.stages) && ev.stages.length > 0) {
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag">关联活动关卡 / RAID（${ev.stages.length}）</span></div>
        ${ev.stages
          .slice(0, 16)
          .map(
            (st) => `<div class="gap-row">
              <span><span class="tag">${escHtml(st.kind)}</span> ${trLocal(st.name)}</span>
              <span style="font-size:11px;color:var(--ink-muted);white-space:nowrap;">${st.ap > 0 ? `消耗 ${st.ap} · ` : ''}${escHtml(st.fromDate ? `${st.fromDate.slice(5, 16)}～${(st.toDate || '').slice(5, 16)}` : '')}</span>
            </div>`
          )
          .join('')}
      </div>
    `);
  }

  if (ev.exchange && Array.isArray(ev.exchange.items) && ev.exchange.items.length > 0) {
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag">关联交换所奖励</span><span>${trLocal(ev.exchange.name)}</span></div>
        ${ev.exchange.items
          .slice(0, 15)
          .map((it) => `<div class="gap-row"><span>${trLocal(it.name)}</span><span style="font-size:11px;color:var(--ink-muted);">${it.limit > 0 ? `限 ${it.limit} 次` : '不限'}</span></div>`)
          .join('')}
      </div>
    `);
  }

  $('detail-body').innerHTML = blocks.join('');
  mountDrawerImageGallery($('sch-detail-gallery'), ev.banners, trLocalPlain(ev.name));
  for (const card of $('detail-body').querySelectorAll('.sch-unit-card')) {
    card.addEventListener('click', () => openDetail(card.dataset.kind, Number(card.dataset.id)));
  }
  for (const row of $('detail-body').querySelectorAll('[data-open-ev]')) {
    row.addEventListener('click', () => {
      const targetId = Number(row.dataset.openEv);
      const found = ((scheduleData && scheduleData.events) || []).find((x) => x.eventId === targetId);
      if (found) openScheduleEventDetail(found);
    });
  }
  for (const row of $('detail-body').querySelectorAll('[data-jump-gacha]')) {
    row.addEventListener('click', () => {
      const gid = Number(row.dataset.jumpGacha);
      const found = ((scheduleData && scheduleData.gachas) || []).find((x) => x.gachaId === gid);
      if (found) void openScheduleGachaDetail(found);
    });
  }
  observeLazyIcons($('detail-body'));
}

const gachaDetailCache = new Map();

function findCorrelatedUnitsForGacha(g) {
  const out = [];
  const seen = new Set();
  const pool = [...((scheduleData && scheduleData.recentChars) || []), ...((scheduleData && scheduleData.recentSummons) || [])];
  const gName = String(g.name || '').toLowerCase();
  for (const u of pool) {
    const key = `${u.kind}:${u.id}`;
    if (seen.has(key)) continue;
    const uName = String(u.name || '').trim().toLowerCase();
    const nameMatch = uName.length >= 2 && gName.includes(uName);
    const timeMatch = g.fromTs > 0 && u.fromTs > 0 && Math.abs(u.fromTs - g.fromTs) <= 2 * 86400000;
    if (nameMatch || timeMatch) {
      seen.add(key);
      out.push(u);
    }
  }
  return out.slice(0, 12);
}

async function openScheduleGachaDetail(g) {
  if (!g) return;
  const seq = ++detailSeq;
  const slot = currentSlot;
  currentDetail = null;
  $('btn-detail-translate').hidden = true;
  $('detail-backdrop').hidden = false;
  $('wiki-detail').hidden = false;
  $('wiki-detail').classList.remove('unit-detail');
  $('wiki-detail').classList.add('schedule-detail');
  $('detail-body').scrollTop = 0;

  $('detail-name').textContent = trLocalPlain(g.name);
  $('detail-tags').innerHTML = [
    renderScheduleStatusBadge(g.status),
    `<span class="tag">${escHtml(g.typeLabel || '卡池')}</span>`,
    g.isSelectPick ? '<span class="tag tag-ssr">自选 PU</span>' : '',
    g.hasFreeBtn ? '<span class="tag tag-owned">含免费抽</span>' : '',
    `<span class="tag">ID #${g.gachaId}</span>`,
  ]
    .filter(Boolean)
    .join('');

  const avatarImg = $('detail-avatar');
  const avatarFb = $('detail-avatar-fallback');
  if (avatarImg) avatarImg.hidden = true;
  if (avatarFb) {
    avatarFb.hidden = false;
    avatarFb.textContent = '池';
  }

  const nowMs = (scheduleData && scheduleData.nowMs) || Date.now();
  const remText = formatRemainingText(nowMs, g.fromTs, g.toTs, g.status);
  const blocks = [];

  if (Array.isArray(g.banners) && g.banners.length > 0) {
    blocks.push(buildGalleryBlockHtml(g.banners, '卡池宣传图'));
  }

  blocks.push(`
    <div class="skill-box">
      <div class="skill-box-head"><span class="tag">卡池开放时间</span></div>
      <div class="gap-row"><span>开始时间</span><strong>${escHtml(g.fromDate || (g.isLive ? '当前已开放' : '未标注'))}</strong></div>
      <div class="gap-row"><span>结束时间</span><strong>${escHtml(g.toDate || '未标注 / 常驻')}</strong></div>
      <div class="gap-row"><span>状态说明</span><strong>${escHtml(remText)}</strong></div>
    </div>
  `);

  if (Array.isArray(g.buttons) && g.buttons.length > 0) {
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag">卡池抽卡档位与消耗（实时读取）</span></div>
        ${g.buttons
          .map((b) => {
            const labelTxt = escHtml(b.currencyLabel || (b.isFree ? '免费 0 消耗' : b.isPaid ? `付费 ${b.costCount}` : `消耗 ${b.costCount}`));
            const costTag = b.isFree
              ? `<span class="tag tag-owned">${labelTxt}</span>`
              : b.isPaid
                ? `<span class="tag tag-paid">${labelTxt}</span>`
                : `<span class="tag">${labelTxt}</span>`;
            const rem = b.remainCount !== null ? ` · 剩余 ${b.remainCount} 次` : '';
            return `<div class="gap-row"><span>${trLocal(b.label)}（${b.drawCount} 抽${rem}）</span>${costTag}</div>`;
          })
          .join('')}
      </div>
    `);
  }

  blocks.push(`<div id="gacha-pool-detail-box"><div class="skill-box"><div class="skill-box-head"><span class="tag">UP 角色与可抽取阵容</span></div><p style="color:var(--ink-muted);">正在实时查询该卡池的 UP 角色、概率与可抽取名单…</p></div></div>`);

  if (g.description) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">卡池说明</span></div><p style="white-space:pre-wrap;">${trLocal(g.description)}</p></div>`);
  }

  $('detail-body').innerHTML = blocks.join('');
  mountDrawerImageGallery($('sch-detail-gallery'), g.banners, trLocalPlain(g.name));

  const cacheKey = `${slot}:${g.gachaId}`;
  let poolDetail = gachaDetailCache.get(cacheKey);
  if (!poolDetail && window.wikiApi && typeof window.wikiApi.getGachaDetail === 'function') {
    const res = await window.wikiApi.getGachaDetail(slot, g.gachaId).catch(() => null);
    if (res && res.ok && res.detail) {
      poolDetail = res.detail;
      gachaDetailCache.set(cacheKey, poolDetail);
    }
  }
  if (seq !== detailSeq || slot !== currentSlot) return;
  const host = $('gacha-pool-detail-box');
  if (!host) return;

  const subBlocks = [];
  if (poolDetail && Array.isArray(poolDetail.steps) && poolDetail.steps.length > 0) {
    subBlocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag tag-ssr">Step Up 阶梯详情（${poolDetail.steps.length} 阶）</span></div>
        ${poolDetail.steps
          .map((s) => `<div class="gap-row"><span><strong>Step ${s.stepNo}</strong> · ${trLocal(s.label)}</span><span class="tag">${s.drawCount ? `${s.drawCount}抽` : ''}${s.costCount ? ` / ${s.costCount}` : ''}</span></div>`)
          .join('')}
      </div>
    `);
  }

  const rateMode = (poolDetail && poolDetail.rateMode) || 'percent';
  if (poolDetail && Array.isArray(poolDetail.pickupUnits) && poolDetail.pickupUnits.length > 0) {
    subBlocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag tag-ssr">当期 UP / 特选单位（${poolDetail.pickupUnits.length}，点击看立绘与技能）</span></div>
        <div class="card-grid" style="margin-top:8px;">
          ${poolDetail.pickupUnits.map((u) => renderScheduleUnitCardHtml(u, '', rateMode)).join('')}
        </div>
      </div>
    `);
  }

  if (poolDetail && Array.isArray(poolDetail.lineupGroups) && poolDetail.lineupGroups.length > 0) {
    const ownedSummary = `${poolDetail.ownedPoolCount || 0} / ${poolDetail.totalPoolCount || 0} 已持有`;
    subBlocks.push(`
      <div class="skill-box">
        <div class="skill-box-head">
          <span class="tag">可抽取卡池阵容</span>
          <span class="tag tag-owned">${ownedSummary}</span>
          ${rateMode === 'weight_share' ? '<span class="tag">按权重归一化占比</span>' : ''}
        </div>
        ${poolDetail.lineupGroups
          .map(
            (grp, gIdx) => `<details class="sch-lineup-group" ${gIdx === 0 ? 'open' : ''}>
              <summary class="sch-lineup-sum">
                <span><strong>${escHtml(grp.label)}</strong>（共 ${grp.totalCount} 个 · 已持有 ${grp.ownedCount}）</span>
                <span class="tag">${grp.totalRate != null && grp.totalRate <= 100 ? `合计 ${Number(grp.totalRate).toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}%` : '点击展开'}</span>
              </summary>
              <div class="card-grid" style="margin-top:8px;">
                ${grp.items.map((u) => renderScheduleUnitCardHtml(u, '', rateMode)).join('')}
              </div>
            </details>`
          )
          .join('')}
      </div>
    `);
  } else {
    const corr = findCorrelatedUnitsForGacha(g);
    if (corr.length > 0) {
      subBlocks.push(`
        <div class="skill-box">
          <div class="skill-box-head"><span class="tag">同期实装 / 标题关联角色（服务端未下发概率表，点击看立绘）</span></div>
          <div class="card-grid" style="margin-top:8px;">
            ${corr.map((u) => renderScheduleUnitCardHtml(u)).join('')}
          </div>
        </div>
      `);
    } else {
      subBlocks.push(`
        <div class="skill-box">
          <div class="skill-box-head"><span class="tag">可抽取阵容</span></div>
          <p style="color:var(--ink-muted);">该卡池当前未从服务端返回公开概率明细（常见于已结束的历史卡池或自选限定池，请在游戏内卡池页面确认实时提供比例）。</p>
        </div>
      `);
    }
  }

  if (poolDetail && poolDetail.description && poolDetail.description !== g.description) {
    subBlocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">卡池补充说明</span></div><p style="white-space:pre-wrap;">${trLocal(poolDetail.description)}</p></div>`);
  }

  host.innerHTML = subBlocks.join('');
  for (const card of host.querySelectorAll('.sch-unit-card')) {
    card.addEventListener('click', () => openDetail(card.dataset.kind, Number(card.dataset.id)));
  }
  observeLazyIcons(host);
}

const noticeDetailCache = new Map();

async function openScheduleNoticeDetail(n) {
  if (!n) return;
  const seq = ++detailSeq;
  const slot = currentSlot;
  currentDetail = null;
  $('btn-detail-translate').hidden = true;
  $('detail-backdrop').hidden = false;
  $('wiki-detail').hidden = false;
  $('wiki-detail').classList.remove('unit-detail');
  $('wiki-detail').classList.add('schedule-detail');
  $('detail-body').scrollTop = 0;

  $('detail-name').textContent = trLocalPlain(n.title);
  $('detail-tags').innerHTML = [
    `<span class="tag tag-ssr">${escHtml(n.category || '官方公告')}</span>`,
    n.date ? `<span class="tag">${escHtml(n.date)}</span>` : '',
  ]
    .filter(Boolean)
    .join('');

  const avatarImg = $('detail-avatar');
  const avatarFb = $('detail-avatar-fallback');
  if (avatarImg) avatarImg.hidden = true;
  if (avatarFb) {
    avatarFb.hidden = false;
    avatarFb.textContent = '告';
  }

  const renderNoticeBody = (text, imgs, loading) => {
    const blocks = [];
    if (Array.isArray(imgs) && imgs.length > 0) {
      blocks.push(buildGalleryBlockHtml(imgs, '公告附图'));
    }
    blocks.push(`
      <div class="skill-box">
        <div class="skill-box-head"><span class="tag">公告正文</span></div>
        <p style="white-space:pre-wrap;line-height:1.65;">${
          loading
            ? '正在读取官方公告完整正文与附图…'
            : text
              ? trLocal(text)
              : '该历史公告主表仅保存了标题与发布时间，客户端未缓存其正文内容（最新公告可在游戏内「公告」栏查看原页面）。'
        }</p>
      </div>
    `);
    $('detail-body').innerHTML = blocks.join('');
    mountDrawerImageGallery($('sch-detail-gallery'), imgs, trLocalPlain(n.title));
  };

  const hasInitialBody = Boolean(n.bodyText && n.bodyText.length >= 20);
  renderNoticeBody(n.bodyText || '', n.images || [], !hasInitialBody && Boolean(n.id || n.detailUrl));

  if (!hasInitialBody && window.wikiApi && typeof window.wikiApi.getNoticeDetail === 'function') {
    const cacheKey = `${slot}:${n.id || n.title}`;
    let detail = noticeDetailCache.get(cacheKey);
    if (!detail) {
      const res = await window.wikiApi.getNoticeDetail(slot, n.id || 0, n.detailUrl || '').catch(() => null);
      if (res && res.ok && res.detail) {
        detail = res.detail;
        noticeDetailCache.set(cacheKey, detail);
      }
    }
    if (seq !== detailSeq || slot !== currentSlot) return;
    const mergedText = (detail && detail.bodyText) || n.bodyText || '';
    const mergedImgs = [...new Set([...(n.images || []), ...((detail && detail.images) || [])])];
    renderNoticeBody(mergedText, mergedImgs, false);
  }
}

async function ensureScheduleLoaded(force = false) {
  const slot = currentSlot;
  if (!force && scheduleData && scheduleLoadedSlot === slot) return scheduleData;
  if (!window.wikiApi || typeof window.wikiApi.getSchedule !== 'function') return null;
  const seq = wikiLoadSeq;
  const res = await window.wikiApi.getSchedule(slot).catch((e) => ({ ok: false, error: e.message || String(e) }));
  if (seq !== wikiLoadSeq || slot !== currentSlot) return null;
  if (!res || !res.ok || !res.data) {
    scheduleData = { error: (res && res.error) || '读取版本与活动日历失败' };
    scheduleLoadedSlot = slot;
    return scheduleData;
  }
  scheduleData = res.data;
  scheduleLoadedSlot = slot;
  if ($('nav-cnt-schedule') && scheduleData.summary) {
    $('nav-cnt-schedule').textContent = `${(scheduleData.summary.activeEvents || 0) + (scheduleData.summary.activeGachas || 0)}`;
  }
  return scheduleData;
}

function renderScheduleSection() {
  const content = $('wiki-content');
  if (!scheduleData || scheduleLoadedSlot !== currentSlot) {
    content.innerHTML = '<div class="empty-state">正在从游戏客户端读取近期版本更新、公告、活动排期与实时卡池…</div>';
    void ensureScheduleLoaded(false).then(() => {
      if (currentSection === 'schedule') renderScheduleSection();
    });
    return;
  }
  if (scheduleData.error) {
    content.innerHTML = `<div class="empty-state">${escHtml(scheduleData.error)}</div>`;
    return;
  }

  const s = scheduleData.summary || {};
  const nowMs = scheduleData.nowMs || Date.now();
  const events = Array.isArray(scheduleData.events) ? scheduleData.events : [];
  const gachas = Array.isArray(scheduleData.gachas) ? scheduleData.gachas : [];
  const notices = Array.isArray(scheduleData.notices) ? scheduleData.notices : [];
  const campaigns = Array.isArray(scheduleData.campaigns) ? scheduleData.campaigns : [];
  const versionTimeline = Array.isArray(scheduleData.versionTimeline) ? scheduleData.versionTimeline : [];

  const headerHtml = `
    <div class="schedule-kpi-grid">
      <div class="schedule-kpi"><span class="kpi-label">进行中活动</span><strong>${fmt(s.activeEvents || 0)}</strong></div>
      <div class="schedule-kpi"><span class="kpi-label">进行中卡池</span><strong>${fmt(s.activeGachas || 0)}</strong></div>
      <div class="schedule-kpi"><span class="kpi-label">预告 / 即将开放</span><strong>${fmt((s.upcomingEvents || 0) + (s.upcomingGachas || 0))}</strong></div>
      <div class="schedule-kpi"><span class="kpi-label">已收录活动 / 复刻</span><strong>${fmt(s.totalEvents || 0)} / ${fmt(s.rerunEvents || 0)}</strong></div>
    </div>
    <div class="schedule-subbar">
      <div class="schedule-tabs">
        <button type="button" class="portrait-tab-btn" data-sch-tab="updates" data-active="${scheduleSubTab === 'updates'}">当前进行中</button>
        <button type="button" class="portrait-tab-btn" data-sch-tab="timeline" data-active="${scheduleSubTab === 'timeline'}">版本更新日历</button>
        <button type="button" class="portrait-tab-btn" data-sch-tab="events" data-active="${scheduleSubTab === 'events'}">往期活动与复刻 (${events.length})</button>
        <button type="button" class="portrait-tab-btn" data-sch-tab="gachas" data-active="${scheduleSubTab === 'gachas'}">卡池档案 (${gachas.length})</button>
        ${notices.length > 0 ? `<button type="button" class="portrait-tab-btn" data-sch-tab="notices" data-active="${scheduleSubTab === 'notices'}">官方公告 (${notices.length})</button>` : ''}
      </div>
      <div class="schedule-filters" ${['updates', 'timeline', 'notices'].includes(scheduleSubTab) ? 'hidden' : ''}>
        <input id="sch-search" type="search" value="${escHtml(scheduleQuery)}" placeholder="搜索活动名 / 卡池名…">
        <select id="sch-status">
          <option value="all" ${scheduleStatusFilter === 'all' ? 'selected' : ''}>全部状态</option>
          <option value="active" ${scheduleStatusFilter === 'active' ? 'selected' : ''}>仅看进行中</option>
          <option value="upcoming" ${scheduleStatusFilter === 'upcoming' ? 'selected' : ''}>仅看即将开放</option>
          <option value="ended" ${scheduleStatusFilter === 'ended' ? 'selected' : ''}>仅看已结束</option>
          ${scheduleSubTab === 'events' ? `<option value="rerun" ${scheduleStatusFilter === 'rerun' ? 'selected' : ''}>仅看复刻活动</option>` : ''}
        </select>
      </div>
    </div>
  `;

  const renderEventCards = (list) =>
    list.length === 0
      ? '<div class="empty-state" style="padding:18px;">当前暂无进行中或预载的活动</div>'
      : `<div class="schedule-card-grid">${list
          .map((e) => {
            const rerunTag = e.isRerun
              ? `<span class="tag tag-rerun">${e.runIndex > 1 ? `第 ${e.runIndex - 1} 次复刻` : '复刻'}${e.daysSincePrevRun ? ` · 间隔${e.daysSincePrevRun}天` : ''}</span>`
              : '<span class="tag">初次举办</span>';
            const remText = formatRemainingText(nowMs, e.fromTs, e.toTs, e.status);
            const banner = e.bannerUrl
              ? `<div class="schedule-banner" data-icon-url="${escHtml(e.bannerUrl)}"><img alt="" hidden></div>`
              : '';
            const extraMeta = [
              e.boostUnits && e.boostUnits.length ? `特效单位 ${e.boostUnits.length}` : '',
              e.stages && e.stages.length ? `关卡 ${e.stages.length}` : '',
            ]
              .filter(Boolean)
              .join(' · ');
            return `<div class="schedule-card clickable" data-open-event="${e.eventId}">
              ${banner}
              <div class="schedule-card-body">
                <div class="schedule-card-tags">${renderScheduleStatusBadge(e.status)}<span class="tag">${escHtml(e.typeLabel)}</span>${rerunTag}</div>
                <div class="schedule-card-title" title="${escHtml(e.name)}">${trLocal(e.name)}</div>
                <div class="schedule-card-time">${e.fromDate || '--'} ～ ${e.toDate || '--'}${remText ? ` · <strong>${escHtml(remText)}</strong>` : ''}</div>
                <div class="schedule-card-foot"><span>${escHtml(extraMeta || '点击查看复刻历史、特效与宣传图')}</span><span class="sch-link">详情 →</span></div>
              </div>
            </div>`;
          })
          .join('')}</div>`;

  const renderGachaCards = (list) =>
    list.length === 0
      ? '<div class="empty-state" style="padding:18px;">当前暂无进行中或预载的卡池（请确保游戏已进入主页）</div>'
      : `<div class="schedule-card-grid">${list
          .map((g) => {
            const remText = formatRemainingText(nowMs, g.fromTs, g.toTs, g.status);
            const banner = g.bannerUrl
              ? `<div class="schedule-banner" data-icon-url="${escHtml(g.bannerUrl)}"><img alt="" hidden></div>`
              : '';
            const btnCount = g.buttons && g.buttons.length ? `${g.buttons.length} 个抽卡档位` : '点击查看详情';
            return `<div class="schedule-card clickable" data-open-gacha="${g.gachaId}">
              ${banner}
              <div class="schedule-card-body">
                <div class="schedule-card-tags">
                  ${renderScheduleStatusBadge(g.status)}
                  <span class="tag">${escHtml(g.typeLabel)}</span>
                  ${g.isPaidPool ? '<span class="tag tag-paid">付费限定</span>' : ''}
                  ${g.hasFreeBtn ? '<span class="tag tag-owned">含免费抽</span>' : ''}
                  ${g.isSelectPick ? '<span class="tag tag-ssr">自选PU</span>' : ''}
                </div>
                <div class="schedule-card-title" title="${escHtml(g.name)}">${trLocal(g.name)}</div>
                <div class="schedule-card-time">${g.fromDate || (g.isLive ? '当前开放' : '--')} ～ ${g.toDate || '未标注'}${remText ? ` · <strong>${escHtml(remText)}</strong>` : ''}</div>
                <div class="schedule-card-foot"><span>${escHtml(btnCount)}</span><span class="sch-link">详情 →</span></div>
              </div>
            </div>`;
          })
          .join('')}</div>`;

  const renderUnitStrip = (list, emptyLabel) =>
    list.length === 0
      ? `<div class="empty-state" style="padding:14px;">${emptyLabel}</div>`
      : `<div class="card-grid">${list
          .map((u) => {
            const attrTag = u.attrCode ? `<span class="tag tag-attr-${u.attrCode}">${u.attr}</span>` : '';
            const typeTag = u.statusTypeLabel ? `<span class="tag">${u.statusTypeLabel}</span>` : '';
            const dateTag = u.fromDate ? `<span class="tag">${u.fromDate.slice(0, 10)}</span>` : `<span class="tag">#${u.id}</span>`;
            return `<div class="entry-card sch-unit-card" data-kind="${u.kind}" data-id="${u.id}">
              ${thumbHtml(u.iconPath, u.attr)}
              <div class="entry-info">
                <div class="entry-top">
                  <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
                    ${u.rarityLabel ? `<span class="tag ${u.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${u.rarityLabel}</span>` : ''}
                    ${attrTag}
                    ${typeTag}
                  </div>
                  ${dateTag}
                </div>
                <div class="entry-name" title="${escHtml(u.name)}">${trLocal(u.name)}</div>
              </div>
            </div>`;
          })
          .join('')}</div>`;

  let bodyHtml = '';
  if (scheduleSubTab === 'updates') {
    const activeOrUpEvents = events.filter((e) => e.status === 'active' || e.status === 'upcoming').slice(0, 16);
    const activeOrUpGachas = gachas.filter((g) => g.status === 'active' || g.status === 'upcoming');
    const normalActiveGachas = activeOrUpGachas.filter((g) => !g.isPaidPool).slice(0, 12);
    const paidActiveGachas = activeOrUpGachas.filter((g) => g.isPaidPool).slice(0, 12);
    const recentChars = scheduleData.recentChars || [];
    const recentSummons = scheduleData.recentSummons || [];

    const campaignsHtml =
      campaigns.length > 0
        ? `<div class="section-block">
            <h3 class="section-title">当前 / 预告增益活动（Campaign）</h3>
            <ul class="schedule-notice-list">${campaigns
              .slice(0, 8)
              .map(
                (c) => `<li>
                  <span>${renderScheduleStatusBadge(c.status)} ${trLocal(c.name)}</span>
                  <em>${escHtml(c.fromDate || '--')} ～ ${escHtml(c.toDate || '--')}</em>
                </li>`
              )
              .join('')}</ul>
          </div>`
        : '';

    bodyHtml = `
      <div class="section-block">
        <h3 class="section-title">正在进行 & 即将开启活动（共 ${activeOrUpEvents.length} 项，点击查看详情、当期新角色与宣传图）</h3>
        ${renderEventCards(activeOrUpEvents)}
      </div>
      <div class="section-block">
        <h3 class="section-title">当前非付费 & 活动限定卡池（共 ${normalActiveGachas.length} 池，点击查看 UP 角色与可抽取阵容）</h3>
        ${renderGachaCards(normalActiveGachas)}
      </div>
      ${
        paidActiveGachas.length > 0
          ? `<div class="section-block">
              <h3 class="section-title">当前付费限定卡池（共 ${paidActiveGachas.length} 池，点击查看 UP 与阶梯）</h3>
              ${renderGachaCards(paidActiveGachas)}
            </div>`
          : ''
      }
      <div class="section-block">
        <h3 class="section-title">近期实装魂友（按实装时间 / 主表新增排序，点击看立绘与技能）</h3>
        ${renderUnitStrip(recentChars, '暂无魂友数据')}
      </div>
      <div class="section-block">
        <h3 class="section-title">近期实装神器（点击看立绘与技能）</h3>
        ${renderUnitStrip(recentSummons, '暂无神器数据')}
      </div>
      ${campaignsHtml}
    `;
  } else if (scheduleSubTab === 'timeline') {
    bodyHtml =
      versionTimeline.length === 0
        ? '<div class="empty-state">当前暂无按日期汇总的版本更新动态</div>'
        : `<div class="section-block">
            <h3 class="section-title">近期版本更新动态（按开放 / 实装日期汇总，点击直达详情与立绘）</h3>
            <div class="schedule-timeline">${versionTimeline
              .map((day) => {
                const items = [];
                for (const ev of day.events || []) {
                  items.push(`<button type="button" class="sch-pill" data-open-event="${ev.eventId}">[活动] ${trLocal(ev.name)}</button>`);
                }
                for (const gc of day.gachas || []) {
                  items.push(`<button type="button" class="sch-pill" data-open-gacha="${gc.gachaId}">[卡池] ${trLocal(gc.name)}</button>`);
                }
                for (const un of day.units || []) {
                  items.push(`<button type="button" class="sch-pill sch-unit-card" data-kind="${un.kind}" data-id="${un.id}">[${un.rarityLabel || '新'}] ${trLocal(un.name)}</button>`);
                }
                if (items.length === 0) return '';
                return `<div class="sch-tl-row">
                  <div class="sch-tl-date">${escHtml(day.date)}</div>
                  <div class="sch-tl-items">${items.join('')}</div>
                </div>`;
              })
              .filter(Boolean)
              .join('')}</div>
          </div>`;
  } else if (scheduleSubTab === 'notices') {
    bodyHtml =
      notices.length === 0
        ? '<div class="empty-state">暂无官方游戏内公告记录</div>'
        : `<div class="section-block">
            <h3 class="section-title">官方游戏内公告（共 ${notices.length} 条，按发布时间由新到旧排序，点击查看正文与附图）</h3>
            <ul class="schedule-notice-list">${notices
              .map(
                (n, idx) => `<li class="clickable" data-open-notice="${idx}">
                  <span><span class="tag">${escHtml(n.category || '公告')}</span> ${trLocal(n.title)}${n.images && n.images.length ? ` <em class="tag tag-ssr">含 ${n.images.length} 图</em>` : ''}</span>
                  <em>${escHtml(n.date || '')} →</em>
                </li>`
              )
              .join('')}</ul>
          </div>`;
  } else if (scheduleSubTab === 'events') {
    const filtered = events.filter((e) => {
      if (scheduleStatusFilter === 'rerun' && !e.isRerun) return false;
      if (['active', 'upcoming', 'ended'].includes(scheduleStatusFilter) && e.status !== scheduleStatusFilter) return false;
      if (scheduleQuery && !matchKeyword(e.name, scheduleQuery) && !matchKeyword(e.typeLabel, scheduleQuery)) return false;
      return true;
    });
    bodyHtml =
      filtered.length === 0
        ? '<div class="empty-state">没有符合条件的活动记录</div>'
        : `<div class="schedule-table-wrap"><table class="schedule-table">
            <thead><tr><th>状态</th><th>活动名称</th><th>类型</th><th>复刻情况</th><th>举办时间</th><th>时间说明</th><th>操作</th></tr></thead>
            <tbody>${filtered
              .map((e) => {
                const rerunInfo = e.isRerun
                  ? `<span class="tag tag-rerun">${e.runIndex > 1 ? `第 ${e.runIndex - 1} 次复刻 (共${e.totalRuns}次)` : '复刻活动'}${e.daysSincePrevRun ? ` · 间隔${e.daysSincePrevRun}天` : ''}</span>`
                  : `<span class="tag">${e.totalRuns > 1 ? `初次举办 (共${e.totalRuns}次)` : '初次举办 / 未复刻'}</span>`;
                const remText = formatRemainingText(nowMs, e.fromTs, e.toTs, e.status);
                const timeCell = e.fromDate || e.toDate ? `${escHtml(e.fromDate || '--')}<br>～ ${escHtml(e.toDate || '--')}` : '<span style="opacity:0.65;">主表未附带日期</span>';
                const logoHtml = e.bannerUrl
                  ? `<div class="sch-ev-logo schedule-banner" data-icon-url="${escHtml(e.bannerUrl)}"><img alt="" hidden></div>`
                  : '';
                return `<tr class="clickable" data-open-event="${e.eventId}">
                  <td>${renderScheduleStatusBadge(e.status)}</td>
                  <td class="sch-name-cell" title="${escHtml(e.name)}"><div class="sch-ev-name-wrap">${logoHtml}<span class="sch-ev-title">${trLocal(e.name)}</span></div></td>
                  <td><span class="tag">${escHtml(e.typeLabel)}</span></td>
                  <td>${rerunInfo}</td>
                  <td class="sch-time-cell">${timeCell}</td>
                  <td class="sch-rem-cell">${escHtml(remText)}</td>
                  <td><button type="button" class="cmp-mini-btn">详情</button></td>
                </tr>`;
              })
              .join('')}</tbody>
          </table></div>`;
  } else {
    const baseFiltered = gachas.filter((g) => {
      if (['active', 'upcoming', 'ended'].includes(scheduleStatusFilter) && g.status !== scheduleStatusFilter) return false;
      if (scheduleQuery && !matchKeyword(g.name, scheduleQuery) && !matchKeyword(g.typeLabel, scheduleQuery)) return false;
      return true;
    });
    const normalList = baseFiltered.filter((g) => !g.isPaidPool);
    const paidList = baseFiltered.filter((g) => g.isPaidPool);
    const subPills = `
      <div class="gacha-paid-bar">
        <button type="button" class="portrait-tab-btn" data-gacha-paid="all" data-active="${gachaPaidFilter === 'all'}">全部卡池 (${baseFiltered.length})</button>
        <button type="button" class="portrait-tab-btn" data-gacha-paid="normal" data-active="${gachaPaidFilter === 'normal'}">非付费池 · 免费 / 石抽 / 券抽 (${normalList.length})</button>
        <button type="button" class="portrait-tab-btn" data-gacha-paid="paid" data-active="${gachaPaidFilter === 'paid'}">付费限定池 (${paidList.length})</button>
      </div>
    `;
    if (baseFiltered.length === 0) {
      bodyHtml = subPills + '<div class="empty-state">没有符合条件的卡池记录</div>';
    } else if (gachaPaidFilter === 'normal') {
      bodyHtml = subPills + (normalList.length ? renderGachaCards(normalList.slice(0, 120)) : '<div class="empty-state">暂无非付费卡池</div>');
    } else if (gachaPaidFilter === 'paid') {
      bodyHtml = subPills + (paidList.length ? renderGachaCards(paidList.slice(0, 120)) : '<div class="empty-state">暂无付费限定卡池</div>');
    } else {
      bodyHtml =
        subPills +
        `<div class="section-block">
          <h3 class="section-title">非付费卡池（免费 / 石抽 / 券抽 / 活动限定，共 ${normalList.length} 池）</h3>
          ${normalList.length ? renderGachaCards(normalList.slice(0, 80)) : '<div class="empty-state" style="padding:14px;">暂无非付费卡池</div>'}
        </div>
        <div class="section-block">
          <h3 class="section-title">付费限定卡池（有偿 / 必得 / 付费 Step Up，共 ${paidList.length} 池）</h3>
          ${paidList.length ? renderGachaCards(paidList.slice(0, 80)) : '<div class="empty-state" style="padding:14px;">暂无付费限定卡池</div>'}
        </div>`;
    }
  }

  content.innerHTML = headerHtml + bodyHtml;

  for (const btn of content.querySelectorAll('[data-sch-tab]')) {
    btn.addEventListener('click', () => {
      scheduleSubTab = btn.dataset.schTab;
      if (scheduleSubTab !== 'events' && scheduleStatusFilter === 'rerun') scheduleStatusFilter = 'all';
      renderScheduleSection();
    });
  }
  for (const btn of content.querySelectorAll('[data-gacha-paid]')) {
    btn.addEventListener('click', () => {
      gachaPaidFilter = btn.dataset.gachaPaid;
      renderScheduleSection();
    });
  }
  const schSearch = $('sch-search');
  if (schSearch) {
    schSearch.addEventListener('input', () => {
      scheduleQuery = schSearch.value;
      renderScheduleSection();
      const again = $('sch-search');
      if (again) {
        again.focus();
        again.setSelectionRange(again.value.length, again.value.length);
      }
    });
  }
  const schStatus = $('sch-status');
  if (schStatus) {
    schStatus.addEventListener('change', () => {
      scheduleStatusFilter = schStatus.value;
      renderScheduleSection();
    });
  }
  for (const el of content.querySelectorAll('[data-open-event]')) {
    el.addEventListener('click', () => {
      const id = Number(el.dataset.openEvent);
      const ev = events.find((x) => x.eventId === id);
      if (ev) openScheduleEventDetail(ev);
    });
  }
  for (const el of content.querySelectorAll('[data-open-gacha]')) {
    el.addEventListener('click', () => {
      const id = Number(el.dataset.openGacha);
      const g = gachas.find((x) => x.gachaId === id);
      if (g) openScheduleGachaDetail(g);
    });
  }
  for (const el of content.querySelectorAll('[data-open-notice]')) {
    el.addEventListener('click', () => {
      const idx = Number(el.dataset.openNotice);
      if (notices[idx]) openScheduleNoticeDetail(notices[idx]);
    });
  }
  for (const card of content.querySelectorAll('.sch-unit-card')) {
    card.addEventListener('click', () => openDetail(card.dataset.kind, Number(card.dataset.id)));
  }
  observeLazyIcons(content);
}

function collectCurrentPageTexts() {
  if (!wikiData) return [];
  const texts = [];
  const push = (t) => {
    const s = String(t || '').trim();
    if (s && (trLocal(s) === s || /[\u3041-\u3096\u30a1-\u30fa]/.test(trLocal(s))) && /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(s)) {
      texts.push(s);
    }
  };
  if (currentSection === 'account') {
    for (const u of (wikiData.account && wikiData.account.ssrTodoChars) || []) push(u.name);
    for (const u of (wikiData.account && wikiData.account.ssrTodoSummons) || []) push(u.name);
  } else if (currentSection === 'characters' || currentSection === 'summons' || currentSection === 'equipments') {
    for (const el of $('wiki-content').querySelectorAll('.entry-name[title]')) {
      push(el.getAttribute('title'));
    }
  } else if (currentSection === 'rings') {
    const kw = ($('wiki-search').value || '').trim();
    const rarity = Number($('wiki-filter-rarity').value || 0);
    const ownedMode = $('wiki-filter-owned').value || 'all';
    for (const r of (wikiData.ringEffects || []).filter((x) => {
      if (rarity > 0 && x.rank !== rarity) return false;
      if (ownedMode === 'owned' && x.ownedCount <= 0) return false;
      if (ownedMode === 'unowned' && x.ownedCount > 0) return false;
      if (kw && !matchKeyword(x.name, kw) && !x.groupLabel.includes(kw) && !x.unitLabel.includes(kw)) return false;
      return true;
    }).slice(0, 60)) {
      push(r.name);
    }
  } else if (currentSection === 'schedule' && scheduleData) {
    for (const e of (scheduleData.events || []).slice(0, 60)) push(e.name);
    for (const g of (scheduleData.gachas || []).slice(0, 60)) push(g.name);
    for (const n of (scheduleData.notices || []).slice(0, 20)) push(n.title);
    for (const c of (scheduleData.campaigns || []).slice(0, 20)) push(c.name);
    for (const u of scheduleData.recentChars || []) push(u.name);
    for (const u of scheduleData.recentSummons || []) push(u.name);
  } else if (currentSection === 'items') {
    const kw = ($('wiki-search').value || '').trim();
    const ownedMode = $('wiki-filter-owned').value || 'all';
    for (const it of (wikiData.items || []).filter((x) => {
      if (ownedMode === 'owned' && x.count <= 0) return false;
      if (ownedMode === 'unowned' && x.count > 0) return false;
      if (kw && !matchKeyword(x.name, kw) && !matchKeyword(x.description, kw)) return false;
      return true;
    }).slice(0, 40)) {
      push(it.name);
      push(it.description);
    }
  }
  return [...new Set(texts)];
}

async function translateCurrentPage() {
  const btn = $('btn-wiki-translate-page');
  const loadSeq = wikiLoadSeq;
  const reqSlot = currentSlot;
  const candidates = collectCurrentPageTexts();
  if (candidates.length === 0) {
    const prev = btn.textContent;
    btn.textContent = '当前页已全部译完';
    setTimeout(() => { btn.textContent = prev; }, 1600);
    return;
  }
  btn.disabled = true;
  const total = Math.min(candidates.length, 180);
  let processed = 0;
  let actuallyTranslated = 0;
  let lastError = '';
  try {
    for (let i = 0; i < total; i += 24) {
      if (loadSeq !== wikiLoadSeq || reqSlot !== currentSlot) return;
      const chunk = candidates.slice(i, i + 24);
      btn.textContent = `翻译中 (${processed}/${total})…`;
      const res = await window.wikiApi.translateTexts(chunk);
      if (loadSeq !== wikiLoadSeq || reqSlot !== currentSlot) return;
      if (res && res.map) {
        Object.assign(meta.cache, res.map);
        actuallyTranslated += Number(res.newlyTranslated || 0);
      }
      if (res && res.ok === false && res.error) {
        lastError = res.error;
        if (res.error.includes('仅离线')) break;
      }
      processed += chunk.length;
      renderCurrentSection();
      if (currentDetail && !$('wiki-detail').hidden) {
        renderDetailPanel(currentDetail);
      }
    }
    if (loadSeq !== wikiLoadSeq || reqSlot !== currentSlot) return;
    if (actuallyTranslated > 0) {
      btn.textContent = `已译 ${actuallyTranslated} 条 ✓`;
    } else if (lastError) {
      btn.textContent = lastError.length > 14 ? '翻译失败，请查代理' : lastError;
      btn.title = lastError;
    } else {
      btn.textContent = '当前页已全部译完';
    }
    setTimeout(() => { btn.textContent = '一键翻译当前页'; }, 2400);
  } catch {
    if (loadSeq === wikiLoadSeq && reqSlot === currentSlot) {
      btn.textContent = '翻译失败，请检查代理';
      setTimeout(() => { btn.textContent = '一键翻译当前页'; }, 2200);
    }
  } finally {
    if (loadSeq === wikiLoadSeq && reqSlot === currentSlot) {
      btn.disabled = false;
    }
  }
}

function closeDetail() {
  detailSeq++;
  currentDetail = null;
  $('wiki-portrait-lightbox')?.remove();
  $('wiki-detail').hidden = true;
  $('detail-backdrop').hidden = true;
}

const detailCache = new Map();

$('btn-wiki-locate').addEventListener('click', async () => {
  const button = $('btn-wiki-locate');
  const slot = currentSlot;
  const seq = detailSeq;
  button.disabled = true;
  try {
    const result = await window.wikiApi.locate(slot);
    if (slot !== currentSlot || seq !== detailSeq) return;
    if (!result?.ok) throw new Error(result?.error || '请先打开游戏内详情');
    const {kind,id} = result.target;
    detailCache.delete(`${slot}:${kind}:${id}`);
    $('wiki-status').textContent = `账号 ${slot} · 已定位游戏详情`;
    await openDetail(kind, id);
  } catch (err) {
    if (slot === currentSlot) {
      $('wiki-status').textContent = '未定位到详情';
      window.alert(err.message || String(err));
    }
  } finally { button.disabled = false; }
});

function weaponTable(d) {
  const stages = d.evolutionStats || [];
  const rows = d.stats?.isOwnedStats ? [d.stats, ...stages] : stages;
  if (!rows.length) return '<p>游戏未返回武器面板，请刷新后重试。</p>';
  const labels = {hp:'HP',atk:'物攻',matk:'魔攻',def:'物防',mdef:'魔防',spd:'速度',mind:'回复',crit:'暴击',total:'战力'};
  const show = n => Number.isFinite(n) ? fmt(n) : '—';
  const heads = rows.map((r,i) => {
    const title = r.isOwnedStats ? '当前持有' : i === rows.length-1 ? '满级满进化' : r.evolution ? '进化 '+show(r.evolution) : '初始';
    return `<th>${title}<br>Lv.${show(r.level)}</th>`;
  });
  return `<div class="weapon-scroll"><table class="weapon-stats"><thead><tr><th>属性</th>${heads.join('')}</tr></thead>
    <tbody>${Object.entries(labels).filter(([key])=>rows.some(r=>Number.isFinite(r[key]))).map(([key,label]) =>
      '<tr><th>'+label+'</th>'+rows.map(r=>'<td>'+show(r[key])+'</td>').join('')+'</tr>').join('')}</tbody></table></div>
    ${!stages.length ? '<p>暂未取得满级数据。</p>' : '<small>各进化阶段按满级比较，数值来自游戏内模型。</small>'}`;
}

async function openDetail(kind, id) {
  const seq = ++detailSeq;
  currentDetail = null;
  $('btn-detail-translate').hidden = true;
  const cacheKey = `${currentSlot}:${kind}:${id}`;
  $('detail-backdrop').hidden = false;
  $('wiki-detail').hidden = false;
  $('wiki-detail').classList.remove('schedule-detail');
  $('wiki-detail').classList.toggle('unit-detail', kind === 'character' || kind === 'summon');
  $('detail-body').scrollTop = 0;

  if (detailCache.has(cacheKey)) {
    currentDetail = detailCache.get(cacheKey);
    try {
      renderDetailPanel(currentDetail);
    } catch (err) {
      $('detail-body').innerHTML = `<div class="empty-state">渲染详情出错：${err.message || err}</div>`;
    }
    return;
  }

  $('detail-name').textContent = '加载详情中…';
  $('detail-tags').innerHTML = '';
  $('detail-avatar').hidden = true;
  $('detail-avatar-fallback').hidden = false;
  $('detail-avatar-fallback').textContent = '…';
  $('detail-body').innerHTML = '<div class="empty-state">正在读取完整技能与面板…</div>';

  const res = await window.wikiApi.getDetail(currentSlot, kind, id).catch(() => null);
  if (seq !== detailSeq) return;
  if (!res || !res.ok) {
    $('detail-name').textContent = '读取失败';
    $('detail-body').innerHTML = `<div class="empty-state">${(res && res.error) || '请刷新后重试'}</div>`;
    return;
  }
  const detailObj = { ...res.detail, kind, id };
  detailCache.set(cacheKey, detailObj);
  currentDetail = detailObj;
  try {
    renderDetailPanel(currentDetail);
  } catch (err) {
    $('detail-body').innerHTML = `<div class="empty-state">渲染详情出错：${err.message || err}</div>`;
  }
}

function renderDetailPanel(d) {
  if (d && d.kind && d.id) {
    recordWikiRecent(d.kind, d.id, d.name);
  }
  $('btn-detail-translate').hidden = !canTranslateWiki;
  $('detail-name').textContent = trLocalPlain(d.name);
  $('detail-name').title = d.name || '';
  const ATTR_NAME_TO_CODE = { '火': 1, '水': 2, '风': 3, '土': 4, '光': 5, '暗': 6 };
  const attrCode = ATTR_NAME_TO_CODE[d.attr] || 0;
  const tagParts = [];
  if (d.rarityLabel) tagParts.push(`<span class="tag ${d.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${d.rarityLabel}</span>`);
  if (d.attr) tagParts.push(`<span class="tag ${attrCode ? `tag-attr-${attrCode}` : ''}">${d.attr}属性</span>`);
  if (d.statusTypeLabel) tagParts.push(`<span class="tag">${d.statusTypeLabel}</span>`);
  if (d.weaponLabel) tagParts.push(`<span class="tag">${d.weaponLabel}</span>`);
  if (d.raceLabel) tagParts.push(`<span class="tag">${d.raceLabel}</span>`);
  tagParts.push(`<span class="tag ${d.owned ? 'tag-owned' : ''}">${d.owned ? '已持有' : '未持有'}</span>`);
  if (d.voiceActor) tagParts.push(`<span class="tag">CV：${d.voiceActor}</span>`);
  if (d.illustrator) tagParts.push(`<span class="tag">画师：${d.illustrator}</span>`);
  if (d.kind && d.id) {
    const faved = isWikiFav(d.kind, d.id);
    tagParts.push(`<button type="button" class="cmp-mini-btn" id="btn-detail-fav" data-picked="${faved}">${faved ? '★ 已收藏' : '☆ 收藏'}</button>`);
  }
  $('detail-tags').innerHTML = tagParts.join('');
  const favBtn = $('btn-detail-fav');
  if (favBtn && d.kind && d.id) {
    favBtn.addEventListener('click', () => {
      const nowFav = toggleWikiFav(d.kind, d.id, d.name);
      favBtn.dataset.picked = String(nowFav);
      favBtn.textContent = nowFav ? '★ 已收藏' : '☆ 收藏';
      if (currentSection === 'account') renderAccountSection();
    });
  }

  const avatarWrap = $('detail-avatar-wrap');
  const avatarImg = $('detail-avatar');
  const avatarFb = $('detail-avatar-fallback');
  avatarFb.textContent = d.attr || d.rarityLabel || '图';
  avatarImg.hidden = true;
  avatarFb.hidden = false;
  if (avatarWrap) avatarWrap.dataset.iconUrl = '';
  const fullUrl = buildIconUrl(d.iconPath);
  if (fullUrl && avatarWrap) {
    avatarWrap.dataset.iconUrl = fullUrl;
    avatarWrap.dataset.loaded = '0';
    void hydrateIconContainer(avatarWrap).then(() => {
      if (!avatarImg.hidden) avatarFb.hidden = true;
    });
  }

  const blocks = [];
  const weaponRows = (wikiData?.weaponPieces || []).filter(w => (d.kind === w.kind && d.id === w.unitId) || (d.kind === 'equipment' && d.id === w.equipmentId));
  for (const w of weaponRows) {
    const name = trLocal(w.weaponName).replaceAll('&','&amp;').replaceAll('<','&lt;');
    const lock = w.unlocked == null ? '解锁未知' : w.unlocked ? '已解锁' : '未解锁';
    blocks.push(`<div class="wp-detail">${thumbHtml(w.weaponIcon,'武')}<span>${name} · ${lock}<br>专武碎片 ${w.count ?? '?'} / 100</span></div>`);
  }
  let portraitHtml = '';
  const portraits = Array.isArray(d.portraits) ? d.portraits.filter((p) => p && p.url) : [];
  if (portraits.length > 0) {
    const tabsHtml =
      portraits.length > 1
        ? `<div class="portrait-tabs">${portraits
            .map((p, idx) => `<button type="button" class="portrait-tab-btn" data-pidx="${idx}" data-active="${idx === 0}">${p.label || `立绘 ${idx + 1}`}</button>`)
            .join('')}</div>`
        : `<span class="tag">${portraits[0].label || '角色立绘'}</span>`;
    portraitHtml = `
      <div class="portrait-card" id="detail-portrait-card">
        <div class="portrait-card-head">
          ${tabsHtml}
          <button type="button" class="cmp-mini-btn" id="btn-portrait-zoom">放大查看</button>
        </div>
        <div class="portrait-stage" id="detail-portrait-stage" title="点击放大查看完整立绘">
          <div class="portrait-loading" id="detail-portrait-loading">立绘加载中…</div>
          <img id="detail-portrait-img" alt="${d.name || ''}" hidden>
        </div>
      </div>
    `;
  }
  if (d.kind === 'equipment') {
    blocks.push(weaponTable(d));
  } else if (d.stats) {
    const s = d.stats;
    blocks.push(`
      <div>
        <div style="font-size:11.5px;color:var(--ink-muted);margin-bottom:6px;">${s.isOwnedStats ? `当前持有面板 (Lv.${s.level})` : `满级参考面板 (Lv.${s.level})`}</div>
        <div class="stat-table">
          <div class="stat-cell">战力<strong>${fmt(s.total)}</strong></div>
          <div class="stat-cell">HP<strong>${fmt(s.hp)}</strong></div>
          <div class="stat-cell">物攻<strong>${fmt(s.atk)}</strong></div>
          <div class="stat-cell">魔攻<strong>${fmt(s.matk)}</strong></div>
          <div class="stat-cell">物防<strong>${fmt(s.def)}</strong></div>
          <div class="stat-cell">魔防<strong>${fmt(s.mdef)}</strong></div>
          <div class="stat-cell">速度<strong>${fmt(s.spd)}</strong></div>
          <div class="stat-cell">回复<strong>${fmt(s.mind)}</strong></div>
        </div>
      </div>
    `);
  }
  if (d.description) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head">道具 / 武器说明</div><p>${trLocal(d.description)}</p></div>`);
  }
  for (const sk of d.skills || []) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">${sk.kind}</span><span>${trLocal(sk.name)}</span></div><p>${trLocal(sk.description) || '（无详细文本）'}</p></div>`);
  }
  for (const pf of d.profiles || []) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">${pf.title}</span></div><p>${trLocal(pf.text)}</p></div>`);
  }
  if (Array.isArray(d.growthGaps) && d.growthGaps.length > 0) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">突破素材缺口</span></div>${d.growthGaps
      .map((g) => {
        const lack = Math.max(0, g.need - g.owned);
        const status = g.need === 0 ? `<span class="gap-ok">已满破 (余 ${g.owned})</span>` : lack === 0 ? `<span class="gap-ok">已足够 (${g.owned}/${g.need})</span>` : `<span class="gap-miss">缺 ${lack} (${g.owned}/${g.need})</span>`;
        return `<div class="gap-row"><span>${g.label}</span>${status}</div>`;
      })
      .join('')}</div>`);
  }
  $('detail-body').innerHTML = portraitHtml
    ? portraitHtml + '<div class="detail-info">' + blocks.join('') + '</div>'
    : blocks.join('') || '<div class="empty-state">暂无更多详情数据</div>';
  for (const el of $('detail-body').querySelectorAll('[data-icon-url]')) void hydrateIconContainer(el);

  if (portraits.length > 0) {
    let activePortraitIdx = 0;
    const pImg = $('detail-portrait-img');
    const pLoading = $('detail-portrait-loading');
    const pStage = $('detail-portrait-stage');
    const pZoom = $('btn-portrait-zoom');

    let request = 0;
    const loadPortraitAt = async (idx, autoFallback = false) => {
      const token = ++request;
      const seq = detailSeq;
      const slot = currentSlot;
      const stale = () => token !== request || seq !== detailSeq || !pImg.isConnected;
      pImg.hidden = true;
      pZoom.disabled = true;
      pLoading.hidden = false;
      pLoading.textContent = '立绘加载中…';
      for (let i = idx; i < (autoFallback ? portraits.length : idx + 1); i++) {
        activePortraitIdx = i;
        for (const b of document.querySelectorAll('#detail-portrait-card .portrait-tab-btn')) {
          b.dataset.active = String(Number(b.dataset.pidx) === i);
        }
        const url = buildIconUrl(portraits[i]?.url);
        if (!url) continue;
        try {
          const dataUrl = await window.wikiApi.getIcon(url, slot);
          if (stale()) return;
          if (!dataUrl) continue;
          const loaded = await new Promise(resolve => {
            const probe = new Image();
            probe.onload = () => resolve(probe.naturalWidth > 0);
            probe.onerror = () => resolve(false);
            probe.src = dataUrl;
          });
          if (stale()) return;
          if (!loaded) continue;
          pImg.src = dataUrl;
          if (stale()) return;
          pImg.hidden = false;
          pZoom.disabled = false;
          pLoading.hidden = true;
          return;
        } catch {
          if (stale()) return;
        }
      }
      pLoading.textContent = '该立绘暂不可用，请切换其他立绘或刷新重试';
    };

    const openPortraitLightbox = () => {
      if (!pImg || pImg.hidden || !pImg.src) return;
      const existing = document.getElementById('wiki-portrait-lightbox');
      if (existing) existing.remove();
      const overlay = document.createElement('div');
      overlay.id = 'wiki-portrait-lightbox';
      overlay.className = 'portrait-lightbox';
      const caption = `${trLocal(d.name)} · ${(portraits[activePortraitIdx] && portraits[activePortraitIdx].label) || '立绘'}`;
      overlay.innerHTML = `
        <div class="portrait-lightbox-bar">
          <span></span>
          <button type="button" class="portrait-lightbox-close">关闭 (Esc)</button>
        </div>
        <img class="portrait-lightbox-img">
      `;
      overlay.querySelector('span').textContent = caption;
      overlay.querySelector('img').src = pImg.src;
      overlay.querySelector('img').alt = caption;
      const close = () => overlay.remove();
      overlay.addEventListener('click', (ev) => {
        if (ev.target === overlay || ev.target.classList.contains('portrait-lightbox-close')) close();
      });
      document.body.appendChild(overlay);
    };

    for (const b of document.querySelectorAll('#detail-portrait-card .portrait-tab-btn')) {
      b.addEventListener('click', () => loadPortraitAt(Number(b.dataset.pidx) || 0));
    }
    if (pStage) pStage.addEventListener('click', openPortraitLightbox);
    if (pZoom) pZoom.addEventListener('click', openPortraitLightbox);
    void loadPortraitAt(0, true);
  }
}

async function translateCurrentDetail() {
  if (!currentDetail) return;
  const seq = detailSeq;
  const loadSeq = wikiLoadSeq;
  const reqSlot = currentSlot;
  const btn = $('btn-detail-translate');
  btn.disabled = true;
  btn.textContent = '翻译中…';
  try {
    const texts = [currentDetail.name, currentDetail.description];
    for (const sk of currentDetail.skills || []) {
      texts.push(sk.name, sk.description);
    }
    for (const pf of currentDetail.profiles || []) {
      texts.push(pf.text);
    }
    const res = await window.wikiApi.translateTexts(texts.filter(Boolean));
    if (seq !== detailSeq || loadSeq !== wikiLoadSeq || reqSlot !== currentSlot) return;
    if (res && res.map) {
      Object.assign(meta.cache, res.map);
      renderDetailPanel(currentDetail);
    }
    if (res && res.ok === false && res.error) {
      btn.textContent = res.error.includes('仅离线') ? '当前为离线模式' : '翻译失败';
      btn.title = res.error;
      setTimeout(() => { btn.textContent = '译成中文'; }, 2400);
    } else {
      const n = Number(res && res.newlyTranslated) || 0;
      btn.textContent = n > 0 ? `已译 ${n} 条 ✓` : '已译完 ✓';
      setTimeout(() => { btn.textContent = '译成中文'; }, 1800);
    }
  } catch {
    if (seq === detailSeq && loadSeq === wikiLoadSeq && reqSlot === currentSlot) {
      btn.textContent = '翻译失败';
      setTimeout(() => { btn.textContent = '译成中文'; }, 2200);
    }
  } finally {
    if (seq === detailSeq && loadSeq === wikiLoadSeq && reqSlot === currentSlot) {
      btn.disabled = false;
    }
  }
}

for (const btn of document.querySelectorAll('.nav-item[data-section]')) {
  btn.addEventListener('click', () => {
    currentSection = btn.dataset.section;
    for (const b of document.querySelectorAll('.nav-item[data-section]')) {
      b.dataset.active = String(b === btn);
    }
    closeDetail();
    renderCurrentSection();
  });
}

for (const btn of document.querySelectorAll('#wiki-slot-pills .pill-btn')) {
  btn.addEventListener('click', () => {
    closeDetail();
    loadWikiData(Number(btn.dataset.slot));
  });
}

$('btn-wiki-refresh').addEventListener('click', () => {
  detailCache.clear();
  loadWikiData(currentSlot);
});
$('btn-wiki-translate-page').addEventListener('click', translateCurrentPage);
$('wiki-search').addEventListener('input', renderCurrentSection);
$('wiki-filter-attr').addEventListener('change', renderCurrentSection);
if ($('wiki-filter-status-type')) $('wiki-filter-status-type').addEventListener('change', renderCurrentSection);
$('wiki-filter-rarity').addEventListener('change', renderCurrentSection);
$('wiki-filter-owned').addEventListener('change', renderCurrentSection);
$('wiki-weapon-status').addEventListener('change', renderCurrentSection);
if ($('wiki-sort-by')) $('wiki-sort-by').addEventListener('change', renderCurrentSection);
$('btn-compare-clear').addEventListener('click', () => {
  compareList = [];
  renderCompareDock();
  renderCurrentSection();
});
$('btn-compare-open').addEventListener('click', openCompareModal);
$('btn-compare-close').addEventListener('click', () => { $('compare-modal').hidden = true; });
$('compare-modal').addEventListener('click', (e) => {
  if (e.target === $('compare-modal')) $('compare-modal').hidden = true;
});
$('btn-detail-close').addEventListener('click', closeDetail);
$('detail-backdrop').addEventListener('click', closeDetail);
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const lightbox = $('wiki-portrait-lightbox');
  if (lightbox) lightbox.remove();
  else closeDetail();
});
$('btn-detail-translate').addEventListener('click', translateCurrentDetail);

window.wikiApi.getMeta().then((m) => {
  meta = m || meta;
  document.documentElement.dataset.theme = meta.theme === 'dark' ? 'dark' : 'light';
  currentSlot = meta.activeSlot || 1;
  const hasSlot2 = Boolean(meta.slot2Active);
  const hasSlot3 = Boolean(meta.slot3Active);
  $('wiki-slot-pills').hidden = !(hasSlot2 || hasSlot3);
  const btn2 = document.querySelector('#wiki-slot-pills .pill-btn[data-slot="2"]');
  const btn3 = document.querySelector('#wiki-slot-pills .pill-btn[data-slot="3"]');
  if (btn2) btn2.hidden = !hasSlot2;
  if (btn3) btn3.hidden = !hasSlot3;
  loadWikiData(currentSlot);
});
