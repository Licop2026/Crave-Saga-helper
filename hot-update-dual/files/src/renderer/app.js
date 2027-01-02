'use strict';

const $ = (id) => document.getElementById(id);

if (window.helperApi && window.helperApi.platform) {
  document.documentElement.dataset.platform = window.helperApi.platform;
  if (window.helperApi.platform !== 'darwin') {
    const dualBtn = $('btn-dual');
    if (dualBtn) dualBtn.title = '同屏并排双开 / 混开独立账号（Ctrl+D）';
  }
}

const TASK_KEYS = [
  'freeGemShop',
  'vipReward',
  'dailyQuiz',
  'freeGacha',
  'goldShop',
  'guildCheer',
  'dailyTraining',
  'growthQuest',
  'eventDailyQuests',
  'harvest',
  'expedition',
  'missions',
  'battlePass',
  'eventBoxGacha',
  'equipSale',
  'presents',
];
const TAB_KEYS = ['daily', 'push', 'raid', 'events', 'ring', 'deck'];

let latestState = null;
let deckSignature = '';
let eventSignature = '';
let ringBookSignature = '';
let ringUnitSignature = '';
let ringSelectedUnitId = 0;
let ringSelectedSlotNum = 0;
let ringAutoScannedKey = '';
const ringAvatarCache = new Map();
let evDailyBattlePending = false;
let evDailyPending = false;
let deckActionPending = false;
let weaponRunPending = false;
let favSkipPending = false;

function loadRingAvatar(imgEl, fallbackEl, url) {
  if (!imgEl) return;
  if (!url || !window.helperApi || typeof window.helperApi.getAssetIcon !== 'function') {
    imgEl.hidden = true;
    if (fallbackEl) fallbackEl.hidden = false;
    return;
  }
  imgEl.dataset.iconUrl = url;
  if (ringAvatarCache.has(url)) {
    const dataUrl = ringAvatarCache.get(url);
    if (dataUrl) {
      imgEl.src = dataUrl;
      imgEl.hidden = false;
      if (fallbackEl) fallbackEl.hidden = true;
    } else {
      imgEl.hidden = true;
      if (fallbackEl) fallbackEl.hidden = false;
    }
    return;
  }
  imgEl.hidden = true;
  if (fallbackEl) fallbackEl.hidden = false;
  window.helperApi
    .getAssetIcon(url, latestState?.config?.activeSlot)
    .then((dataUrl) => {
      if (dataUrl) ringAvatarCache.set(url, dataUrl);
      if (imgEl.dataset.iconUrl !== url) return;
      if (dataUrl) {
        imgEl.src = dataUrl;
        imgEl.hidden = false;
        if (fallbackEl) fallbackEl.hidden = true;
      }
    })
    .catch(() => {});
}

function renderRingUnitPicker(overview) {
  const units = (overview && overview.units) || [];
  const textEl = $('ring-unit-text');
  const avatarEl = $('ring-unit-avatar');
  const fallbackEl = $('ring-unit-fallback');
  const listEl = $('ring-unit-list');
  const searchEl = $('ring-unit-search');

  const selected = units.find((u) => u.unitId === ringSelectedUnitId) || units[0] || null;
  if (textEl) {
    textEl.textContent = selected
      ? `[${selected.attr}] ${selected.name} Lv.${selected.level}（已开${selected.unlockedCount}槽）`
      : '点击上方「刷新」加载列表';
  }
  if (fallbackEl) {
    fallbackEl.textContent = selected ? selected.attr : '?';
  }
  loadRingAvatar(avatarEl, fallbackEl, selected && selected.iconUrl);

  if (!listEl) return;
  const kw = ((searchEl && searchEl.value) || '').trim().toLowerCase();
  const filtered = kw
    ? units.filter((u) => `${u.name} ${u.attr}`.toLowerCase().includes(kw))
    : units;

  listEl.replaceChildren();
  if (filtered.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'ring-empty-tip';
    empty.textContent = units.length === 0 ? '点击上方「刷新」加载列表' : '未匹配到相关魂友/神器';
    listEl.appendChild(empty);
    return;
  }

  for (const u of filtered) {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'unit-picker-item';
    btn.dataset.selected = String(u.unitId === ringSelectedUnitId);

    const avWrap = document.createElement('span');
    avWrap.className = 'unit-picker-avatar-wrap';
    const img = document.createElement('img');
    img.className = 'unit-picker-avatar';
    img.alt = '';
    img.hidden = true;
    const fb = document.createElement('span');
    fb.className = 'unit-picker-fallback';
    fb.textContent = u.attr || '?';
    avWrap.append(img, fb);

    const meta = document.createElement('span');
    meta.className = 'unit-picker-item-meta';
    const nameEl = document.createElement('span');
    nameEl.className = 'unit-picker-item-name';
    nameEl.textContent = u.name;
    const subEl = document.createElement('span');
    subEl.className = 'unit-picker-item-sub';
    subEl.textContent = `${u.attr}属性 · Lv.${u.level} · 已开 ${u.unlockedCount} 槽`;
    meta.append(nameEl, subEl);

    btn.append(avWrap, meta);
    btn.addEventListener('click', () => {
      ringSelectedUnitId = u.unitId;
      ringSelectedSlotNum = 0;
      const sel = $('ring-install-unit');
      if (sel) sel.value = String(u.unitId);
      const menu = $('ring-unit-menu');
      const trig = $('ring-unit-trigger');
      if (menu) menu.hidden = true;
      if (trig) trig.setAttribute('aria-expanded', 'false');
      renderRingUnitPicker(latestState && latestState.ringOverview);
      renderRingSlotSelect(latestState && latestState.ringOverview);
      renderRingAbilityList(
        latestState && latestState.ringOverview,
        Boolean(latestState && latestState.runningState && latestState.runningState.running)
      );
    });

    li.appendChild(btn);
    listEl.appendChild(li);
    loadRingAvatar(img, fb, u.iconUrl);
  }
}
let deckBuilderSignature = '';
let deckBuilderSelectedId = 0;
let deckBuilderAutoScannedSlot = 0;
let saSignature = '';
let saSelectedEventId = 0;
let saSelectedStageId = 0;
let saAutoScannedSlot = 0;
const evSelectedBySlot = { 1: 0, 2: 0, 3: 0 };
const evPlanBySlot = {};
function getSlotEventPlanState(slotId, fallbackOpts = {}, state = latestState) {
  const key = [slotId, state?.activeEdition, state?.engine?.player?.accountFingerprint, evSelectedBySlot[slotId]].join(':');
  if (!evPlanBySlot[key]) {
    const fixed = fallbackOpts.pushDeckStrategy === 'fixed' && fallbackOpts.pushDeckId;
    evPlanBySlot[key] = {
      action: 'daily', dailyMax: 15, pushMax: fallbackOpts.pushMaxStages || 15,
      pushTeam: fixed ? String(fixed) : fallbackOpts.pushDeckStrategy === 'last' ? 'last' : 'counter',
      sweepDeck: 0, emptyDeck: 0, building: false,
      apReserve: Math.max(0, Math.floor(Number(fallbackOpts.apReserve) || 0)),
      allowTickets: Boolean(fallbackOpts.allowSkipTickets), zero: Boolean(fallbackOpts.onlyZeroAp),
    };
  }
  return evPlanBySlot[key];
}

function renderEventControls(state, event, plan) {
  const available = Boolean(event && !event.isScoreAttack);
  const tabs = $('ev-actions');
  tabs.hidden = !available;
  for (const button of tabs.children) {
    const action = button.dataset.action;
    button.hidden = (action === 'raid' && !event?.isRaidEvent) || (action === 'box' && !event?.isBoxEvent);
    if (button.hidden && action === plan.action) plan.action = 'daily';
  }
  const active = available ? plan.action : '';
  for (const button of tabs.children) {
    button.setAttribute('aria-pressed', String(button.dataset.action === active));
    $('btn-ev-' + button.dataset.action).hidden = button.dataset.action !== active;
  }
  $('ev-param-grid').hidden = !active || active === 'box' ||
    (active === 'raid' && eventRaidPlan(state, event).mode === 'rescue');
  $('ev-sweep-settings').hidden = $('ev-daily-limit').hidden = active !== 'daily';
  $('ev-push-team').hidden = $('ev-push-limit').hidden = active !== 'push';
  $('ev-box-settings').hidden = active !== 'box';
  renderEventRaid(state, active === 'raid' ? event : null);
  $('ev-zero-ap').checked = plan.zero;
  const decks = state.engine?.decks || [];
  const describe = d => ['G' + d.group, '#' + d.id, d.name].filter(Boolean).join(' · ') + (d.isDefault ? '（主力）' : d.empty ? '（空）' : '');
  const teams = decks.filter(d => d.hasCharacters).map(d => [describe(d), d.id]);
  const allTargets = decks.map(d => [describe(d), d.id]);
  function fill(id, rows, selected) {
    const el = $(id);
    const signature = JSON.stringify(rows);
    if (el.dataset.rows !== signature) {
      el.replaceChildren(...rows.map(([name, value]) => new Option(name, String(value))));
      el.dataset.rows = signature;
    }
    el.value = String(selected);
    syncVisualDeckPicker(el, decks);
  }
  if (!allTargets.some(([, id]) => id === plan.emptyDeck)) {
    const preferred = decks.find(d => d.empty) || decks.find(d => !d.isDefault) || decks[0];
    plan.emptyDeck = preferred ? preferred.id : 0;
  }
  fill('ev-empty-deck', [[allTargets.length ? '请选择写入编队' : '等待同步编队…', 0], ...allTargets], plan.emptyDeck);
  fill('ev-sweep-deck', [['游戏扫荡队 / 主力队', 0], ...teams], plan.sweepDeck);
  fill('ev-push-deck', [['自动选克制队', 'counter'], ['沿用上次队伍', 'last'], ...teams], plan.pushTeam);
  $('ev-boost-note').textContent = plan.building ? '正在核对并生成加成队…' :
    plan.message || (allTargets.length ? '写入前自动备份原编队快照；优先加成角色和神器，同类稀有度高的优先，不换武器。' :
      '请先进入游戏同步编队列表。');
}

$('ev-actions')?.addEventListener('click', e => {
  if (!latestState || !e.target.dataset.action) return;
  getSlotEventPlanState(latestState.config.activeSlot).action = e.target.dataset.action;
  renderStoryMiningPanel(latestState);
});
for (const [id, field] of [['ev-empty-deck','emptyDeck'], ['ev-sweep-deck','sweepDeck'], ['ev-push-deck','pushTeam']]) {
  $(id)?.addEventListener('change', e => {
    const plan = getSlotEventPlanState(latestState.config.activeSlot);
    plan[field] = field === 'pushTeam' ? e.target.value : Number(e.target.value);
    plan.message = '';
    renderStoryMiningPanel(latestState);
  });
}

// Only the selected activity uses these settings. The daily task keeps its own behavior.
const boxPlans = new Map();
function getBoxPlan(state, eventId) {
  const key = [state.config.activeSlot, state.activeEdition, state.engine?.player?.accountFingerprint, eventId].join(':');
  if (!boxPlans.has(key)) boxPlans.set(key, { strategy: 'current', max: 100, reserve: 0 });
  return boxPlans.get(key);
}
const eventRaidPlans = new Map();
function eventRaidPlan(state, event) {
  const key = [state.config.activeSlot, state.activeEdition, state.engine?.player?.accountFingerprint, event.eventId].join(':');
  const levels = (event.raidLevels || []).map(d => d.value);
  if (!eventRaidPlans.has(key)) {
    const o = state.config.options || {};
    const selected = levels.filter(d => o.raidDifficulties?.includes(d));
    eventRaidPlans.set(key, {
      mode: o.raidMode || 'rescue', max: o.raidMaxBattles || 20,
      source: o.raidRescueSource || 'all', help: o.raidAutoRescue !== false,
      levels: selected.length ? selected : levels.slice(0, 1),
    });
  }
  const plan = eventRaidPlans.get(key);
  if (levels.length && !plan.levels.length && !plan.requireSelection) plan.levels = levels.slice(0, 1);
  if (levels.length && plan.levels.some(d => !levels.includes(d))) {
    plan.levels = plan.levels.filter(d => levels.includes(d));
    plan.requireSelection = !plan.levels.length;
  }
  return plan;
}

function renderEventRaid(state, event) {
  const panel = $('ev-raid-settings');
  panel.hidden = !event?.isRaidEvent;
  if (panel.hidden) return;
  const plan = eventRaidPlan(state, event);
  $('ev-raid-mode').value = plan.mode;
  if (document.activeElement !== $('ev-raid-max')) $('ev-raid-max').value = plan.max;
  $('ev-raid-source').value = plan.source;
  $('ev-raid-help').checked = plan.help;
  $('ev-raid-source-wrap').hidden = plan.mode === 'host';
  $('ev-raid-help-wrap').hidden = plan.mode === 'rescue';
  const group = $('ev-raid-levels');
  const levels = event.raidLevels || [];
  const signature = JSON.stringify(levels);
  if (group.dataset.levels !== signature) {
    group.dataset.levels = signature;
    group.textContent = levels.length ? '' : '暂无开放难度，请刷新活动列表';
    for (const { value, label } of levels) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pill-toggle';
      button.dataset.diff = value;
      button.textContent = label || $('raid-diff-group').querySelector('[data-diff="' + value + '"]')?.textContent || '难度 ' + value;
      group.appendChild(button);
    }
  }
  for (const button of group.children) {
    const on = plan.levels.includes(Number(button.dataset.diff));
    button.dataset.on = String(on);
    button.setAttribute('aria-pressed', String(on));
  }
}

function currentEventRaid() {
  const id = selectedLaunchEvent(latestState.config.activeSlot);
  return latestState.engine?.badges?.activeEvents?.find(e => e.isRaidEvent && Number(e.eventId) === id);
}
function changeEventRaid(e) {
  const event = currentEventRaid();
  if (!event || latestState.runningState.running) return;
  const plan = eventRaidPlan(latestState, event);
  const el = e.target;
  if (el.id === 'ev-raid-mode') plan.mode = el.value;
  if (el.id === 'ev-raid-source') plan.source = el.value;
  if (el.id === 'ev-raid-help') plan.help = el.checked;
  if (el.id === 'ev-raid-max') {
    plan.max = Math.max(1, Math.min(500, Math.floor(Number(el.value) || 1)));
    el.value = plan.max;
  }
  if (el.dataset.diff) {
    const d = Number(el.dataset.diff);
    const selected = event.raidLevels.map(row => row.value).filter(value => plan.levels.includes(value));
    if (selected.includes(d) && selected.length === 1) return showToast('请至少保留一个活动难度', 'warn');
    plan.requireSelection = false;
    plan.levels = selected.includes(d) ? selected.filter(v => v !== d) : [...selected, d];
  }
  renderStoryMiningPanel(latestState);
}
$('ev-raid-settings')?.addEventListener('change', changeEventRaid);
$('ev-raid-levels')?.addEventListener('click', changeEventRaid);

const boxHints = {
  current: '按游戏设置批量抽取，抽空本箱后停止，不换箱。',
  first: '逐次单抽，本箱已出任一大奖就停，不换箱。请关闭游戏内跨箱连抽。',
  all: '逐次单抽，直到本箱大奖全部抽完，不换箱。请关闭游戏内跨箱连抽。',
  reset: '按游戏设置批量抽取，大奖抽完后允许重置。换箱时仅沿用同奖池已保存的选择。',
};

function applyTheme(theme) {
  const normalized = theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = normalized;
  const btn = $('btn-theme');
  if (btn) {
    btn.title =
      normalized === 'light'
        ? '当前：神绊圣殿瓷白（点击切换深邃星夜）'
        : '当前：深邃星夜（点击切换神绊圣殿瓷白）';
  }
}

function setPrimaryBtnState(btnId, isRunning, text) {
  const btn = $(btnId);
  if (!btn) return;
  btn.dataset.running = String(Boolean(isRunning));
  const label = btn.querySelector('.btn-text');
  if (label) {
    label.textContent = text;
  } else {
    btn.textContent = text;
  }
}

function formatNumber(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '--';
  return Number(n).toLocaleString('zh-CN');
}

function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function createLogLi(entry) {
  const li = document.createElement('li');
  const time = document.createElement('time');
  time.textContent = entry.time;
  li.append(time);

  if ([1, 2, 3, 4].includes(Number(entry.slotId))) {
    const tag = document.createElement('span');
    tag.className = 'log-slot-tag';
    tag.dataset.slot = String(entry.slotId);
    tag.textContent = `号${entry.slotId}`;
    li.append(tag);
  }

  const span = document.createElement('span');
  span.className = `log-level-${entry.level || 'info'}`;
  span.textContent = entry.text;
  li.append(span);
  return li;
}

function renderLogs(logs) {
  const list = $('log-list');
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 36;
  list.replaceChildren(...logs.map(createLogLi));
  if (nearBottom) {
    list.scrollTop = list.scrollHeight;
  }
}

function appendSingleLog(entry) {
  const list = $('log-list');
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 36;
  list.append(createLogLi(entry));
  while (list.children.length > 240) {
    list.removeChild(list.firstChild);
  }
  if (nearBottom) {
    list.scrollTop = list.scrollHeight;
  }
}

function switchTab(tabKey, persist = true) {
  const normalized = tabKey === 'mining' ? 'push' : tabKey;
  const target = TAB_KEYS.includes(normalized) ? normalized : 'daily';
  for (const k of TAB_KEYS) {
    const btn = document.querySelector(`.tab-btn[data-tab="${k}"]`);
    const panel = $(`panel-${k}`);
    if (btn) btn.setAttribute('aria-selected', String(k === target));
    if (panel) panel.hidden = k !== target;
  }
  if (tabKey === 'mining') {
    switchPushSubTab('mining');
  }
  if (persist) {
    if (target === 'raid' && latestState) renderRaidPicker();
    if (target === 'push' && latestState) renderWeaponQuestPanel(latestState);
    window.helperApi.updateConfig({ activeTab: target });
  }
  if (
    target === 'ring' &&
    latestState &&
    latestState.engine &&
    latestState.engine.connected &&
    latestState.engine.place &&
    latestState.engine.place.inGame
  ) {
    const activeSlot = latestState.config.activeSlot || 1;
    const unitType = (latestState.config.options && latestState.config.options.ringUnitType) || 'character';
    const scanKey = `${activeSlot}:${unitType}`;
    if (!latestState.ringOverview || latestState.ringOverview.unitType !== unitType || ringAutoScannedKey !== scanKey) {
      ringAutoScannedKey = scanKey;
      window.helperApi.scanRing(unitType);
    }
  }
  if (
    target === 'deck' &&
    latestState &&
    latestState.engine &&
    latestState.engine.connected &&
    latestState.engine.place &&
    latestState.engine.place.inGame
  ) {
    const activeSlot = latestState.config.activeSlot || 1;
    if (!latestState.deckOverview || deckBuilderAutoScannedSlot !== activeSlot) {
      deckBuilderAutoScannedSlot = activeSlot;
      window.helperApi.scanDecks();
    }
  }
}

function missionClaimCount(b, options) {
  return (b.receivableMissions || 0) - (options?.claimEventMissions ? 0 : b.eventMissions || 0);
}

function renderBadge(taskKey, state) {
  const badgeEl = $(`badge-${taskKey}`);
  const rowEl = document.querySelector(`.task-row[data-task="${taskKey}"]`);
  if (!badgeEl || !rowEl) return;

  const runStatus = state.runningState.taskStatuses[taskKey];
  rowEl.dataset.status = runStatus || 'idle';

  if (runStatus === 'running') {
    badgeEl.textContent = '执行中…';
    badgeEl.dataset.tone = 'highlight';
    return;
  }
  if (runStatus === 'done' && !['growthQuest','missions','expedition'].includes(taskKey)) {
    badgeEl.textContent = '已完成';
    badgeEl.dataset.tone = 'done';
    return;
  }
  const pendingLabel = { partial: '部分完成', needs_selection: '待选大奖', unconfirmed: '待核实', stopped: '已停止' }[runStatus];
  if (pendingLabel) {
    badgeEl.textContent = taskKey === 'missions' && runStatus === 'partial' ? '部分未领' : pendingLabel;
    badgeEl.dataset.tone = 'highlight';
    return;
  }
  if (runStatus === 'failed') {
    badgeEl.textContent = '失败';
    badgeEl.dataset.tone = 'error';
    return;
  }

  const b = state.engine && state.engine.badges;
  if (!b) {
    badgeEl.textContent = taskKey === 'presents' ? '可选' : '待连接';
    badgeEl.dataset.tone = '';
    return;
  }

  switch (taskKey) {
    case 'freeGemShop':
      if (b.freeShopItems > 0) {
        badgeEl.textContent = b.freeShopGems > 0 ? `可领 ${b.freeShopGems} 石` : `可领 ${b.freeShopItems} 份`;
        badgeEl.dataset.tone = 'gem';
      } else {
        badgeEl.textContent = '今日已领';
        badgeEl.dataset.tone = 'done';
      }
      break;
    case 'goldShop':
      if (b.goldShopItems > 0) {
        badgeEl.textContent = `可买 ${b.goldShopItems} 件`;
        badgeEl.dataset.tone = 'highlight';
      } else {
        badgeEl.textContent = '已买完';
        badgeEl.dataset.tone = 'done';
      }
      break;
    case 'guildCheer':
      badgeEl.textContent = b.joinedGuild ? '已入公会' : '未入公会';
      badgeEl.dataset.tone = '';
      break;
    case 'dailyTraining':
      if (b.dailyAreasRemain > 0) {
        badgeEl.textContent = `余 ${b.dailyAreasRemain} 次`;
        badgeEl.dataset.tone = 'highlight';
      } else {
        badgeEl.textContent = '今日已清';
        badgeEl.dataset.tone = 'done';
      }
      break;
    case 'harvest':
      if (b.harvestActionable) {
        badgeEl.textContent = '可抚摸/收';
        badgeEl.dataset.tone = 'highlight';
      } else {
        badgeEl.textContent = '今日已清';
        badgeEl.dataset.tone = '';
      }
      break;
    case 'expedition':
      if (b.receivableExpedition) {
        badgeEl.textContent = '可收取';
        badgeEl.dataset.tone = 'highlight';
      } else {
        badgeEl.textContent = '探索中';
        badgeEl.dataset.tone = '';
      }
      break;
    case 'missions': {
      const count = missionClaimCount(b, state.config.options);
      if (count > 0) {
        badgeEl.textContent = `可领 ${count} 项`;
        badgeEl.dataset.tone = 'highlight';
      } else {
        badgeEl.textContent = b.eventMissions > 0 ? `活动 ${b.eventMissions} 项` : '暂无可领';
        badgeEl.dataset.tone = '';
      }
      break;
    }
    case 'presents':
      if (b.presentCount > 0) {
        badgeEl.textContent = `${b.presentCount} 件待领`;
        badgeEl.dataset.tone = 'highlight';
      } else {
        badgeEl.textContent = '无礼物';
        badgeEl.dataset.tone = '';
      }
      break;
    case 'freeGacha':
      badgeEl.textContent = '0 耗石';
      badgeEl.dataset.tone = '';
      break;
    case 'vipReward':
      if (b.vipAvailable) {
        badgeEl.textContent = '可领取';
        badgeEl.dataset.tone = 'highlight';
      } else {
        badgeEl.textContent = '已领取';
        badgeEl.dataset.tone = '';
      }
      break;
    case 'dailyQuiz':
      if (b.dailyQuizAvailable) {
        badgeEl.textContent = '待答题';
        badgeEl.dataset.tone = 'highlight';
      } else {
        badgeEl.textContent = '已完成';
        badgeEl.dataset.tone = '';
      }
      break;
    case 'growthQuest': {
      const left = b.growthQuestRemain;
      const limit = b.growthQuestLimit;
      badgeEl.textContent = Number.isSafeInteger(left) && left >= 0
        ? (limit ? `余 ${left}/${limit} 次` : `余 ${left} 次`) : '待同步';
      badgeEl.dataset.tone = left === 0 ? 'done' : '';
      break;
    }
    case 'eventDailyQuests':
      badgeEl.textContent = '可选';
      badgeEl.dataset.tone = '';
      break;
    case 'battlePass':
      badgeEl.textContent = '可自动领';
      badgeEl.dataset.tone = '';
      break;
    case 'eventBoxGacha':
      badgeEl.textContent = '可选';
      badgeEl.dataset.tone = '';
      break;
    case 'equipSale':
      badgeEl.textContent = '防误卖';
      badgeEl.dataset.tone = '';
      break;
  }
}

function populateDeckSelects(activeSlot, decks, opts) {
  const sig =
    `${activeSlot}:` +
    JSON.stringify(decks) +
    `:${opts.deckId || 0}:${opts.pushDeckId || 0}:${opts.raidDeckId || 0}`;
  if (sig === deckSignature) return;
  deckSignature = sig;

  const configs = [
    ['opt-deckId', '默认日常扫荡队 / 主力队', opts.deckId || 0],
    ['opt-pushDeckId', '沿用主力编队', opts.pushDeckId || 0],
    ['opt-raidDeckId', '沿用主力编队', opts.raidDeckId || 0],
    ['sa-deck-id', '沿用主力编队', 0],
  ];

  for (const [id, defaultLabel, currentVal] of configs) {
    const sel = $(id);
    if (!sel) continue;
    sel.replaceChildren(new Option(defaultLabel, '0'));
    for (const d of decks) {
      const grp = d.group ? `Group ${d.group} · ` : '';
      const suffix = d.isDefault ? '（主力）' : '';
      sel.add(new Option(`${grp}${d.name}${suffix}`, String(d.id)));
    }
    sel.value = String(currentVal || 0);
    syncVisualDeckPicker(sel, decks);
  }
}

// ==================== VISUAL DECK PICKER WITH CHARACTER AVATARS ====================
const visualDeckPickers = new WeakMap();
let activeVisualDeckMenu = null;

function closeVisualDeckMenu() {
  if (activeVisualDeckMenu) {
    activeVisualDeckMenu.menu.hidden = true;
    activeVisualDeckMenu.trigger.setAttribute('aria-expanded', 'false');
    activeVisualDeckMenu = null;
  }
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('click', (e) => {
    if (!activeVisualDeckMenu) return;
    if (activeVisualDeckMenu.wrap.contains(e.target) || activeVisualDeckMenu.menu.contains(e.target)) return;
    closeVisualDeckMenu();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeVisualDeckMenu();
  });
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('resize', closeVisualDeckMenu);
}

function getDeckMembersList(deckObj) {
  if (!deckObj) return [];
  if (Array.isArray(deckObj.members)) return deckObj.members;
  if (Array.isArray(deckObj.characters)) return deckObj.characters;
  return [];
}

function buildAvatarRow(members) {
  const row = document.createElement('div');
  row.className = 'deck-visual-avatars';
  for (const m of (members || []).slice(0, 5)) {
    if (!m || !m.iconUrl) continue;
    const img = document.createElement('img');
    img.className = 'deck-visual-av';
    img.alt = m.name || '';
    img.title = m.name ? `${m.position ? m.position + '.' : ''}${m.name}` : '';
    img.hidden = true;
    loadRingAvatar(img, null, m.iconUrl);
    row.append(img);
  }
  return row;
}

