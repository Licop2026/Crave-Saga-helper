'use strict';

const $ = (id) => document.getElementById(id);

const ATTR_NAMES = { 1: '火', 2: '水', 3: '风', 4: '土', 5: '光', 6: '暗' };

/**
 * 草稿数据结构：
 * {
 *   id: 'orig' | 'draft_a' | 'draft_b' | ...,
 *   name: '原队（只读）' | '草稿 A' | ...,
 *   readonly: boolean,
 *   characterIds: [cid1, cid2, cid3, cid4, cid5], // 0 表示空槽
 *   summonIds: [sid1, sid2, sid3, sid4, sid5],
 *   equipmentsByCharId: { [cid]: [cd1, cd2, cd3] }, // '' 表示空槽
 *   lockedEquipCds: string[],
 *   turnPlan: { [turn]: { [cid]: actionId } },
 *   verifiedSpdByCharId: object | null, // 仅只读原队保留，草稿修改后即清空
 *   history: [],
 *   future: [],
 *   dirty: boolean,
 *   evaluated: null, // evaluateCustomDeck 结果
 *   metrics: null,   // compareDraftMetrics 结果（换队收益 + 培养潜力双口径）
 *   speedFixes: [],  // 最小调速预览建议
 * }
 */
const state = {
  slotId: '',
  deckId: 0,
  selectedEventId: 0,
  openEvents: [],
  accountIdentity: null,
  syncedAt: 0,
  decks: [],
  charCatalog: [],
  summonCatalog: [],
  equipCatalog: [],
  drafts: [],
  activeDraftId: '',
  compareTargetDraftId: 'orig',
  activeSubTab: 'timeline', // 默认分析页：'timeline' | 'check' | 'diff' | 'growth'
  summonsExpanded: true,
  reqVersion: 0, // 异步竞态版本号，切号/切目标/切草稿时自动丢弃旧回包
  busy: false,
};

const iconDataCache = new Map();

