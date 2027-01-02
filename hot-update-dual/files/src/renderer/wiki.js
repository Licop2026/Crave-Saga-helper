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
let dualCompareData = null;
let dualCompareLoadedSlot = 0;
let dualCompareSeq = 0;
let dualCompareSubTab = 'futureUnits'; // 'futureUnits' | 'futureSchedule' | 'boxDiff' | 'gemPlan'
let dualScheduleKind = 'gachas'; // 'gachas' | 'events'
let dualUnitKindFilter = 'all'; // 'all' | 'character' | 'summon'
let dualUnitAttrFilter = 0;
let dualUnitRarityFilter = 0;
let dualBoxFilter = 'all'; // 'all' | 'jp_only_owned' | 'tw_only_owned' | 'both_owned' | 'neither_owned'
let dualSearchQuery = '';
let dualOverrideLagDays = 0; // 0 = auto measured / default
let dualSyncing = false;
let ledgerGachaData = null;
let ledgerGachaLoadedSlot = 0;
let ledgerGachaSeq = 0;
let exchangePreviewSeq = 0;
let ledgerGachaSubTab = 'gacha'; // 'gacha' | 'ledger'
const eventExchangePlans = {}; // { [`${slot}:${fp}:${exchangeId}`]: { selected, reserve, avgDrop, apPerRun, initialized } }
const GEM_PLAN_STORAGE_KEY = 'cs_dual_gem_plan_v2';

function loadGemPlanPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(GEM_PLAN_STORAGE_KEY) || localStorage.getItem('cs_dual_gem_plan_v1') || 'null');
    if (raw && typeof raw === 'object') {
      const overrides = {};
      if (raw.eventOverrides && typeof raw.eventOverrides === 'object') {
        for (const [k, v] of Object.entries(raw.eventOverrides)) {
          if (!v || typeof v !== 'object') continue;
          overrides[String(k)] = {
            enabled: v.enabled !== undefined ? Boolean(v.enabled) : undefined,
            gems: v.gems != null && Number.isFinite(Number(v.gems)) ? Math.max(0, Math.round(Number(v.gems))) : undefined,
          };
        }
      }
      const customRewards = Array.isArray(raw.customRewards)
        ? raw.customRewards
            .filter((r) => r && r.name)
            .map((r, idx) => ({
              id: String(r.id || `rw_${idx}`),
              name: String(r.name),
              date: String(r.date || ''),
              gems: Math.max(0, Math.round(Number(r.gems) || 0)),
              allowExpired: Boolean(r.allowExpired),
            }))
        : [];
      return {
        includeCurrentFreeGem: Boolean(raw.includeCurrentFreeGem),
        includePaidGem: Boolean(raw.includePaidGem),
        dailyFixedIncome:
          raw.dailyFixedIncome != null && Number.isFinite(Number(raw.dailyFixedIncome))
            ? Math.max(0, Math.round(Number(raw.dailyFixedIncome)))
            : 150,
        horizonDays:
          raw.horizonDays != null && Number.isFinite(Number(raw.horizonDays))
            ? Math.max(0, Math.round(Number(raw.horizonDays)))
            : 90,
        gemsPerPull: Math.max(1, Math.round(Number(raw.gemsPerPull) || 300)),
        defaultPulls: Math.max(1, Math.round(Number(raw.defaultPulls) || 200)),
        eventOverrides: overrides,
        customRewards,
        targets: Array.isArray(raw.targets) ? raw.targets.filter((t) => t && t.name) : [],
      };
    }
  } catch {}
  return {
    includeCurrentFreeGem: false,
    includePaidGem: false,
    dailyFixedIncome: 150,
    horizonDays: 90,
    gemsPerPull: 300,
    defaultPulls: 200,
    eventOverrides: {},
    customRewards: [],
    targets: [],
  };
}

function saveGemPlanPrefs(prefs) {
  try {
    localStorage.setItem(GEM_PLAN_STORAGE_KEY, JSON.stringify(prefs));
  } catch {}
}

let gemPlanPrefs = loadGemPlanPrefs();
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

const ICON_DATA_CACHE_LIMIT = 400;

function getCachedIconData(key) {
  if (!iconDataCache.has(key)) return undefined;
  const val = iconDataCache.get(key);
  iconDataCache.delete(key);
  iconDataCache.set(key, val);
  return val;
}

function setCachedIconData(key, value) {
  if (iconDataCache.has(key)) {
    iconDataCache.delete(key);
  } else {
    while (iconDataCache.size >= ICON_DATA_CACHE_LIMIT) {
      const oldestKey = iconDataCache.keys().next().value;
      iconDataCache.delete(oldestKey);
    }
  }
  iconDataCache.set(key, value);
}

function resetIconBoxVisual(boxEl) {
  if (!boxEl) return;
  const imgEl = boxEl.querySelector('img');
  const fbEl = boxEl.querySelector('.thumb-fb');
  if (imgEl) {
    imgEl.hidden = true;
    imgEl.removeAttribute('src');
  }
  if (fbEl) fbEl.hidden = false;
}

function clearWikiNavIcons() {
  for (const el of document.querySelectorAll('.wiki-nav [data-nav-icon]')) {
    el.dataset.iconReqSeq = String((Number(el.dataset.iconReqSeq) || 0) + 1);
    delete el.dataset.iconUrl;
    delete el.dataset.loaded;
    delete el.dataset.loadedSlot;
    delete el.dataset.loadedUrl;
    resetIconBoxVisual(el);
  }
}

async function hydrateIconContainer(boxEl) {
  const url = boxEl && boxEl.dataset ? boxEl.dataset.iconUrl : '';
  if (!url) return;
  const slot = currentSlot;
  const slotStr = String(slot);
  if (
    boxEl.dataset.loaded === '1' &&
    boxEl.dataset.loadedSlot === slotStr &&
    boxEl.dataset.loadedUrl === url
  ) {
    return;
  }
  const reqSeq = String((Number(boxEl.dataset.iconReqSeq) || 0) + 1);
  boxEl.dataset.iconReqSeq = reqSeq;
  delete boxEl.dataset.loaded;
  delete boxEl.dataset.loadedSlot;
  delete boxEl.dataset.loadedUrl;

  const regionHint = boxEl.dataset.iconRegion === 'jp' || boxEl.dataset.iconRegion === 'tw' ? boxEl.dataset.iconRegion : '';
  const key = (regionHint || slot) + ':' + url;
  let dataUrl = getCachedIconData(key);
  if (!dataUrl) {
    dataUrl = await window.wikiApi.getIcon(url, slot, regionHint || undefined).catch(() => null);
    if (dataUrl) {
      setCachedIconData(key, dataUrl);
    }
  }
  if (!boxEl.isConnected || slot !== currentSlot || boxEl.dataset.iconUrl !== url || boxEl.dataset.iconReqSeq !== reqSeq) {
    return;
  }
  if (dataUrl) {
    boxEl.dataset.loaded = '1';
    boxEl.dataset.loadedSlot = slotStr;
    boxEl.dataset.loadedUrl = url;
    const imgEl = boxEl.querySelector('img');
    const fbEl = boxEl.querySelector('.thumb-fb');
    if (imgEl) {
      imgEl.src = dataUrl;
      imgEl.hidden = false;
    }
    if (fbEl) fbEl.hidden = true;
  } else {
    resetIconBoxVisual(boxEl);
    if (boxEl.classList.contains('schedule-banner')) {
      boxEl.hidden = true;
    }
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
  const safeCls = escHtml(cls);
  const url = buildIconUrl(iconPath);
  if (!url) {
    return `<div class="${safeCls}"><span class="thumb-fb">${escHtml(fallbackChar)}</span></div>`;
  }
  return `<div class="${safeCls}" data-icon-url="${escHtml(url)}"><img alt="" hidden><span class="thumb-fb">${escHtml(fallbackChar)}</span></div>`;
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
  dualCompareData = null;
  dualCompareLoadedSlot = 0;
  dualCompareSeq++;
  ledgerGachaData = null;
  ledgerGachaLoadedSlot = 0;
  ledgerGachaSeq++;
  exchangePreviewSeq++;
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
  clearWikiNavIcons();
  $('wiki-status').textContent = `正在同步账号 ${targetSlot} 实时数据…`;
  $('wiki-content').innerHTML = `<div class="empty-state">正在读取账号 ${escHtml(targetSlot)} 实时数据…</div>`;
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
      $('wiki-content').innerHTML = `<div class="empty-state">${escHtml((res && res.error) || '游戏尚未进入主页，请登录进入游戏后点击右上角「刷新数据」。')}</div>`;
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
    hydrateWikiNavIcons();
    renderCurrentSection();
    if (res.region === 'jp' && res.autoTranslateNames) void fillMissingUnitNames(seq);
  } finally {
    if (seq === wikiLoadSeq) {
      $('btn-wiki-refresh').disabled = false;
    }
  }
}

function resolveWikiGameIcons(data) {
  if (!data || typeof data !== 'object') return {};
  const chars = Array.isArray(data.characters) ? data.characters : [];
  const summons = Array.isArray(data.summons) ? data.summons : [];
  const equips = Array.isArray(data.equipments) ? data.equipments : [];
  const items = Array.isArray(data.items) ? data.items : [];
  const events = Array.isArray(data.activeEvents) ? data.activeEvents : [];
  const wPieces = Array.isArray(data.weaponPieces) ? data.weaponPieces : [];
  const pieces = Array.isArray(data.pieces) ? data.pieces : [];

  const findItem = (pred) => {
    const m = items.find((it) => it && it.iconPath && pred(it));
    return m ? m.iconPath : '';
  };

  const leadChar = (chars.find((c) => c && c.owned && c.rarity >= 4 && c.iconPath) || chars.find((c) => c && c.owned && c.iconPath) || chars.find((c) => c && c.iconPath) || {}).iconPath || '';
  const topChar = (chars.find((c) => c && c.rarity >= 4 && c.iconPath) || chars.find((c) => c && c.iconPath) || {}).iconPath || '';
  const topSummon = (summons.find((s) => s && s.owned && s.rarity >= 4 && s.iconPath) || summons.find((s) => s && s.iconPath) || {}).iconPath || '';
  const topEquip = (equips.find((e) => e && e.owned && e.rarity >= 4 && e.iconPath) || equips.find((e) => e && e.iconPath) || {}).iconPath || '';
  const gem = findItem((it) => Number(it.itemType) === 2 || Number(it.itemType) === 4 || /神绊石|神絆石|原神石|ジェム|石/i.test(it.name || ''));
  const apPotion = findItem((it) => Number(it.itemType) === 10 || /AP|体力|スタミナ/i.test(it.name || ''));
  const bpPotion = findItem((it) => Number(it.itemType) === 11 || /RP|BP|救援|バトルポイント/i.test(it.name || ''));
  const skipTicket = findItem((it) => Number(it.itemType) === 12 || /扫荡券|掃蕩券|スキップ/i.test(it.name || ''));
  const gold = findItem((it) => Number(it.itemType) === 1 || /金币|金幣|ゴルド|ゴールド/i.test(it.name || ''));
  const ringBook = findItem((it) => /洗练|戒指|リング|魔導書|教本/i.test(it.name || ''));
  const gachaTicket = findItem((it) => /ガチャ|扭蛋|抽|チケット/i.test(it.name || ''));
  const material = findItem((it) => Number(it.count || 0) > 0) || findItem(() => true);
  const eventItem = (events[0] && events[0].items && events[0].items.find((x) => x && x.iconPath) && events[0].items.find((x) => x && x.iconPath).iconPath) || '';
  const wp = wPieces.find((w) => w && (w.weaponIcon || w.icon));
  const weaponPiece = wp ? (wp.weaponIcon || wp.icon) : '';
  const unitPiece = (pieces.find((p) => p && p.iconPath) || {}).iconPath || '';

  return {
    leadChar,
    topChar,
    topSummon,
    topEquip,
    gem,
    apPotion,
    bpPotion,
    skipTicket,
    gold,
    ringBook,
    gachaTicket,
    material,
    eventItem,
    weaponPiece,
    unitPiece,
  };
}

function hydrateWikiNavIcons() {
  // Keep all 13 sidebar navigation icons as a clean, uniform vector SVG set
  // instead of mixing mismatched 22px game thumbnails with monochrome SVGs.
  clearWikiNavIcons();
}