function syncVisualDeckPicker(selectEl, decks) {
  if (!selectEl || typeof selectEl.insertAdjacentElement !== 'function' || !document.body) return;
  let state = visualDeckPickers.get(selectEl);
  if (!state) {
    const wrap = document.createElement('div');
    wrap.className = 'deck-visual-wrap';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'deck-visual-trigger';
    trigger.setAttribute('aria-haspopup', 'listbox');
    trigger.setAttribute('aria-expanded', 'false');
    const main = document.createElement('div');
    main.className = 'deck-visual-main';
    const titleEl = document.createElement('span');
    titleEl.className = 'deck-visual-title';
    const avatarsHost = document.createElement('div');
    main.append(titleEl, avatarsHost);
    const caret = document.createElement('span');
    caret.className = 'deck-visual-caret';
    caret.textContent = '▾';
    trigger.append(main, caret);
    wrap.append(trigger);

    const menu = document.createElement('div');
    menu.className = 'deck-visual-menu';
    menu.setAttribute('role', 'listbox');
    menu.hidden = true;
    document.body.append(menu);

    selectEl.hidden = true;
    selectEl.insertAdjacentElement('afterend', wrap);

    state = { wrap, trigger, titleEl, avatarsHost, menu, decks: [] };
    visualDeckPickers.set(selectEl, state);

    trigger.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (trigger.disabled) return;
      if (activeVisualDeckMenu === state) {
        closeVisualDeckMenu();
        return;
      }
      closeVisualDeckMenu();
      const map = new Map();
      for (const d of state.decks || []) {
        const did = Number(d.id || d.deckId);
        if (did > 0) map.set(String(did), d);
      }
      const items = Array.from(selectEl.options).map((opt) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'deck-visual-item';
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', String(opt.value === selectEl.value));
        const head = document.createElement('div');
        head.className = 'deck-visual-item-head';
        const lbl = document.createElement('span');
        lbl.className = 'deck-visual-item-label';
        lbl.textContent = opt.textContent || '';
        head.append(lbl);
        btn.append(head);
        const deckObj = map.get(String(opt.value));
        const members = getDeckMembersList(deckObj);
        if (members.length > 0) {
          btn.append(buildAvatarRow(members));
        } else if (deckObj) {
          const emptyTag = document.createElement('span');
          emptyTag.className = 'deck-visual-empty-tag';
          emptyTag.textContent = '无上阵魂友';
          head.append(emptyTag);
        }
        btn.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (selectEl.value !== opt.value) {
            selectEl.value = opt.value;
            selectEl.dispatchEvent(new Event('change', { bubbles: true }));
          }
          closeVisualDeckMenu();
          syncVisualDeckPicker(selectEl, state.decks);
        });
        return btn;
      });
      menu.replaceChildren(...items);
      const rect = trigger.getBoundingClientRect();
      const menuWidth = Math.max(rect.width, 240);
      menu.style.width = `${Math.min(menuWidth, window.innerWidth - 16)}px`;
      menu.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8))}px`;
      menu.hidden = false;
      const menuH = Math.min(menu.scrollHeight || 260, 290);
      const spaceBelow = window.innerHeight - rect.bottom - 10;
      if (spaceBelow >= menuH || spaceBelow >= rect.top) {
        menu.style.top = `${rect.bottom + 4}px`;
      } else {
        menu.style.top = `${Math.max(8, rect.top - menuH - 4)}px`;
      }
      trigger.setAttribute('aria-expanded', 'true');
      activeVisualDeckMenu = state;
    });
  }

  if (Array.isArray(decks)) state.decks = decks;
  state.trigger.disabled = Boolean(selectEl.disabled);
  const selectedOpt = selectEl.options[selectEl.selectedIndex] || selectEl.options[0];
  state.titleEl.textContent = selectedOpt ? selectedOpt.textContent : '请选择编队';

  const map = new Map();
  for (const d of state.decks || []) {
    const did = Number(d.id || d.deckId);
    if (did > 0) map.set(String(did), d);
  }
  const selDeck = map.get(String(selectEl.value));
  const members = getDeckMembersList(selDeck);
  const avSig = members.map((m) => `${m.characterId || 0}:${m.iconUrl || ''}`).join('|');
  if (state.avatarsHost.dataset.avSig !== avSig) {
    state.avatarsHost.dataset.avSig = avSig;
    if (members.length > 0) {
      state.avatarsHost.replaceChildren(buildAvatarRow(members));
      state.avatarsHost.hidden = false;
    } else {
      state.avatarsHost.replaceChildren();
      state.avatarsHost.hidden = true;
    }
  }
}

function populateActiveEvents(activeSlot, events, selectedEventId) {
  const sig = `${activeSlot}:` + JSON.stringify(events || []) + ':' + (selectedEventId || 0);
  if (sig === eventSignature) return;
  eventSignature = sig;

  const sel = $('opt-pushEventId');
  sel.replaceChildren(new Option('自动依次推进全部开放活动', '0'));
  for (const ev of events || []) {
    sel.add(new Option(ev.name || `当前活动`, String(ev.eventId)));
  }
  sel.value = String(selectedEventId || 0);
}

function getSlotCountFromConfig(cfg) {
  if (!cfg) return 1;
  const n = Number(cfg.slotCount);
  if (n === 4) return 4;
  if (n === 3) return 3;
  if (n === 2) return 2;
  return cfg.dualMode ? 2 : 1;
}

function getActiveSlotFromConfig(cfg) {
  const count = getSlotCountFromConfig(cfg);
  const cur = Number(cfg && cfg.activeSlot) || 1;
  return cur >= 1 && cur <= count ? cur : 1;
}

function renderDualControls(state) {
  const slotCount = getSlotCountFromConfig(state.config);
  const visibleSlots = Array.isArray(state.visibleSlots) && state.visibleSlots.length
    ? state.visibleSlots
    : Array.from({ length: slotCount }, (_, i) => i + 1);
  const visibleCount = visibleSlots.length;
  const multiMode = visibleCount >= 2;
  const activeSlot = getActiveSlotFromConfig(state.config);
  const slotsInfo = state.slots || {};

  $('btn-dual').dataset.active = String(multiMode);
  $('dual-label').textContent = visibleCount === 4 ? '四开中' : visibleCount === 3 ? '三开中' : visibleCount === 2 ? '双开中' : '多开';
  if ($('btn-mute-all')) {
    $('btn-mute-all').hidden = !multiMode;
    let allMuted = true;
    for (const sid of visibleSlots) {
      if (!slotsInfo[sid] || !slotsInfo[sid].muted) allMuted = false;
    }
    $('btn-mute-all').dataset.active = String(allMuted);
    $('mute-all-label').textContent = allMuted ? '已全静' : '全静';
  }

  $('dual-strip').hidden = !multiMode;
  if ($('pane-head-2')) $('pane-head-2').hidden = !visibleSlots.includes(2);
  if ($('dual-strip-sep-2')) $('dual-strip-sep-2').hidden = visibleCount < 3;
  if ($('pane-head-3')) $('pane-head-3').hidden = !visibleSlots.includes(3);
  if ($('dual-strip-sep-3')) $('dual-strip-sep-3').hidden = visibleCount < 4;
  if ($('pane-head-4')) $('pane-head-4').hidden = !visibleSlots.includes(4);
  $('game-slot').dataset.slotCount = String(visibleCount);
  $('dual-divider').hidden = !multiMode;
  $('dual-divider-2').hidden = visibleCount < 3;
  if ($('dual-divider-3')) $('dual-divider-3').hidden = visibleCount < 4;
  $('slot-switcher').hidden = !multiMode;
  $('slot-switcher').dataset.count = String(visibleCount);
  if ($('slot-tab-2')) $('slot-tab-2').hidden = !visibleSlots.includes(2);
  if ($('slot-tab-3')) $('slot-tab-3').hidden = !visibleSlots.includes(3);
  if ($('slot-tab-4')) $('slot-tab-4').hidden = !visibleSlots.includes(4);
  $('btn-run-dual-daily').hidden = !multiMode;
  $('btn-run-dual-daily').textContent = visibleCount === 4 ? '四号齐跑日常' : visibleCount === 3 ? '三号齐跑日常' : '双号齐跑日常';

  const overviewEl = $('multi-slot-overview');
  if (overviewEl) {
    overviewEl.hidden = !multiMode;
  }

  if (!multiMode) return;

  const overviewCards = [];

  const defaultLabels = { 1: '主号', 2: '副号', 3: '三号', 4: '四号' };
  let anyReady = false;
  for (const slotId of visibleSlots) {
    const s = slotsInfo[slotId] || {};
    const eng = s.engine || {};
    const p = eng.player;
    const rs = s.runningState || {};
    const isSelected = activeSlot === slotId;

    const head = $(`pane-head-${slotId}`);
    if (head) {
      head.dataset.active = String(isSelected);
      head.dataset.running = String(Boolean(rs.running));
    }

    const pName = p ? `${p.name} Lv.${p.level}` : ((eng.place && eng.place.label) || `账号 ${slotId}`);
    $(`pane-name-${slotId}`).textContent = pName;

    let statusText = '';
    if (rs.running) {
      const modeMap = { daily: '日常中', push: '推图中', raid: 'RAID中', mining: '挖矿中', ring: '洗练中', scoreAttack: '武斗会' };
      statusText = `● ${modeMap[rs.mode] || '运行中'}`;
    } else if (p) {
      statusText = `AP ${p.ap} · RP ${p.bp}`;
    }
    $(`pane-status-${slotId}`).textContent = statusText;
    const muteBtn = $(`pane-mute-${slotId}`);
    if (muteBtn) {
      muteBtn.dataset.muted = String(Boolean(s.muted));
      muteBtn.title = s.muted ? `账号 ${slotId} 已静音（点击开启声音）` : `账号 ${slotId} 声音开启（点击静音）`;
    }

    const tabBtn = $(`slot-tab-${slotId}`);
    if (tabBtn) {
      tabBtn.dataset.selected = String(isSelected);
      tabBtn.dataset.running = String(Boolean(rs.running));
    }
    const tabLabel = $(`slot-tab-label-${slotId}`);
    if (tabLabel) {
      tabLabel.textContent = p
        ? (visibleCount === 3 ? `${slotId}·${p.name}` : `账号 ${slotId} · ${p.name}`)
        : (visibleCount === 3 ? `账号 ${slotId}` : `账号 ${slotId} · ${defaultLabels[slotId]}`);
    }

    if (eng.connected && !rs.running) anyReady = true;

    const expReady = Boolean(eng.badges && eng.badges.receivableExpedition);
    const badges = [];
    if (rs.running) badges.push('<span class="mso-pill mso-run">运行中</span>');
    if (expReady) badges.push('<span class="mso-pill mso-exp">远征可收</span>');
    if (p && p.maxAp > 0) {
      if (p.ap > p.maxAp) badges.push('<span class="mso-pill mso-warn">AP超限</span>');
      else if (p.ap >= p.maxAp) badges.push('<span class="mso-pill mso-warn">AP已满</span>');
      else if (p.ap >= Math.floor(p.maxAp * 0.85)) badges.push('<span class="mso-pill mso-warn">AP将满</span>');
    }
    if (p && p.maxBp > 0) {
      if (p.bp >= p.maxBp) badges.push('<span class="mso-pill mso-warn">RP满</span>');
      else if (p.bp >= Math.floor(p.maxBp * 0.85)) badges.push('<span class="mso-pill mso-warn">RP将满</span>');
    }
    const shortName = p ? p.name : ((eng.place && eng.place.label) || defaultLabels[slotId]);
    const resLine = p ? `AP ${p.ap}/${p.maxAp} · RP ${p.bp}/${p.maxBp}` : '等待进游戏';
    overviewCards.push(
      `<button type="button" class="mso-card" data-select-slot="${slotId}" data-active="${isSelected}" data-running="${Boolean(rs.running)}" title="点击切换到账号 ${slotId}">` +
        `<div class="mso-top"><span class="slot-chip slot-${slotId}">${slotId}</span><span class="mso-name">${escHtml(shortName)}</span></div>` +
        `<div class="mso-res">${escHtml(resLine)}</div>` +
        (badges.length ? `<div class="mso-pills">${badges.join('')}</div>` : '') +
      `</button>`
    );
  }
  if (overviewEl) {
    overviewEl.dataset.count = String(visibleCount);
    overviewEl.innerHTML = overviewCards.join('');
    for (const cardBtn of overviewEl.querySelectorAll('[data-select-slot]')) {
      cardBtn.addEventListener('click', () => {
        window.helperApi.selectSlot(Number(cardBtn.dataset.selectSlot));
      });
    }
  }

  $('btn-run-dual-daily').disabled = !anyReady;
}

function renderStoryMiningPanel(state) {
  const opts = state.config.options || {};
  const selectedCats = Array.isArray(opts.miningCategories)
    ? opts.miningCategories
    : ['character', 'summon', 'main', 'side', 'event'];
  const b = state.engine && state.engine.badges;
  const scan = state.storyScan;
  const counts = (scan && scan.counts) || (b && b.unreadStoryCounts) || {};

  for (const btn of document.querySelectorAll('#mining-cat-group .pill-toggle')) {
    const cat = btn.dataset.cat;
    btn.dataset.on = String(selectedCats.includes(cat));
    const cntEl = $(`cat-cnt-${cat}`);
    if (cntEl) cntEl.textContent = String(counts[cat] || 0);
  }

  let filteredCount = 0;
  for (const c of selectedCats) {
    filteredCount += Number(counts[c] || 0);
  }
  const hasEngineData = Boolean((state.engine && state.engine.player) || scan);
  const estGems = filteredCount * 50;

  $('mining-count').textContent = hasEngineData ? `${filteredCount} 篇` : '-- 篇';
  $('mining-gems').textContent = hasEngineData ? `≈ ${formatNumber(estGems)} 石` : '-- 石';

  const totalUnread = b ? Number(b.unreadStories || 0) : 0;
  const miningPill = $('tab-pill-mining');
  if (miningPill) {
    miningPill.hidden = totalUnread <= 0;
    miningPill.textContent = totalUnread > 99 ? '99+' : String(totalUnread);
  }

  // Render Events Hub active list & badge
  const activeEvs = (b && Array.isArray(b.activeEvents) && b.activeEvents) || [];
  const activeSlotForEv = Number(state.config && state.config.activeSlot) || 1;
  const slotMapForEv = typeof evSelectedBySlot === 'object' && evSelectedBySlot ? evSelectedBySlot : {};
  let selectedEvId = Number(slotMapForEv[activeSlotForEv]) || 0;
  if (!activeEvs.some((ev) => Number(ev.eventId) === selectedEvId)) {
    selectedEvId = activeEvs[0] ? Number(activeEvs[0].eventId) || 0 : 0;
    slotMapForEv[activeSlotForEv] = selectedEvId;
  }
  const selectedEv = activeEvs.find((ev) => Number(ev.eventId) === selectedEvId) || null;
  const actionableEvCount = activeEvs.filter(
    (ev) => (typeof ev.dailyRemain === 'number' ? ev.dailyRemain > 0 : true)
  ).length;
  const evPill = $('tab-pill-events');
  if (evPill) {
    evPill.hidden = activeEvs.length <= 0;
    evPill.textContent = String(actionableEvCount || activeEvs.length);
    evPill.title =
      actionableEvCount > 0 && actionableEvCount !== activeEvs.length
        ? `当前开放 ${activeEvs.length} 个活动，其中 ${actionableEvCount} 个今日仍有未清事项`
        : `当前开放 ${activeEvs.length} 个活动`;
  }
  const evList = $('events-active-list');
  if (evList) {
    if (activeEvs.length === 0) {
      const li = document.createElement('li');
      const tip = document.createElement('span');
      tip.className = 'ring-empty-tip';
      tip.textContent = hasEngineData ? '当前暂无检测到进行中的常规/限时活动' : '进游戏后自动检测当前开放活动';
      li.append(tip);
      evList.replaceChildren(li);
    } else {
      evList.replaceChildren(
        ...activeEvs.map((ev) => {
          const li = document.createElement('li');
          const pickBtn = document.createElement('button');
          pickBtn.type = 'button';
          pickBtn.className = 'ev-pick-btn';
          const isPicked = Number(ev.eventId) === selectedEvId;
          if (pickBtn.setAttribute) pickBtn.setAttribute('aria-pressed', String(isPicked));
          const mainWrap = document.createElement('span');
          mainWrap.className = 'ev-pick-main';
          const tag = document.createElement('span');
          tag.className = 'task-badge';
          tag.textContent = ev.isScoreAttack
            ? '武斗会'
            : ev.isRaidEvent
              ? '活动 RAID'
              : ev.isBoxEvent
                ? '箱池活动'
                : '限时活动';
          const name = document.createElement('span');
          name.className = 'ev-pick-name';
          name.textContent = ev.name || `活动 #${ev.eventId}`;
          mainWrap.append(tag, name);

          const statusEl = document.createElement('span');
          statusEl.className = 'ev-pick-status';
          if (ev.isScoreAttack) {
            statusEl.textContent = '积分战';
          } else if (typeof ev.dailyRemain === 'number') {
            statusEl.textContent = ev.dailyRemain > 0 ? `限次余 ${ev.dailyRemain}` : '限次已清';
            if (statusEl.dataset) statusEl.dataset.tone = ev.dailyRemain > 0 ? 'todo' : '';
          } else if (typeof ev.boxCoins === 'number') {
            statusEl.textContent = `箱币 ${ev.boxCoins}`;
            if (statusEl.dataset) statusEl.dataset.tone = ev.boxCoins > 0 ? 'gold' : '';
          } else {
            statusEl.textContent = isPicked ? '当前选定' : '点击选择';
            if (statusEl.dataset && isPicked) statusEl.dataset.tone = 'gold';
          }

          pickBtn.append(mainWrap, statusEl);
          if (pickBtn.addEventListener) {
            pickBtn.addEventListener('click', () => {
              slotMapForEv[activeSlotForEv] = Number(ev.eventId) || 0;
              if (typeof renderState === 'function' && latestState) renderState(latestState);
            });
          }
          li.append(pickBtn);
          return li;
        })
      );
    }
  }

  if (typeof getSlotEventPlanState === 'function') {
    const planSt = getSlotEventPlanState(activeSlotForEv, opts, state);
    const p = state.engine && state.engine.player;
    const regLabel = (state.activeEditionMeta && state.activeEditionMeta.badgeText) || (state.activeRegion === 'jp' ? '日服' : '台服');
    if ($('ev-ctx-account')) {
      $('ev-ctx-account').textContent = p
        ? `账号 ${activeSlotForEv} · ${regLabel} · ${p.name}`
        : `账号 ${activeSlotForEv} · ${regLabel}（待进游戏）`;
    }
    if ($('ev-ctx-metrics')) {
      $('ev-ctx-metrics').textContent = p
        ? `AP ${p.ap}/${p.maxAp || '--'} · RP ${p.bp}/${p.maxBp || '--'} · 券 ${p.skipTickets ?? 0}`
        : 'AP -- · RP -- · 扫荡券 --';
    }
    if ($('ev-selected-title')) {
      $('ev-selected-title').textContent = selectedEv
        ? `目标：${selectedEv.name || `活动 #${selectedEv.eventId}`}`
        : '当前无开放活动';
    }
    if ($('ev-budokai-jump-box')) {
      $('ev-budokai-jump-box').hidden = !(selectedEv && selectedEv.isScoreAttack);
    }

    const syncInput = (id, val) => {
      const el = $(id);
      if (el && (typeof document === 'undefined' || document.activeElement !== el)) el.value = String(val);
    };
    syncInput('ev-daily-max', planSt.dailyMax);
    syncInput('ev-ap-reserve', planSt.apReserve);
    syncInput('ev-push-max', planSt.pushMax);
    renderEventControls(state, selectedEv, planSt);
    const box = getBoxPlan(state, selectedEvId);

    syncInput('ev-box-max', box.max);
    syncInput('ev-box-reserve', box.reserve);
    $('ev-box-strategy').value = box.strategy;
    const singleDraw = box.strategy === 'first' || box.strategy === 'all';
    const boxLimit = singleDraw ? Math.min(120, box.max) : box.max;
    $('ev-box-hint').textContent = boxHints[box.strategy] +
      (singleDraw && box.max >= 120 ? ' 每轮最多 120 次操作，选奖也计入。' : '');
    if ($('ev-allow-tickets') && (typeof document === 'undefined' || document.activeElement !== $('ev-allow-tickets'))) {
      $('ev-allow-tickets').checked = Boolean(planSt.allowTickets);
    }
    if ($('ev-ticket-label')) {
      $('ev-ticket-label').textContent = p
        ? `允许使用扫荡券（当前持有 ${p.skipTickets ?? 0} 张）`
        : '允许使用扫荡券（自动核验库存）';
    }
    if ($('events-plan-summary')) {
      if (!selectedEv) {
        $('events-plan-summary').textContent = '尚未检测到开放活动；活动开启后可在此选定单个活动查看消耗预估并独立执行。';
      } else if (selectedEv.isScoreAttack) {
        $('events-plan-summary').textContent = `已选定武斗会「${selectedEv.name}」：请点击上方按钮切至「武斗会 / 积分战」执行挑战或保底扫荡。`;
      } else {
        const usableAp = p ? Math.max(0, Number(p.ap || 0) - Number(planSt.apReserve || 0)) : null;
        const dailyNote =
          typeof selectedEv.dailyRemain === 'number'
            ? `今日限次剩余 ${selectedEv.dailyRemain} 次`
            : '限次关进场自动核验剩余次数';
        const boxNote = !selectedEv.isBoxEvent ? '无箱池'
          : Number.isSafeInteger(selectedEv.boxCoins) && selectedEv.boxCostPerOnce > 0
            ? `箱币 ${selectedEv.boxCoins} 枚，预留后最多 ${Math.min(boxLimit, Math.floor(Math.max(0, selectedEv.boxCoins - box.reserve) / selectedEv.boxCostPerOnce))} 抽`
            : `最多 ${boxLimit} 抽，预留 ${box.reserve} 枚箱币`;
        $('events-plan-summary').textContent =
          `作用范围：账号 ${activeSlotForEv} · 仅限「${selectedEv.name}」｜` +
          (usableAp !== null && !$('ev-param-grid').hidden ? `预留后可用 AP ${usableAp} · ` : '') +
          (planSt.action === 'daily' ? dailyNote : planSt.action === 'box' ? boxNote :
            planSt.action === 'push' ? '最多推进 ' + planSt.pushMax + ' 关' : '最多参战 ' + eventRaidPlan(state, selectedEv).max + ' 场');
      }
    }
  }

  const canEvAct = Boolean(state.engine && state.engine.connected && state.engine.place && state.engine.place.inGame && !(state.runningState && state.runningState.running));
  for (const bid of ['btn-ev-push', 'btn-ev-daily', 'btn-ev-daily-battle', 'btn-ev-box', 'btn-ev-raid', 'btn-ev-boost-deck', 'btn-ev-tp']) {
    const bEl = $(bid);
    if (!bEl) continue;
    const cap = bid === 'btn-ev-daily' ? 'eventDailyQuests' : bid === 'btn-ev-box' ? 'eventBoxGacha' : '';
    const unavailable = cap && state.engine?.capabilities?.[cap]?.supported === false;
    const isSaSelected = Boolean(selectedEv && selectedEv.isScoreAttack);
    const noTarget =
      bid === 'btn-ev-raid'
        ? !selectedEv?.isRaidEvent || !selectedEv.raidLevels?.some(d => eventRaidPlan(state, selectedEv).levels.includes(d.value))
        : bid === 'btn-ev-box'
          ? !activeEvs.length || isSaSelected || Boolean(selectedEv && selectedEv.isBoxEvent === false)
          : bid === 'btn-ev-daily' || bid === 'btn-ev-daily-battle' || bid === 'btn-ev-push'
            ? !activeEvs.length || isSaSelected
            : bid !== 'btn-ev-tp' && !activeEvs.length;
    bEl.disabled = !canEvAct || Boolean(unavailable) || noTarget;
    bEl.title = unavailable
      ? state.engine.capabilities[cap].reason
      : isSaSelected && (bid === 'btn-ev-daily' || bid === 'btn-ev-daily-battle' || bid === 'btn-ev-push' || bid === 'btn-ev-box' || bid === 'btn-ev-raid')
        ? '所选活动为武斗会，请切至「武斗会 / 积分战」面板执行'
        : noTarget
          ? bid === 'btn-ev-raid'
            ? (selectedEv?.isRaidEvent ? '请选择当前开放的 RAID 难度' : '当前所选活动不是活动 RAID')
            : bid === 'btn-ev-box' && selectedEv && selectedEv.isBoxEvent === false
              ? '当前所选活动无活动箱子池'
              : '尚未检测到匹配的活动'
          : '';
  }

  const currentPlan = getSlotEventPlanState(activeSlotForEv, opts, state);
  $('btn-ev-boost-deck').disabled ||= !currentPlan.emptyDeck || currentPlan.building || !state.engine?.player?.accountFingerprint;
  $('btn-ev-daily').disabled ||= currentPlan.building || evDailyPending || !$('ev-sweep-deck').value;
  if ($('btn-ev-daily-battle')) $('btn-ev-daily-battle').disabled ||= currentPlan.building || evDailyBattlePending;
  $('btn-ev-push').disabled ||= !$('ev-push-deck').value;
  if (currentPlan.action === 'push' && !$('ev-push-deck').value) $('events-plan-summary').textContent = '指定推图队已不可用，请重新选择。';
  if (currentPlan.action === 'daily' && !$('ev-sweep-deck').value) $('ev-boost-note').textContent = '正在核对指定扫荡队，若编队已清空，请重新选择。';
  const preview = (scan && scan.preview) || [];
  const pBox = $('mining-preview-box');
  const pList = $('mining-preview-list');
  if (preview.length > 0) {
    pBox.hidden = false;
    pList.replaceChildren(
      ...preview.slice(0, 6).map((item) => {
        const li = document.createElement('li');
        const t = document.createElement('span');
        t.className = 'p-title';
        t.textContent = item.title;
        const g = document.createElement('span');
        g.className = 'p-gem';
        g.textContent = item.gemReward > 0 ? `+${item.gemReward}石` : '已解锁';
        li.append(t, g);
        return li;
      })
    );
  } else {
    pBox.hidden = true;
  }
}

function renderRingSlotSelect(overview) {
  const slotSel = $('ring-install-slot');
  if (!slotSel) return;
  const units = (overview && overview.units) || [];
  const unit = units.find((u) => u.unitId === ringSelectedUnitId) || null;
  slotSel.replaceChildren();
  if (!unit || !unit.slots || unit.slots.length === 0) {
    slotSel.add(new Option('请先选择目标单位', '0'));
    ringSelectedSlotNum = 0;
    return;
  }

  let firstUnlocked = 0;
  for (const s of unit.slots) {
    const equippedText = s.effectName ? `R${s.effectRank} ${s.effectName}` : '空槽';
    const label = s.unlocked
      ? `槽位 ${s.slotNum} · ${equippedText}`
      : `槽位 ${s.slotNum}（未解锁 · 不可安装）`;
    const opt = new Option(label, String(s.slotNum));
    opt.disabled = !s.unlocked;
    slotSel.add(opt);
    if (s.unlocked && !firstUnlocked) firstUnlocked = s.slotNum;
  }

  const stillValid = unit.slots.some((s) => s.slotNum === ringSelectedSlotNum && s.unlocked);
  ringSelectedSlotNum = stillValid ? ringSelectedSlotNum : firstUnlocked;
  slotSel.value = String(ringSelectedSlotNum || 0);
}