function esc(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function cloneJson(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function displayUnitName(u) {
  return (u && (u.zhName || u.name)) || '';
}

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|x-icon);base64,[A-Za-z0-9+/=\s]+$/i;

function isSafeImageDataUrl(dataUrl) {
  return typeof dataUrl === 'string' && SAFE_IMAGE_DATA_URL_RE.test(dataUrl.trim());
}

function avatarHtml(iconPath, fallbackText, small = false) {
  const cls = small ? 'unit-avatar sm' : 'unit-avatar';
  if (iconPath && iconDataCache.has(iconPath)) {
    const src = iconDataCache.get(iconPath);
    if (src && isSafeImageDataUrl(src)) return `<div class="${cls}"><img src="${esc(src)}" alt=""></div>`;
  }
  const attr = iconPath ? ` data-icon-url="${esc(iconPath)}"` : '';
  return `<div class="${cls}"${attr}>${esc(fallbackText || '?')}</div>`;
}

function equipAvatarHtml(iconPath, fallbackText) {
  if (iconPath && iconDataCache.has(iconPath)) {
    const src = iconDataCache.get(iconPath);
    if (src && isSafeImageDataUrl(src)) return `<div class="equip-avatar"><img src="${esc(src)}" alt=""></div>`;
  }
  const attr = iconPath ? ` data-icon-url="${esc(iconPath)}"` : '';
  return `<div class="equip-avatar"${attr}>${esc(fallbackText || '武')}</div>`;
}

async function hydrateAvatars(rootEl) {
  if (!rootEl || !window.smartDeckApi || typeof window.smartDeckApi.getIcon !== 'function') return;
  const nodes = [...rootEl.querySelectorAll('[data-icon-url]')];
  await Promise.all(
    nodes.map(async (node) => {
      const url = node.getAttribute('data-icon-url');
      if (!url) return;
      let dataUrl = iconDataCache.get(url);
      if (dataUrl === undefined) {
        try { dataUrl = await window.smartDeckApi.getIcon(url, state.slotId); } catch { dataUrl = null; }
        iconDataCache.set(url, isSafeImageDataUrl(dataUrl) ? dataUrl.trim() : '');
        dataUrl = iconDataCache.get(url);
      }
      if (dataUrl && isSafeImageDataUrl(dataUrl)) {
        node.removeAttribute('data-icon-url');
        const img = document.createElement('img');
        img.alt = '';
        img.src = dataUrl.trim();
        node.replaceChildren(img);
      }
    })
  );
}

function setStatus(text, kind = '') {
  const el = $('sd-status');
  if (!el) return;
  el.textContent = text;
  el.className = `status-msg${kind ? ` ${kind}` : ''}`;
}

function getActiveDraft() {
  return state.drafts.find((d) => d.id === state.activeDraftId) || null;
}

function getOriginalDraft() {
  return state.drafts.find((d) => d.id === 'orig') || null;
}

function storageKeyForAccount() {
  const key = (state.accountIdentity && state.accountIdentity.accountKey) || `slot_${state.slotId}`;
  const reg = (state.accountIdentity && state.accountIdentity.region) || 'unknown';
  return `cs_smart_deck_drafts_v3:${reg}:${key}:${state.deckId}`;
}

function readBossConfig(turnPlan = null) {
  return {
    attr: Number($('sd-boss-attr').value || 0),
    enemyCount: Number($('sd-boss-enemies').value || 1),
    defLevel: $('sd-boss-def').value || 'normal',
    aoePressure: $('sd-boss-pressure').value || 'mid',
    turns: Number($('sd-boss-turns').value || 5),
    targetHp: Math.max(0, Number(($('sd-boss-target-hp') && $('sd-boss-target-hp').value) || 0)),
    buildStyle: $('sd-build-style').value || 'hybrid',
    turnPlan: turnPlan || {},
  };
}

function readCommonOptions(turnPlan = null) {
  return {
    deckId: state.deckId,
    eventId: state.selectedEventId,
    scene: $('sd-scene').value || 'raid',
    buildStyle: $('sd-build-style').value || 'hybrid',
    mode: $('sd-mode').value || 'live',
    strictSameAttrSummons: $('sd-strict-summon-attr').checked,
    preferNewLimited: $('sd-prefer-limited').checked,
    bossConfig: readBossConfig(turnPlan),
  };
}

function updateButtons() {
  const hasRoster = state.charCatalog.length > 0;
  const active = getActiveDraft();
  $('btn-sd-sync').disabled = state.busy || !state.slotId;
  $('btn-sd-import-cur').disabled = state.busy || !hasRoster || !state.deckId;
  $('btn-sd-new-empty').disabled = state.busy || !hasRoster;
  $('btn-sd-recommend').disabled = state.busy || !hasRoster;
  $('btn-sd-dup').disabled = state.busy || !active;
  $('btn-sd-undo').disabled = state.busy || !active || active.readonly || active.history.length === 0;
  $('btn-sd-redo').disabled = state.busy || !active || active.readonly || active.future.length === 0;
  $('btn-sd-reset').disabled = state.busy || !active || active.readonly || !getOriginalDraft();
  $('btn-sd-save-local').disabled = state.busy || state.drafts.length === 0;
  $('btn-sd-preview-write').disabled = state.busy || !active || !active.evaluated || active.evaluated.characters.length === 0 || !state.deckId;
}

function snapshotDraftState(draft) {
  return {
    characterIds: cloneJson(draft.characterIds),
    summonIds: cloneJson(draft.summonIds),
    equipmentsByCharId: cloneJson(draft.equipmentsByCharId),
    lockedEquipCds: cloneJson(draft.lockedEquipCds),
    turnPlan: cloneJson(draft.turnPlan),
  };
}

function mutateDraft(draft, mutatorFn) {
  if (!draft || draft.readonly) return false;
  draft.history.push(snapshotDraftState(draft));
  if (draft.history.length > 30) draft.history.shift();
  draft.future = [];
  draft.verifiedSpdByCharId = null; // 只要草稿发生任何变更，立刻失效原队实测速度！
  mutatorFn(draft);
  draft.dirty = true;
  return true;
}

function buildOrigSelectionFromDeck(curDeck) {
  const charIds = [0, 0, 0, 0, 0];
  const summonIds = [0, 0, 0, 0, 0];
  if (curDeck && Array.isArray(curDeck.characters)) {
    for (const c of curDeck.characters) {
      const pos = Number(c.position || 0);
      const cid = Number(c.characterId || c.id || 0);
      if (pos >= 1 && pos <= 5 && cid > 0) charIds[pos - 1] = cid;
    }
  }
  if (curDeck && Array.isArray(curDeck.summons)) {
    for (const s of curDeck.summons) {
      const pos = Number(s.position || 0);
      const sid = Number(s.summonId || s.id || 0);
      if (pos >= 1 && pos <= 5 && sid > 0) summonIds[pos - 1] = sid;
    }
  }
  const equipmentsByCharId = {};
  if (curDeck && curDeck.equipmentsByCharId) {
    for (const [cid, list] of Object.entries(curDeck.equipmentsByCharId)) {
      const arr = Array.isArray(list) ? list.slice(0, 5) : [];
      while (arr.length < 3) arr.push('');
      equipmentsByCharId[cid] = arr;
    }
  }
  return {
    characterIds: charIds,
    summonIds,
    equipmentsByCharId,
    verifiedSpdByCharId: (curDeck && curDeck.verifiedSpdByCharId) || null,
  };
}

function draftToSelectionPayload(draft) {
  return {
    planId: draft.id,
    label: draft.name,
    isOriginalDeck: Boolean(draft.readonly && draft.id === 'orig'),
    preserveManualEquips: true,
    characterIds: draft.characterIds,
    summonIds: draft.summonIds,
    equipmentsByCharId: draft.equipmentsByCharId,
    verifiedSpdByCharId: draft.readonly ? draft.verifiedSpdByCharId : null,
  };
}

const targetFields = ['sd-boss-attr', 'sd-boss-turns', 'sd-boss-enemies', 'sd-boss-def',
  'sd-boss-pressure', 'sd-boss-target-hp', 'sd-mode', 'sd-build-style', 'sd-scene', 'sd-rank-by'];

function saveDraftsToLocal() {
  try {
    const editable = state.drafts
      .filter((d) => !d.readonly)
      .map((d) => ({
        id: d.id,
        name: d.name,
        characterIds: d.characterIds,
        summonIds: d.summonIds,
        equipmentsByCharId: d.equipmentsByCharId,
        lockedEquipCds: d.lockedEquipCds,
        turnPlan: d.turnPlan,
      }));
    const settings = Object.fromEntries(targetFields.map((id) => [id, $(id).value]));
    localStorage.setItem(storageKeyForAccount(), JSON.stringify({ drafts: editable, settings, activeId: state.activeDraftId }));
    for (const d of state.drafts) d.dirty = false;
    setStatus(`已将 ${editable.length} 份本地草稿与排轴计划保存到本机（按当前区服与账号隔离）`, 'ok');
    renderDraftTabs();
  } catch (err) {
    setStatus(`本地保存失败：${err && err.message ? err.message : String(err)}`, 'err');
  }
}

function restoreSavedDraftsFromLocal() {
  try {
    const raw = localStorage.getItem(storageKeyForAccount());
    if (!raw) return null;
    const saved = JSON.parse(raw);
    const list = Array.isArray(saved) ? saved : saved?.drafts;
    if (!Array.isArray(list)) return null;
    for (const id of targetFields) {
      const el = $(id);
      const value = saved.settings?.[id];
      if ([...el.options].some((opt) => opt.value === value)) el.value = value;
    }
    const drafts = list.map((d) => ({
      id: String(d.id || `draft_${Date.now()}`),
      name: String(d.name || '草稿'),
      readonly: false,
      characterIds: Array.isArray(d.characterIds) ? d.characterIds.slice(0, 5) : [0, 0, 0, 0, 0],
      summonIds: Array.isArray(d.summonIds) ? d.summonIds.slice(0, 5) : [0, 0, 0, 0, 0],
      equipmentsByCharId: d.equipmentsByCharId && typeof d.equipmentsByCharId === 'object' ? d.equipmentsByCharId : {},
      lockedEquipCds: Array.isArray(d.lockedEquipCds) ? d.lockedEquipCds : [],
      turnPlan: d.turnPlan && typeof d.turnPlan === 'object' ? d.turnPlan : {},
      verifiedSpdByCharId: null,
      history: [],
      future: [],
      dirty: false,
      evaluated: null,
      metrics: null,
      speedFixes: [],
    }));
    return { drafts, activeId: saved.activeId };
  } catch {
    return null;
  }
}

async function init() {
  try {
    const meta = await window.smartDeckApi.getMeta();
    document.documentElement.setAttribute('data-theme', meta && meta.theme === 'light' ? 'light' : 'dark');
    const slots = (meta && Array.isArray(meta.slots)) ? meta.slots : [];
    const sel = $('sd-slot-select');
    sel.innerHTML = '';
    if (slots.length === 0) {
      sel.innerHTML = '<option value="">无可用游戏窗口</option>';
    } else {
      for (const s of slots) {
        const opt = document.createElement('option');
        opt.value = s.slotId;
        opt.textContent = s.label || s.slotId;
        sel.appendChild(opt);
      }
      state.slotId = meta.activeSlotId || slots[0].slotId;
      sel.value = state.slotId;
    }
    updateButtons();
    if (state.slotId) await syncRoster(0, true);
  } catch (err) {
    setStatus(`初始化失败：${err && err.message ? err.message : String(err)}`, 'err');
  }
}

async function syncRoster(reqEventId = 0, autoLoadDrafts = false) {
  if (!state.slotId) return;
  const myVer = ++state.reqVersion;
  state.busy = true;
  updateButtons();
  setStatus('正在同步当前账号魂友、双得意武器、洗练词条与主副神器…');
  try {
    const res = await window.smartDeckApi.loadRoster(state.slotId, state.deckId, reqEventId);
    if (myVer !== state.reqVersion) return; // 丢弃过期的异步回包
    if (!res || !res.ok) throw new Error((res && res.error) || '同步失败');

    state.accountIdentity = res.accountIdentity || null;
    state.syncedAt = res.syncedAt || Date.now();
    state.decks = Array.isArray(res.decks) ? res.decks : [];
    state.openEvents = Array.isArray(res.openEvents) ? res.openEvents : [];
    state.selectedEventId = Number(res.selectedEventId || 0);
    state.charCatalog = Array.isArray(res.charCatalog) ? res.charCatalog : [];
    state.summonCatalog = Array.isArray(res.summonCatalog) ? res.summonCatalog : [];
    state.equipCatalog = Array.isArray(res.equipCatalog) ? res.equipCatalog : [];

    // 更新编队列表
    const deckSel = $('sd-deck-select');
    deckSel.innerHTML = '';
    if (state.decks.length === 0) {
      deckSel.innerHTML = '<option value="0">未读取到编队</option>';
      state.deckId = 0;
    } else {
      for (const d of state.decks) {
        const opt = document.createElement('option');
        opt.value = String(d.deckId);
        opt.textContent = `${d.name || `编队 ${d.deckId}`}（战力 ${Number(d.totalStatus || 0).toLocaleString()}）`;
        deckSel.appendChild(opt);
      }
      const keep = state.decks.find((d) => d.deckId === state.deckId) || res.currentDeck || state.decks[0];
      state.deckId = keep ? keep.deckId : 0;
      deckSel.value = String(state.deckId);
    }

    // 更新活动列表（始终提供“无活动/普通木桩”且不自动强套首个活动！）
    const evSel = $('sd-event-select');
    evSel.innerHTML = '<option value="0">无活动（普通木桩）</option>';
    for (const ev of state.openEvents) {
      const opt = document.createElement('option');
      opt.value = String(ev.eventId);
      opt.textContent = ev.name;
      evSel.appendChild(opt);
    }
    evSel.value = String(state.selectedEventId);

    const timeStr = new Date(state.syncedAt).toTimeString().slice(0, 8);
    $('sd-sync-time').textContent = `同步 ${timeStr}`;
    $('sd-roster-pill').textContent = `魂友 ${res.counts.characters} · 神器 ${res.counts.summons} · 武器 ${res.counts.equipments}`;

    state.busy = false;
    if (autoLoadDrafts || state.drafts.length === 0) {
      await initDraftsFromCurrentDeck(true);
    } else {
      await evaluateAllDrafts();
    }
    setStatus('阵容同步完成：原队只读保留，可在草稿 A/B 中自由换人、换武器、排轴对比', 'ok');
  } catch (err) {
    if (myVer !== state.reqVersion) return;
    state.busy = false;
    setStatus(`同步失败：${err && err.message ? err.message : String(err)}`, 'err');
  } finally {
    updateButtons();
  }
}

async function initDraftsFromCurrentDeck(tryRestoreLocal = false) {
  const curDeck = state.decks.find((d) => d.deckId === state.deckId) || null;
  const origSel = buildOrigSelectionFromDeck(curDeck);
  const origDraft = {
    id: 'orig',
    name: `原队·${curDeck ? (curDeck.name || state.deckId) : '空'}（只读）`,
    readonly: true,
    characterIds: cloneJson(origSel.characterIds),
    summonIds: cloneJson(origSel.summonIds),
    equipmentsByCharId: cloneJson(origSel.equipmentsByCharId),
    lockedEquipCds: [],
    turnPlan: {},
    verifiedSpdByCharId: origSel.verifiedSpdByCharId,
    history: [],
    future: [],
    dirty: false,
    evaluated: null,
    metrics: null,
    speedFixes: [],
  };

  const saved = tryRestoreLocal ? restoreSavedDraftsFromLocal() : null;
  let editableDrafts = saved?.drafts || [];
  if (editableDrafts.length === 0) {
    editableDrafts = [{
      id: 'draft_a',
      name: '草稿 A',
      readonly: false,
      characterIds: cloneJson(origSel.characterIds),
      summonIds: cloneJson(origSel.summonIds),
      equipmentsByCharId: cloneJson(origSel.equipmentsByCharId),
      lockedEquipCds: [],
      turnPlan: {},
      verifiedSpdByCharId: null,
      history: [],
      future: [],
      dirty: false,
      evaluated: null,
      metrics: null,
      speedFixes: [],
    }];
  }

  state.drafts = [origDraft, ...editableDrafts];
  state.activeDraftId = editableDrafts.find((d) => d.id === saved?.activeId)?.id || editableDrafts[0].id;
  state.compareTargetDraftId = 'orig';
  await evaluateAllDrafts();
}

async function evaluateSingleDraft(draft, myVer) {
  if (!draft || !state.slotId) return;
  const orig = getOriginalDraft();
  const opts = readCommonOptions(draft.turnPlan);
  const draftSel = draftToSelectionPayload(draft);
  const baseSel = orig ? draftToSelectionPayload(orig) : null;

  const cmpRes = await window.smartDeckApi.compareDraft(state.slotId, draftSel, baseSel, opts);
  if (myVer !== state.reqVersion) return;
  if (!cmpRes?.ok || !cmpRes.metrics) {
    draft.evaluated = null;
    draft.metrics = null;
    throw new Error(cmpRes?.error || '未能计算当前阵容');
  }
  draft.metrics = cmpRes.metrics;
  draft.evaluated = opts.mode === 'potential' ? cmpRes.metrics.potDraft : cmpRes.metrics.liveDraft;
  if (draft.evaluated && draft.evaluated.speedWarnings && draft.evaluated.speedWarnings.length > 0) {
    const sfRes = await window.smartDeckApi.suggestSpeedFixes(state.slotId, draft.evaluated, draft.lockedEquipCds || []);
    if (myVer !== state.reqVersion) return;
    draft.speedFixes = sfRes && sfRes.ok ? (sfRes.suggestions || []) : [];
  } else {
    draft.speedFixes = [];
  }
}

async function evaluateAllDrafts() {
  if (!state.slotId || state.drafts.length === 0) return;
  const myVer = ++state.reqVersion;
  state.busy = true;
  updateButtons();
  try {
    const active = getActiveDraft();
    const orig = getOriginalDraft();
    if (orig) await evaluateSingleDraft(orig, myVer);
    if (active && active !== orig) await evaluateSingleDraft(active, myVer);
    // 若方案差异页选了另一份草稿，也确保它已按最新固定目标重算
    if (state.compareTargetDraftId === active?.id || !state.drafts.some((d) => d.id === state.compareTargetDraftId)) {
      state.compareTargetDraftId = state.drafts.find((d) => d !== active)?.id || 'orig';
    }
    const cmpTarget = state.drafts.find((d) => d.id === state.compareTargetDraftId);
    if (cmpTarget && cmpTarget !== orig && cmpTarget !== active) {
      await evaluateSingleDraft(cmpTarget, myVer);
    }
    if (myVer !== state.reqVersion) return;
    renderDraftTabs();
    renderMainContent();
  } catch (err) {
    if (myVer !== state.reqVersion) return;
    setStatus(`模拟计算异常：${err && err.message ? err.message : String(err)}`, 'err');
  } finally {
    if (myVer === state.reqVersion) {
      state.busy = false;
      updateButtons();
    }
  }
}

function nextDraftLabel() {
  const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  for (const ch of letters) {
    if (!state.drafts.some((d) => d.name === `草稿 ${ch}`)) return `草稿 ${ch}`;
  }
  return `草稿 ${state.drafts.length}`;
}

async function duplicateActiveDraft() {
  const src = getActiveDraft();
  if (!src) return;
  const newDraft = {
    id: `draft_${Date.now()}`,
    name: nextDraftLabel(),
    readonly: false,
    characterIds: cloneJson(src.characterIds),
    summonIds: cloneJson(src.summonIds),
    equipmentsByCharId: cloneJson(src.equipmentsByCharId),
    lockedEquipCds: cloneJson(src.lockedEquipCds || []),
    turnPlan: cloneJson(src.turnPlan || {}),
    verifiedSpdByCharId: null,
    history: [],
    future: [],
    dirty: true,
    evaluated: null,
    metrics: null,
    speedFixes: [],
  };
  state.drafts.push(newDraft);
  state.compareTargetDraftId = src.id;
  state.activeDraftId = newDraft.id;
  await evaluateAllDrafts();
  setStatus(`已复制「${src.name}」为独立草稿「${newDraft.name}」，修改互不影响`, 'ok');
}

async function createEmptyDraft() {
  const newDraft = {
    id: `draft_${Date.now()}`,
    name: `空队 ${nextDraftLabel()}`,
    readonly: false,
    characterIds: [0, 0, 0, 0, 0],
    summonIds: [0, 0, 0, 0, 0],
    equipmentsByCharId: {},
    lockedEquipCds: [],
    turnPlan: {},
    verifiedSpdByCharId: null,
    history: [],
    future: [],
    dirty: true,
    evaluated: null,
    metrics: null,
    speedFixes: [],
  };
  state.drafts.push(newDraft);
  state.activeDraftId = newDraft.id;
  await evaluateAllDrafts();
  setStatus(`已新建空白草稿「${newDraft.name}」，请直接在 1 号位下拉选择第一位魂友`, 'ok');
}

async function generateReferenceDrafts() {
  if (!state.slotId || state.busy) return;
  const myVer = ++state.reqVersion;
  state.busy = true;
  updateButtons();
  setStatus('正在生成新手参考阵容（仅供参考，另存为独立草稿，绝不覆盖手调方案）…');
  try {
    const lockedCharPositions = [...document.querySelectorAll('#sd-lock-pos .pill-btn')]
      .filter((b) => b.dataset.on === 'true')
      .map((b) => Number(b.dataset.pos));
    const opts = {
      ...readCommonOptions(),
      targetAttr: Number($('sd-attr').value || 0),
      damageType: Number($('sd-damage-type').value || 0),
      lockedCharPositions,
      strictTeam: true,
      rankBy: $('sd-rank-by').value,
    };
    const res = await window.smartDeckApi.recommend(state.slotId, opts);
    if (myVer !== state.reqVersion) return;
    if (!res || !res.ok) throw new Error((res && res.error) || '生成参考阵容失败');

    const plans = (res.result && Array.isArray(res.result.plans)) ? res.result.plans : [];
    if (plans.length === 0) throw new Error('在当前限制条件下未找到可用参考阵容');

    const addedIds = [];
    for (const p of plans.slice(0, 2)) {
      const charIds = [0, 0, 0, 0, 0];
      const eqByChar = {};
      for (const c of p.characters || []) {
        if (c.position >= 1 && c.position <= 5) charIds[c.position - 1] = c.characterId;
        eqByChar[c.characterId] = (c.equips || []).map((e) => (e ? String(e.equipmentCd || '') : ''));
        while (eqByChar[c.characterId].length < 3) eqByChar[c.characterId].push('');
      }
      const sumIds = [0, 0, 0, 0, 0];
      for (const s of p.summons || []) {
        if (s.position >= 1 && s.position <= 5) sumIds[s.position - 1] = s.summonId;
      }
      const id = `ref_${Date.now()}_${addedIds.length}`;
      state.drafts.push({
        id,
        name: `参考 ${addedIds.length ? 'B' : 'A'} · ${p.dominantAttrName}${p.dominantDamageLabel}`,
        readonly: false,
        characterIds: charIds,
        summonIds: sumIds,
        equipmentsByCharId: eqByChar,
        lockedEquipCds: [],
        turnPlan: {},
        verifiedSpdByCharId: null,
        history: [],
        future: [],
        dirty: true,
        evaluated: null,
        metrics: null,
        speedFixes: [],
      });
      addedIds.push(id);
    }
    state.activeDraftId = addedIds[0];
    state.busy = false;
    await evaluateAllDrafts();
    const ranking = opts.rankBy === 'killTurn'
      ? `最早击杀回合（目标血量 ${Number(opts.bossConfig.targetHp || 0).toLocaleString()}）`
      : (opts.rankBy === 'output' ? `${opts.bossConfig.turns}T 累计输出指数` : '场景综合评分');
    setStatus(`已按${ranking}新增 ${addedIds.length} 份参考草稿，原有草稿已保留`, 'ok');
  } catch (err) {
    if (myVer !== state.reqVersion) return;
    state.busy = false;
    setStatus(`参考生成失败：${err && err.message ? err.message : String(err)}`, 'err');
    updateButtons();
  }
}

function renderDraftTabs() {
  const bar = $('sd-draft-tabs');
  bar.innerHTML = '';
  for (const d of state.drafts) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `draft-tab${d.id === state.activeDraftId ? ' active' : ''}${d.readonly ? ' readonly' : ''}`;
    btn.innerHTML = `<span>${esc(d.name)}${d.dirty ? ' *' : ''}</span>${!d.readonly && state.drafts.length > 2 ? `<span class="draft-close" data-del-draft="${esc(d.id)}" title="关闭此草稿">✕</span>` : ''}`;
    btn.addEventListener('click', async (ev) => {
      if (ev.target && ev.target.dataset && ev.target.dataset.delDraft) {
        ev.stopPropagation();
        const delId = ev.target.dataset.delDraft;
        state.drafts = state.drafts.filter((x) => x.id !== delId);
        if (state.activeDraftId === delId) state.activeDraftId = state.drafts[state.drafts.length - 1].id;
        await evaluateAllDrafts();
        return;
      }
      state.activeDraftId = d.id;
      await evaluateAllDrafts();
    });
    bar.appendChild(btn);
  }
}