function iconBoxHtml(iconPath, cls, fallbackSvg) {
  const safeCls = escHtml(cls);
  const url = buildIconUrl(iconPath);
  if (!url) {
    return `<span class="${safeCls}">${fallbackSvg || ''}</span>`;
  }
  return `<span class="${safeCls}" data-icon-url="${escHtml(url)}"><img alt="" hidden><span class="thumb-fb">${fallbackSvg || ''}</span></span>`;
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
        const attrCode = Number(cm && cm.attrCode) || 0;
        const attrTag = attrCode ? `<span class="tag tag-attr-${attrCode}">${escHtml(u.attr)}</span>` : `<span class="tag">${escHtml(u.attr)}</span>`;
        const typeTag = cm && cm.statusTypeLabel ? `<span class="tag">${escHtml(cm.statusTypeLabel)}</span>` : '';
        return `<div class="entry-card" data-kind="character" data-id="${escHtml(u.id)}">
          ${thumbHtml(ic, u.attr)}
          <div class="entry-info">
            <div class="entry-top">
              <div style="display:flex;gap:4px;align-items:center;">
                <span class="tag tag-ssr">SSR</span>
                ${attrTag}
                ${typeTag}
              </div>
              <span class="tag">Lv.${escHtml(u.level)} / 突${escHtml(u.exceedLimit)}</span>
            </div>
            <div class="entry-name">${trLocal(u.name)}</div>
            <div class="entry-meta">
              <button type="button" class="cmp-mini-btn" data-quick-upgrade="${escHtml(u.id)}" title="仅消耗魂友经验书一键拉满当前等级上限">一键升级</button>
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
              <td><span class="tag ${s.claimableNow ? 'tag-owned' : ''}">${escHtml(s.category)}</span></td>
              <td><strong>${escHtml(s.label)}</strong>${s.category === '剧情挖矿' ? ' <button type="button" class="cmp-mini-btn" data-quick-mine="1" style="margin-left:6px;">立即挖矿</button>' : ''}</td>
              <td style="color:var(--ink-sub);">${escHtml(s.countText)}</td>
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
          <span class="tag">已记录首日基线：${escHtml(first.date)} · ${fmt(first.totalGem)} 石（明天起自动绘制趋势折线）</span>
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
        ${coords.map(([cx, cy], i) => `<circle cx="${cx}" cy="${cy}" r="3.2" fill="var(--accent)"><title>${escHtml(pts[i].date)}: ${fmt(pts[i].totalGem)} 石 (Rank ${escHtml(pts[i].level || '--')})</title></circle>`).join('')}
      </svg>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ink-muted);margin-top:4px;">
        <span>${escHtml(first.date)}（${fmt(first.totalGem)} 石 · Rank ${escHtml(first.level || '--')}）</span>
        <span>${escHtml(last.date)}（${fmt(last.totalGem)} 石 · Rank ${escHtml(last.level || '--')}）</span>
      </div>
    </div>`;
  };

  const icons = resolveWikiGameIcons(wikiData);
  const leadAvatarHtml = icons.leadChar ? iconBoxHtml(icons.leadChar, 'kpi-icon', '') : '';

  $('wiki-content').innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-head-row">
          ${leadAvatarHtml}
          <div class="kpi-body">
            <span class="k-label">导师名 / Rank</span>
            <span class="k-val">${escHtml(acc.name)}</span>
            <span class="k-sub">Rank ${escHtml(acc.level)} · ${acc.joinedGuild ? '已加入公会' : '未入公会'}</span>
          </div>
        </div>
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
  const accountFp = String((wikiData && wikiData.account && wikiData.account.accountFingerprint) || '').trim();
  for (const btn of $('wiki-content').querySelectorAll('[data-quick-upgrade]')) {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!wikiData || loadedSlot !== currentSlot || dataSlot !== currentSlot) return;
      const uid = Number(btn.dataset.quickUpgrade);
      btn.disabled = true;
      btn.textContent = '预览中…';
      try {
        const prev = await window.wikiApi.previewUpgrade(dataSlot, 'character', uid, accountFp);
        if (renderSeq !== wikiLoadSeq || dataSlot !== currentSlot) return;
        if (!prev || !prev.ok || !prev.canExecute) {
          btn.textContent = (prev && (prev.reason || prev.error)) || '素材不足';
          btn.disabled = false;
          return;
        }
        const expectedFp = String(prev.accountFingerprint || accountFp || '').trim();
        if (!expectedFp || (accountFp && expectedFp !== accountFp)) {
          await openWikiConfirmModal({
            title: '已中止升级',
            bodyHtml: '<div>当前账号身份未能核实或已发生变化，请刷新数据后重试。</div>',
            okText: '知道了',
            infoOnly: true,
          });
          btn.textContent = '一键升级';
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
        const r = await window.wikiApi.upgradeUnit(dataSlot, 'character', uid, expectedFp);
        if (renderSeq !== wikiLoadSeq || dataSlot !== currentSlot) return;
        if (r && r.ok && r.status === 'done') {
          btn.textContent = '已满级 ✓';
          detailCache.clear();
          scheduleWikiRefresh(dataSlot, renderSeq, 500);
        } else {
          btn.textContent = (r && (r.summary || r.error)) || '素材不足';
          btn.disabled = false;
        }
      } catch (err) {
        if (renderSeq === wikiLoadSeq && dataSlot === currentSlot) {
          btn.textContent = (err && err.message) || '升级失败';
          btn.disabled = false;
        }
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
  const weaponType = Number(($('wiki-filter-weapon-type') && $('wiki-filter-weapon-type').value) || 0);
  const rarity = Number($('wiki-filter-rarity').value || 0);
  const ownedMode = $('wiki-filter-owned').value || 'all';

  if (currentSection === 'characters' || currentSection === 'summons' || currentSection === 'equipments') {
    const kind = currentSection === 'characters' ? 'character' : currentSection === 'summons' ? 'summon' : 'equipment';
    const raw = wikiData[currentSection] || [];
    const filtered = raw.filter((item) => {
      if (attr > 0 && item.attrCode !== attr) return false;
      if (currentSection === 'characters' && statusType > 0 && item.statusType !== statusType) return false;
      if (weaponType > 0 && (currentSection === 'equipments' || currentSection === 'characters')) {
        const wList = Array.isArray(item.weaponTypes) && item.weaponTypes.length
          ? item.weaponTypes
          : (item.weaponType ? [item.weaponType] : []);
        if (!wList.includes(weaponType)) return false;
      }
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
            ? `<span class="tag tag-owned">${kind === 'equipment' ? (it.ownedCount === null ? '库存未知' : `持有×${escHtml(it.ownedCount)}`) : `Lv.${escHtml(it.level)}`}</span>`
            : '<span class="tag">未持有</span>';
        const attrTag = it.attrCode ? `<span class="tag tag-attr-${Number(it.attrCode) || 0}">${escHtml(it.attr)}</span>` : '';
        const typeTag = it.statusTypeLabel ? `<span class="tag">${escHtml(it.statusTypeLabel)}</span>` : '';
        const weaponTag = it.weaponLabel ? `<span class="tag">${escHtml(it.weaponLabel)}</span>` : '';
        const awakeTag = it.isAwake ? '<span class="tag tag-ssr">专武</span>' : '';
        const isPicked = compareList.some((c) => c.kind === kind && c.id === it.id);
        const statSub = sortBy !== 'default' && it[sortBy] ? `${escHtml(sortBy.toUpperCase())} ${fmt(it[sortBy])}` : (it.total ? `战力 ${fmt(it.total)}` : '');
        return `<div class="entry-card" data-owned="${escHtml(it.owned)}" data-kind="${escHtml(kind)}" data-id="${escHtml(it.id)}">
          ${thumbHtml(it.iconPath, it.attr || it.rarityLabel)}
          <div class="entry-info">
            <div class="entry-top">
              <div style="display:flex;gap:4px;align-items:center;min-width:0;flex-wrap:wrap;">
                <span class="tag ${it.rarity >= 4 ? 'tag-ssr' : ''}">${escHtml(it.rarityLabel)}</span>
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
              <button type="button" class="cmp-mini-btn" data-cmp-kind="${escHtml(kind)}" data-cmp-id="${escHtml(it.id)}" data-cmp-name="${escHtml(it.name)}" data-picked="${isPicked}">${isPicked ? '已选' : '+对比'}</button>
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
      return `<div class="empty-state">未找到包含「${escHtml(effectSearchQuery)}」效果的单位</div>`;
    }
    return `<table class="data-table"><thead><tr><th>类型</th><th>名称</th><th>属性/稀有度</th><th>命中技能与效果</th><th>状态</th></tr></thead><tbody>${effectSearchResults
      .map(
        (r) => `<tr style="cursor:pointer;" data-kind="${escHtml(r.kind)}" data-id="${escHtml(r.id)}">
          <td><span class="tag">${escHtml(r.kindLabel)}</span></td>
          <td><strong>${trLocal(r.name)}</strong></td>
          <td><span class="tag ${r.rarity >= 4 ? 'tag-ssr' : ''}">${escHtml(r.rarityLabel)}</span> <span class="tag">${escHtml(r.attr)}</span></td>
          <td><div style="font-weight:600;">${trLocal(r.matchedSkill)}</div><div style="font-size:11px;color:var(--ink-sub);">${trLocal(r.matchedDesc)}</div></td>
          <td><span class="tag ${r.owned ? 'tag-owned' : ''}">${r.owned ? '已持有' : '未持有'}</span></td>
        </tr>`
      )
      .join('')}</tbody></table>`;
  })();

  $('wiki-content').innerHTML = `
    <div class="effect-search-bar">
      <input id="effect-search-input" type="search" value="${escHtml(effectSearchQuery)}" placeholder="输入中文或日文效果词（如：降防、回血、驱散、神絆ゲージ、全体）…">
      <button type="button" class="btn-primary" id="btn-effect-search">反查全图鉴</button>
    </div>
    <div class="preset-chips">
      ${presets.map((p) => `<button type="button" class="preset-chip" data-preset="${escHtml(p)}">${escHtml(p)}</button>`).join('')}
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

function getEventExchangePlanKey(exchangeId) {
  const fp = String((wikiData && wikiData.account && wikiData.account.accountFingerprint) || 'anon');
  return `${currentSlot}:${fp}:${exchangeId}`;
}

function getEventExchangeState(ex) {
  const key = getEventExchangePlanKey(ex.exchangeId);
  if (!eventExchangePlans[key]) {
    const selected = {};
    for (const it of ex.items || []) {
      if (it.highValue && !it.isGemCost && !it.isPaidCost && it.remain > 0) {
        selected[String(it.listId)] = it.remain;
      }
    }
    eventExchangePlans[key] = { selected, reserve: 0, avgDrop: 40, apPerRun: 30, initialized: true };
  }
  return eventExchangePlans[key];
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
            <h2>${trLocal(ev.name)} <span style="font-size:11px;font-weight:400;color:var(--ink-muted);margin-left:8px;">${ev.toDate ? `截止 ${escHtml(ev.toDate)}` : ''}</span></h2>
            ${
              ev.boostUnits && ev.boostUnits.length
                ? `<div style="display:flex;flex-wrap:wrap;gap:6px;">${ev.boostUnits
                    .map(
                      (u) => `<button type="button" class="preset-chip" data-kind="${escHtml(u.kind)}" data-id="${escHtml(u.id)}" style="${u.owned ? 'border-color:var(--ok);color:var(--ok);background:var(--ok-soft);' : ''}">${u.kind === 'summon' ? '神器' : '魂友'} · ${trLocal(u.name)}${u.owned ? ' ✓' : ''}</button>`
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
        .map((ex) => {
          const st = getEventExchangeState(ex);
          const safeItems = (ex.items || []).filter((it) => !it.isGemCost && !it.isPaidCost);
          const firstOwned = safeItems.find((it) => it.ownedCost != null);
          const ownedTokens = firstOwned ? Number(firstOwned.ownedCost || 0) : null;
          const tokenName = firstOwned ? (trLocalPlain(firstOwned.costName) || '活动代币') : '活动代币';
          let totalNeed = 0;
          let selectedCount = 0;
          for (const it of safeItems) {
            const q = Number(st.selected[String(it.listId)] || 0);
            if (q > 0) {
              selectedCount++;
              totalNeed += q * Number(it.costCount || 0);
            }
          }
          const reserve = Math.max(0, Math.floor(Number(st.reserve) || 0));
          const spendable = ownedTokens != null ? Math.max(0, ownedTokens - reserve) : 0;
          const shortage = ownedTokens != null ? Math.max(0, totalNeed - spendable) : totalNeed;
          const avgDrop = Math.max(0, Number(st.avgDrop) || 0);
          const apPerRun = Math.max(0, Math.floor(Number(st.apPerRun) || 0));
          const runsNeeded = shortage > 0 && avgDrop > 0 ? Math.ceil(shortage / avgDrop) : 0;
          const apNeeded = runsNeeded > 0 && apPerRun > 0 ? runsNeeded * apPerRun : 0;
          const potionsNeeded = apNeeded > 0 ? Math.ceil(apNeeded / 50) : 0;
          const endTs = ex.toDate ? Date.parse(String(ex.toDate).replace(/\//g, '-')) : 0;
          const remDays = Number.isFinite(endTs) && endTs > Date.now() ? Math.max(1, Math.ceil((endTs - Date.now()) / 86400000)) : null;
          const dailyRuns = remDays && runsNeeded > 0 ? Math.ceil(runsNeeded / remDays) : null;

          const safeTokenName = escHtml(tokenName);
          const gradText =
            totalNeed === 0
              ? '请勾选下方需要兑换的目标商品，系统将自动计算代币缺口与毕业场次。'
              : shortage === 0 && ownedTokens != null
                ? `当前持有 ${fmt(ownedTokens)} 枚${safeTokenName}（扣除预留 ${fmt(reserve)}），已足够兑换全部 ${selectedCount} 项目标！`
                : `尚缺 <strong>${fmt(shortage)}</strong> 枚${safeTokenName}` +
                  (avgDrop > 0
                    ? ` · 约需 <strong>${fmt(runsNeeded)}</strong> 场` +
                      (apNeeded > 0 ? `（约 ${fmt(apNeeded)} AP ≈ ${potionsNeeded} 瓶50AP药）` : '') +
                      (dailyRuns != null ? ` · 距截止 ${remDays} 天，日均需 ${dailyRuns} 场` : '')
                    : '（填写单场均掉后可估算场次与 AP 药水）');

          return `<div class="section-card ex-plan-card" data-ex-id="${ex.exchangeId}">
            <div class="ex-plan-head">
              <div>
                <h2 style="margin:0;">交换所：${trLocal(ex.name)}</h2>
                <div class="dual-unit-est">${ex.toDate ? `兑换截止：${escHtml(ex.toDate)} · ` : ''}持有 ${escHtml(tokenName)}：<strong>${ownedTokens != null ? fmt(ownedTokens) : '未知'}</strong> · 目标共需：<strong>${fmt(totalNeed)}</strong></div>
              </div>
              <div class="ex-plan-ops">
                <button type="button" class="cmp-mini-btn" data-ex-pick-high="${ex.exchangeId}">全选必换品</button>
                <button type="button" class="cmp-mini-btn" data-ex-clear="${ex.exchangeId}">清空勾选</button>
                <button type="button" class="btn-primary ex-exec-btn" data-ex-preview="${ex.exchangeId}" ${selectedCount === 0 ? 'disabled' : ''}>预览并兑换 (${selectedCount})</button>
              </div>
            </div>
            <div class="ex-grad-bar">
              <div class="ex-grad-inputs">
                <label>预留代币 <input type="number" min="0" max="9999999" value="${reserve}" data-ex-field="reserve" data-ex-for="${ex.exchangeId}"></label>
                <label>单场均掉 <input type="number" min="0" max="99999" value="${avgDrop}" data-ex-field="avgDrop" data-ex-for="${ex.exchangeId}"></label>
                <label>单场 AP <input type="number" min="0" max="999" value="${apPerRun}" data-ex-field="apPerRun" data-ex-for="${ex.exchangeId}"></label>
              </div>
              <div class="ex-grad-summary">${gradText}</div>
            </div>
            <table class="data-table">
              <thead><tr><th style="width:36px;">选</th><th>可兑换道具</th><th>消耗</th><th style="width:86px;">拟换数量</th><th style="text-align:right">剩余可换</th></tr></thead>
              <tbody>${ex.items
                .map((it) => {
                  const blockedGem = Boolean(it.isGemCost || it.isPaidCost);
                  const qty = Number(st.selected[String(it.listId)] || 0);
                  const maxQ = it.remain > 0 ? it.remain : 99;
                  return `<tr style="${it.highValue ? 'background:var(--gold-soft);' : ''}${blockedGem ? 'opacity:0.55;' : ''}">
                    <td>
                      <input type="checkbox" data-ex-chk="${ex.exchangeId}" data-list-id="${it.listId}" data-max-qty="${maxQ}" ${qty > 0 ? 'checked' : ''} ${blockedGem ? 'disabled title="安全红线：禁止自动消耗神绊石/付费币"' : ''}>
                    </td>
                    <td><strong>${trLocal(it.name)}</strong>${it.highlightTag ? ` <span class="tag tag-ssr" style="margin-left:5px;">${escHtml(it.highlightTag)}</span>` : ''}${blockedGem ? ' <span class="tag tag-paid">已拦截·非代币</span>' : ''}</td>
                    <td style="color:var(--ink-sub);">${trLocal(it.costName) || '货币'} ×${fmt(it.costCount)}${it.ownedCost != null ? `（余 ${fmt(it.ownedCost)}）` : ''}</td>
                    <td>
                      <input type="number" class="ex-qty-input" min="0" max="${maxQ}" value="${qty}" data-ex-qty="${ex.exchangeId}" data-list-id="${it.listId}" ${blockedGem ? 'disabled' : ''}>
                    </td>
                    <td style="text-align:right;font-weight:650;">${it.remain < 0 ? '不限' : `余 ${it.remain}/${it.limit}`}</td>
                  </tr>`;
                })
                .join('')}</tbody>
            </table>
          </div>`;
        })
        .join('')
    : '';

  $('wiki-content').innerHTML = evHtml + exHtml;
  for (const btn of $('wiki-content').querySelectorAll('button[data-kind]')) {
    btn.addEventListener('click', () => openDetail(btn.dataset.kind, Number(btn.dataset.id)));
  }
  for (const inp of $('wiki-content').querySelectorAll('[data-ex-field]')) {
    inp.addEventListener('input', () => {
      const exKey = getEventExchangePlanKey(inp.dataset.exFor);
      const field = inp.dataset.exField;
      if (eventExchangePlans[exKey]) {
        eventExchangePlans[exKey][field] = Math.max(0, Math.floor(Number(inp.value) || 0));
        exchangePreviewSeq++;
      }
    });
    inp.addEventListener('change', () => {
      const exKey = getEventExchangePlanKey(inp.dataset.exFor);
      const field = inp.dataset.exField;
      if (eventExchangePlans[exKey]) {
        eventExchangePlans[exKey][field] = Math.max(0, Math.floor(Number(inp.value) || 0));
        exchangePreviewSeq++;
        renderEventsSection();
      }
    });
  }
  for (const chk of $('wiki-content').querySelectorAll('[data-ex-chk]')) {
    chk.addEventListener('change', () => {
      const exKey = getEventExchangePlanKey(chk.dataset.exChk);
      const lid = chk.dataset.listId;
      const maxQ = Math.max(1, Number(chk.dataset.maxQty) || 1);
      if (eventExchangePlans[exKey]) {
        eventExchangePlans[exKey].selected[lid] = chk.checked ? maxQ : 0;
        exchangePreviewSeq++;
        renderEventsSection();
      }
    });
  }
  for (const inp of $('wiki-content').querySelectorAll('[data-ex-qty]')) {
    const syncQtyInput = (rerender) => {
      const exKey = getEventExchangePlanKey(inp.dataset.exQty);
      const lid = inp.dataset.listId;
      const maxQ = Math.max(1, Number(inp.max) || 99);
      const rawStr = String(inp.value ?? '').trim();
      const parsed = rawStr === '' ? 0 : Math.max(0, Math.min(maxQ, Math.floor(Number(rawStr) || 0)));
      if (eventExchangePlans[exKey]) {
        eventExchangePlans[exKey].selected[lid] = parsed;
        exchangePreviewSeq++;
        if (rerender) renderEventsSection();
      }
    };
    inp.addEventListener('input', () => syncQtyInput(false));
    inp.addEventListener('change', () => syncQtyInput(true));
  }
  for (const btn of $('wiki-content').querySelectorAll('[data-ex-pick-high]')) {
    btn.addEventListener('click', () => {
      const exId = btn.dataset.exPickHigh;
      const ex = exs.find((x) => String(x.exchangeId) === exId);
      if (!ex) return;
      const st = getEventExchangeState(ex);
      st.selected = {};
      for (const it of ex.items || []) {
        if (it.highValue && !it.isGemCost && !it.isPaidCost && it.remain > 0) st.selected[String(it.listId)] = it.remain;
      }
      exchangePreviewSeq++;
      renderEventsSection();
    });
  }
  for (const btn of $('wiki-content').querySelectorAll('[data-ex-clear]')) {
    btn.addEventListener('click', () => {
      const exKey = getEventExchangePlanKey(btn.dataset.exClear);
      if (eventExchangePlans[exKey]) {
        eventExchangePlans[exKey].selected = {};
        exchangePreviewSeq++;
        renderEventsSection();
      }
    });
  }
  for (const btn of $('wiki-content').querySelectorAll('[data-ex-preview]')) {
    btn.addEventListener('click', async () => {
      const exId = Number(btn.dataset.exPreview) || 0;
      const ex = exs.find((x) => Number(x.exchangeId) === exId);
      if (!ex) return;
      // Snapshot exact slot/account/load/plan version & content BEFORE any async await
      const reqSlot = currentSlot;
      const reqLoadSeq = wikiLoadSeq;
      const reqExSeq = ++exchangePreviewSeq;
      const reqFp = String((wikiData && wikiData.account && wikiData.account.accountFingerprint) || '');
      const reqPlanKey = getEventExchangePlanKey(exId);
      const st = getEventExchangeState(ex);
      const readLiveDomExchangeState = () => {
        const live = eventExchangePlans[reqPlanKey];
        if (!live) return null;
        const selected = { ...(live.selected || {}) };
        let reserve = Math.max(0, Math.floor(Number(live.reserve) || 0));
        const host = $('wiki-content');
        if (host) {
          for (const qtyInp of host.querySelectorAll(`[data-ex-qty="${exId}"]`)) {
            const lid = String(qtyInp.dataset.listId || '');
            const maxQ = Math.max(1, Number(qtyInp.max) || 99);
            const rawStr = String(qtyInp.value ?? '').trim();
            selected[lid] = rawStr === '' ? 0 : Math.max(0, Math.min(maxQ, Math.floor(Number(rawStr) || 0)));
          }
          const resInp = host.querySelector(`[data-ex-for="${exId}"][data-ex-field="reserve"]`);
          if (resInp) {
            const rawRes = String(resInp.value ?? '').trim();
            reserve = rawRes === '' ? 0 : Math.max(0, Math.floor(Number(rawRes) || 0));
          }
        }
        return { reserve, selected };
      };
      const snapshotPlanContent = () => {
        const liveDom = readLiveDomExchangeState();
        if (!liveDom) return '';
        return JSON.stringify(liveDom);
      };
      const initialLiveDom = readLiveDomExchangeState();
      if (initialLiveDom) {
        st.reserve = initialLiveDom.reserve;
        st.selected = { ...initialLiveDom.selected };
      }
      const reqPlanContent = snapshotPlanContent();
      const isSameExchangeContext = () =>
        reqSlot === currentSlot &&
        reqLoadSeq === wikiLoadSeq &&
        reqExSeq === exchangePreviewSeq &&
        String((wikiData && wikiData.account && wikiData.account.accountFingerprint) || '') === reqFp &&
        getEventExchangePlanKey(exId) === reqPlanKey &&
        snapshotPlanContent() === reqPlanContent;
      const reserveTokens = Math.max(0, Math.floor(Number(st.reserve) || 0));
      const itemsReq = (ex.items || [])
        .filter((it) => Number(st.selected[String(it.listId)] || 0) > 0 && !it.isGemCost && !it.isPaidCost)
        .map((it) => ({ listId: it.listId, qty: Number(st.selected[String(it.listId)]), unitCost: it.costCount, costType: it.costType, costId: it.costId }));
      if (!itemsReq.length) return;
      btn.disabled = true;
      btn.textContent = '核对价格与库存…';
      try {
        const prev = await window.wikiApi.previewEventExchange(reqSlot, exId, itemsReq, reqFp, reserveTokens);
        if (!isSameExchangeContext()) return;
        if (!prev || !prev.ok || !prev.preview) {
          window.alert((prev && prev.error) || '交换所实时预览失败');
          return;
        }
        const p = prev.preview;
        if (reqFp && p.accountFingerprint && String(p.accountFingerprint) !== reqFp) return;
        if (!p.verifiedItems || p.verifiedItems.length === 0) {
          const rej = (p.rejectedItems || []).map((r) => `• ${r.name || `#${r.listId}`}：${r.reason}`).join('\n');
          window.alert(`当前没有可立即安全兑换的商品：\n${rej || '请检查代币库存、预留设置与限购数量'}`);
          return;
        }
        const lines = p.verifiedItems.map((v) => `• ${v.name} ×${v.qty}（消耗 ${v.costName} ${fmt(v.totalCost)}）`).join('\n');
        const rejNote = p.rejectedItems && p.rejectedItems.length
          ? `\n\n已自动跳过 ${p.rejectedItems.length} 项：\n` + p.rejectedItems.slice(0, 5).map((r) => `• ${r.name || `#${r.listId}`}：${r.reason}`).join('\n')
          : '';
        if (!p.canAutoExecute) {
          window.alert(`【只读预览】已核对以下可兑换清单（共需 ${fmt(p.totalCost)} 代币，已保留预留 ${fmt(reserveTokens)}）：\n\n${lines}${rejNote}\n\n注：当前客户端版本未开放自动交换所调用接口，请前往游戏内活动交换所按此清单兑换。`);
          return;
        }
        const ok = window.confirm(
          `确认执行活动商店安全兑换？（严格 0 神绊石消耗 · 预留代币 ${fmt(reserveTokens)}）\n\n` +
          `${lines}\n\n总计消耗代币：${fmt(p.totalCost)}${rejNote}\n\n确认期间若价格、币种或库存变化，助手将整单中止。`
        );
        if (!ok || !isSameExchangeContext()) return;
        const execRes = await window.wikiApi.runEventExchange(reqSlot, {
          exchangeId: exId,
          expectedAccountFingerprint: p.accountFingerprint || reqFp,
          reserveTokens,
          items: p.verifiedItems.map((v) => ({ listId: v.listId, qty: v.qty, unitCost: v.unitCost, costType: v.costType, costId: v.costId })),
        });
        if (!isSameExchangeContext()) return;
        if (execRes && execRes.ok) {
          $('wiki-status').textContent = (execRes.result && execRes.result.summary) || '活动商店兑换完成';
          await loadWikiData(reqSlot);
        } else {
          window.alert((execRes && (execRes.error || (execRes.result && execRes.result.summary))) || '活动商店兑换未执行');
        }
      } finally {
        if (currentSection === 'events' && isSameExchangeContext()) renderEventsSection();
      }
    });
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
            (u) => `<div class="entry-card" data-kind="${escHtml(u.kind)}" data-id="${escHtml(u.id)}">
              ${thumbHtml(u.iconPath, u.attr)}
              <div class="entry-info">
                <div class="entry-top">
                  <div style="display:flex;gap:4px;align-items:center;">
                    <span class="tag ${u.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${escHtml(u.rarityLabel || u.kindLabel)}</span>
                    <span class="tag tag-attr-${Number(u.attrCode) || 0}">${escHtml(u.attr)}</span>
                  </div>
                  <span class="tag tag-owned">突${escHtml(u.curEx)} → 突${escHtml(Number(u.curEx) + 1)}</span>
                </div>
                <div class="entry-name" title="${escHtml(u.name)}">${trLocal(u.name)}</div>
                <div class="entry-meta">
                  <span>碎片 ${escHtml(u.ownedPieces)}/${escHtml(u.needPieces)}</span>
                  <button type="button" class="cmp-mini-btn" data-bt-one="${escHtml(u.kind)}:${escHtml(u.id)}">突破</button>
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
      (p) => `<div class="entry-card" data-kind="${escHtml(p.kind)}" data-id="${escHtml(p.id)}">
        ${thumbHtml(p.iconPath, '碎')}
        <div class="entry-info">
          <div class="entry-top">
            <span class="tag">${escHtml(p.kindLabel)}</span>
            <span class="tag ${p.ownedUnit ? 'tag-owned' : ''}">${p.ownedUnit ? '已持有本体' : '未持有本体'}</span>
          </div>
          <div class="entry-name" title="${escHtml(p.name)}">${trLocal(p.name)}</div>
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
  const piecesAccountFp = String((wikiData && wikiData.account && wikiData.account.accountFingerprint) || '').trim();
  for (const btn of $('wiki-content').querySelectorAll('[data-bt-one]')) {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!wikiData || loadedSlot !== currentSlot || piecesDataSlot !== currentSlot) return;
      const [k, i] = btn.dataset.btOne.split(':');
      btn.disabled = true;
      btn.textContent = '预览中…';
      try {
        const prev = await window.wikiApi.previewBreakthrough(piecesDataSlot, k, Number(i), piecesAccountFp);
        if (piecesRenderSeq !== wikiLoadSeq || piecesDataSlot !== currentSlot) return;
        if (!prev || !prev.ok || !prev.canExecute) {
          btn.textContent = (prev && (prev.reason || prev.error)) || '不可突破';
          btn.disabled = false;
          return;
        }
        const expectedFp = String(prev.accountFingerprint || piecesAccountFp || '').trim();
        if (!expectedFp || (piecesAccountFp && expectedFp !== piecesAccountFp)) {
          await openWikiConfirmModal({
            title: '已中止突破',
            bodyHtml: '<div>当前账号身份未能核实或已发生变化，请刷新数据后重试。</div>',
            okText: '知道了',
            infoOnly: true,
          });
          btn.textContent = '突破';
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
        const r = await window.wikiApi.breakthroughUnit(piecesDataSlot, k, Number(i), expectedFp);
        if (piecesRenderSeq !== wikiLoadSeq || piecesDataSlot !== currentSlot) return;
        if (r && r.ok && r.status === 'done') {
          btn.textContent = '已突破 ✓';
          detailCache.clear();
          scheduleWikiRefresh(piecesDataSlot, piecesRenderSeq, 450);
        } else {
          btn.textContent = (r && (r.summary || r.error)) || '失败';
          btn.disabled = false;
        }
      } catch (err) {
        if (piecesRenderSeq === wikiLoadSeq && piecesDataSlot === currentSlot) {
          btn.textContent = (err && err.message) || '失败';
          btn.disabled = false;
        }
      }
    });
  }
  const btAllBtn = $('btn-bt-all');
  if (btAllBtn) {
    btAllBtn.addEventListener('click', async () => {
      if (!wikiData || loadedSlot !== currentSlot || piecesDataSlot !== currentSlot) return;
      if (!piecesAccountFp) {
        await openWikiConfirmModal({
          title: '无法执行批量突破',
          bodyHtml: '<div>未识别到当前账号身份指纹，请回到游戏主页并点击右上角「刷新数据」后重试。</div>',
          okText: '知道了',
          infoOnly: true,
        });
        return;
      }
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
      try {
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
      } catch (err) {
        if (piecesRenderSeq === wikiLoadSeq && piecesDataSlot === currentSlot) {
          btAllBtn.textContent = '突破失败';
          btAllBtn.disabled = false;
        }
      }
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
    .map((s) => `<tr><td><span class="tag">${escHtml(s.category)}</span></td><td><strong>${trLocal(s.stageName)}</strong></td><td style="color:var(--ink-sub);">${escHtml(s.detail)}</td></tr>`)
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
    .map((c) => `<span class="compare-chip">${trLocal(c.name)} <button type="button" class="cmp-mini-btn" data-rm="${escHtml(c.kind)}:${escHtml(c.id)}">✕</button></span>`)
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
        <div><strong>${trLocal(d.name)}</strong><div style="font-size:11px;color:var(--ink-muted);margin-top:2px;">${[d.rarityLabel, d.attr, d.statusTypeLabel, d.weaponLabel].filter(Boolean).map(escHtml).join(' · ')}</div></div>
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
  const showToolbar = !['account', 'effectSearch', 'events', 'schedule', 'dualCompare', 'ledgerGacha'].includes(currentSection);
  $('wiki-toolbar').hidden = !showToolbar;
  $('wiki-filter-attr').hidden = ['rings', 'items', 'pieces'].includes(currentSection);
  if ($('wiki-filter-status-type')) $('wiki-filter-status-type').hidden = currentSection !== 'characters';
  if ($('wiki-filter-weapon-type')) $('wiki-filter-weapon-type').hidden = !['characters', 'equipments'].includes(currentSection);
  $('wiki-filter-rarity').hidden = ['items', 'pieces', 'weaponPieces'].includes(currentSection);
  $('wiki-weapon-status').hidden = currentSection !== 'weaponPieces';
  $('wiki-filter-owned').hidden = currentSection === 'pieces';
  if ($('wiki-sort-by')) $('wiki-sort-by').hidden = !['characters', 'summons'].includes(currentSection);

  if (currentSection === 'account') renderAccountSection();
  else if (currentSection === 'effectSearch') renderEffectSearchSection();
  else if (currentSection === 'events') renderEventsSection();
  else if (currentSection === 'schedule') renderScheduleSection();
  else if (currentSection === 'dualCompare') renderDualCompareSection();
  else if (currentSection === 'ledgerGacha') renderLedgerGachaSection();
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
      const cacheKey = slot + ':' + rawUrl;
      let dataUrl = getCachedIconData(cacheKey);
      if (dataUrl === undefined) {
        dataUrl = await window.wikiApi.getIcon(rawUrl, slot);
        if (dataUrl) {
          setCachedIconData(cacheKey, dataUrl);
        }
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
  const safeLabel = escHtml(label);
  const tabsHtml =
    list.length > 1
      ? `<div class="portrait-tabs">${list
          .map((_, i) => `<button type="button" class="portrait-tab-btn sch-gallery-tab" data-gidx="${i}" data-active="${i === 0}">${safeLabel} ${i + 1}</button>`)
          .join('')}</div>`
      : `<span class="tag">${safeLabel}</span>`;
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
  const attrTag = u.attrCode ? `<span class="tag tag-attr-${Number(u.attrCode) || 0}">${escHtml(u.attr)}</span>` : '';
  const ownedTag = u.owned === true ? '<span class="tag tag-owned">已持有</span>' : u.owned === false ? '<span class="tag">未持有</span>' : '';
  let rateTag = '';
  if (u.rate != null && Number.isFinite(Number(u.rate)) && Number(u.rate) > 0 && Number(u.rate) <= 100) {
    const pctStr = Number(u.rate).toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
    rateTag = `<span class="tag tag-ssr">${rateMode === 'weight_share' ? `占比 ${pctStr}%` : `${pctStr}%`}</span>`;
  }
  const puTag = u.isPickup ? '<span class="tag tag-ssr">UP</span>' : '';
  const dateTag = u.fromDate ? `<span class="tag">${escHtml(String(u.fromDate).slice(0, 10))}</span>` : '';
  return `<div class="entry-card sch-unit-card" data-kind="${escHtml(u.kind)}" data-id="${escHtml(u.id)}">
    ${thumbHtml(u.iconPath, u.attr)}
    <div class="entry-info">
      <div class="entry-top">
        <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
          ${puTag}
          ${u.rarityLabel ? `<span class="tag ${u.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${escHtml(u.rarityLabel)}</span>` : ''}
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

function formatSnapTime(ts) {
  if (!ts) return '未同步';
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

function addTargetToGemPlan(target) {
  if (!target || !target.name) return;
  const id = String(target.id || `custom_${Date.now()}`);
  const idx = gemPlanPrefs.targets.findIndex((t) => t.id === id);
  const entry = {
    id,
    name: String(target.name),
    targetDate: String(target.targetDate || ''),
    targetPulls: Math.max(1, Math.round(Number(target.targetPulls) || gemPlanPrefs.defaultPulls || 200)),
  };
  if (idx >= 0) gemPlanPrefs.targets[idx] = { ...gemPlanPrefs.targets[idx], ...entry };
  else gemPlanPrefs.targets.push(entry);
  saveGemPlanPrefs(gemPlanPrefs);
}

function computeClientGemPlan(acc, futureEvents) {
  const nowMs = Date.now();
  const nowDate = new Date(nowMs);
  const todayStartMs = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const parseLocalDayStartMs = (dateStr) => {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(dateStr || '').trim());
    if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime();
    const parsed = Date.parse(String(dateStr || ''));
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    const d = new Date(parsed);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };

  const safeGemsPerPull = Math.max(1, Math.round(Number(gemPlanPrefs.gemsPerPull) || 300));
  const dailyFixedIncome = Math.max(0, Math.round(Number(gemPlanPrefs.dailyFixedIncome ?? 150)));
  const horizonDays = Math.max(0, Math.round(Number(gemPlanPrefs.horizonDays ?? 90)));

  const freeGem = Math.max(0, Number(acc && acc.freeGem) || 0);
  const paidGem = Math.max(0, Number(acc && acc.paidGem) || 0);
  const startingLiquid =
    (gemPlanPrefs.includeCurrentFreeGem ? freeGem : 0) +
    (gemPlanPrefs.includePaidGem ? paidGem : 0);

  const overrides = gemPlanPrefs.eventOverrides || {};
  const eventItems = (Array.isArray(futureEvents) ? futureEvents : []).map((e) => {
    const key = String(e.eventId);
    const ov = overrides[key] || {};
    const defaultGems = Math.max(0, Math.round(Number(e.rewardGems) || 1000));
    const rawDays = e.daysUntilEstTw != null && Number.isFinite(Number(e.daysUntilEstTw))
      ? Math.round(Number(e.daysUntilEstTw))
      : null;
    const daysUntil = rawDays != null ? Math.max(0, rawDays) : 30;
    const defaultEnabled = rawDays === null || rawDays >= 0;
    const enabled = ov.enabled !== undefined ? Boolean(ov.enabled) : defaultEnabled;
    const gems = ov.gems != null && Number.isFinite(Number(ov.gems)) ? Math.max(0, Math.round(Number(ov.gems))) : defaultGems;
    return {
      eventId: e.eventId,
      key,
      name: trLocalPlain(e.displayName || e.name || `活动 #${e.eventId}`),
      typeLabel: e.typeLabel || '限时活动',
      isRerun: Boolean(e.isRerun),
      estDate: e.estTwDate || '',
      estTs: Number(e.estTwTs) || 0,
      rawDays,
      daysUntil,
      defaultGems,
      gems,
      enabled,
      rewardBreakdown: e.rewardBreakdown || null,
      rewardEstimated: Boolean(e.rewardEstimated),
    };
  });

  const customItems = (Array.isArray(gemPlanPrefs.customRewards) ? gemPlanPrefs.customRewards : []).map((r) => {
    const dayMs = r.date ? parseLocalDayStartMs(r.date) : 0;
    const rawDays = dayMs > 0 ? Math.round((dayMs - todayStartMs) / 86400000) : 0;
    const isExpired = dayMs > 0 && rawDays < 0;
    const allowExpired = Boolean(r.allowExpired);
    const active = !isExpired || allowExpired;
    return {
      id: String(r.id),
      name: String(r.name),
      date: String(r.date || ''),
      ts: dayMs > 0 ? dayMs : todayStartMs,
      rawDays,
      daysUntil: Math.max(0, rawDays),
      isExpired,
      allowExpired,
      active,
      gems: Math.max(0, Math.round(Number(r.gems) || 0)),
    };
  });

  // Horizon summary (when viewing upcoming new stones overall)
  const inHorizon = (days) => horizonDays === 0 || days <= horizonDays;
  const horizonEvents = eventItems.filter((e) => e.enabled && inHorizon(e.daysUntil));
  const horizonCustom = customItems.filter((r) => r.active && inHorizon(r.daysUntil));
  const horizonEventGems = horizonEvents.reduce((sum, e) => sum + e.gems, 0);
  const horizonCustomGems = horizonCustom.reduce((sum, r) => sum + r.gems, 0);
  const maxEnabledDays = Math.max(
    0,
    ...horizonEvents.map((e) => e.daysUntil),
    ...horizonCustom.map((r) => r.daysUntil)
  );
  const effectiveHorizonDays = horizonDays > 0 ? horizonDays : (maxEnabledDays > 0 ? maxEnabledDays : 90);
  const horizonDailyGems = effectiveHorizonDays * dailyFixedIncome;
  const horizonFutureTotal = horizonEventGems + horizonCustomGems + horizonDailyGems;
  const horizonGrandTotal = startingLiquid + horizonFutureTotal;

  // Timeline simulation for user targets (each reward is credited at most once across all targets)
  const activeRewards = [
    ...eventItems.filter((e) => e.enabled && e.gems > 0).map((e) => ({ kind: 'event', daysUntil: e.daysUntil, gems: e.gems })),
    ...customItems.filter((r) => r.active && r.gems > 0).map((r) => ({ kind: 'custom', daysUntil: r.daysUntil, gems: r.gems })),
  ];

  const sorted = (gemPlanPrefs.targets || [])
    .filter((t) => t && t.name)
    .map((t) => {
      const dayMs = t.targetDate ? parseLocalDayStartMs(t.targetDate) : 0;
      const daysUntil = dayMs > 0 ? Math.max(0, Math.round((dayMs - todayStartMs) / 86400000)) : 30;
      const targetPulls = Math.max(1, Math.round(Number(t.targetPulls) || gemPlanPrefs.defaultPulls || 200));
      return {
        ...t,
        targetPulls,
        costGems: targetPulls * safeGemsPerPull,
        daysUntil,
      };
    })
    .sort((a, b) => a.daysUntil - b.daysUntil);

  let running = startingLiquid;
  let prevDays = 0;
  const claimedRewards = new Set();
  const rows = [];
  for (const t of sorted) {
    const deltaDays = Math.max(0, t.daysUntil - prevDays);
    const dailyEarned = deltaDays * dailyFixedIncome;
    let eventEarned = 0;
    let eventCount = 0;
    let customEarned = 0;
    for (let ri = 0; ri < activeRewards.length; ri++) {
      if (claimedRewards.has(ri)) continue;
      const rw = activeRewards[ri];
      if (rw.daysUntil > t.daysUntil) continue;
      claimedRewards.add(ri);
      if (rw.kind === 'event') {
        eventEarned += rw.gems;
        eventCount++;
      } else {
        customEarned += rw.gems;
      }
    }
    const earned = dailyEarned + eventEarned + customEarned;
    const projected = running + earned;
    const surplus = projected - t.costGems;
    const deficit = surplus < 0 ? Math.abs(surplus) : 0;
    const status = surplus >= 0 ? 'safe' : 'short';
    rows.push({
      ...t,
      deltaDays,
      dailyEarned,
      eventEarned,
      eventCount,
      customEarned,
      earned,
      projected,
      projectedPulls: Math.floor(projected / safeGemsPerPull),
      surplus,
      deficit,
      deficitPulls: deficit > 0 ? Math.ceil(deficit / safeGemsPerPull) : 0,
      remainingAfter: Math.max(0, projected - t.costGems),
      coveragePct: t.costGems > 0 ? Math.min(100, Math.round((projected / t.costGems) * 100)) : 100,
      status,
    });
    running = Math.max(0, projected - t.costGems);
    prevDays = t.daysUntil;
  }

  return {
    freeGem,
    paidGem,
    startingLiquid,
    dailyFixedIncome,
    horizonDays,
    effectiveHorizonDays,
    gemsPerPull: safeGemsPerPull,
    eventItems,
    customItems,
    enabledEventCount: eventItems.filter((e) => e.enabled).length,
    horizonEventCount: horizonEvents.length,
    horizonEventGems,
    horizonCustomCount: horizonCustom.length,
    horizonCustomGems,
    horizonDailyGems,
    horizonFutureTotal,
    horizonGrandTotal,
    rows,
  };
}

async function ensureDualCompareLoaded(force = false) {
  if (!force && dualCompareData && dualCompareLoadedSlot === currentSlot) return dualCompareData;
  const reqSlot = currentSlot;
  const reqLoadSeq = wikiLoadSeq;
  const seq = ++dualCompareSeq;
  const res = await window.wikiApi.getDualCompare(reqSlot, {
    overrideLagDays: dualOverrideLagDays > 0 ? dualOverrideLagDays : undefined,
  });
  if (seq !== dualCompareSeq || reqLoadSeq !== wikiLoadSeq || reqSlot !== currentSlot) {
    return null;
  }
  if (res && res.ok && Number(res.slotId) === currentSlot) {
    dualCompareData = res;
    dualCompareLoadedSlot = currentSlot;
    const navCnt = $('nav-cnt-dualCompare');
    if (navCnt && res.comparison && res.comparison.summary) {
      const fCnt = (res.comparison.summary.futureChars || 0) + (res.comparison.summary.futureSummons || 0);
      navCnt.textContent = fCnt > 0 ? `未实装 ${fCnt}` : '双服';
    }
  }
  return dualCompareData;
}

function renderDualCompareSection() {
  const content = $('wiki-content');
  if (!dualCompareData || dualCompareLoadedSlot !== currentSlot) {
    content.innerHTML = '<div class="empty-state">正在读取日服 / 国际服双服快照与攒石历史…</div>';
    void ensureDualCompareLoaded(false).then(() => {
      if (currentSection === 'dualCompare') renderDualCompareSection();
    });
    return;
  }

  const cmp = dualCompareData.comparison || {};
  const sum = cmp.summary || {};
  const lag = cmp.lagEstimate || { lagDays: 180, sampleCount: 0, source: 'default' };
  const onlineSlots = Array.isArray(dualCompareData.onlineSlots) ? dualCompareData.onlineSlots : [];
  const hasOnlineJp = onlineSlots.some((s) => s.region === 'jp' && s.connected);
  const hasOnlineTw = onlineSlots.some((s) => s.region === 'tw' && s.connected);
  const acc = (wikiData && wikiData.account) || dualCompareData.twAccountSummary || dualCompareData.jpAccountSummary || {};

  const headerHtml = `
    <div class="dual-hero-card">
      <div class="dual-hero-top">
        <div>
          <h2 class="dual-hero-title">双服对照 & 日服未来视攒石规划</h2>
          <div class="dual-snap-row">
            <span class="dual-snap-pill ${cmp.hasJp ? 'is-ok' : 'is-miss'}">日服快照：${formatSnapTime(cmp.jpUpdatedAt)}${hasOnlineJp ? ' · 在线' : ''}</span>
            <span class="dual-snap-pill ${cmp.hasTw ? 'is-ok' : 'is-miss'}">国际服快照：${formatSnapTime(cmp.twUpdatedAt)}${hasOnlineTw ? ' · 在线' : ''}</span>
            <span class="dual-snap-pill">版本间隔：<strong>${cmp.effectiveLagDays || 180} 天</strong>（${dualOverrideLagDays > 0 ? '手动指定' : lag.source === 'measured' ? `实测 ${lag.sampleCount} 项中位数` : '默认估算'}）</span>
          </div>
        </div>
        <div class="dual-hero-actions">
          <label class="dual-lag-input" title="手动微调日/国际服版本进度差（填 0 使用自动测算）">
            <span>间隔天数</span>
            <input id="dual-lag-days" type="number" min="0" max="1095" value="${dualOverrideLagDays > 0 ? dualOverrideLagDays : ''}" placeholder="${lag.lagDays}">
          </label>
          <button type="button" class="btn-primary" id="btn-dual-sync" ${dualSyncing ? 'disabled' : ''}>
            ${dualSyncing ? '同步中…' : '一键同步双服'}
          </button>
        </div>
      </div>
      ${(!cmp.hasJp || !cmp.hasTw) ? `
        <div class="dual-guide-banner">
          ${!cmp.hasJp && !cmp.hasTw
            ? '尚未缓存日服或国际服百科快照。请先进入游戏主页后点击「一键同步双服」。'
            : !cmp.hasJp
              ? '尚缺<strong>日服快照</strong>：可开启多开登录任意日服槽位后点「一键同步双服」，或临时切到日服刷新一次百科，快照将自动永久保存供单开国际服随时查看未来视。'
              : '尚缺<strong>国际服快照</strong>：请切至国际服槽位（或多开国际服）后点「一键同步双服」，即可自动对照国际服尚未实装的角色与卡池。'}
        </div>` : ''}
      <div class="schedule-kpi-grid" style="margin-top:10px;margin-bottom:0;">
        <div class="schedule-kpi"><span class="kpi-label">国际服未实装魂友 (SSR)</span><strong>${fmt(sum.futureChars || 0)} (${fmt(sum.futureSsrChars || 0)})</strong></div>
        <div class="schedule-kpi"><span class="kpi-label">国际服未实装神器 (SSR)</span><strong>${fmt(sum.futureSummons || 0)} (${fmt(sum.futureSsrSummons || 0)})</strong></div>
        <div class="schedule-kpi"><span class="kpi-label">未来先行卡池 / 活动</span><strong>${fmt(sum.futureGachas || 0)} / ${fmt(sum.futureEvents || 0)}</strong></div>
        <div class="schedule-kpi"><span class="kpi-label">攒石规划目标</span><strong>${gemPlanPrefs.targets.length} 个</strong></div>
      </div>
    </div>

    <div class="schedule-subbar" style="margin-top:12px;">
      <div class="schedule-tabs">
        <button type="button" class="portrait-tab-btn" data-dual-tab="futureUnits" data-active="${dualCompareSubTab === 'futureUnits'}">未来视单位 (${(cmp.futureUnits || []).length})</button>
        <button type="button" class="portrait-tab-btn" data-dual-tab="futureSchedule" data-active="${dualCompareSubTab === 'futureSchedule'}">未来卡池与活动 (${(cmp.futureGachas || []).length})</button>
        <button type="button" class="portrait-tab-btn" data-dual-tab="boxDiff" data-active="${dualCompareSubTab === 'boxDiff'}">双服持有对照 (${(cmp.bothUnits || []).length})</button>
        <button type="button" class="portrait-tab-btn" data-dual-tab="gemPlan" data-active="${dualCompareSubTab === 'gemPlan'}">攒石规划器 (${gemPlanPrefs.targets.length})</button>
      </div>
      <div class="schedule-filters" ${dualCompareSubTab === 'gemPlan' ? 'hidden' : ''}>
        <input id="dual-search" type="search" value="${escHtml(dualSearchQuery)}" placeholder="搜索角色 / 卡池 / 活动名…">
        ${dualCompareSubTab === 'futureUnits' ? `
          <select id="dual-unit-kind">
            <option value="all" ${dualUnitKindFilter === 'all' ? 'selected' : ''}>魂友 + 神器</option>
            <option value="character" ${dualUnitKindFilter === 'character' ? 'selected' : ''}>仅魂友</option>
            <option value="summon" ${dualUnitKindFilter === 'summon' ? 'selected' : ''}>仅神器</option>
          </select>
          <select id="dual-unit-attr">
            <option value="0" ${dualUnitAttrFilter === 0 ? 'selected' : ''}>全属性</option>
            <option value="1" ${dualUnitAttrFilter === 1 ? 'selected' : ''}>火</option>
            <option value="2" ${dualUnitAttrFilter === 2 ? 'selected' : ''}>水</option>
            <option value="3" ${dualUnitAttrFilter === 3 ? 'selected' : ''}>风</option>
            <option value="4" ${dualUnitAttrFilter === 4 ? 'selected' : ''}>土</option>
            <option value="5" ${dualUnitAttrFilter === 5 ? 'selected' : ''}>光</option>
            <option value="6" ${dualUnitAttrFilter === 6 ? 'selected' : ''}>暗</option>
          </select>
          <select id="dual-unit-rarity">
            <option value="0" ${dualUnitRarityFilter === 0 ? 'selected' : ''}>全稀有度</option>
            <option value="4" ${dualUnitRarityFilter === 4 ? 'selected' : ''}>仅 SSR</option>
            <option value="3" ${dualUnitRarityFilter === 3 ? 'selected' : ''}>仅 SR</option>
          </select>` : ''}
        ${dualCompareSubTab === 'boxDiff' ? `
          <select id="dual-box-filter">
            <option value="all" ${dualBoxFilter === 'all' ? 'selected' : ''}>全部双服已实装</option>
            <option value="jp_only_owned" ${dualBoxFilter === 'jp_only_owned' ? 'selected' : ''}>仅日服持有 (${(sum.boxStats && sum.boxStats.jpOnlyOwned) || 0})</option>
            <option value="tw_only_owned" ${dualBoxFilter === 'tw_only_owned' ? 'selected' : ''}>仅国际服持有 (${(sum.boxStats && sum.boxStats.twOnlyOwned) || 0})</option>
            <option value="both_owned" ${dualBoxFilter === 'both_owned' ? 'selected' : ''}>双服均持有 (${(sum.boxStats && sum.boxStats.bothOwned) || 0})</option>
            <option value="neither_owned" ${dualBoxFilter === 'neither_owned' ? 'selected' : ''}>双服均未持有 (${(sum.boxStats && sum.boxStats.neitherOwned) || 0})</option>
          </select>` : ''}
      </div>
    </div>
  `;

  let bodyHtml = '';
  const targetIdSet = new Set((gemPlanPrefs.targets || []).map((t) => t.id));

  if (dualCompareSubTab === 'futureUnits') {
    const list = (cmp.futureUnits || []).filter((u) => {
      if (dualUnitKindFilter !== 'all' && u.kind !== dualUnitKindFilter) return false;
      if (dualUnitAttrFilter > 0 && Number(u.attr) !== dualUnitAttrFilter) return false;
      if (dualUnitRarityFilter > 0 && Number(u.rarity) !== dualUnitRarityFilter) return false;
      if (dualSearchQuery && !matchKeyword(`${u.name} ${u.jpName} ${u.jpDebutGachaName}`, dualSearchQuery)) return false;
      return true;
    });
    if (list.length === 0) {
      bodyHtml = `<div class="empty-state">${cmp.hasJp && cmp.hasTw ? '当前筛选条件下没有国际服未实装的先行单位。' : '同步日服与国际服快照后，这里将列出所有日服先行、国际服尚未实装的魂友与神器。'}</div>`;
    } else {
      bodyHtml = `<div class="dual-unit-grid">${list.slice(0, 120).map((u) => {
        const planId = `unit_${u.kind}_${u.id}`;
        const picked = targetIdSet.has(planId);
        const estText = u.estTwDate
          ? `预计国际服 ${u.estTwDate}${u.daysUntilEstTw != null ? (u.daysUntilEstTw > 0 ? `（约 ${u.daysUntilEstTw} 天后）` : '（近期随时实装）') : ''}`
          : '日服实装日期未标注';
        return `<div class="dual-unit-card">
          <div class="dual-unit-head">
            <div class="unit-thumb" data-icon-url="${escHtml(u.iconUrl)}" data-icon-region="${escHtml(u.iconRegion || 'jp')}">
              <img alt="" hidden><span class="thumb-fb">${u.kind === 'summon' ? '神' : '魂'}</span>
            </div>
            <div class="dual-unit-meta">
              <div class="dual-unit-title" title="${escHtml(u.jpName || u.name)}">${escHtml(trLocalPlain(u.name))}</div>
              ${u.jpName && u.jpName !== u.name ? `<div class="dual-unit-sub">${escHtml(u.jpName)}</div>` : ''}
              <div class="dual-unit-tags">
                <span class="tag ${u.rarity >= 4 ? 'tag-ssr' : ''}">${escHtml(u.rarityLabel || (u.rarity >= 4 ? 'SSR' : 'SR'))}</span>
                <span class="tag">${u.kind === 'summon' ? '神器' : '魂友'}</span>
                ${u.attrLabel ? `<span class="tag">${escHtml(u.attrLabel)}</span>` : ''}
                ${u.jpOwned === true ? '<span class="tag tag-owned">日服已有</span>' : ''}
              </div>
            </div>
          </div>
          <div class="dual-unit-foot">
            <div class="dual-unit-est">${escHtml(estText)}${u.jpDebutDate ? ` · 日服 ${escHtml(u.jpDebutDate)}` : ''}</div>
            <button type="button" class="cmp-mini-btn dual-add-plan-btn" data-picked="${picked}"
              data-plan-id="${escHtml(planId)}"
              data-plan-name="${escHtml(trLocalPlain(u.name))}"
              data-plan-date="${escHtml(u.estTwDate || '')}">
              ${picked ? '已加入规划 ✓' : '+ 攒石目标'}
            </button>
          </div>
        </div>`;
      }).join('')}</div>`;
    }
  } else if (dualCompareSubTab === 'futureSchedule') {
    const gachas = (cmp.futureGachas || []).filter((g) => !dualSearchQuery || matchKeyword(`${g.displayName} ${g.name} ${(g.pickupUnits || []).map((p) => p.displayName + p.name).join(' ')}`, dualSearchQuery));
    const events = (cmp.futureEvents || []).filter((e) => !dualSearchQuery || matchKeyword(`${e.displayName} ${e.name}`, dualSearchQuery));
    bodyHtml = `
      <div class="gacha-paid-bar">
        <button type="button" class="preset-chip" data-dual-sch="gachas" data-active="${dualScheduleKind === 'gachas'}">先行卡池 (${gachas.length})</button>
        <button type="button" class="preset-chip" data-dual-sch="events" data-active="${dualScheduleKind === 'events'}">先行活动 (${events.length})</button>
      </div>
      ${dualScheduleKind === 'gachas'
        ? (gachas.length === 0
          ? '<div class="empty-state">暂无可对照的先行卡池（请先在日服与国际服分别刷新一次百科/排期）。</div>'
          : `<div class="schedule-card-grid">${gachas.slice(0, 80).map((g) => {
              const planId = `gacha_${g.gachaId}`;
              const picked = targetIdSet.has(planId);
              const cdText = g.daysUntilEstTw != null
                ? (g.daysUntilEstTw > 0 ? `约 ${g.daysUntilEstTw} 天后` : '窗口已到 / 近期')
                : '日期待定';
              const pickupHtml = (g.pickupUnits || []).slice(0, 4).map((p) =>
                `<span class="tag ${p.releasedInTw === false ? 'tag-ssr' : ''}">${escHtml(trLocalPlain(p.displayName || p.name))}${p.releasedInTw === false ? ' · 未实装' : ''}</span>`
              ).join('');
              return `<div class="schedule-card">
                ${g.bannerUrl ? `<div class="schedule-banner" data-icon-url="${escHtml(g.bannerUrl)}" data-icon-region="jp"><img alt="" hidden></div>` : ''}
                <div class="schedule-card-body">
                  <div class="schedule-card-tags">
                    <span class="tag tag-ssr">预计 ${escHtml(g.estTwDate || '--')}</span>
                    <span class="tag">${escHtml(cdText)}</span>
                    ${g.hasNewTwUnit ? '<span class="tag tag-owned">含国际服新角色</span>' : ''}
                  </div>
                  <div class="schedule-card-title">${escHtml(trLocalPlain(g.displayName || g.name))}</div>
                  <div class="schedule-card-time">日服原期：${escHtml(g.jpFromDate || '--')} ～ ${escHtml(g.jpToDate || '--')}</div>
                  ${pickupHtml ? `<div class="dual-unit-tags" style="margin-top:6px;">${pickupHtml}</div>` : ''}
                  <div class="schedule-card-foot" style="margin-top:8px;">
                    <span>${escHtml(g.typeLabel || '限定卡池')}</span>
                    <button type="button" class="cmp-mini-btn dual-add-plan-btn" data-picked="${picked}"
                      data-plan-id="${escHtml(planId)}"
                      data-plan-name="${escHtml(trLocalPlain(g.displayName || g.name))}"
                      data-plan-date="${escHtml(g.estTwDate || '')}">
                      ${picked ? '已设目标' : '设为攒石目标'}
                    </button>
                  </div>
                </div>
              </div>`;
            }).join('')}</div>`)
        : (events.length === 0
          ? '<div class="empty-state">暂无可对照的先行活动。</div>'
          : `<div class="schedule-card-grid">${events.slice(0, 80).map((e) => {
              const cdText = e.daysUntilEstTw != null
                ? (e.daysUntilEstTw > 0 ? `约 ${e.daysUntilEstTw} 天后` : '窗口已到 / 近期')
                : '日期待定';
              return `<div class="schedule-card">
                ${e.bannerUrl ? `<div class="schedule-banner" data-icon-url="${escHtml(e.bannerUrl)}" data-icon-region="jp"><img alt="" hidden></div>` : ''}
                <div class="schedule-card-body">
                  <div class="schedule-card-tags">
                    <span class="tag tag-ssr">预计 ${escHtml(e.estTwDate || '--')}</span>
                    <span class="tag">${escHtml(cdText)}</span>
                    <span class="tag">${escHtml(e.typeLabel || '活动')}</span>
                    ${e.isRerun ? '<span class="tag tag-rerun">复刻</span>' : ''}
                    ${e.rewardGems > 0 ? `<span class="tag tag-owned">+${fmt(e.rewardGems)} 石${e.rewardEstimated ? '(估)' : ''}</span>` : ''}
                  </div>
                  <div class="schedule-card-title">${escHtml(trLocalPlain(e.displayName || e.name))}</div>
                  <div class="schedule-card-time">日服原期：${escHtml(e.jpFromDate || '--')} ～ ${escHtml(e.jpToDate || '--')}</div>
                </div>
              </div>`;
            }).join('')}</div>`)}
    `;
  } else if (dualCompareSubTab === 'boxDiff') {
    const bs = sum.boxStats || {};
    const list = (cmp.bothUnits || []).filter((u) => {
      if (dualBoxFilter !== 'all' && u.ownershipDiff !== dualBoxFilter) return false;
      if (dualSearchQuery && !matchKeyword(`${u.name} ${u.jpName} ${u.twName}`, dualSearchQuery)) return false;
      return true;
    });
    const ownLabel = (u) => {
      if (u.ownershipDiff === 'both_owned') return '<span class="tag tag-owned">双服均有</span>';
      if (u.ownershipDiff === 'jp_only_owned') return '<span class="tag tag-ssr">仅日服持有</span>';
      if (u.ownershipDiff === 'tw_only_owned') return '<span class="tag" style="background:rgba(37,99,235,.14);color:var(--accent);">仅国际服持有</span>';
      if (u.ownershipDiff === 'neither_owned') return '<span class="tag">双服均无</span>';
      return '<span class="tag">库存未知</span>';
    };
    bodyHtml = `
      <div class="dual-box-summary">
        <span>双服均有：<strong>${fmt(bs.bothOwned || 0)}</strong></span>
        <span>仅日服有：<strong>${fmt(bs.jpOnlyOwned || 0)}</strong></span>
        <span>仅国际服有：<strong>${fmt(bs.twOnlyOwned || 0)}</strong></span>
        <span>双服均无：<strong>${fmt(bs.neitherOwned || 0)}</strong></span>
      </div>
      ${list.length === 0
        ? '<div class="empty-state">暂无符合条件的双服对照单位（需先同步日服与国际服两份快照）。</div>'
        : `<div class="dual-unit-grid">${list.slice(0, 120).map((u) => `
          <div class="dual-unit-card">
            <div class="dual-unit-head">
              <div class="unit-thumb" data-icon-url="${escHtml(u.iconUrl)}" data-icon-region="${escHtml(u.iconRegion || 'tw')}">
                <img alt="" hidden><span class="thumb-fb">${u.kind === 'summon' ? '神' : '魂'}</span>
              </div>
              <div class="dual-unit-meta">
                <div class="dual-unit-title">${escHtml(trLocalPlain(u.name))}</div>
                <div class="dual-unit-tags">
                  <span class="tag ${u.rarity >= 4 ? 'tag-ssr' : ''}">${escHtml(u.rarityLabel || (u.rarity >= 4 ? 'SSR' : 'SR'))}</span>
                  <span class="tag">${u.kind === 'summon' ? '神器' : '魂友'}</span>
                  ${u.attrLabel ? `<span class="tag">${escHtml(u.attrLabel)}</span>` : ''}
                  ${ownLabel(u)}
                </div>
              </div>
            </div>
            <div class="dual-unit-foot">
              <span class="dual-unit-est">日服 ${u.jpOwned === true ? `已持有${u.jpLevel ? ` Lv.${u.jpLevel}` : ''}` : u.jpOwned === false ? '未持有' : '未知'} · 国际服 ${u.twOwned === true ? `已持有${u.twLevel ? ` Lv.${u.twLevel}` : ''}` : u.twOwned === false ? '未持有' : '未知'}</span>
            </div>
          </div>`).join('')}</div>`}
    `;
  } else {
    const isJpTarget = dualCompareData.targetRegion === 'jp';
    const planSourceEvents = isJpTarget ? (cmp.jpFutureEvents || []) : (cmp.futureEvents || []);
    const plan = computeClientGemPlan(acc, planSourceEvents);
    const defaultDate = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
    const defaultRewardDate = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
    const horizonOpts = [
      { days: 30, label: '未来 30 天' },
      { days: 60, label: '未来 60 天' },
      { days: 90, label: '未来 90 天' },
      { days: 180, label: '未来 180 天' },
      { days: 365, label: '未来 365 天' },
      { days: 0, label: '全部未来视' },
    ];
    const formatBreakdownTip = (ev) => {
      const b = ev.rewardBreakdown;
      if (!b || ev.rewardEstimated) return '按活动类型默认估算，可直接修改数值';
      const parts = [];
      if (b.questClear) parts.push(`关卡首通 ${b.questClear}`);
      if (b.questAchieve) parts.push(`满星成就 ${b.questAchieve}`);
      if (b.raidClear) parts.push(`RAID首通 ${b.raidClear}`);
      if (b.story) parts.push(`活动剧情 ${b.story}`);
      return parts.length ? `日服实测拆解：${parts.join(' + ')}` : '日服数据实测';
    };

    bodyHtml = `
      <div class="section-card dual-plan-box">
        <div class="dual-plan-head">
          <div>
            <h3 style="margin:0 0 4px;">未来新增神绊石规划器（账号 ${currentSlot} · ${isJpTarget ? '日服' : '国际服'}）</h3>
            <div class="dual-unit-est">${isJpTarget ? '按日服当前与即将开放的活动排期统计（不混入国际服未来视活动），默认不计入已有剧情矿与旧任务' : '按国际服预计实装的日服未来视活动 + 固定日常 + 自定义福利统计（默认不计入已有剧情矿与旧任务）'}</div>
          </div>
          <div class="dual-pool-stack">
            <div class="dual-pool-total">
              <span>${plan.horizonDays > 0 ? `未来 ${plan.horizonDays} 天新增` : `未来视全部新增 (${plan.effectiveHorizonDays}天)`}</span>
              <strong>+${fmt(plan.horizonFutureTotal)} 石</strong>
              <em>≈ ${Math.floor(plan.horizonFutureTotal / plan.gemsPerPull)} 抽</em>
            </div>
            <div class="dual-pool-sub">
              活动 +${fmt(plan.horizonEventGems)}（${plan.horizonEventCount}场） · 日常固定 +${fmt(plan.horizonDailyGems)} · 额外奖励 +${fmt(plan.horizonCustomGems)}${plan.startingLiquid > 0 ? ` · 含当前持有共 ${fmt(plan.horizonGrandTotal)} 石` : ''}
            </div>
          </div>
        </div>

        <div class="dual-horizon-bar">
          <span>统计窗口：</span>
          ${horizonOpts.map((o) => `<button type="button" class="preset-chip" data-plan-horizon="${o.days}" data-active="${plan.horizonDays === o.days}">${o.label}</button>`).join('')}
        </div>

        <div class="dual-plan-controls">
          <label class="dual-chk"><input type="checkbox" id="plan-inc-current" ${gemPlanPrefs.includeCurrentFreeGem ? 'checked' : ''}> 叠加当前已有免费石（+${fmt(plan.freeGem)} 石）</label>
          <label class="dual-chk"><input type="checkbox" id="plan-inc-paid" ${gemPlanPrefs.includePaidGem ? 'checked' : ''}> 叠加当前付费神绊石（+${fmt(plan.paidGem)} 石）</label>
        </div>

        <div class="dual-plan-inputs">
          <label>
            <span>日均固定新增（石/天，仅日常/登录）</span>
            <input id="plan-daily-fixed" type="number" min="0" max="50000" value="${plan.dailyFixedIncome}">
          </label>
          <label>
            <span>每抽消耗（石/抽）</span>
            <input id="plan-gems-per-pull" type="number" min="1" max="10000" value="${plan.gemsPerPull}">
          </label>
          <label>
            <span>新增目标默认抽数</span>
            <input id="plan-default-pulls" type="number" min="1" max="1000" value="${gemPlanPrefs.defaultPulls}">
          </label>
        </div>
      </div>

      <div class="dual-income-grid">
        <div class="dual-income-panel">
          <div class="dual-income-panel-head">
            <h4>${isJpTarget ? '日服进行中/即将开放活动石头' : '国际服未来新增活动石头'}（已选 ${plan.enabledEventCount}/${plan.eventItems.length} 场 · 窗口内 +${fmt(plan.horizonEventGems)} 石）</h4>
            <div class="dual-income-ops">
              <button type="button" class="cmp-mini-btn" id="btn-plan-ev-all">全选</button>
              <button type="button" class="cmp-mini-btn" id="btn-plan-ev-none">全不选</button>
              <button type="button" class="cmp-mini-btn" id="btn-plan-ev-reset">重置数值</button>
            </div>
          </div>
          ${plan.eventItems.length === 0
            ? `<div class="empty-state" style="padding:18px 8px;">${isJpTarget ? '日服暂无未结束或即将开放的排期活动（可在右侧手动添加自定义未来奖励）。' : '暂无日服未来视先行活动，请先点击上方「一键同步双服」。'}</div>`
            : `<div class="dual-event-income-list">${plan.eventItems.map((ev) => `
              <div class="dual-event-income-row ${ev.enabled ? '' : 'is-unchecked'}" title="${escHtml(formatBreakdownTip(ev))}">
                <label class="dual-event-income-main">
                  <input type="checkbox" data-ev-toggle="${escHtml(ev.key)}" ${ev.enabled ? 'checked' : ''}>
                  <div class="dual-event-income-info">
                    <div class="dual-event-income-name">${escHtml(ev.name)}</div>
                    <div class="dual-event-income-sub">
                      <span>${escHtml(ev.estDate || '日期待定')}${ev.rawDays != null ? (ev.rawDays > 0 ? `（${ev.rawDays}天后）` : '（近期）') : ''}</span>
                      <span class="tag">${escHtml(ev.typeLabel)}</span>
                      ${ev.isRerun ? '<span class="tag tag-rerun">复刻</span>' : ''}
                      <span class="tag ${ev.rewardEstimated ? '' : 'tag-owned'}">${ev.rewardEstimated ? '类型估算' : '日服实测'}</span>
                    </div>
                  </div>
                </label>
                <label class="dual-event-income-gems">
                  +<input type="number" min="0" max="100000" step="50" value="${ev.gems}" data-ev-gems="${escHtml(ev.key)}"> 石
                </label>
              </div>`).join('')}</div>`}
        </div>

        <div class="dual-income-panel">
          <div class="dual-income-panel-head">
            <h4>自定义未来奖励（维护补偿 / 周年福利 / 签到 / 新主线 · +${fmt(plan.horizonCustomGems)} 石）</h4>
          </div>
          <form class="dual-custom-reward-form" id="dual-custom-reward-form">
            <input id="plan-rw-name" type="text" placeholder="如：周年庆登录 / 维护补偿 / 新主线" required>
            <input id="plan-rw-date" type="date" value="${defaultRewardDate}" required>
            <input id="plan-rw-gems" type="number" min="0" max="500000" step="50" value="1500" title="预计获得石头数" required>
            <button type="submit" class="cmp-mini-btn">+ 添加</button>
          </form>
          ${plan.customItems.length === 0
            ? '<div class="empty-state" style="padding:18px 8px;">尚未添加自定义未来奖励。可手动录入维护补偿、周年/节日福利、新主线章节或月卡石头。</div>'
            : `<div class="dual-event-income-list">${plan.customItems.map((rw) => `
              <div class="dual-event-income-row ${rw.active ? '' : 'is-unchecked'}">
                <div class="dual-event-income-info">
                  <div class="dual-event-income-name">${escHtml(rw.name)}</div>
                  <div class="dual-event-income-sub">
                    <span>${rw.isExpired ? `历史日期 ${escHtml(rw.date)}（${Math.abs(rw.rawDays)}天前）` : `预计 ${escHtml(rw.date || '今天')}${rw.daysUntil > 0 ? `（约 ${rw.daysUntil} 天后）` : '（今天）'}`}</span>
                    ${rw.isExpired ? `<label class="dual-chk" style="font-size:11px;"><input type="checkbox" data-rw-expired="${escHtml(rw.id)}" ${rw.allowExpired ? 'checked' : ''}> ${rw.allowExpired ? '待补领（已计入）' : '已过期（未计入）'}</label>` : ''}
                  </div>
                </div>
                <div class="dual-event-income-gems">
                  +<input type="number" min="0" max="500000" step="50" value="${rw.gems}" data-rw-gems="${escHtml(rw.id)}"> 石
                  <button type="button" class="cmp-mini-btn" data-rw-remove="${escHtml(rw.id)}">删</button>
                </div>
              </div>`).join('')}</div>`}
        </div>
      </div>

      <div class="section-card dual-plan-box">
        <h4 style="margin:0 0 8px;">抽卡目标规划（按目标日精准累计未来新增石头）</h4>
        <form class="dual-add-form" id="dual-plan-add-form">
          <input id="plan-new-name" type="text" placeholder="自定义目标卡池或角色名（也可从「未来视」页一键加入）" required>
          <input id="plan-new-date" type="date" value="${defaultDate}" required>
          <input id="plan-new-pulls" type="number" min="1" max="1000" value="${gemPlanPrefs.defaultPulls}" title="预算抽数">
          <button type="submit" class="btn-primary">+ 添加目标</button>
        </form>
      </div>

      ${plan.rows.length === 0
        ? '<div class="empty-state">尚未添加任何抽卡目标。可去「未来视单位」或「未来卡池」点「+ 攒石目标」，或在上方手动添加。</div>'
        : `<div class="dual-plan-list">${plan.rows.map((r) => {
            const statusBadge =
              r.status === 'safe'
                ? '<span class="tag tag-owned">未来新增足够</span>'
                : `<span class="tag tag-paid">缺口 ${fmt(r.deficit)} 石（约 ${r.deficitPulls} 抽）</span>`;
            return `<div class="dual-plan-row" data-plan-row="${escHtml(r.id)}">
              <div class="dual-plan-row-top">
                <div>
                  <strong>${escHtml(r.name)}</strong>
                  <span class="dual-unit-est" style="margin-left:8px;">目标日：${escHtml(r.targetDate || '--')}（距今 ${r.daysUntil} 天）</span>
                </div>
                <div class="dual-plan-row-ops">
                  ${statusBadge}
                  <label class="dual-inline-pulls">预算 <input type="number" min="1" max="1000" value="${r.targetPulls}" data-edit-pulls="${escHtml(r.id)}"> 抽</label>
                  <button type="button" class="cmp-mini-btn" data-remove-plan="${escHtml(r.id)}">移除</button>
                </div>
              </div>
              <div class="dual-progress-track"><div class="dual-progress-fill is-${r.status}" style="width:${r.coveragePct}%"></div></div>
              <div class="dual-plan-row-stats">
                <span>未来活动新增：<strong>+${fmt(r.eventEarned)} 石</strong>（${r.eventCount} 场）</span>
                <span>日常与额外奖励：<strong>+${fmt(r.dailyEarned + r.customEarned)} 石</strong>（${r.deltaDays} 天）</span>
                <span>届时预计可用：<strong>${fmt(r.projected)} 石</strong>（≈ ${r.projectedPulls} 抽）</span>
                <span>目标预算：<strong>${fmt(r.costGems)} 石</strong></span>
                <span>抽后结余：<strong>${fmt(r.remainingAfter)} 石</strong></span>
              </div>
            </div>`;
          }).join('')}</div>`}
    `;
  }

  content.innerHTML = headerHtml + bodyHtml;
  observeLazyIcons(content);

  // Bind dual-compare interactions
  const syncBtn = $('btn-dual-sync');
  if (syncBtn) {
    syncBtn.addEventListener('click', async () => {
      if (dualSyncing) return;
      dualSyncing = true;
      renderDualCompareSection();
      try {
        const syncRes = await window.wikiApi.syncDualSnapshots(currentSlot);
        await ensureDualCompareLoaded(true);
        if (syncRes && syncRes.errors && syncRes.errors.length) {
          $('wiki-status').textContent = `双服同步部分完成（${syncRes.errors.join('；')}）`;
        } else if (syncRes && syncRes.syncedRegions && syncRes.syncedRegions.length) {
          const labels = syncRes.syncedRegions.map((x) => `${x.region === 'jp' ? '日服' : '国际服'}(号${x.slotId})`).join(' + ');
          $('wiki-status').textContent = `已同步双服快照：${labels}`;
        }
      } finally {
        dualSyncing = false;
        if (currentSection === 'dualCompare') renderDualCompareSection();
      }
    });
  }

  const lagInput = $('dual-lag-days');
  if (lagInput) {
    lagInput.addEventListener('change', async () => {
      const val = Math.max(0, Math.min(1095, Math.floor(Number(lagInput.value) || 0)));
      dualOverrideLagDays = val;
      await ensureDualCompareLoaded(true);
      if (currentSection === 'dualCompare') renderDualCompareSection();
    });
  }

  for (const btn of content.querySelectorAll('[data-dual-tab]')) {
    btn.addEventListener('click', () => {
      dualCompareSubTab = btn.dataset.dualTab;
      renderDualCompareSection();
    });
  }
  for (const btn of content.querySelectorAll('[data-dual-sch]')) {
    btn.addEventListener('click', () => {
      dualScheduleKind = btn.dataset.dualSch;
      renderDualCompareSection();
    });
  }

  const sInput = $('dual-search');
  if (sInput) {
    sInput.addEventListener('input', () => {
      dualSearchQuery = sInput.value || '';
      renderDualCompareSection();
      const again = $('dual-search');
      if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
    });
  }
  if ($('dual-unit-kind')) $('dual-unit-kind').addEventListener('change', (e) => { dualUnitKindFilter = e.target.value; renderDualCompareSection(); });
  if ($('dual-unit-attr')) $('dual-unit-attr').addEventListener('change', (e) => { dualUnitAttrFilter = Number(e.target.value) || 0; renderDualCompareSection(); });
  if ($('dual-unit-rarity')) $('dual-unit-rarity').addEventListener('change', (e) => { dualUnitRarityFilter = Number(e.target.value) || 0; renderDualCompareSection(); });
  if ($('dual-box-filter')) $('dual-box-filter').addEventListener('change', (e) => { dualBoxFilter = e.target.value; renderDualCompareSection(); });

  for (const btn of content.querySelectorAll('.dual-add-plan-btn')) {
    btn.addEventListener('click', () => {
      const id = btn.dataset.planId;
      const name = btn.dataset.planName;
      const date = btn.dataset.planDate || new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
      addTargetToGemPlan({ id, name, targetDate: date, targetPulls: gemPlanPrefs.defaultPulls });
      $('wiki-status').textContent = `已将「${name}」加入攒石规划器`;
      renderDualCompareSection();
    });
  }

  // Gem planner listeners
  for (const btn of content.querySelectorAll('[data-plan-horizon]')) {
    btn.addEventListener('click', () => {
      gemPlanPrefs.horizonDays = Math.max(0, Math.round(Number(btn.dataset.planHorizon) || 0));
      saveGemPlanPrefs(gemPlanPrefs);
      renderDualCompareSection();
    });
  }
  if ($('plan-inc-current')) $('plan-inc-current').addEventListener('change', (e) => { gemPlanPrefs.includeCurrentFreeGem = e.target.checked; saveGemPlanPrefs(gemPlanPrefs); renderDualCompareSection(); });
  if ($('plan-inc-paid')) $('plan-inc-paid').addEventListener('change', (e) => { gemPlanPrefs.includePaidGem = e.target.checked; saveGemPlanPrefs(gemPlanPrefs); renderDualCompareSection(); });
  if ($('plan-daily-fixed')) $('plan-daily-fixed').addEventListener('change', (e) => { gemPlanPrefs.dailyFixedIncome = Math.max(0, Math.round(Number(e.target.value) || 0)); saveGemPlanPrefs(gemPlanPrefs); renderDualCompareSection(); });
  if ($('plan-gems-per-pull')) $('plan-gems-per-pull').addEventListener('change', (e) => { gemPlanPrefs.gemsPerPull = Math.max(1, Math.round(Number(e.target.value) || 300)); saveGemPlanPrefs(gemPlanPrefs); renderDualCompareSection(); });
  if ($('plan-default-pulls')) $('plan-default-pulls').addEventListener('change', (e) => { gemPlanPrefs.defaultPulls = Math.max(1, Math.round(Number(e.target.value) || 200)); saveGemPlanPrefs(gemPlanPrefs); renderDualCompareSection(); });

  for (const chk of content.querySelectorAll('[data-ev-toggle]')) {
    chk.addEventListener('change', () => {
      const k = chk.dataset.evToggle;
      if (!gemPlanPrefs.eventOverrides) gemPlanPrefs.eventOverrides = {};
      gemPlanPrefs.eventOverrides[k] = { ...(gemPlanPrefs.eventOverrides[k] || {}), enabled: chk.checked };
      saveGemPlanPrefs(gemPlanPrefs);
      renderDualCompareSection();
    });
  }
  for (const inp of content.querySelectorAll('[data-ev-gems]')) {
    inp.addEventListener('change', () => {
      const k = inp.dataset.evGems;
      if (!gemPlanPrefs.eventOverrides) gemPlanPrefs.eventOverrides = {};
      gemPlanPrefs.eventOverrides[k] = { ...(gemPlanPrefs.eventOverrides[k] || {}), gems: Math.max(0, Math.round(Number(inp.value) || 0)) };
      saveGemPlanPrefs(gemPlanPrefs);
      renderDualCompareSection();
    });
  }
  const activePlanSourceEvents = dualCompareData.targetRegion === 'jp' ? (cmp.jpFutureEvents || []) : (cmp.futureEvents || []);
  if ($('btn-plan-ev-all')) {
    $('btn-plan-ev-all').addEventListener('click', () => {
      if (!gemPlanPrefs.eventOverrides) gemPlanPrefs.eventOverrides = {};
      for (const e of activePlanSourceEvents) {
        const k = String(e.eventId);
        gemPlanPrefs.eventOverrides[k] = { ...(gemPlanPrefs.eventOverrides[k] || {}), enabled: true };
      }
      saveGemPlanPrefs(gemPlanPrefs);
      renderDualCompareSection();
    });
  }
  if ($('btn-plan-ev-none')) {
    $('btn-plan-ev-none').addEventListener('click', () => {
      if (!gemPlanPrefs.eventOverrides) gemPlanPrefs.eventOverrides = {};
      for (const e of activePlanSourceEvents) {
        const k = String(e.eventId);
        gemPlanPrefs.eventOverrides[k] = { ...(gemPlanPrefs.eventOverrides[k] || {}), enabled: false };
      }
      saveGemPlanPrefs(gemPlanPrefs);
      renderDualCompareSection();
    });
  }
  if ($('btn-plan-ev-reset')) {
    $('btn-plan-ev-reset').addEventListener('click', () => {
      gemPlanPrefs.eventOverrides = {};
      saveGemPlanPrefs(gemPlanPrefs);
      renderDualCompareSection();
    });
  }

  const rwForm = $('dual-custom-reward-form');
  if (rwForm) {
    rwForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = ($('plan-rw-name').value || '').trim();
      const date = $('plan-rw-date').value || '';
      const gems = Math.max(0, Math.round(Number($('plan-rw-gems').value) || 0));
      if (!name) return;
      if (!Array.isArray(gemPlanPrefs.customRewards)) gemPlanPrefs.customRewards = [];
      gemPlanPrefs.customRewards.push({ id: `rw_${Date.now()}`, name, date, gems });
      saveGemPlanPrefs(gemPlanPrefs);
      renderDualCompareSection();
    });
  }
  for (const inp of content.querySelectorAll('[data-rw-gems]')) {
    inp.addEventListener('change', () => {
      const id = inp.dataset.rwGems;
      const rw = (gemPlanPrefs.customRewards || []).find((x) => x.id === id);
      if (rw) {
        rw.gems = Math.max(0, Math.round(Number(inp.value) || 0));
        saveGemPlanPrefs(gemPlanPrefs);
        renderDualCompareSection();
      }
    });
  }
  for (const chk of content.querySelectorAll('[data-rw-expired]')) {
    chk.addEventListener('change', () => {
      const id = chk.dataset.rwExpired;
      const rw = (gemPlanPrefs.customRewards || []).find((x) => x.id === id);
      if (rw) {
        rw.allowExpired = chk.checked;
        saveGemPlanPrefs(gemPlanPrefs);
        renderDualCompareSection();
      }
    });
  }
  for (const btn of content.querySelectorAll('[data-rw-remove]')) {
    btn.addEventListener('click', () => {
      const id = btn.dataset.rwRemove;
      gemPlanPrefs.customRewards = (gemPlanPrefs.customRewards || []).filter((x) => x.id !== id);
      saveGemPlanPrefs(gemPlanPrefs);
      renderDualCompareSection();
    });
  }

  const addForm = $('dual-plan-add-form');
  if (addForm) {
    addForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = ($('plan-new-name').value || '').trim();
      const targetDate = $('plan-new-date').value || '';
      const targetPulls = Math.max(1, Math.round(Number($('plan-new-pulls').value) || gemPlanPrefs.defaultPulls));
      if (!name) return;
      addTargetToGemPlan({ id: `custom_${Date.now()}`, name, targetDate, targetPulls });
      renderDualCompareSection();
    });
  }
  for (const inp of content.querySelectorAll('[data-edit-pulls]')) {
    inp.addEventListener('change', () => {
      const id = inp.dataset.editPulls;
      const t = gemPlanPrefs.targets.find((x) => x.id === id);
      if (t) {
        t.targetPulls = Math.max(1, Math.round(Number(inp.value) || 200));
        saveGemPlanPrefs(gemPlanPrefs);
        renderDualCompareSection();
      }
    });
  }
  for (const btn of content.querySelectorAll('[data-remove-plan]')) {
    btn.addEventListener('click', () => {
      const id = btn.dataset.removePlan;
      gemPlanPrefs.targets = gemPlanPrefs.targets.filter((x) => x.id !== id);
      saveGemPlanPrefs(gemPlanPrefs);
      renderDualCompareSection();
    });
  }
}

async function ensureLedgerGachaLoaded(force = false) {
  if (!force && ledgerGachaData && ledgerGachaLoadedSlot === currentSlot) return ledgerGachaData;
  const reqSlot = currentSlot;
  const reqLoadSeq = wikiLoadSeq;
  const seq = ++ledgerGachaSeq;
  const res = await window.wikiApi.getLedgerAndGacha(reqSlot);
  if (seq !== ledgerGachaSeq || reqLoadSeq !== wikiLoadSeq || reqSlot !== currentSlot) {
    return null;
  }
  if (res && res.ok && Number(res.slotId) === currentSlot) {
    ledgerGachaData = res;
    ledgerGachaLoadedSlot = currentSlot;
    const navCnt = $('nav-cnt-ledgerGacha');
    if (navCnt && res.gacha) {
      navCnt.textContent = res.gacha.totalDraws > 0 ? `${res.gacha.totalDraws}抽` : '记录';
    }
  }
  return ledgerGachaData;
}

function renderLedgerGachaSection() {
  const content = $('wiki-content');
  if (!ledgerGachaData || ledgerGachaLoadedSlot !== currentSlot) {
    content.innerHTML = '<div class="empty-state">正在读取本地资源账本与抽卡统计…</div>';
    void ensureLedgerGachaLoaded(false).then(() => {
      if (currentSection === 'ledgerGacha') renderLedgerGachaSection();
    });
    return;
  }

  const g = ledgerGachaData.gacha || {};
  const l = ledgerGachaData.ledger || {};
  const today = l.today || {};
  const caps = l.caps || {};
  const regionText = ledgerGachaData.region === 'jp' ? '日服' : '国际服';

  const headerHtml = `
    <div class="dual-hero-card">
      <div class="dual-hero-top">
        <div>
          <h2 class="dual-hero-title">资源账本 & 本地抽卡记录（账号 ${currentSlot} · ${regionText}）</h2>
          <div class="dual-unit-est">${escHtml(g.coverageNote || '')}</div>
        </div>
        <div class="dual-hero-actions">
          <button type="button" class="btn-ghost" id="btn-ledger-refresh">刷新记录</button>
          <button type="button" class="btn-primary" id="btn-gacha-export-csv" ${(g.totalRecords || 0) === 0 ? 'disabled' : ''}>导出抽卡 CSV</button>
        </div>
      </div>
      <div class="schedule-kpi-grid" style="margin-top:10px;margin-bottom:0;">
        <div class="schedule-kpi"><span class="kpi-label">累计记录抽数（免费）</span><strong>${fmt(g.totalDraws || 0)} (${fmt(g.freeDraws || 0)})</strong></div>
        <div class="schedule-kpi"><span class="kpi-label">SSR 数量 / 综合出率</span><strong>${fmt(g.totalSsr || 0)} / ${g.ssrRatePct || 0}%</strong></div>
        <div class="schedule-kpi"><span class="kpi-label">累计消耗神绊石</span><strong>${fmt(g.totalGemsSpent || 0)}</strong></div>
        <div class="schedule-kpi"><span class="kpi-label">今日消耗（AP药/RP药/券）</span><strong>${today.apPotions || 0} / ${today.bpPotions || 0} / ${today.skipTickets || 0}</strong></div>
      </div>
    </div>

    <div class="schedule-subbar" style="margin-top:12px;">
      <div class="schedule-tabs">
        <button type="button" class="portrait-tab-btn" data-lg-tab="gacha" data-active="${ledgerGachaSubTab === 'gacha'}">抽卡记录统计 (${g.totalRecords || 0})</button>
        <button type="button" class="portrait-tab-btn" data-lg-tab="ledger" data-active="${ledgerGachaSubTab === 'ledger'}">每日配额与资源账本</button>
      </div>
    </div>
  `;

  let bodyHtml = '';
  if (ledgerGachaSubTab === 'gacha') {
    const todayIso = new Date().toISOString().slice(0, 10);
    const pools = Array.isArray(g.pools) ? g.pools : [];
    const recent = Array.isArray(g.recentRecords) ? g.recentRecords : [];
    bodyHtml = `
      <div class="section-card">
        <h3 style="margin:0 0 8px;">手动补录抽卡记录</h3>
        <form class="gacha-manual-form" id="form-manual-gacha">
          <input id="mg-name" type="text" placeholder="卡池名称（如：周年限定池）" required>
          <input id="mg-date" type="date" value="${todayIso}" required>
          <input id="mg-draws" type="number" min="1" max="1000" value="10" title="抽数" placeholder="抽数">
          <input id="mg-gems" type="number" min="0" max="999999" value="3000" title="耗石" placeholder="消耗石">
          <input id="mg-ssr" type="number" min="0" max="100" value="0" title="SSR数量" placeholder="SSR数">
          <button type="submit" class="btn-primary">+ 记一笔</button>
        </form>
      </div>

      ${pools.length > 0 ? `
        <div class="section-card">
          <h3 style="margin:0 0 10px;">分卡池统计汇总</h3>
          <table class="data-table">
            <thead><tr><th>卡池名称</th><th>抽数（免费）</th><th>消耗神绊石</th><th>SSR / 出率</th><th>SSR 出货记录</th></tr></thead>
            <tbody>${pools.map((p) => `<tr>
              <td><strong>${escHtml(trLocalPlain(p.gachaName))}</strong></td>
              <td>${fmt(p.draws)}（${fmt(p.freeDraws)}）</td>
              <td>${fmt(p.gemsSpent)}</td>
              <td><strong>${p.ssrCount}</strong>（${p.ssrRatePct}%）</td>
              <td style="font-size:11.5px;color:var(--ink-sub);">${p.ssrItems && p.ssrItems.length ? p.ssrItems.slice(0, 5).map((x) => `${escHtml(trLocalPlain(x.name))}${x.isNew ? '(NEW)' : ''}`).join('、') : '--'}</td>
            </tr>`).join('')}</tbody>
          </table>
        </div>` : ''}

      <div class="section-card">
        <h3 style="margin:0 0 10px;">最近抽卡明细</h3>
        ${recent.length === 0
          ? '<div class="empty-state" style="padding:16px;">暂无抽卡记录。在游戏内抽卡或使用每日免费抽时将自动记录，也可通过上方表单手动补录。</div>'
          : `<table class="data-table">
              <thead><tr><th>日期</th><th>卡池</th><th>抽数</th><th>耗石</th><th>SSR / SR</th><th>来源</th><th></th></tr></thead>
              <tbody>${recent.map((r) => `<tr>
                <td>${escHtml(r.date || '--')}</td>
                <td><strong>${escHtml(trLocalPlain(r.gachaName))}</strong></td>
                <td>${fmt(r.drawCount)}</td>
                <td>${r.isFree ? '<span class="tag tag-owned">免费</span>' : fmt(r.costGems)}</td>
                <td>${r.ssrCount > 0 ? `<span class="tag tag-ssr">SSR ×${r.ssrCount}</span>` : '0'} / ${r.srCount || 0}</td>
                <td><span class="tag">${r.source === 'manual' ? '手动' : '自动'}</span></td>
                <td><button type="button" class="cmp-mini-btn" data-del-gacha="${escHtml(r.id)}">删除</button></td>
              </tr>`).join('')}</tbody>
            </table>`}
      </div>
    `;
  } else {
    const quotaItems = [
      { label: 'AP 体力药', used: today.apPotions || 0, cap: caps.apPotions || 0, unit: '瓶' },
      { label: 'RP 救援药', used: today.bpPotions || 0, cap: caps.bpPotions || 0, unit: '瓶' },
      { label: '扫荡券', used: today.skipTickets || 0, cap: caps.skipTickets || 0, unit: '张' },
      { label: '金币消耗', used: today.gold || 0, cap: caps.gold || 0, unit: '' },
    ];
    const events = Array.isArray(today.events) ? today.events : [];
    const recentDays = Array.isArray(l.recentDays) ? l.recentDays : [];
    const balChanges = Array.isArray(l.balanceChanges) ? l.balanceChanges : [];
    const fmtDelta = (d) => {
      const names = { freeGem: '免费石', paidGem: '付费石', gold: '金币', apPotions: 'AP药', bpPotions: 'RP药', skipTickets: '扫荡券' };
      return Object.entries(d || {})
        .map(([k, v]) => `${names[k] || k} <strong style="color:${v > 0 ? '#0f8a5f' : '#dc2626'}">${v > 0 ? '+' : ''}${fmt(v)}</strong>`)
        .join(' · ');
    };
    bodyHtml = `
      <div class="section-card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <h3 style="margin:0;">今日全局消耗红线（${escHtml(l.resetDate || '--')}）</h3>
          <span class="dual-unit-est">${escHtml(l.resetRule || '')} · 可在主窗口「设置 → 守护与诊断」调整每日上限</span>
        </div>
        <div class="dual-unit-grid">
          ${quotaItems.map((q) => {
            const pct = q.cap > 0 ? Math.min(100, Math.round((q.used / q.cap) * 100)) : 0;
            const statusCls = q.cap > 0 && q.used >= q.cap ? 'is-short' : q.cap > 0 && pct >= 70 ? 'is-safe_with_mining' : 'is-safe';
            return `<div class="dual-unit-card">
              <div style="display:flex;justify-content:space-between;font-size:12.5px;">
                <span>${q.label}</span>
                <strong>${fmt(q.used)}${q.cap > 0 ? ` / ${fmt(q.cap)}` : '（未设上限）'} ${q.unit}</strong>
              </div>
              ${q.cap > 0 ? `<div class="dual-progress-track"><div class="dual-progress-fill ${statusCls}" style="width:${pct}%"></div></div>` : ''}
            </div>`;
          }).join('')}
        </div>
      </div>

      <div class="section-card">
        <h3 style="margin:0 0 10px;">近 14 日自动化消耗汇总</h3>
        ${recentDays.length === 0
          ? '<div class="empty-state" style="padding:14px;">暂无历史消耗记录</div>'
          : `<table class="data-table">
              <thead><tr><th>重置日</th><th>AP 药</th><th>RP 药</th><th>扫荡券</th><th>金币</th><th>操作笔数</th></tr></thead>
              <tbody>${recentDays.map((d) => `<tr>
                <td><strong>${escHtml(d.date)}</strong></td>
                <td>${fmt(d.apPotions)}</td>
                <td>${fmt(d.bpPotions)}</td>
                <td>${fmt(d.skipTickets)}</td>
                <td>${fmt(d.gold)}</td>
                <td>${fmt(d.eventCount)}</td>
              </tr>`).join('')}</tbody>
            </table>`}
      </div>

      <div class="section-card">
        <h3 style="margin:0 0 10px;">最近资产库存变动流水（含游戏内手动操作观测）</h3>
        ${balChanges.length === 0
          ? '<div class="empty-state" style="padding:14px;">暂未观测到库存变动（挂机或游玩时自动记录）</div>'
          : `<table class="data-table">
              <thead><tr><th>时间</th><th>资源变动明细</th><th>归因</th></tr></thead>
              <tbody>${balChanges.slice(0, 25).map((b) => `<tr>
                <td>${formatSnapTime(b.ts)}</td>
                <td>${fmtDelta(b.deltas)}</td>
                <td><span class="tag">库存观测变动</span></td>
              </tr>`).join('')}</tbody>
            </table>`}
      </div>
    `;
  }

  content.innerHTML = headerHtml + bodyHtml;

  if ($('btn-ledger-refresh')) {
    $('btn-ledger-refresh').addEventListener('click', async () => {
      await ensureLedgerGachaLoaded(true);
      if (currentSection === 'ledgerGacha') renderLedgerGachaSection();
    });
  }
  if ($('btn-gacha-export-csv')) {
    $('btn-gacha-export-csv').addEventListener('click', async () => {
      const res = await window.wikiApi.exportGachaCsv(currentSlot);
      if (res && res.ok) $('wiki-status').textContent = `已导出 ${res.count} 条抽卡记录至 ${res.filePath}`;
    });
  }
  for (const btn of content.querySelectorAll('[data-lg-tab]')) {
    btn.addEventListener('click', () => {
      ledgerGachaSubTab = btn.dataset.lgTab;
      renderLedgerGachaSection();
    });
  }
  const mForm = $('form-manual-gacha');
  if (mForm) {
    mForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const gachaName = ($('mg-name').value || '').trim();
      const date = $('mg-date').value || '';
      const drawCount = Math.max(1, Math.floor(Number($('mg-draws').value) || 1));
      const costGems = Math.max(0, Math.floor(Number($('mg-gems').value) || 0));
      const ssrCount = Math.max(0, Math.floor(Number($('mg-ssr').value) || 0));
      if (!gachaName) return;
      const res = await window.wikiApi.addManualGacha(currentSlot, {
        gachaName,
        date,
        drawCount,
        costGems,
        isFree: costGems === 0,
        ssrCount,
      });
      if (res && res.ok) {
        ledgerGachaData.gacha = res.gacha;
        $('wiki-status').textContent = `已补录「${gachaName}」${drawCount} 抽`;
        renderLedgerGachaSection();
      }
    });
  }
  for (const btn of content.querySelectorAll('[data-del-gacha]')) {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.delGacha;
      const res = await window.wikiApi.deleteGachaRecord(currentSlot, id);
      if (res && res.ok) {
        ledgerGachaData.gacha = res.gacha;
        renderLedgerGachaSection();
      }
    });
  }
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
      ? `<div class="empty-state" style="padding:14px;">${escHtml(emptyLabel)}</div>`
      : `<div class="card-grid">${list
          .map((u) => {
            const attrTag = u.attrCode ? `<span class="tag tag-attr-${Number(u.attrCode) || 0}">${escHtml(u.attr)}</span>` : '';
            const typeTag = u.statusTypeLabel ? `<span class="tag">${escHtml(u.statusTypeLabel)}</span>` : '';
            const dateTag = u.fromDate ? `<span class="tag">${escHtml(String(u.fromDate).slice(0, 10))}</span>` : `<span class="tag">#${escHtml(u.id)}</span>`;
            return `<div class="entry-card sch-unit-card" data-kind="${escHtml(u.kind)}" data-id="${escHtml(u.id)}">
              ${thumbHtml(u.iconPath, u.attr)}
              <div class="entry-info">
                <div class="entry-top">
                  <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
                    ${u.rarityLabel ? `<span class="tag ${u.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${escHtml(u.rarityLabel)}</span>` : ''}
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
      $('detail-body').innerHTML = `<div class="empty-state">渲染详情出错：${escHtml(err && err.message ? err.message : err)}</div>`;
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
    $('detail-body').innerHTML = `<div class="empty-state">${escHtml((res && res.error) || '请刷新后重试')}</div>`;
    return;
  }
  const detailObj = { ...res.detail, kind, id };
  detailCache.set(cacheKey, detailObj);
  currentDetail = detailObj;
  try {
    renderDetailPanel(currentDetail);
  } catch (err) {
    $('detail-body').innerHTML = `<div class="empty-state">渲染详情出错：${escHtml(err && err.message ? err.message : err)}</div>`;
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
  if (d.rarityLabel) tagParts.push(`<span class="tag ${d.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${escHtml(d.rarityLabel)}</span>`);
  if (d.attr) tagParts.push(`<span class="tag ${attrCode ? `tag-attr-${attrCode}` : ''}">${escHtml(d.attr)}属性</span>`);
  if (d.statusTypeLabel) tagParts.push(`<span class="tag">${escHtml(d.statusTypeLabel)}</span>`);
  if (d.weaponLabel) tagParts.push(`<span class="tag">${escHtml(d.weaponLabel)}</span>`);
  if (d.raceLabel) tagParts.push(`<span class="tag">${escHtml(d.raceLabel)}</span>`);
  tagParts.push(`<span class="tag ${d.owned ? 'tag-owned' : ''}">${d.owned ? '已持有' : '未持有'}</span>`);
  if (d.voiceActor) tagParts.push(`<span class="tag">CV：${escHtml(d.voiceActor)}</span>`);
  if (d.illustrator) tagParts.push(`<span class="tag">画师：${escHtml(d.illustrator)}</span>`);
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
  weaponRows.forEach((w, idx) => {
    const eqId = Number(w.equipmentId) || 0;
    const eqEntry = eqId > 0 ? (wikiData?.equipments || []).find((e) => Number(e.id) === eqId) : null;
    const isUnlocked = w.unlocked != null ? Boolean(w.unlocked) : (eqEntry ? Boolean(eqEntry.owned) : null);
    const name = trLocal(w.weaponName);
    const lock = isUnlocked == null ? '解锁未知' : isUnlocked ? '已解锁' : '未解锁';
    if (d.kind === 'equipment') {
      const unitName = trLocal(w.unitName || w.name || '');
      const unitBtn = w.kind && w.unitId
        ? `<button type="button" class="cmp-mini-btn wp-jump-btn" data-jump-kind="${escHtml(w.kind)}" data-jump-id="${escHtml(w.unitId)}">查看所属角色 →</button>`
        : '';
      blocks.push(
        `<div class="wp-detail-card">` +
          `<div class="wp-detail">${thumbHtml(w.weaponIcon,'武')}<span class="wp-detail-meta"><strong>${name}</strong> · ${lock}<br>专武碎片 ${escHtml(w.count ?? '?')} / 100${unitName ? ` · 所属：${unitName}` : ''}</span>${unitBtn}</div>` +
        `</div>`
      );
    } else {
      const actions = eqId > 0
        ? `<div class="wp-detail-actions">` +
            `<button type="button" class="cmp-mini-btn wp-toggle-btn" data-eq-id="${eqId}" data-wp-idx="${idx}" aria-expanded="false">查看武器详情 ▾</button>` +
            `<button type="button" class="cmp-mini-btn wp-jump-btn" data-jump-kind="equipment" data-jump-id="${eqId}" title="跳转到独立武器详情页">独立页 →</button>` +
          `</div>`
        : '';
      blocks.push(
        `<div class="wp-detail-card" data-eq-id="${eqId}" data-wp-idx="${idx}">` +
          `<div class="wp-detail${eqId > 0 ? ' is-clickable' : ''}" data-wp-toggle="${idx}">${thumbHtml(w.weaponIcon,'武')}<span class="wp-detail-meta"><strong>${name}</strong> · ${lock}<br>专武碎片 ${escHtml(w.count ?? '?')} / 100</span>${actions}</div>` +
          `<div class="wp-inline-body" id="wp-inline-body-${idx}" hidden></div>` +
        `</div>`
      );
    }
  });
  let portraitHtml = '';
  const portraits = Array.isArray(d.portraits) ? d.portraits.filter((p) => p && p.url) : [];
  if (portraits.length > 0) {
    const tabsHtml =
      portraits.length > 1
        ? `<div class="portrait-tabs">${portraits
            .map((p, idx) => `<button type="button" class="portrait-tab-btn" data-pidx="${idx}" data-active="${idx === 0}">${escHtml(p.label || `立绘 ${idx + 1}`)}</button>`)
            .join('')}</div>`
        : `<span class="tag">${escHtml(portraits[0].label || '角色立绘')}</span>`;
    portraitHtml = `
      <div class="portrait-card" id="detail-portrait-card">
        <div class="portrait-card-head">
          ${tabsHtml}
          <button type="button" class="cmp-mini-btn" id="btn-portrait-zoom">放大查看</button>
        </div>
        <div class="portrait-stage" id="detail-portrait-stage" title="点击放大查看完整立绘">
          <div class="portrait-loading" id="detail-portrait-loading">立绘加载中…</div>
          <img id="detail-portrait-img" alt="${escHtml(d.name || '')}" hidden>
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
        <div style="font-size:11.5px;color:var(--ink-muted);margin-bottom:6px;">${s.isOwnedStats ? `当前持有面板 (Lv.${fmt(s.level)})` : `满级参考面板 (Lv.${fmt(s.level)})`}</div>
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
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">${escHtml(sk.kind)}</span><span>${trLocal(sk.name)}</span></div><p>${trLocal(sk.description) || '（无详细文本）'}</p></div>`);
  }
  for (const pf of d.profiles || []) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">${escHtml(pf.title)}</span></div><p>${trLocal(pf.text)}</p></div>`);
  }
  if (Array.isArray(d.growthGaps) && d.growthGaps.length > 0) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">突破素材缺口</span></div>${d.growthGaps
      .map((g) => {
        const lack = Math.max(0, g.need - g.owned);
        const status = g.need === 0 ? `<span class="gap-ok">已满破 (余 ${fmt(g.owned)})</span>` : lack === 0 ? `<span class="gap-ok">已足够 (${fmt(g.owned)}/${fmt(g.need)})</span>` : `<span class="gap-miss">缺 ${fmt(lack)} (${fmt(g.owned)}/${fmt(g.need)})</span>`;
        return `<div class="gap-row"><span>${escHtml(g.label)}</span>${status}</div>`;
      })
      .join('')}</div>`);
  }
  $('detail-body').innerHTML = portraitHtml
    ? portraitHtml + '<div class="detail-info">' + blocks.join('') + '</div>'
    : blocks.join('') || '<div class="empty-state">暂无更多详情数据</div>';
  for (const el of $('detail-body').querySelectorAll('[data-icon-url]')) void hydrateIconContainer(el);

  const renderInlineWeaponDetail = (wd) => {
    const tags = [];
    if (wd.rarityLabel) tags.push(`<span class="tag ${wd.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${escHtml(wd.rarityLabel)}</span>`);
    if (wd.attr) tags.push(`<span class="tag">${escHtml(wd.attr)}属性</span>`);
    if (wd.weaponLabel) tags.push(`<span class="tag">${trLocal(wd.weaponLabel)}</span>`);
    tags.push(`<span class="tag ${wd.owned ? 'tag-owned' : ''}">${wd.owned ? '已持有' : '未持有'}</span>`);
    const parts = [`<div class="wp-inline-tags">${tags.join('')}</div>`, weaponTable(wd)];
    if (wd.description) {
      parts.push(`<div class="skill-box"><div class="skill-box-head">武器说明</div><p>${trLocal(wd.description)}</p></div>`);
    }
    for (const sk of wd.skills || []) {
      parts.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">${escHtml(sk.kind)}</span><span>${trLocal(sk.name)}</span></div><p>${trLocal(sk.description) || '（无详细文本）'}</p></div>`);
    }
    return parts.join('');
  };

  for (const jumpBtn of $('detail-body').querySelectorAll('.wp-jump-btn')) {
    jumpBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const jKind = jumpBtn.dataset.jumpKind;
      const jId = Number(jumpBtn.dataset.jumpId) || 0;
      if (jKind && jId > 0) void openDetail(jKind, jId);
    });
  }

  for (const card of $('detail-body').querySelectorAll('.wp-detail-card[data-eq-id]')) {
    const eqId = Number(card.dataset.eqId) || 0;
    const idx = card.dataset.wpIdx;
    if (!eqId) continue;
    const toggleBtn = card.querySelector('.wp-toggle-btn');
    const headerRow = card.querySelector(`[data-wp-toggle="${idx}"]`);
    const bodyEl = $(`wp-inline-body-${idx}`);
    if (!toggleBtn || !bodyEl) continue;

    const handleToggle = async () => {
      const opening = bodyEl.hidden;
      if (!opening) {
        bodyEl.hidden = true;
        toggleBtn.setAttribute('aria-expanded', 'false');
        toggleBtn.textContent = '查看武器详情 ▾';
        return;
      }
      bodyEl.hidden = false;
      toggleBtn.setAttribute('aria-expanded', 'true');
      toggleBtn.textContent = '收起武器详情 ▴';
      const cacheKey = `${currentSlot}:equipment:${eqId}`;
      if (detailCache.has(cacheKey)) {
        bodyEl.innerHTML = renderInlineWeaponDetail(detailCache.get(cacheKey));
        return;
      }
      bodyEl.innerHTML = '<div class="wp-inline-loading">正在读取武器面板与技能…</div>';
      const seq = detailSeq;
      const slot = currentSlot;
      const res = await window.wikiApi.getDetail(slot, 'equipment', eqId).catch(() => null);
      if (seq !== detailSeq || slot !== currentSlot || !bodyEl.isConnected) return;
      if (!res || !res.ok || !res.detail) {
        bodyEl.innerHTML = `<div class="wp-inline-loading">${escHtml((res && res.error) || '读取武器详情失败，请刷新后重试')}</div>`;
        return;
      }
      const wd = { ...res.detail, kind: 'equipment', id: eqId };
      detailCache.set(cacheKey, wd);
      bodyEl.innerHTML = renderInlineWeaponDetail(wd);
    };

    toggleBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      void handleToggle();
    });
    if (headerRow) {
      headerRow.addEventListener('click', () => {
        void handleToggle();
      });
    }
  }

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
      const caption = `${trLocalPlain(d.name)} · ${(portraits[activePortraitIdx] && portraits[activePortraitIdx].label) || '立绘'}`;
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
    const expandedEqIds = new Set();
    for (const card of $('detail-body').querySelectorAll('.wp-detail-card[data-eq-id]')) {
      const idx = card.dataset.wpIdx;
      const bodyEl = $(`wp-inline-body-${idx}`);
      const eqId = Number(card.dataset.eqId) || 0;
      if (eqId > 0 && bodyEl && !bodyEl.hidden) expandedEqIds.add(eqId);
    }
    const texts = [currentDetail.name, currentDetail.description];
    for (const sk of currentDetail.skills || []) {
      texts.push(sk.name, sk.description);
    }
    for (const pf of currentDetail.profiles || []) {
      texts.push(pf.text);
    }
    const weaponRows = (wikiData?.weaponPieces || []).filter(
      (w) => (currentDetail.kind === w.kind && currentDetail.id === w.unitId) || (currentDetail.kind === 'equipment' && currentDetail.id === w.equipmentId)
    );
    for (const w of weaponRows) {
      if (w.weaponName) texts.push(w.weaponName);
      if (w.unitName) texts.push(w.unitName);
      const eqId = Number(w.equipmentId) || 0;
      const wd = eqId > 0 ? detailCache.get(`${reqSlot}:equipment:${eqId}`) : null;
      if (wd) {
        texts.push(wd.name, wd.description, wd.weaponLabel);
        for (const sk of wd.skills || []) {
          texts.push(sk.name, sk.description);
        }
      }
    }
    const res = await window.wikiApi.translateTexts(texts.filter(Boolean));
    if (seq !== detailSeq || loadSeq !== wikiLoadSeq || reqSlot !== currentSlot) return;
    if (res && res.map) {
      Object.assign(meta.cache, res.map);
      renderDetailPanel(currentDetail);
      for (const eqId of expandedEqIds) {
        const toggleBtn = $('detail-body').querySelector(`.wp-toggle-btn[data-eq-id="${eqId}"]`);
        if (toggleBtn) toggleBtn.click();
      }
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
  dualCompareData = null;
  ledgerGachaData = null;
  loadWikiData(currentSlot);
});
$('btn-wiki-translate-page').addEventListener('click', translateCurrentPage);
$('wiki-search').addEventListener('input', renderCurrentSection);
$('wiki-filter-attr').addEventListener('change', renderCurrentSection);
if ($('wiki-filter-status-type')) $('wiki-filter-status-type').addEventListener('change', renderCurrentSection);
if ($('wiki-filter-weapon-type')) $('wiki-filter-weapon-type').addEventListener('change', renderCurrentSection);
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
  const hasSlot4 = Boolean(meta.slot4Active);
  $('wiki-slot-pills').hidden = !(hasSlot2 || hasSlot3 || hasSlot4);
  const btn2 = document.querySelector('#wiki-slot-pills .pill-btn[data-slot="2"]');
  const btn3 = document.querySelector('#wiki-slot-pills .pill-btn[data-slot="3"]');
  const btn4 = document.querySelector('#wiki-slot-pills .pill-btn[data-slot="4"]');
  if (btn2) btn2.hidden = !hasSlot2;
  if (btn3) btn3.hidden = !hasSlot3;
  if (btn4) btn4.hidden = !hasSlot4;
  loadWikiData(currentSlot);
});