function renderRingAbilityList(overview, busy) {
  const listEl = $('ring-ability-list');
  if (!listEl) return;
  if (!overview) {
    listEl.replaceChildren();
    const li = document.createElement('li');
    li.className = 'ring-empty-tip';
    li.textContent = '点击上方「刷新」读取背包中已抽到的词条库存';
    listEl.append(li);
    return;
  }

  const kw = String(($('ring-filter-kw') && $('ring-filter-kw').value) || '').trim().toLowerCase();
  const minRank = Number(($('ring-filter-rank') && $('ring-filter-rank').value) || 0);
  const abilities = (overview.ownedAbilities || []).filter((a) => {
    if (minRank > 0 && Number(a.rank || 0) < minRank) return false;
    if (kw && !String(a.name || '').toLowerCase().includes(kw) && !String(a.groupLabel || '').toLowerCase().includes(kw)) {
      return false;
    }
    return true;
  });

  if (abilities.length === 0) {
    listEl.replaceChildren();
    const li = document.createElement('li');
    li.className = 'ring-empty-tip';
    li.textContent = overview.totalOwnedAbilities > 0 ? '当前筛选条件下无匹配词条' : '背包暂无可安装的洗练词条，请先抽取';
    listEl.append(li);
    return;
  }

  const canInstall = Boolean(!busy && ringSelectedUnitId > 0 && ringSelectedSlotNum > 0);
  const rows = abilities.slice(0, 80).map((ab) => {
    const li = document.createElement('li');
    li.className = 'ring-ability-row';

    const rankTag = document.createElement('span');
    rankTag.className = 'ring-rank-tag';
    rankTag.dataset.rank = String(ab.rank || 1);
    rankTag.textContent = `R${ab.rank || 1}`;

    const nameEl = document.createElement('span');
    nameEl.className = 'ring-ability-name';
    nameEl.title = `[${ab.groupLabel}] R${ab.rank} ${ab.name}`;
    nameEl.textContent = `${ab.name}`;

    const cntEl = document.createElement('span');
    cntEl.className = 'ring-ability-cnt';
    cntEl.textContent = `×${ab.count}`;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ghost-btn ring-install-btn';
    btn.textContent = '安装';
    btn.disabled = !canInstall;
    btn.addEventListener('click', async () => {
      if (!ringSelectedUnitId || !ringSelectedSlotNum) return;
      const ctx = captureActiveDeckTargetContext();
      const targetUnitId = ringSelectedUnitId;
      const targetSlotNum = ringSelectedSlotNum;
      const unitObj = (overview.units || []).find((u) => Number(u.unitId) === Number(targetUnitId));
      const slotObj = unitObj && Array.isArray(unitObj.slots)
        ? unitObj.slots.find((s) => Number(s.slotNum) === Number(targetSlotNum))
        : null;
      const expectedSlotEffectId = Number((slotObj && (slotObj.effectId ?? slotObj.ringEffectId)) || 0);
      const oldAbility = slotObj && expectedSlotEffectId > 0 ? {
        ringEffectId: expectedSlotEffectId,
        name: slotObj.effectName ?? slotObj.abilityName ?? slotObj.name ?? '',
        rank: slotObj.effectRank ?? slotObj.rank ?? 0,
      } : null;
      let cmp = null;
      if (window.helperApi && typeof window.helperApi.compareRingAbilities === 'function') {
        cmp = await window.helperApi.compareRingAbilities(oldAbility, ab).catch(() => null);
      }
      const oldText = (cmp && cmp.oldText) || (oldAbility ? `R${oldAbility.rank || '?'} ${oldAbility.name || oldAbility.ringEffectId}` : '（空槽位）');
      const newText = (cmp && cmp.newText) || `R${ab.rank || 1} ${ab.name || ab.ringEffectId}`;
      const isOverwrite = Boolean(oldAbility);
      const isUpgrade = Boolean(cmp && cmp.isUpgrade);
      const learnedIds = Array.isArray(unitObj && unitObj.learnedRingEffectIds) ? unitObj.learnedRingEffectIds : null;
      const willConsumeItem = learnedIds ? !learnedIds.some((id) => Number(id) === Number(ab.ringEffectId)) : true;
      const ok = await openActionPreviewModal(
        'ringInstall',
        {
          unitName: (unitObj && unitObj.name) || `单位 #${targetUnitId}`,
          slotNum: targetSlotNum,
          oldText,
          newText,
          abilityCount: Number.isSafeInteger(ab.count) ? ab.count : undefined,
          isOverwrite,
          isUpgrade,
          willConsumeItem,
        },
        { checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
      );
      if (!ok) return;
      btn.disabled = true;
      try {
        await window.helperApi.installRingAbility(
          {
            unitType: overview.unitType,
            unitId: targetUnitId,
            slotNum: targetSlotNum,
            ringEffectId: ab.ringEffectId,
            expectedSlotEffectId,
            allowOverwrite: Boolean(isOverwrite),
            expectedAccountKey: ctx.accountKey || undefined,
          },
          ctx.slotId
        );
      } finally {
        btn.disabled = false;
      }
    });

    li.append(rankTag, nameEl, cntEl, btn);
    return li;
  });
  listEl.replaceChildren(...rows);
}

function resolveRingBook(books, savedKey) {
  if (savedKey) return books.find(b => `${b.itemType}:${b.itemId}` === savedKey);
  return books.find(b => b.count > 0) || books[0];
}

function renderRingPanel(state) {
  const opts = state.config.options || {};
  const busy = Boolean(state.runningState && state.runningState.running);
  const activeSlot = getActiveSlotFromConfig(state.config);
  const overview = state.ringOverview || null;

  $('ring-books-total').textContent = overview ? `${formatNumber(overview.totalBooks)} 本` : '-- 本';
  $('ring-abilities-total').textContent = overview ? `${formatNumber(overview.totalOwnedAbilities)} 个` : '-- 个';

  const setValIfIdle = (id, val) => {
    const el = $(id);
    if (el && document.activeElement !== el) el.value = String(val);
  };
  setValIfIdle('opt-ringUnitType', opts.ringUnitType || 'character');
  setValIfIdle('opt-ringBatchSize', opts.ringBatchSize ?? 50);
  setValIfIdle('opt-ringMaxDraws', opts.ringMaxDraws ?? 100);
  setValIfIdle('opt-ringStopMinRank', opts.ringStopMinRank ?? 0);
  setValIfIdle('opt-ringStopMatchMode', opts.ringStopMatchMode === 'all' ? 'all' : 'any');
  setValIfIdle('opt-ringStopMinValue', opts.ringStopMinValue ?? 0);
  setValIfIdle('opt-ringStopKeyword', opts.ringStopKeyword || '');
  $('opt-ringDrawAll').checked = Boolean(opts.ringDrawAll);
  $('opt-ringMaxDraws').disabled = Boolean(opts.ringDrawAll);
  if ($('ring-overshoot-hint')) {
    const bSize = Math.max(1, Number(opts.ringBatchSize) || 50);
    $('ring-overshoot-hint').textContent = bSize > 1
      ? `按每批 ${bSize} 抽停手时，命中当批最多可能多抽 ${bSize - 1} 次。`
      : '单抽模式无多抽余量。';
  }

  const books = (overview && overview.books) || [];
  const bookSig = `${activeSlot}:${overview ? overview.unitType : ''}:${books.map((b) => `${b.itemType}:${b.itemId}:${b.count}`).join(',')}:${opts.ringBookKey || ''}`;
  if (bookSig !== ringBookSignature) {
    ringBookSignature = bookSig;
    const bookSel = $('opt-ringBookKey');
    bookSel.replaceChildren();
    if (books.length === 0) {
      if (opts.ringBookKey) {
        bookSel.add(new Option(`已保存洗练书 (${opts.ringBookKey}) · 请点击刷新确认`, opts.ringBookKey));
        bookSel.value = opts.ringBookKey;
      } else {
        bookSel.add(new Option('点击上方「刷新」加载洗练书', ''));
      }
    } else {
      const savedMissing =
        Boolean(opts.ringBookKey) && !books.some((b) => `${b.itemType}:${b.itemId}` === opts.ringBookKey);
      if (savedMissing) {
        bookSel.add(new Option(`⚠ 原选洗练书 (${opts.ringBookKey}) 不在当前列表，请重选`, opts.ringBookKey));
      }
      for (const b of books) {
        const key = `${b.itemType}:${b.itemId}`;
        bookSel.add(new Option(`[${b.groupLabel}] ${b.name}（余 ${b.count}）`, key));
      }
      const preferred = resolveRingBook(books, opts.ringBookKey);
      bookSel.value = preferred ? `${preferred.itemType}:${preferred.itemId}` : opts.ringBookKey;
    }
  }

  const units = (overview && overview.units) || [];
  const unitSig = `${activeSlot}:${overview ? overview.unitType : ''}:${units.map((u) => `${u.unitId}:${u.unlockedCount}:${u.slots.map((s) => s.effectId).join('.')}`).join(',')}`;
  if (unitSig !== ringUnitSignature) {
    ringUnitSignature = unitSig;
    const unitSel = $('ring-install-unit');
    unitSel.replaceChildren();
    if (units.length === 0) {
      unitSel.add(new Option('点击上方「刷新」加载列表', '0'));
      ringSelectedUnitId = 0;
    } else {
      for (const u of units) {
        unitSel.add(new Option(`[${u.attr}] ${u.name} Lv.${u.level}（已开${u.unlockedCount}槽）`, String(u.unitId)));
      }
      const exists = units.some((u) => u.unitId === ringSelectedUnitId);
      ringSelectedUnitId = exists ? ringSelectedUnitId : units[0].unitId;
      unitSel.value = String(ringSelectedUnitId);
    }
    renderRingUnitPicker(overview);
    renderRingSlotSelect(overview);
  }

  renderRingAbilityList(overview, busy);
}

function renderDeckPreview(overview) {
  const decks = (overview && overview.decks) || [];
  const d = decks.find((x) => x.deckId === deckBuilderSelectedId) || null;
  const nameEl = $('deck-preview-name');
  const powerEl = $('deck-preview-power');
  const charsEl = $('deck-preview-chars');
  const summonsEl = $('deck-preview-summons');
  if (!nameEl || !charsEl) return;

  if (!d) {
    nameEl.textContent = '未选择编队';
    powerEl.textContent = '战力 --';
    charsEl.replaceChildren();
    const tip = document.createElement('span');
    tip.className = 'ring-empty-tip';
    tip.textContent = '点击「刷新」查看当前队伍魂友与神器';
    charsEl.append(tip);
    summonsEl.hidden = true;
    return;
  }

  const grpPrefix = d.group ? `Group ${d.group} · ` : '';
  nameEl.textContent = `${grpPrefix}${d.name}${d.isDefault ? '（主力）' : ''}`;
  powerEl.textContent = `战力 ${formatNumber(d.totalStatus)}`;

  if (d.characters.length === 0) {
    charsEl.replaceChildren();
    const empty = document.createElement('span');
    empty.className = 'ring-empty-tip';
    empty.textContent = '当前编队暂无上阵魂友';
    charsEl.append(empty);
  } else {
    const chips = d.characters.map((c) => {
      const sp = document.createElement('span');
      sp.className = 'deck-member-chip';
      const img = document.createElement('img');
      img.className = 'deck-member-avatar';
      img.alt = c.name || '';
      img.hidden = true;
      const txt = document.createElement('span');
      txt.className = 'deck-member-text';
      txt.textContent = `${c.position}.[${c.attr}]${c.name} Lv.${c.level}(武${c.equipCount})`;
      sp.append(img, txt);
      if (c.iconUrl) {
        loadRingAvatar(img, null, c.iconUrl);
      }
      return sp;
    });
    charsEl.replaceChildren(...chips);
  }

  if (d.summons.length > 0) {
    summonsEl.hidden = false;
    summonsEl.textContent = `神器：${d.summons.map((s) => `${s.position === 1 ? '★' : ''}[${s.attr}]${s.name}`).join(' / ')}`;
  } else {
    summonsEl.hidden = true;
  }
}

function captureActiveDeckTargetContext(overrideDeckId) {
  const cfg = (latestState && latestState.config) || {};
  const slotId = getActiveSlotFromConfig(cfg);
  const slotInfo = (latestState && latestState.slots && latestState.slots[slotId]) || {};
  const eng = (latestState && latestState.engine) || slotInfo.engine || {};
  const player = eng.player || null;
  const edition = (latestState && latestState.activeEdition) || slotInfo.edition || cfg.edition || 'tw_com';
  const region = (latestState && latestState.activeRegion) || slotInfo.region || (String(edition).startsWith('jp') ? 'jp' : 'tw');
  const playerName = player && player.name ? String(player.name).trim() : '';
  const accountFingerprint = player && player.accountFingerprint ? String(player.accountFingerprint).trim() : '';
  const accountKey = accountFingerprint ? `${region}:${accountFingerprint}` : '';
  const deckId = Number(overrideDeckId || deckBuilderSelectedId) || 0;
  return { slotId, region, edition, playerName, accountFingerprint, accountKey, deckId };
}

function showDeckErrorInUi(title, errorMsg) {
  const msg = String(errorMsg || '操作未执行');
  const faultBanner = $('fault-banner');
  if (faultBanner) {
    faultBanner.hidden = false;
    faultBanner.dataset.code = 'deck_guard';
    if ($('fault-banner-tag')) $('fault-banner-tag').textContent = '编队保护';
    if ($('fault-banner-title')) $('fault-banner-title').textContent = title || '编队操作已中止';
    if ($('fault-banner-advice')) $('fault-banner-advice').textContent = msg;
  }
}

function handleDeckIpcResult(title, res) {
  if (res && res.ok === false) {
    showDeckErrorInUi(title, res.error || '编队操作已中止');
  }
  return res;
}

function renderDeckPresets(state) {
  const listEl = $('deck-preset-list');
  if (!listEl) return;
  const presets = (state.config && state.config.deckPresets) || [];
  const busy = Boolean(state.runningState && state.runningState.running);
  const canApply = Boolean(
    !busy &&
    state.engine &&
    state.engine.connected &&
    state.engine.place &&
    state.engine.place.inGame &&
    deckBuilderSelectedId > 0
  );

  if (presets.length === 0) {
    listEl.replaceChildren();
    const li = document.createElement('li');
    li.className = 'ring-empty-tip';
    li.textContent = '暂无本地预设，可将常用编队保存以便随时一键恢复';
    listEl.append(li);
    return;
  }

  const rows = presets.map((p) => {
    const li = document.createElement('li');
    li.className = 'ring-ability-row';

    const nameEl = document.createElement('span');
    nameEl.className = 'ring-ability-name';
    nameEl.title = `${p.name}（魂友 ${(p.characters || []).map((c) => c.name).join('、')}）`;
    nameEl.textContent = p.name;

    const cntEl = document.createElement('span');
    cntEl.className = 'ring-ability-cnt';
    cntEl.textContent = `${(p.characters || []).length}角/${(p.summons || []).length}神`;

    const applyBtn = document.createElement('button');
    applyBtn.type = 'button';
    applyBtn.className = 'ghost-btn ring-install-btn';
    applyBtn.textContent = '套用';
    applyBtn.disabled = !canApply;
    applyBtn.addEventListener('click', () => {
      if (!deckBuilderSelectedId) return;
      const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
      applyBtn.disabled = true;
      window.helperApi
        .deckApplyPreset(
          {
            deckId: ctx.deckId,
            presetId: p.id,
            expectedRegion: ctx.region,
            expectedAccountKey: ctx.accountKey,
          },
          ctx.slotId
        )
        .then((res) => handleDeckIpcResult('套用预设失败', res))
        .catch((err) => showDeckErrorInUi('套用预设失败', err && err.message ? err.message : String(err)))
        .finally(() => {
          applyBtn.disabled = false;
        });
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'ghost-btn ring-install-btn danger-text';
    delBtn.textContent = '删';
    delBtn.addEventListener('click', () => {
      window.helperApi.deckDeletePreset(p.id);
    });

    li.append(nameEl, cntEl, applyBtn, delBtn);
    return li;
  });
  listEl.replaceChildren(...rows);
}

function renderDeckPanel(state) {
  const activeSlot = getActiveSlotFromConfig(state.config);
  const overview = state.deckOverview || null;
  const busy = Boolean(state.runningState && state.runningState.running);
  const inGame = Boolean(state.engine && state.engine.connected && state.engine.place && state.engine.place.inGame);
  const canAct = Boolean(inGame && !busy);

  const decks = (overview && overview.decks) || [];
  const events = (overview && overview.activeEvents) || [];
  const sig =
    `${activeSlot}:` +
    decks.map((d) => `${d.deckId}:${d.name}:${d.totalStatus}:${d.characters.length}`).join('|') +
    '#' +
    events.map((e) => `${e.eventId}:${e.boostUnitCount}`).join(',');

  if (sig !== deckBuilderSignature) {
    deckBuilderSignature = sig;
    const sel = $('deck-target-select');
    const copySel = $('deck-copy-source');
    sel.replaceChildren();
    copySel.replaceChildren(new Option('选择源编队…', '0'));

    if (decks.length === 0) {
      sel.add(new Option('点击右侧「刷新」加载编队列表', '0'));
      deckBuilderSelectedId = 0;
    } else {
      for (const d of decks) {
        const grp = d.group ? `Group ${d.group} · ` : '';
        const label = `${grp}${d.name}${d.isDefault ? '（主力）' : ''} · 战力 ${formatNumber(d.totalStatus)}`;
        sel.add(new Option(label, String(d.deckId)));
        copySel.add(new Option(`${grp}${d.name}（${d.characters.length}魂/${d.summons.length}神）`, String(d.deckId)));
      }
      const exists = decks.some((d) => d.deckId === deckBuilderSelectedId);
      if (!exists) {
        const def = decks.find((d) => d.isDefault) || decks[0];
        deckBuilderSelectedId = def ? def.deckId : 0;
      }
      sel.value = String(deckBuilderSelectedId);
    }
    syncVisualDeckPicker(sel, decks);

    const evSel = $('deck-event-select');
    evSel.replaceChildren();
    if (events.length === 0) {
      evSel.add(new Option('当前无开放活动', '0'));
    } else {
      for (const ev of events) {
        const bHint = ev.boostUnitCount > 0 ? `（加成 ${ev.boostUnitCount} 单位）` : '';
        evSel.add(new Option(`${ev.name}${bHint}`, String(ev.eventId)));
      }
    }
  }

  renderDeckPreview(overview);
  renderDeckPresets(state);

  const hasDeck = Boolean(canAct && !deckActionPending && deckBuilderSelectedId > 0);
  $('btn-scan-decks').disabled = !canAct;
  $('btn-deck-auto').disabled = !hasDeck;
  $('btn-deck-equips-only').disabled = !hasDeck;
  if ($('btn-deck-upgrade-only')) $('btn-deck-upgrade-only').disabled = !hasDeck;
  if ($('btn-deck-organize-upgrade')) $('btn-deck-organize-upgrade').disabled = !hasDeck;
  $('btn-deck-six-attrs').disabled = !hasDeck;
  $('btn-deck-event-boost').disabled = !(hasDeck && events.length > 0);
  $('btn-deck-copy').disabled = !hasDeck;
  $('btn-deck-rename').disabled = !hasDeck;
  $('btn-deck-clear-equips').disabled = !hasDeck;
  $('btn-deck-clear-all').disabled = !hasDeck;
  $('btn-deck-save-preset').disabled = !hasDeck;
}

function renderScoreAttackPanel(state) {
  const overview = state.scoreAttackOverview || null;
  const events = (overview && overview.events) || [];
  const activeSlot = getActiveSlotFromConfig(state.config);
  const busy = Boolean(state.runningState && state.runningState.running);
  const inGame = Boolean(state.engine && state.engine.connected && state.engine.place && state.engine.place.inGame);
  const canAct = Boolean(inGame && !busy);

  const sig =
    `${activeSlot}:` +
    events
      .map(
        (e) =>
          `${e.eventId}:${e.limitKnown ? 1 : 0}:${e.remainDailyCount}:${e.stages.map((s) => `${s.stageId}.${s.bestScore}`).join(',')}:${e.orders.map((o) => `${o.orderUniqueId}.${o.selected ? 1 : 0}`).join(',')}`
      )
      .join('|');

  if (sig !== saSignature) {
    saSignature = sig;
    const evSel = $('sa-event-select');
    evSel.replaceChildren();
    if (events.length === 0) {
      evSel.add(new Option(overview ? '当前没有开放中的武斗会 / 积分战' : '点击上方「刷新」检测开放中的武斗会', '0'));
      saSelectedEventId = 0;
    } else {
      for (const e of events) {
        evSel.add(new Option(`[${e.typeLabel}] ${e.name}`, String(e.eventId)));
      }
      if (!events.some((e) => e.eventId === saSelectedEventId)) {
        saSelectedEventId = events[0].eventId;
      }
      evSel.value = String(saSelectedEventId);
    }
  }

  const curEv = events.find((e) => e.eventId === saSelectedEventId) || null;
  const stageSel = $('sa-stage-select');
  const stageList = (curEv && curEv.stages) || [];
  if (stageSel) {
    const prevStage = saSelectedStageId;
    stageSel.replaceChildren();
    if (stageList.length === 0) {
      stageSel.add(new Option('暂无开放关卡', '0'));
      saSelectedStageId = 0;
    } else {
      for (const st of stageList) {
        stageSel.add(new Option(`[${st.attr}] ${st.name}${st.canSkip ? '（可扫荡）' : ''}`, String(st.stageId)));
      }
      saSelectedStageId = stageList.some((s) => s.stageId === prevStage) ? prevStage : stageList[0].stageId;
      stageSel.value = String(saSelectedStageId);
    }
  }

  const curStage = stageList.find((s) => s.stageId === saSelectedStageId) || null;
  const limitKnown = Boolean(curEv && (curEv.limitKnown === true || curEv.maxDailyCount > 0));
  const hasRemain = Boolean(curEv && limitKnown && curEv.remainDailyCount > 0);
  $('sa-remain-cnt').textContent = curEv
    ? limitKnown
      ? `${curEv.remainDailyCount} / ${curEv.maxDailyCount} 次`
      : '限次未知（已锁定保护）'
    : '-- 次';
  $('sa-best-score').textContent = curStage ? formatNumber(curStage.bestScore) : '--';

  const ordersBox = $('sa-orders-box');
  const orderList = $('sa-order-list');
  const orders = (curEv && curEv.orders) || [];
  if (orders.length > 0 && ordersBox && orderList) {
    ordersBox.hidden = false;
    orderList.replaceChildren(
      ...orders.map((o) => {
        const li = document.createElement('li');
        li.className = 'ring-ability-row';
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.checked = Boolean(o.selected);
        chk.disabled = !canAct;
        chk.addEventListener('change', async () => {
          const ctx = captureActiveDeckTargetContext();
          chk.disabled = true;
          try {
            const res = await window.helperApi.saToggleOrder(
              {
                owner: ctx.accountKey,
                eventId: curEv.eventId,
                orderUniqueId: o.orderUniqueId,
                isSelected: chk.checked,
              },
              ctx.slotId
            );
            if (res && res.ok === false) {
              chk.checked = !chk.checked;
              showToast(res.error || '切换武斗会指令失败', 'warn');
            }
          } catch (err) {
            chk.checked = !chk.checked;
            showToast((err && err.message) || '切换武斗会指令失败', 'warn');
          } finally {
            chk.disabled = false;
            if (latestState) renderScoreAttackPanel(latestState);
          }
        });
        const nameEl = document.createElement('span');
        nameEl.className = 'ring-ability-name';
        nameEl.title = o.name;
        nameEl.textContent = o.name;
        const rateEl = document.createElement('span');
        rateEl.className = 'ring-ability-cnt';
        rateEl.textContent = o.bonus > 0 ? `+${o.bonus}%` : '';
        li.append(chk, nameEl, rateEl);
        return li;
      })
    );
  } else if (ordersBox) {
    ordersBox.hidden = true;
  }

  $('btn-scan-sa').disabled = !canAct;
  $('btn-run-sa').disabled = !(canAct && curEv && curStage && hasRemain);
  setPrimaryBtnState(
    'btn-run-sa',
    busy && state.runningState.mode === 'scoreAttack',
    busy && state.runningState.mode === 'scoreAttack' ? '武斗会挑战中…' : '自动 FULL AUTO 出击'
  );
  $('btn-sa-skip').disabled = !(canAct && curEv && curStage && curStage.canSkip && hasRemain);
  if ($('btn-sa-order-all')) $('btn-sa-order-all').disabled = !canAct;
  if ($('btn-sa-order-clear')) $('btn-sa-order-clear').disabled = !canAct;
  $('wrap-sa-deck-id').hidden = $('sa-deck-strategy').value !== 'fixed';
}

function renderGuardPauses(slots) {
  const box = $('guard-paused-list');
  if (!box) return;
  const paused = Object.values(slots || {}).filter(s => s?.guardPaused && s.visible && s.active);
  const key = JSON.stringify(paused.map(s => [s.id, s.edition, s.guardPausedAt, s.guardPauseReason, s.runningState?.running]));
  if (box.dataset.guardState === key) return;
  box.dataset.guardState = key;
  box.replaceChildren();
  for (const slot of paused) {
    const sid = slot.id;
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:4px';
    const label = document.createElement('span');
    label.textContent = '⚠️ 账号 ' + sid + ' 托管已暂停（' + (slot.guardPauseReason || '安全暂停') + '）';
    const button = document.createElement('button');
    button.className = 'ghost-btn';
    button.textContent = '核实并恢复账号 ' + sid;
    button.disabled = Boolean(slot.runningState?.running);
    button.addEventListener('click', async () => {
      if (!window.confirm('已核实账号 ' + sid + '（' + (slot.editionMeta?.label || slot.edition) +
        '）的登录状态、结算和余额正常，确认恢复该账号的定时托管？')) return;
      try {
        const result = await window.helperApi.resumeSlotGuard(sid, slot.guardPausedAt, slot.edition);
        if (!result?.ok) window.alert(result?.error || '恢复失败，请重新核实。');
      } catch {
        window.alert('未能确认恢复结果，请检查当前暂停状态。');
      }
    });
    row.append(label, button);
    box.append(row);
  }
  box.hidden = !box.childElementCount;
}

function showToast(message, tone = 'info', durationMs = 2600) {
  const stack = $('app-toast-stack');
  if (!stack || !message) return;
  const el = document.createElement('div');
  el.className = 'app-toast';
  el.dataset.tone = tone;
  el.textContent = String(message);
  stack.appendChild(el);
  while (stack.children.length > 4) stack.removeChild(stack.firstChild);
  setTimeout(() => {
    try { el.remove(); } catch {}
  }, Math.max(1200, durationMs));
  return el;
}

function openLocalConfirmModal({ title = '确认执行', lines = [], warning = '' } = {}) {
  const modal = $('preview-modal');
  if (!modal || !$('btn-preview-cancel') || !$('btn-preview-confirm') || actionModalBusy || previewModalResolver) return Promise.resolve(false);
  $('btn-preview-confirm').textContent = '确认启动';
  actionModalBusy = true;
  if ($('preview-modal-title')) $('preview-modal-title').textContent = title;
  if ($('preview-modal-lines')) {
    $('preview-modal-lines').replaceChildren(
      ...lines.map((txt) => {
        const li = document.createElement('li');
        li.textContent = String(txt);
        return li;
      })
    );
  }
  if ($('preview-modal-warn')) {
    $('preview-modal-warn').textContent = warning || '';
    $('preview-modal-warn').hidden = !warning;
  }
  return presentPreviewModal(modal);
}

function presentPreviewModal(modal) {
  const previous = document.activeElement;
  modal.hidden = false;
  return new Promise(resolve => {
    previewModalResolver = confirmed => {
      previous?.focus?.({ preventScroll: true });
      resolve(Boolean(confirmed));
    };
    $('btn-preview-cancel')?.focus({ preventScroll: true });
  });
}

let reportDetailExpanded = false;

function formatDurationShort(ms) {
  const sec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}小时${m % 60}分`;
  }
  return m > 0 ? `${m}分${s}秒` : `${s}秒`;
}

function applyRunningSettingsLock(busy) {
  const lockBanner = $('running-lock-banner');
  if (lockBanner) lockBanner.hidden = !busy;
  const panelIds = ['panel-daily', 'panel-push', 'panel-raid', 'panel-events', 'panel-ring'];
  for (const pid of panelIds) {
    const panel = $(pid);
    if (!panel) continue;
    panel.dataset.locked = String(Boolean(busy));
    const controls = panel.querySelectorAll('input, select, .pill-toggle, .boss-choice, #btn-raid-boss-bind');
    for (const ctrl of controls) {
      if (!ctrl || ctrl.id === 'btn-stop') continue;
      if (busy) {
        if (!ctrl.dataset.wasDisabledBeforeRun) {
          ctrl.dataset.wasDisabledBeforeRun = ctrl.disabled ? '1' : '0';
        }
        ctrl.disabled = true;
      } else if (ctrl.dataset.wasDisabledBeforeRun !== undefined) {
        ctrl.disabled = ctrl.dataset.wasDisabledBeforeRun === '1';
        delete ctrl.dataset.wasDisabledBeforeRun;
      }
    }
  }
}

function renderDailyAndRaidReport(state) {
  const locked = state.runningState?.running && state.runningState.mode === 'raid';
  for (const id of ['btn-reset-raid-report', 'btn-clear-reconnect-log']) {
    const button = $(id);
    if (!button) continue;
    button.disabled = Boolean(locked);
    button.title = locked ? '请先停止 RAID 挂机' : id === 'btn-reset-raid-report' ? '清零本次 RAID 战报' : '清空本次战报与重连记录';
  }
  const rep = state.dailyReport;
  const sess = state.raidSessionReport || null;
  const recList = Array.isArray(state.reconnectHistory) ? state.reconnectHistory : [];
  const wrap = $('daily-report-wrap');
  const repBar = $('daily-report-bar');
  const repItems = $('daily-report-items');
  const detail = $('daily-report-detail');
  const caret = $('report-detail-caret');
  if (!repBar || !repItems) return;

  const chunks = [];
  if (rep) {
    if (rep.gemsMined > 0) chunks.push(`<span>挖矿 <strong>+${formatNumber(rep.gemsMined)}石</strong></span>`);
    if (rep.dailyTasksDone > 0) chunks.push(`<span>日常 <strong>${rep.dailyTasksDone}</strong>项</span>`);
    if (rep.raidBattles > 0) chunks.push(`<span>RAID <strong>${rep.raidBattles}</strong>场</span>`);
    if (rep.raidMvp > 0) chunks.push(`<span>MVP <strong>${rep.raidMvp}</strong></span>`);
    if (rep.raidSemiMvp > 0) chunks.push(`<span>准MVP <strong>${rep.raidSemiMvp}</strong></span>`);
    if (rep.reconnects > 0) chunks.push(`<span>重连 <strong>${rep.reconnects}</strong>次</span>`);
    if (rep.ringDraws > 0) chunks.push(`<span>洗练 <strong>${rep.ringDraws}</strong>抽</span>`);
    if ((rep.unitsUpgraded || 0) + (rep.unitsBroken || 0) > 0) {
      chunks.push(`<span>养成 <strong>${(rep.unitsUpgraded || 0) + (rep.unitsBroken || 0)}</strong>次</span>`);
    }
  }
  const hasAny = chunks.length > 0 || Boolean(sess) || recList.length > 0;
  if (wrap) wrap.hidden = !hasAny;
  repBar.hidden = !hasAny;
  if (!hasAny) return;

  repItems.innerHTML = chunks.length > 0
    ? chunks.join('<span style="opacity:.4">·</span>')
    : '<span>点击查看本次 RAID 汇总与重连记录</span>';

  if (caret) caret.textContent = reportDetailExpanded ? '收起 ▴' : '详情 ▾';
  if (detail) {
    detail.hidden = !reportDetailExpanded;
    if (reportDetailExpanded) {
      const sumEl = $('raid-session-summary');
      if (sumEl) {
        if (!sess) {
          sumEl.innerHTML = '<div class="report-stat-cell wide"><span>尚无本次 RAID 挂机记录（启动 RAID 挂机后自动累计）</span></div>';
        } else {
          const denom = sess.rankedCount > 0 ? sess.rankedCount : (sess.claimedResults > 0 ? sess.claimedResults : 0);
          const mvpRate = denom > 0 ? `${Math.round((sess.mvpCount / denom) * 100)}%` : '--';
          const semiRate = denom > 0 ? `${Math.round((sess.semiMvpCount / denom) * 100)}%` : '--';
          const durMs = (sess.elapsedMs || 0) + (sess.active ? Math.max(0, Date.now() - sess.startedAt) : 0);
          const statusStr = sess.active ? '挂机运行中' : (sess.stopReason || '已停止');
          sumEl.innerHTML = `
            <div class="report-stat-cell"><span>参战 / 结算</span><strong>${sess.battles || 0} / ${sess.claimedResults || 0} 场</strong></div>
            <div class="report-stat-cell"><span>累计耗时</span><strong>${formatDurationShort(durMs)}</strong></div>
            <div class="report-stat-cell"><span>MVP 次数/率</span><strong>${sess.mvpCount || 0} 次 (${mvpRate})</strong></div>
            <div class="report-stat-cell"><span>准MVP 次数/率</span><strong>${sess.semiMvpCount || 0} 次 (${semiRate})</strong></div>
            <div class="report-stat-cell"><span>消耗药水</span><strong>RP×${sess.rpPotions || 0} / AP×${sess.apPotions || 0}</strong></div>
            <div class="report-stat-cell"><span>本次重连${sess.relayHits > 0 ? ' / 联动' : ''}</span><strong>${sess.reconnectCount || 0} 次${sess.relayHits > 0 ? ` / 命中 ${sess.relayHits} 场` : ''}</strong></div>
            <div class="report-stat-cell wide"><span>状态 / 停手原因</span><strong class="session-status"></strong></div>
          `;
          sumEl.querySelector('.session-status').textContent = statusStr;
        }
      }
      const recEl = $('raid-reconnect-list');
      if (recEl) {
        if (recList.length === 0) {
          recEl.innerHTML = '<li>暂无掉线重连记录（网络稳定）</li>';
        } else {
          recEl.replaceChildren(
            ...recList.map((r) => {
              const li = document.createElement('li');
              li.className = r.ok ? 'is-ok' : 'is-fail';
              li.textContent = `[${r.timeStr || '--'}] ${r.reason || '掉线'} → ${r.outcome || ''}`;
              return li;
            })
          );
        }
      }
    }
  }
}

function renderDailyQuotaStrip(state, busy) {
  const el = $('daily-quota-strip');
  const resetBtn = $('btn-reset-daily-quota');
  if (resetBtn) resetBtn.disabled = Boolean(busy);
  if (!el) return;
  const dq = state && state.dailyQuota;
  if (!dq || !dq.today) {
    el.textContent = '今日消耗：AP药 0 · RP药 0 · 扫荡券 0';
    return;
  }
  const fmtPair = (label, used, cap) => (cap > 0 ? `${label} ${used}/${cap}` : `${label} ${used}`);
  const t = dq.today;
  const c = dq.caps || {};
  const parts = [
    fmtPair('AP药', t.apPotions || 0, c.apPotions || 0),
    fmtPair('RP药', t.bpPotions || 0, c.bpPotions || 0),
    fmtPair('扫荡券', t.skipTickets || 0, c.skipTickets || 0),
  ];
  const warns = [];
  if (dq.ledgerOk === false) warns.push(dq.ledgerError || '账本读写异常（受每日上限保护的自动消耗已暂停）');
  if (dq.exhausted?.apPotions) warns.push('AP药达今日上限');
  if (dq.exhausted?.bpPotions) warns.push('RP药达今日上限');
  if (dq.exhausted?.skipTickets) warns.push('扫荡券达今日上限');
  el.classList.toggle('is-warn', warns.length > 0);
  el.textContent = `今日(${dq.resetDate})已用：${parts.join(' · ')}${warns.length ? ` ｜ ⚠ ${warns.join('、')}` : ''}`;
}

function renderRaidRelayPanel(state, busy) {
  const badge = $('raid-relay-badge');
  const statusEl = $('raid-relay-status');
  const launchBtn = $('btn-run-raid-relay');
  if (!badge || !statusEl || !launchBtn) return;

  const relay = state && state.raidRelay ? state.raidRelay : null;
  const activeSlot = getActiveSlotFromConfig(state && state.config);
  const regionLabel = relay && relay.region === 'jp' ? '日服' : '台服';
  const peers = relay && Array.isArray(relay.peerSlots) ? relay.peerSlots : [];
  const activeRooms = relay && Array.isArray(relay.activeRooms) ? relay.activeRooms : [];
  const sessHits = Number(state && state.raidSessionReport && state.raidSessionReport.relayHits) || 0;
  const slotsMap = (state && state.slots) || {};
  const connected = Boolean(state && state.engine && state.engine.connected);
  const readyPeers = peers.filter((pid) => {
    const p = slotsMap[String(pid)];
    return p && p.engine && p.engine.connected && !(p.runningState && p.runningState.running);
  });

  badge.classList.remove('is-ready', 'is-live');
  if (activeRooms.length > 0) {
    badge.classList.add('is-live');
    badge.textContent = `发车中 ×${activeRooms.length}`;
  } else if (peers.length > 0) {
    badge.classList.add('is-ready');
    badge.textContent = `同服可联动 (${peers.length + 1}开)`;
  } else {
    badge.textContent = '单开 / 异服';
  }

  launchBtn.disabled = Boolean(busy || !connected || readyPeers.length === 0);
  if (readyPeers.length > 0) {
    launchBtn.title = `号${activeSlot}自发开房 + 号${readyPeers.join('/')}自动联动抢本机车`;
  } else if (peers.length > 0) {
    launchBtn.title = `同服副号（号${peers.join('/')}）未进入游戏或正在运行其他任务`;
  } else {
    launchBtn.title = `请先开启多开，并让副号与当前号同属${regionLabel}`;
  }

  const parts = [];
  if (peers.length > 0) {
    parts.push(`同服槽位：号${activeSlot}（主）+ 号${peers.join('/')}（${regionLabel}）`);
  } else {
    parts.push(`当前仅有 1 个${regionLabel}槽位，开启多开并切至同服后可启用一键联动。`);
  }
  if (activeRooms.length > 0) {
    const desc = activeRooms.map((r) => `号${r.hostSlotId}「${r.stageName}」`).join('、');
    parts.push(`当前活跃本机车：${desc}`);
  }
  if (sessHits > 0) {
    parts.push(`本轮已精准联动命中 ${sessHits} 场`);
  }
  statusEl.textContent = parts.join(' · ');
}

// Use per-slot state transitions so hotkeys and global stops also get feedback.
const stoppingRuns = new Map();
function renderStopFeedback(state) {
  for (const [id, slot] of Object.entries(state.slots || {})) {
    const rs = slot.runningState;
    const pending = stoppingRuns.get(id);
    if (pending && (!rs?.running || rs.runToken !== pending.token)) {
      pending.toast?.remove();
      stoppingRuns.delete(id);
      showToast(`账号 ${id} 已停止`, 'success');
    }
    if (rs?.running && rs.stopping && !stoppingRuns.has(id)) {
      stoppingRuns.set(id, { token: rs.runToken, toast: showToast(`账号 ${id} 正在安全停止…`) });
    }
  }
}

async function requestRunStop(all = false) {
  try {
    const sid = getActiveSlotFromConfig(latestState.config);
    const hasTask = Object.values(latestState.slots || {}).some(s => s.runningState?.running);
    const ok = await (all ? window.helperApi.stopAllRuns() : window.helperApi.stopRun(sid));
    if (!ok || ok.ok === false) throw new Error(ok?.error || '未收到停止确认');
    if (all && !hasTask) showToast('当前没有正在运行的任务');
  } catch (err) {
    showToast('停止失败：' + (err.message || err), 'warn');
  }
}

const RAID_ATTR_LABELS = { 1: '火属性', 2: '水属性', 3: '风属性', 4: '土属性', 5: '光属性', 6: '暗属性' };

function updateRaidHostAttrBox(raidCat, raidMode, raidHostAttr) {
  const wrap = $('wrap-raidHostAttr');
  const hint = $('raid-host-attr-hint');
  if (!wrap) return;
  const isHost = raidMode === 'host' || raidMode === 'both';
  const attr = Number(raidHostAttr) || 0;
  wrap.style.opacity = raidCat !== 'event' ? '1' : '0.45';
  wrap.classList.toggle('is-host-focus', isHost && raidCat !== 'event');
  if (!hint) return;
  let msg = '';
  let warn = false;
  if (raidCat === 'event') {
    msg = '当前为「当前活动 RAID」，仅针对活动 Boss（常驻属性筛选不生效）。';
  } else if (isHost) {
    if (raidCat === 'auto' && attr > 0) {
      msg = `已选「${RAID_ATTR_LABELS[attr]}」；注意当前为「智能自动」，有活动时会优先召唤活动 Boss，想专刷常驻请将「RAID 类别」改为「常驻属性 RAID」。`;
      warn = true;
    } else if (attr > 0) {
      msg = `将仅自发（及筛选）常驻「${RAID_ATTR_LABELS[attr]}」对应勾选难度的 Boss。`;
    } else {
      msg = '当前为「全部属性」，自发时将按难度从高到低依次召唤可开房的常驻 Boss（想专刷暗/光等指定属性请在此选择）。';
      warn = true;
    }
  } else if (attr > 0) {
    msg = `抢车时将仅进入常驻「${RAID_ATTR_LABELS[attr]}」救援房（活动 RAID 不受此限制）。`;
  } else {
    msg = '对常驻 RAID 自发召唤与抢救援车均生效；想专刷某属性常驻 Boss 请在此选择。';
  }
  hint.textContent = msg;
  hint.classList.toggle('is-warn', warn);
}

function renderState(state) {
  renderStopFeedback(state);
  const firstLoad = !latestState;
  const previousOwner = repeatStageOwner();
  latestState = state;
  const accountChanged = previousOwner !== repeatStageOwner();
  const { config, runningState, engine } = state;
  const opts = config.options || {};
  const busy = Boolean(runningState.running);
  const activeSlot = getActiveSlotFromConfig(config);
  const slotTag = getSlotCountFromConfig(config) >= 2 ? `号${activeSlot} · ` : '';

  if (firstLoad) {
    switchTab(config.activeTab || 'daily', false);
  }
  applyTheme(config.theme || 'light');

  renderDualControls(state);
  renderUpdater(state.updater);

  // Topbar controls
  $('btn-pure').dataset.active = String(Boolean(config.pureCanvas));
  $('pure-label').textContent = config.pureCanvas ? '纯净' : '原页';
  if ($('raw-zoom-wrap')) {
    $('raw-zoom-wrap').hidden = Boolean(config.pureCanvas);
  }
  if ($('btn-zoom-reset')) {
    const pct = Math.round((Number(config.rawPageZoom) || 1) * 100);
    $('btn-zoom-reset').textContent = `${pct}%`;
  }
  if ($('btn-power-saver')) {
    $('btn-power-saver').dataset.active = String(Boolean(config.powerSaverMode));
    $('power-saver-label').textContent = config.powerSaverMode ? '15fps' : '省电';
  }
  renderDailyAndRaidReport(state);
  if ($('btn-cn-patch')) {
    const isJpActive = (state.activeRegion || 'tw') === 'jp';
    $('btn-cn-patch').hidden = !isJpActive;
    $('btn-cn-patch').dataset.active = String(Boolean(config.cnPatchEnabled));
    $('cn-label').textContent = config.cnPatchEnabled ? '汉化中' : '日文原版';
  }
  const activeEd = state.activeEdition || config.edition || 'tw_com';
  const activeReg = state.activeRegion || (activeEd.startsWith('jp') ? 'jp' : 'tw');
  const activeEdMeta = state.activeEditionMeta || { badgeText: activeReg === 'jp' ? '日服' : '台服', label: activeReg === 'jp' ? '日服' : '台服' };
  const activeSlotRs = (state.slots && state.slots[activeSlot] && state.slots[activeSlot].runningState) || runningState;
  const activeSlotLocked = Boolean(activeSlotRs && (activeSlotRs.running || activeSlotRs.stopping));
  if ($('active-edition-select')) {
    const visibleCount = Array.isArray(state.visibleSlots) && state.visibleSlots.length
      ? state.visibleSlots.length
      : getSlotCountFromConfig(config);
    // In multi-open mode each pane already has its own edition selector; hide topbar dropdown to avoid ambiguity
    $('active-edition-select').hidden = visibleCount >= 2;
    if ($('active-edition-select').value !== activeEd) {
      $('active-edition-select').value = activeEd;
    }
    $('active-edition-select').dataset.region = activeReg;
    $('active-edition-select').disabled = activeSlotLocked;
  }
  if ($('player-region-badge')) {
    $('player-region-badge').textContent = activeEdMeta.badgeText || (activeReg === 'jp' ? '日服' : '台服');
    $('player-region-badge').className = `region-tag ${activeReg === 'jp' ? 'region-jp' : 'region-tw'}`;
  }
  for (const sid of [1, 2, 3, 4]) {
    const sel = $(`pane-edition-${sid}`);
    const sInfo = state.slots && state.slots[sid];
    const sRs = sInfo && sInfo.runningState;
    const sLocked = Boolean(sRs && (sRs.running || sRs.stopping));
    if (sel) {
      if (sInfo && sInfo.edition) {
        if (sel.value !== sInfo.edition) sel.value = sInfo.edition;
        sel.dataset.region = sInfo.region || (sInfo.edition.startsWith('jp') ? 'jp' : 'tw');
      }
      sel.disabled = sLocked;
    }
    if (sid >= 2) {
      const closeBtn = $(`btn-close-slot${sid}`);
      if (closeBtn) closeBtn.disabled = sLocked;
    }
  }
  if ($('cn-stats-hint') && state.i18nStats) {
    const offCnt = Number(state.i18nStats.officialDictCount || 0);
    const offPart = offCnt > 0 ? ` · 官译 ${offCnt}` : '';
    $('cn-stats-hint').textContent = `离线 ${state.i18nStats.dictCount}${offPart} · 缓存 ${state.i18nStats.cacheCount}`;
  }
  renderWeaponQuestPanel(state);
  if ($('opt-assetCacheEnabled')) {
    $('opt-assetCacheEnabled').checked = config.assetCacheEnabled !== false;
  }
  if ($('asset-cache-hint') && state.assetCache) {
    const ac = state.assetCache;
    const mb = (ac.totalBytes / (1024 * 1024)).toFixed(1);
    const hitText = ac.sessionHits > 0 ? ` · 命中 ${ac.sessionHits} 次` : '';
    $('asset-cache-hint').textContent = ac.scanned
      ? `${ac.fileCount} 文件 / ${mb} MB${hitText}`
      : '扫描中…';
    const pl = ac.preload || {};
    $('asset-directory').textContent = ac.directory || '读取中…';
    $('asset-directory-error').hidden = !ac.locationError;
    $('asset-directory-error').textContent = ac.locationError || '';
    const busyCache = Boolean(pl.running || ac.changing);
    $('btn-asset-choose').disabled = busyCache;
    $('btn-asset-reset').disabled = busyCache || Boolean(ac.isDefault);
    const statusEl = $('asset-preload-status');
    const preloadBtn = $('btn-asset-preload');
    const clearBtn = $('btn-asset-clear');
    if (statusEl) {
      statusEl.hidden = !pl.text;
      if (pl.text) statusEl.textContent = pl.text;
    }
    if (preloadBtn) {
      preloadBtn.disabled = Boolean(ac.changing || (ac.locationError && !pl.running));
      preloadBtn.textContent = pl.running ? '停止预下载' : '一键预下载';
      preloadBtn.dataset.running = String(Boolean(pl.running));
    }
    if (clearBtn) {
      clearBtn.disabled = busyCache || Boolean(ac.locationError);
    }
  }
  if ($('guard-next-hint')) {
    if (config.autoGuardEnabled && state.autoGuardNextAt) {
      const dt = new Date(state.autoGuardNextAt);
      const hh = String(dt.getHours()).padStart(2, '0');
      const mm = String(dt.getMinutes()).padStart(2, '0');
      $('guard-next-hint').textContent = `下次 ${hh}:${mm}`;
    } else {
      $('guard-next-hint').textContent = '未开启';
    }
  }
  const muteBtn = $('btn-mute');
  muteBtn.dataset.muted = String(Boolean(config.muted));
  muteBtn.title = config.muted ? '当前操控账号已静音（点击开启声音）' : '当前操控账号声音开启（点击静音）';
  $('mute-label').textContent = config.muted ? '已静音' : '声音开启';

  // Connection pill (clean, concise)
  const pill = $('conn-pill');
  const place = (engine && engine.place) || { key: 'DISCONNECTED', label: '等待进入游戏…', inGame: false };
  const shortPlace = String(place.label || '').split(' · ')[0];
  if (engine && engine.connected && place.inGame) {
    pill.dataset.state = 'ready';
    $('conn-text').textContent = `${slotTag}${shortPlace || '已连接'}`;
  } else if (engine && engine.connected && place.onTitle) {
    pill.dataset.state = 'title';
    $('conn-text').textContent = `${slotTag}标题画面就绪`;
  } else {
    pill.dataset.state = 'disconnected';
    $('conn-text').textContent = `${slotTag}${shortPlace || '等待进入游戏…'}`;
  }

  // Player stats — STRICT PRIVACY: never display account ID / userCd!
  const p = engine && engine.player;
  if (p) {
    $('player-name').textContent = p.name || '导师';
    $('player-rank').hidden = false;
    $('player-rank').textContent = `Rank ${p.level}`;
    $('potion-pill').hidden = false;
    $('potion-pill').textContent = `AP药 ${p.apPotions ?? 0} · RP药 ${p.bpPotions ?? 0}`;
    $('player-place').textContent = `当前场景：${shortPlace || place.label}`;
    const apText = `${p.ap} / ${p.maxAp || '--'}`;
    const bpText = `${p.bp} / ${p.maxBp || '--'}`;
    const goldText = formatNumber(p.gold);
    const gemText = formatNumber(p.totalGem);
    $('stat-ap').textContent = apText;
    $('stat-ap').title = apText;
    $('stat-bp').textContent = bpText;
    $('stat-bp').title = bpText;
    $('stat-gold').textContent = goldText;
    $('stat-gold').title = goldText;
    $('stat-gem').textContent = gemText;
    $('stat-gem').title = gemText;
  } else {
    $('player-name').textContent = config.dualMode ? `账号 ${activeSlot} 待连接` : '等待读取角色数据';
    $('player-rank').hidden = true;
    $('potion-pill').hidden = true;
    $('player-place').textContent = place.label || '请在左侧登录 EROLABS 并进入游戏';
    $('stat-ap').textContent = '-- / --';
    $('stat-ap').title = '';
    $('stat-bp').textContent = '-- / --';
    $('stat-bp').title = '';
    $('stat-gold').textContent = '--';
    $('stat-gold').title = '';
    $('stat-gem').textContent = '--';
    $('stat-gem').title = '';
  }

  const onTitle = Boolean(engine && engine.connected && place.onTitle);
  $('btn-enter-title').hidden = !onTitle;
  $('btn-enter-title').disabled = busy;

  // Live running progress banner (single unified stop control)
  $('run-banner').hidden = !busy;
  if (busy) {
    $('run-banner-text').textContent = runningState.progressText || '正在执行自动化任务…';
    $('btn-banner-stop').disabled = Boolean(runningState.stopping);
  }

  // Teleport buttons
  const canTeleport = Boolean(engine && engine.connected && place.inGame && !busy && place.key !== 'BATTLE');
  for (const btn of document.querySelectorAll('.chip-btn[data-tp]')) {
    btn.disabled = !canTeleport;
  }

  // Daily tab pending pill (includes free 50 gems!)
  const b = engine && engine.badges;
  const dailyPill = $('tab-pill-daily');
  if (b) {
    let pendingDaily = 0;
    if (b.freeShopItems > 0) pendingDaily++;
    if (b.vipAvailable) pendingDaily++;
    if (b.dailyQuizAvailable) pendingDaily++;
    if (b.goldShopItems > 0) pendingDaily++;
    if (b.dailyAreasRemain > 0) pendingDaily++;
    if (b.harvestActionable) pendingDaily++;
    if (b.receivableExpedition) pendingDaily++;
    if (missionClaimCount(b, config.options) > 0) pendingDaily++;
    dailyPill.hidden = pendingDaily <= 0;
    dailyPill.textContent = String(pendingDaily);
  } else if (dailyPill) {
    dailyPill.hidden = true;
    dailyPill.textContent = '';
  }

  // Primary Action buttons across 4 tabs
  const caps = (engine && engine.capabilities) || null;
  const ringUnsupported = Boolean(caps && caps.ringForge && caps.ringForge.supported === false);
  const canRun = Boolean(engine && engine.connected && (place.inGame || place.onTitle) && !busy);
  $('btn-run-all').disabled = !canRun;
  setPrimaryBtnState(
    'btn-run-all',
    busy && runningState.mode === 'daily',
    busy && runningState.mode === 'daily'
      ? '正在执行日常流水线…'
      : config.dualMode
        ? `一键完成账号 ${activeSlot} 日常`
        : '一键完成今日日常'
  );

  $('btn-run-push').disabled = !canRun;
  setPrimaryBtnState(
    'btn-run-push',
    busy && runningState.mode === 'push',
    busy && runningState.mode === 'push' ? '正在自动推图…' : '开始自动推图'
  );

  $('btn-run-raid').disabled = !canRun;
  setPrimaryBtnState(
    'btn-run-raid',
    busy && runningState.mode === 'raid',
    busy && runningState.mode === 'raid' ? 'RAID 自动挂机中…' : '开始 RAID 挂机'
  );

  $('btn-run-mining').disabled = !canRun;
  setPrimaryBtnState(
    'btn-run-mining',
    busy && runningState.mode === 'mining',
    busy && runningState.mode === 'mining' ? '正在挖掘未读剧情…' : '一键挖掘未读剧情'
  );

  $('btn-scan-stories').disabled = !canRun;

  $('btn-run-ring-draw').disabled = !canRun || ringUnsupported;
  $('btn-run-ring-draw').title = ringUnsupported
    ? ((caps.ringForge && caps.ringForge.reason) || '当前服务器暂未实装戒指洗练')
    : '';
  setPrimaryBtnState(
    'btn-run-ring-draw',
    busy && runningState.mode === 'ring',
    busy && runningState.mode === 'ring' ? '正在批量抽词条…' : '开始批量抽词条'
  );
  $('btn-scan-ring').disabled = !canRun || ringUnsupported;

  // Task checkboxes & single-run buttons (with TW runtime capability gating)
  if ($('tw-cap-hint')) {
    if (caps) {
      const vals = Object.values(caps);
      const okCnt = vals.filter((v) => v && v.supported).length;
      const missingCnt = vals.filter((v) => v && v.supported === false).length;
      $('tw-cap-hint').textContent = `已支持 ${okCnt} · 未实装 ${missingCnt}`;
    } else {
      $('tw-cap-hint').textContent = '进游戏后自动探测';
    }
  }
  for (const key of TASK_KEYS) {
    const cap = caps && caps[key];
    const unsupported = Boolean(cap && cap.supported === false);
    const chk = $(`chk-${key}`);
    const row = chk ? chk.closest('.task-row, .task-item, li, label') : null;
    if (chk && document.activeElement !== chk) {
      chk.checked = unsupported ? false : Boolean(config.tasks[key]);
    }
    if (chk) chk.disabled = busy || unsupported;
    if (row) {
      row.style.opacity = unsupported ? '0.48' : '';
      if (unsupported && cap.reason) row.title = cap.reason;
    }
    renderBadge(key, state);
    if (unsupported) {
      const badgeEl = $(`badge-${key}`);
      if (badgeEl) {
        badgeEl.textContent = key === 'growthQuest' ? '待加载' : '台服未实装';
        badgeEl.dataset.tone = '';
      }
    }
  }
  for (const btn of document.querySelectorAll('.single-run')) {
    const tKey = btn.dataset.task || '';
    const cap = tKey && caps && caps[tKey];
    const unsupported = Boolean(cap && cap.supported === false);
    btn.disabled = !canRun || unsupported;
  }
  // Major module capability hints (e.g., Ring Forge / Score Attack)
  const ringTabBtn = document.querySelector('.tab-btn[data-tab="ring"]');
  if (ringTabBtn && caps && caps.ringForge && caps.ringForge.supported === false) {
    ringTabBtn.title = caps.ringForge.reason || '台服暂未实装戒指洗练';
    ringTabBtn.style.opacity = '0.55';
  } else if (ringTabBtn) {
    ringTabBtn.style.opacity = '';
  }

  // Dynamic selects
  populateDeckSelects(activeSlot, (engine && engine.decks) || [], opts);
  populateActiveEvents(activeSlot, (b && b.activeEvents) || [], opts.pushEventId);

  // Sync Daily inputs
  const setValIfIdle = (id, val) => {
    const el = $(id);
    if (el && (accountChanged || document.activeElement !== el)) el.value = String(val);
  };
  $('opt-growthAttr').value = String(opts[state.activeRegion === 'jp' ? 'growthAttrJp' : 'growthAttrTw'] ?? 0);
  setValIfIdle('opt-trainingScope', opts.trainingScope || 'all');
  setValIfIdle('opt-trainingLimit', opts.trainingLimit ?? 10);
  setValIfIdle('opt-apReserve', opts.apReserve ?? 0);
  setValIfIdle('opt-equipSaleMaxRarity', opts.equipSaleMaxRarity ?? 2);
  $('opt-onlyZeroAp').checked = Boolean(opts.onlyZeroAp);
  $('opt-dailyUseApPotion').checked = Boolean(opts.dailyUseApPotion);
  if ($('opt-dailyApLimitedOnly')) $('opt-dailyApLimitedOnly').checked = opts.dailyApLimitedOnly !== false;
  setValIfIdle('opt-maxApPotions', opts.maxApPotions ?? 5);
  $('opt-harvestAutoReceive').checked = opts.harvestAutoReceive !== false;
  $('opt-claimEventMissions').checked = opts.claimEventMissions === true;
  $('opt-allowApOverflow').checked = Boolean(opts.allowApOverflow);

  // Sync Push inputs
  const pTarget = opts.pushTarget || 'main_normal';
  const isRepeatTarget = ['repeat_stage', 'event_repeat', 'event_daily_battle', 'weapon_repeat', 'favorite_repeat'].includes(pTarget);
  const isFavRaidSelected = pTarget === 'favorite_repeat' && opts.repeatStageSource === 'event_raid';
  syncRepeatSelection(opts, firstLoad || accountChanged);
  setValIfIdle('opt-pushTarget', pTarget);
  if ($('opt-pushApBoostMult')) setValIfIdle('opt-pushApBoostMult', opts.pushApBoostMult ?? 6);
  setValIfIdle('opt-pushDeckStrategy', opts.pushDeckStrategy || 'counter');
  setValIfIdle('opt-pushMaxStages', opts.pushMaxStages ?? 15);
  setValIfIdle('opt-pushFriendAttr', opts.pushFriendAttr ?? 0);
  setValIfIdle('opt-pushMaxApPotions', opts.pushMaxApPotions ?? 5);
  $('opt-pushUseApPotion').checked = Boolean(opts.pushUseApPotion);
  if ($('opt-pushApLimitedOnly')) $('opt-pushApLimitedOnly').checked = opts.pushApLimitedOnly !== false;
  $('wrap-pushEventId').hidden = pTarget !== 'event' && pTarget !== 'event_repeat' && pTarget !== 'event_daily_battle';
  if ($('wrap-pushApBoostMult')) $('wrap-pushApBoostMult').hidden = !isRepeatTarget || isFavRaidSelected;
  if ($('wrap-repeatStage')) $('wrap-repeatStage').hidden = pTarget !== 'repeat_stage' && pTarget !== 'favorite_repeat';
  if ($('repeat-stage-label')) {
    $('repeat-stage-label').textContent =
      pTarget === 'favorite_repeat'
        ? '游戏内收藏副本（活动 / 活动RAID自开 / 常驻）'
        : '指定已通关关卡（活动 / 武器碎片 / 主线）';
  }
  if ($('wrap-favorite-skip-ops')) $('wrap-favorite-skip-ops').hidden = pTarget !== 'favorite_repeat';
  if ($('btn-skip-fav-selected')) $('btn-skip-fav-selected').disabled = busy || favSkipPending || !opts.repeatStageId;
  if ($('btn-skip-fav-all')) $('btn-skip-fav-all').disabled = busy || favSkipPending;
  $('wrap-pushDeckId').hidden = (opts.pushDeckStrategy || 'counter') !== 'fixed';

  // Sync RAID inputs
  const raidCat = opts.raidCategory || 'auto';
  setValIfIdle('opt-raidCategory', raidCat);
  setValIfIdle('opt-raidMode', opts.raidMode || 'rescue');
  setValIfIdle('opt-raidRelayMode', opts.raidRelayMode || 'off');
  setValIfIdle('opt-raidRescueSource', opts.raidRescueSource || 'all');
  renderRaidRelayPanel(state, busy);
  setValIfIdle('opt-raidMaxBattles', opts.raidMaxBattles ?? 20);
  setValIfIdle('opt-raidMaxDurationMin', opts.raidMaxDurationMin ?? 0);
  setValIfIdle('opt-raidMaxConsecutiveLosses', opts.raidMaxConsecutiveLosses ?? 0);
  setValIfIdle('opt-raidMaxEntryCount', opts.raidMaxEntryCount ?? 0);
  setValIfIdle('opt-raidMinBossHpPct', opts.raidMinBossHpPct ?? 0);
  setValIfIdle('opt-runMaxApPotions', opts.runMaxApPotions ?? 0);
  setValIfIdle('opt-runMaxBpPotions', opts.runMaxBpPotions ?? 0);
  setValIfIdle('opt-runMaxSkipTickets', opts.runMaxSkipTickets ?? 0);
  setValIfIdle('opt-dailyMaxApPotions', opts.dailyMaxApPotions ?? 0);
  setValIfIdle('opt-dailyMaxBpPotions', opts.dailyMaxBpPotions ?? 0);
  setValIfIdle('opt-dailyMaxSkipTickets', opts.dailyMaxSkipTickets ?? 0);
  renderDailyQuotaStrip(state, busy);
  renderEnhancedPanels(state);
  setValIfIdle('opt-raidHostAttr', opts.raidHostAttr ?? 0);
  setValIfIdle('opt-raidSwitchTurn', opts.raidSwitchTurn ?? 0);
  setValIfIdle('opt-raidDeckStrategy', opts.raidDeckStrategy || 'last');
  setValIfIdle('opt-raidFriendAttr', opts.raidFriendAttr ?? 0);
  setValIfIdle('opt-raidMaxBpPotions', opts.raidMaxBpPotions ?? 5);
  setValIfIdle('opt-raidMaxApPotions', opts.raidMaxApPotions ?? 3);
  if ($('opt-raidFollowGameBossFilter')) $('opt-raidFollowGameBossFilter').checked = opts.raidFollowGameBossFilter !== false;
  $('opt-raidUseBpPotion').checked = Boolean(opts.raidUseBpPotion);
  if ($('opt-raidBpLimitedOnly')) $('opt-raidBpLimitedOnly').checked = opts.raidBpLimitedOnly !== false;
  $('opt-raidUseApPotion').checked = Boolean(opts.raidUseApPotion);
  if ($('opt-raidApLimitedOnly')) $('opt-raidApLimitedOnly').checked = opts.raidApLimitedOnly !== false;
  $('opt-raidAutoRescue').checked = opts.raidAutoRescue !== false;
  updateRaidHostAttrBox(raidCat, opts.raidMode || 'rescue', Number(opts.raidHostAttr) || 0);
  $('opt-raidDeckId').disabled = (opts.raidDeckStrategy || 'last') !== 'fixed';
  syncVisualDeckPicker($('opt-raidDeckId'));

  const selectedDiffs = Array.isArray(opts.raidDifficulties)
    ? opts.raidDifficulties.map(Number)
    : [20, 30, 40, 41, 50, 60];
  for (const btn of document.querySelectorAll('#raid-diff-group .pill-toggle')) {
    btn.dataset.on = String(selectedDiffs.includes(Number(btn.dataset.diff)));
  }

  // Lock task settings while running to prevent accidental misclicks during AFK
  applyRunningSettingsLock(busy);

  // Sync Mining inputs
  setValIfIdle('opt-miningLimit', opts.miningLimit ?? 25);
  renderStoryMiningPanel(state);

  // Sync Ring Forging panel
  renderRingPanel(state);

  // Sync Smart Deck Builder panel
  renderDeckPanel(state);

  // Sync Score Attack / Budokai panel
  renderScoreAttackPanel(state);

  // Keep TW mirror URL input synced whenever the settings drawer is closed (e.g., after topbar mirror switch)
  if ($('tw-entry-url') && (firstLoad || !$('proxy-drawer') || $('proxy-drawer').hidden)) {
    const entryUrl = config.twEntryUrl || 'https://www.ero-labs.com/cn/game/crave-saga-x';
    if (document.activeElement !== $('tw-entry-url')) {
      $('tw-entry-url').value = entryUrl;
    }
    if ($('tw-entry-preset') && document.activeElement !== $('tw-entry-preset')) {
      const presetOpt = Array.from($('tw-entry-preset').options).find((o) => o.value === entryUrl);
      $('tw-entry-preset').value = presetOpt ? entryUrl : 'custom';
    }
  }

  if (firstLoad) {
    $('proxy-mode').value = config.proxyMode || 'system';
    $('proxy-rules').value = config.proxyRules || '';
    $('proxy-rules-wrap').style.display = config.proxyMode === 'custom' ? 'flex' : 'none';
    if ($('cn-provider')) {
      const prov = config.cnProvider || 'free';
      $('cn-provider').value = prov;
      $('cn-api-base').value = config.cnApiBaseUrl || 'https://api.openai.com/v1';
      $('cn-api-model').value = config.cnApiModel || 'gpt-4o-mini';
      if (document.activeElement !== $('cn-api-key')) {
        $('cn-api-key').value = '';
      }
      $('cn-api-key').placeholder = config.hasCnApiKey
        ? `已安全保存 (${config.cnApiKeyMasked || '***'})，留空保持不变`
        : 'sk-...';
      const showLlm = prov === 'openai';
      $('cn-api-base-wrap').hidden = !showLlm;
      $('cn-api-model-wrap').hidden = !showLlm;
      $('cn-api-key-wrap').hidden = !showLlm;
    }
    if ($('opt-raidReconnect')) $('opt-raidReconnect').checked = config.raidReconnect === true;
    if ($('opt-humanizedDelay')) {
      $('opt-humanizedDelay').checked = config.humanizedDelay !== false;
    }
    if ($('proxy-jp-mode') && config.proxyJp) {
      $('proxy-jp-mode').value = config.proxyJp.mode || 'system';
      $('proxy-jp-rules').value = config.proxyJp.rules || '';
      if ($('proxy-jp-rules-wrap')) {
        $('proxy-jp-rules-wrap').style.display = $('proxy-jp-mode').value === 'custom' ? 'flex' : 'none';
      }
    }
    if ($('proxy-tw-mode') && config.proxyTw) {
      $('proxy-tw-mode').value = config.proxyTw.mode || 'system';
      $('proxy-tw-rules').value = config.proxyTw.rules || '';
      if ($('proxy-tw-rules-wrap')) {
        $('proxy-tw-rules-wrap').style.display = $('proxy-tw-mode').value === 'custom' ? 'flex' : 'none';
      }
    }
    if ($('opt-desktopNotifyEnabled')) {
      $('opt-desktopNotifyEnabled').checked = config.desktopNotifyEnabled !== false;
    }
    if ($('opt-twAutoEnterGame')) {
      $('opt-twAutoEnterGame').checked = config.twAutoEnterGame !== false;
    }
    if ($('opt-autoGuardEnabled')) {
      $('opt-autoGuardIntervalMin').value = String(config.autoGuardIntervalMin || 60);
      $('opt-autoGuardExpedition').checked = config.autoGuardExpedition !== false;
      $('opt-autoGuardDailyAp').checked = Boolean(config.autoGuardDailyAp);
      $('opt-autoGuardRaidRp').checked = Boolean(config.autoGuardRaidRp);
    }
    renderLogs(state.logs || []);
  }
  if ($('opt-autoGuardEnabled')) $('opt-autoGuardEnabled').checked = Boolean(config.autoGuardEnabled);
  renderGuardPauses(state.slots);
}

// Topbar & Dual-Screen events
$('btn-dual').addEventListener('click', () => window.helperApi.toggleDualMode());
$('btn-pure').addEventListener('click', () => window.helperApi.togglePureCanvas());
if ($('btn-zoom-out')) {
  $('btn-zoom-out').addEventListener('click', () => {
    const cur = Number(latestState && latestState.config && latestState.config.rawPageZoom) || 1;
    window.helperApi.setRawZoom(Math.max(0.5, Math.round((cur - 0.05) * 100) / 100));
  });
}
if ($('btn-zoom-in')) {
  $('btn-zoom-in').addEventListener('click', () => {
    const cur = Number(latestState && latestState.config && latestState.config.rawPageZoom) || 1;
    window.helperApi.setRawZoom(Math.min(1.5, Math.round((cur + 0.05) * 100) / 100));
  });
}
if ($('btn-zoom-reset')) {
  $('btn-zoom-reset').addEventListener('click', () => window.helperApi.setRawZoom(1));
}
if ($('btn-power-saver')) {
  $('btn-power-saver').addEventListener('click', () => window.helperApi.togglePowerSaver());
}
if ($('btn-party-status')) {
  $('btn-party-status').addEventListener('click', () => window.helperApi.openPartyStatus());
}
if ($('btn-deck-party-status')) {
  $('btn-deck-party-status').addEventListener('click', () => window.helperApi.openPartyStatus());
}
if ($('btn-mute-all')) {
  $('btn-mute-all').addEventListener('click', () => window.helperApi.toggleMuteAll());
}
$('btn-mute').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  window.helperApi.toggleMuteAll();
});
$('btn-cn-patch').addEventListener('click', () => window.helperApi.toggleCnPatch());
$('btn-wiki').addEventListener('click', () => window.helperApi.openWiki());
if ($('btn-logs')) $('btn-logs').addEventListener('click', () => window.helperApi.openLogs());
if ($('btn-popout-log')) $('btn-popout-log').addEventListener('click', () => window.helperApi.openLogs());
$('btn-cn-patch').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  $('proxy-drawer').hidden = false;
});
$('cn-provider').addEventListener('change', () => {
  const showLlm = $('cn-provider').value === 'openai';
  $('cn-api-base-wrap').hidden = !showLlm;
  $('cn-api-model-wrap').hidden = !showLlm;
  $('cn-api-key-wrap').hidden = !showLlm;
});
$('btn-cn-save').addEventListener('click', async () => {
  const typedKey = ($('cn-api-key').value || '').trim();
  const patch = {
    cnProvider: $('cn-provider').value,
    cnApiBaseUrl: ($('cn-api-base').value || '').trim(),
    cnApiModel: ($('cn-api-model').value || '').trim(),
  };
  if (typedKey) {
    patch.cnApiKey = typedKey;
  }
  await window.helperApi.updateConfig(patch);
  $('cn-api-key').value = '';
});
$('btn-cn-clear-cache').addEventListener('click', () => window.helperApi.clearI18nCache());
if ($('btn-cn-sync-official')) {
  $('btn-cn-sync-official').addEventListener('click', async () => {
    const btn = $('btn-cn-sync-official');
    const prevText = btn.textContent;
    btn.disabled = true;
    btn.textContent = '同步中…';
    try {
      const res = await window.helperApi.syncOfficialI18n();
      if (res && res.ok) {
        btn.textContent = `已同步 ${res.officialDictCount} 条`;
      } else {
        btn.textContent = '需先登录台服';
        if (res && res.error) window.alert(res.error);
      }
    } catch {
      btn.textContent = '同步失败';
    } finally {
      setTimeout(() => {
        btn.textContent = prevText;
        btn.disabled = false;
      }, 2200);
    }
  });
}
$('opt-assetCacheEnabled').addEventListener('change', (e) => {
  window.helperApi.updateConfig({ assetCacheEnabled: e.target.checked });
});
async function chooseAssetCache(reset) {
  try {
    const result = await window.helperApi.chooseAssetCache(reset);
    if (result?.canceled) return;
    if (!result?.ok) throw new Error(result?.error || '请稍后重试');
    if (result.unchanged) return showToast('当前已使用此目录');
    if (result.skipped) return showToast(`已切换目录，${result.skipped} 个资源未完全迁移，请保留原目录`, 'warn', 6000);
    showToast(result.moved ? `已迁移 ${result.moved} 个资源并切换目录` : '已切换缓存目录', 'success');
  } catch (err) {
    showToast('缓存目录切换失败：' + (err.message || err), 'warn', 6000);
  }
}
$('btn-asset-choose').addEventListener('click', () => chooseAssetCache(false));
$('btn-asset-reset').addEventListener('click', () => chooseAssetCache(true));
$('btn-asset-open').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await window.helperApi.openAssetCache();
    if (!result?.ok) throw new Error(result?.error || '请稍后重试');
  } catch (err) {
    showToast('无法打开缓存目录：' + (err.message || err), 'warn');
  } finally {
    button.disabled = false;
  }
});
$('btn-cache-reload').addEventListener('click', async () => {
  if (!window.confirm('刷新当前账号并绕过资源缓存 5 分钟？将中断当前页面，不会删除缓存或登录数据。')) return;
  try {
    const result = await window.helperApi.reloadGame(undefined, true);
    if (!result || result.ok === false) throw new Error(result?.error || '游戏窗口未就绪');
  } catch (err) { window.alert(err.message || String(err)); }
});
$('btn-asset-clear').addEventListener('click', async () => {
  const res = await window.helperApi.clearAssetCache();
  if (res && !res.ok && res.error) {
    const statusEl = $('asset-preload-status');
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = res.error;
    }
  }
});
$('btn-asset-preload').addEventListener('click', async () => {
  const running = $('btn-asset-preload').dataset.running === 'true';
  if (running) {
    await window.helperApi.stopPreloadAssets();
    return;
  }
  const scope = $('asset-preload-scope') ? $('asset-preload-scope').value : 'raid';
  const statusEl = $('asset-preload-status');
  if (statusEl) {
    statusEl.hidden = false;
    statusEl.textContent = '正在读取游戏资源清单…';
  }
  try {
    const activeSlot = getActiveSlotFromConfig(latestState && latestState.config);
    const res = await window.helperApi.preloadAssets(scope, activeSlot);
    if (res && !res.ok && res.error && statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = res.error;
    }
  } catch (err) {
    if (statusEl) {
      statusEl.hidden = false;
      statusEl.textContent = `预下载启动异常：${(err && err.message) || err}`;
    }
  }
});
$('opt-humanizedDelay').addEventListener('change', (e) => {
  window.helperApi.updateConfig({ humanizedDelay: e.target.checked });
});
if ($('opt-desktopNotifyEnabled')) {
  $('opt-desktopNotifyEnabled').addEventListener('change', (e) => {
    window.helperApi.updateConfig({ desktopNotifyEnabled: e.target.checked });
  });
}
$('opt-raidReconnect')?.addEventListener('change', (e) => {
  window.helperApi.updateConfig({ raidReconnect: e.target.checked });
});

if ($('opt-twAutoEnterGame')) {
  $('opt-twAutoEnterGame').addEventListener('change', (e) => {
    window.helperApi.updateConfig({ twAutoEnterGame: e.target.checked });
  });
}

const AUTO_GUARD_BINDINGS = {
  'opt-autoGuardEnabled': () => ({ autoGuardEnabled: $('opt-autoGuardEnabled').checked }),
  'opt-autoGuardIntervalMin': () => ({
    autoGuardIntervalMin: Math.max(15, Math.min(360, Number($('opt-autoGuardIntervalMin').value) || 60)),
  }),
  'opt-autoGuardExpedition': () => ({ autoGuardExpedition: $('opt-autoGuardExpedition').checked }),
  'opt-autoGuardDailyAp': () => ({ autoGuardDailyAp: $('opt-autoGuardDailyAp').checked }),
  'opt-autoGuardRaidRp': () => ({ autoGuardRaidRp: $('opt-autoGuardRaidRp').checked }),
};
for (const [gid, getPatch] of Object.entries(AUTO_GUARD_BINDINGS)) {
  const el = $(gid);
  if (el) {
    el.addEventListener('change', () => window.helperApi.updateConfig(getPatch()));
  }
}
$('btn-mute').addEventListener('click', () => window.helperApi.toggleMute());
$('btn-reload').addEventListener('click', () => window.helperApi.reloadGame());
$('btn-dmm-login').addEventListener('click', () => {
  window.helperApi.goDmmLogin();
  $('proxy-drawer').hidden = true;
  $('btn-proxy').dataset.active = 'false';
});
$('btn-logout-relogin').addEventListener('click', async () => {
  const { slotId: activeSlot, region, edition } = captureActiveDeckTargetContext();
  const edName = region === 'tw' ? 'EROLABS' : 'DMM / FANZA';
  const ok = window.confirm(`确定要退出「账号 ${activeSlot}」的当前 ${edName} 登录态并重新登录吗？（多开模式下不会影响其他账号）`);
  if (!ok) return;
  const result = await window.helperApi.logoutRelogin(activeSlot, edition);
  if (!result?.ok) return window.alert(result?.error || '退出失败，请重新确认账号');
  $('proxy-drawer').hidden = true;
  $('btn-proxy').dataset.active = 'false';
});
$('btn-dmm-home').addEventListener('click', () => window.helperApi.goDmmEntry());
$('btn-theme').addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(next);
  window.helperApi.updateConfig({ theme: next });
});

for (const btn of document.querySelectorAll('[data-select-slot]')) {
  btn.addEventListener('click', () => {
    window.helperApi.selectSlot(Number(btn.dataset.selectSlot));
  });
}

for (const btn of document.querySelectorAll('[data-slot-mute]')) {
  btn.addEventListener('click', () => {
    window.helperApi.toggleMute(Number(btn.dataset.slotMute));
  });
}

for (const btn of document.querySelectorAll('[data-slot-reload]')) {
  btn.addEventListener('click', () => {
    window.helperApi.reloadGame(Number(btn.dataset.slotReload));
  });
}

function bindCloseSlotButton(sid) {
  const closeBtn = $(`btn-close-slot${sid}`);
  if (!closeBtn) return;
  closeBtn.addEventListener('click', async () => {
    const sRs = latestState?.slots?.[sid]?.runningState;
    if (closeBtn.disabled || (sRs && (sRs.running || sRs.stopping))) {
      showToast(`账号 ${sid} 正在运行或停止中，请等待任务结束再关闭`, 'warn');
      return;
    }
    closeBtn.disabled = true;
    try {
      const res = await window.helperApi.closeSlot(sid);
      if (res && res.ok === false && res.error) {
        showToast(res.error, 'warn');
      }
    } finally {
      const curRs = latestState?.slots?.[sid]?.runningState;
      closeBtn.disabled = Boolean(curRs && (curRs.running || curRs.stopping));
    }
  });
}
bindCloseSlotButton(2);
bindCloseSlotButton(3);
bindCloseSlotButton(4);

$('btn-proxy').addEventListener('click', () => {
  const drawer = $('proxy-drawer');
  drawer.hidden = !drawer.hidden;
  $('btn-proxy').dataset.active = String(!drawer.hidden);
});
$('btn-proxy-close').addEventListener('click', () => {
  $('proxy-drawer').hidden = true;
  $('btn-proxy').dataset.active = 'false';
});
if ($('tw-entry-preset')) {
  $('tw-entry-preset').addEventListener('change', () => {
    const v = $('tw-entry-preset').value;
    if (v && v !== 'custom' && $('tw-entry-url')) {
      $('tw-entry-url').value = v;
    }
  });
}
if ($('tw-entry-url')) {
  $('tw-entry-url').addEventListener('input', () => {
    if (!$('tw-entry-preset')) return;
    const v = $('tw-entry-url').value.trim();
    const match = Array.from($('tw-entry-preset').options).find((o) => o.value === v);
    $('tw-entry-preset').value = match ? v : 'custom';
  });
}
if ($('btn-test-mirrors')) {
  $('btn-test-mirrors').addEventListener('click', async () => {
    const btn = $('btn-test-mirrors');
    const box = $('mirror-test-result');
    btn.disabled = true;
    btn.textContent = '测速中…';
    try {
      const res = await window.helperApi.testMirrors();
      if (box && res && Array.isArray(res.results)) {
        box.hidden = false;
        box.innerHTML = res.results
          .map((r) => {
            const isFastest = res.fastest && res.fastest.url === r.url;
            const badge = r.ok ? `${escHtml(r.latencyMs)}ms` : escHtml(r.error || '超时');
            const cls = r.ok ? (isFastest ? 'mirror-chip fastest' : 'mirror-chip ok') : 'mirror-chip fail';
            const label = r.key === 'com' ? '主站' : r.key === 'cloud' ? '备用镜像' : '自定义';
            return `<button type="button" class="${cls}" data-pick-mirror="${escHtml(r.url)}" title="点击填入该镜像网址">${label} · ${badge}${isFastest ? ' ★' : ''}</button>`;
          })
          .join('');
        for (const chip of box.querySelectorAll('[data-pick-mirror]')) {
          chip.addEventListener('click', () => {
            const picked = chip.dataset.pickMirror;
            if ($('tw-entry-url')) $('tw-entry-url').value = picked;
            if ($('tw-entry-preset')) {
              const match = Array.from($('tw-entry-preset').options).find((o) => o.value === picked);
              $('tw-entry-preset').value = match ? picked : 'custom';
            }
          });
        }
      }
    } finally {
      btn.disabled = false;
      btn.textContent = '一键测速';
    }
  });
}
if ($('btn-export-diagnostics')) {
  $('btn-export-diagnostics').addEventListener('click', async () => {
    const btn = $('btn-export-diagnostics');
    btn.disabled = true;
    btn.textContent = '🩺 正在打包…';
    try {
      await window.helperApi.exportDiagnostics();
    } finally {
      btn.disabled = false;
      btn.textContent = '🩺 导出诊断包';
    }
  });
}
if ($('btn-export-config')) {
  $('btn-export-config').addEventListener('click', async () => {
    const btn = $('btn-export-config');
    btn.disabled = true;
    try {
      await window.helperApi.exportConfig();
    } finally {
      btn.disabled = false;
    }
  });
}
if ($('btn-import-config')) {
  $('btn-import-config').addEventListener('click', async () => {
    const btn = $('btn-import-config');
    btn.disabled = true;
    try {
      const res = await window.helperApi.importConfig();
      if (res && res.ok && res.state) {
        latestState = null; // trigger full form re-sync
        renderState(res.state);
      }
    } finally {
      btn.disabled = false;
    }
  });
}
if ($('btn-tw-diagnostics')) {
  $('btn-tw-diagnostics').addEventListener('click', async () => {
    const btn = $('btn-tw-diagnostics');
    btn.disabled = true;
    btn.textContent = '🔍 正在扫描台服模块…';
    try {
      await window.helperApi.runDiagnostics();
    } finally {
      btn.disabled = false;
      btn.textContent = '🔍 运行台服兼容探针';
    }
  });
}
// Dual-Server Edition switchers (Titlebar + Dual-Strip)
async function applySlotEditionChange(sel, sid) {
  const activeSlot = latestState ? getActiveSlotFromConfig(latestState.config) : 1;
  const sRs = latestState?.slots?.[sid]?.runningState || (sid === activeSlot ? latestState?.runningState : null);
  if (sRs && (sRs.running || sRs.stopping)) {
    const curEd = latestState?.slots?.[sid]?.edition || (sid === activeSlot ? latestState?.activeEdition : '');
    if (curEd) sel.value = curEd;
    showToast(`账号 ${sid} 正在运行或停止中，请先停止后再切换区服`, 'warn');
    return;
  }
  sel.disabled = true;
  try {
    const res = await window.helperApi.setSlotEdition(sid, sel.value);
    if (res && res.ok === false && res.error) {
      showToast(res.error, 'warn');
    }
  } finally {
    const curRs = latestState?.slots?.[sid]?.runningState || (sid === activeSlot ? latestState?.runningState : null);
    sel.disabled = Boolean(curRs && (curRs.running || curRs.stopping));
  }
}
if ($('active-edition-select')) {
  $('active-edition-select').addEventListener('change', async () => {
    const sel = $('active-edition-select');
    const activeSlot = latestState ? getActiveSlotFromConfig(latestState.config) : 1;
    await applySlotEditionChange(sel, activeSlot);
  });
}
for (const sel of document.querySelectorAll('.pane-edition-select[data-slot-edition]')) {
  sel.addEventListener('change', async () => {
    const sid = Number(sel.dataset.slotEdition) || 1;
    await applySlotEditionChange(sel, sid);
  });
}

// 3-Tab Settings Center switcher
function switchSettingsTab(tabKey) {
  for (const btn of document.querySelectorAll('.settings-tab-btn[data-settings-tab]')) {
    btn.setAttribute('aria-selected', String(btn.dataset.settingsTab === tabKey));
  }
  for (const pane of document.querySelectorAll('.settings-pane[data-settings-pane]')) {
    pane.hidden = pane.dataset.settingsPane !== tabKey;
  }
}
for (const btn of document.querySelectorAll('.settings-tab-btn[data-settings-tab]')) {
  btn.addEventListener('click', () => switchSettingsTab(btn.dataset.settingsTab));
}

if ($('proxy-jp-mode')) {
  $('proxy-jp-mode').addEventListener('change', () => {
    if ($('proxy-jp-rules-wrap')) {
      $('proxy-jp-rules-wrap').style.display = $('proxy-jp-mode').value === 'custom' ? 'flex' : 'none';
    }
  });
}
if ($('proxy-tw-mode')) {
  $('proxy-tw-mode').addEventListener('change', () => {
    if ($('proxy-tw-rules-wrap')) {
      $('proxy-tw-rules-wrap').style.display = $('proxy-tw-mode').value === 'custom' ? 'flex' : 'none';
    }
  });
}

$('proxy-mode').addEventListener('change', () => {
  $('proxy-rules-wrap').style.display = $('proxy-mode').value === 'custom' ? 'flex' : 'none';
});
$('btn-proxy-save').addEventListener('click', async () => {
  await window.helperApi.applyProxy({
    twEntryUrl: $('tw-entry-url') ? $('tw-entry-url').value.trim() : '',
    proxyJp: {
      mode: $('proxy-jp-mode') ? $('proxy-jp-mode').value : 'system',
      rules: $('proxy-jp-rules') ? $('proxy-jp-rules').value.trim() : '',
    },
    proxyTw: {
      mode: $('proxy-tw-mode') ? $('proxy-tw-mode').value : 'system',
      rules: $('proxy-tw-rules') ? $('proxy-tw-rules').value.trim() : '',
    },
  });
  $('proxy-drawer').hidden = true;
  $('btn-proxy').dataset.active = 'false';
});

// Tab navigation
for (const btn of document.querySelectorAll('.tab-btn[data-tab]')) {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab, true));
}

// Run & Stop triggers (explicitly bind active slot + accountKey at click time to prevent cross-account race)
$('btn-enter-title').addEventListener('click', () => {
  const ctx = captureActiveDeckTargetContext();
  window.helperApi.runSingleTask('enter', ctx.slotId, undefined, ctx.accountKey || undefined);
});
$('btn-run-all').addEventListener('click', () => {
  const ctx = captureActiveDeckTargetContext();
  window.helperApi.runDailyAll(ctx.slotId, ctx.accountKey || undefined);
});
$('btn-run-dual-daily').addEventListener('click', () => window.helperApi.runDualDailyAll());
let launchPending = false;
function selectedLaunchEvent(slotId) {
  return Number(evSelectedBySlot[slotId]) || Number(latestState.engine?.badges?.activeEvents?.[0]?.eventId) || 0;
}

async function launchTask(kind, events = false) {
  if (launchPending || actionModalBusy || previewModalResolver || latestState?.runningState?.running) return;
  const ctx = captureActiveDeckTargetContext();
  const plan = latestState?.launchPlans?.[kind];
  if (!plan) return showToast('启动配置尚未同步，请稍后重试', 'warn');
  if (!events && kind === 'push') {
    if ($('opt-pushTarget').value !== plan.mode ||
        (plan.repeat && Number($('opt-pushApBoostMult').value) !== Number(plan.repeat.mult))) {
      return showToast('关卡或倍率设置正在同步，请稍后重新启动', 'warn');
    }
    if (plan.mode === 'repeat_stage' &&
        (repeatScanBusy || !$('opt-repeatStage').value || $('opt-repeatStage').value !== repeatValue(latestState.config.options))) {
      return showToast('请等待关卡读取完成，并确认当前账号的连战关卡', 'warn');
    }
  }
  const snapshot = JSON.stringify(plan);
  const eventId = events ? selectedLaunchEvent(ctx.slotId) : 0;
  const raid = kind === 'raid';
  const label = (events ? '活动' : '') + (raid ? 'RAID 挂机' : '自动推图');
  const event = events && raid ? currentEventRaid() : null;
  if (events && raid && !event) return showToast('请重新选择 RAID 活动', 'warn');
  const eventRaid = event ? {
    ...eventRaidPlan(latestState, event),
    apReserve: getSlotEventPlanState(ctx.slotId).apReserve,
  } : null;
  const local = events && !raid ? getSlotEventPlanState(ctx.slotId) : null;
  const eventPush = local ? {
    strategy: Number(local.pushTeam) ? 'fixed' : local.pushTeam, deckId: Number(local.pushTeam) || 0,
    maxStages: local.pushMax, apReserve: local.apReserve,
  } : null;
  const potions = events ? [] : plan.potions;
  const permanent = potions.filter(p => !p.limited);
  const hint = potions.map(p => p.resource + (p.limited ? ' 仅限时/活动' : ' 允许常驻')).join('、') || '不自动喝药';
  launchPending = true;
  let waiting;
  try {
    if (permanent.length) {
      const confirmed = await openLocalConfirmModal({
        title: `确认启动${label}（允许消耗常驻药水）`,
        lines: [
          `账号 ${ctx.slotId} · 最多 ${plan.max} ${raid ? '场' : '关'}`,
          ...plan.potions.map(p => `${p.resource}：${p.limited ? '仅限时/活动' : '允许消耗常驻药'}，上限 ${p.limit} 瓶`),
          raid && (plan.followBoss ? 'Boss 筛选：跟随游戏内勾选' : 'Boss 筛选：不限 Boss（按难度/属性）'),
        ].filter(Boolean),
        warning: '如需保护常驻药，请取消后勾选「仅喝限时 / 活动水」。',
      });
      if (!confirmed) return;
    }
    const now = captureActiveDeckTargetContext();
    if (ctx.slotId !== now.slotId || ctx.accountKey !== now.accountKey || ctx.edition !== now.edition ||
        snapshot !== JSON.stringify(latestState.launchPlans?.[kind]) || latestState.runningState.running ||
        (events && (!eventId || eventId !== selectedLaunchEvent(ctx.slotId)))) {
      showToast('账号、活动或任务设置已变化，请重新启动', 'warn');
      return;
    }
    waiting = showToast(`正在启动${label}…`);
    const run = raid ? window.helperApi.runRaidFarm : window.helperApi.runQuestPush;
    let result = await run(ctx.slotId, events ? 'events' : undefined,
      { eventId, eventRaid, eventPush, plan: snapshot, confirmed: permanent.length > 0 }, ctx.accountKey || undefined);
    if (result?.stalePlan) {
      await new Promise((r) => setTimeout(r, 80));
      const freshPlan = latestState?.launchPlans?.[kind];
      const freshPermanent = !events && Array.isArray(freshPlan?.potions) ? freshPlan.potions.filter(p => !p.limited) : [];
      const freshNow = captureActiveDeckTargetContext();
      if (freshPlan && freshPermanent.length === 0 &&
          freshNow.slotId === ctx.slotId && freshNow.accountKey === ctx.accountKey && freshNow.edition === ctx.edition) {
        result = await run(ctx.slotId, events ? 'events' : undefined,
          { eventId, eventRaid, eventPush, plan: JSON.stringify(freshPlan), confirmed: false }, ctx.accountKey || undefined);
      }
    }
    if (!result?.ok) throw new Error(result?.error || '未收到启动确认');
    showToast(`已启动${label}（${hint} · 运行中已锁定参数）`, 'success');
  } catch (err) {
    showToast(`${label}启动失败：${err.message || err}`, 'warn');
  } finally {
    waiting?.remove();
    launchPending = false;
  }
}
$('btn-run-push').addEventListener('click', () => launchTask('push'));
$('btn-run-raid').addEventListener('click', () => launchTask('raid'));
$('btn-reset-daily-quota')?.addEventListener('click', async () => {
  if (!latestState) return;
  const sid = getActiveSlotFromConfig(latestState.config);
  const res = await window.helperApi.resetDailyQuota(sid);
  if (!res || !res.ok) showToast((res && res.error) || '清零失败', 'warn');
  else showToast(`已清零账号 ${sid} 今日消耗配额记录`, 'success');
});
$('btn-run-raid-relay')?.addEventListener('click', async () => {
  if (!latestState) return;
  const activeSlot = getActiveSlotFromConfig(latestState.config);
  const relay = latestState.raidRelay || {};
  const peers = Array.isArray(relay.peerSlots) ? relay.peerSlots : [];
  if (!peers.length) {
    showToast('当前没有同区服副号在线，请先开启多开并将副号切到同一区服', 'warn');
    return;
  }
  const regionLabel = relay.region === 'jp' ? '日服' : '台服';
  const curRelayOpt = $('opt-raidRelayMode') ? $('opt-raidRelayMode').value : 'prefer';
  const followerMode = curRelayOpt === 'only' ? 'only' : 'prefer';
  const followerModeText = followerMode === 'only' ? '专蹲本机大号车（省 RP）' : '优先抢本机大号车（空闲时抢普通车）';
  const ok = window.confirm(
    `确认启动多开 RAID 联动开车？\n\n` +
    `• 区服：${regionLabel}\n` +
    `• 发车主号：账号 ${activeSlot}（自动自发 + 开启自动求援，按本号 AP/药水设置）\n` +
    `• 联动副号：账号 ${peers.join('、')}（${followerModeText}，按各自 RP/药水设置）\n\n` +
    `提示：建议大小号在游戏内互加好友或同公会，副号救援列表能更快刷出大号房间。`
  );
  if (!ok) return;
  const res = await window.helperApi.runRaidRelay({
    hostSlotId: activeSlot,
    followerRelayMode: followerMode,
  });
  if (!res || !res.ok) {
    showToast((res && res.error) || '联动开车启动失败', 'warn');
  } else {
    showToast(`已启动联动：号${res.hostSlotId}自发 + 号${(res.followerSlots || []).join('/')}跟车`, 'success');
  }
});
$('btn-ev-push')?.addEventListener('click', () => launchTask('push', true));
$('btn-ev-daily-battle')?.addEventListener('click', async () => {
  const btn = $('btn-ev-daily-battle');
  if (evDailyBattlePending || launchPending || latestState?.runningState?.running || btn?.disabled) return;
  const slot = latestState?.config?.activeSlot;
  if (!slot) return;
  const activeEvs = latestState?.engine?.badges?.activeEvents || [];
  const mapObj = typeof evSelectedBySlot === 'object' && evSelectedBySlot ? evSelectedBySlot : {};
  const eventId = Number(mapObj[slot]) || (activeEvs[0] ? Number(activeEvs[0].eventId) || 0 : 0);
  const planSt = typeof getSlotEventPlanState === 'function' ? getSlotEventPlanState(slot, latestState?.config?.options) : null;
  if (!eventId || planSt?.building) return;
  const ctx = captureActiveDeckTargetContext();
  const plan = latestState?.launchPlans?.push;
  if (!plan) return showToast('启动配置尚未同步，请稍后重试', 'warn');
  const sweepDeck = Number(planSt?.sweepDeck) || 0;
  const invokeDailyBattle = (planObj, targetSlot = ctx.slotId, targetKey = ctx.accountKey) => window.helperApi.runQuestPush(
    targetSlot,
    'events',
    {
      plan: JSON.stringify(planObj),
      eventId,
      eventDailyBattle: true,
      eventPush: {
        strategy: sweepDeck > 0 ? 'fixed' : 'last',
        deckId: sweepDeck,
        maxStages: Math.max(1, Math.min(100, Math.floor(Number(planSt?.dailyMax) || 15))),
        apReserve: Math.max(0, Math.min(9999, Math.floor(Number(planSt?.apReserve) || 0))),
        eventDailyBattle: true,
      },
    },
    targetKey || undefined
  );
  evDailyBattlePending = true;
  if (btn) btn.disabled = true;
  try {
    let res = await invokeDailyBattle(plan);
    if (res?.stalePlan) {
      await new Promise((r) => setTimeout(r, 80));
      const freshPlan = latestState?.launchPlans?.push;
      const freshNow = captureActiveDeckTargetContext();
      const freshEventId = Number(mapObj[freshNow.slotId]) || (latestState?.engine?.badges?.activeEvents?.[0] ? Number(latestState.engine.badges.activeEvents[0].eventId) || 0 : 0);
      if (freshPlan &&
          !latestState?.runningState?.running &&
          freshNow.slotId === ctx.slotId &&
          freshNow.accountKey === ctx.accountKey &&
          freshNow.edition === ctx.edition &&
          freshEventId === eventId) {
        res = await invokeDailyBattle(freshPlan, freshNow.slotId, freshNow.accountKey);
      } else {
        showToast('账号、区服或活动状态已变化，请重新启动', 'warn');
        return;
      }
    }
    if (res && res.ok === false) showToast(res.error || '活动限次关直打未启动', 'warn');
    else if (res && res.ok) showToast('已启动活动每日限次关直打（免扫荡券）', 'success');
  } catch (err) {
    showToast(`活动限次关直打失败：${(err && err.message) || err}`, 'warn');
  } finally {
    evDailyBattlePending = false;
    if (btn) btn.disabled = false;
    if (latestState) renderStoryMiningPanel(latestState);
  }
});
$('btn-ev-raid')?.addEventListener('click', () => launchTask('raid', true));
$('btn-run-mining').addEventListener('click', () => {
  const ctx = captureActiveDeckTargetContext();
  window.helperApi.runStoryMining(ctx.slotId, ctx.accountKey || undefined);
});
$('btn-scan-stories').addEventListener('click', () => window.helperApi.scanStories());
$('btn-run-ring-draw').addEventListener('click', async () => {
  if (actionModalBusy) return;
  const opts = (latestState && latestState.config && latestState.config.options) || {};
  const ctx = captureActiveDeckTargetContext();
  const overview = latestState?.ringOverview;
  const unitType = opts.ringUnitType || 'character';
  const savedKey = opts.ringBookKey || '';
  const book = resolveRingBook(overview?.books || [], savedKey);
  if (!ctx.accountKey || !book || (overview.unitType && overview.unitType !== unitType)) {
    return window.alert('无法确认当前账号或洗练书，请刷新后重新选择。');
  }
  const bookKey = `${book.itemType}:${book.itemId}`;
  if ($('opt-ringBookKey').value !== bookKey || !Number.isSafeInteger(book.count) || book.count <= 0) {
    return window.alert('洗练书选择已变化或库存不足，请刷新后重新选择。');
  }
  const confirmed = {
    bookKey, savedKey, unitType, accountKey: ctx.accountKey, bookCount: book.count,
    batchSize: opts.ringBatchSize ?? 50,
    maxDraws: opts.ringMaxDraws ?? 100,
    drawAll: Boolean(opts.ringDrawAll),
  };
  const ok = await openActionPreviewModal(
    'ringDraw',
    { bookName: book.name, bookCount: book.count, batchSize: confirmed.batchSize,
      maxDraws: confirmed.maxDraws, drawAll: confirmed.drawAll },
    { checkBookKey: savedKey }
  );
  if (!ok) return;
  const result = await window.helperApi.runRingDraw(ctx.slotId, confirmed);
  if (!result?.ok) window.alert(result?.error || '洗练未执行，请刷新后重试');
});
$('btn-scan-ring').addEventListener('click', () => {
  const unitType = $('opt-ringUnitType') ? $('opt-ringUnitType').value : 'character';
  window.helperApi.scanRing(unitType);
});
$('btn-banner-stop').addEventListener('click', () => requestRunStop());

$('opt-ringUnitType').addEventListener('change', () => {
  const nextType = $('opt-ringUnitType').value === 'summon' ? 'summon' : 'character';
  ringSelectedUnitId = 0;
  ringSelectedSlotNum = 0;
  pushOptionsPatch('opt-ringUnitType');
  if (
    latestState &&
    latestState.engine &&
    latestState.engine.connected &&
    latestState.engine.place &&
    latestState.engine.place.inGame
  ) {
    window.helperApi.scanRing(nextType);
  }
});

$('ring-install-unit').addEventListener('change', () => {
  ringSelectedUnitId = Number($('ring-install-unit').value) || 0;
  ringSelectedSlotNum = 0;
  const overview = latestState && latestState.ringOverview;
  renderRingUnitPicker(overview);
  renderRingSlotSelect(overview);
  renderRingAbilityList(overview, Boolean(latestState && latestState.runningState && latestState.runningState.running));
});

if ($('ring-unit-trigger')) {
  $('ring-unit-trigger').addEventListener('click', (e) => {
    e.stopPropagation();
    const menu = $('ring-unit-menu');
    if (!menu) return;
    const willOpen = menu.hidden;
    menu.hidden = !willOpen;
    $('ring-unit-trigger').setAttribute('aria-expanded', String(willOpen));
    if (willOpen) {
      renderRingUnitPicker(latestState && latestState.ringOverview);
      if ($('ring-unit-search')) $('ring-unit-search').focus();
    }
  });
}
if ($('ring-unit-search')) {
  $('ring-unit-search').addEventListener('input', () => {
    renderRingUnitPicker(latestState && latestState.ringOverview);
  });
}
document.addEventListener('click', (e) => {
  const picker = $('ring-unit-picker');
  const menu = $('ring-unit-menu');
  const trig = $('ring-unit-trigger');
  if (picker && menu && !menu.hidden && !picker.contains(e.target)) {
    menu.hidden = true;
    if (trig) trig.setAttribute('aria-expanded', 'false');
  }
});

$('ring-install-slot').addEventListener('change', () => {
  ringSelectedSlotNum = Number($('ring-install-slot').value) || 0;
  const overview = latestState && latestState.ringOverview;
  renderRingAbilityList(overview, Boolean(latestState && latestState.runningState && latestState.runningState.running));
});

$('ring-filter-kw').addEventListener('input', () => {
  const overview = latestState && latestState.ringOverview;
  renderRingAbilityList(overview, Boolean(latestState && latestState.runningState && latestState.runningState.running));
});

$('ring-filter-rank').addEventListener('change', () => {
  const overview = latestState && latestState.ringOverview;
  renderRingAbilityList(overview, Boolean(latestState && latestState.runningState && latestState.runningState.running));
});

// Smart Deck Builder events
$('btn-scan-decks').addEventListener('click', () => window.helperApi.scanDecks());

$('deck-target-select').addEventListener('change', () => {
  deckBuilderSelectedId = Number($('deck-target-select').value) || 0;
  if (latestState) {
    renderDeckPreview(latestState.deckOverview);
    renderDeckPresets(latestState);
  }
});

for (const btn of document.querySelectorAll('#deck-scope-group .pill-toggle')) {
  btn.addEventListener('click', () => {
    const isOn = btn.dataset.on === 'true';
    const allBtns = [...document.querySelectorAll('#deck-scope-group .pill-toggle')];
    const onCount = allBtns.filter((b) => b.dataset.on === 'true').length;
    if (isOn && onCount <= 1) return;
    btn.dataset.on = String(!isOn);
  });
}

for (const btn of document.querySelectorAll('#deck-lock-char-group .pill-toggle')) {
  btn.addEventListener('click', () => {
    btn.dataset.on = String(btn.dataset.on !== 'true');
  });
}

for (const btnId of ['btn-open-smart-deck', 'btn-top-smart-deck']) {
  const el = $(btnId);
  if (el) {
    el.addEventListener('click', () => {
      if (window.helperApi && typeof window.helperApi.openSmartDeck === 'function') {
        window.helperApi.openSmartDeck().catch((err) => {
          showDeckErrorInUi('无法打开智能配队工作台', err && err.message ? err.message : String(err));
        });
      }
    });
  }
}

async function runGuardedDeckAction(btn, errorTitle, actionFn, onSuccess) {
  if (!btn || btn.disabled || deckActionPending || latestState?.runningState?.running) return;
  deckActionPending = true;
  btn.disabled = true;
  try {
    const res = await actionFn();
    if (res && res.ok && typeof onSuccess === 'function') onSuccess(res);
    else handleDeckIpcResult(errorTitle, res);
  } catch (err) {
    showDeckErrorInUi(errorTitle, err && err.message ? err.message : String(err));
  } finally {
    deckActionPending = false;
    btn.disabled = false;
    if (latestState) renderDeckPanel(latestState);
  }
}

$('btn-deck-auto').addEventListener('click', () => {
  if (!deckBuilderSelectedId) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  const attr = Number($('deck-opt-attr').value) || 0;
  const policy = Number($('deck-opt-policy') && $('deck-opt-policy').value) || 0;
  const unitTypes = [...document.querySelectorAll('#deck-scope-group .pill-toggle')]
    .filter((b) => b.dataset.on === 'true')
    .map((b) => Number(b.dataset.unit));
  const excludeCharacterPositions = [...document.querySelectorAll('#deck-lock-char-group .pill-toggle')]
    .filter((b) => b.dataset.on === 'true')
    .map((b) => Number(b.dataset.pos));
  void runGuardedDeckAction($('btn-deck-auto'), '智能配队已中止', () =>
    window.helperApi.deckAutoOrganize(
      {
        deckId: ctx.deckId,
        unitTypes,
        attributes: attr > 0 ? [attr] : [],
        policies: policy > 0 ? [policy] : [],
        excludeCharacterPositions,
        expectedRegion: ctx.region,
        expectedAccountKey: ctx.accountKey,
      },
      ctx.slotId
    )
  );
});

async function runDeckUpgradeForge(autoOrganizeFirst) {
  if (!deckBuilderSelectedId || actionModalBusy) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  const attr = Number($('deck-opt-attr').value) || 0;
  const policy = Number($('deck-opt-policy') && $('deck-opt-policy').value) || 0;
  const unitTypes = [...document.querySelectorAll('#deck-scope-group .pill-toggle')]
    .filter((b) => b.dataset.on === 'true')
    .map((b) => Number(b.dataset.unit));
  const excludeCharacterPositions = [...document.querySelectorAll('#deck-lock-char-group .pill-toggle')]
    .filter((b) => b.dataset.on === 'true')
    .map((b) => Number(b.dataset.pos));
  const payload = {
    deckId: ctx.deckId,
    autoOrganizeFirst,
    unitTypes,
    attributes: attr > 0 ? [attr] : [],
    policies: policy > 0 ? [policy] : [],
    excludeCharacterPositions,
    upgradeChars: $('deck-upg-chars').checked,
    upgradeCharAbilities: $('deck-upg-abilities').checked,
    upgradeSummons: $('deck-upg-summons').checked,
    upgradeEquips: $('deck-upg-equips').checked,
    autoInstallRings: $('deck-upg-rings').checked,
    expectedRegion: ctx.region,
    expectedAccountKey: ctx.accountKey,
  };
  const scopes = [];
  if (autoOrganizeFirst) scopes.push('先智能配队');
  if (payload.upgradeChars) scopes.push('魂友升级');
  if (payload.upgradeCharAbilities) scopes.push('魂友能力');
  if (payload.upgradeSummons) scopes.push('神器升级');
  if (payload.upgradeEquips) scopes.push('武器升级');
  if (payload.autoInstallRings) scopes.push('洗练装配');

  let materialLines = [];
  if (window.helperApi && typeof window.helperApi.previewDeckUpgradeForge === 'function') {
    const prevRes = await window.helperApi.previewDeckUpgradeForge(payload, ctx.slotId).catch((err) => ({
      ok: false,
      error: err && err.message ? err.message : String(err),
    }));
    if (!prevRes || !prevRes.ok) {
      showDeckErrorInUi('材料预览失败', (prevRes && prevRes.error) || '无法读取编队材料预览，已中止');
      return;
    }
    materialLines = (prevRes.preview && Array.isArray(prevRes.preview.materialLines))
      ? prevRes.preview.materialLines
      : [];
  }

  const confirmed = await openActionPreviewModal(
    'deckUpgradeForge',
    {
      deckId: ctx.deckId,
      deckName: getSelectedDeckDisplayName(ctx.deckId),
      region: ctx.region,
      playerName: ctx.playerName || '当前角色',
      autoOrganizeFirst,
      scopes,
      materialLines,
    },
    { checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
  );
  if (!confirmed) return;

  window.helperApi
    .deckUpgradeAndForge(payload, ctx.slotId)
    .then((res) => handleDeckIpcResult(autoOrganizeFirst ? '配队并养成已中止' : '养成操作已中止', res))
    .catch((err) => showDeckErrorInUi('编队养成已中止', err && err.message ? err.message : String(err)));
}

if ($('btn-deck-upgrade-only')) {
  $('btn-deck-upgrade-only').addEventListener('click', () => runDeckUpgradeForge(false));
}
if ($('btn-deck-organize-upgrade')) {
  $('btn-deck-organize-upgrade').addEventListener('click', () => runDeckUpgradeForge(true));
}

$('btn-deck-equips-only').addEventListener('click', () => {
  if (!deckBuilderSelectedId) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  void runGuardedDeckAction($('btn-deck-equips-only'), '重配武器已中止', () =>
    window.helperApi.deckOrganizeEquips(
      {
        deckId: ctx.deckId,
        expectedRegion: ctx.region,
        expectedAccountKey: ctx.accountKey,
      },
      ctx.slotId
    )
  );
});

$('btn-deck-six-attrs').addEventListener('click', async () => {
  if (!deckBuilderSelectedId || actionModalBusy) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  const policy = Number($('deck-opt-policy') && $('deck-opt-policy').value) || 0;
  const decks = (latestState && latestState.deckOverview && latestState.deckOverview.decks) || [];
  const startIdx = Math.max(0, decks.findIndex((d) => Number(d.deckId) === Number(ctx.deckId)));
  const targetDecks = decks.slice(startIdx, startIdx + 6);
  const targetSummary = targetDecks.length === 6
    ? targetDecks.map((d) => `${d.name}(#${d.deckId})`).join('、')
    : `从「${getSelectedDeckDisplayName(ctx.deckId)}」起连续 6 支编队`;
  const confirmed = await openActionPreviewModal(
    'deckSixAttrs',
    {
      startDeckId: ctx.deckId,
      deckName: getSelectedDeckDisplayName(ctx.deckId),
      region: ctx.region,
      playerName: ctx.playerName || '当前角色',
      targetSummary,
    },
    { checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
  );
  if (!confirmed) return;
  window.helperApi
    .deckSixAttrs(
      {
        startDeckId: ctx.deckId,
        autoRename: true,
        policies: policy > 0 ? [policy] : [],
        expectedRegion: ctx.region,
        expectedAccountKey: ctx.accountKey,
      },
      ctx.slotId
    )
    .then((res) => handleDeckIpcResult('一键六属性队已中止', res))
    .catch((err) => showDeckErrorInUi('一键六属性队已中止', err && err.message ? err.message : String(err)));
});

function getSelectedLockedPositions() {
  return [...document.querySelectorAll('#deck-lock-char-group .pill-toggle')]
    .filter((b) => b.dataset.on === 'true')
    .map((b) => Math.floor(Number(b.dataset.pos)))
    .filter((n) => n >= 1 && n <= 5);
}

function getSelectedDeckDisplayName(deckId) {
  const decks = (latestState && latestState.deckOverview && latestState.deckOverview.decks) || [];
  const found = decks.find((d) => Number(d.deckId) === Number(deckId));
  return (found && found.name) || `编队 #${deckId}`;
}

$('btn-deck-event-boost').addEventListener('click', async () => {
  if (!deckBuilderSelectedId || actionModalBusy) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  const targetDeckId = ctx.deckId;
  const eventId = Number($('deck-event-select').value) || 0;
  const lockedSlots = getSelectedLockedPositions();
  const ok = await openActionPreviewModal(
    'deckOverwrite',
    {
      deckId: targetDeckId,
      deckName: getSelectedDeckDisplayName(targetDeckId),
      actionLabel: '一键生成活动加成队',
      lockedCount: lockedSlots.length,
    },
    { checkDeckId: targetDeckId, checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
  );
  if (!ok) return;
  window.helperApi
    .deckEventBoost(
      {
        deckId: targetDeckId,
        eventId,
        lockedSlots,
        expectedRegion: ctx.region,
        expectedAccountKey: ctx.accountKey,
      },
      ctx.slotId
    )
    .then((res) => handleDeckIpcResult('生成活动加成队已中止', res))
    .catch((err) => showDeckErrorInUi('生成活动加成队已中止', err && err.message ? err.message : String(err)));
});

$('btn-deck-copy').addEventListener('click', async () => {
  const sourceDeckId = Number($('deck-copy-source').value) || 0;
  if (!deckBuilderSelectedId || !sourceDeckId || actionModalBusy) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  const targetDeckId = ctx.deckId;
  const ok = await openActionPreviewModal(
    'deckOverwrite',
    {
      deckId: targetDeckId,
      deckName: getSelectedDeckDisplayName(targetDeckId),
      actionLabel: `从编队 #${sourceDeckId} 复制覆盖`,
    },
    { checkDeckId: targetDeckId, checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
  );
  if (!ok) return;
  window.helperApi
    .deckCopy(
      {
        sourceDeckId,
        targetDeckId,
        expectedRegion: ctx.region,
        expectedAccountKey: ctx.accountKey,
      },
      ctx.slotId
    )
    .then((res) => handleDeckIpcResult('复制覆盖编队已中止', res))
    .catch((err) => showDeckErrorInUi('复制覆盖编队已中止', err && err.message ? err.message : String(err)));
});

$('btn-deck-rename').addEventListener('click', () => {
  const name = ($('deck-rename-input').value || '').trim();
  if (!deckBuilderSelectedId || !name) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  void runGuardedDeckAction(
    $('btn-deck-rename'),
    '重命名编队失败',
    () =>
      window.helperApi.deckRename(
        {
          deckId: ctx.deckId,
          name,
          expectedRegion: ctx.region,
          expectedAccountKey: ctx.accountKey,
        },
        ctx.slotId
      ),
    () => {
      $('deck-rename-input').value = '';
    }
  );
});

$('btn-deck-clear-equips').addEventListener('click', () => {
  if (!deckBuilderSelectedId) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  void runGuardedDeckAction($('btn-deck-clear-equips'), '卸下武器已中止', () =>
    window.helperApi.deckClear(
      {
        deckId: ctx.deckId,
        releaseType: 2,
        expectedRegion: ctx.region,
        expectedAccountKey: ctx.accountKey,
      },
      ctx.slotId
    )
  );
});

$('btn-deck-clear-all').addEventListener('click', async () => {
  if (!deckBuilderSelectedId || actionModalBusy || deckActionPending) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  const targetDeckId = ctx.deckId;
  const ok = await openActionPreviewModal(
    'deckClear',
    {
      deckId: targetDeckId,
      deckName: getSelectedDeckDisplayName(targetDeckId),
    },
    { checkDeckId: targetDeckId, checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
  );
  if (!ok) return;
  void runGuardedDeckAction($('btn-deck-clear-all'), '清空编队已中止', () =>
    window.helperApi.deckClear(
      {
        deckId: targetDeckId,
        releaseType: 1,
        expectedRegion: ctx.region,
        expectedAccountKey: ctx.accountKey,
      },
      ctx.slotId
    )
  );
});

$('btn-deck-save-preset').addEventListener('click', () => {
  if (!deckBuilderSelectedId) return;
  const ctx = captureActiveDeckTargetContext(deckBuilderSelectedId);
  const presetName = ($('deck-preset-name').value || '').trim();
  void runGuardedDeckAction(
    $('btn-deck-save-preset'),
    '保存本地预设失败',
    () => window.helperApi.deckSavePreset({ deckId: ctx.deckId, presetName }, ctx.slotId),
    () => {
      $('deck-preset-name').value = '';
    }
  );
});

let weaponQuestSignature = '';
let weaponQuestOwner = '';
let weaponMode = 'farm';
const weaponSelection = new Set();
let weaponRows = [];
let weaponImages;
let weaponLoad = null;
let weaponLoadError = '';

function canLoadWeapons(state) {
  return !!(state.engine?.connected && state.engine?.place?.inGame && state.engine.place.key !== 'BATTLE' && !state.runningState?.running);
}

async function loadWeaponRoles() {
  if (!latestState || weaponLoad || !canLoadWeapons(latestState)) return;
  const request = {};
  weaponLoad = request;
  weaponLoadError = '';
  $('wq-message').textContent = '';
  weaponControls(latestState);
  try {
    const result = await window.helperApi.scanWeaponQuests(getActiveSlotFromConfig(latestState.config));
    if (!result?.ok) throw new Error(result?.error || '读取失败');
  } catch (err) {
    if (weaponLoad === request) weaponLoadError = err.message || '读取失败，请回到游戏主页后刷新武器列表';
  } finally {
    if (weaponLoad === request) {
      weaponLoad = null;
      weaponControls(latestState);
    }
  }
}

function weaponControls(state) {
  const first = weaponMode === 'first';
  const battle = weaponMode === 'battle';
  const farm = weaponMode === 'farm';
  const ready = canLoadWeapons(state) && !weaponLoad;
  const amount = weaponSelection.size;
  $('wq-selection-count').textContent = amount ? '已选 ' + amount + ' 位' : '点击头像或卡片，可多选';
  const status = $('wq-load-status');
  status.textContent = weaponLoad ? '正在读取角色和碎片…' : state.weaponScanError || weaponLoadError ||
    (state.weaponQuestOverview ? '' : state.runningState?.running ? '当前任务结束后读取角色' : '进入游戏后自动读取角色');
  status.hidden = !status.textContent;
  const run = $('btn-run-weapon-quest');
  run.disabled = !ready || !amount || weaponRunPending;
  const actionLabel = first ? '首通拿石' : battle ? '普通打关' : '扫荡碎片';
  run.textContent = actionLabel + (amount ? ' · 已选 ' + amount + ' 位' : '');
  $('btn-scan-weapon-quests').disabled = !ready;
  $('wq-select-all').disabled = !weaponRows.length || !ready;
  $('wq-select-all').textContent = amount && amount === weaponRows.length ? '取消全选' : '全选当前';
  $('weapon-stages-cnt').textContent = weaponRows.length + ' 位';
  $('wq-target').hidden = first;
  $('wq-ticket-row').hidden = !farm;
  if ($('wq-boost-row')) $('wq-boost-row').hidden = !battle;
  $('wq-first').setAttribute('aria-pressed', String(first));
  if ($('wq-battle')) $('wq-battle').setAttribute('aria-pressed', String(battle));
  $('wq-farm').setAttribute('aria-pressed', String(farm));
  $('wq-max-runs').max = farm ? '200' : '100';
  $('wq-hint').textContent = first
    ? '从低难度开始，只打未首通且可挑战的关卡。奖励以游戏结算为准，失败即停。'
    : battle
      ? '不消耗扫荡券，自动战斗连刷所选角色的已通关最高难度（支持 1/4/6 倍单次执行，AP 不足自动降档，失败即停）。'
      : '只扫已通关的最高可用难度。提交前复核碎片，不自动兑换。次数上限由所选角色共用。';
}

function renderWeaponQuestPanel(state) {
  if (!$('wq-list')) return;
  const owner = [getActiveSlotFromConfig(state.config), state.activeEdition, state.engine?.player?.accountFingerprint].join(':');
  if (owner !== weaponQuestOwner) {
    weaponQuestOwner = owner;
    weaponMode = 'farm';
    weaponSelection.clear();
    $('wq-use-ap-potion').checked = $('wq-allow-skip-tickets').checked = false;
    $('wq-max-runs').value = '10';
    $('wq-ap-reserve').value = String(state.config.options?.apReserve ?? 0);
    $('wq-max-ap-potions').value = '3';
    $('wq-attr').value = '0';
    $('wq-target').value = 'missing';
    weaponLoad = null;
    weaponLoadError = '';
    $('wq-message').textContent = '';
  }
  const ov = state.weaponQuestOverview;
  const attr = Number($('wq-attr').value);
  if (!ov && !state.weaponScanError && !weaponLoadError && !$('panel-push')?.hidden && !$('subpanel-weapon')?.hidden) {
    void loadWeaponRoles();
  }
  const includeExchanged = $('wq-target').value === 'stock';
  const sig = JSON.stringify([owner, weaponMode, attr, includeExchanged, ov?.areas]);
  if (sig !== weaponQuestSignature) {
    weaponQuestSignature = sig;
    weaponSelection.clear();
    weaponImages?.disconnect();
    const list = $('wq-list');
    list.replaceChildren();
    const first = weaponMode === 'first';
    const entries = ov?.areas || [];
    $('weapon-areas-cnt').textContent = ov ? entries.length + ' 个' : '--';
    weaponRows = entries.filter(a => {
      if (!a.unitId || !a.equipmentId || a.owned !== true || (attr && attr !== a.attrCode)) return false;
      if (!first && (!Number.isInteger(a.count) || a.count >= 100 || (!includeExchanged && a.exchanged !== false))) return false;
      return a.stages.some(s => s.cleared !== first && s.playable && s.remainCount !== null && s.remainCount !== 0);
    });
    if (ov && !weaponRows.length) {
      const tip = document.createElement('p');
      tip.textContent = !first && entries.some(a=>a.exchanged == null || a.count == null)
        ? '没有匹配的关卡。部分库存或兑换记录未知，请进入碎片商店后重新扫描。'
        : '当前没有匹配且可挑战的关卡，请调整筛选或刷新次数。';
      list.append(tip);
    }
    if (typeof IntersectionObserver !== 'undefined') {
      // The image is hidden until loaded. Observe its visible, fixed-size frame instead.
      weaponImages = new IntersectionObserver((items, observer) => {
        for (const {target, isIntersecting} of items) {
          if (!isIntersecting || !target.isConnected) continue;
          observer.unobserve(target);
          const img = target.querySelector('img');
          if (img) loadRingAvatar(img, null, img.dataset.src);
        }
      }, {root:list,rootMargin:'80px'});
    }
    for (const a of weaponRows) {
      const row = document.createElement('label');
      row.className = 'wq-card';
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.dataset.area = String(a.areaId);
      check.addEventListener('change', () => {
        if (check.checked) weaponSelection.add(a.areaId);
        else weaponSelection.delete(a.areaId);
        weaponControls(latestState);
      });
      const info = document.createElement('span');
      const title = document.createElement('strong');
      title.textContent = [a.attr, a.displayName || a.name, a.owned === false ? '未持有' : ''].filter(Boolean).join(' · ');
      const sub = document.createElement('small');
      const shop = a.exchanged == null ? '兑换未知' : a.exchanged ? '已兑换' : '未兑换';
      sub.textContent = [a.weaponName, shop, (a.count ?? '?') + '/100'].filter(Boolean).join(' · ');
      const stage = document.createElement('small');
      const stages = a.stages.filter(s=>s.cleared !== first && s.playable && s.remainCount !== null && s.remainCount !== 0);
      const next = first ? stages[stages.length - 1] : stages[0];
      stage.textContent = next.stageName + ' · ' + next.apCost + ' AP' + (next.remainCount >= 0 ? ' · 余 ' + next.remainCount : '');
      info.append(title,sub,stage);
      const avatar = document.createElement('img');
      avatar.alt = a.attr || '头像';
      avatar.dataset.src = a.icon;
      const badge = document.createElement('span');
      badge.className = 'wq-avatar';
      badge.textContent = (a.displayName || a.name || a.attr || '角').slice(0,1);
      avatar.hidden = true;
      avatar.addEventListener('error', () => {
        avatar.hidden = true;
        ringAvatarCache.delete(a.icon);
      });
      badge.append(avatar);
      row.append(check,badge,info);
      list.append(row);
      if (a.icon) {
        if (weaponImages) weaponImages.observe(badge);
        else loadRingAvatar(avatar,null,a.icon);
      }
    }
  }
  weaponControls(state);
}

for (const id of ['wq-attr','wq-target']) {
  $(id)?.addEventListener('change', () => renderWeaponQuestPanel(latestState));
}
for (const mode of ['first','battle','farm']) $('wq-'+mode)?.addEventListener('click', () => {
  if (weaponMode === mode) return;
  weaponMode = mode;
  $('wq-use-ap-potion').checked = $('wq-allow-skip-tickets').checked = false;
  if (mode !== 'farm') $('wq-max-runs').value = String(Math.min(100,Number($('wq-max-runs').value)||10));
  $('wq-message').textContent = '';
  renderWeaponQuestPanel(latestState);
});
$('wq-select-all')?.addEventListener('click', () => {
  const all = weaponSelection.size !== weaponRows.length;
  weaponSelection.clear();
  for (const el of $('wq-list').querySelectorAll('input')) {
    el.checked = all;
    if (all) weaponSelection.add(Number(el.dataset.area));
  }
  weaponControls(latestState);
});

// Push / Weapon / Mining sub-tab switcher
function switchPushSubTab(sub) {
  const target = sub === 'mining' ? 'mining' : sub === 'weapon' ? 'weapon' : 'quest';
  if ($('subtab-quest')) $('subtab-quest').setAttribute('aria-selected', String(target === 'quest'));
  if ($('subtab-weapon')) $('subtab-weapon').setAttribute('aria-selected', String(target === 'weapon'));
  if ($('subtab-mining')) $('subtab-mining').setAttribute('aria-selected', String(target === 'mining'));
  if ($('subpanel-quest')) $('subpanel-quest').hidden = target !== 'quest';
  if ($('subpanel-weapon')) $('subpanel-weapon').hidden = target !== 'weapon';
  if ($('subpanel-mining')) $('subpanel-mining').hidden = target !== 'mining';
  if (target === 'weapon' && latestState) renderWeaponQuestPanel(latestState);
}

if ($('subtab-weapon')) $('subtab-weapon').addEventListener('click', () => switchPushSubTab('weapon'));
$('btn-scan-weapon-quests')?.addEventListener('click', loadWeaponRoles);
$('btn-run-weapon-quest')?.addEventListener('click', async () => {
  const targets = weaponRows.filter(a=>weaponSelection.has(a.areaId))
    .map(({areaId,unitId,equipmentId})=>({areaId,unitId,equipmentId}));
  if (weaponLoad || weaponRunPending || launchPending || actionModalBusy || previewModalResolver || !targets.length || latestState.runningState?.running) return;
  const owner = weaponQuestOwner;
  const ctx = captureActiveDeckTargetContext();
  const first = weaponMode === 'first';
  const battle = weaponMode === 'battle';
  const opts = {
    targets, mode:weaponMode, owner:latestState.engine.player?.accountFingerprint,
    includeExchanged:$('wq-target').value === 'stock',
    maxRuns:Math.max(1,Math.min(weaponMode === 'farm' ? 200 : 100, Math.floor(Number($('wq-max-runs').value)||1))),
    apReserve:Math.max(0,Math.min(900,Number($('wq-ap-reserve').value)||0)),
    useApPotion:$('wq-use-ap-potion').checked,
    maxApPotions:Math.max(0,Math.min(999,Number($('wq-max-ap-potions').value)||0)),
    allowSkipTickets:weaponMode === 'farm' && $('wq-allow-skip-tickets').checked,
    ...(battle ? { apBoostMult: [1, 4, 6].includes(Number($('wq-ap-boost')?.value)) ? Number($('wq-ap-boost').value) : 6 } : {}),
  };
  if (opts.useApPotion) {
    const modeLabel = first ? '武器关首通拿石' : battle ? '武器关普通打关' : '武器关扫荡碎片';
    const confirmed = await openLocalConfirmModal({
      title: `确认启动${modeLabel}（允许消耗常驻药水）`,
      lines: [
        `账号 ${ctx.slotId} · 已选 ${targets.length} 位角色 · 最多 ${opts.maxRuns} 次`,
        `AP 预留 ${opts.apReserve} · 自动喝 AP 药（允许消耗常驻药水，上限 ${opts.maxApPotions} 瓶）`,
        ...(opts.allowSkipTickets ? ['允许使用扫荡券'] : []),
      ],
      warning: '武器关自动喝药包含常驻 AP 药水；如需保护常驻药水，请取消勾选「允许喝 AP 药」。',
    });
    if (!confirmed) return;
    const nowCtx = captureActiveDeckTargetContext();
    if (owner !== weaponQuestOwner || nowCtx.slotId !== ctx.slotId || nowCtx.accountKey !== ctx.accountKey || nowCtx.edition !== ctx.edition || latestState?.runningState?.running || weaponLoad) {
      $('wq-message').textContent = '账号或任务状态已变化，已取消启动';
      return;
    }
  }
  $('wq-message').textContent = '';
  weaponRunPending = true;
  $('btn-run-weapon-quest').disabled = true;
  try {
    const result = await window.helperApi.runWeaponQuest(opts, ctx.slotId);
    if (owner === weaponQuestOwner) $('wq-message').textContent = result?.error || result?.result?.summary || '';
  } catch (err) {
    if (owner === weaponQuestOwner) $('wq-message').textContent = err.message;
  } finally {
    weaponRunPending = false;
    weaponControls(latestState);
  }
});

// Events Hub / Budokai sub-tab switcher
function switchEventsSubTab(sub) {
  const isBudokai = sub === 'budokai';
  if ($('subtab-events-hub')) $('subtab-events-hub').setAttribute('aria-selected', String(!isBudokai));
  if ($('subtab-budokai')) $('subtab-budokai').setAttribute('aria-selected', String(isBudokai));
  if ($('subpanel-events-hub')) $('subpanel-events-hub').hidden = isBudokai;
  if ($('subpanel-budokai')) $('subpanel-budokai').hidden = !isBudokai;
  if (
    isBudokai &&
    latestState &&
    latestState.engine &&
    latestState.engine.connected &&
    latestState.engine.place &&
    latestState.engine.place.inGame
  ) {
    const activeSlot = latestState.config.activeSlot || 1;
    if (!latestState.scoreAttackOverview || saAutoScannedSlot !== activeSlot) {
      saAutoScannedSlot = activeSlot;
      window.helperApi.scanScoreAttack();
    }
  }
}

if ($('subtab-quest')) $('subtab-quest').addEventListener('click', () => switchPushSubTab('quest'));
if ($('subtab-mining')) $('subtab-mining').addEventListener('click', () => switchPushSubTab('mining'));
if ($('subtab-events-hub')) $('subtab-events-hub').addEventListener('click', () => switchEventsSubTab('hub'));
if ($('subtab-budokai')) $('subtab-budokai').addEventListener('click', () => switchEventsSubTab('budokai'));

if ($('btn-ev-goto-budokai')) {
  $('btn-ev-goto-budokai').addEventListener('click', () => {
    const slot = Number(latestState?.config?.activeSlot) || 1;
    const evId = Number(evSelectedBySlot[slot]) || 0;
    if (evId > 0) {
      saSelectedEventId = evId;
      saSelectedStageId = 0;
    }
    switchEventsSubTab('budokai');
    if (latestState) renderScoreAttackPanel(latestState);
  });
}

for (const [inputId, fieldKey, isBool, minV, maxV] of [
  ['ev-push-max', 'pushMax', false, 1, 100],
  ['ev-zero-ap', 'zero', true, 0, 1],
  ['ev-daily-max', 'dailyMax', false, 1, 99],
  ['ev-ap-reserve', 'apReserve', false, 0, 9999],
  ['ev-allow-tickets', 'allowTickets', true, 0, 1],
]) {
  const el = $(inputId);
  if (el) {
    el.addEventListener('input', () => {
      const slot = Number(latestState?.config?.activeSlot) || 1;
      const st = getSlotEventPlanState(slot, latestState?.config?.options);
      if (isBool) {
        st[fieldKey] = Boolean(el.checked);
      } else {
        const v = Math.max(minV, Math.min(maxV, Math.floor(Number(el.value) || 0)));
        st[fieldKey] = v;
      }
      if (latestState) renderStoryMiningPanel(latestState);
    });
    if (!isBool) el.addEventListener('change', () => {
      el.value = String(getSlotEventPlanState(latestState.config.activeSlot)[fieldKey]);
    });
  }
}

for (const [id, field, min, max] of [
  ['ev-box-max', 'max', 1, 9999], ['ev-box-reserve', 'reserve', 0, 999999999],
  ['ev-box-strategy', 'strategy'],
]) {
  const el = $(id);
  el?.addEventListener(field === 'strategy' ? 'change' : 'input', () => {
    if (!latestState) return;
    const box = getBoxPlan(latestState, evSelectedBySlot[latestState.config.activeSlot]);
    box[field] = field === 'strategy' ? el.value : Math.min(max, Math.max(min, Math.floor(Number(el.value) || 0)));
    renderStoryMiningPanel(latestState);
  });
  if (field !== 'strategy') el?.addEventListener('blur', () => {
    if (latestState) el.value = String(getBoxPlan(latestState, evSelectedBySlot[latestState.config.activeSlot])[field]);
  });
}

if ($('btn-ev-daily')) {
  $('btn-ev-daily').addEventListener('click', async () => {
    const btn = $('btn-ev-daily');
    if (evDailyPending || launchPending || latestState?.runningState?.running || btn?.disabled) return;
    const slot = latestState?.config?.activeSlot;
    if (!slot) return;
    const activeEvs = latestState?.engine?.badges?.activeEvents || [];
    const mapObj = typeof evSelectedBySlot === 'object' && evSelectedBySlot ? evSelectedBySlot : {};
    const eventId = Number(mapObj[slot]) || (activeEvs[0] ? Number(activeEvs[0].eventId) || 0 : 0);
    const planSt = typeof getSlotEventPlanState === 'function' ? getSlotEventPlanState(slot, latestState?.config?.options) : null;
    const taskOpts = {
      ...(eventId > 0 ? { eventId } : {}),
      ...(planSt
        ? {
            maxRuns: planSt.dailyMax,
            eventDeckId: planSt.sweepDeck,
            onlyZeroAp: planSt.zero,
            apReserve: planSt.apReserve,
            allowSkipTickets: Boolean(planSt.allowTickets),
          }
        : {}),
    };
    if (!eventId || !planSt || planSt.building) return;
    const ctx = captureActiveDeckTargetContext();
    evDailyPending = true;
    btn.disabled = true;
    try {
      const res = await window.helperApi.runSingleTask('eventDailyQuests', ctx.slotId, taskOpts, ctx.accountKey || undefined);
      if (!res?.ok) showToast(res?.error || '扫荡未启动', 'warn');
    } catch (err) {
      showToast((err && err.message) || '扫荡未启动', 'warn');
    } finally {
      evDailyPending = false;
      btn.disabled = false;
      if (latestState) renderStoryMiningPanel(latestState);
    }
  });
}
if ($('btn-ev-box')) {
  $('btn-ev-box').addEventListener('click', async () => {
    const slot = latestState?.config?.activeSlot;
    if (!slot) return;
    const activeEvs = latestState?.engine?.badges?.activeEvents || [];
    const eventId = Number(evSelectedBySlot[slot]);
    if (!eventId || !activeEvs.some(ev => Number(ev.eventId) === eventId && ev.isBoxEvent && !ev.isScoreAttack)) return;
    const ctx = captureActiveDeckTargetContext();
    const selectedEv = activeEvs.find(ev => Number(ev.eventId) === eventId);
    const box = getBoxPlan(latestState, eventId);
    const ok = await openActionPreviewModal(
      'eventBoxGacha',
      {
        eventName: (selectedEv && (selectedEv.name || selectedEv.title)) || `活动 #${eventId}`,
        boxStrategy: box.strategy,
        maxDraws: box.max,
        boxCoins: selectedEv && Number.isSafeInteger(selectedEv.boxCoins) ? selectedEv.boxCoins : undefined,
        boxReserve: box.reserve,
        allowBoxReset: box.strategy === 'reset',
      },
      { checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
    );
    if (!ok) return;
    const taskOpts = {
      eventId, maxDraws: box.max, boxReserve: box.reserve, boxStrategy: box.strategy,
      allowBoxReset: box.strategy === 'reset',
      expectedAccountKey: ctx.accountKey || undefined,
    };
    await window.helperApi.runSingleTask('eventBoxGacha', slot, taskOpts, ctx.accountKey || undefined);
  });
}
$('btn-ev-boost-deck')?.addEventListener('click', async () => {
  const ctx = captureActiveDeckTargetContext();
  const plan = getSlotEventPlanState(ctx.slotId);
  const eventId = selectedLaunchEvent(ctx.slotId);
  const deckId = plan.emptyDeck;
  const targetDeck = (latestState?.engine?.decks || []).find(d => d.id === deckId);
  if (!ctx.accountKey || !eventId || plan.building || !targetDeck) return;
  if (targetDeck.hasCharacters) {
    const ok = window.confirm(
      `将把本次活动加成队写入「G${targetDeck.group} · #${targetDeck.id} · ${targetDeck.name}」\n（写入前会自动备份当前编队快照，随时可在编队页恢复）。\n\n确认继续？`
    );
    if (!ok) return;
  }
  plan.building = true;
  renderStoryMiningPanel(latestState);
  try {
    const res = await window.helperApi.deckEventBoost({
      deckId, eventId, emptyOnly: false, verifyWrite: true, expectedRegion: ctx.region, expectedAccountKey: ctx.accountKey,
    }, ctx.slotId);
    if (!res?.ok || res.result?.status !== 'done' || res.result.deckId !== deckId) {
      throw new Error(res?.error || '未确认组队结果，请查看游戏内编队');
    }
    plan.sweepDeck = deckId;
    plan.message = res.result.summary + '。已选作扫荡队。';
  } catch (err) {
    plan.message = err.message || '组队未确认，请检查游戏内编队';
  } finally {
    plan.building = false;
    renderStoryMiningPanel(latestState);
  }
});
if ($('btn-ev-tp')) {
  $('btn-ev-tp').addEventListener('click', () => {
    const slot = latestState?.config?.activeSlot;
    const activeEvs = latestState?.engine?.badges?.activeEvents || [];
    const mapObj = typeof evSelectedBySlot === 'object' && evSelectedBySlot ? evSelectedBySlot : {};
    const eventId = (slot && Number(mapObj[slot])) || (activeEvs[0] ? Number(activeEvs[0].eventId) || 0 : 0);
    window.helperApi.teleport('EVENT', slot, {
      eventId,
      eventHubOnly: activeEvs.length > 0,
    });
  });
}
$('btn-scan-sa').addEventListener('click', () => window.helperApi.scanScoreAttack());

$('sa-event-select').addEventListener('change', () => {
  saSelectedEventId = Number($('sa-event-select').value) || 0;
  saSelectedStageId = 0;
  if (latestState) renderScoreAttackPanel(latestState);
});

$('sa-stage-select').addEventListener('change', () => {
  saSelectedStageId = Number($('sa-stage-select').value) || 0;
  if (latestState) renderScoreAttackPanel(latestState);
});

$('sa-deck-strategy').addEventListener('change', () => {
  $('wrap-sa-deck-id').hidden = $('sa-deck-strategy').value !== 'fixed';
});

async function runScoreAttackAction(btn, errorTitle, actionFn) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  try {
    const res = await actionFn();
    if (res && res.ok === false) {
      const msg = res.error || errorTitle;
      showToast(`${errorTitle}：${msg}`, 'warn');
    }
  } catch (err) {
    showToast(`${errorTitle}：${(err && err.message) || err}`, 'warn');
  } finally {
    btn.disabled = false;
    if (latestState) renderScoreAttackPanel(latestState);
  }
}

$('btn-run-sa').addEventListener('click', () => {
  const btn = $('btn-run-sa');
  const ctx = captureActiveDeckTargetContext();
  const payload = {
    owner: ctx.accountKey,
    eventId: saSelectedEventId,
    stageId: saSelectedStageId,
    deckStrategy: $('sa-deck-strategy').value,
    deckId: Number($('sa-deck-id').value) || 0,
    maxBattles: Math.max(1, Math.min(30, Number($('sa-max-battles').value) || 3)),
  };
  void runScoreAttackAction(btn, '武斗会出击失败', () => window.helperApi.runScoreAttack(payload, ctx.slotId));
});

$('btn-sa-skip').addEventListener('click', () => {
  const btn = $('btn-sa-skip');
  const ctx = captureActiveDeckTargetContext();
  const payload = {
    owner: ctx.accountKey,
    eventId: saSelectedEventId,
    stageId: saSelectedStageId,
    deckStrategy: $('sa-deck-strategy').value,
    deckId: Number($('sa-deck-id').value) || 0,
  };
  void runScoreAttackAction(btn, '武斗会扫荡失败', () => window.helperApi.saSkip(payload, ctx.slotId));
});

$('btn-sa-order-all').addEventListener('click', () => {
  const ev = ((latestState && latestState.scoreAttackOverview && latestState.scoreAttackOverview.events) || []).find(
    (e) => e.eventId === saSelectedEventId
  );
  if (!ev || !ev.orders || !ev.orders.length) return;
  const btn = $('btn-sa-order-all');
  const ctx = captureActiveDeckTargetContext();
  const payload = {
    owner: ctx.accountKey,
    eventId: ev.eventId,
    items: ev.orders.filter((o) => !o.selected).map((o) => ({ orderUniqueId: o.orderUniqueId, isSelected: true })),
  };
  void runScoreAttackAction(btn, '全选武斗会指令失败', () => window.helperApi.saToggleOrder(payload, ctx.slotId));
});

$('btn-sa-order-clear').addEventListener('click', () => {
  const ev = ((latestState && latestState.scoreAttackOverview && latestState.scoreAttackOverview.events) || []).find(
    (e) => e.eventId === saSelectedEventId
  );
  if (!ev || !ev.orders || !ev.orders.length) return;
  const btn = $('btn-sa-order-clear');
  const ctx = captureActiveDeckTargetContext();
  const payload = {
    owner: ctx.accountKey,
    eventId: ev.eventId,
    items: ev.orders.filter((o) => o.selected).map((o) => ({ orderUniqueId: o.orderUniqueId, isSelected: false })),
  };
  void runScoreAttackAction(btn, '清空武斗会指令失败', () => window.helperApi.saToggleOrder(payload, ctx.slotId));
});

$('btn-clear-log').addEventListener('click', () => {
  $('log-list').replaceChildren();
  window.helperApi.clearLogs();
});

const copyQqBtn = $('btn-copy-qq');
if (copyQqBtn) {
  copyQqBtn.addEventListener('click', () => {
    const qq = '1077029593';
    const done = () => {
      copyQqBtn.textContent = '已复制 ✓';
      setTimeout(() => {
        copyQqBtn.textContent = '复制';
      }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(qq).then(done).catch(done);
    } else {
      done();
    }
  });
}

for (const key of TASK_KEYS) {
  const chk = $(`chk-${key}`);
  if (chk) {
    chk.addEventListener('change', (e) => {
      window.helperApi.updateConfig({ tasks: { [key]: e.target.checked } });
    });
  }
}

$('opt-growthAttr').addEventListener('change', (event) => {
  if (!latestState || latestState.runningState.running) return;
  const key = latestState.activeRegion === 'jp' ? 'growthAttrJp' : 'growthAttrTw';
  window.helperApi.updateConfig({
    slotId: latestState.config.activeSlot,
    options: { [key]: Number(event.target.value) },
  });
});

for (const btn of document.querySelectorAll('.single-run')) {
  btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    const taskKey = btn.dataset.run;
    const ctx = captureActiveDeckTargetContext();
    btn.disabled = true;
    try {
      if (taskKey === 'equipSale') {
        const maxRarity = Number(latestState?.config?.options?.equipSaleMaxRarity || 2);
        const prevRes = await window.helperApi.previewEquipSale(maxRarity, ctx.slotId).catch((e) => ({ ok: false, error: e?.message || String(e) }));
        if (!prevRes || !prevRes.ok || !prevRes.preview) {
          showDeckErrorInUi('无法预览待售武器', (prevRes && prevRes.error) || '读取武器库存失败，已取消出售。');
          return;
        }
        const prev = prevRes.preview;
        if (!prev.candidateCount) {
          showDeckErrorInUi('无可出售武器', prev.summary || '当前没有符合安全条件的低星武器可出售。');
          return;
        }
        const ok = await openActionPreviewModal(
          'equipSale',
          {
            maxRarity: prev.maxRarity || maxRarity,
            candidateCount: prev.candidateCount,
            rarityBreakdown: prev.rarityBreakdown,
            sampleNames: prev.sampleNames,
            protectedCount: prev.protectedCount,
          },
          { checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
        );
        if (!ok) return;
        await window.helperApi.runSingleTask(
          taskKey,
          ctx.slotId,
          {
            equipSaleConfirmed: true,
            equipSaleMaxRarity: maxRarity,
            requireExpectedCds: true,
            expectedCds: Array.isArray(prev.candidateCds) ? prev.candidateCds : [],
            expectedAccountKey: ctx.accountKey || undefined,
          },
          ctx.accountKey || undefined
        );
        return;
      }
      if (taskKey === 'eventBoxGacha') {
        const ok = await openActionPreviewModal(
          'eventBoxGacha',
          {
            boxStrategy: 'daily',
            maxDraws: '不限',
            allowBoxReset: true,
          },
          { checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
        );
        if (!ok) return;
        await window.helperApi.runSingleTask(
          taskKey,
          ctx.slotId,
          { expectedAccountKey: ctx.accountKey || undefined },
          ctx.accountKey || undefined
        );
        return;
      }
      await window.helperApi.runSingleTask(taskKey, ctx.slotId, undefined, ctx.accountKey || undefined);
    } finally {
      if (latestState) {
        const busyNow = Boolean(latestState.runningState?.running);
        const engNow = latestState.engine;
        const placeNow = engNow?.place;
        const canRunNow = Boolean(engNow?.connected && (placeNow?.inGame || placeNow?.onTitle) && !busyNow);
        const tKey = btn.dataset.task || '';
        const capNow = tKey && engNow?.capabilities?.[tKey];
        btn.disabled = !canRunNow || Boolean(capNow && capNow.supported === false);
      } else {
        btn.disabled = false;
      }
    }
  });
}

for (const btn of document.querySelectorAll('.chip-btn[data-tp]')) {
  btn.addEventListener('click', () => {
    window.helperApi.teleport(btn.dataset.tp);
  });
}

// Pill multi-select toggles (RAID Difficulties & Story Mining Categories)
for (const btn of document.querySelectorAll('#raid-diff-group .pill-toggle')) {
  btn.addEventListener('click', () => {
    const cur = new Set(
      ((latestState && latestState.config.options.raidDifficulties) || [20, 30, 40, 41, 50, 60]).map(Number)
    );
    const val = Number(btn.dataset.diff);
    if (cur.has(val) && cur.size > 1) cur.delete(val);
    else cur.add(val);
    window.helperApi.updateConfig({
      options: { raidDifficulties: [...cur].sort((a, b) => a - b) },
    });
  });
}

for (const btn of document.querySelectorAll('#mining-cat-group .pill-toggle')) {
  btn.addEventListener('click', () => {
    const cur = new Set(
      (latestState && latestState.config.options.miningCategories) || [
        'character',
        'summon',
        'main',
        'side',
        'event',
      ]
    );
    const cat = btn.dataset.cat;
    if (cur.has(cat) && cur.size > 1) cur.delete(cat);
    else cur.add(cat);
    window.helperApi.updateConfig({
      options: { miningCategories: [...cur] },
    });
  });
}

const OPTION_PATCH_READERS = {
  'opt-trainingScope': () => ({ trainingScope: $('opt-trainingScope').value }),
  'opt-trainingLimit': () => ({ trainingLimit: Math.max(1, Math.min(20, Number($('opt-trainingLimit').value) || 10)) }),
  'opt-deckId': () => ({ deckId: Number($('opt-deckId').value) || 0 }),
  'opt-apReserve': () => ({ apReserve: Math.max(0, Math.min(900, Number($('opt-apReserve').value) || 0)) }),
  'opt-equipSaleMaxRarity': () => ({ equipSaleMaxRarity: Math.max(1, Math.min(3, Number($('opt-equipSaleMaxRarity').value) || 2)) }),
  'opt-onlyZeroAp': () => ({ onlyZeroAp: $('opt-onlyZeroAp').checked }),
  'opt-dailyUseApPotion': () => ({ dailyUseApPotion: $('opt-dailyUseApPotion').checked }),
  'opt-dailyApLimitedOnly': () => ({ dailyApLimitedOnly: $('opt-dailyApLimitedOnly').checked }),
  'opt-maxApPotions': () => ({ maxApPotions: Math.max(0, Math.min(999, Math.floor(Number($('opt-maxApPotions').value) ?? 5))) }),
  'opt-harvestAutoReceive': () => ({
    harvestAutoReceive: $('opt-harvestAutoReceive').checked,
    harvestAutoReplant: $('opt-harvestAutoReceive').checked,
  }),
  'opt-claimEventMissions': () => ({ claimEventMissions: $('opt-claimEventMissions').checked }),
  'opt-allowApOverflow': () => ({ allowApOverflow: $('opt-allowApOverflow').checked }),

  'opt-pushTarget': () => ({ pushTarget: $('opt-pushTarget').value }),
  'opt-pushApBoostMult': () => ({ pushApBoostMult: [1, 4, 6].includes(Number($('opt-pushApBoostMult').value)) ? Number($('opt-pushApBoostMult').value) : 6 }),
  'opt-repeatStage': () => {
    const raw = String($('opt-repeatStage').value || '');
    const [src, idStr] = raw.split(':');
    return {
      repeatStageSource: src === 'event' ? 'event' : src === 'event_raid' ? 'event_raid' : 'regular',
      repeatStageId: Number(idStr) || 0,
    };
  },
  'opt-pushEventId': () => ({ pushEventId: Number($('opt-pushEventId').value) || 0 }),
  'opt-pushDeckStrategy': () => ({ pushDeckStrategy: $('opt-pushDeckStrategy').value }),
  'opt-pushDeckId': () => ({ pushDeckId: Number($('opt-pushDeckId').value) || 0 }),
  'opt-pushMaxStages': () => ({ pushMaxStages: Math.max(1, Math.min(100, Number($('opt-pushMaxStages').value) || 15)) }),
  'opt-pushFriendAttr': () => ({ pushFriendAttr: Math.max(0, Math.min(6, Number($('opt-pushFriendAttr').value) || 0)) }),
  'opt-pushUseApPotion': () => ({ pushUseApPotion: $('opt-pushUseApPotion').checked }),
  'opt-pushApLimitedOnly': () => ({ pushApLimitedOnly: $('opt-pushApLimitedOnly').checked }),
  'opt-pushMaxApPotions': () => ({ pushMaxApPotions: Math.max(0, Math.min(999, Math.floor(Number($('opt-pushMaxApPotions').value) ?? 5))) }),

  'opt-raidCategory': () => ({ raidCategory: $('opt-raidCategory').value }),
  'opt-raidMode': () => ({ raidMode: $('opt-raidMode').value }),
  'opt-raidRelayMode': () => ({ raidRelayMode: $('opt-raidRelayMode').value || 'off' }),
  'opt-raidRescueSource': () => ({ raidRescueSource: $('opt-raidRescueSource').value }),
  'opt-raidMaxBattles': () => ({ raidMaxBattles: Math.max(1, Math.min(500, Number($('opt-raidMaxBattles').value) || 20)) }),
  'opt-raidMaxDurationMin': () => ({ raidMaxDurationMin: Math.max(0, Math.min(720, Math.floor(Number($('opt-raidMaxDurationMin').value) || 0))) }),
  'opt-raidMaxConsecutiveLosses': () => ({ raidMaxConsecutiveLosses: Math.max(0, Math.min(50, Math.floor(Number($('opt-raidMaxConsecutiveLosses').value) || 0))) }),
  'opt-raidMaxEntryCount': () => ({ raidMaxEntryCount: Math.max(0, Math.min(50, Math.floor(Number($('opt-raidMaxEntryCount').value) || 0))) }),
  'opt-raidMinBossHpPct': () => ({ raidMinBossHpPct: Math.max(0, Math.min(100, Math.floor(Number($('opt-raidMinBossHpPct').value) || 0))) }),
  'opt-runMaxApPotions': () => ({ runMaxApPotions: Math.max(0, Math.min(999, Math.floor(Number($('opt-runMaxApPotions').value) || 0))) }),
  'opt-runMaxBpPotions': () => ({ runMaxBpPotions: Math.max(0, Math.min(999, Math.floor(Number($('opt-runMaxBpPotions').value) || 0))) }),
  'opt-runMaxSkipTickets': () => ({ runMaxSkipTickets: Math.max(0, Math.min(9999, Math.floor(Number($('opt-runMaxSkipTickets').value) || 0))) }),
  'opt-dailyMaxApPotions': () => ({ dailyMaxApPotions: Math.max(0, Math.min(999, Math.floor(Number($('opt-dailyMaxApPotions').value) || 0))) }),
  'opt-dailyMaxBpPotions': () => ({ dailyMaxBpPotions: Math.max(0, Math.min(999, Math.floor(Number($('opt-dailyMaxBpPotions').value) || 0))) }),
  'opt-dailyMaxSkipTickets': () => ({ dailyMaxSkipTickets: Math.max(0, Math.min(9999, Math.floor(Number($('opt-dailyMaxSkipTickets').value) || 0))) }),
  'opt-raidHostAttr': () => ({ raidHostAttr: Number($('opt-raidHostAttr').value) || 0 }),
  'opt-raidSwitchTurn': () => ({ raidSwitchTurn: Number($('opt-raidSwitchTurn').value) || 0 }),
  'opt-raidDeckStrategy': () => ({ raidDeckStrategy: $('opt-raidDeckStrategy').value }),
  'opt-raidDeckId': () => ({ raidDeckId: Number($('opt-raidDeckId').value) || 0 }),
  'opt-raidFriendAttr': () => ({ raidFriendAttr: Math.max(0, Math.min(6, Number($('opt-raidFriendAttr').value) || 0)) }),
  'opt-raidFollowGameBossFilter': () => ({ raidFollowGameBossFilter: $('opt-raidFollowGameBossFilter').checked }),
  'opt-raidUseBpPotion': () => ({ raidUseBpPotion: $('opt-raidUseBpPotion').checked }),
  'opt-raidBpLimitedOnly': () => ({ raidBpLimitedOnly: $('opt-raidBpLimitedOnly').checked }),
  'opt-raidMaxBpPotions': () => ({ raidMaxBpPotions: Math.max(0, Math.min(999, Math.floor(Number($('opt-raidMaxBpPotions').value) ?? 5))) }),
  'opt-raidUseApPotion': () => ({ raidUseApPotion: $('opt-raidUseApPotion').checked }),
  'opt-raidApLimitedOnly': () => ({ raidApLimitedOnly: $('opt-raidApLimitedOnly').checked }),
  'opt-raidMaxApPotions': () => ({ raidMaxApPotions: Math.max(0, Math.min(999, Math.floor(Number($('opt-raidMaxApPotions').value) ?? 3))) }),
  'opt-raidAutoRescue': () => ({ raidAutoRescue: $('opt-raidAutoRescue').checked }),

  'opt-miningLimit': () => ({ miningLimit: Math.max(1, Math.min(200, Number($('opt-miningLimit').value) || 25)) }),

  'opt-ringUnitType': () => ({ ringUnitType: $('opt-ringUnitType').value === 'summon' ? 'summon' : 'character' }),
  'opt-ringBookKey': () => ({ ringBookKey: $('opt-ringBookKey').value || '' }),
  'opt-ringBatchSize': () => ({ ringBatchSize: Math.max(1, Math.min(999, Number($('opt-ringBatchSize').value) || 50)) }),
  'opt-ringMaxDraws': () => ({ ringMaxDraws: Math.max(1, Math.min(9999, Number($('opt-ringMaxDraws').value) || 100)) }),
  'opt-ringDrawAll': () => ({ ringDrawAll: $('opt-ringDrawAll').checked }),
  'opt-ringStopMinRank': () => ({ ringStopMinRank: Math.max(0, Math.min(10, Number($('opt-ringStopMinRank').value) || 0)) }),
  'opt-ringStopMatchMode': () => ({ ringStopMatchMode: $('opt-ringStopMatchMode').value === 'all' ? 'all' : 'any' }),
  'opt-ringStopMinValue': () => ({ ringStopMinValue: Math.max(0, Math.min(9999, Number($('opt-ringStopMinValue').value) || 0)) }),
  'opt-ringStopKeyword': () => ({ ringStopKeyword: ($('opt-ringStopKeyword').value || '').trim() }),
};

function pushOptionsPatch(evOrId) {
  const changedId = typeof evOrId === 'string'
    ? evOrId
    : (evOrId && evOrId.currentTarget && evOrId.currentTarget.id) || (evOrId && evOrId.target && evOrId.target.id) || '';
  if (changedId && OPTION_PATCH_READERS[changedId]) {
    const patch = { options: OPTION_PATCH_READERS[changedId]() };
    if (changedId.startsWith('opt-push') || changedId === 'opt-repeatStage' || changedId === 'opt-apReserve') {
      const { slotId, accountKey } = captureActiveDeckTargetContext();
      patch.slotId = slotId;
      patch.expectedAccountKey = accountKey;
    }
    window.helperApi.updateConfig(patch);
    return;
  }
  const all = {};
  for (const reader of Object.values(OPTION_PATCH_READERS)) {
    Object.assign(all, reader());
  }
  window.helperApi.updateConfig({ options: all });
}

const OPTION_INPUT_IDS = [
  'opt-trainingScope',
  'opt-trainingLimit',
  'opt-deckId',
  'opt-apReserve',
  'opt-equipSaleMaxRarity',
  'opt-onlyZeroAp',
  'opt-dailyUseApPotion',
  'opt-dailyApLimitedOnly',
  'opt-maxApPotions',
  'opt-harvestAutoReceive',
  'opt-claimEventMissions',
  'opt-allowApOverflow',
  'opt-pushTarget',
  'opt-pushApBoostMult',
  'opt-repeatStage',
  'opt-pushEventId',
  'opt-pushDeckStrategy',
  'opt-pushDeckId',
  'opt-pushMaxStages',
  'opt-pushFriendAttr',
  'opt-pushUseApPotion',
  'opt-pushApLimitedOnly',
  'opt-pushMaxApPotions',
  'opt-raidCategory',
  'opt-raidMode',
  'opt-raidRelayMode',
  'opt-raidRescueSource',
  'opt-raidFollowGameBossFilter',
  'opt-raidMaxEntryCount',
  'opt-raidMinBossHpPct',
  'opt-raidMaxBattles',
  'opt-raidMaxDurationMin',
  'opt-raidMaxConsecutiveLosses',
  'opt-runMaxApPotions',
  'opt-runMaxBpPotions',
  'opt-runMaxSkipTickets',
  'opt-dailyMaxApPotions',
  'opt-dailyMaxBpPotions',
  'opt-dailyMaxSkipTickets',
  'opt-raidHostAttr',
  'opt-raidSwitchTurn',
  'opt-raidDeckStrategy',
  'opt-raidDeckId',
  'opt-raidFriendAttr',
  'opt-raidUseBpPotion',
  'opt-raidBpLimitedOnly',
  'opt-raidMaxBpPotions',
  'opt-raidUseApPotion',
  'opt-raidApLimitedOnly',
  'opt-raidMaxApPotions',
  'opt-raidAutoRescue',
  'opt-miningLimit',
  'opt-ringBookKey',
  'opt-ringBatchSize',
  'opt-ringMaxDraws',
  'opt-ringDrawAll',
  'opt-ringStopMinRank',
  'opt-ringStopMatchMode',
  'opt-ringStopMinValue',
  'opt-ringStopKeyword',
];

for (const id of OPTION_INPUT_IDS) {
  const el = $(id);
  if (el) el.addEventListener('change', (ev) => {
    pushOptionsPatch(ev);
    if (id === 'opt-raidBpLimitedOnly') {
      showToast(el.checked ? '已开启：仅喝限时 / 活动 RP 水（常驻水已保护）' : '已允许消耗常驻 RP 水，请注意上限', el.checked ? 'success' : 'warn');
    } else if (id === 'opt-raidApLimitedOnly' || id === 'opt-pushApLimitedOnly' || id === 'opt-dailyApLimitedOnly') {
      showToast(el.checked ? '已开启：仅喝限时 / 活动 AP 药（常驻药已保护）' : '已允许消耗常驻 AP 药，请注意上限', el.checked ? 'success' : 'warn');
    } else if (id === 'opt-raidFollowGameBossFilter') {
      showToast(el.checked ? '已开启：跟随游戏内勾选的指定 Boss' : '已关闭：按难度/属性不限 Boss 抢车', 'info');
    } else if (id === 'opt-raidRelayMode') {
      const m = el.value;
      showToast(
        m === 'only'
          ? '已开启：专蹲本机大号车（仅进本机同服其他槽位自发的房间）'
          : m === 'prefer'
            ? '已开启：优先进本机大号车（无本机车时正常抢其他救援）'
            : '已关闭本槽位多开联动抢车',
        m === 'off' ? 'info' : 'success'
      );
    } else if (id === 'opt-raidUseBpPotion' || id === 'opt-raidUseApPotion' || id === 'opt-pushUseApPotion' || id === 'opt-dailyUseApPotion') {
      const limited = $(id.replace('UseApPotion', 'ApLimitedOnly').replace('UseBpPotion', 'BpLimitedOnly'))?.checked;
      showToast(!el.checked ? '已关闭自动喝药' : limited ? '已开启自动喝药（仅限活动/限时水）' : '已开启自动喝药（允许消耗常驻药）', el.checked && !limited ? 'warn' : 'info');
    }
  });
}

if ($('daily-report-bar')) {
  $('daily-report-bar').addEventListener('click', () => {
    reportDetailExpanded = !reportDetailExpanded;
    if (latestState) renderDailyAndRaidReport(latestState);
  });
}
async function clearRaidReport(includeReconnects) {
  const sid = getActiveSlotFromConfig(latestState.config);
  try {
    const result = await window.helperApi.resetRaidReport(sid, includeReconnects);
    if (!result?.ok) throw new Error(result?.error || '未收到清零确认');
    showToast(includeReconnects ? '战报与掉线重连记录已清空' : '本次 RAID 挂机战报已清零', 'success');
  } catch (err) {
    showToast('清零失败：' + (err.message || err), 'warn');
  }
}
$('btn-reset-raid-report')?.addEventListener('click', () => clearRaidReport(false));
$('btn-clear-reconnect-log')?.addEventListener('click', () => clearRaidReport(true));

function renderUpdater(u) {
  if (!u) return;
  const verBtn = $('btn-version');
  const verLabel = $('ver-label');
  const banner = $('update-banner');
  const drawer = $('update-drawer');
  const hasNotice = u.status === 'available' || u.status === 'ready' || u.status === 'full-required';

  if (verLabel) verLabel.textContent = `v${u.currentVersion}`;
  if (verBtn) {
    verBtn.dataset.hasUpdate = String(hasNotice);
    verBtn.title = hasNotice
      ? `发现新版本 v${u.latestVersion}（点击查看与更新）`
      : `当前版本 v${u.currentVersion}（${u.runtimeMode === 'hot' ? '热更版' : '内置版'}，点击检查更新）`;
  }

  if (banner) {
    const drawerOpen = drawer && !drawer.hidden;
    banner.hidden = !hasNotice || drawerOpen;
    if (hasNotice) {
      const txt =
        u.status === 'ready'
          ? `v${u.latestVersion} 已就绪，点击重启生效`
          : u.status === 'full-required'
            ? `发现大版本 v${u.latestVersion}（需下载完整包）`
            : `发现热更新 v${u.latestVersion}`;
      $('update-banner-text').textContent = txt;
    }
  }

  const curEl = $('update-current-ver');
  if (curEl) {
    const modeLabel =
      u.runtimeMode === 'hot'
        ? `热更版，内置 v${u.bundledVersion}`
        : '内置版';
    curEl.textContent = `当前：v${u.currentVersion}（${modeLabel}）`;
  }

  const statusEl = $('update-status-text');
  if (statusEl) {
    if (u.progress && u.progress.text) {
      statusEl.textContent = u.progress.text;
    } else if (u.status === 'up-to-date') {
      statusEl.textContent = `当前 v${u.currentVersion} 已是最新版本（来源：${u.sourceName || 'GitHub'}）。`;
    } else {
      statusEl.textContent = '点击「检查更新」自动通过当前代理连接 GitHub 获取增量热更。';
    }
  }

  const progWrap = $('update-progress');
  const progBar = $('update-progress-bar');
  if (progWrap && progBar) {
    const showProg = u.status === 'downloading' || u.status === 'ready';
    progWrap.hidden = !showProg;
    progBar.style.width = `${Math.max(0, Math.min(100, (u.progress && u.progress.percent) || 0))}%`;
  }

  const notesEl = $('update-notes');
  if (notesEl) {
    const notes = Array.isArray(u.notes) ? u.notes : [];
    const showNotes = notes.length > 0 && u.status !== 'up-to-date' && u.status !== 'idle';
    notesEl.hidden = !showNotes;
    if (showNotes) {
      notesEl.replaceChildren(
        ...notes.map((line) => {
          const li = document.createElement('li');
          li.textContent = line;
          return li;
        })
      );
    }
  }

  const isWorking = u.status === 'checking' || u.status === 'downloading';
  const btnCheck = $('btn-update-check');
  const btnApply = $('btn-update-apply');
  const btnRestart = $('btn-update-restart');
  const btnReleases = $('btn-update-releases');
  const btnRollback = $('btn-update-rollback');

  if (btnCheck) {
    btnCheck.disabled = isWorking;
    btnCheck.textContent = u.status === 'checking' ? '检查中…' : '检查更新';
  }
  if (btnApply) {
    btnApply.hidden = u.status !== 'available';
    btnApply.disabled = isWorking;
  }
  if (btnRestart) {
    btnRestart.hidden = u.status !== 'ready';
  }
  if (btnReleases) {
    btnReleases.hidden = u.status !== 'full-required';
  }
  if (btnRollback) {
    btnRollback.hidden = u.runtimeMode !== 'hot';
    btnRollback.disabled = isWorking;
  }
}

// Hot-Update Drawer & Button Controls
function setUpdateDrawerOpen(open) {
  const drawer = $('update-drawer');
  if (!drawer) return;
  drawer.hidden = !open;
  if (open) {
    const proxyDrawer = $('proxy-drawer');
    if (proxyDrawer) proxyDrawer.hidden = true;
  }
  if (latestState && latestState.updater) {
    renderUpdater(latestState.updater);
  }
}

if ($('btn-version')) {
  $('btn-version').addEventListener('click', () => {
    const drawer = $('update-drawer');
    const willOpen = drawer ? drawer.hidden : true;
    setUpdateDrawerOpen(willOpen);
    const u = latestState && latestState.updater;
    const busyStatus = u && (u.status === 'checking' || u.status === 'downloading' || u.status === 'ready');
    if (willOpen && !busyStatus) {
      window.helperApi.checkUpdate();
    }
  });
}

if ($('btn-update-banner-open')) {
  $('btn-update-banner-open').addEventListener('click', () => setUpdateDrawerOpen(true));
}
if ($('btn-update-close')) {
  $('btn-update-close').addEventListener('click', () => setUpdateDrawerOpen(false));
}
if ($('btn-update-check')) {
  $('btn-update-check').addEventListener('click', () => {
    window.helperApi.checkUpdate();
  });
}
if ($('btn-update-apply')) {
  $('btn-update-apply').addEventListener('click', () => {
    window.helperApi.downloadUpdate();
  });
}
if ($('btn-update-restart')) {
  $('btn-update-restart').addEventListener('click', async () => {
    const res = await window.helperApi.restartUpdate();
    if (res && res.ok === false && res.error) {
      window.alert(res.error);
    }
  });
}
if ($('btn-update-rollback')) {
  $('btn-update-rollback').addEventListener('click', async () => {
    const res = await window.helperApi.rollbackUpdate();
    if (res && res.ok === false && res.error) {
      window.alert(res.error);
    }
  });
}
if ($('btn-update-releases')) {
  $('btn-update-releases').addEventListener('click', () => {
    window.helperApi.openReleases();
  });
}

// ============================================================================
// Pillar 1-4 UI Enhancements: Preview Modal, Fault Banner, Boss Decks,
// Deck Snapshots, Custom Glossary, Resizable Panel, Mini Mode
// ============================================================================

let previewModalResolver = null;
let actionModalBusy = false;

function closeActionPreviewModal(confirmed) {
  const modal = $('preview-modal');
  if (modal) modal.hidden = true;
  actionModalBusy = false;
  if (typeof previewModalResolver === 'function') {
    const resolve = previewModalResolver;
    previewModalResolver = null;
    resolve(Boolean(confirmed));
  }
}

async function openActionPreviewModal(kind, params = {}, guardContext = null) {
  if (actionModalBusy || previewModalResolver) return false;
  const modal = $('preview-modal');
  if (!modal || !window.helperApi || typeof window.helperApi.getActionPreview !== 'function') {
    return false;
  }
  actionModalBusy = true;
  const startCtx = captureActiveDeckTargetContext();
  let preview = null;
  try {
    const res = await window.helperApi.getActionPreview(kind, params);
    if (res && res.ok && res.preview) {
      preview = res.preview;
    } else if (res && typeof res.title === 'string' && Array.isArray(res.lines)) {
      preview = res;
    }
  } catch {
    actionModalBusy = false;
    return false;
  }
  if (!preview || !Array.isArray(preview.lines)) {
    actionModalBusy = false;
    return false;
  }

  if ($('preview-modal-title')) {
    $('preview-modal-title').textContent = preview.title || '确认执行操作';
  }
  if ($('preview-modal-lines')) {
    $('preview-modal-lines').replaceChildren(
      ...preview.lines.map((txt) => {
        const li = document.createElement('li');
        li.textContent = String(txt);
        return li;
      })
    );
  }
  if ($('preview-modal-warn')) {
    const warn = preview.warning ? String(preview.warning) : '';
    $('preview-modal-warn').textContent = warn;
    $('preview-modal-warn').hidden = !warn;
  }
  if ($('btn-preview-confirm')) {
    $('btn-preview-confirm').textContent = preview.confirmLabel || '确认执行';
  }
  const confirmed = await presentPreviewModal(modal);
  if (!confirmed) return false;

  // Abort if active slot, region, account, or target changed while modal was open
  const nowCtx = captureActiveDeckTargetContext();
  if (
    nowCtx.slotId !== startCtx.slotId ||
    nowCtx.region !== startCtx.region ||
    nowCtx.accountKey !== startCtx.accountKey
  ) {
    showDeckErrorInUi('操作已取消', '确认期间窗口、区服或角色已变化，已取消执行。');
    return false;
  }
  if (guardContext && guardContext.checkDeckId && Number(deckBuilderSelectedId) !== Number(guardContext.checkDeckId)) {
    showDeckErrorInUi('操作已取消', '确认期间目标编队已切换，已取消执行。');
    return false;
  }
  if (guardContext && Object.prototype.hasOwnProperty.call(guardContext, 'checkRegion') && nowCtx.region !== guardContext.checkRegion) {
    showDeckErrorInUi('操作已取消', '确认期间目标区服已变化，已取消执行。');
    return false;
  }
  if (guardContext && Object.prototype.hasOwnProperty.call(guardContext, 'checkAccountKey') && nowCtx.accountKey !== guardContext.checkAccountKey) {
    showDeckErrorInUi('操作已取消', '确认期间当前角色身份已变化，已取消执行。');
    return false;
  }
  if (guardContext && Object.prototype.hasOwnProperty.call(guardContext, 'checkBookKey')) {
    const curBookKey = (latestState && latestState.config && latestState.config.options && latestState.config.options.ringBookKey) || '';
    if (curBookKey !== guardContext.checkBookKey) return false;
  }
  return true;
}

if ($('btn-preview-confirm')) {
  $('btn-preview-confirm').addEventListener('click', () => closeActionPreviewModal(true));
}
if ($('btn-preview-cancel')) {
  $('btn-preview-cancel').addEventListener('click', () => closeActionPreviewModal(false));
}
if ($('preview-modal')) {
  $('preview-modal').addEventListener('click', (e) => {
    if (e.target === $('preview-modal')) closeActionPreviewModal(false);
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && previewModalResolver) {
    e.preventDefault();
    const cancel = $('btn-preview-cancel');
    (document.activeElement === cancel ? $('btn-preview-confirm') : cancel)?.focus();
    return;
  }
  if (e.key === 'Escape' && $('preview-modal') && !$('preview-modal').hidden) {
    closeActionPreviewModal(false);
  }
});

let raidPicker = null;
let lastSnapshotSig = '';

function renderEnhancedPanels(state) {
  if (!state) return;
  const cfg = state.config || {};
  const opts = cfg.options || {};
  const activeSlot = getActiveSlotFromConfig(cfg);
  const slotInfo = (state.slots && state.slots[activeSlot]) || {};

  // 1. Dynamic sidebar panel width & Mini mode
  const pw = Number(state.panelWidth || cfg.panelWidth || 416);
  if (Number.isFinite(pw) && pw >= 340 && pw <= 620) {
    document.documentElement.style.setProperty('--sidebar-w', `${pw}px`);
  }
  const isMini = Boolean(state.miniMode || cfg.miniMode);
  document.body.classList.toggle('mini-mode', isMini);
  if ($('btn-mini-mode')) {
    $('btn-mini-mode').dataset.active = String(isMini);
  }

  // 2. Structured Fault Banner
  const faultBanner = $('fault-banner');
  const fault = state.lastFault || slotInfo.lastFault || null;
  if (faultBanner) {
    if (fault && fault.title) {
      faultBanner.hidden = false;
      faultBanner.dataset.code = fault.category || fault.code || 'unknown';
      if ($('fault-banner-tag')) $('fault-banner-tag').textContent = fault.label || fault.tag || '异常提示';
      if ($('fault-banner-title')) $('fault-banner-title').textContent = fault.title;
      if ($('fault-banner-advice')) $('fault-banner-advice').textContent = fault.advice || '';
    } else {
      faultBanner.hidden = true;
    }
  }

  // 3. Custom Glossary count
  if ($('cn-glossary-count')) {
    const cnt = Number(state.i18nStats?.customGlossaryCount || 0);
    $('cn-glossary-count').textContent = `个人术语表：${cnt} 条`;
  }

  renderRaidPicker();

  // 5. Auto Deck Snapshots (1-click restore with reliable anonymous account identity isolation)
  const snapshots = Array.isArray(cfg.deckSnapshots) ? cfg.deckSnapshots : [];
  const snapBusy = Boolean(state.runningState && state.runningState.running);
  const snapInGame = Boolean(state.engine && state.engine.connected && state.engine.place && state.engine.place.inGame);
  const curReg = state.activeRegion || (slotInfo && slotInfo.region) || 'tw';
  const curFingerprint = (state.engine && state.engine.player && state.engine.player.accountFingerprint)
    ? String(state.engine.player.accountFingerprint).trim()
    : '';
  const curAccountKey = curFingerprint ? `${curReg}:${curFingerprint}` : '';
  const visibleSnapshots = snapshots.filter((snap) => {
    const isUnknownOwner = !snap.accountKey || Boolean(snap.ownerUnknown);
    if (isUnknownOwner) return true;
    return Boolean(curAccountKey) && snap.accountKey === curAccountKey;
  });
  const snapSig = `${activeSlot}:${curAccountKey}:${snapBusy}:${snapInGame}:${visibleSnapshots.map((s) => `${s.id}:${s.accountKey || ''}:${s.ownerUnknown ? 1 : 0}`).join(',')}`;
  const snapListEl = $('deck-snapshot-list');
  if (snapListEl && snapSig !== lastSnapshotSig) {
    lastSnapshotSig = snapSig;
    if (visibleSnapshots.length === 0) {
      const li = document.createElement('li');
      li.className = 'ring-empty-tip';
      li.textContent = snapshots.length > 0 && !curAccountKey
        ? '当前未识别到稳定角色身份，请回主页刷新后再查看或还原快照'
        : '暂无当前角色快照（执行一键编队、清空、套用预设前会自动备份原队伍）';
      snapListEl.replaceChildren(li);
    } else {
      snapListEl.replaceChildren(
        ...visibleSnapshots.slice(0, 12).map((snap) => {
          const li = document.createElement('li');
          li.className = 'ring-ability-row';
          const nameEl = document.createElement('span');
          nameEl.className = 'ring-ability-name';
          const dt = (snap.savedAt || snap.createdAt) ? new Date(snap.savedAt || snap.createdAt) : null;
          const timeStr = dt && !Number.isNaN(dt.getTime())
            ? `${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`
            : '';
          const isUnknownOwner = !snap.accountKey || Boolean(snap.ownerUnknown);
          const ownerMatched = !isUnknownOwner && Boolean(curAccountKey) && snap.accountKey === curAccountKey;
          const ownerTag = isUnknownOwner
            ? '归属未知'
            : `${snap.region === 'jp' ? '日服' : '台服'}·${snap.playerName || '?'}`;
          const deckTitle = snap.name || snap.deckName || '';
          nameEl.textContent = `[${timeStr || '备份'}·${ownerTag}] #${snap.deckId} ${deckTitle} · ${snap.reason || '操作前'}`;
          nameEl.title = `${deckTitle}（${(snap.characters || []).length}魂/${(snap.summons || []).length}神）`;

          const restoreBtn = document.createElement('button');
          restoreBtn.type = 'button';
          restoreBtn.className = 'ghost-btn ring-install-btn';
          restoreBtn.textContent = isUnknownOwner ? '未知' : ownerMatched ? '还原' : '异号';
          restoreBtn.disabled = !snapInGame || snapBusy || !ownerMatched;
          restoreBtn.title = isUnknownOwner
            ? '旧快照归属账号未知，禁止按昵称认领或直接还原以防跨号误覆盖'
            : ownerMatched
              ? '还原此编队快照（还原前会自动备份当前队伍）'
              : `该快照归属 ${ownerTag}，与当前账号不符`;
          restoreBtn.addEventListener('click', async () => {
            if (actionModalBusy) return;
            const ctx = captureActiveDeckTargetContext(snap.deckId);
            if (!ctx.accountKey || ctx.accountKey !== snap.accountKey || isUnknownOwner) {
              showDeckErrorInUi('无法还原快照', '快照归属未知或与当前角色不符，已阻止还原。');
              return;
            }
            const savedAtText = dt && !Number.isNaN(dt.getTime()) ? dt.toLocaleString('zh-CN') : '未知时间';
            const ok = await openActionPreviewModal(
              'deckRestoreSnapshot',
              {
                deckId: snap.deckId,
                deckName: deckTitle || `编队 #${snap.deckId}`,
                region: ctx.region,
                playerName: ctx.playerName || snap.playerName || '当前角色',
                savedAt: savedAtText,
                diffLines: [
                  `快照包含 ${(snap.characters || []).length} 名魂友、${(snap.summons || []).length} 名神器`,
                  '确认后将先自动备份当前编队，再按严格模式校验并还原',
                ],
              },
              { checkRegion: ctx.region, checkAccountKey: ctx.accountKey }
            );
            if (!ok) return;
            restoreBtn.disabled = true;
            window.helperApi
              .deckRestoreSnapshot(
                {
                  snapshotId: snap.id,
                  deckId: snap.deckId,
                  expectedRegion: ctx.region,
                  expectedAccountKey: ctx.accountKey,
                },
                ctx.slotId
              )
              .then((res) => handleDeckIpcResult('还原编队快照失败', res))
              .catch((err) => showDeckErrorInUi('还原编队快照失败', err && err.message ? err.message : String(err)))
              .finally(() => {
                restoreBtn.disabled = !snapInGame || snapBusy || !ownerMatched;
              });
          });

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'ghost-btn ring-install-btn danger-text';
          delBtn.textContent = '删';
          delBtn.addEventListener('click', () => {
            window.helperApi.deckDeleteSnapshot(snap.id);
          });

          li.append(nameEl, restoreBtn, delBtn);
          return li;
        })
      );
    }
  }
}

// Topbar: Mini Mode, Global Stop
if ($('btn-mini-mode')) {
  $('btn-mini-mode').addEventListener('click', () => {
    window.helperApi.toggleMiniMode();
  });
}

if ($('btn-stop-all')) {
  $('btn-stop-all').addEventListener('click', () => {
    requestRunStop(true);
  });
}

// Fault Banner actions
if ($('btn-fault-reload')) {
  $('btn-fault-reload').addEventListener('click', () => {
    const activeSlot = getActiveSlotFromConfig(latestState && latestState.config);
    window.helperApi.dismissFault(activeSlot);
    window.helperApi.reloadGame(activeSlot);
  });
}
if ($('btn-fault-dismiss')) {
  $('btn-fault-dismiss').addEventListener('click', () => {
    const activeSlot = getActiveSlotFromConfig(latestState && latestState.config);
    window.helperApi.dismissFault(activeSlot);
  });
}

// The catalog belongs to the current game client. Never apply late responses to another slot.
function renderRaidPicker(refresh = false) {
  if (!latestState || !$('raid-boss-grid') || !$('panel-raid')) return;
  const { slotId, edition, accountKey } = captureActiveDeckTargetContext();
  const online = Boolean(latestState.engine?.connected && latestState.engine?.place?.inGame);
  const context = JSON.stringify([slotId, edition, accountKey, online]);
  if (raidPicker?.context !== context) raidPicker = null;
  if ($('panel-raid').hidden) return;
  const opts = latestState.config.options || {};
  const decks = latestState.engine?.decks || [];
  const map = opts.raidBossDecks || {};
  if (!raidPicker || refresh) {
    const picker = raidPicker = { context, slotId, groups: [], chosen: null, loading: online, event: opts.raidCategory !== 'regular' };
    if (online) {
      Promise.resolve().then(() => window.helperApi.scanRaidBosses(slotId)).then(res => {
        if (picker !== raidPicker) return;
        if (!res?.ok || !Array.isArray(res.groups)) throw new Error(res?.error || '读取 Boss 列表失败');
        picker.groups = res.groups;
        if (!picker.groups.some(g => g.event === picker.event)) picker.event = !picker.event;
      }).catch(err => { picker.error = err.message; }).finally(() => {
        if (picker !== raidPicker) return;
        picker.loading = false;
        renderRaidPicker();
      });
    }
  }
  const p = raidPicker;
  const signature = JSON.stringify([p.loading, p.event, p.chosen?.stages[0].key, decks, map, p.saving]);
  if (p.signature === signature) return;
  p.signature = signature;
  const diff = $('raid-boss-diff');
  const deck = $('raid-boss-deck-id');
  const note = $('raid-boss-note');
  const chosen = $('raid-boss-chosen');
  const grid = $('raid-boss-grid');
  $('btn-raid-boss-refresh').disabled = !online || p.loading || Boolean(p.saving);
  $('raid-boss-picker').hidden = Boolean(p.chosen);
  chosen.hidden = !p.chosen;
  if (p.chosen) {
    const source = p.chosen.event ? '活动' : '常驻';
    chosen.replaceChildren(...bossLabel(p.chosen, p.chosen.displayName || p.chosen.name, `${source} · ${bossSubtitle(p.chosen)}`));
  } else {
    for (const event of [true, false]) {
      const tab = $(event ? 'raid-boss-event' : 'raid-boss-regular');
      const count = p.groups.filter(g => g.event === event).length;
      tab.textContent = (event ? '活动' : '常驻') + ` · ${count}`;
      tab.disabled = !count;
      tab.setAttribute('aria-pressed', String(event === p.event));
    }
    grid.replaceChildren(...p.groups.filter(g => g.event === p.event).map(g => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'boss-choice';
      btn.append(...bossLabel(g, g.displayName || g.name, bossSubtitle(g)));
      btn.addEventListener('click', () => {
        if (p !== raidPicker) return;
        p.chosen = g;
        renderRaidPicker();
        diff.focus();
      });
      return btn;
    }));
  }
  const stages = p.chosen?.stages || [];
  const oldDiff = diff.value;
  diff.replaceChildren();
  if (stages.length !== 1) diff.add(new Option(stages.length ? '全部难度' : '选择难度', ''));
  for (const st of stages) diff.add(new Option(st.label, st.key));
  diff.value = stages.length === 1 ? stages[0].key : stages.some(s => s.key === oldDiff) ? oldDiff : '';
  diff.disabled = stages.length < 2 || Boolean(p.saving);
  const prevDeck = deck.value;
  deck.replaceChildren(new Option('选择编队', ''));
  for (const d of decks) deck.add(new Option(bossDeckLabel(d), String(d.id)));
  deck.value = decks.some(d => String(d.id) === prevDeck) && p.chosen ? prevDeck : '';
  deck.disabled = !p.chosen || !decks.length || Boolean(p.saving);
  syncVisualDeckPicker(deck, decks);
  updateBossBindButton();
  note.textContent = !online ? '进入游戏后即可选择 Boss 和编队' : p.loading ? '正在读取 Boss 列表…' :
    p.error || (!p.groups.length ? '暂未读到 Boss，请打开游戏团体战页面后刷新列表' :
      !decks.length ? '暂未读到出击编队，请先在游戏中编队' :
      p.chosen ? '仅对所选难度生效，重复绑定可更换编队' : '选择 Boss 后，可为全部或单个难度指定编队');
  const byKey = new Map();
  for (const g of p.groups) for (const st of g.stages) byKey.set(st.key, { g, st });
  $('raid-boss-deck-list').replaceChildren(...Object.entries(map).map(([key, id]) => {
    const row = document.createElement('li');
    const { g, st } = byKey.get(key) || {};
    const d = decks.find(item => item.id === Number(id));
    const title = g ? `${g.event ? '活动' : '常驻'} · ${g.displayName || g.name} · ${st.label}` :
      key.replace(/^raid:event:/, '活动关卡 #').replace(/^raid:regular:/, '常驻关卡 #');
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'ghost-btn danger-text';
    del.textContent = '解绑';
    del.disabled = Boolean(p.saving);
    del.setAttribute('aria-label', `解绑 ${title}`);
    del.addEventListener('click', () => saveBossBinding(p, [key], null));
    row.append(...bossLabel(g, title, d ? bossDeckLabel(d) : `编队 #${id}`), del);
    return row;
  }));
}

function bossDeckLabel(d) {
  return `${d.name || '编队'}${d.isDefault ? '（默认）' : ''} · ${d.group ? '第' + d.group + '组 ' : ''}#${d.id}`;
}

function bossSubtitle(g) {
  return [g.attr && g.attr !== '无' ? g.attr : '', g.stages.length === 1 ? g.stages[0].label : `${g.stages.length} 个难度`].filter(Boolean).join(' · ');
}

function bossLabel(group, title, subtitle) {
  const face = document.createElement('span');
  face.className = 'boss-face';
  face.dataset.attr = group?.attr || '';
  face.setAttribute('aria-hidden', 'true');
  const img = document.createElement('img');
  img.alt = '';
  const fallback = document.createElement('i');
  img.addEventListener('error', () => { img.hidden = true; fallback.hidden = false; });
  face.append(img, fallback);
  loadRingAvatar(img, fallback, group?.iconUrl);
  const info = document.createElement('span');
  info.className = 'boss-info';
  info.title = `${title} · ${subtitle}`;
  const name = document.createElement('strong');
  name.textContent = title;
  const line = document.createElement('small');
  line.textContent = subtitle;
  info.append(name, line);
  return [face, info];
}

function updateBossBindButton() {
  const id = Number($('raid-boss-deck-id').value);
  $('btn-raid-boss-bind').disabled = !raidPicker?.chosen || Boolean(raidPicker.saving) ||
    !latestState.engine?.decks?.some(d => d.id === id);
}

async function saveBossBinding(p, keys, id) {
  if (!p || p !== raidPicker || p.saving || !keys.length) return;
  const next = { ...latestState.config.options.raidBossDecks };
  for (const key of keys) {
    if (id === null) delete next[key];
    else next[key] = id;
  }
  p.saving = true;
  renderRaidPicker();
  let message;
  try {
    await window.helperApi.updateConfig({ slotId: p.slotId, options: { raidBossDecks: next } });
    message = id === null ? '已解除绑定' : `已绑定 ${keys.length} 个难度，自发和救援时优先使用该编队`;
  } catch {
    message = '绑定设置保存失败，请重试';
  } finally {
    p.saving = false;
    if (p === raidPicker) {
      renderRaidPicker();
      $('raid-boss-note').textContent = message;
    }
  }
}

$('btn-raid-boss-refresh')?.addEventListener('click', () => renderRaidPicker(true));
for (const event of [true, false]) {
  $(event ? 'raid-boss-event' : 'raid-boss-regular')?.addEventListener('click', () => {
    if (!raidPicker) return;
    raidPicker.event = event;
    renderRaidPicker();
  });
}
$('raid-boss-chosen')?.addEventListener('click', () => {
  if (!raidPicker) return;
  raidPicker.chosen = null;
  renderRaidPicker();
});
$('raid-boss-deck-id')?.addEventListener('change', updateBossBindButton);
$('btn-raid-boss-bind')?.addEventListener('click', () => {
  const id = Number($('raid-boss-deck-id').value);
  if (!raidPicker?.chosen || !latestState.engine?.decks?.some(d => d.id === id)) return;
  const diff = $('raid-boss-diff').value;
  const keys = raidPicker.chosen.stages.filter(s => !diff || s.key === diff).map(s => s.key);
  return saveBossBinding(raidPicker, keys, id);
});

// Custom Glossary / Translation Correction & Original/Translated Toggle
if ($('btn-cn-toggle-orig')) {
  $('btn-cn-toggle-orig').addEventListener('click', () => {
    window.helperApi.toggleCnPatch();
  });
}
if ($('btn-cn-correct')) {
  $('btn-cn-correct').addEventListener('click', async () => {
    const srcEl = $('cn-glossary-src');
    const dstEl = $('cn-glossary-dst');
    const src = String((srcEl && srcEl.value) || '').trim();
    const dst = String((dstEl && dstEl.value) || '').trim();
    if (!src || !dst) return;
    const btn = $('btn-cn-correct');
    btn.disabled = true;
    try {
      const res = await window.helperApi.correctTranslation(src, dst);
      if (res && res.ok) {
        if (srcEl) srcEl.value = '';
        if (dstEl) dstEl.value = '';
      }
    } finally {
      btn.disabled = false;
    }
  });
}

// Sidebar Drag-to-Resize
(function initPanelResizer() {
  const resizer = $('panel-resizer');
  if (!resizer) return;
  let dragging = false;
  let latestWidth = 416;

  const onMove = (e) => {
    if (!dragging) return;
    const raw = Math.round(window.innerWidth - e.clientX);
    latestWidth = Math.max(340, Math.min(620, raw));
    document.documentElement.style.setProperty('--sidebar-w', `${latestWidth}px`);
  };

  const onUp = () => {
    if (!dragging) return;
    dragging = false;
    resizer.classList.remove('dragging');
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    window.helperApi.setPanelWidth(latestWidth);
  };

  resizer.addEventListener('mousedown', (e) => {
    if (document.body.classList.contains('mini-mode')) return;
    e.preventDefault();
    dragging = true;
    resizer.classList.add('dragging');
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });
})();

let repeatScanSeq = 0;
let repeatScanBusy = false;
let repeatSelected = '';
let repeatModeKey = '';

function repeatStageOwner(mode = '') {
  const { slotId, edition, accountKey } = captureActiveDeckTargetContext();
  return JSON.stringify([slotId, edition, accountKey, mode || ($('opt-pushTarget') && $('opt-pushTarget').value) || '']);
}

function normalizeRepeatSource(src) {
  return src === 'event' ? 'event' : src === 'event_raid' ? 'event_raid' : 'regular';
}

function repeatValue(opts) {
  return opts?.repeatStageId ? `${normalizeRepeatSource(opts.repeatStageSource)}:${opts.repeatStageId}` : '';
}

function syncRepeatSelection(opts, accountChanged) {
  const sel = $('opt-repeatStage');
  const btn = $('btn-scan-repeat-stages');
  if (!sel || !btn) return;
  const value = repeatValue(opts);
  const mode = (opts && opts.pushTarget) || 'main_normal';
  const modeChanged = mode !== repeatModeKey && (mode === 'favorite_repeat' || repeatModeKey === 'favorite_repeat');
  if (!accountChanged && !modeChanged && value === repeatSelected) return;
  repeatSelected = value;
  repeatModeKey = mode;
  repeatScanSeq++;
  repeatScanBusy = false;
  btn.disabled = false;
  btn.textContent = '刷新关卡';
  if (!accountChanged && !modeChanged && value && Array.from(sel.options).some(o => o.value === value)) {
    sel.value = value;
    return;
  }
  const srcLabel = opts?.repeatStageSource === 'event' ? '活动' : opts?.repeatStageSource === 'event_raid' ? '活动RAID自开' : '普通';
  const label = value
    ? `${srcLabel}关卡 #${opts.repeatStageId}（刷新查看名称）`
    : mode === 'favorite_repeat'
      ? '点击「刷新关卡」读取游戏内收藏副本…'
      : '点击「刷新关卡」加载已通关关卡…';
  sel.replaceChildren(new Option(label, value));
}

(function initRepeatStageScanner() {
  const btn = $('btn-scan-repeat-stages');
  const sel = $('opt-repeatStage');
  const targetSel = $('opt-pushTarget');
  const skipSelBtn = $('btn-skip-fav-selected');
  const skipAllBtn = $('btn-skip-fav-all');
  const favHint = $('fav-skip-hint');
  if (!btn || !sel) return;

  async function refreshRepeatStages() {
    const mode = (targetSel && targetSel.value) || 'repeat_stage';
    const isFav = mode === 'favorite_repeat';
    const seq = ++repeatScanSeq;
    const owner = repeatStageOwner(mode);
    const current = () => seq === repeatScanSeq && owner === repeatStageOwner(mode);
    repeatScanBusy = true;
    btn.disabled = true;
    const prevText = btn.textContent;
    btn.textContent = '读取中…';
    try {
      const slot = latestState && latestState.config && latestState.config.activeSlot;
      const res = isFav
        ? await window.helperApi.scanFavoriteStages(slot)
        : await window.helperApi.scanRepeatStages(slot);
      if (!current()) return;
      const stages = (res && Array.isArray(res.stages) ? res.stages : []);
      const curOpts = (latestState && latestState.config && latestState.config.options) || {};
      const curVal = repeatValue(curOpts);
      if (favHint && isFav) {
        const skippableCnt = stages.filter((s) => s.canSkip).length;
        favHint.textContent = stages.length
          ? `共 ${stages.length} 个收藏（可扫荡 ${skippableCnt} 个 · 扫荡券 ${res.skipTickets ?? '--'} 张）`
          : '游戏内暂无收藏副本（可在游戏关卡右上角点星标收藏）';
      }

      sel.replaceChildren();
      if (!stages.length) {
        sel.add(
          new Option(
            (res && res.error) ||
              (isFav ? '暂无游戏内收藏副本（请在游戏内点星标收藏）' : '暂无可连战的已通关关卡（请先进入游戏主页）'),
            ''
          )
        );
      } else {
        const byGroup = new Map();
        for (const st of stages) {
          const g = st.group || '关卡';
          if (!byGroup.has(g)) byGroup.set(g, []);
          byGroup.get(g).push(st);
        }
        for (const [groupName, list] of byGroup.entries()) {
          const og = document.createElement('optgroup');
          og.label = groupName;
          for (const st of list) {
            let optText = '';
            if (isFav) {
              const parts = [];
              if (st.unitAp > 0) parts.push(`${st.unitAp} AP`);
              if (st.source === 'event_raid' && st.costItemCount > 0) {
                parts.push(`门票${st.costItemCount}/${st.costItemOwned}`);
              } else if (st.canApBoost) {
                parts.push(`最高×${st.maxMult}`);
              }
              if (st.skipRemain > 0) parts.push(`剩${st.skipRemain}次`);
              if (st.canSkip) parts.push('可扫荡');
              optText = `${st.name}（${parts.join(' · ') || st.kindLabel}）`;
            } else {
              const boostTag = st.canApBoost ? `最高×${st.maxMult}` : '仅×1';
              optText = `${st.name}（${st.unitAp} AP · ${boostTag}）`;
            }
            og.append(new Option(optText, `${st.source}:${st.stageId}`));
          }
          sel.append(og);
        }
        const hasPrev = curVal && Array.from(sel.options).some((o) => o.value === curVal);
        // A read must never replace a saved stage or submit a different account's selection.
        if (!hasPrev) sel.prepend(new Option(curVal ? '原关卡不可用，请重新选择' : isFav ? '请选择收藏副本' : '请选择连战关卡', ''));
        sel.value = hasPrev ? curVal : '';
      }
    } catch (err) {
      if (current()) sel.replaceChildren(new Option((err && err.message) || '读取失败，请确认已进入游戏主页', ''));
    } finally {
      if (current()) {
        repeatScanBusy = false;
        btn.disabled = false;
        btn.textContent = prevText;
      }
    }
  }

  async function runFavoriteSkip(scope) {
    if (favSkipPending || launchPending || actionModalBusy || previewModalResolver || latestState?.runningState?.running) return;
    const ctx = captureActiveDeckTargetContext();
    const slot = ctx.slotId;
    const raw = String(sel.value || '');
    const [src, idStr] = raw.split(':');
    const stageId = Number(idStr) || 0;
    if (scope === 'selected' && !stageId) {
      if (favHint) favHint.textContent = '请先刷新并选择一个收藏副本';
      return;
    }
    const maxCount = Math.max(1, Math.min(50, Math.floor(Number($('opt-pushMaxStages')?.value) || 10)));
    const opts = latestState?.config?.options || {};
    const useApPotion = $('opt-pushUseApPotion') ? $('opt-pushUseApPotion').checked : Boolean(opts.pushUseApPotion);
    const limitedOnly = $('opt-pushApLimitedOnly') ? $('opt-pushApLimitedOnly').checked : (opts.pushApLimitedOnly !== false);
    const allowsPermanentPotion = Boolean(useApPotion && !limitedOnly) || Boolean(latestState?.launchPlans?.push?.potions?.some((p) => !p.limited));
    const largeTicketCount = maxCount >= 10;
    if (allowsPermanentPotion || largeTicketCount) {
      const lines = [
        `账号 ${ctx.slotId} · ${scope === 'all' ? '一键扫荡全部可扫荡收藏副本' : `扫荡所选收藏副本 (#${stageId})`}`,
        `单关最多扫荡 ${maxCount} 次（消耗扫荡券与 AP）`,
      ];
      if (allowsPermanentPotion) {
        const maxPot = Math.max(0, Math.floor(Number($('opt-pushMaxApPotions')?.value ?? opts.pushMaxApPotions ?? 5) || 0));
        lines.push(`已开启自动喝药且允许消耗常驻 AP 药水（上限 ${maxPot} 瓶）`);
      }
      const confirmed = await openLocalConfirmModal({
        title: allowsPermanentPotion ? '确认收藏扫荡（允许消耗常驻药水）' : '确认大批量收藏扫荡',
        lines,
        warning: allowsPermanentPotion
          ? '如需保护常驻 AP 药水，请取消后勾选「仅喝限时 / 活动水」。'
          : '本次单次扫荡上限较大，请确认扫荡券及 AP 消耗符合预期。',
      });
      if (!confirmed) return;
      const nowCtx = captureActiveDeckTargetContext();
      if (nowCtx.slotId !== ctx.slotId || nowCtx.accountKey !== ctx.accountKey || nowCtx.edition !== ctx.edition || latestState?.runningState?.running) {
        if (favHint) favHint.textContent = '账号或任务状态已变化，已取消扫荡';
        return;
      }
    }
    favSkipPending = true;
    if (skipSelBtn) skipSelBtn.disabled = true;
    if (skipAllBtn) skipAllBtn.disabled = true;
    try {
      const res = await window.helperApi.skipFavoriteStages(
        { scope, stageId, source: src || '', maxCount },
        slot
      );
      if (favHint && res) {
        favHint.textContent = res.ok ? (res.summary || '') : (res.error || res.summary || '收藏扫荡失败');
      }
      if (res && res.ok) {
        void refreshRepeatStages();
      }
    } catch (err) {
      if (favHint) favHint.textContent = (err && err.message) || '收藏扫荡失败';
    } finally {
      favSkipPending = false;
      const busyNow = Boolean(latestState?.runningState?.running);
      const curRepeatId = latestState?.config?.options?.repeatStageId;
      if (skipSelBtn) skipSelBtn.disabled = busyNow || !curRepeatId;
      if (skipAllBtn) skipAllBtn.disabled = busyNow;
    }
  }

  btn.addEventListener('click', () => {
    void refreshRepeatStages();
  });
  if (skipSelBtn) {
    skipSelBtn.addEventListener('click', () => {
      void runFavoriteSkip('selected');
    });
  }
  if (skipAllBtn) {
    skipAllBtn.addEventListener('click', () => {
      void runFavoriteSkip('all');
    });
  }
  if (targetSel) {
    targetSel.addEventListener('change', () => {
      if (targetSel.value === 'repeat_stage' || targetSel.value === 'favorite_repeat') {
        void refreshRepeatStages();
      }
    });
  }
})();

window.helperApi.onState(renderState);
window.helperApi.onLog(appendSingleLog);
window.helperApi.getState().then(renderState);