function buildCharOptionsHtml(selectedId) {
  const opts = [`<option value="0"${!selectedId ? ' selected' : ''}>（空槽 / 选择魂友）</option>`];
  for (const c of state.charCatalog) {
    const sel = Number(c.characterId) === Number(selectedId) ? ' selected' : '';
    const attrName = ATTR_NAMES[c.attr] || '无';
    const lim = c.isLimited ? '★' : '';
    opts.push(`<option value="${c.characterId}"${sel}>[${attrName}]${lim} ${esc(c.name)} (Lv.${c.level})</option>`);
  }
  return opts.join('');
}

function buildSummonOptionsHtml(selectedId) {
  const opts = [`<option value="0"${!selectedId ? ' selected' : ''}>（空槽 / 选择神器）</option>`];
  for (const s of state.summonCatalog) {
    const sel = Number(s.summonId) === Number(selectedId) ? ' selected' : '';
    const attrName = ATTR_NAMES[s.attr] || '无';
    const lim = s.isLimited ? '★' : '';
    opts.push(`<option value="${s.summonId}"${sel}>[${attrName}]${lim} ${esc(s.name)} (Lv.${s.level})</option>`);
  }
  return opts.join('');
}

function buildEquipOptionsHtml(selectedCd) {
  const opts = [`<option value=""${!selectedCd ? ' selected' : ''}>（空武器槽）</option>`];
  const choices = state.equipCatalog.slice(0, 240);
  const selected = selectedCd && state.equipCatalog.find((e) => String(e.equipmentCd) === String(selectedCd));
  if (selected && !choices.includes(selected)) choices.push(selected);
  for (const e of choices) {
    const sel = String(e.equipmentCd) === String(selectedCd) ? ' selected' : '';
    const attrName = ATTR_NAMES[e.attr] || '无';
    opts.push(`<option value="${esc(e.equipmentCd)}"${sel}>[${attrName}] ${esc(e.name)} (速+${e.spd} 攻${e.atk}/魔${e.matk})</option>`);
  }
  return opts.join('');
}

