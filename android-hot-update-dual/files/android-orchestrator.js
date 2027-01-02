'use strict';

(() => {
  if (window.__CS_ANDROID_ORCHESTRATOR__) return;
  // Never run orchestrator inside outer DMM/FANZA/EROLABS portal shells — only inside the actual Cocos game frame
  try {
    const h = String((window.location && window.location.hostname) || '').toLowerCase();
    if (/(?:^|\.)(?:dmm\.(?:com|co\.jp)|ero-labs\.(?:com|cloud))$/i.test(h)) {
      return;
    }
  } catch {}
  window.__CS_ANDROID_ORCHESTRATOR__ = true;

  const BRIDGE_NONCE = typeof window.__CS_BRIDGE_NONCE__ === 'string' ? window.__CS_BRIDGE_NONCE__ : '';
  try { delete window.__CS_BRIDGE_NONCE__; } catch {}

  const bridge = () => window.AndroidGameBridge;

  const TASK_META = {
    freeGemShop: '商店免费神绊石领取',
    vipReward: 'VIP 每日及月度奖励领取',
    dailyQuiz: '每日答题自动答对领奖',
    freeGacha: '每日免费卡池自动抽',
    goldShop: '金币商店一键扫货',
    guildCheer: '公会全员应援',
    dailyTraining: '日常训练关卡扫荡',
    growthQuest: '仗魂锻霸扫荡',
    eventDailyQuests: '活动每日限次关扫荡',
    harvest: '欧特房间抚摸与收获',
    expedition: '远征收取与重新派遣',
    missions: '常设与日常任务领奖',
    battlePass: '通行证等级奖励一键领',
    eventBoxGacha: '活动箱子一键抽完',
    equipSale: '狗粮武器安全清理',
    presents: '礼物箱安全领取',
  };

  const DAILY_SEQUENCE = [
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

  const DEFAULT_OFF_TASKS = new Set([
    'vipReward',
    'dailyQuiz',
    'growthQuest',
    'eventDailyQuests',
    'battlePass',
    'eventBoxGacha',
    'equipSale',
    'presents',
  ]);

  const running = {
    active: false,
    stopping: false,
    mode: null, // 'daily' | 'raid' | 'push' | 'mining' | 'weapon' | 'scoreAttack' | 'ring' | 'deck' | null
    currentTask: null,
    progressText: '',
    taskStatuses: {},
  };

  function extractAffixNumericValue(item) {
    if (!item || typeof item !== 'object') return 0;
    for (const key of ['value', 'effectValue', 'num', 'power', 'rate']) {
      const n = Number(item[key]);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const text = `${item.name || ''} ${item.description || ''} ${item.desc || ''}`;
    const matches = text.match(/(\d+(?:\.\d+)?)\s*%?/g);
    if (!matches || !matches.length) return 0;
    let best = 0;
    for (const m of matches) {
      const n = parseFloat(m);
      if (Number.isFinite(n) && n > best) best = n;
    }
    return best;
  }

  function evaluateRingBatch(batchItems, opts = {}) {
    const items = Array.isArray(batchItems) ? batchItems : [];
    const stopMinRank = Math.max(0, Number(opts.ringStopMinRank) || 0);
    const stopMinValue = Math.max(0, Number(opts.ringStopMinValue) || 0);
    const stopKeywords = String(opts.ringStopKeyword || '')
      .split(/[,，、;\s]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const matchMode = opts.ringStopMatchMode === 'all' ? 'all' : 'any';

    if ((stopMinRank <= 0 && stopKeywords.length === 0 && stopMinValue <= 0) || items.length === 0) {
      return { hit: false, hits: [], reason: '' };
    }

    const hits = [];
    for (const it of items) {
      const rank = Number(it.rank || 0);
      const val = extractAffixNumericValue(it);
      const haystack = `${it.name || ''} ${it.description || ''} ${it.desc || ''}`.toLowerCase();
      const rankOk = stopMinRank <= 0 || rank >= stopMinRank;
      const valOk = stopMinValue <= 0 || val >= stopMinValue;
      const itemKws = stopKeywords.filter((kw) => haystack.includes(kw));

      let itemHit = false;
      if (matchMode === 'all') {
        itemHit = rankOk && valOk && (stopKeywords.length === 0 || itemKws.length === stopKeywords.length);
      } else if (stopKeywords.length > 0) {
        if (stopMinValue > 0) {
          const kwTrigger = itemKws.length > 0 && rankOk && valOk;
          const rankValTrigger = stopMinRank > 0 && rank >= stopMinRank && val >= stopMinValue;
          itemHit = kwTrigger || rankValTrigger;
        } else {
          itemHit = (stopMinRank > 0 && rank >= stopMinRank) || itemKws.length > 0;
        }
      } else {
        itemHit = rankOk && valOk;
      }

      if (itemHit) {
        const valTag = val > 0 ? `(${val})` : '';
        hits.push(`R${rank} ${it.name}${valTag}×${it.count || 1}`);
      }
    }

    if (hits.length > 0) {
      return { hit: true, hits, reason: `命中目标词条：${hits.slice(0, 3).join('、')}` };
    }
    return { hit: false, hits: [], reason: '' };
  }

  function buildDailyTaskPayload(opts, expectedAccountKey) {
    const o = opts || {};
    const payload = {
      trainingScope: o.trainingScope === 'gold' ? 'gold' : 'all',
      trainingLimit: 10,
      growthAttr: Math.max(0, Math.min(6, Number(o.growthAttr) || 0)),
      onlyZeroAp: false,
      apReserve: Math.max(0, Number(o.apReserve) || 0),
      dailyUseApPotion: Boolean(o.dailyUseApPotion),
      dailyApLimitedOnly: o.dailyApLimitedOnly !== false,
      maxApPotions: Math.max(0, Math.min(999, o.maxApPotions !== undefined ? Number(o.maxApPotions) || 0 : 5)),
      deckId: 0,
      allowSkipTickets: Boolean(o.allowSkipTickets),
      harvestAutoReceive: true,
      harvestAutoReplant: true,
      claimEventMissions: Boolean(o.claimEventMissions),
      eventBoxAutoReset: Boolean(o.eventBoxAutoReset),
      allowApOverflow: false,
      skipPresentStamina: true,
      equipSaleMaxRarity: 2, // Safe: N+R only, never SSR+
      humanizedDelay: true,
    };
    if (expectedAccountKey) payload.expectedAccountKey = expectedAccountKey;
    if (Array.isArray(o.expectedCds)) payload.expectedCds = o.expectedCds;
    if (o.requireExpectedCds === true) payload.requireExpectedCds = true;
    return payload;
  }

  function postEvent(type, payload) {
    try {
      const b = bridge();
      if (b && typeof b.postEvent === 'function') {
        b.postEvent(JSON.stringify({ type, payload }), BRIDGE_NONCE);
      }
    } catch {}
  }

  function sanitizeLogText(text) {
    return String(text || '')
      .replace(
        /((?:["']?)(?:displayId|userCd|raidCd|characterCd|summonCd|equipmentCd|token|access_token|accessToken|session_id|sessionId|password|cookie)(?:["']?)\s*[:=]\s*["']?)([^"',\s;，；)}\]]+)/gi,
        '$1***'
      )
      .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***');
  }

  function postToast(level, text) {
    const safeLevel = ['info', 'success', 'warn', 'error'].includes(level) ? level : 'info';
    postEvent('toast', {
      level: safeLevel,
      text: sanitizeLogText(text),
    });
  }

  function addLog(level, text) {
    const safeLevel = ['info', 'success', 'warn', 'error', 'skip'].includes(level) ? level : 'info';
    postEvent('log', {
      level: safeLevel,
      text: sanitizeLogText(text),
      ts: Date.now(),
    });
  }

  const scanEpochs = {};
  function nextScanEpoch(key) {
    scanEpochs[key] = (scanEpochs[key] || 0) + 1;
    return scanEpochs[key];
  }

  function isValidDeckPreset(preset) {
    return Boolean(
      preset &&
      typeof preset === 'object' &&
      !Array.isArray(preset) &&
      typeof preset.then !== 'function' &&
      Array.isArray(preset.characters) &&
      Array.isArray(preset.summons)
    );
  }

  function getAccountContext(helper) {
    try {
      const id = helper && typeof helper.getAccountIdentity === 'function' ? helper.getAccountIdentity() : null;
      const fp = (id && id.accountFingerprint) ? String(id.accountFingerprint).trim() : '';
      let regionGroup = 'tw';
      try {
        const b = bridge();
        if (b && typeof b.getSavedConfig === 'function') {
          const saved = JSON.parse(b.getSavedConfig(BRIDGE_NONCE) || '{}');
          if (/^jp_/i.test(String((saved && saved.siteEdition) || ''))) regionGroup = 'jp';
        }
      } catch {}
      return {
        ready: Boolean(id && id.ready && fp),
        accountFingerprint: fp,
        regionGroup,
        expectedAccountKey: fp ? `${regionGroup}:${fp}` : '',
      };
    } catch {
      return { ready: false, accountFingerprint: '', regionGroup: 'tw', expectedAccountKey: '' };
    }
  }

  function assertExpectedAccount(helper, expectedAccountKey, contextLabel) {
    const acct = getAccountContext(helper);
    if (!acct.ready || !acct.expectedAccountKey) {
      throw new Error(`账号身份未就绪，已中止${contextLabel || '当前操作'}`);
    }
    if (expectedAccountKey && acct.expectedAccountKey !== expectedAccountKey) {
      throw new Error(`确认后目标账号身份已变化或丢失，已中止${contextLabel || '当前操作'}`);
    }
    return acct;
  }

  function requireDeckOwner(helper, opts) {
    const owner = assertExpectedAccount(helper, opts.expectedAccountKey, '编队操作');
    if (!opts.expectedAccountKey || !(Number(opts.deckId) > 0)) {
      throw new Error('请先进入游戏主页并选择编队');
    }
    return owner;
  }

  function captureGemSnapshot(helper) {
    try {
      const snap = helper && typeof helper.getSnapshot === 'function' ? helper.getSnapshot() : null;
      const p = snap && snap.player;
      if (!p || typeof p.totalGem !== 'number' || !Number.isFinite(p.totalGem)) return null;
      return {
        totalGem: Number(p.totalGem),
        paidGem: typeof p.paidGem === 'number' && Number.isFinite(p.paidGem) ? Number(p.paidGem) : null,
      };
    } catch {
      return null;
    }
  }

  function checkGemCircuitBreaker(helper, beforeSnap, contextLabel) {
    if (!beforeSnap) return false;
    const afterSnap = captureGemSnapshot(helper);
    if (!afterSnap) return false;
    const paidDropped = beforeSnap.paidGem !== null && afterSnap.paidGem !== null && afterSnap.paidGem < beforeSnap.paidGem;
    const totalDropped = afterSnap.totalGem < beforeSnap.totalGem;
    if (!paidDropped && !totalDropped) return false;
    const diffPaid = paidDropped ? beforeSnap.paidGem - afterSnap.paidGem : 0;
    const diffTotal = totalDropped ? beforeSnap.totalGem - afterSnap.totalGem : 0;
    running.stopping = true;
    if (helper && typeof helper.requestStop === 'function') {
      try { helper.requestStop(); } catch {}
    }
    const msg = `🚨 神绊石安全熔断触发（${contextLabel}）：检测到神绊石异常减少（总石 -${diffTotal}${diffPaid ? `，付费石 -${diffPaid}` : ''}），已立即中止全部后续操作！`;
    addLog('error', msg);
    postToast('error', msg);
    return true;
  }

  function compactWeaponOverview(ov) {
    if (!ov || typeof ov !== 'object') return { totalAreas: 0, totalStages: 0, areas: [] };
    return {
      totalAreas: Number(ov.totalAreas) || 0,
      totalStages: Number(ov.totalStages) || 0,
      areas: (ov.areas || []).map((a) => ({
        areaId: Number(a.areaId) || 0,
        areaName: String(a.areaName || ''),
        unitId: Number(a.unitId) || 0,
        equipmentId: Number(a.equipmentId) || 0,
        name: String(a.name || ''),
        weaponName: String(a.weaponName || ''),
        attr: String(a.attr || ''),
        count: Number(a.count) || 0,
        exchanged: Boolean(a.exchanged),
        owned: a.owned,
        stages: (a.stages || []).map((s) => ({
          stageId: Number(s.stageId) || 0,
          stageName: String(s.stageName || ''),
          apCost: Number(s.apCost) || 0,
          cleared: Boolean(s.cleared),
          remainCount: Number(s.remainCount) || 0,
          playable: Boolean(s.playable),
          difficulty: Number(s.difficulty) || 0,
        })),
      })),
    };
  }

  function compactRingOverview(ov) {
    if (!ov || typeof ov !== 'object') return { unitType: 'character', totalBooks: 0, totalOwnedAbilities: 0, books: [], ownedAbilities: [], units: [] };
    return {
      unitType: ov.unitType === 'summon' ? 'summon' : 'character',
      totalBooks: Number(ov.totalBooks) || 0,
      totalOwnedAbilities: Number(ov.totalOwnedAbilities) || 0,
      books: (ov.books || []).map((b) => ({
        itemType: Number(b.itemType) || 0,
        itemId: Number(b.itemId) || 0,
        name: String(b.name || ''),
        count: Number(b.count) || 0,
      })),
      ownedAbilities: (ov.ownedAbilities || []).slice(0, 120).map((a) => ({
        ringEffectId: Number(a.ringEffectId) || 0,
        name: String(a.name || ''),
        rank: Number(a.rank) || 0,
        count: Number(a.count) || 0,
        description: String(a.description || a.desc || ''),
      })),
      units: (ov.units || []).slice(0, 120).map((u) => ({
        unitId: Number(u.unitId) || 0,
        name: String(u.name || ''),
        attr: String(u.attr || ''),
        rarity: Number(u.rarity) || 0,
        level: Number(u.level) || 1,
        slots: (u.slots || []).map((s) => ({
          slotNum: Number(s.slotNum) || 0,
          unlocked: Boolean(s.unlocked),
          ability: s.ability ? { name: String(s.ability.name || ''), rank: Number(s.ability.rank) || 0 } : null,
        })),
      })),
    };
  }

  function pushRunning() {
    postEvent('running', {
      active: running.active,
      stopping: running.stopping,
      mode: running.mode,
      currentTask: running.currentTask,
      progressText: running.progressText,
      taskStatuses: { ...running.taskStatuses },
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function interruptibleSleep(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (running.stopping) return;
      await sleep(Math.min(250, end - Date.now()));
    }
  }

  async function humanizedSleep(minMs, maxMs) {
    const wait = Math.floor(minMs + Math.random() * Math.max(0, maxMs - minMs));
    await interruptibleSleep(wait);
  }

  function hasCocosRuntimeOrDom() {
    try {
      if (window.cc || typeof window.__require === 'function') return true;
      if (
        document.getElementById('GameCanvas') ||
        document.getElementById('Cocos2dGameContainer') ||
        document.getElementById('GameDiv')
      ) {
        return true;
      }
    } catch {}
    return false;
  }

  function getHelper() {
    return window.__CS_HELPER__ || null;
  }

  function pushSnapshot() {
    if (!hasCocosRuntimeOrDom()) return;
    const helper = getHelper();
    if (!helper || typeof helper.getSnapshot !== 'function') {
      postEvent('snapshot', { ready: false, sceneLabel: '等待游戏引擎加载…' });
      return;
    }
    try {
      const snap = helper.getSnapshot();
      postEvent('snapshot', snap || { ready: false });
    } catch {
      postEvent('snapshot', { ready: false });
    }
  }

  function applyPowerSaver(enabled) {
    const helper = getHelper();
    if (!helper || typeof helper.setPowerSaver !== 'function') return;
    try {
      helper.setPowerSaver(Boolean(enabled));
    } catch {}
  }

  let officialI18nDictCache = null;
  function loadOfficialExactDict() {
    if (officialI18nDictCache) return officialI18nDictCache;
    try {
      const b = bridge();
      if (b && typeof b.getOfficialI18nDict === 'function') {
        const raw = b.getOfficialI18nDict(BRIDGE_NONCE);
        if (raw && raw.length > 2) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            officialI18nDictCache = parsed.exactDict && typeof parsed.exactDict === 'object' ? parsed.exactDict : parsed;
            return officialI18nDictCache;
          }
        }
      }
    } catch {}
    officialI18nDictCache = {};
    return officialI18nDictCache;
  }

  function loadCustomGlossaryMap() {
    try {
      const b = bridge();
      if (b && typeof b.getStorageJson === 'function') {
        const parsed = JSON.parse(b.getStorageJson('custom_glossary', BRIDGE_NONCE) || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      }
    } catch {}
    return {};
  }

  function applyI18n(enabled) {
    const helper = getHelper();
    const dict = window.__CS_I18N_DICT__;
    if (!helper || typeof helper.configureI18n !== 'function' || !dict) return;
    try {
      const mergedExact = Object.assign(
        {},
        loadOfficialExactDict(),
        dict.EXACT_DICT || {},
        loadCustomGlossaryMap()
      );
      helper.configureI18n({
        enabled: Boolean(enabled),
        autoTranslate: false,
        exactDict: mergedExact,
        regexRules: dict.REGEX_RULES || [],
        cache: {},
        resetPending: false,
      });
    } catch {}
  }

  // ---- Game-side Mute Toggle (does not interfere with phone music/videos) ----
  let gameMuted = false;
  let audioHookInstalled = false;
  const trackedAudioContexts = [];
  function installAudioMuteHooks() {
    if (audioHookInstalled) return;
    audioHookInstalled = true;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC && !AC.__csWrapped) {
        const OrigAC = AC;
        const WrappedAC = function (...args) {
          const ctx = new OrigAC(...args);
          try {
            trackedAudioContexts.push(ctx);
            if (gameMuted && typeof ctx.suspend === 'function') {
              ctx.suspend().catch(() => {});
            }
          } catch {}
          return ctx;
        };
        WrappedAC.prototype = OrigAC.prototype;
        WrappedAC.__csWrapped = true;
        if (window.AudioContext) window.AudioContext = WrappedAC;
        if (window.webkitAudioContext) window.webkitAudioContext = WrappedAC;
      }
    } catch {}
  }

  function applyGameMute(enabled) {
    gameMuted = Boolean(enabled);
    installAudioMuteHooks();
    try {
      const cc = window.cc;
      if (cc && cc.audioEngine) {
        if (typeof cc.audioEngine.setMusicVolume === 'function') {
          cc.audioEngine.setMusicVolume(gameMuted ? 0 : 0.7);
        }
        if (typeof cc.audioEngine.setEffectsVolume === 'function') {
          cc.audioEngine.setEffectsVolume(gameMuted ? 0 : 0.7);
        }
      }
      if (cc && cc.sys && cc.sys.__audioSupport && cc.sys.__audioSupport.context) {
        const ctx = cc.sys.__audioSupport.context;
        if (gameMuted && typeof ctx.suspend === 'function') ctx.suspend().catch(() => {});
        else if (!gameMuted && typeof ctx.resume === 'function') ctx.resume().catch(() => {});
      }
      for (const ctx of trackedAudioContexts) {
        try {
          if (gameMuted && typeof ctx.suspend === 'function') ctx.suspend().catch(() => {});
          else if (!gameMuted && typeof ctx.resume === 'function') ctx.resume().catch(() => {});
        } catch {}
      }
      const mediaEls = document.querySelectorAll('audio, video');
      for (const el of mediaEls) {
        try { el.muted = gameMuted; } catch {}
      }
    } catch {}
  }

  // ---- Idle Memory Reclamation ----
  let autoReclaimMemoryEnabled = true;
  let lastReclaimAt = 0;
  function performMemoryReclaim(manual = false) {
    const helper = getHelper();
    if (!helper || typeof helper.reclaimIdleMemory !== 'function') {
      if (manual) postToast('warn', '引擎尚未就绪，暂无法回收内存');
      return;
    }
    if (!manual && (running.active || Date.now() - lastReclaimAt < 180000)) return;
    try {
      const res = helper.reclaimIdleMemory({ force: Boolean(manual) });
      lastReclaimAt = Date.now();
      if (manual) {
        const msg = res && res.ok
          ? `内存回收完成${res.releasedTextures ? `（释放 ${res.releasedTextures} 张贴图缓存）` : ''}`
          : (res && res.reason === 'in_battle' ? '当前在战斗中，已跳过贴图回收（避免画面异常）' : '当前无需回收或游戏未在主页');
        addLog('info', msg);
        postToast(res && res.ok ? 'success' : 'info', msg);
      }
    } catch {}
  }

  // ---- Daily Quota Ledger (Server-Reset-Day Persistent Caps) ----
  function getCurrentRegionGroup() {
    try {
      const b = bridge();
      if (b && typeof b.getSavedConfig === 'function') {
        const saved = JSON.parse(b.getSavedConfig(BRIDGE_NONCE) || '{}');
        return /^jp_/i.test(String(saved.siteEdition || '')) ? 'jp' : 'tw';
      }
    } catch {}
    return 'tw';
  }

  function hasStorageBridge() {
    try {
      const b = bridge();
      return Boolean(b && typeof b.saveStorageJson === 'function');
    } catch {
      return false;
    }
  }

  function getServerResetDateKey(region = getCurrentRegionGroup(), nowMs = Date.now()) {
    const shiftHours = region === 'jp' ? 9 : 0;
    const shifted = new Date(Number(nowMs) + shiftHours * 3600000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function readStore(key, fallback = {}) {
    try {
      const b = bridge();
      if (b && typeof b.getStorageJson === 'function') {
        const raw = b.getStorageJson(key, BRIDGE_NONCE);
        if (raw) return JSON.parse(raw);
      }
    } catch {}
    return fallback;
  }

  function writeStore(key, data) {
    try {
      const b = bridge();
      if (!b || typeof b.saveStorageJson !== 'function') return false;
      return b.saveStorageJson(key, JSON.stringify(data), BRIDGE_NONCE) === true;
    } catch {
      return false;
    }
  }

  function getCurrentAccountLedgerKey() {
    const helper = getHelper();
    const ctx = helper ? getAccountContext(helper) : null;
    if (ctx && ctx.ready && ctx.expectedAccountKey) return ctx.expectedAccountKey;
    const region = getCurrentRegionGroup();
    return `${region}:default`;
  }

  function getOrCreateTodayLedgerRow(store, accountKey, region) {
    const dateKey = getServerResetDateKey(region);
    if (!store.accounts || typeof store.accounts !== 'object') store.accounts = {};
    const acc = store.accounts[accountKey] || (store.accounts[accountKey] = { days: {} });
    if (!acc.days || typeof acc.days !== 'object') acc.days = {};
    if (!acc.days[dateKey]) {
      acc.days[dateKey] = { date: dateKey, region, apPotions: 0, bpPotions: 0, skipTickets: 0, gold: 0 };
      const keys = Object.keys(acc.days).sort();
      while (keys.length > 30) delete acc.days[keys.shift()];
    }
    return acc.days[dateKey];
  }

  function acquirePendingOpLock(kind, requiresStrictStorage = false) {
    const region = getCurrentRegionGroup();
    const acctKey = getCurrentAccountLedgerKey();
    const dateKey = getServerResetDateKey(region);
    const store = readStore('daily_ledger', { accounts: {} });
    getOrCreateTodayLedgerRow(store, acctKey, region);
    const acc = store.accounts[acctKey];
    if (!acc.pendingOps || typeof acc.pendingOps !== 'object') acc.pendingOps = {};
    for (const [k, v] of Object.entries(acc.pendingOps)) {
      if (!v || (v.date && v.date !== dateKey)) delete acc.pendingOps[k];
    }
    if (Object.keys(acc.pendingOps).length > 0) {
      throw new Error('检测到上次消耗操作回执未确认，已锁定以防超额扣减；请核对游戏内药水/扫荡券后在「工具 -> 清零今日」解锁');
    }
    const opId = `${kind}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    acc.pendingOps[opId] = { kind, date: dateKey, ts: Date.now() };
    const saved = writeStore('daily_ledger', store);
    if (!saved && (hasStorageBridge() || requiresStrictStorage)) {
      throw new Error('每日配额账本锁定写入失败，已安全中止操作');
    }
    return { acctKey, opId };
  }

  function releasePendingOpLock(lock, keepLocked = false, reason = '') {
    if (!lock || !lock.opId) return;
    const store = readStore('daily_ledger', { accounts: {} });
    const acc = store.accounts && store.accounts[lock.acctKey];
    if (!acc || !acc.pendingOps || !acc.pendingOps[lock.opId]) return;
    if (keepLocked) {
      acc.pendingOps[lock.opId].unconfirmed = true;
      acc.pendingOps[lock.opId].reason = String(reason || 'unconfirmed');
    } else {
      delete acc.pendingOps[lock.opId];
    }
    const saved = writeStore('daily_ledger', store);
    if (!saved && keepLocked && hasStorageBridge()) {
      addLog('error', '未确认操作锁持久化失败，请务必手动核对药水与扫荡券消耗');
    }
  }

  function recordDailyUsage(resource, amount) {
    const amt = Math.max(0, Math.floor(Number(amount) || 0));
    if (amt <= 0) return;
    if (!['apPotions', 'bpPotions', 'skipTickets', 'gold'].includes(resource)) return;
    const region = getCurrentRegionGroup();
    const acctKey = getCurrentAccountLedgerKey();
    const store = readStore('daily_ledger', { accounts: {} });
    const row = getOrCreateTodayLedgerRow(store, acctKey, region);
    row[resource] = (Number(row[resource]) || 0) + amt;
    const saved = writeStore('daily_ledger', store);
    if (!saved && hasStorageBridge()) {
      running.stopping = true;
      throw new Error('每日配额账本写入失败，已安全中止后续消耗操作');
    }
    pushDailyQuota();
  }

  function getTodayDailyUsage() {
    const region = getCurrentRegionGroup();
    const acctKey = getCurrentAccountLedgerKey();
    const store = readStore('daily_ledger', { accounts: {} });
    const row = getOrCreateTodayLedgerRow(store, acctKey, region);
    return {
      date: row.date,
      region,
      accountKey: acctKey,
      apPotions: Number(row.apPotions) || 0,
      bpPotions: Number(row.bpPotions) || 0,
      skipTickets: Number(row.skipTickets) || 0,
      gold: Number(row.gold) || 0,
    };
  }

  function limitDailyResources(payload, limits, useKey, maxKey) {
    if (!(limits.dailyMaxApPotions > 0 || limits.dailyMaxSkipTickets > 0)) return payload;
    if (!getAccountContext(getHelper()).ready) throw new Error('账号尚未就绪，无法确认今日额度');
    if (!hasStorageBridge()) throw new Error('本地账本存储不可用，已中止每日限额操作');
    const used = getTodayDailyUsage();
    if (limits.dailyMaxApPotions > 0) {
      const left = Math.max(0, Math.floor(limits.dailyMaxApPotions) - used.apPotions);
      if (!left) payload[useKey] = false;
      payload[maxKey] = Math.min(payload[maxKey], left);
    }
    if (limits.dailyMaxSkipTickets > 0) {
      const left = Math.max(0, Math.floor(limits.dailyMaxSkipTickets) - used.skipTickets);
      payload.skipTicketBudgetExhausted = !left;
      payload.runMaxSkipTickets = left;
      if (!left) payload.allowSkipTickets = false;
    }
    return payload;
  }

  function recordTaskUsage(result) {
    if (!result) return;
    recordDailyUsage('apPotions', result.apPotionsUsed);
    recordDailyUsage('skipTickets', result.ticketsSpent ?? result.ticketsUsed);
  }

  function pushDailyQuota() {
    postEvent('dailyQuota', getTodayDailyUsage());
  }

  function resetTodayDailyQuota() {
    if (running.active) {
      addLog('warn', '自动化任务运行中，禁止清零今日消耗计数');
      postToast('warn', '任务运行中，请先停止后再清零');
      return;
    }
    const region = getCurrentRegionGroup();
    const acctKey = getCurrentAccountLedgerKey();
    const dateKey = getServerResetDateKey(region);
    const store = readStore('daily_ledger', { accounts: {} });
    if (!store.accounts || typeof store.accounts !== 'object') store.accounts = {};
    const acc = store.accounts[acctKey] || (store.accounts[acctKey] = { days: {} });
    if (!acc.days || typeof acc.days !== 'object') acc.days = {};
    acc.days[dateKey] = { date: dateKey, region, apPotions: 0, bpPotions: 0, skipTickets: 0, gold: 0 };
    acc.pendingOps = {};
    const saved = writeStore('daily_ledger', store);
    if (!saved && hasStorageBridge()) {
      addLog('error', '清零今日消耗限额失败：本地存储写入失败');
      postToast('error', '清零失败：本地存储写入失败');
      return;
    }
    pushDailyQuota();
    addLog('info', '已清零当前账号今日消耗限额计数');
    postToast('success', '今日消耗计数已清零');
  }

  // ---- Auto Reconnect Watchdog & Stats ----
  let autoReconnectEnabled = true;
  const reconnectState = {
    reloads: [], // timestamps within last hour
    totalCount: 0,
    lastReason: '',
    lastAt: 0,
    stalledSince: 0,
  };

  function pushReconnectStatus() {
    const now = Date.now();
    reconnectState.reloads = reconnectState.reloads.filter((t) => now - t < 3600000);
    postEvent('reconnectStatus', {
      enabled: autoReconnectEnabled,
      hourReloads: reconnectState.reloads.length,
      maxPerHour: 5,
      totalCount: reconnectState.totalCount,
      lastReason: reconnectState.lastReason,
      lastAt: reconnectState.lastAt,
    });
  }

  function triggerControlledReconnect(reason) {
    if (!autoReconnectEnabled) return false;
    const now = Date.now();
    reconnectState.reloads = reconnectState.reloads.filter((t) => now - t < 3600000);
    if (reconnectState.reloads.length >= 5) {
      addLog('warn', `1 小时内已自动重连 5 次，暂停自动刷新（原因：${reason}）`);
      pushReconnectStatus();
      return false;
    }
    const b = bridge();
    if (!b || typeof b.reloadGameForReconnect !== 'function') return false;
    const ok = b.reloadGameForReconnect(BRIDGE_NONCE);
    if (ok === false) {
      autoReconnectEnabled = false;
      addLog('warn', `原生重连限流已触发（1 小时内已达上限），暂停自动刷新（原因：${reason}）`);
      pushReconnectStatus();
      return false;
    }
    reconnectState.reloads.push(now);
    reconnectState.totalCount += 1;
    reconnectState.lastReason = String(reason || '连接异常');
    reconnectState.lastAt = now;
    addLog('warn', `检测到异常（${reconnectState.lastReason}），触发智能重连（本小时第 ${reconnectState.reloads.length}/5 次）…`);
    pushReconnectStatus();
    return true;
  }

  // ---- Gacha History Observer & Store ----
  function summarizeGachaHistory(records) {
    const list = Array.isArray(records) ? records : [];
    let totalPulls = 0;
    let ssrCount = 0;
    let srCount = 0;
    const byPool = {};
    for (const r of list) {
      const pulls = Math.max(1, Number(r.count || (Array.isArray(r.items) ? r.items.length : 1)) || 1);
      totalPulls += pulls;
      const items = Array.isArray(r.items) ? r.items : [];
      let rowSsr = 0;
      for (const it of items) {
        const rar = Number(it.rarity || 0);
        if (rar >= 4) { ssrCount += 1; rowSsr += 1; }
        else if (rar === 3) srCount += 1;
      }
      const pName = String(r.gachaName || `卡池 #${r.gachaId || 0}`);
      if (!byPool[pName]) byPool[pName] = { name: pName, pulls: 0, ssr: 0 };
      byPool[pName].pulls += pulls;
      byPool[pName].ssr += rowSsr;
    }
    return {
      totalPulls,
      ssrCount,
      srCount,
      ssrRate: totalPulls > 0 ? Number(((ssrCount / totalPulls) * 100).toFixed(2)) : 0,
      pools: Object.values(byPool).sort((a, b) => b.pulls - a.pulls).slice(0, 20),
      records: list.slice(-150).reverse(),
    };
  }

  function pushGachaHistory() {
    const store = readStore('gacha_history', { records: [] });
    const list = Array.isArray(store.records) ? store.records : [];
    const region = getCurrentRegionGroup();
    const filtered = list.filter((r) => !r.region || r.region === region);
    postEvent('gachaHistory', summarizeGachaHistory(filtered));
  }

  function pumpGachaRecords() {
    const helper = getHelper();
    if (!helper || typeof helper.drainGachaRecords !== 'function') return;
    try {
      const drained = helper.drainGachaRecords();
      if (!Array.isArray(drained) || drained.length === 0) return;
      const region = getCurrentRegionGroup();
      const store = readStore('gacha_history', { records: [] });
      if (!Array.isArray(store.records)) store.records = [];
      const seen = new Set(store.records.map((x) => x.id));
      let added = 0;
      for (const rec of drained) {
        if (!rec || typeof rec !== 'object') continue;
        const id = rec.id || `g_${rec.ts || Date.now()}_${rec.gachaId || 0}_${Math.random().toString(36).slice(2, 7)}`;
        if (seen.has(id)) continue;
        seen.add(id);
        store.records.push(Object.assign({ id, region, ts: Date.now() }, rec));
        added += 1;
      }
      if (added > 0) {
        if (store.records.length > 500) store.records = store.records.slice(-500);
        writeStore('gacha_history', store);
        addLog('info', `已自动收录 ${added} 条抽卡记录`);
        pushGachaHistory();
      }
    } catch {}
  }

  // ---- Dual-Server Snapshot & Comparison for Built-in Wiki ----
  function saveCompactDualSnapshot(wikiRes) {
    if (!wikiRes || !wikiRes.account) return;
    const region = getCurrentRegionGroup();
    const store = readStore('dual_snapshots', { jp: null, tw: null });
    const chars = Array.isArray(wikiRes.characters) ? wikiRes.characters : [];
    const summons = Array.isArray(wikiRes.summons) ? wikiRes.summons : [];
    store[region] = {
      region,
      updatedAt: Date.now(),
      playerName: (wikiRes.account && wikiRes.account.name) || '',
      freeGem: Number((wikiRes.account && wikiRes.account.freeGem) || 0),
      paidGem: Number((wikiRes.account && wikiRes.account.paidGem) || 0),
      characters: chars.map((c) => ({
        id: Number(c.id),
        name: String(c.name || ''),
        rarity: Number(c.rarity || 0),
        attr: Number(c.attrCode || (Number.isFinite(Number(c.attr)) ? Number(c.attr) : 0)),
        attrLabel: String(c.attrLabel || (typeof c.attr === 'string' && !/^\d+$/.test(c.attr) ? c.attr : '')),
        iconPath: String(c.iconPath || ''),
        owned: Boolean(c.owned),
      })),
      summons: summons.map((s) => ({
        id: Number(s.id),
        name: String(s.name || ''),
        rarity: Number(s.rarity || 0),
        attr: Number(s.attrCode || (Number.isFinite(Number(s.attr)) ? Number(s.attr) : 0)),
        attrLabel: String(s.attrLabel || (typeof s.attr === 'string' && !/^\d+$/.test(s.attr) ? s.attr : '')),
        iconPath: String(s.iconPath || ''),
        owned: Boolean(s.owned),
      })),
    };
    writeStore('dual_snapshots', store);
  }

  function buildDualComparisonPayload() {
    const store = readStore('dual_snapshots', { jp: null, tw: null });
    const jp = store.jp;
    const tw = store.tw;
    const dict = loadOfficialExactDict();
    const tr = (name) => dict[name] || name;
    if (!jp && !tw) {
      return { ready: false, hasJp: false, hasTw: false, message: '请先在台服和日服分别打开一次百科刷新数据，即可自动生成双服未来视与持有对照' };
    }
    const jpChars = (jp && jp.characters) || [];
    const twChars = (tw && tw.characters) || [];
    const jpSummons = (jp && jp.summons) || [];
    const twSummons = (tw && tw.summons) || [];
    const twCharIds = new Set(twChars.map((x) => x.id));
    const twSummonIds = new Set(twSummons.map((x) => x.id));
    const twCharById = new Map(twChars.map((x) => [x.id, x]));
    const twSummonById = new Map(twSummons.map((x) => [x.id, x]));

    const futureChars = jp && tw
      ? jpChars.filter((c) => !twCharIds.has(c.id) && c.rarity >= 4).map((c) => ({ ...c, kind: 'character', cnName: tr(c.name) })).sort((a, b) => b.id - a.id)
      : [];
    const futureSummons = jp && tw
      ? jpSummons.filter((s) => !twSummonIds.has(s.id) && s.rarity >= 4).map((s) => ({ ...s, kind: 'summon', cnName: tr(s.name) })).sort((a, b) => b.id - a.id)
      : [];
    const boxDiff = [];
    if (jp && tw) {
      for (const jc of jpChars) {
        const tc = twCharById.get(jc.id);
        if (tc && (jc.owned || tc.owned)) {
          boxDiff.push({ id: jc.id, kind: 'character', name: tc.name || tr(jc.name), rarity: tc.rarity || jc.rarity, attrLabel: tc.attrLabel || jc.attrLabel, iconPath: tc.iconPath || jc.iconPath || '', jpOwned: jc.owned, twOwned: tc.owned });
        }
      }
      for (const js of jpSummons) {
        const ts = twSummonById.get(js.id);
        if (ts && (js.owned || ts.owned)) {
          boxDiff.push({ id: js.id, kind: 'summon', name: ts.name || tr(js.name), rarity: ts.rarity || js.rarity, attrLabel: ts.attrLabel || js.attrLabel, iconPath: ts.iconPath || js.iconPath || '', jpOwned: js.owned, twOwned: ts.owned });
        }
      }
    }
    return {
      ready: Boolean(jp && tw),
      hasJp: Boolean(jp),
      hasTw: Boolean(tw),
      jpUpdatedAt: jp ? jp.updatedAt : 0,
      twUpdatedAt: tw ? tw.updatedAt : 0,
      jpCount: { chars: jpChars.length, summons: jpSummons.length },
      twCount: { chars: twChars.length, summons: twSummons.length },
      futureUnits: [...futureChars, ...futureSummons].slice(0, 200),
      boxDiff: boxDiff.sort((a, b) => (b.rarity - a.rarity) || (b.id - a.id)).slice(0, 300),
    };
  }

  // Fit Cocos canvas cleanly to mobile portrait WebView
  function applyInnerPureCanvas() {
    try {
      let vpW = window.innerWidth || 375;
      let vpH = window.innerHeight || 667;
      const b = bridge();
      if (b && typeof b.getViewportMetrics === 'function') {
        try {
          const m = JSON.parse(b.getViewportMetrics(BRIDGE_NONCE));
          if (m && m.w >= 200 && m.h >= 300) {
            vpW = m.w;
            vpH = m.h;
          }
        } catch {}
      }

      const id = 'cs-android-pure-inner';
      let style = document.getElementById(id);
      if (!style) {
        style = document.createElement('style');
        style.id = id;
        (document.head || document.documentElement).appendChild(style);
      }
      style.textContent = `
        html, body {
          position: fixed !important; top: 0 !important; left: 0 !important;
          right: 0 !important; bottom: 0 !important;
          margin: 0 !important; padding: 0 !important; overflow: hidden !important;
          overscroll-behavior: none !important; touch-action: none !important;
          scrollbar-width: none !important; background: #070b0f !important;
          width: ${vpW}px !important; height: ${vpH}px !important;
        }
        body {
          display: flex !important; align-items: center !important; justify-content: center !important;
        }
        html::-webkit-scrollbar, body::-webkit-scrollbar {
          display: none !important; width: 0 !important; height: 0 !important;
        }
        #Background, #NewsFooter, #copyright, .bannerimg, section + section {
          display: none !important;
        }
        #w, #page, #main {
          position: fixed !important; top: 0 !important; left: 0 !important;
          margin: 0 !important; padding: 0 !important; overflow: hidden !important;
          touch-action: none !important;
          width: ${vpW}px !important; height: ${vpH}px !important;
          display: flex !important; align-items: center !important; justify-content: center !important;
        }
        .GG_header {
          position: fixed !important; top: 0 !important; left: 0 !important;
          width: ${vpW}px !important; height: ${vpH}px !important;
          margin: 0 !important; padding: 0 !important; overflow: hidden !important;
          display: flex !important; align-items: center !important; justify-content: center !important;
          background: #070b0f !important; touch-action: none !important;
        }
        #GameDiv, #Cocos2dGameContainer {
          position: relative !important; top: auto !important; left: auto !important;
          right: auto !important; bottom: auto !important;
          margin: 0 auto !important; flex-shrink: 0 !important;
        }
      `;
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }

      if (window.cc && cc.view && cc.game && cc.game.frame && typeof cc.view.setFrameSize === 'function') {
        let ratio = 9 / 16;
        if (typeof cc.view.getDesignResolutionSize === 'function') {
          const d = cc.view.getDesignResolutionSize();
          if (d && d.width > 0 && d.height > 0) ratio = d.width / d.height;
        }
        let targetW = vpW;
        let targetH = Math.round(targetW / ratio);
        if (targetH > vpH) {
          targetH = vpH;
          targetW = Math.round(targetH * ratio);
        }
        const cur = cc.view.getFrameSize ? cc.view.getFrameSize() : null;
        if (!cur || Math.abs(cur.width - targetW) > 2 || Math.abs(cur.height - targetH) > 2) {
          cc.view.setFrameSize(targetW, targetH);
        }
        const frameEl = cc.game.frame || document.getElementById('GameDiv') || document.getElementById('Cocos2dGameContainer');
        if (frameEl && frameEl.style) {
          frameEl.style.marginLeft = 'auto';
          frameEl.style.marginRight = 'auto';
          frameEl.style.left = '0px';
        }
      }
    } catch {}
  }

  async function waitForActiveBattle(stageName, exitRoot, battleOptions) {
    const helper = getHelper();
    const startedAt = Date.now();
    const maxBattleMs = 12 * 60 * 1000;
    const maxLoadingStuckMs = 65 * 1000;
    let loadingStuckSince = 0;
    let incompleteSince = null;
    let settlingSince = null;
    let lastSettlementStep = -1, lastSettlementAt = 0;
    let lastReportTurn = 0;
    let lastPollErrAt = 0;
    let lastNetRetryCount = 0;

    await interruptibleSleep(1600);

    while (Date.now() - startedAt < maxBattleMs) {
      if (running.stopping) {
        return { outcome: 'stopped' };
      }
      let poll = null;
      try {
        poll = await helper.pollActiveBattle({ exitRoot, ...(battleOptions || {}) });
      } catch (err) {
        if (Date.now() - lastPollErrAt > 15000) {
          lastPollErrAt = Date.now();
          addLog('warn', `战斗轮询异常（将自动重试）：${err && err.message ? err.message : err}`);
        }
        await interruptibleSleep(1000);
        continue;
      }

      if (!poll) {
        await interruptibleSleep(1000);
        continue;
      }

      if (poll.sceneRetried) {
        addLog('warn', '原战斗未加载，已尝试重建一次画面，没有再次出击' +
          (poll.diag?.lastErr ? ' · ' + poll.diag.lastErr + (poll.diag.site ? ' @' + poll.diag.site : '') : ''));
      }
      if (poll.state === 'retrying_network') {
        loadingStuckSince = 0;
        const rc = Number(poll.retryCount) || 1;
        const mr = Number(poll.maxRetries) || 3;
        running.progressText = `${stageName} · 网络波动，自动重试 (${rc}/${mr})…`;
        pushRunning();
        if (rc !== lastNetRetryCount) {
          lastNetRetryCount = rc;
          addLog('warn', `检测到短暂网络波动，已自动点击重试（${rc}/${mr}）…`);
        }
        await interruptibleSleep(1250);
        continue;
      }
      if (poll.state === 'fatal_title' || poll.state === 'desync_title' || poll.state === 'disconnected') {
        return { outcome: 'fatal_title', reason: poll.reason || '游戏连接中断或已返回标题画面' };
      }
      if (poll.state === 'unconfirmed_result') {
        incompleteSince ??= Date.now();
        if (battleOptions?.verifyRepeatStage && Date.now() - incompleteSince < 5000) {
          await interruptibleSleep(500);
          continue;
        }
        return { outcome: 'unconfirmed_result', reason: poll.reason || '战斗结算状态无法确认' };
      }
      if (poll.state === 'win') return { outcome: 'win', stageId: poll.stageId };
      if (poll.state === 'lose') return { outcome: 'lose' };
      if (poll.state === 'suspended_wipe') return { outcome: 'suspended_wipe', turn: poll.turn };
      if (poll.state === 'suspended_turn') {
        return { outcome: 'suspended_turn', turn: poll.turn, damage: poll.damage };
      }
      if (poll.state === 'not_in_battle' && Date.now() - startedAt > 6000) {
        return { outcome: 'not_in_battle' };
      }
      if (poll.state === 'loading_battle' || poll.state === 'loading' || poll.state === 'transitioning') {
        if (!loadingStuckSince) loadingStuckSince = Date.now();
        if (Date.now() - loadingStuckSince >= maxLoadingStuckMs) {
          return {
            outcome: 'stuck',
            reason: '战斗加载超过 ' + maxLoadingStuckMs / 1000 + ' 秒，已停止（' + poll.state +
              (poll.diag?.lastErr ? ' · ' + poll.diag.lastErr + (poll.diag.site ? ' @' + poll.diag.site : '') : '') +
              (poll.diag?.session ? '），请刷新并继续或结算原战斗，勿重复出击' : '）'),
          };
        }
      } else {
        loadingStuckSince = 0;
      }
      if (poll.state === 'settling') {
        settlingSince ??= Date.now();
        if (!lastSettlementAt) lastSettlementAt = settlingSince;
        const step = Number(poll.progress) || 0;
        if (step > lastSettlementStep) {
          lastSettlementStep = step;
          lastSettlementAt = Date.now();
        }
        if (Date.now() - lastSettlementAt >= 45000 || Date.now() - settlingSince >= 90000) {
          return { outcome: 'stuck', reason: '结算超时，' + (poll.phase || '未确认战果') + '，请核对原战斗' };
        }
        running.progressText = `${stageName} · 结算退出中…`;
        pushRunning();
      }

      if (poll.state === 'fighting') {
        settlingSince = null;
        lastSettlementStep = -1;
        const hpStr =
          poll.bossHpPct !== null && poll.bossHpPct !== undefined
            ? ` · 敌方HP ${poll.bossHpPct}%`
            : '';
        running.progressText = `${stageName} · Wave ${poll.wave} / Turn ${poll.turn}${hpStr}`;
        pushRunning();
        if (poll.turn && poll.turn !== lastReportTurn && poll.turn % 4 === 0) {
          lastReportTurn = poll.turn;
          addLog('info', `战斗进行中：${stageName}（Turn ${poll.turn}${hpStr}）`);
        }
      }

      await interruptibleSleep(1250);
    }

    throw new Error(`战斗「${stageName}」超过 12 分钟仍未结束，已安全停止`);
  }

  async function executeDaily(cfg) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏标题/主页后再试');
      return;
    }

    const enabledTasks = (cfg && cfg.tasks) || {};
    const opts = (cfg && cfg.options) || {};
    const taskKeys = DAILY_SEQUENCE.filter((k) =>
      k !== 'equipSale' && (DEFAULT_OFF_TASKS.has(k) ? enabledTasks[k] === true : enabledTasks[k] !== false)
    );

    if (taskKeys.length === 0) {
      addLog('warn', '请至少勾选一项日常任务（狗粮清理请使用单项 ▶ 并先预览）');
      return;
    }

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'daily';
    running.currentTask = null;
    running.progressText = '正在检查游戏主场景状态…';
    running.taskStatuses = {};
    for (const k of taskKeys) running.taskStatuses[k] = 'pending';
    pushRunning();

    let opLock = null;
    let keepPendingLock = false;
    let lockReason = '';

    try {
      addLog('info', '正在检查游戏主场景状态…');
      const enterRes = await helper.ensureInGame({ requireInGame: true });
      if (enterRes && enterRes.entered) {
        addLog('success', '已自动从标题画面进入游戏主页');
      }

      const acct = assertExpectedAccount(helper, opts.expectedAccountKey, '一键日常');
      const pinnedAccountKey = String(opts.expectedAccountKey || '').trim() || acct.expectedAccountKey;
      const hasQuotaCap = (Number(opts.dailyMaxApPotions) || 0) > 0 || (Number(opts.dailyMaxSkipTickets) || 0) > 0;
      opLock = acquirePendingOpLock('daily', hasQuotaCap);

      let remainingRunApPotions = opts.dailyUseApPotion
        ? Math.max(0, Math.min(999, opts.maxApPotions !== undefined ? Number(opts.maxApPotions) || 0 : 5))
        : 0;

      let doneCount = 0;
      let skippedCount = 0;
      let failedCount = 0;
      let consecutiveFailures = 0;

      for (const key of taskKeys) {
        if (running.stopping) {
          addLog('warn', '已按请求停止后续日常任务');
          break;
        }
        assertExpectedAccount(helper, pinnedAccountKey, `日常·${TASK_META[key] || key}`);
        const title = TASK_META[key] || key;
        running.currentTask = key;
        running.progressText = `正在执行：${title}`;
        running.taskStatuses[key] = 'running';
        pushRunning();
        addLog('info', `开始执行：${title}…`);

        try {
          const gemBefore = captureGemSnapshot(helper);
          const taskOpts = {
            ...opts,
            dailyUseApPotion: Boolean(opts.dailyUseApPotion) && remainingRunApPotions > 0,
            maxApPotions: remainingRunApPotions,
          };
          const payload = limitDailyResources(
            buildDailyTaskPayload(taskOpts, pinnedAccountKey),
            opts,
            'dailyUseApPotion',
            'maxApPotions'
          );
          const result = await helper.runTask(key, payload);
          const usedAp = Math.max(0, Number(result && result.apPotionsUsed) || 0);
          remainingRunApPotions = Math.max(0, remainingRunApPotions - usedAp);
          recordTaskUsage(result);
          if (checkGemCircuitBreaker(helper, gemBefore, `日常·${title}`)) {
            failedCount++;
            running.taskStatuses[key] = 'failed';
            break;
          }
          if (result && (result.status === 'unconfirmed' || result.submittedUnknown === true)) {
            failedCount++;
            consecutiveFailures++;
            running.taskStatuses[key] = 'failed';
            keepPendingLock = true;
            lockReason = result.summary || `${title}回执未确认`;
            const warnMsg = `${title}：${result.summary || '操作回执未确认，已安全中止后续日常任务'}`;
            addLog('warn', warnMsg);
            postToast('warn', warnMsg);
            running.stopping = true;
            break;
          } else if (result && result.status === 'done') {
            doneCount++;
            consecutiveFailures = 0;
            running.taskStatuses[key] = 'done';
            addLog('success', `${title}：${result.summary}`);
            if (result.details) addLog('info', `└ 明细：${result.details}`);
          } else if (result && result.status === 'stopped') {
            skippedCount++;
            running.taskStatuses[key] = 'skipped';
            addLog('warn', `${title}：${result.summary || '已停止'}`);
            running.stopping = true;
            break;
          } else {
            skippedCount++;
            consecutiveFailures = 0;
            running.taskStatuses[key] = 'skipped';
            addLog('skip', `${title}：${(result && result.summary) || '无需执行'}`);
          }
        } catch (err) {
          failedCount++;
          consecutiveFailures++;
          running.taskStatuses[key] = 'failed';
          const errMsg = err && err.message ? err.message : String(err);
          addLog('error', `${title}失败：${errMsg}`);
          if (/账号身份|fatal|title|disconnected|unconfirmed|timeout|超时|断线|熔断|未就绪|锁定|写入失败/i.test(errMsg)) {
            postToast('error', `${title}异常中止：${errMsg}`);
            running.stopping = true;
            break;
          }
          if (consecutiveFailures >= 3) {
            const abortMsg = `日常连续失败已达 ${consecutiveFailures} 项，已自动中止后续任务`;
            addLog('error', abortMsg);
            postToast('error', abortMsg);
            running.stopping = true;
            break;
          }
        }

        pushSnapshot();
        pushRunning();
        await humanizedSleep(500, 1400);
      }

      if (!running.stopping) {
        if (failedCount > 0 && failedCount === taskKeys.length) {
          const errMsg = `一键日常执行结束：全部 ${failedCount} 项任务均失败，请检查日志或重新连接游戏。`;
          addLog('error', errMsg);
          postToast('error', errMsg);
        } else if (failedCount > 0) {
          addLog('warn', `一键日常执行结束：成功 ${doneCount} 项，跳过 ${skippedCount} 项，失败 ${failedCount} 项`);
        } else {
          addLog('success', '一键日常流水线全部执行完毕！');
        }
      }
    } catch (err) {
      addLog('error', err && err.message ? err.message : String(err));
    } finally {
      releasePendingOpLock(opLock, keepPendingLock, lockReason);
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeSingleDailyTask(taskKey, cfg) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏标题/主页后再试');
      return;
    }
    if (!TASK_META[taskKey]) {
      addLog('warn', `未知日常任务：${taskKey}`);
      return;
    }

    const title = TASK_META[taskKey];
    const opts = (cfg && cfg.options) || {};
    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'daily';
    running.currentTask = taskKey;
    running.progressText = `正在单项执行：${title}…`;
    running.taskStatuses = { [taskKey]: 'running' };
    pushRunning();

    let opLock = null;
    let keepPendingLock = false;
    let lockReason = '';

    try {
      await helper.ensureInGame({ requireInGame: true });
      const requestedAccountKey = String(opts.expectedAccountKey || '').trim();
      const acct = assertExpectedAccount(helper, requestedAccountKey, `单项日常·${title}`);
      const boundAccountKey = requestedAccountKey || acct.expectedAccountKey;
      if (taskKey === 'equipSale') {
        if (!requestedAccountKey || !Array.isArray(opts.expectedCds) || opts.requireExpectedCds !== true) {
          throw new Error('狗粮武器清理缺少预览清单（expectedCds）或账号确认，请先点击「预览狗粮」后再确认清理');
        }
      }
      const hasQuotaCap = (Number(opts.dailyMaxApPotions) || 0) > 0 || (Number(opts.dailyMaxSkipTickets) || 0) > 0;
      opLock = acquirePendingOpLock(`daily:${taskKey}`, hasQuotaCap);
      const gemBefore = captureGemSnapshot(helper);
      addLog('info', `单项执行：${title}…`);
      const payload = limitDailyResources(buildDailyTaskPayload(opts, boundAccountKey), opts, 'dailyUseApPotion', 'maxApPotions');
      const result = await helper.runTask(taskKey, payload);
      recordTaskUsage(result);
      if (checkGemCircuitBreaker(helper, gemBefore, `单项日常·${title}`)) {
        running.taskStatuses[taskKey] = 'failed';
        return;
      }
      if (result && (result.status === 'unconfirmed' || result.submittedUnknown === true)) {
        keepPendingLock = true;
        lockReason = result.summary || `${title}回执未确认`;
        running.taskStatuses[taskKey] = 'failed';
        const msg = `${title}：${result.summary || '回执未确认'}`;
        addLog('warn', msg);
        postToast('warn', msg);
      } else if (result && result.status === 'done') {
        running.taskStatuses[taskKey] = 'done';
        addLog('success', `${title}：${result.summary}`);
        if (result.details) addLog('info', `└ 明细：${result.details}`);
        postToast('success', `${title}：${result.summary}`);
      } else if (result && result.status === 'stopped') {
        running.taskStatuses[taskKey] = 'skipped';
        const msg = `${title}：${result.summary || '已停止'}`;
        addLog('warn', msg);
        postToast('warn', msg);
      } else {
        running.taskStatuses[taskKey] = 'skipped';
        const msg = `${title}：${(result && result.summary) || '无需执行'}`;
        addLog('skip', msg);
        postToast('warn', msg);
      }
    } catch (err) {
      running.taskStatuses[taskKey] = 'failed';
      const msg = `${title}失败：${err && err.message ? err.message : err}`;
      addLog('error', msg);
      postToast('error', msg);
    } finally {
      releasePendingOpLock(opLock, keepPendingLock, lockReason);
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeRaid(cfg) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏标题/主页后再试');
      return;
    }

    const rawOpts = (cfg && cfg.options) || {};
    const raidMaxEntryCount = Math.max(
      0,
      Number(rawOpts.raidMaxEntryCount !== undefined ? rawOpts.raidMaxEntryCount : rawOpts.raidMaxMembers) || 0
    );
    const raidMinBossHpPct = Math.max(
      0,
      Math.min(100, Number(rawOpts.raidMinBossHpPct !== undefined ? rawOpts.raidMinBossHpPct : rawOpts.raidMinHpPct) || 0)
    );
    const opts = {
      raidCategory: rawOpts.raidCategory || 'auto',
      raidMode: rawOpts.raidMode || 'rescue',
      raidMaxBattles: Math.max(1, Math.min(500, Number(rawOpts.raidMaxBattles) || 20)),
      raidDifficulties:
        Array.isArray(rawOpts.raidDifficulties) && rawOpts.raidDifficulties.length > 0
          ? rawOpts.raidDifficulties.map(Number)
          : [20, 30, 40, 41, 50, 60],
      raidRescueSource: rawOpts.raidRescueSource || 'all',
      raidMaxEntryCount,
      raidMinBossHpPct,
      raidFollowGameBossFilter: rawOpts.raidFollowGameBossFilter !== false,
      raidHostAttr: Number(rawOpts.raidHostAttr) || 0,
      raidFriendAttr: Math.max(0, Math.min(6, Number(rawOpts.raidFriendAttr) || 0)),
      raidBossDecks: rawOpts.raidBossDecks && typeof rawOpts.raidBossDecks === 'object' ? { ...rawOpts.raidBossDecks } : {},
      raidAutoRescue: rawOpts.raidAutoRescue !== false,
      raidRescueScope: 'all',
      raidSwitchTurn: Number(rawOpts.raidSwitchTurn) || 0,
      raidDeckStrategy: rawOpts.raidDeckStrategy || 'last',
      raidDeckId: Number(rawOpts.raidDeckId) || 0,
      raidUseBpPotion: rawOpts.raidUseBpPotion !== false,
      raidBpLimitedOnly: rawOpts.raidBpLimitedOnly !== false,
      raidMaxBpPotions: Math.max(1, Math.min(999, Number(rawOpts.raidMaxBpPotions) || 10)),
      raidUseApPotion: rawOpts.raidUseApPotion !== false,
      raidApLimitedOnly: rawOpts.raidApLimitedOnly !== false,
      raidMaxApPotions: Math.max(1, Math.min(999, Number(rawOpts.raidMaxApPotions) || 5)),
      raidMaxDurationMin: Math.max(0, Math.min(720, Number(rawOpts.raidMaxDurationMin) || 0)),
      raidMaxConsecutiveLosses: Math.max(0, Math.min(50, Number(rawOpts.raidMaxConsecutiveLosses) || 0)),
    };

    const maxBattles = opts.raidMaxBattles;
    const catLabel =
      opts.raidCategory === 'regular'
        ? '常驻 RAID'
        : opts.raidCategory === 'event'
          ? '活动 RAID'
          : '智能 RAID';
    const modeLabel =
      opts.raidMode === 'host'
        ? '自动自发'
        : opts.raidMode === 'both'
          ? '先自发后抢车'
          : '自动抢救援车';

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'raid';
    running.currentTask = 'raid';
    running.progressText = `准备启动 ${catLabel} · ${modeLabel}…`;
    running.taskStatuses = {};
    pushRunning();

    const budgetState = { bpPotionsUsed: 0, apPotionsUsed: 0 };
    const startedAt = Date.now();
    let battlesDone = 0;
    let battlesAttempted = 0;
    let resultsClaimed = 0;
    let mvpCount = 0;
    let semiMvpCount = 0;
    let consecutiveLosses = 0;
    let emptyWaitStreak = 0;
    let retryClaimStreak = 0;
    let loggedFallbackTip = false;
    let lockedRaidCategory = opts.raidCategory === 'event' || opts.raidCategory === 'regular' ? opts.raidCategory : null;
    let lastBattleCategory = lockedRaidCategory || opts.raidCategory;

    const pushRaidReport = () => {
      postEvent('raidReport', {
        battlesDone,
        resultsClaimed,
        mvpCount,
        semiMvpCount,
        bpPotionsUsed: budgetState.bpPotionsUsed,
        apPotionsUsed: budgetState.apPotionsUsed,
        elapsedMin: Math.floor((Date.now() - startedAt) / 60000),
      });
    };

    let opLock = null;
    let keepPendingLock = false;
    let lockReason = '';

    try {
      const enterRes = await helper.ensureInGame({ requireInGame: true });
      if (enterRes && enterRes.entered) {
        addLog('success', '已自动从标题画面进入游戏主页');
      }

      const raidAcct = assertExpectedAccount(helper, rawOpts.expectedAccountKey, 'RAID 挂机');
      const raidAccount = String(rawOpts.expectedAccountKey || '').trim() || raidAcct.expectedAccountKey;
      if (!raidAccount) {
        throw new Error('账号尚未就绪，无法启动 RAID 挂机');
      }
      const dailyApCap = Math.max(0, Number(rawOpts.dailyMaxApPotions) || 0);
      const dailyBpCap = Math.max(0, Number(rawOpts.dailyMaxBpPotions) || 0);
      if ((dailyApCap > 0 || dailyBpCap > 0) && !hasStorageBridge()) {
        throw new Error('本地账本存储不可用，无法确认今日药水额度');
      }
      opLock = acquirePendingOpLock('raid', dailyApCap > 0 || dailyBpCap > 0);

      const perRunUseAp = rawOpts.raidUseApPotion !== false;
      const perRunUseBp = rawOpts.raidUseBpPotion !== false;
      const perRunApCap = perRunUseAp ? opts.raidMaxApPotions : 0;
      const perRunBpCap = perRunUseBp ? opts.raidMaxBpPotions : 0;

      const refreshRaidPotionCaps = () => {
        const usage = getTodayDailyUsage();
        const remRunAp = Math.max(0, perRunApCap - budgetState.apPotionsUsed);
        const remRunBp = Math.max(0, perRunBpCap - budgetState.bpPotionsUsed);
        let effAp = remRunAp;
        let useAp = perRunUseAp && remRunAp > 0;
        if (dailyApCap > 0) {
          const remDailyAp = Math.max(0, dailyApCap - usage.apPotions);
          effAp = Math.min(effAp, remDailyAp);
          if (remDailyAp <= 0) useAp = false;
        }
        opts.raidUseApPotion = useAp;
        opts.raidMaxApPotions = effAp;

        let effBp = remRunBp;
        let useBp = perRunUseBp && remRunBp > 0;
        if (dailyBpCap > 0) {
          const remDailyBp = Math.max(0, dailyBpCap - usage.bpPotions);
          effBp = Math.min(effBp, remDailyBp);
          if (remDailyBp <= 0) useBp = false;
        }
        opts.raidUseBpPotion = useBp;
        opts.raidMaxBpPotions = effBp;
        return usage;
      };

      const initUsage = refreshRaidPotionCaps();
      if (dailyApCap > 0 && !opts.raidUseApPotion) {
        addLog('warn', `今日 AP 药水已达每日限额（${initUsage.apPotions}/${dailyApCap}），已自动禁用 AP 补药`);
      }
      if (dailyBpCap > 0 && !opts.raidUseBpPotion) {
        addLog('warn', `今日 BP 药水已达每日限额（${initUsage.bpPotions}/${dailyBpCap}），已自动禁用 BP 补药`);
      }

      addLog('info', `开始 ${catLabel} 挂机（模式：${modeLabel}，上限 ${maxBattles} 场）…`);
      pushRaidReport();
      let gemSnap = captureGemSnapshot(helper);

      while (battlesDone < maxBattles && battlesAttempted < maxBattles) {
        if (running.stopping) {
          addLog('warn', `已按请求停止 RAID 挂机（已参战 ${battlesDone} 场，领取结算 ${resultsClaimed} 场）`);
          break;
        }
        if (opts.raidMaxDurationMin > 0 && Date.now() - startedAt >= opts.raidMaxDurationMin * 60000) {
          addLog('warn', `已达到最长挂机时长上限（${opts.raidMaxDurationMin} 分钟），自动停止 RAID 挂机`);
          break;
        }
        if (opts.raidMaxConsecutiveLosses > 0 && consecutiveLosses >= opts.raidMaxConsecutiveLosses) {
          addLog('warn', `连续失败/全灭已达 ${consecutiveLosses} 场上限，自动停止 RAID 挂机`);
          break;
        }

        running.progressText = `正在扫描 ${catLabel} (${battlesDone}/${maxBattles})…`;
        pushRunning();

        assertExpectedAccount(helper, raidAccount, 'RAID 挂机');
        refreshRaidPotionCaps();
        if (lockedRaidCategory) opts.raidCategory = lockedRaidCategory;

        const step = await helper.raidNextStep({ ...opts, expectedAccountKey: raidAccount }, budgetState);
        if (!step) break;

        if (!lockedRaidCategory) {
          if (step.resolvedCategory === 'event' || step.resolvedCategory === 'regular') {
            lockedRaidCategory = step.resolvedCategory;
          } else if (step.raidCategory === 'event' || step.raidCategory === 'regular') {
            lockedRaidCategory = step.raidCategory;
          } else if ((step.action === 'battle_started' || step.action === 'claimed_results') && typeof step.isEventRaid === 'boolean') {
            lockedRaidCategory = step.isEventRaid ? 'event' : 'regular';
          }
          if (lockedRaidCategory) {
            opts.raidCategory = lockedRaidCategory;
            lastBattleCategory = lockedRaidCategory;
          }
        }

        // Always account for any potions consumed during this step (even if join/host failed)
        if ((step.bpPotionsUsed || 0) > 0 || (step.apPotionsUsed || 0) > 0) {
          budgetState.bpPotionsUsed += step.bpPotionsUsed || 0;
          budgetState.apPotionsUsed += step.apPotionsUsed || 0;
          if ((step.bpPotionsUsed || 0) > 0) recordDailyUsage('bpPotions', step.bpPotionsUsed);
          if ((step.apPotionsUsed || 0) > 0) recordDailyUsage('apPotions', step.apPotionsUsed);
          if (step.potionItems && step.potionItems.length > 0) {
            addLog('info', `自动补充药水：${step.potionItems.join('、')}`);
          }
        }

        if (checkGemCircuitBreaker(helper, gemSnap, `RAID 步骤（${step.action || 'step'}）`)) {
          running.stopping = true;
          return;
        }
        gemSnap = captureGemSnapshot(helper) || gemSnap;

        if (step.fallbackTip && !loggedFallbackTip) {
          loggedFallbackTip = true;
          addLog('info', step.fallbackTip);
        }

        if (step.action === 'unconfirmed' || step.submittedUnknown === true) {
          keepPendingLock = true;
          lockReason = step.summary || 'RAID 步骤回执未确认';
          const warnMsg = step.summary || 'RAID 操作回执未确认，已安全中止挂机，请在游戏内核对';
          addLog('warn', warnMsg);
          postToast('warn', warnMsg);
          running.stopping = true;
          return;
        }

        if (step.action !== 'retry_claim') {
          retryClaimStreak = 0;
        }

        if (step.action === 'stopped') {
          addLog('warn', step.summary || `已按请求停止 RAID 挂机（已参战 ${battlesDone} 场，领取结算 ${resultsClaimed} 场）`);
          break;
        }

        if (step.action === 'disconnected') {
          const reason = step.summary || '检测到游戏断线或已退回标题画面，已安全停止 RAID 挂机';
          addLog('error', `RAID 异常中止：${reason}`);
          postToast('error', reason);
          if (autoReconnectEnabled) {
            triggerControlledReconnect(reason);
          }
          break;
        }

        if (step.action === 'blocked') {
          addLog('warn', step.summary || 'RAID 条件不满足，已停止挂机');
          break;
        }

        if (step.action === 'claimed_results') {
          resultsClaimed += step.claimedCount || 0;
          mvpCount += step.mvpCount || 0;
          semiMvpCount += step.semiMvpCount || 0;
          addLog('success', `领取结算：${step.summary}`);
          pushRaidReport();
          pushSnapshot();
          await humanizedSleep(500, 1200);
          continue;
        }

        if (step.action === 'retry_claim') {
          retryClaimStreak++;
          if (retryClaimStreak > 4) {
            const msg = 'RAID 领取结算连续重试超过 4 次，已安全中止';
            addLog('warn', msg);
            postToast('warn', msg);
            running.stopping = true;
            return;
          }
          await interruptibleSleep(350);
          continue;
        }

        if (step.action === 'waiting_rescue') {
          emptyWaitStreak++;
          if (emptyWaitStreak === 1 || emptyWaitStreak % 4 === 0) {
            addLog('info', step.summary);
          }
          running.progressText = `等待新救援房间（第 ${emptyWaitStreak} 次刷新）…`;
          pushRunning();
          await interruptibleSleep(3500);
          continue;
        }

        if (step.action === 'battle_started') {
          emptyWaitStreak = 0;
          if (!lockedRaidCategory && typeof step.isEventRaid === 'boolean') {
            lockedRaidCategory = step.isEventRaid ? 'event' : 'regular';
            opts.raidCategory = lockedRaidCategory;
          }
          lastBattleCategory = lockedRaidCategory || (step.isEventRaid ? 'event' : 'regular');

          if (step.lateAccepted || running.stopping) {
            addLog('warn', step.summary || `已按请求停止 RAID 挂机（场次「${step.stageName || '当前战斗'}」已开战，请在游戏内接管或结算）`);
            break;
          }

          addLog(
            'info',
            `[${battlesAttempted + 1}/${maxBattles}] 进入「${step.stageName}」${step.deckNote ? `（${step.deckNote}）` : ''}`
          );

          const battleOutcome = await waitForActiveBattle(step.stageName, 'RAID', {
            isEventRaid: Boolean(step.isEventRaid),
            raidAutoRescue: opts.raidAutoRescue !== false,
            raidRescueScope: 'all',
            raidSwitchTurn: opts.raidSwitchTurn,
          });

          pushSnapshot();
          if (checkGemCircuitBreaker(helper, gemSnap, `RAID「${step.stageName}」`)) {
            running.stopping = true;
            return;
          }
          gemSnap = captureGemSnapshot(helper) || gemSnap;

          const outcome = battleOutcome && battleOutcome.outcome;
          if (
            outcome === 'fatal_title' ||
            outcome === 'stopped' ||
            outcome === 'stuck' ||
            outcome === 'unconfirmed_result' ||
            outcome === 'not_in_battle'
          ) {
            if (outcome === 'fatal_title') {
              const reason = battleOutcome.reason || '游戏已返回标题画面';
              addLog('error', `RAID 异常中止：${reason}`);
              postToast('error', reason);
            } else if (outcome === 'stuck') {
              const reason = battleOutcome.reason || `「${step.stageName}」战斗加载或结算卡死，已安全停止`;
              addLog('error', `RAID 异常中止：${reason}`);
              postToast('error', reason);
            } else if (outcome === 'unconfirmed_result') {
              keepPendingLock = true;
              lockReason = battleOutcome.reason || `「${step.stageName}」结算状态未确认`;
              const reason = battleOutcome.reason || `「${step.stageName}」战斗结算状态无法确认，已安全停止`;
              addLog('warn', reason);
              postToast('warn', reason);
            } else if (outcome === 'not_in_battle') {
              addLog('warn', `「${step.stageName}」战斗状态异常退出（可能断线或已结束），已安全停止`);
            } else {
              addLog('warn', `已按请求停止 RAID 挂机（当前场次「${step.stageName}」将继续在游戏内自动运行）`);
            }
            running.stopping = true;
            return;
          }

          if (outcome === 'win' || outcome === 'ended') {
            battlesDone++;
            battlesAttempted++;
            consecutiveLosses = 0;
            addLog('success', `讨伐完成：「${step.stageName}」（${battlesDone}/${maxBattles}）`);
          } else if (outcome === 'suspended_wipe') {
            battlesAttempted++;
            consecutiveLosses++;
            addLog('warn', `「${step.stageName}」队伍全灭，已自动求援并切下一车`);
          } else if (outcome === 'suspended_turn') {
            battlesAttempted++;
            consecutiveLosses = 0;
            addLog(
              'success',
              `「${step.stageName}」已打满 ${opts.raidSwitchTurn} 回合（伤害 ${(battleOutcome.damage || 0).toLocaleString()}），切下一车`
            );
          } else if (outcome === 'lose') {
            battlesAttempted++;
            consecutiveLosses++;
            addLog('warn', `「${step.stageName}」讨伐超时或失败`);
          } else {
            addLog('warn', `「${step.stageName}」返回未知战斗结果（${outcome || 'empty'}），已安全中止`);
            running.stopping = true;
            return;
          }
          pushRaidReport();

          await humanizedSleep(600, 1400);
          continue;
        }

        addLog('warn', `RAID 收到未知步骤状态（${step.action || 'empty'}），已安全停止以防死循环`);
        break;
      }

      if (!running.stopping && battlesAttempted > 0 && typeof helper.claimRaidResultsOnly === 'function') {
        try {
          const finalSweep = await helper.claimRaidResultsOnly({
            raidCategory: lastBattleCategory,
            expectedAccountKey: raidAccount,
          });
          if (finalSweep && finalSweep.action === 'claimed_results') {
            resultsClaimed += finalSweep.claimedCount || 0;
            mvpCount += finalSweep.mvpCount || 0;
            semiMvpCount += finalSweep.semiMvpCount || 0;
            addLog('success', `收尾结算：${finalSweep.summary}`);
          }
        } catch {}
      }
      pushRaidReport();

      addLog(
        'success',
        `${catLabel} 挂机结束：参战 ${battlesDone} 场，领奖 ${resultsClaimed} 场（累计用药：RP×${budgetState.bpPotionsUsed} / AP×${budgetState.apPotionsUsed}）`
      );
    } catch (err) {
      addLog('error', `RAID 挂机异常中止：${err && err.message ? err.message : err}`);
    } finally {
      releasePendingOpLock(opLock, keepPendingLock, lockReason);
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeQuestPush(cfg) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏标题/主页后再试');
      return;
    }

    const rawOpts = (cfg && cfg.options) || {};
    const validMult = [1, 4, 6].includes(Number(rawOpts.pushApBoostMult)) ? Number(rawOpts.pushApBoostMult) : 6;
    const opts = {
      pushTarget: rawOpts.pushTarget || 'main_normal',
      pushEventId: Number(rawOpts.pushEventId) || 0,
      repeatStageId: Math.max(0, Number(rawOpts.repeatStageId) || 0),
      repeatStageSource: rawOpts.repeatStageSource || 'event',
      pushApBoostMult: validMult,
      pushMaxStages: Math.max(1, Math.min(100, Number(rawOpts.pushMaxStages) || 15)),
      pushDeckStrategy: rawOpts.pushDeckStrategy || 'counter',
      pushDeckId: Number(rawOpts.pushDeckId) || 0,
      pushFriendAttr: Math.max(0, Math.min(6, Number(rawOpts.pushFriendAttr) || 0)),
      pushUseApPotion: rawOpts.pushUseApPotion !== false,
      pushApLimitedOnly: rawOpts.pushApLimitedOnly !== false,
      pushMaxApPotions: Math.max(1, Math.min(999, Number(rawOpts.pushMaxApPotions) || 10)),
      apReserve: Math.max(0, Number(rawOpts.apReserve) || 0),
      ...(Array.isArray(rawOpts.targets) ? { targets: rawOpts.targets } : {}),
      ...(rawOpts.includeExchanged !== undefined ? { includeExchanged: Boolean(rawOpts.includeExchanged) } : {}),
    };

    const maxStages = opts.pushMaxStages;
    if (opts.pushTarget === 'repeat_stage' && (!opts.repeatStageId || opts.repeatStageId <= 0)) {
      addLog('warn', '请先刷新并选择要连刷的指定关卡');
      postToast('warn', '请先刷新并选择要连刷的指定关卡');
      return;
    }
    const modeLabel =
      opts.pushTarget === 'main_hard'
        ? '主线 HARD'
        : opts.pushTarget === 'event'
          ? '当前活动关卡'
          : opts.pushTarget === 'repeat_stage'
            ? `指定关卡 ${validMult}x 连刷`
            : opts.pushTarget === 'weapon_repeat'
              ? `武器碎片普通打关 (${validMult}x)`
              : opts.pushTarget === 'weapon_first'
                ? '武器关首通拿石'
                : '主线 NORMAL';

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'push';
    running.currentTask = 'push';
    running.progressText = `准备推进 ${modeLabel}（上限 ${maxStages} 战）…`;
    running.taskStatuses = {};
    pushRunning();

    const budgetState = { apPotionsUsed: 0, cleared: [], readStoryIds: [] };
    const isRepeatMode = opts.pushTarget === 'repeat_stage' || opts.pushTarget === 'event_repeat' || opts.pushTarget === 'event_daily_battle' || opts.pushTarget === 'weapon_repeat' || opts.pushTarget === 'favorite_repeat';
    let completed = false;
    let stagesCleared = 0;
    let storiesRead = 0;
    let storyGems = 0;

    let opLock = null;
    let keepPendingLock = false;
    let lockReason = '';

    try {
      const enterRes = await helper.ensureInGame({ requireInGame: true });
      if (enterRes && enterRes.entered) {
        addLog('success', '已自动从标题画面进入游戏主页');
      }
      const initialAcct = assertExpectedAccount(helper, rawOpts.expectedAccountKey, '自动推图/连刷');
      const boundAccountKey = String(rawOpts.expectedAccountKey || '').trim() || initialAcct.expectedAccountKey;
      const hasQuotaCap = (Number(rawOpts.dailyMaxApPotions) || 0) > 0;
      opLock = acquirePendingOpLock('push', hasQuotaCap);
      const perRunUseAp = rawOpts.pushUseApPotion !== false;
      const perRunApCap = perRunUseAp ? opts.pushMaxApPotions : 0;
      const refreshPushApCap = () => {
        const remRunAp = Math.max(0, perRunApCap - budgetState.apPotionsUsed);
        opts.pushUseApPotion = perRunUseAp && remRunAp > 0;
        opts.pushMaxApPotions = remRunAp;
        limitDailyResources(opts, rawOpts, 'pushUseApPotion', 'pushMaxApPotions');
      };
      refreshPushApCap();

      addLog('info', `开始自动推图：${modeLabel}（最多 ${maxStages} 战，自动跳过关联剧情）…`);
      let gemSnap = captureGemSnapshot(helper);

      while (stagesCleared < maxStages) {
        if (running.stopping) {
          addLog('warn', `已按请求停止推图（已通关 ${stagesCleared} 关，读完 ${storiesRead} 篇剧情）`);
          break;
        }
        assertExpectedAccount(helper, boundAccountKey, '自动推图/连刷');
        refreshPushApCap();

        running.progressText = `检索下一处未通关节点 (${stagesCleared}/${maxStages})…`;
        pushRunning();

        const step = await helper.pushNextQuestStep({ ...opts, expectedAccountKey: boundAccountKey }, budgetState);
        if (!step) throw new Error('未收到推图状态，请核对当前账号画面');
        if (step.action === 'complete') {
          completed = true;
          addLog('success', (step && step.summary) || `${modeLabel}已全部推进完成！`);
          break;
        }
        if ((step.apPotionsUsed || 0) > 0) {
          budgetState.apPotionsUsed += step.apPotionsUsed || 0;
          recordDailyUsage('apPotions', step.apPotionsUsed);
          addLog('info', `自动补充体力：${(step.potionItems || []).join('、')}`);
        }
        if (checkGemCircuitBreaker(helper, gemSnap, `推图步骤（${step.action || 'step'}）`)) {
          running.stopping = true;
          break;
        }
        gemSnap = captureGemSnapshot(helper) || gemSnap;
        if (step.action === 'stopped') {
          addLog('warn', step.summary || `已按请求停止推图（已通关 ${stagesCleared} 关，读完 ${storiesRead} 篇剧情）`);
          break;
        }
        if (step.action === 'disconnected') {
          const reason = step.summary || '检测到游戏断线或已退回标题画面，已安全停止推图';
          addLog('error', `自动推图异常中止：${reason}`);
          postToast('error', reason);
          break;
        }
        if (step.action === 'unconfirmed' || step.submittedUnknown === true) {
          keepPendingLock = true;
          lockReason = step.summary || '推图补药或操作回执未确认';
          const reason = step.summary || '补药或操作回执未确认，已安全停止推图，请在游戏内核对';
          addLog('warn', reason);
          postToast('warn', reason);
          running.stopping = true;
          return false;
        }
        if (step.action === 'blocked') {
          addLog('warn', step.summary || '推图条件不足，已停止');
          break;
        }
        if (step.action === 'story') {
          if (step.storyId != null && !budgetState.readStoryIds.includes(step.storyId)) {
            budgetState.readStoryIds.push(step.storyId);
          }
          storiesRead++;
          storyGems += step.gemsEarned || 0;
          const gemStr = step.gemsEarned ? `（+${step.gemsEarned} 神绊石）` : '';
          addLog('success', `自动完成剧情：「${step.title}」${gemStr}`);
          pushSnapshot();
          if (checkGemCircuitBreaker(helper, gemSnap, `推图剧情「${step.title || ''}」`)) {
            running.stopping = true;
            break;
          }
          gemSnap = captureGemSnapshot(helper) || gemSnap;
          await humanizedSleep(650, 1350);
          continue;
        }
        if (step.action === 'battle_started') {
          if (step.lateAccepted || running.stopping) {
            addLog('warn', step.summary || `已按请求停止推图（关卡「${step.stageName || '当前战斗'}」已开战，请在游戏内接管或结算）`);
            break;
          }
          addLog('info', `[${stagesCleared + 1}/${maxStages}] 出击「${step.stageName}」`);

          // Event quests must exit to HOME (matching desktop v2.0.2) to avoid QUEST_TOP black screen while event data is active
          const exitRoot = step.isEvent ? 'HOME' : 'QUEST_TOP';
          const battleOutcome = await waitForActiveBattle(step.stageName, exitRoot, {
            expectedStageId: step.stageId || 0,
            questPollId: step.battlePollId || undefined,
            verifyRepeatStage: isRepeatMode && !!step.isEvent,
          });
          pushSnapshot();
          if (checkGemCircuitBreaker(helper, gemSnap, `推图「${step.stageName}」`)) break;
          gemSnap = captureGemSnapshot(helper) || gemSnap;

          if (battleOutcome.outcome === 'fatal_title') {
            addLog('error', `自动推图异常中止：${battleOutcome.reason || '游戏已返回标题画面'}`);
            postToast('error', battleOutcome.reason || '游戏已返回标题画面，已安全停止');
            return false;
          }
          if (battleOutcome.outcome === 'unconfirmed_result') {
            keepPendingLock = true;
            lockReason = battleOutcome.reason || `关卡「${step.stageName}」结算状态异常`;
            const msg = battleOutcome.reason || `关卡「${step.stageName}」结算状态异常，未计入通关，已安全停止`;
            addLog('warn', msg);
            postToast('warn', msg);
            return false;
          }
          if (battleOutcome.outcome === 'stuck') {
            const msg = battleOutcome.reason || `关卡「${step.stageName}」加载卡死，已安全停止`;
            addLog('error', msg);
            postToast('error', msg);
            return false;
          }
          if (battleOutcome.outcome === 'stopped') {
            addLog('warn', `已按请求停止自动推图（当前关卡「${step.stageName}」已停止监控）`);
            break;
          }
          if (battleOutcome.outcome === 'lose') {
            addLog('error', `关卡「${step.stageName}」战斗失败（未消耗神绊石复活），已安全停止`);
            break;
          }
          if (battleOutcome.outcome === 'not_in_battle') {
            addLog('warn', `关卡「${step.stageName}」战斗异常退出（可能断线或弹窗中断），已安全停止且未计入通关`);
            return false;
          }
          if (battleOutcome.outcome !== 'win' || (isRepeatMode && step.isEvent && battleOutcome.stageId == null) ||
              (battleOutcome.stageId != null && String(battleOutcome.stageId) !== String(step.stageId))) {
            addLog('warn', '未确认目标关卡胜利，已停止连战，请核对原战斗');
            return false;
          }
          if (!isRepeatMode && step.stageId != null && !budgetState.cleared.includes(step.stageId)) {
            budgetState.cleared.push(step.stageId);
          }
          stagesCleared++;
          addLog('success', `通关「${step.stageName}」（${stagesCleared}/${maxStages}）`);
          await humanizedSleep(900, 1700);
          continue;
        }
        addLog('warn', `推图收到未知步骤状态（${step.action || 'empty'}），已安全停止以防死循环`);
        break;
      }

      if (!completed && stagesCleared < maxStages) return false;
      if (stagesCleared > 0 || storiesRead > 0) {
        const gemNote = storyGems > 0 ? `，剧情领石 +${storyGems}` : '';
        addLog('success', `推图结束：共通关 ${stagesCleared} 场战斗、完成 ${storiesRead} 篇剧情${gemNote}`);
      }
      return true;
    } catch (err) {
      addLog('error', `自动推图异常中止：${err && err.message ? err.message : err}`);
    } finally {
      releasePendingOpLock(opLock, keepPendingLock, lockReason);
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeStoryMining(cfg) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏标题/主页后再试');
      return;
    }

    const rawOpts = (cfg && cfg.options) || {};
    const limit = Math.max(1, Math.min(100, Number(rawOpts.miningLimit) || 25));
    const allowedCats = ['character', 'summon', 'main', 'side', 'event'];
    const rawCats = Array.isArray(rawOpts.miningCategories)
      ? rawOpts.miningCategories.filter((c) => allowedCats.includes(c))
      : [];
    const categories = rawCats.length > 0 ? rawCats : allowedCats;

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'mining';
    running.currentTask = 'mining';
    running.progressText = '正在扫描未读剧情…';
    running.taskStatuses = {};
    pushRunning();

    let mined = 0;
    let totalGems = 0;

    try {
      const enterRes = await helper.ensureInGame({ requireInGame: true });
      if (enterRes && enterRes.entered) {
        addLog('success', '已自动从标题画面进入游戏主页');
      }
      const acct = assertExpectedAccount(helper, rawOpts.expectedAccountKey, '剧情挖矿');
      const boundAccountKey = String(rawOpts.expectedAccountKey || '').trim() || acct.expectedAccountKey;
      let gemSnap = captureGemSnapshot(helper);

      const scan = await helper.scanUnreadStories({ categories, sync: true });
      const totalAvail = (scan && scan.total) || 0;
      const skippedAdult = (scan && scan.skippedAdult) || 0;
      if (totalAvail <= 0) {
        if (skippedAdult > 0) {
          addLog('skip', `当前无可挖普通剧情（另有 ${skippedAdult} 篇受限剧情已自动跳过）`);
        } else {
          addLog('skip', '当前暂无未读剧情可挖矿（若图鉴仍有红点，可能为未达等级/前置条件或皮肤/语音红点）');
        }
        return;
      }

      const target = Math.min(limit, totalAvail);
      const adultHint = skippedAdult > 0 ? `（另有 ${skippedAdult} 篇 R18 剧情已自动跳过）` : '';
      addLog('info', `发现 ${totalAvail} 篇未读剧情，本次计划挖取 ${target} 篇${adultHint}…`);

      const attemptedStoryIds = [];
      while (mined < target) {
        if (running.stopping) {
          addLog('warn', `已按请求停止挖矿（已读 ${mined} 篇，累计 +${totalGems} 神绊石）`);
          break;
        }
        assertExpectedAccount(helper, boundAccountKey, '剧情挖矿');
        running.progressText = `正在挖未读剧情 (${mined + 1}/${target})…`;
        pushRunning();

        const step = await helper.mineNextStory({
          categories,
          syncFirst: false,
          excludeStoryIds: attemptedStoryIds,
          expectedAccountKey: boundAccountKey,
        });
        if (checkGemCircuitBreaker(helper, gemSnap, '剧情挖矿')) {
          break;
        }
        gemSnap = captureGemSnapshot(helper) || gemSnap;
        if (!step) {
          addLog('warn', '剧情挖矿未收到有效步骤响应，已安全停止');
          break;
        }
        if (step.stopped || step.action === 'stopped') {
          addLog('warn', step.summary || `已安全停止剧情挖矿（已读 ${mined} 篇，累计 +${totalGems} 神绊石）`);
          break;
        }
        if (step.status === 'unconfirmed' || step.action === 'unconfirmed') {
          addLog('warn', step.summary || '剧情挖矿步骤回执未确认，已安全停止');
          postToast('warn', step.summary || '剧情挖矿回执未确认');
          break;
        }
        if (step.done === true) {
          addLog('success', '所有可挖未读剧情已全部读完！');
          break;
        }
        const numStoryId = Number(step.storyId);
        if (Number.isFinite(numStoryId) && numStoryId > 0 && !attemptedStoryIds.includes(numStoryId)) {
          attemptedStoryIds.push(numStoryId);
        }
        mined++;
        totalGems += step.gemsEarned || 0;
        const gemStr = step.gemsEarned ? ` +${step.gemsEarned} 石` : '';
        addLog('success', `[${mined}/${target}] ${step.title || '剧情'}${gemStr}`);
        pushSnapshot();
        await humanizedSleep(400, 1000);
      }

      addLog('success', `未读剧情挖矿完成：共读 ${mined} 篇，累计获得 +${totalGems} 神绊石！`);
    } catch (err) {
      addLog('error', `剧情挖矿异常中止：${err && err.message ? err.message : err}`);
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeWeaponQuest(payload) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏主页后再试');
      return;
    }
    const p = payload || {};
    const mode = p.mode === 'first' ? 'first' : p.mode === 'battle' ? 'battle' : 'farm';
    const targets = Array.isArray(p.targets)
      ? p.targets
          .map((t) => ({
            areaId: Number(t.areaId),
            unitId: Number(t.unitId),
            equipmentId: Number(t.equipmentId),
          }))
          .filter((t) => Number.isSafeInteger(t.areaId) && t.areaId > 0 && Number.isSafeInteger(t.unitId) && t.unitId > 0 && Number.isSafeInteger(t.equipmentId) && t.equipmentId > 0)
      : [];
    if (!targets.length) {
      addLog('warn', '请先刷新并勾选至少一位目标角色');
      postToast('warn', '请先勾选至少一位目标角色');
      return;
    }

    if (mode === 'first' || mode === 'battle') {
      const expectedAccountKey = String(p.expectedAccountKey || '').trim();
      try {
        assertExpectedAccount(helper, expectedAccountKey, '武器碎片关卡');
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        addLog('error', msg);
        postToast('error', msg);
        return;
      }
      const completed = await executeQuestPush({
        options: {
          dailyMaxApPotions: p.dailyMaxApPotions,
          expectedAccountKey,
          pushTarget: mode === 'battle' ? 'weapon_repeat' : 'weapon_first',
          targets,
          includeExchanged: Boolean(p.includeExchanged),
          pushMaxStages: Math.max(1, Math.min(100, Number(p.maxRuns) || 10)),
          pushApBoostMult: [1, 4, 6].includes(Number(p.apBoostMult)) ? Number(p.apBoostMult) : 6,
          pushDeckStrategy: p.deckStrategy || 'counter',
          pushDeckId: Number(p.deckId) || 0,
          pushUseApPotion: Boolean(p.useApPotion),
          pushApLimitedOnly: p.apLimitedOnly !== false,
          pushMaxApPotions: Math.max(1, Math.min(999, Number(p.maxApPotions) || 5)),
          apReserve: Math.max(0, Number(p.apReserve) || 0),
        },
      });
      if (!completed) return;
      try {
        if (typeof helper.getWeaponQuestOverview === 'function') {
          const refreshedOv = await Promise.resolve(helper.getWeaponQuestOverview());
          postEvent('weaponQuestOverview', { ...compactWeaponOverview(refreshedOv), silent: true });
        }
      } catch {}
      return;
    }

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'weapon';
    running.currentTask = 'weaponQuest';
    running.progressText = '正在扫荡武器碎片关卡…';
    running.taskStatuses = {};
    pushRunning();

    let opLock = null;
    let keepPendingLock = false;
    let lockReason = '';

    try {
      const expectedAccountKey = String(p.expectedAccountKey || '').trim();
      const acct = assertExpectedAccount(helper, expectedAccountKey, '武器碎片扫荡');
      await helper.ensureInGame({ requireInGame: true });
      assertExpectedAccount(helper, expectedAccountKey || acct.expectedAccountKey, '武器碎片扫荡');
      const boundAccountKey = expectedAccountKey || acct.expectedAccountKey;
      const hasQuotaCap = (Number(p.dailyMaxApPotions) || 0) > 0 || (Number(p.dailyMaxSkipTickets) || 0) > 0;
      opLock = acquirePendingOpLock('weaponQuest', hasQuotaCap);
      const gemSnap = captureGemSnapshot(helper);
      const res = await helper.runWeaponQuestFarm(limitDailyResources({
        targets,
        includeExchanged: Boolean(p.includeExchanged),
        maxRuns: Math.max(1, Math.min(200, Number(p.maxRuns) || 10)),
        apReserve: Math.max(0, Number(p.apReserve) || 0),
        allowSkipTickets: Boolean(p.allowSkipTickets),
        useApPotion: Boolean(p.useApPotion),
        maxApPotions: Math.max(1, Math.min(999, Number(p.maxApPotions) || 5)),
        deckId: Number(p.deckId) || 0,
        expectedAccountKey: boundAccountKey,
      }, p, 'useApPotion', 'maxApPotions'));
      recordTaskUsage(res);
      if (checkGemCircuitBreaker(helper, gemSnap, '武器碎片扫荡')) {
        return;
      }
      if (res && (res.status === 'unconfirmed' || res.submittedUnknown === true)) {
        keepPendingLock = true;
        lockReason = res.summary || '武器碎片扫荡回执未确认';
      }
      if (res && res.status === 'done') {
        addLog('success', `武器碎片扫荡：${res.summary}`);
        if (res.details) addLog('info', `└ 明细：${res.details}`);
        postToast('success', res.summary);
      } else {
        const lvl = res && (res.status === 'unconfirmed' || res.status === 'stopped') ? 'warn' : 'skip';
        const msg = `武器碎片扫荡：${(res && res.summary) || '未执行'}`;
        addLog(lvl, msg);
        postToast('warn', msg);
      }
      if (res?.status !== 'done') return;
      try {
        if (typeof helper.getWeaponQuestOverview === 'function') {
          const refreshedOv = await Promise.resolve(helper.getWeaponQuestOverview());
          postEvent('weaponQuestOverview', { ...compactWeaponOverview(refreshedOv), silent: true });
        }
      } catch {}
    } catch (err) {
      const msg = `武器碎片扫荡失败：${err && err.message ? err.message : err}`;
      addLog('error', msg);
      postToast('error', msg);
    } finally {
      releasePendingOpLock(opLock, keepPendingLock, lockReason);
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function readScoreAttackTodayUsed(helper, eventId) {
    if (!helper || typeof helper.getScoreAttackOverview !== 'function') return null;
    try {
      const ov = await Promise.resolve(helper.getScoreAttackOverview());
      const ev = ov && Array.isArray(ov.events)
        ? ov.events.find((e) => Number(e.eventId) === Number(eventId))
        : null;
      return ev && typeof ev.todayUsedTotal === 'number' && Number.isFinite(ev.todayUsedTotal)
        ? ev.todayUsedTotal
        : null;
    } catch {
      return null;
    }
  }

  async function executeScoreAttack(payload) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏主页后再试');
      return;
    }
    const p = payload || {};
    const eventId = Number(p.eventId) || 0;
    const stageId = Number(p.stageId) || 0;
    if (!eventId || !stageId) {
      addLog('warn', '请先刷新并选择武斗会活动与关卡');
      postToast('warn', '请先选择武斗会活动与关卡');
      return;
    }
    const maxBattles = Math.max(1, Math.min(30, Number(p.maxBattles) || 5));

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'scoreAttack';
    running.currentTask = 'scoreAttack';
    running.progressText = `准备武斗会自动挑战（上限 ${maxBattles} 场）…`;
    running.taskStatuses = {};
    pushRunning();

    let doneCount = 0;
    try {
      await helper.ensureInGame({ requireInGame: true });
      const expectedAccountKey = String(p.expectedAccountKey || '').trim();
      const acct = assertExpectedAccount(helper, expectedAccountKey, '武斗会挑战');
      const boundAccountKey = expectedAccountKey || acct.expectedAccountKey;
      let gemSnap = captureGemSnapshot(helper);
      addLog('info', `开始武斗会自动挑战（上限 ${maxBattles} 场）…`);
      for (let i = 0; i < maxBattles; i++) {
        if (running.stopping) {
          addLog('warn', `已按请求停止武斗会挑战（已完成 ${doneCount} 场）`);
          break;
        }
        assertExpectedAccount(helper, boundAccountKey, '武斗会挑战');
        running.progressText = `武斗会出击中 (${i + 1}/${maxBattles})…`;
        pushRunning();
        const beforeUsed = await readScoreAttackTodayUsed(helper, eventId);
        const step = await helper.scoreAttackNextStep({
          eventId,
          stageId,
          deckStrategy: p.deckStrategy || 'last',
          deckId: Number(p.deckId) || 0,
          expectedAccountKey: boundAccountKey,
        });
        if (checkGemCircuitBreaker(helper, gemSnap, '武斗会出击步骤')) {
          running.stopping = true;
          break;
        }
        gemSnap = captureGemSnapshot(helper) || gemSnap;
        if (!step || step.action === 'done') {
          addLog('skip', (step && step.summary) || '当前没有可挑战的武斗会场次');
          break;
        }
        if (step.action === 'unconfirmed' || step.submittedUnknown === true) {
          const msg = step.summary || '武斗会出击回执未确认，已安全停止';
          addLog('warn', msg);
          postToast('warn', msg);
          running.stopping = true;
          break;
        }
        if (step.lateAccepted || (running.stopping && step.action === 'battle_started')) {
          addLog('warn', step.summary || '开战已受理，请在游戏内接管或结算');
          running.stopping = true;
          break;
        }
        if (step.action === 'stopped') {
          addLog('warn', step.summary || `已按请求停止武斗会挑战（已完成 ${doneCount} 场）`);
          running.stopping = true;
          break;
        }
        if (step.action === 'blocked') {
          addLog('warn', step.summary || '武斗会出击条件未满足，已安全停止');
          break;
        }
        if (step.action === 'battle_started') {
          addLog('info', `[${i + 1}/${maxBattles}] 进入武斗会「${step.stageName || stageId}」${step.deckNote ? `（${step.deckNote}）` : ''}`);
          const battleOutcome = await waitForActiveBattle(step.stageName || '武斗会', 'EVENT', {});
          pushSnapshot();
          if (checkGemCircuitBreaker(helper, gemSnap, `武斗会「${step.stageName || stageId}」`)) {
            running.stopping = true;
            break;
          }
          gemSnap = captureGemSnapshot(helper) || gemSnap;
          const oc = battleOutcome && battleOutcome.outcome;
          if (
            oc === 'fatal_title' ||
            oc === 'stopped' ||
            oc === 'stuck' ||
            oc === 'unconfirmed_result' ||
            oc === 'not_in_battle' ||
            oc === 'lose' ||
            oc !== 'win'
          ) {
            if (oc === 'fatal_title') {
              addLog('error', `武斗会异常中止：${battleOutcome.reason || '游戏已返回标题画面'}`);
              postToast('error', battleOutcome.reason || '游戏已返回标题画面');
            } else if (oc === 'stuck') {
              const reason = battleOutcome.reason || `武斗会「${step.stageName || stageId}」卡死超时，已安全停止`;
              addLog('error', reason);
              postToast('error', reason);
            } else if (oc === 'unconfirmed_result') {
              const reason = battleOutcome.reason || `武斗会「${step.stageName || stageId}」结算状态未确认，已安全停止`;
              addLog('warn', reason);
              postToast('warn', reason);
            } else if (oc === 'stopped') {
              addLog('warn', `已按请求停止监控武斗会「${step.stageName || stageId}」`);
            } else if (oc === 'lose') {
              addLog('warn', `武斗会「${step.stageName || stageId}」挑战失败，已安全停止`);
            } else if (oc === 'not_in_battle') {
              addLog('warn', `武斗会「${step.stageName || stageId}」战斗异常退出，已安全停止`);
            } else {
              addLog('warn', `武斗会「${step.stageName || stageId}」未确认胜利（${oc || 'empty'}），已安全停止`);
            }
            running.stopping = true;
            break;
          }

          if (beforeUsed !== null) {
            const afterUsed = await readScoreAttackTodayUsed(helper, eventId);
            const deducted = afterUsed !== null ? afterUsed - beforeUsed : 0;
            if (deducted <= 0) {
              const msg = `武斗会「${step.stageName || stageId}」未检测到今日挑战次数扣除（${beforeUsed} -> ${afterUsed ?? '?'}），已安全中止`;
              addLog('warn', msg);
              postToast('warn', msg);
              running.stopping = true;
              break;
            }
          }

          doneCount++;
          addLog('success', `武斗会完成第 ${doneCount} 场：「${step.stageName || stageId}」`);
          await humanizedSleep(600, 1400);
          continue;
        }
        addLog('warn', `武斗会收到未知状态（${step.action || 'empty'}），已安全停止`);
        break;
      }
      if (doneCount > 0 && !running.stopping) {
        postToast('success', `武斗会挑战结束：共完成 ${doneCount} 场`);
      }
      try {
        if (typeof helper.getScoreAttackOverview === 'function') {
          const saOv = await Promise.resolve(helper.getScoreAttackOverview());
          if (saOv) postEvent('scoreAttackOverview', saOv);
        }
      } catch {}
    } catch (err) {
      const msg = `武斗会挑战异常：${err && err.message ? err.message : err}`;
      addLog('error', msg);
      postToast('error', msg);
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeRingDraw(payload) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏主页后再试');
      return;
    }
    const p = payload || {};
    const unitType = p.unitType === 'summon' ? 'summon' : 'character';
    const unitLabel = unitType === 'summon' ? '神器' : '魂友';
    const bookKey = String(p.bookKey || '');
    const batchSize = Math.max(1, Math.min(999, Number(p.batchSize) || 50));
    const drawAll = Boolean(p.drawAll);
    const maxDraws = drawAll ? 999999 : Math.max(1, Math.min(9999, Number(p.maxDraws) || 100));

    if (!bookKey) {
      addLog('warn', '请先刷新并选择洗练书');
      postToast('warn', '请先选择洗练书');
      return;
    }

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'ring';
    running.currentTask = 'ringDraw';
    running.progressText = `准备为${unitLabel}批量洗练…`;
    running.taskStatuses = {};
    pushRunning();

    let totalDrawn = 0;
    let batchNo = 0;
    let stopReason = '';
    const recentGained = [];

    try {
      const expectedAccountKey = String(p.expectedAccountKey || '').trim();
      assertExpectedAccount(helper, expectedAccountKey, `${unitLabel}洗练`);
      await helper.ensureInGame({ requireInGame: true });
      const acct = assertExpectedAccount(helper, expectedAccountKey, `${unitLabel}洗练`);
      const boundAccountKey = expectedAccountKey || acct.expectedAccountKey;
      let gemSnap = captureGemSnapshot(helper);
      const overview = await helper.getRingOverview({ unitType });
      assertExpectedAccount(helper, boundAccountKey, `${unitLabel}洗练`);
      postEvent('ringOverview', { ...compactRingOverview(overview), silent: true });
      const books = (overview && overview.books) || [];
      const targetBook = books.find((b) => `${b.itemType}:${b.itemId}` === bookKey);
      if (!targetBook || targetBook.count <= 0) {
        addLog('warn', '所选洗练书已失效或库存为 0，已安全中止');
        postToast('warn', '所选洗练书库存不足，请刷新重试');
        return;
      }
      if (p.expectedBookCount !== undefined && p.expectedBookCount !== null) {
        const expectedCount = Number(p.expectedBookCount);
        if (!Number.isFinite(expectedCount) || Number(targetBook.count) !== expectedCount) {
          const msg = `洗练书「${targetBook.name}」库存已变动（确认时 ${p.expectedBookCount} 本，当前 ${targetBook.count} 本），请刷新后再试`;
          addLog('warn', msg);
          postToast('warn', msg);
          return;
        }
      }

      const targetCap = drawAll ? targetBook.count : Math.min(maxDraws, targetBook.count);
      addLog('info', `开始${unitLabel}洗练：「${targetBook.name}」（库存 ${targetBook.count}，本次目标 ${targetCap} 抽，每批 ${batchSize} 抽）`);

      while (totalDrawn < targetCap) {
        if (running.stopping) {
          stopReason = '用户手动停止';
          addLog('warn', `已按请求停止洗练（累计已抽 ${totalDrawn} 次）`);
          break;
        }
        assertExpectedAccount(helper, boundAccountKey, `${unitLabel}洗练`);
        const remain = targetCap - totalDrawn;
        const curBatch = Math.min(batchSize, remain);
        batchNo++;
        running.progressText = `${unitLabel}洗练中：已抽 ${totalDrawn}/${targetCap}（第 ${batchNo} 批 ${curBatch} 抽）`;
        pushRunning();

        const res = await helper.drawRingBatch({
          unitType,
          itemType: targetBook.itemType,
          itemId: targetBook.itemId,
          drawCount: curBatch,
          expectedBookCount: targetBook.count - totalDrawn,
          ...(boundAccountKey ? { expectedAccountKey: boundAccountKey } : {}),
        });
        if (checkGemCircuitBreaker(helper, gemSnap, `${unitLabel}洗练`)) {
          stopReason = '神绊石安全熔断';
          break;
        }
        gemSnap = captureGemSnapshot(helper) || gemSnap;
        if (res && (res.status === 'unconfirmed' || res.status === 'stopped')) {
          stopReason = res.summary || (res.status === 'unconfirmed' ? '洗练回执未确认' : '洗练已停止');
          const msg = res.summary || `第 ${batchNo} 批洗练${res.status === 'unconfirmed' ? '回执未确认，已安全停止' : '已停止'}`;
          addLog('warn', msg);
          postToast('warn', msg);
          running.stopping = true;
          break;
        }
        if (!res || res.done) {
          addLog('skip', (res && res.summary) || '洗练书已耗尽');
          break;
        }
        const drawnNow = Number(res.drawn || curBatch);
        totalDrawn += drawnNow;
        const items = Array.isArray(res.items) ? res.items : [];
        for (const it of items) recentGained.push(it);

        const evalRes = evaluateRingBatch(items, {
          ringStopMinRank: p.stopMinRank,
          ringStopKeyword: p.stopKeyword,
          ringStopMatchMode: p.stopMatchMode,
          ringStopMinValue: p.stopMinValue,
        });
        const topNames = items
          .slice()
          .sort((a, b) => (Number(b.rank) || 0) - (Number(a.rank) || 0))
          .slice(0, 3)
          .map((x) => `R${x.rank || 0} ${x.name}×${x.count || 1}`)
          .join('、');
        addLog('info', `第 ${batchNo} 批完成（+${drawnNow} 抽，剩余 ${res.remainingBooks ?? '?'}）：${topNames || '已入库'}`);

        if (evalRes.hit) {
          stopReason = evalRes.reason;
          addLog('success', `✨ ${evalRes.reason}，已自动停手！（累计 ${totalDrawn} 抽）`);
          postToast('success', `${evalRes.reason}（累计 ${totalDrawn} 抽）`);
          break;
        }
        if (typeof res.remainingBooks === 'number' && res.remainingBooks <= 0) {
          addLog('info', '所选洗练书已全部抽完');
          break;
        }
        await humanizedSleep(350, 850);
      }

      if (!stopReason && !running.stopping && totalDrawn > 0) {
        const msg = `${unitLabel}洗练完成：共抽 ${totalDrawn} 次`;
        addLog('success', msg);
        postToast('success', msg);
      }
      try {
        const refreshed = await helper.getRingOverview({ unitType });
        postEvent('ringOverview', { ...compactRingOverview(refreshed), silent: true });
      } catch {}
    } catch (err) {
      const msg = `洗练抽取异常中止：${err && err.message ? err.message : err}`;
      addLog('error', msg);
      postToast('error', msg);
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeDeckAction(kind, opts) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止后再配队');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请先进入游戏主页');
      return;
    }
    const damageType = opts && (opts.damageType === 'physical' || opts.damageType === 'magic')
      ? opts.damageType
      : 'auto';
    const typeNote = damageType === 'physical' ? '（物理优先）' : damageType === 'magic' ? '（魔法优先）' : '';
    const label =
      kind === 'event'
        ? '组建活动加成队'
        : kind === 'upgradeMain'
          ? '一键升级目标编队'
          : kind === 'equipsOnly'
            ? '仅配装最优武器'
            : kind === 'clearEquips'
              ? '卸下编队所有武器'
              : kind === 'clearAll'
                ? '清空目标编队'
                : kind === 'copy'
                  ? '复制覆盖编队'
                  : kind === 'rename'
                    ? '修改编队名称'
                    : kind === 'restoreSnapshot'
                      ? '还原编队快照'
                      : kind === 'single'
                        ? `单队智能配队${typeNote}`
                        : `一键六属性配队${typeNote}`;
    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'deck';
    running.currentTask = kind;
    running.progressText = `正在执行：${label}…`;
    pushRunning();
    try {
      await helper.ensureInGame({ requireInGame: true });
      const requestedAccountKey = String((opts && opts.expectedAccountKey) || '').trim();
      const acct = assertExpectedAccount(helper, requestedAccountKey, label);
      const boundAccountKey = requestedAccountKey || acct.expectedAccountKey;
      const acctCtx = { expectedAccountKey: boundAccountKey };
      const snap = helper.getSnapshot();
      const decks = (snap && Array.isArray(snap.decks) && snap.decks) || [];
      const selectedDeckId = Number((opts && opts.deckStartId) || 0);
      // Match UI default "默认（G1-部队1）": always default to decks[0].id first, NEVER silently jump to mainDeckId!
      const fallbackDeckId =
        (decks[0] && Number(decks[0].id || 0)) ||
        (snap && snap.player && Number(snap.player.mainDeckId || 0)) ||
        0;
      const targetDeckId = selectedDeckId || fallbackDeckId;

      const formatSlotTag = (deckId) => {
        const idx = decks.findIndex((d) => Number(d.id) === Number(deckId));
        if (idx < 0) return '';
        const grp = Math.floor(idx / 10) + 1;
        const pos = (idx % 10) + 1;
        return `GROUP ${grp} 部队${pos}`;
      };

      const saveSnapshotBeforeWrite = async (deckId, reason) => {
        if (!deckId) throw new Error('编队快照备份失败：缺少有效编队 ID，已中止覆盖');
        if (typeof helper.exportDeckPreset !== 'function') {
          throw new Error('当前内核不支持编队快照备份，已安全中止覆盖');
        }
        const preset = await Promise.resolve(helper.exportDeckPreset({ deckId }));
        if (!isValidDeckPreset(preset)) {
          throw new Error(`编队「${formatSlotTag(deckId) || deckId}」快照导出无效，已安全中止覆盖`);
        }
        const snapObj = {
          id: `snap_${Date.now()}_${deckId}`,
          deckId,
          slotLabel: formatSlotTag(deckId) || `部队 #${deckId}`,
          reason,
          savedAt: Date.now(),
          regionGroup: acct.regionGroup,
          accountFingerprint: acct.accountFingerprint,
          preset,
        };
        const b = bridge();
        if (b && typeof b.saveDeckSnapshotSync === 'function') {
          const savedOk = b.saveDeckSnapshotSync(JSON.stringify(snapObj), BRIDGE_NONCE);
          if (savedOk !== true) {
            throw new Error(`编队「${formatSlotTag(deckId) || deckId}」本地快照同步保存失败，已安全中止覆盖`);
          }
        }
        postEvent('deckSnapshotSaved', snapObj);
      };

      addLog('info', `开始执行：${label}…`);
      let res = null;
      let locNote = '';
      let gemBefore = null;
      if (kind === 'event') {
        if (!targetDeckId) throw new Error('未能读取目标编队 ID');
        await saveSnapshotBeforeWrite(targetDeckId, '组建活动加成队前');
        locNote = formatSlotTag(targetDeckId);
        assertExpectedAccount(helper, boundAccountKey, label);
        gemBefore = captureGemSnapshot(helper);
        res = await helper.buildEventBoostDeck({ deckId: targetDeckId, ...acctCtx });
      } else if (kind === 'upgradeMain') {
        if (!targetDeckId) throw new Error('未能读取目标编队 ID');
        locNote = formatSlotTag(targetDeckId);
        assertExpectedAccount(helper, boundAccountKey, label);
        gemBefore = captureGemSnapshot(helper);
        res = await helper.upgradeAndForgeDeck({
          deckId: targetDeckId,
          autoOrganizeFirst: false,
          upgradeChars: true,
          upgradeCharAbilities: Boolean(opts && opts.upgradeCharAbilities),
          upgradeSummons: true,
          upgradeEquips: true,
          forgeRings: false,
          ...acctCtx,
        });
      } else if (kind === 'equipsOnly') {
        if (!targetDeckId) throw new Error('未能读取目标编队 ID');
        await saveSnapshotBeforeWrite(targetDeckId, '自动配装武器前');
        locNote = formatSlotTag(targetDeckId);
        assertExpectedAccount(helper, boundAccountKey, label);
        gemBefore = captureGemSnapshot(helper);
        res = await helper.organizeDeckEquipmentsOnly({ deckId: targetDeckId, ...acctCtx });
      } else if (kind === 'clearEquips' || kind === 'clearAll') {
        if (!targetDeckId) throw new Error('未能读取目标编队 ID');
        await saveSnapshotBeforeWrite(targetDeckId, kind === 'clearEquips' ? '卸下武器前' : '清空编队前');
        locNote = formatSlotTag(targetDeckId);
        assertExpectedAccount(helper, boundAccountKey, label);
        gemBefore = captureGemSnapshot(helper);
        res = await helper.clearDeck({ deckId: targetDeckId, releaseType: kind === 'clearEquips' ? 2 : 1, ...acctCtx });
      } else if (kind === 'copy') {
        const srcId = Number((opts && opts.sourceDeckId) || 0) || targetDeckId;
        const dstId = Number((opts && opts.targetDeckId) || 0);
        if (!srcId || !dstId || srcId === dstId) throw new Error('请选择不同的源编队与目标编队');
        await saveSnapshotBeforeWrite(dstId, '复制覆盖前');
        locNote = formatSlotTag(dstId);
        assertExpectedAccount(helper, boundAccountKey, label);
        gemBefore = captureGemSnapshot(helper);
        res = await helper.copyDeck({ sourceDeckId: srcId, targetDeckId: dstId, ...acctCtx });
      } else if (kind === 'rename') {
        if (!targetDeckId) throw new Error('未能读取目标编队 ID');
        const newName = String((opts && opts.name) || '').trim().slice(0, 12);
        if (!newName) throw new Error('请输入编队新名称（最多 12 字）');
        locNote = formatSlotTag(targetDeckId);
        assertExpectedAccount(helper, boundAccountKey, label);
        gemBefore = captureGemSnapshot(helper);
        res = await helper.renameDeck({ deckId: targetDeckId, name: newName, ...acctCtx });
      } else if (kind === 'restoreSnapshot') {
        const dstId = Number((opts && opts.deckId) || targetDeckId);
        const preset = opts && opts.preset;
        if (!dstId || !isValidDeckPreset(preset)) {
          throw new Error('该快照数据不完整或为旧版无效空快照，无法还原');
        }
        if (!acct.ready || !acct.accountFingerprint) {
          throw new Error('当前游戏账号身份尚未确认，已禁止还原编队快照');
        }
        if (opts && opts.regionGroup && opts.regionGroup !== acct.regionGroup) {
          throw new Error('该快照属于另一区服，已禁止跨服还原');
        }
        if (!opts || !opts.accountFingerprint || opts.accountFingerprint !== acct.accountFingerprint) {
          throw new Error('该快照归属账号与当前账号不匹配，已禁止还原');
        }
        await saveSnapshotBeforeWrite(dstId, '还原快照前');
        locNote = formatSlotTag(dstId);
        assertExpectedAccount(helper, boundAccountKey, label);
        gemBefore = captureGemSnapshot(helper);
        res = await helper.applyDeckPreset({ deckId: dstId, preset, strictSnapshot: true, ...acctCtx });
      } else if (kind === 'single') {
        if (!targetDeckId) throw new Error('未能读取目标编队 ID');
        await saveSnapshotBeforeWrite(targetDeckId, '单队智能配队前');
        locNote = formatSlotTag(targetDeckId);
        const attr = Number((opts && opts.deckAttr) || 0);
        assertExpectedAccount(helper, boundAccountKey, label);
        gemBefore = captureGemSnapshot(helper);
        res = await helper.autoOrganizeDeck({
          deckId: targetDeckId,
          attributes: attr > 0 ? [attr] : [],
          damageType,
          unitTypes: [1, 2, 3],
          ...acctCtx,
        });
      } else {
        const startId = selectedDeckId || (decks[0] && Number(decks[0].id || 0)) || 0;
        const startIdx = Math.max(0, decks.findIndex((d) => Number(d.id) === startId));
        if (typeof helper.getSixAttrTargetDeckIds !== 'function') {
          throw new Error('当前内核不支持六属性编队槽位校验，已安全中止覆盖');
        }
        const sixIds = helper.getSixAttrTargetDeckIds({ startDeckId: startId });
        if (!Array.isArray(sixIds) || sixIds.length === 0) {
          throw new Error('未能获取有效的六属性目标编队槽位，已安全中止覆盖');
        }
        for (const sid of sixIds) {
          await saveSnapshotBeforeWrite(sid, '一键六属性配队前');
        }
        const endIdx = startIdx + 5;
        const g1 = Math.floor(startIdx / 10) + 1;
        const p1 = (startIdx % 10) + 1;
        const g2 = Math.floor(endIdx / 10) + 1;
        const p2 = (endIdx % 10) + 1;
        locNote = g1 === g2 ? `GROUP ${g1} 部队${p1}~${p2}` : `GROUP ${g1} 部队${p1} ~ GROUP ${g2} 部队${p2}`;
        assertExpectedAccount(helper, boundAccountKey, label);
        gemBefore = captureGemSnapshot(helper);
        res = await helper.autoOrganizeSixAttrDecks({ startDeckId: startId, damageType, ...acctCtx });
      }
      if (checkGemCircuitBreaker(helper, gemBefore, label)) {
        return;
      }
      const resStatus = res && res.status;
      const rawSummary = (res && res.summary) || `${label}完成！`;
      const summary = locNote ? `【已保存至 ${locNote}】${rawSummary}` : rawSummary;
      if (resStatus === 'unconfirmed') {
        const msg = (res && res.summary) || `${label}回执未确认，请在游戏内核对编队状态`;
        addLog('warn', msg);
        postToast('warn', msg);
      } else if (resStatus === 'partial') {
        const msg = (res && res.summary) || `${label}仅部分完成，请检查游戏内编队`;
        addLog('warn', msg);
        postToast('warn', msg);
      } else if (resStatus === 'stopped') {
        const msg = (res && res.summary) || `${label}已停止`;
        addLog('warn', msg);
        postToast('warn', msg);
      } else {
        addLog('success', summary);
        postToast('success', summary);
      }
    } catch (err) {
      const msg = `${label}失败：${err && err.message ? err.message : err}`;
      addLog('error', msg);
      postToast('error', msg);
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function runGuardedQuickAction(label, mode, fn) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      postToast('warn', '已有任务在运行中，请先停止');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请先进入游戏主页');
      return;
    }
    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = mode;
    running.currentTask = mode;
    running.progressText = `正在执行：${label}…`;
    pushRunning();
    try {
      await fn(helper);
    } catch (err) {
      const msg = `${label}失败：${err && err.message ? err.message : err}`;
      addLog('error', msg);
      postToast('error', msg);
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  function handleCommand(cmd) {
    if (!cmd || !cmd.action) return;
    switch (cmd.action) {
      case 'runDaily':
        executeDaily(cmd.config || {});
        break;
      case 'runSingleDaily':
        executeSingleDailyTask(cmd.taskKey, cmd.config || {});
        break;
      case 'previewEquipSale': {
        const helper = getHelper();
        if (!helper || typeof helper.previewEquipSale !== 'function') {
          postToast('warn', '引擎尚未就绪，无法预览待售武器');
          break;
        }
        const myEpoch = nextScanEpoch('previewEquipSale');
        const startAcct = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.previewEquipSale({ equipSaleMaxRarity: 2 }))
          .then((preview) => {
            if (myEpoch !== scanEpochs.previewEquipSale) return;
            if (getAccountContext(helper).expectedAccountKey !== startAcct) return;
            postEvent('equipSalePreview', { ...(preview || {}), expectedAccountKey: startAcct });
          })
          .catch((err) => {
            postToast('error', `预览失败：${err && err.message ? err.message : err}`);
          });
        break;
      }
      case 'runRaid':
        executeRaid(cmd.config || {});
        break;
      case 'scanRaidBosses': {
        const helper = getHelper();
        if (!helper || typeof helper.getRaidBossCatalog !== 'function') {
          postToast('warn', '请先进入游戏主页再刷新 Boss 列表');
          break;
        }
        const myEpoch = nextScanEpoch('scanRaidBosses');
        const startAcct = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getRaidBossCatalog())
          .then((catalog) => {
            if (myEpoch !== scanEpochs.scanRaidBosses) return;
            if (getAccountContext(helper).expectedAccountKey !== startAcct) return;
            const compact = (Array.isArray(catalog) ? catalog : []).map((g) => ({
              key: g.key,
              name: g.name,
              category: g.category,
              attr: g.attr,
              stages: (g.stages || []).map((s) => ({ key: s.key, id: s.id, difficulty: s.difficulty, label: s.label })),
            }));
            postEvent('raidBossCatalog', { groups: compact });
          })
          .catch((err) => {
            postToast('error', `刷新 Boss 列表失败：${err && err.message ? err.message : err}`);
          });
        break;
      }
      case 'runPush':
        executeQuestPush(cmd.config || {});
        break;
      case 'scanRepeatStages': {
        const helper = getHelper();
        if (!helper || typeof helper.getRepeatableQuestStages !== 'function') {
          postToast('warn', '请先进入游戏主页再刷新可连刷关卡');
          break;
        }
        const myEpoch = nextScanEpoch('scanRepeatStages');
        const startAcct = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getRepeatableQuestStages())
          .then((res) => {
            if (myEpoch !== scanEpochs.scanRepeatStages) return;
            if (getAccountContext(helper).expectedAccountKey !== startAcct) return;
            postEvent('repeatStages', res || { ok: false, stages: [] });
          })
          .catch((err) => {
            postToast('error', `刷新可连刷关卡失败：${err && err.message ? err.message : err}`);
          });
        break;
      }
      case 'scanWeaponQuests': {
        const helper = getHelper();
        if (!helper || typeof helper.getWeaponQuestOverview !== 'function') {
          postToast('warn', '请先进入游戏主页再扫描武器碎片关');
          break;
        }
        const myEpoch = nextScanEpoch('scanWeaponQuests');
        const startAcct = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getWeaponQuestOverview())
          .then((ov) => {
            if (myEpoch !== scanEpochs.scanWeaponQuests) return;
            if (getAccountContext(helper).expectedAccountKey !== startAcct) return;
            postEvent('weaponQuestOverview', compactWeaponOverview(ov));
          })
          .catch((err) => {
            postToast('error', `扫描武器碎片关失败：${err && err.message ? err.message : err}`);
          });
        break;
      }
      case 'runWeaponQuest':
        executeWeaponQuest(cmd.payload || {});
        break;
      case 'runMining':
        executeStoryMining(cmd.config || {});
        break;
      case 'scanScoreAttack': {
        const helper = getHelper();
        if (!helper || typeof helper.getScoreAttackOverview !== 'function') {
          postToast('warn', '请先进入游戏主页再刷新武斗会');
          break;
        }
        const myEpoch = nextScanEpoch('scanScoreAttack');
        const startAcct = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getScoreAttackOverview())
          .then((ov) => {
            if (myEpoch !== scanEpochs.scanScoreAttack) return;
            if (getAccountContext(helper).expectedAccountKey !== startAcct) return;
            postEvent('scoreAttackOverview', ov || { events: [] });
          })
          .catch((err) => {
            postToast('error', `刷新武斗会失败：${err && err.message ? err.message : err}`);
          });
        break;
      }
      case 'saToggleOrder':
        runGuardedQuickAction('更新武斗会词条', 'scoreAttack', async (helper) => {
          const p = cmd.payload || {};
          const expectedAccountKey = String(p.expectedAccountKey || '').trim();
          const acct = assertExpectedAccount(helper, expectedAccountKey, '更新武斗会词条');
          const boundAccountKey = expectedAccountKey || acct.expectedAccountKey;
          const gemSnap = captureGemSnapshot(helper);
          const res = await helper.toggleScoreAttackOrder({ ...p, expectedAccountKey: boundAccountKey });
          if (checkGemCircuitBreaker(helper, gemSnap, '更新武斗会词条')) {
            return;
          }
          if (res && (res.status === 'unconfirmed' || res.status === 'stopped')) {
            const msg = res.summary || '更新武斗会词条已停止或回执未确认';
            addLog('warn', msg);
            postToast('warn', msg);
          } else if (res && res.summary) {
            addLog('success', res.summary);
            postToast('success', res.summary);
          }
          if (typeof helper.getScoreAttackOverview === 'function') {
            const ov = await Promise.resolve(helper.getScoreAttackOverview());
            if (ov) postEvent('scoreAttackOverview', ov);
          }
        });
        break;
      case 'saSkip':
        runGuardedQuickAction('一键扫荡武斗会', 'scoreAttack', async (helper) => {
          const p = cmd.payload || {};
          const expectedAccountKey = String(p.expectedAccountKey || '').trim();
          const acct = assertExpectedAccount(helper, expectedAccountKey, '武斗会扫荡');
          const boundAccountKey = expectedAccountKey || acct.expectedAccountKey;
          const gemSnap = captureGemSnapshot(helper);
          const res = await helper.skipScoreAttackStage({ ...p, expectedAccountKey: boundAccountKey });
          if (checkGemCircuitBreaker(helper, gemSnap, '武斗会扫荡')) {
            return;
          }
          const msg = (res && res.summary) || '武斗会扫荡完成';
          const lvl = res && res.status === 'done' ? 'success' : 'warn';
          addLog(lvl, msg);
          postToast(lvl, msg);
          if (typeof helper.getScoreAttackOverview === 'function') {
            const ov = await Promise.resolve(helper.getScoreAttackOverview());
            if (ov) postEvent('scoreAttackOverview', ov);
          }
        });
        break;
      case 'runScoreAttack':
        executeScoreAttack(cmd.payload || {});
        break;
      case 'scanRing': {
        const helper = getHelper();
        if (!helper || typeof helper.getRingOverview !== 'function') {
          postToast('warn', '请先进入游戏主页再刷新洗练数据');
          break;
        }
        const myEpoch = nextScanEpoch('scanRing');
        const startAcct = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getRingOverview({ unitType: cmd.unitType === 'summon' ? 'summon' : 'character' }))
          .then((ov) => {
            if (!ov || myEpoch !== scanEpochs.scanRing) return;
            if (getAccountContext(helper).expectedAccountKey !== startAcct) return;
            postEvent('ringOverview', compactRingOverview(ov));
          })
          .catch((err) => {
            postToast('error', `刷新洗练数据失败：${err && err.message ? err.message : err}`);
          });
        break;
      }
      case 'runRingDraw':
        executeRingDraw(cmd.payload || {});
        break;
      case 'installRingAbility':
        runGuardedQuickAction('安装洗练词条', 'ring', async (helper) => {
          const p = cmd.payload || {};
          const expectedAccountKey = String(p.expectedAccountKey || '').trim();
          const acct = assertExpectedAccount(helper, expectedAccountKey, '安装洗练词条');
          const boundAccountKey = expectedAccountKey || acct.expectedAccountKey;
          const gemSnap = captureGemSnapshot(helper);
          const res = await helper.installRingAbility({
            ...p,
            ...(boundAccountKey ? { expectedAccountKey: boundAccountKey } : {}),
          });
          if (checkGemCircuitBreaker(helper, gemSnap, '安装洗练词条')) {
            return;
          }
          if (res && (res.status === 'unconfirmed' || res.status === 'stopped')) {
            const msg = res.summary || '安装洗练词条已停止或回执未确认';
            addLog('warn', msg);
            postToast('warn', msg);
          } else {
            const msg = (res && res.summary) || '词条安装完成';
            addLog('success', msg);
            postToast('success', msg);
          }
          if (typeof helper.getRingOverview === 'function') {
            const ov = await Promise.resolve(
              helper.getRingOverview({ unitType: p.unitType === 'summon' ? 'summon' : 'character' })
            );
            if (ov) postEvent('ringOverview', { ...compactRingOverview(ov), silent: true });
          }
        });
        break;
      case 'scanPartyStatus': {
        const helper = getHelper();
        if (!helper || typeof helper.getPartyStatus !== 'function') {
          postToast('warn', '请先进入游戏主页再查看队伍排速');
          break;
        }
        const myEpoch = nextScanEpoch('scanPartyStatus');
        const startAcct = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getPartyStatus({ deckId: Number(cmd.deckId) || 0 }))
          .then((st) => {
            if (myEpoch !== scanEpochs.scanPartyStatus) return;
            if (getAccountContext(helper).expectedAccountKey !== startAcct) return;
            postEvent('partyStatus', st || { ok: false, error: '无法读取队伍属性' });
          })
          .catch((err) => {
            postToast('error', `读取队伍属性失败：${err && err.message ? err.message : err}`);
          });
        break;
      }
      case 'scanSchedule': {
        const helper = getHelper();
        if (!helper || typeof helper.getUpdateAndScheduleArchive !== 'function') {
          postToast('warn', '请先进入游戏主页再查看活动日程');
          break;
        }
        const myEpoch = nextScanEpoch('scanSchedule');
        const startAcct = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getUpdateAndScheduleArchive())
          .then((arc) => {
            if (myEpoch !== scanEpochs.scanSchedule) return;
            if (getAccountContext(helper).expectedAccountKey !== startAcct) return;
            const a = arc || {};
            const compact = {
              summary: a.summary || {},
              events: (a.events || [])
                .filter((e) => e.status === 'active' || e.status === 'upcoming')
                .slice(0, 20)
                .map((e) => ({ name: e.name, status: e.status, startAt: e.startAt, endAt: e.endAt, typeLabel: e.typeLabel || '' })),
              gachas: (a.gachas || [])
                .filter((g) => g.status === 'active' || g.status === 'upcoming')
                .slice(0, 15)
                .map((g) => ({ name: g.name, status: g.status, endAt: g.endAt })),
              campaigns: (a.campaigns || []).slice(0, 12).map((c) => ({ name: c.name || c.title, endAt: c.endAt || '' })),
            };
            postEvent('scheduleOverview', compact);
          })
          .catch((err) => {
            postToast('error', `读取活动日程失败：${err && err.message ? err.message : err}`);
          });
        break;
      }
      case 'deckSixAttrs':
        executeDeckAction('six', cmd.options || {});
        break;
      case 'deckSingle':
        executeDeckAction('single', cmd.options || {});
        break;
      case 'deckEventBoost':
        executeDeckAction('event', cmd.options || {});
        break;
      case 'deckUpgradeMain':
        executeDeckAction('upgradeMain', cmd.options || {});
        break;
      case 'deckEquipsOnly':
        executeDeckAction('equipsOnly', cmd.options || {});
        break;
      case 'deckClearEquips':
        executeDeckAction('clearEquips', cmd.options || {});
        break;
      case 'deckClearAll':
        executeDeckAction('clearAll', cmd.options || {});
        break;
      case 'deckCopy':
        executeDeckAction('copy', cmd.options || {});
        break;
      case 'deckRename':
        executeDeckAction('rename', cmd.options || {});
        break;
      case 'deckRestoreSnapshot':
        executeDeckAction('restoreSnapshot', cmd.options || {});
        break;
      case 'setPowerSaver':
        applyPowerSaver(Boolean(cmd.enabled));
        addLog('info', cmd.enabled ? '已开启挂机省电模式（15 FPS 降发热）' : '已恢复 60 FPS 流畅模式');
        break;
      case 'setMuted':
        applyGameMute(Boolean(cmd.enabled));
        addLog('info', cmd.enabled ? '已开启游戏内静音挂机（不打扰手机音频）' : '已恢复游戏音频');
        break;
      case 'setAutoReclaimMemory':
        autoReclaimMemoryEnabled = Boolean(cmd.enabled);
        addLog('info', autoReclaimMemoryEnabled ? '已开启闲置自动回收内存' : '已关闭闲置自动回收内存');
        break;
      case 'reclaimMemory':
        performMemoryReclaim(true);
        break;
      case 'setAutoReconnect':
        autoReconnectEnabled = Boolean(cmd.enabled);
        pushReconnectStatus();
        addLog('info', autoReconnectEnabled ? '已开启断线智能重连' : '已关闭断线智能重连');
        break;
      case 'getReconnectStatus':
        pushReconnectStatus();
        break;
      case 'setI18n':
        applyI18n(Boolean(cmd.enabled));
        addLog('info', cmd.enabled ? '已开启游戏界面中文汉化（含官方双服对齐词库+自定义术语）' : '已关闭游戏界面中文汉化');
        break;
      case 'reloadI18nGlossary':
        applyI18n(true);
        addLog('success', '已重新加载自定义术语表并实时生效');
        postToast('success', '自定义术语表已生效');
        break;
      case 'scanFavoriteStages': {
        const helper = getHelper();
        if (!helper || typeof helper.getFavoriteQuestStages !== 'function') {
          postToast('warn', '引擎尚未就绪，请先进入游戏主页');
          break;
        }
        const expectedAccountKey = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getFavoriteQuestStages())
          .then((res) => {
            postEvent('favoriteStages', { ...res, expectedAccountKey });
          })
          .catch((err) => {
            addLog('warn', `扫描收藏关卡失败：${err && err.message ? err.message : err}`);
            postEvent('favoriteStages', { ok: false, stages: [], error: String(err && err.message ? err.message : err) });
          });
        break;
      }
      case 'skipFavoriteQuests': {
        const opts = cmd.options || {};
        runGuardedQuickAction('收藏关卡一键扫荡', 'push', async (helper) => {
          if (typeof helper.skipFavoriteQuests !== 'function') {
            throw new Error('当前内核不支持收藏关卡扫荡');
          }
          const requestedAccountKey = String(opts.expectedAccountKey || '').trim();
          const owner = assertExpectedAccount(helper, requestedAccountKey, '收藏扫荡');
          const boundAccountKey = requestedAccountKey || owner.expectedAccountKey;
          const dailySkipCap = Math.max(0, Number(opts.dailyMaxSkipTickets) || 0);
          if (dailySkipCap > 0 && !hasStorageBridge()) {
            throw new Error('本地账本存储不可用，无法确认今日扫荡券额度');
          }
          const opLock = acquirePendingOpLock('skipFavoriteQuests', dailySkipCap > 0);
          let keepPendingLock = false;
          let lockReason = '';
          try {
            const today = getTodayDailyUsage();
            let effTicketCap = Math.max(0, Number(opts.runMaxSkipTickets) || 0);
            if (dailySkipCap > 0) {
              const rem = Math.max(0, dailySkipCap - today.skipTickets);
              if (rem <= 0) {
                throw new Error(`今日扫荡券已达每日限额（${today.skipTickets}/${dailySkipCap}），已自动拦截`);
              }
              effTicketCap = effTicketCap > 0 ? Math.min(effTicketCap, rem) : rem;
            }
            const gemSnap = captureGemSnapshot(helper);
            const res = await helper.skipFavoriteQuests({
              scope: opts.scope === 'all' ? 'all' : 'selected',
              stageId: Number(opts.stageId) || 0,
              source: String(opts.source || ''),
              maxCount: Math.max(1, Math.min(50, Number(opts.maxCount) || 10)),
              apReserve: Math.max(0, Number(opts.apReserve) || 0),
              runMaxSkipTickets: effTicketCap,
              expectedAccountKey: boundAccountKey,
            });
            recordTaskUsage(res);
            if (checkGemCircuitBreaker(helper, gemSnap, '收藏关卡扫荡')) {
              return;
            }
            if (res && (res.status === 'unconfirmed' || res.submittedUnknown === true)) {
              keepPendingLock = true;
              lockReason = res.summary || '收藏关卡扫荡回执未确认';
              const summary = res.summary || '收藏关卡扫荡回执未确认，请核对游戏内消耗';
              addLog('warn', summary);
              postToast('warn', summary);
              return;
            }
            const summary = (res && res.summary) || '收藏关卡扫荡完成';
            addLog(res && res.ok ? 'success' : 'warn', summary);
            postToast(res && res.ok ? 'success' : 'warn', summary);
          } finally {
            releasePendingOpLock(opLock, keepPendingLock, lockReason);
          }
        });
        break;
      }
      case 'getDailyQuota':
        pushDailyQuota();
        break;
      case 'resetDailyQuota':
        if (running.active) {
          addLog('warn', '自动化任务运行中，禁止清零今日消耗计数');
          postToast('warn', '任务运行中，请先停止后再清零');
          break;
        }
        resetTodayDailyQuota();
        break;
      case 'deckUpgradePreview': {
        const helper = getHelper();
        if (!helper || typeof helper.previewDeckUpgradeAndForge !== 'function') {
          postToast('warn', '引擎尚未就绪，无法预览编队升级消耗');
          break;
        }
        const opts = cmd.options || {};
        Promise.resolve()
          .then(() => requireDeckOwner(helper, opts))
          .then(() => helper.previewDeckUpgradeAndForge({
            deckId: Number(opts.deckId || opts.deckStartId) || 0,
            upgradeChars: true,
            upgradeCharAbilities: Boolean(opts.upgradeCharAbilities),
            upgradeSummons: true,
            upgradeEquips: true,
            forgeRings: false,
          }))
          .then((res) => {
            const owner = requireDeckOwner(helper, opts);
            if (!res || Number(res.deckId) !== Number(opts.deckId)) throw new Error('编队预览目标不匹配');
            postEvent('deckUpgradePreview', { ...res, expectedAccountKey: owner.expectedAccountKey,
              upgradeCharAbilities: Boolean(opts.upgradeCharAbilities) });
          })
          .catch((err) => {
            addLog('warn', `编队升级消耗预览失败：${err && err.message ? err.message : err}`);
            postEvent('deckUpgradePreview', { ok: false, error: String(err && err.message ? err.message : err) });
          });
        break;
      }
      case 'deckSavePreset': {
        const helper = getHelper();
        if (!helper || typeof helper.exportDeckPreset !== 'function') {
          postToast('warn', '引擎尚未就绪，无法导出编队预设');
          break;
        }
        const opts = cmd.options || {};
        Promise.resolve()
          .then(() => requireDeckOwner(helper, opts))
          .then(() => helper.exportDeckPreset({ deckId: Number(opts.deckId || opts.deckStartId) || 0 }))
          .then((preset) => {
            if (!isValidDeckPreset(preset)) throw new Error('编队为空或导出格式异常');
            const owner = requireDeckOwner(helper, opts);
            postEvent('deckPresetExported', {
              regionGroup: owner.regionGroup,
              accountFingerprint: owner.accountFingerprint,
              id: `preset_${Date.now()}`,
              name: String(opts.name || `编队预设 ${new Date().toLocaleTimeString()}`).slice(0, 32),
              deckId: Number(opts.deckId || opts.deckStartId) || 0,
              createdAt: Date.now(),
              preset,
            });
            addLog('success', `已保存编队预设「${opts.name || '未命名'}」`);
            postToast('success', '编队预设已保存');
          })
          .catch((err) => {
            addLog('warn', `保存编队预设失败：${err && err.message ? err.message : err}`);
            postToast('error', `保存失败：${err && err.message ? err.message : err}`);
          });
        break;
      }
      case 'getGachaHistory':
        pumpGachaRecords();
        pushGachaHistory();
        break;
      case 'deleteGachaRecord': {
        const recId = String(cmd.recordId || '');
        if (recId) {
          const store = readStore('gacha_history', { records: [] });
          if (Array.isArray(store.records)) {
            store.records = store.records.filter((x) => x && x.id !== recId);
            writeStore('gacha_history', store);
          }
          pushGachaHistory();
        }
        break;
      }
      case 'clearGachaHistory': {
        const region = getCurrentRegionGroup();
        const store = readStore('gacha_history', { records: [] });
        if (Array.isArray(store.records)) {
          store.records = store.records.filter((x) => x && x.region && x.region !== region);
          writeStore('gacha_history', store);
        }
        pushGachaHistory();
        postToast('info', '已清空当前区服抽卡记录');
        break;
      }
      case 'preloadAssets': {
        const helper = getHelper();
        const scope = cmd.scope === 'all' ? 'all' : 'raid';
        if (!helper || typeof helper.getPreloadAssetManifest !== 'function') {
          postToast('warn', '游戏尚未进入主页，无法读取静态资源清单');
          break;
        }
        try {
          const info = helper.getPreloadAssetManifest(scope);
          if (!info || !info.ok || !Array.isArray(info.urls) || !info.urls.length) {
            const errMsg = (info && info.error) || '未获取到可下载的资源清单';
            addLog('warn', `静态资源预下载未启动：${errMsg}`);
            postToast('warn', errMsg);
            break;
          }
          const b = bridge();
          if (b && typeof b.startNativeAssetPreload === 'function') {
            addLog('info', `已读取 ${info.urls.length} 项资源清单（${scope === 'all' ? '全量' : '战斗/RAID核心'}），开始后台缓存…`);
            b.startNativeAssetPreload(JSON.stringify(info.urls), scope, BRIDGE_NONCE);
          }
        } catch (err) {
          addLog('warn', `读取资源清单失败：${err && err.message ? err.message : err}`);
        }
        break;
      }
      case 'fetchWikiData': {
        const helper = getHelper();
        if (!helper || typeof helper.getWikiData !== 'function') {
          postEvent('wikiData', { ok: false, error: '游戏引擎尚未就绪，请先进入游戏主页' });
          break;
        }
        const expectedAccountKey = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getWikiData())
          .then((data) => {
            if (!data || typeof data !== 'object') throw new Error('未读取到百科数据');
            assertExpectedAccount(helper, expectedAccountKey, '百科刷新');
            saveCompactDualSnapshot(data);
            const dict = getCurrentRegionGroup() === 'jp' ? loadOfficialExactDict() : {};
            const trName = (n) => (dict && dict[n]) ? dict[n] : '';
            const compact = {
              ok: true,
              region: getCurrentRegionGroup(),
              assetHostUrl: data.assetHostUrl || '',
              account: data.account || {},
              characters: (data.characters || []).map((c) => ({
                id: c.id, name: c.name, cnName: trName(c.name), rarity: c.rarity, rarityLabel: c.rarityLabel,
                attr: Number(c.attrCode || (Number.isFinite(Number(c.attr)) ? Number(c.attr) : 0)),
                attrLabel: String(c.attrLabel || (typeof c.attr === 'string' && !/^\d+$/.test(c.attr) ? c.attr : '')),
                statusType: c.statusType, statusTypeLabel: c.statusTypeLabel,
                weaponType: c.weaponType, weaponTypeLabel: c.weaponTypeLabel || c.weaponLabel || '',
                iconPath: c.iconPath || '',
                owned: Boolean(c.owned), level: c.level, maxLevel: c.maxLevel, limitBreak: c.limitBreak || c.exceedLimit,
                hp: c.hp, atk: c.atk, matk: c.matk, def: c.def, mdef: c.mdef, spd: c.spd,
              })),
              summons: (data.summons || []).map((s) => ({
                id: s.id, name: s.name, cnName: trName(s.name), rarity: s.rarity, rarityLabel: s.rarityLabel,
                attr: Number(s.attrCode || (Number.isFinite(Number(s.attr)) ? Number(s.attr) : 0)),
                attrLabel: String(s.attrLabel || (typeof s.attr === 'string' && !/^\d+$/.test(s.attr) ? s.attr : '')),
                iconPath: s.iconPath || '',
                owned: Boolean(s.owned), level: s.level, maxLevel: s.maxLevel, limitBreak: s.limitBreak || s.exceedLimit,
                hp: s.hp, atk: s.atk, matk: s.matk, def: s.def, mdef: s.mdef, spd: s.spd,
              })),
              equipments: (data.equipments || []).slice(0, 800).map((e) => ({
                id: e.id, name: e.name, cnName: trName(e.name), rarity: e.rarity, rarityLabel: e.rarityLabel,
                attr: Number(e.attrCode || (Number.isFinite(Number(e.attr)) ? Number(e.attr) : 0)),
                attrLabel: String(e.attrLabel || (typeof e.attr === 'string' && !/^\d+$/.test(e.attr) ? e.attr : '')),
                weaponType: e.weaponType, weaponTypeLabel: e.weaponTypeLabel || e.weaponLabel || '',
                iconPath: e.iconPath || '',
                owned: Boolean(e.owned), level: e.level, hp: e.hp, atk: e.atk, matk: e.matk,
              })),
              items: (data.items || []).slice(0, 600).map((it) => ({
                id: it.id, type: it.type, name: it.name, cnName: trName(it.name),
                category: it.category || it.typeLabel || '', count: it.count,
                description: it.description || it.desc || '',
                iconPath: it.iconPath || '',
              })),
              pieces: (data.pieces || []).slice(0, 500).map((pc) => ({
                id: pc.id, kind: pc.kind, kindLabel: pc.kindLabel, name: pc.name, cnName: trName(pc.name),
                count: pc.count, ownedUnit: Boolean(pc.ownedUnit), iconPath: pc.iconPath || '',
              })),
              weaponPieces: (data.weaponPieces || []).slice(0, 300),
              rings: (data.ringEffects || data.rings || []).slice(0, 300),
              dualCompare: buildDualComparisonPayload(),
            };
            postEvent('wikiData', { ...compact, expectedAccountKey });
          })
          .catch((err) => {
            postEvent('wikiData', { ok: false, error: String(err && err.message ? err.message : err) });
          });
        break;
      }
      case 'fetchWikiDetail': {
        const helper = getHelper();
        if (!helper || typeof helper.getWikiDetail !== 'function') break;
        const expectedAccountKey = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.getWikiDetail(String(cmd.kind || 'character'), Number(cmd.id) || 0))
          .then((detail) => postEvent('wikiDetail', { expectedAccountKey, ok: true, kind: cmd.kind, id: cmd.id, detail }))
          .catch((err) => postEvent('wikiDetail', { ok: false, error: String(err && err.message ? err.message : err) }));
        break;
      }
      case 'searchWikiEffect': {
        const helper = getHelper();
        if (!helper || typeof helper.searchWikiByEffect !== 'function') break;
        const expectedAccountKey = getAccountContext(helper).expectedAccountKey;
        Promise.resolve()
          .then(() => helper.searchWikiByEffect(String(cmd.query || '')))
          .then((res) => postEvent('wikiEffectSearch', { expectedAccountKey, ok: true, query: cmd.query, result: res }))
          .catch((err) => postEvent('wikiEffectSearch', { ok: false, error: String(err && err.message ? err.message : err) }));
        break;
      }
      case 'getDualCompare':
        postEvent('dualCompare', buildDualComparisonPayload());
        break;
      case 'stop':
        if (running.active) {
          running.stopping = true;
          const hStop = getHelper();
          if (hStop && typeof hStop.requestStop === 'function') {
            try { hStop.requestStop(); } catch {}
          }
          running.progressText = '正在安全停止当前任务…';
          pushRunning();
          addLog('warn', '收到停止指令，已阻断后续请求，将在当前在途步骤完成后安全停止…');
        }
        break;
      case 'teleport': {
        const target = String(cmd.target || 'HOME');
        runGuardedQuickAction(`传送至 ${target}`, 'teleport', async (helper) => {
          if (typeof helper.navigateTo === 'function') {
            await helper.navigateTo(target);
            addLog('info', `已传送至：${target}`);
          }
        });
        break;
      }
      case 'goHome':
        runGuardedQuickAction('切回主页', 'goHome', async (helper) => {
          if (typeof helper.navigateTo === 'function') {
            await helper.navigateTo('HOME');
            addLog('info', '已尝试切回游戏主页');
          }
        });
        break;
      case 'refreshSnapshot':
        pushSnapshot();
        pushRunning();
        break;
      case 'fitCanvas':
        applyInnerPureCanvas();
        break;
      default:
        break;
    }
  }

  // Command poller (only active inside a real Cocos game frame)
  setInterval(() => {
    try {
      if (!hasCocosRuntimeOrDom()) return;
      const b = bridge();
      if (!b || typeof b.pollCommand !== 'function') return;
      for (let i = 0; i < 5; i++) {
        const raw = b.pollCommand(BRIDGE_NONCE);
        if (!raw) break;
        const cmd = JSON.parse(raw);
        handleCommand(cmd);
      }
    } catch {}
  }, 350);

  setInterval(() => pushSnapshot(), 2500);
  setInterval(() => {
    if (!hasCocosRuntimeOrDom()) return;
    pumpGachaRecords();
    if (autoReclaimMemoryEnabled && !running.active) {
      performMemoryReclaim(false);
    }
    // Lightweight watchdog: if foreground game frame is stuck in loading > 150s while autoReconnect enabled
    try {
      const isVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
      const h = getHelper();
      if (isVisible && autoReconnectEnabled && h && typeof h.getSnapshot === 'function') {
        const s = h.getSnapshot();
        const isStuck = !s || (!s.ready && s.place && (s.place.key === 'LOADING' || s.place.key === 'BOOT'));
        if (isStuck) {
          if (!reconnectState.stalledSince) reconnectState.stalledSince = Date.now();
          else if (Date.now() - reconnectState.stalledSince > 150000) {
            reconnectState.stalledSince = 0;
            triggerControlledReconnect('页面加载停滞超过 150 秒');
          }
        } else {
          reconnectState.stalledSince = 0;
        }
      } else {
        reconnectState.stalledSince = 0;
      }
    } catch {}
  }, 15000);
  setInterval(() => {
    if (hasCocosRuntimeOrDom()) applyInnerPureCanvas();
  }, 1500);
  window.addEventListener('resize', () => applyInnerPureCanvas());
  window.addEventListener('scroll', () => {
    try {
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    } catch {}
  }, { passive: true });
  // Prevent dragging black margins from scrolling the game viewport away on mobile WebView
  if (document && typeof document.addEventListener === 'function') {
    document.addEventListener('touchmove', (e) => {
      try {
        const t = e && e.target;
        if (!t || (t.id !== 'GameCanvas' && t.tagName !== 'CANVAS')) {
          if (e.cancelable) e.preventDefault();
        }
      } catch {}
    }, { passive: false });
  }

  // Initial bootstrap & auto-apply saved offline i18n (JP editions only)
  setTimeout(() => {
    if (!hasCocosRuntimeOrDom()) return;
    applyInnerPureCanvas();
    try {
      const b = bridge();
      if (b && typeof b.getSavedConfig === 'function') {
        const saved = JSON.parse(b.getSavedConfig(BRIDGE_NONCE) || '{}');
        const isJp = /^jp_/i.test(String((saved && saved.siteEdition) || ''));
        if (saved && saved.cnPatchEnabled && isJp) {
          applyI18n(true);
        }
        if (saved && saved.powerSaverMode) {
          applyPowerSaver(true);
        }
        if (saved && saved.muted) {
          applyGameMute(true);
        }
        if (saved && typeof saved.autoReclaimMemory === 'boolean') {
          autoReclaimMemoryEnabled = saved.autoReclaimMemory;
        }
        if (saved && typeof saved.autoReconnect === 'boolean') {
          autoReconnectEnabled = saved.autoReconnect;
        }
      }
      const hInit = getHelper();
      if (hInit && typeof hInit.installGachaObserver === 'function') {
        hInit.installGachaObserver();
      }
    } catch {}
    pushSnapshot();
    pushRunning();
    pushDailyQuota();
    pushReconnectStatus();
    addLog('success', '神绊双服安卓引擎已就绪（日服 DMM/FANZA + 台服 EROLABS 统一内核 · 收藏扫荡 / 内存回收 / 每日配额 / 静音挂机 / 抽卡与百科已启用）');
  }, 900);
})();