function ringSlotsHtml(slots) {
  if (!Array.isArray(slots) || slots.length === 0) return '<div class="ring-slot-pill empty">无洗练数据</div>';
  return slots
    .map((sl) => {
      if (!sl.unlocked) return `<div class="ring-slot-pill locked">槽${sl.slotNum}：未解锁</div>`;
      if (!sl.effectId || !sl.effectName) return `<div class="ring-slot-pill empty">槽${sl.slotNum}：空闲</div>`;
      const rankTag = sl.effectRank > 0 ? `[R${sl.effectRank}] ` : '';
      return `<div class="ring-slot-pill" title="${esc(sl.effectName)}">槽${sl.slotNum}：${rankTag}${esc(sl.effectName)}</div>`;
    })
    .join('');
}

function showModal(title, bodyHtml, footHtml = '') {
  $('sd-modal-title').textContent = title;
  $('sd-modal-body').innerHTML = bodyHtml;
  $('sd-modal-foot').innerHTML = footHtml;
  $('sd-modal-mask').hidden = false;
}

function closeModal() {
  $('sd-modal-mask').hidden = true;
}

function openSkillsModal(unitName, skills) {
  const list = Array.isArray(skills) && skills.length > 0
    ? skills.map((s) => `
        <div class="skill-raw-item">
          <div><span class="tag tag-blue">${esc(s.kind || '技能')}</span> <strong>${esc(s.name || '')}</strong>${s.ct ? ` <span class="tag">CT ${s.ct}</span>` : ''}</div>
          <div style="margin-top:4px;white-space:pre-wrap;color:var(--muted);">${esc(s.description || '无描述原文')}</div>
        </div>
      `).join('')
    : '<div class="status-msg">未读取到该单位的技能原文</div>';
  showModal(`${unitName} · 技能原文与效果`, list);
}

function formatSignedPct(val) {
  if (val === null || val === undefined || !Number.isFinite(val)) return '<span class="delta-flat">不可直接比较</span>';
  if (Math.abs(val) < 0.1) return '<span class="delta-flat">持平 (0.0%)</span>';
  return `<span class="${val > 0 ? 'delta-up' : 'delta-down'}">${val > 0 ? '+' : ''}${val.toFixed(1)}%</span>`;
}

function renderDualMetricBar(draft) {
  const p = draft.evaluated;
  const m = draft.metrics;
  const sim = p && p.simulation;
  const totalDmg = sim ? sim.totalEstDamage : 0;
  const t1Dmg = sim ? sim.firstTurnDamage : 0;
  const peakDmg = sim ? Number(sim.peakTurnDamage || 0) : 0;
  const peakT = sim ? Number(sim.peakTurn || 0) : 0;
  const killInfo = sim && sim.targetHp > 0
    ? (sim.killTurn ? ` · ${sim.killTurn}T 击杀 (溢出 +${Number(sim.overkillDamage || 0).toLocaleString()})` : ` · ${sim.turnsCount}T 内未达线`)
    : '';
  const turnsLbl = sim ? `${sim.turnsCount}T` : '5T';
  const styleLbl = $('sd-build-style').value === 'weapon' ? '武器流' : ($('sd-build-style').value === 'burst' ? '神绊流' : '混合流');

  return `
    <div class="baseline-bar">
      <div class="kpi-box">
        <div class="kpi-label">草稿与原队自动轴对比（当前练度 · ${turnsLbl}）</div>
        <div class="kpi-val">${m ? Number(m.liveDraftDmg).toLocaleString() : Number(totalDmg).toLocaleString()} ${draft.id === 'orig' ? '<span class="delta-flat">基准原队</span>' : formatSignedPct(m ? m.swapGainPct : null)}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">培养潜力（本队满练假设 ÷ 本队当前练度）</div>
        <div class="kpi-val">${m ? Number(m.potDraftDmg).toLocaleString() : '--'} ${formatSignedPct(m ? m.growthGainPct : null)}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">${esc(styleLbl)} · 1T首轮 / 单回合峰值${sim && sim.targetHp > 0 ? ' / 击杀回合' : ''}</div>
        <div class="kpi-val" style="font-size:13px;">1T ${Number(t1Dmg).toLocaleString()} · 峰值${peakT ? ` T${peakT}` : ''} ${peakDmg.toLocaleString()}${esc(killInfo)}</div>
      </div>
      <div class="kpi-box">
        <div class="kpi-label">神绊 / 总段数 · 有效攻魔${p && p.eventDropRateSum > 0 ? ' · 掉落' : ''}</div>
        <div class="kpi-val" style="font-size:13px;">神绊 ${sim ? sim.burstCount : 0}次 · ${sim ? sim.totalHitCount : 0}段 · 攻魔 ${Number(p ? p.teamEffectiveOffSum : 0).toLocaleString()}${p && p.eventDropRateSum > 0 ? ` · 掉落+${p.eventDropRateSum}%` : ''}</div>
      </div>
    </div>
  `;
}

function renderSubTabContent(draft) {
  const p = draft.evaluated;
  const sim = p && p.simulation;

  // 1) 默认分析页：回合排轴（按站位可编辑计划表 + 按真实速度执行的时序日志）
  if (state.activeSubTab === 'timeline') {
    if (!p || p.characters.length === 0 || !sim) {
      return '<div class="empty-state">请先在上方槽位选择至少 1 名魂友以查看和编辑回合排轴。</div>';
    }
    const turnsCount = sim.turnsCount || 5;
    const missingActors = sim.conflicts.filter((x) => !p.characters.some((c) => c.characterId === x.characterId));
    const headCols = p.characters.map((c) => `<th>${c.position}位 · ${esc(displayUnitName(c))} <span style="color:var(--accent)">(${c.finalSpd}速)</span></th>`).join('');

    let planRows = '';
    for (let t = 1; t <= turnsCount; t++) {
      const cells = p.characters.map((c) => {
        const curManual = (draft.turnPlan[t] && draft.turnPlan[t][c.characterId]) || '';
        const autoPick = (sim.defaultTurnPlan && sim.defaultTurnPlan[t] && sim.defaultTurnPlan[t][c.characterId]) || '';
        const action = sim.turns[t - 1].actions.find((a) => a.characterId === c.characterId);
        const conflict = action?.conflictReason;
        const stale = curManual && !c.availableActions.some((a) => a.id === curManual);
        const optHtml = [
          ...(stale ? [`<option value="${esc(curManual)}" selected>已失效 · ${esc(curManual)}</option>`] : []),
          `<option value=""${!curManual ? ' selected' : ''}>自动预览 (${esc((c.availableActions.find((a) => a.id === autoPick) || {}).label || '默认')})</option>`,
          ...(c.availableActions || []).map((a) => `<option value="${esc(a.id)}"${curManual === a.id ? ' selected' : ''}>${esc(a.label)}</option>`),
        ].join('');
        return `<td class="${conflict ? 'plan-conflict' : curManual ? 'plan-locked' : ''}">
          <select aria-label="T${t} · ${esc(displayUnitName(c))}" data-plan-turn="${t}" data-plan-char="${c.characterId}"${draft.readonly ? ' disabled' : ''}>${optHtml}</select>
          <div class="plan-note">${conflict ? esc(conflict) : `${curManual ? '手动' : '自动'} · 能量 ${action.gaugeBefore} → ${action.gaugeAfter}`}</div>
        </td>`;
      }).join('');
      planRows += `<tr><td><strong>T${t}</strong></td>${cells}</tr>`;
    }

    const maxTurnDmg = Math.max(...sim.turns.map((t) => t.turnDamage), 1);
    const execRows = sim.turns.map((t) => {
      const pct = Math.round((t.turnDamage / maxTurnDmg) * 100);
      const actLines = t.actions.map((a) => {
        const conflictHtml = a.conflictReason ? ` <span class="tag tag-red">冲突：${esc(a.conflictReason)}</span>` : '';
        const capHtml = a.capLimited ? ' <span class="tag tag-gold">触及单段上限</span>' : '';
        const hitsHtml = a.hitCount > 0 ? ` · ${a.hitCount}段` : '';
        return `
          <div style="margin-bottom:4px;">
            <strong>${esc(a.name)}</strong> <span style="color:var(--muted)">(${a.spd}速 · 能量 ${a.gaugeBefore}→${a.gaugeAfter})</span>：
            <span>${esc(a.actionLabel)}</span>${hitsHtml}${capHtml}${conflictHtml}
            <div style="font-size:11px;color:var(--muted);padding-left:8px;">生效增益：${esc(a.activeBuffsSummary)} · 本次指数 ${Number(a.estDmg).toLocaleString()}</div>
          </div>
        `;
      }).join('');
      return `
        <tr>
          <td><strong>T${t.turn}</strong>${t.isBurstTurn ? ' <span class="tag tag-gold">神绊</span>' : ''}</td>
          <td>${actLines}</td>
          <td style="width:140px;">
            <div><strong>${Number(t.turnDamage).toLocaleString()}</strong></div>
            <div class="dmg-bar-wrap"><div class="dmg-bar-fill${t.isBurstTurn ? ' burst' : ''}" style="width:${pct}%"></div></div>
          </td>
        </tr>
      `;
    }).join('');

    return `
      <div class="sub-tab-body">
        <div class="section-head">
          <span class="section-title">${turnsCount}T 累计指数 · ${sim.totalEstDamage.toLocaleString()}（峰值 T${sim.peakTurn || 1} ${Number(sim.peakTurnDamage || 0).toLocaleString()}${sim.targetHp > 0 ? (sim.killTurn ? ` · ${sim.killTurn}T 击杀` : ' · 未达线') : ''}）</span>
          ${sim.conflicts.length ? `<span class="tag tag-red">${sim.conflicts.length} 处冲突，红格未执行</span>` : ''}
          ${!draft.readonly ? `<div class="pill-row">
            <button type="button" class="mini-btn" id="btn-clear-turn-plan">恢复全自动</button>
            <button type="button" class="btn-primary" id="btn-optimize-turns" ${sim.conflicts.length ? 'disabled' : ''}>智能排轴预览</button>
          </div>` : ''}
        </div>
        <div class="status-msg">
          ${draft.readonly ? '原队只读，复制草稿后可试排。' : '手动格保持不变。智能排轴仅试算自动格，按累计输出比较，请先处理红格冲突。'}
        </div>
        ${missingActors.length ? `<div class="warn-banner">未上阵魂友仍有指令：${missingActors.map((x) => `T${x.turn} · #${x.characterId}`).join('、')}
          ${draft.readonly ? '' : '<button type="button" id="btn-clear-absent">仅清除未上阵指令</button>'}</div>` : ''}
        <table class="plan-grid-table">
          <thead><tr><th style="width:52px;">回合</th>${headCols}</tr></thead>
          <tbody>${planRows}</tbody>
        </table>
        <table class="boss-turn-table">
          <thead><tr><th style="width:92px;">执行时序</th><th>按速度降序执行记录（能量、段数、生效增益与冲突校验）</th><th>回合指数</th></tr></thead>
          <tbody>${execRows}</tbody>
        </table>
      </div>
    `;
  }

  // 2) 队伍检查与最小调速预览
  if (state.activeSubTab === 'check') {
    if (!p) return '<div class="empty-state">暂无数据</div>';
    const coveredHtml = (p.covered || []).map((x) => `<span class="tag tag-green">✓ ${esc(x)}</span>`).join('');
    const missingHtml = (p.missing || []).map((x) => `<span class="tag tag-red">缺 ${esc(x)}</span>`).join('');
    const turnOrderHtml = (p.turnOrder || []).map((t, idx) => `
      <div class="turn-node">
        <div class="turn-node-rank">第 ${idx + 1} 速 · ${t.finalSpd} <span class="tag" style="font-size:10px;padding:0 4px;">${t.speedSource === 'verified' ? '游戏实测' : '沙盒估算'}</span></div>
        <div class="unit-name">${esc(t.zhName || t.name)}</div>
        <div class="unit-meta"><span>基础 ${t.baseSpd} + 武器 ${t.equipSpd}${t.summonSpd ? ` + 神器 ${t.summonSpd}` : ''}</span></div>
      </div>
    `).join('');

    const warnBlocks = [
      ...(sim?.risks || [...p.hardWarnings, ...p.speedWarnings]),
      ...(p.unverifiedItems || []),
    ].map((w) => `<div class="warn-banner">⚠ ${esc(w)}</div>`).join('');

    const fixesHtml = (draft.speedFixes || []).length > 0
      ? draft.speedFixes.map((f, i) => `
          <div class="speed-fix-card">
            <div>
              <strong>调速预览 ${i + 1}：${esc(f.title)}</strong>
              <div style="color:var(--muted);margin-top:2px;">速度改善 +${f.spdGain}（${f.stillNeed > 0 ? `仍差 ${f.stillNeed} 速` : '已达成先手'}） · 有效攻/魔变化 ${f.offDiff >= 0 ? `+${f.offDiff}` : f.offDiff}</div>
            </div>
            ${!draft.readonly ? `<button type="button" class="btn-primary" data-apply-speed-fix="${i}">应用到当前草稿</button>` : ''}
          </div>
        `).join('')
      : '<div class="status-msg">当前无主动抢速冲突或无可用未锁定调速替换武器。</div>';

    return `
      <div class="sub-tab-body">
        <div class="pill-row">${coveredHtml}${missingHtml}</div>
        <div class="turn-order-strip">${turnOrderHtml}</div>
        ${warnBlocks}
        <div class="section-title" style="font-size:12.5px;margin-top:4px;">最小调速预览（仅调整未锁定武器，不自动修改草稿）</div>
        ${fixesHtml}
        <ul class="reason-list">${(p.reasons || []).map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      </div>
    `;
  }

  // 3) 方案差异（草稿 A vs 草稿 B / 原队）
  if (state.activeSubTab === 'diff') {
    const others = state.drafts.filter((d) => d.id !== draft.id);
    if (others.length === 0) {
      return '<div class="empty-state">点击顶栏「＋复制草稿」创建另一份草稿后，即可在此并列对照各项明细差异。</div>';
    }
    const target = others.find((d) => d.id === state.compareTargetDraftId) || others[0];
    state.compareTargetDraftId = target.id;
    const tp = target.evaluated;
    const curDmg = (p && p.simulation) ? p.simulation.totalEstDamage : 0;
    const tgtDmg = (tp && tp.simulation) ? tp.simulation.totalEstDamage : 0;
    const comparable = sim?.turns.length && tp?.simulation?.turns.length === sim.turns.length &&
      !sim.conflicts.length && !tp.simulation.conflicts.length;
    const diffPct = comparable && tgtDmg > 0 ? Number((((curDmg - tgtDmg) / tgtDmg) * 100).toFixed(1)) : null;

    const signed = (v) => `<span class="${v === 0 ? 'delta-flat' : v > 0 ? 'delta-up' : 'delta-down'}">${v > 0 ? '+' : ''}${v.toLocaleString()}</span>`;
    const turnDiff = comparable ? `<table class="boss-turn-table">
      <thead><tr><th>回合</th><th>${esc(target.name)}</th><th>${esc(draft.name)}</th><th>本回合差值</th><th>累计差值</th></tr></thead>
      <tbody>${sim.turns.map((t, idx) => {
        const base = tp.simulation.turns[idx];
        return `<tr><td>T${t.turn}</td><td>${base.turnDamage.toLocaleString()}</td><td>${t.turnDamage.toLocaleString()}</td>
          <td>${signed(t.turnDamage - base.turnDamage)}</td><td>${signed(t.cumulativeDamage - base.cumulativeDamage)}</td></tr>`;
      }).join('')}</tbody></table>` : '<div class="warn-banner">请先补齐空队或解决排轴冲突，再比较输出。</div>';

    const charDiffRows = [0, 1, 2, 3, 4].map((i) => {
      const cA = p && p.characters.find((x) => x.position === i + 1);
      const cB = tp && tp.characters.find((x) => x.position === i + 1);
      const nameA = cA ? `${displayUnitName(cA)} (${cA.finalSpd}速)` : '空槽';
      const nameB = cB ? `${displayUnitName(cB)} (${cB.finalSpd}速)` : '空槽';
      const changed = (cA ? cA.characterId : 0) !== (cB ? cB.characterId : 0);
      return `<tr><td>${i + 1}号位</td><td>${esc(nameB)}</td><td style="${changed ? 'color:var(--accent);font-weight:700;' : ''}">${esc(nameA)}${changed ? ' (变动)' : ''}</td></tr>`;
    }).join('');

    return `
      <div class="sub-tab-body">
        <div class="section-head">
          <span>当前草稿 <strong>${esc(draft.name)}</strong> 对比对象：</span>
          <select id="sd-diff-target">${others.map((o) => `<option value="${esc(o.id)}"${o.id === target.id ? ' selected' : ''}>${esc(o.name)}</option>`).join('')}</select>
        </div>
        ${comparable ? `<div class="baseline-bar">
          <div class="kpi-box"><div class="kpi-label">累计输出指数差</div><div class="kpi-val">${signed(curDmg - tgtDmg)} ${formatSignedPct(diffPct)}</div></div>
          <div class="kpi-box"><div class="kpi-label">单回合峰值对比</div><div class="kpi-val">${Number(sim.peakTurnDamage || 0).toLocaleString()} (T${sim.peakTurn || 1}) vs ${Number(tp.simulation.peakTurnDamage || 0).toLocaleString()} (T${tp.simulation.peakTurn || 1})</div></div>
          <div class="kpi-box"><div class="kpi-label">${sim.targetHp > 0 ? '首次击杀回合对比' : '首回合 (1T) 输出差'}</div><div class="kpi-val">${sim.targetHp > 0 ? `${sim.killTurn ? `T${sim.killTurn}` : '未达线'} vs ${tp.simulation.killTurn ? `T${tp.simulation.killTurn}` : '未达线'}` : signed((sim.firstTurnDamage || 0) - (tp.simulation.firstTurnDamage || 0))}</div></div>
          <div class="kpi-box"><div class="kpi-label">神绊 / 总段数对比</div><div class="kpi-val">${sim.burstCount}次/${sim.totalHitCount}段 vs ${tp.simulation.burstCount}次/${tp.simulation.totalHitCount}段</div></div>
        </div>` : ''}
        ${turnDiff}
        <table class="boss-turn-table">
          <thead><tr><th style="width:70px;">站位</th><th>${esc(target.name)}</th><th>${esc(draft.name)}</th></tr></thead>
          <tbody>${charDiffRows}</tbody>
        </table>
      </div>
    `;
  }

  // 4) 培养潜力（同队满练假设 vs 同队当前练度）
  const m = draft.metrics;
  const potPlan = m && m.potDraft;
  const hints = (potPlan && potPlan.upgradeHints) || (p && p.upgradeHints) || [];
  const missingMax = p ? p.characters.filter((c) => c.hasRealMaxStats === false).map((c) => displayUnitName(c)) : [];
  return `
    <div class="sub-tab-body">
      <div class="status-msg">同队养成增幅（本队满练假设 ÷ 本队当前练度）：${formatSignedPct(m ? m.growthGainPct : null)}</div>
      ${missingMax.length ? `<div class="warn-banner">缺少满练度模型的角色（未冒充满练度，按当前面板估算）：${esc(missingMax.join('、'))}</div>` : ''}
      ${hints.length ? `<ul class="reason-list">${hints.map((h) => `<li>${esc(h)}</li>`).join('')}</ul>` : '<div class="status-msg">当前草稿成员练度已接近满级，或尚未选择低练度角色。</div>'}
    </div>
  `;
}

function renderMainContent() {
  const box = $('sd-content');
  const draft = getActiveDraft();
  if (!draft) {
    box.innerHTML = '<div class="empty-state">请先点击顶栏「同步阵容」。</div>';
    return;
  }

  const p = draft.evaluated;
  const charByPos = new Map(((p && p.characters) || []).map((c) => [c.position, c]));
  const lockedEqSet = new Set(draft.lockedEquipCds || []);

  // 5 个魂友槽（支持空槽直接选人、左右交换站位、保留其余4人装备、锁定单把武器、点击看原文）
  const charCardsHtml = [1, 2, 3, 4, 5].map((pos) => {
    const c = charByPos.get(pos) || null;
    if (!c) {
      return `
        <div class="unit-card is-empty">
          <div class="unit-top">
            <span class="unit-pos">${pos}号位${pos === 1 ? '·队长' : ''}</span>
            <span class="tag">空槽</span>
          </div>
          <div style="color:var(--muted);font-size:12px;text-align:center;margin:14px 0;">未上阵魂友</div>
          <select class="unit-swap-select" data-swap-char-pos="${pos}"${draft.readonly ? ' disabled' : ''}>
            ${buildCharOptionsHtml(0)}
          </select>
        </div>
      `;
    }

    const titleName = displayUnitName(c);
    const subName = c.zhName && c.zhName !== c.name ? c.name : '';
    const eqs = Array.isArray(c.equips) ? c.equips : [null, null, null];
    const eqSpdSum = eqs.filter(Boolean).reduce((acc, e) => acc + Number(e.spd || 0), 0);
    const ringCount = (c.ringSlots || []).filter((s) => s.unlocked && s.effectId > 0).length;
    const ringUnlocked = (c.ringSlots || []).filter((s) => s.unlocked).length;

    const eqSlotsHtml = eqs.map((_, eqIdx) => {
      const e = eqs[eqIdx] || null;
      const isLocked = e && lockedEqSet.has(String(e.equipmentCd));
      const eqTitle = e ? (e.zhName || e.name) : '空武器槽';
      return `
        <div class="equip-slot-item">
          <div class="equip-slot-top">
            ${e ? equipAvatarHtml(e.iconPath, e.attrName) : '<div class="equip-avatar">空</div>'}
            <div class="equip-slot-info">
              <div class="equip-slot-name${e ? ' clickable-name' : ''}" ${e ? `data-inspect-eq="${c.characterId}:${eqIdx}"` : ''} title="${esc(eqTitle)}">
                ${esc(eqTitle)}
                ${e && e.sameWeapon ? '<span class="tag tag-green" style="padding:0 3px;font-size:10px;">得意</span>' : ''}
                ${e && e.utilityBadge ? `<span class="tag tag-gold" style="padding:0 3px;font-size:10px;">${esc(e.utilityBadge)}</span>` : ''}
              </div>
              <div class="equip-slot-stats">${e ? `速+${e.spd} · 攻${e.atk}/魔${e.matk}` : '未装备（可手动选择）'}</div>
            </div>
            ${e && !draft.readonly ? `<button type="button" class="mini-btn${isLocked ? ' locked-on' : ''}" data-lock-eq="${esc(e.equipmentCd)}" title="锁定此武器，调速建议绝不拆走">${isLocked ? '🔒' : '🔓'}</button>` : ''}
          </div>
          <select class="unit-swap-select" data-swap-eq-char="${c.characterId}" data-swap-eq-idx="${eqIdx}"${draft.readonly || isLocked ? ' disabled' : ''}>
            ${buildEquipOptionsHtml(e ? e.equipmentCd : '')}
          </select>
        </div>
      `;
    }).join('');

    return `
      <div class="unit-card">
        <div class="unit-top">
          <span class="unit-pos">${pos}号位${pos === 1 ? '·队长' : ''}</span>
          <div class="slot-move-row">
            ${!draft.readonly && pos > 1 ? `<button type="button" class="mini-btn" data-move-pos="${pos}:-1" title="与左侧交换站位">←</button>` : ''}
            ${!draft.readonly && pos < 5 ? `<button type="button" class="mini-btn" data-move-pos="${pos}:1" title="与右侧交换站位">→</button>` : ''}
            <span class="tag tag-blue">${esc(c.attrName)}·${esc(c.damageKindLabel)}</span>
          </div>
        </div>
        <div class="unit-head-row">
          ${avatarHtml(c.iconPath, c.attrName)}
          <div class="unit-head-text">
            <div class="unit-name clickable-name" data-inspect-char="${c.characterId}" title="点击查看技能原文">${esc(titleName)}</div>
            ${subName ? `<div class="unit-subname" title="${esc(subName)}">${esc(subName)}</div>` : ''}
          </div>
        </div>
        <div class="unit-meta">
          <span>Lv.${c.level} · 有效攻 <strong>${Number(c.effectiveOffStat || 0).toLocaleString()}</strong></span>
          <span title="基础${c.baseSpd} + 武器${c.equipSpd} + 神器${c.summonSpd}">总速 <strong>${c.finalSpd}</strong></span>
        </div>
        <div class="unit-tags">
          ${c.badge ? `<span class="tag tag-gold">${esc(c.badge)}</span>` : ''}
          ${(c.tags || []).slice(0, 3).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}
        </div>
        <select class="unit-swap-select" data-swap-char-pos="${pos}"${draft.readonly ? ' disabled' : ''}>
          ${buildCharOptionsHtml(c.characterId)}
        </select>

        <div class="unit-subblock">
          <div class="unit-subblock-head"><span>洗练词条</span><span>已装 ${ringCount}/${ringUnlocked || (c.ringSlots || []).length}</span></div>
          <div class="ring-slot-list">${ringSlotsHtml(c.ringSlots)}</div>
        </div>

        <div class="unit-subblock">
          <div class="unit-subblock-head"><span>武器槽 (${c.equipCount}/3)</span><span style="color:var(--accent);">武器速 +${eqSpdSum}</span></div>
          ${eqSlotsHtml}
        </div>
      </div>
    `;
  }).join('');

  // 主副神器区（可折叠，默认支持跨属性对比）
  const sumByPos = new Map(((p && p.summons) || []).map((s) => [s.position, s]));
  const summonCardsHtml = [1, 2, 3, 4, 5].map((pos) => {
    const s = sumByPos.get(pos) || null;
    const titleName = s ? displayUnitName(s) : '空神器槽';
    return `
      <div class="summon-card${pos === 1 ? ' is-main' : ''}">
        <div class="unit-top">
          <span class="unit-pos">${pos === 1 ? '★ 主神器' : `副神器 ${pos - 1}`}</span>
          ${s ? `<span class="tag${s.sameAttr ? ' tag-green' : ' tag-gold'}">${esc(s.attrName)}${!s.sameAttr ? '·异色' : ''}</span>` : '<span class="tag">空</span>'}
        </div>
        <div class="unit-head-row">
          ${s ? avatarHtml(s.iconPath, s.attrName, true) : '<div class="unit-avatar sm">空</div>'}
          <div class="unit-head-text">
            <div class="unit-name${s ? ' clickable-name' : ''}" ${s ? `data-inspect-summon="${pos}"` : ''} title="${esc(titleName)}">${esc(titleName)}</div>
            ${s ? `<div class="unit-subname">攻${s.atk}/魔${s.matk} · 速${s.spd}</div>` : ''}
          </div>
        </div>
        <select class="unit-swap-select" data-swap-summon-pos="${pos}"${draft.readonly ? ' disabled' : ''}>
          ${buildSummonOptionsHtml(s ? s.summonId : 0)}
        </select>
      </div>
    `;
  }).join('');

  const warnCount = (p?.simulation?.risks.length || 0) + (p?.unverifiedItems.length || 0);

  box.innerHTML = `
    ${renderDualMetricBar(draft)}

    <section class="section-card">
      <div class="section-head">
        <span class="section-title">魂友编队 · 洗练词条 · 武器槽（${draft.readonly ? '只读基准原队' : '手动换人默认保留其余 4 人装备，点击名称查看技能原文'}）</span>
        <div class="pill-row">
          ${p ? `<span class="tag tag-blue">${esc(p.dominantAttrName)}${esc(p.dominantDamageLabel)}</span>` : ''}
          ${p ? `<span class="tag tag-gold">技能综合倍率 ×${p.totalMultiplier}</span>` : ''}
        </div>
      </div>
      <div class="char-grid">${charCardsHtml}</div>
    </section>

    <details class="section-card" ${state.summonsExpanded ? 'open' : ''} id="sd-summon-details">
      <summary class="section-title" style="cursor:pointer;">主副神器配置（点击展开/折叠 · 神器不限物理/魔法，默认支持跨属性副神器对比）</summary>
      <div class="summon-grid" style="margin-top:8px;">${summonCardsHtml}</div>
    </details>

    <section class="section-card">
      <div class="sub-tabs-head">
        <button type="button" class="sub-tab-btn${state.activeSubTab === 'timeline' ? ' active' : ''}" data-sub-tab="timeline">回合排轴（默认）</button>
        <button type="button" class="sub-tab-btn${state.activeSubTab === 'check' ? ' active' : ''}" data-sub-tab="check">队伍检查与调速${warnCount ? ` (${warnCount})` : ''}</button>
        <button type="button" class="sub-tab-btn${state.activeSubTab === 'diff' ? ' active' : ''}" data-sub-tab="diff">方案差异对比</button>
        <button type="button" class="sub-tab-btn${state.activeSubTab === 'growth' ? ' active' : ''}" data-sub-tab="growth">培养潜力</button>
      </div>
      ${renderSubTabContent(draft)}
    </section>
  `;

  // 折叠记忆
  const sumDetails = $('sd-summon-details');
  if (sumDetails) sumDetails.addEventListener('toggle', () => { state.summonsExpanded = sumDetails.open; });

  // 切换分析页
  for (const btn of box.querySelectorAll('[data-sub-tab]')) {
    btn.addEventListener('click', () => {
      state.activeSubTab = btn.dataset.subTab;
      renderMainContent();
    });
  }

  // 点击查看技能原文
  for (const el of box.querySelectorAll('[data-inspect-char]')) {
    el.addEventListener('click', () => {
      const cid = Number(el.dataset.inspectChar);
      const ch = p && p.characters.find((x) => x.characterId === cid);
      if (ch) openSkillsModal(displayUnitName(ch), ch.skills);
    });
  }
  for (const el of box.querySelectorAll('[data-inspect-eq]')) {
    el.addEventListener('click', () => {
      const [cidStr, idxStr] = el.dataset.inspectEq.split(':');
      const ch = p && p.characters.find((x) => x.characterId === Number(cidStr));
      const eq = ch && ch.equips && ch.equips[Number(idxStr)];
      if (eq) openSkillsModal(eq.zhName || eq.name, eq.skills);
    });
  }
  for (const el of box.querySelectorAll('[data-inspect-summon]')) {
    el.addEventListener('click', () => {
      const pos = Number(el.dataset.inspectSummon);
      const s = sumByPos.get(pos);
      if (s) openSkillsModal(displayUnitName(s), s.skills);
    });
  }

  // 交换站位
  for (const btn of box.querySelectorAll('[data-move-pos]')) {
    btn.addEventListener('click', async () => {
      const [posStr, deltaStr] = btn.dataset.movePos.split(':');
      const idxA = Number(posStr) - 1;
      const idxB = idxA + Number(deltaStr);
      if (idxB < 0 || idxB > 4) return;
      if (mutateDraft(draft, (d) => {
        const tmp = d.characterIds[idxA];
        d.characterIds[idxA] = d.characterIds[idxB];
        d.characterIds[idxB] = tmp;
      })) {
        await evaluateAllDrafts();
      }
    });
  }

  // 手动换人（严格保留其余 4 人装备！）
  for (const sel of box.querySelectorAll('[data-swap-char-pos]')) {
    sel.addEventListener('change', async () => {
      const posIdx = Number(sel.dataset.swapCharPos) - 1;
      const newCid = Number(sel.value || 0);
      const dupIdx = newCid > 0 ? draft.characterIds.indexOf(newCid) : -1;
      const departing = draft.characterIds[posIdx];
      if (dupIdx < 0 && departing && (draft.equipmentsByCharId[departing] || []).some((cd) => draft.lockedEquipCds.includes(cd))) {
        setStatus('请先解锁该魂友的武器，再替换或移除魂友。', 'err');
        renderMainContent();
        return;
      }
      if (mutateDraft(draft, (d) => {
        const oldCid = d.characterIds[posIdx];
        if (dupIdx >= 0 && dupIdx !== posIdx) {
          // 若选了队内已在其他槽位的角色，直接互换站位
          d.characterIds[dupIdx] = oldCid;
          d.characterIds[posIdx] = newCid;
        } else {
          d.characterIds[posIdx] = newCid;
          if (newCid > 0) d.equipmentsByCharId[newCid] = d.equipmentsByCharId[oldCid] || [];
          if (oldCid && oldCid !== newCid) {
            delete d.equipmentsByCharId[oldCid];
            for (const row of Object.values(d.turnPlan)) delete row[oldCid];
          }
        }
      })) {
        await evaluateAllDrafts();
      }
    });
  }

  // 手动换神器
  for (const sel of box.querySelectorAll('[data-swap-summon-pos]')) {
    sel.addEventListener('change', async () => {
      const posIdx = Number(sel.dataset.swapSummonPos) - 1;
      const newSid = Number(sel.value || 0);
      const dupIdx = newSid > 0 ? draft.summonIds.indexOf(newSid) : -1;
      if (mutateDraft(draft, (d) => {
        const oldSid = d.summonIds[posIdx];
        if (dupIdx >= 0 && dupIdx !== posIdx) {
          d.summonIds[dupIdx] = oldSid;
        }
        d.summonIds[posIdx] = newSid;
      })) {
        await evaluateAllDrafts();
      }
    });
  }

  // 锁定/解锁单把武器
  for (const btn of box.querySelectorAll('[data-lock-eq]')) {
    btn.addEventListener('click', () => {
      const cd = String(btn.dataset.lockEq || '');
      if (!cd || draft.readonly) return;
      mutateDraft(draft, (d) => {
        const idx = d.lockedEquipCds.indexOf(cd);
        if (idx >= 0) d.lockedEquipCds.splice(idx, 1);
        else d.lockedEquipCds.push(cd);
      });
      evaluateAllDrafts();
    });
  }

  // 手动换武器（若被队内另一名角色占用，弹窗让玩家确认互换还是取消！）
  for (const sel of box.querySelectorAll('[data-swap-eq-char]')) {
    sel.addEventListener('change', async () => {
      const targetCid = Number(sel.dataset.swapEqChar);
      const eqIdx = Number(sel.dataset.swapEqIdx);
      const newCd = String(sel.value || '');

      let conflictOwner = null;
      let conflictSlot = -1;
      if (newCd) {
        for (const [cidStr, list] of Object.entries(draft.equipmentsByCharId)) {
          const hit = (list || []).indexOf(newCd);
          if (hit >= 0 && !(Number(cidStr) === targetCid && hit === eqIdx)) {
            conflictOwner = Number(cidStr);
            conflictSlot = hit;
            break;
          }
        }
      }

      if (newCd && draft.lockedEquipCds.includes(newCd)) {
        setStatus('这把武器已锁定，请先在原槽解锁。', 'err');
        renderMainContent();
        return;
      }
      if (conflictOwner !== null) {
        const ownerChar = p && p.characters.find((x) => x.characterId === conflictOwner);
        const ownerName = ownerChar ? displayUnitName(ownerChar) : `魂友#${conflictOwner}`;
        const okSwap = window.confirm(`该武器当前正装备在「${ownerName}」第 ${conflictSlot + 1} 槽。\n点「确定」将两人的该槽武器互换；点「取消」保留原状。`);
        if (!okSwap) {
          renderMainContent();
          return;
        }
      }

      if (mutateDraft(draft, (d) => {
        if (!Array.isArray(d.equipmentsByCharId[targetCid])) d.equipmentsByCharId[targetCid] = ['', '', ''];
        const oldCd = d.equipmentsByCharId[targetCid][eqIdx] || '';
        if (conflictOwner !== null) {
          d.equipmentsByCharId[conflictOwner][conflictSlot] = oldCd;
        }
        d.equipmentsByCharId[targetCid][eqIdx] = newCd;
      })) {
        await evaluateAllDrafts();
      }
    });
  }

  // 回合排轴：手动点选某回合某角色技能/武器
  for (const sel of box.querySelectorAll('[data-plan-turn]')) {
    sel.addEventListener('change', async () => {
      const turn = Number(sel.dataset.planTurn);
      const cid = Number(sel.dataset.planChar);
      const actId = String(sel.value || '');
      if (mutateDraft(draft, (d) => {
        if (!d.turnPlan[turn]) d.turnPlan[turn] = {};
        if (actId) d.turnPlan[turn][cid] = actId;
        else delete d.turnPlan[turn][cid];
      })) {
        await evaluateAllDrafts();
      }
    });
  }

  $('btn-optimize-turns')?.addEventListener('click', () => previewOptimizedTurns(draft));

  $('btn-clear-absent')?.addEventListener('click', async () => {
    if (mutateDraft(draft, (d) => {
      for (const row of Object.values(d.turnPlan)) {
        for (const id of Object.keys(row)) {
          if (!p.characters.some((c) => c.characterId === Number(id))) delete row[id];
        }
      }
    })) await evaluateAllDrafts();
  });

  const clearPlanBtn = $('btn-clear-turn-plan');
  if (clearPlanBtn) {
    clearPlanBtn.addEventListener('click', async () => {
      if (mutateDraft(draft, (d) => { d.turnPlan = {}; })) {
        await evaluateAllDrafts();
      }
    });
  }

  // 应用最小调速预览
  for (const btn of box.querySelectorAll('[data-apply-speed-fix]')) {
    btn.addEventListener('click', async () => {
      const fix = draft.speedFixes[Number(btn.dataset.applySpeedFix)];
      if (!fix || !fix.action) return;
      if (mutateDraft(draft, (d) => {
        const { charId, slotIdx, newEquipmentCd } = fix.action;
        if (!Array.isArray(d.equipmentsByCharId[charId])) d.equipmentsByCharId[charId] = ['', '', ''];
        d.equipmentsByCharId[charId][slotIdx] = newEquipmentCd;
      })) {
        await evaluateAllDrafts();
        setStatus(`已将调速预览应用到「${draft.name}」`, 'ok');
      }
    });
  }

  // 差异对比页切换目标草稿
  const diffSel = $('sd-diff-target');
  if (diffSel) {
    diffSel.addEventListener('change', async () => {
      state.compareTargetDraftId = diffSel.value;
      await evaluateAllDrafts();
    });
  }

  hydrateAvatars(box);
}

async function previewOptimizedTurns(draft) {
  if (state.busy || draft.readonly || !draft.evaluated) return;
  const version = state.reqVersion;
  const button = $('btn-optimize-turns');
  const before = draft.evaluated.simulation;
  button.disabled = true;
  button.textContent = '正在试排…';
  try {
    const response = await window.smartDeckApi.optimizeTurns(draft.evaluated, readBossConfig(draft.turnPlan));
    if (version !== state.reqVersion || draft !== getActiveDraft()) return;
    if (!response?.ok) throw new Error(response?.error || '试排失败');
    const { simulation, gain, trials, changes, turnPlan } = response.result;
    const rows = changes.map((c) => `<tr>
      <td>T${c.turn} · ${esc(c.name)}</td><td>${esc(c.from)}</td>
      <td>${esc(c.to)}${c.automatic ? '（自动联动）' : ''}</td>
    </tr>`).join('');
    showModal(`智能排轴 · ${draft.name}`, `
      <div class="section-title">${before.turnsCount}T 累计指数　${before.totalEstDamage.toLocaleString()} → ${simulation.totalEstDamage.toLocaleString()}
        <span class="delta-up">+${gain.toLocaleString()}</span></div>
      <div>首回合 ${before.firstTurnDamage.toLocaleString()} → ${simulation.firstTurnDamage.toLocaleString()}　神绊 ${before.burstCount} → ${simulation.burstCount} 次</div>
      ${rows ? `<table class="plan-grid-table"><thead><tr><th>行动</th><th>原计划</th><th>试排结果</th></tr></thead><tbody>${rows}</tbody></table>`
        : '<div>保留现有手动格的条件下，本轮未找到更高的累计输出。</div>'}
      <div class="status-msg">试算 ${trials} 次，仅比较输出指数。应用后，建议动作会成为手动格，自动联动的格子仍由模拟器选技。可撤销，仅影响本地草稿。</div>`,
      gain > 0 ? '<button class="btn-primary" id="btn-use-turns">应用到当前草稿</button>' : '');
    $('btn-use-turns')?.addEventListener('click', async () => {
      closeModal();
      if (version !== state.reqVersion || draft !== getActiveDraft()) return;
      if (mutateDraft(draft, (d) => { d.turnPlan = turnPlan; })) await evaluateAllDrafts();
    });
  } catch (err) {
    if (version === state.reqVersion) setStatus(err.message, 'err');
  } finally {
    button.disabled = false;
    button.textContent = '智能排轴预览';
  }
}

function openPreviewWriteModal() {
  const draft = getActiveDraft();
  const orig = getOriginalDraft();
  if (!draft || !draft.evaluated || !state.deckId || state.busy) return;
  const capturedCtx = {
    slotId: state.slotId,
    deckId: state.deckId,
    accountKey: String((state.accountIdentity && state.accountIdentity.accountKey) || '').trim(),
    region: String((state.accountIdentity && state.accountIdentity.region) || '').trim(),
    reqVersion: state.reqVersion,
  };
  if (!capturedCtx.accountKey) {
    setStatus('写入已阻止：尚未确认当前账号身份，请先点击「同步阵容」后再试', 'err');
    return;
  }
  const p = draft.evaluated;
  const targetDeck = state.decks.find((d) => d.deckId === capturedCtx.deckId);
  const deckName = targetDeck ? targetDeck.name : `编队 #${capturedCtx.deckId}`;
  const reg = capturedCtx.region;

  const origCharIds = orig ? orig.characterIds : [0, 0, 0, 0, 0];
  const diffLines = [0, 1, 2, 3, 4].map((i) => {
    const newC = p.characters.find((x) => x.position === i + 1);
    const oldCid = origCharIds[i];
    const oldObj = state.charCatalog.find((x) => x.characterId === oldCid);
    const oldName = oldObj ? oldObj.name : '空槽';
    const newName = newC ? displayUnitName(newC) : '空槽';
    const changed = (newC ? newC.characterId : 0) !== oldCid;
    return `<div>${i + 1}号位：${esc(oldName)} → <strong style="${changed ? 'color:var(--accent)' : ''}">${esc(newName)}</strong></div>`;
  }).join('');

  const potentialWarn = $('sd-mode').value === 'potential'
    ? '<div class="warn-banner">注意：当前预览处于「满练度假设」，写入游戏后将按账号内角色当前实际练度生效。排轴计划与假设练度仅保存本地。</div>'
    : '';

  showModal(
    `写入前差异预览 · ${deckName}`,
    `
      <div>目标区服/编队：<strong>${esc(reg || '当前窗口')} · ${esc(deckName)}</strong></div>
      <div>写入内容：魂友 ${p.characters.length} 名 / 神器 ${p.summons.length} 个 / 武器 ${p.equipments.length} 件（写入前自动备份原队快照，写入后回读核对）</div>
      ${potentialWarn}
      <div class="skill-raw-item">${diffLines}</div>
    `,
    `<button type="button" id="btn-cancel-write">取消</button><button type="button" class="btn-success" id="btn-confirm-write">确认备份并写入游戏</button>`
  );

  $('btn-cancel-write').addEventListener('click', closeModal);
  $('btn-confirm-write').addEventListener('click', async () => {
    closeModal();
    await executeWriteToGame(draft, capturedCtx);
  });
}

async function executeWriteToGame(draft, capturedCtx) {
  const p = draft && draft.evaluated;
  if (!p || state.busy) return;
  const currentAccountKey = String((state.accountIdentity && state.accountIdentity.accountKey) || '').trim();
  const currentRegion = String((state.accountIdentity && state.accountIdentity.region) || '').trim();
  if (
    !capturedCtx ||
    !capturedCtx.accountKey ||
    !capturedCtx.slotId ||
    !capturedCtx.deckId ||
    state.slotId !== capturedCtx.slotId ||
    state.deckId !== capturedCtx.deckId ||
    currentAccountKey !== capturedCtx.accountKey ||
    currentRegion !== capturedCtx.region ||
    state.reqVersion !== capturedCtx.reqVersion
  ) {
    setStatus('写入已中止：预览期间游戏窗口、目标编队、账号或区服已发生变化，请重新同步并预览后再写入', 'err');
    return;
  }
  state.busy = true;
  updateButtons();
  setStatus('正在备份原编队快照、原子写入并回读核对…');
  try {
    const res = await window.smartDeckApi.applyPlan(capturedCtx.slotId, {
      deckId: capturedCtx.deckId,
      characters: p.writePayload.characters,
      summons: p.writePayload.summons,
      equipments: p.writePayload.equipments,
      expectedAccountKey: capturedCtx.accountKey,
      expectedRegion: capturedCtx.region,
    });
    if (!res || !res.ok) throw new Error((res && res.error) || '写入失败');
    const verified = res.result && res.result.verified !== false;
    setStatus((res.result && res.result.summary) || '写入完成', verified ? 'ok' : 'err');
  } catch (err) {
    setStatus(`写入失败：${err && err.message ? err.message : String(err)}`, 'err');
  } finally {
    state.busy = false;
    updateButtons();
  }
}

// 静态事件绑定
$('btn-sd-modal-close').addEventListener('click', closeModal);
$('sd-modal-mask').addEventListener('click', (e) => { if (e.target === $('sd-modal-mask')) closeModal(); });

$('sd-slot-select').addEventListener('change', (e) => {
  state.slotId = e.target.value;
  state.deckId = 0;
  state.selectedEventId = 0;
  state.drafts = [];
  syncRoster(0, true);
});

$('sd-deck-select').addEventListener('change', (e) => {
  state.deckId = Number(e.target.value || 0);
  initDraftsFromCurrentDeck(true);
});

$('sd-event-select').addEventListener('change', (e) => {
  state.selectedEventId = Number(e.target.value || 0);
  syncRoster(state.selectedEventId, false);
});

for (const id of [...targetFields, 'sd-strict-summon-attr']) {
  $(id).addEventListener('change', () => {
    if (state.drafts.length > 0) evaluateAllDrafts();
  });
}

for (const btn of document.querySelectorAll('#sd-lock-pos .pill-btn')) {
  btn.addEventListener('click', () => { btn.dataset.on = String(btn.dataset.on !== 'true'); });
}

$('btn-sd-sync').addEventListener('click', () => syncRoster(state.selectedEventId, false));
$('btn-sd-import-cur').addEventListener('click', () => initDraftsFromCurrentDeck(false));
$('btn-sd-new-empty').addEventListener('click', createEmptyDraft);
$('btn-sd-dup').addEventListener('click', duplicateActiveDraft);
$('btn-sd-recommend').addEventListener('click', generateReferenceDrafts);
$('btn-sd-save-local').addEventListener('click', saveDraftsToLocal);
$('btn-sd-preview-write').addEventListener('click', openPreviewWriteModal);

$('btn-sd-undo').addEventListener('click', async () => {
  const d = getActiveDraft();
  if (!d || d.readonly || d.history.length === 0) return;
  d.future.push(snapshotDraftState(d));
  Object.assign(d, d.history.pop());
  d.dirty = true;
  await evaluateAllDrafts();
});

$('btn-sd-redo').addEventListener('click', async () => {
  const d = getActiveDraft();
  if (!d || d.readonly || d.future.length === 0) return;
  d.history.push(snapshotDraftState(d));
  Object.assign(d, d.future.pop());
  d.dirty = true;
  await evaluateAllDrafts();
});

$('btn-sd-reset').addEventListener('click', async () => {
  const d = getActiveDraft();
  const orig = getOriginalDraft();
  if (!d || d.readonly || !orig) return;
  if (mutateDraft(d, (x) => {
    x.characterIds = cloneJson(orig.characterIds);
    x.summonIds = cloneJson(orig.summonIds);
    x.equipmentsByCharId = cloneJson(orig.equipmentsByCharId);
    x.turnPlan = {};
    x.lockedEquipCds = [];
  })) {
    await evaluateAllDrafts();
    setStatus(`已将「${d.name}」重置回原队状态`, 'ok');
  }
});

init();
