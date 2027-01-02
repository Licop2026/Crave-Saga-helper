'use strict';

const {
  app,
  BrowserWindow,
  WebContentsView,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  net: electronNet,
  Notification,
  safeStorage,
  screen,
  session,
  shell,
  powerSaveBlocker,
} = require('electron');
const crypto = require('crypto');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { createUpdater, getRuntimeInfo, markRuntimeHealthy } = require('./updater');
const { createAssetCacheManager } = require('./asset-cache');
const reconnect = require('./reconnect');
const { classifyFault, createRunBudget, buildActionPreview } = require('./safety-guard');
const { evaluateRingBatch, computeBatchOvershoot, compareRingAbilities } = require('./ring-matcher');
const {
  recommendSmartDecks,
  evaluateCustomDeck,
  simulateBossBattle,
  optimizeTurnPlan,
  compareDraftMetrics,
  suggestSpeedFixes,
} = require('./smart-deck-engine');
const {
  buildRegionalSnapshot,
  computeDualServerComparison,
  estimateDailyGemIncome,
  calculateGemPlan,
} = require('./dual-compare');
const {
  makeAccountLedgerKey,
  getOrCreateDailyUsage,
  beginPendingConsumption,
  clearPendingConsumption,
  getPendingConsumptions,
  recordDailyConsumption,
  mergeRunWithDailyCaps,
  recordResourceBalanceSnapshot,
  summarizeAccountLedger,
  appendGachaRecord,
  summarizeGachaHistory,
  exportGachaCsv,
} = require('./ledger-activity');
const { toSimplifiedZh } = require('./zh-convert');
const {
  EXACT_DICT,
  REGEX_RULES,
  LLM_GLOSSARY_PROMPT,
  normalizeCnTranslation,
  mergeCustomGlossary,
  protectGlossaryTerms,
  restoreGlossaryTerms,
  buildDynamicLlmPrompt,
} = require('./i18n-dict');

const {
  APP_DISPLAY_NAME,
  EDITIONS,
  EDITION_LIST,
  DEFAULT_EDITION,
  EROLABS_PRESET_LIST,
  DEFAULT_ENTRY_URL,
  ALLOWED_POPUP_HOST_RE,
  DMM_HOST_RE,
  EROLABS_HOST_RE,
  GAME_CLIENT_URL_RE,
  JP_DEFAULT_TASKS,
  TW_DEFAULT_TASKS,
  normalizeEditionId,
  getEditionMeta,
  getRegionGroup,
  normalizeEntryUrl,
  deriveLoginUrl,
  getEntryUrlForEdition,
  getPartitionForSlot,
} = require('./region-config');

const ALLOWED_LOCAL_RENDERER_DIR = path.resolve(__dirname, 'renderer');
const ALLOWED_GAME_CLIENT_HOST_RE = /(^|\.)(crave-saga\.jp|crave-saga\.com|crave-saga\.net|cravesaga\.jp|cravesaga\.com|ero-labs\.com|ero-labs\.cloud|erolabs\.cloud|erolabsshare\.net|dmm\.co\.jp|dmm\.com|dmmgames\.com|fanza\.co\.jp)$/i;
const ALLOWED_NAVIGATION_EXTRA_HOST_RE = /(^|\.)(cloudflare\.com|challenges\.cloudflare\.com|hcaptcha\.com|recaptcha\.net|google\.com|gstatic\.com|apple\.com|twitter\.com|x\.com|line\.me)$/i;
const ALLOWED_EXTERNAL_LINK_HOST_RE = /(^|\.)(crave-saga\.jp|crave-saga\.com|crave-saga\.net|cravesaga\.jp|cravesaga\.com|ero-labs\.com|ero-labs\.cloud|erolabs\.cloud|erolabsshare\.net|dmm\.co\.jp|dmm\.com|dmmgames\.com|fanza\.co\.jp|github\.com|x\.com|twitter\.com)$/i;

const IPC_PAGE_ALLOWLIST = {
  'logs.html': new Set(['helper:get-state', 'helper:clear-logs']),
  'party-status.html': new Set(['helper:get-state', 'helper:get-party-status', 'helper:set-party-status-ontop']),
  'smart-deck.html': new Set([
    'smart-deck:get-meta',
    'smart-deck:load-roster',
    'smart-deck:recommend',
    'smart-deck:evaluate-custom',
    'smart-deck:compare-draft',
    'smart-deck:suggest-speed',
    'smart-deck:simulate-boss',
    'smart-deck:optimize-turns',
    'smart-deck:apply-plan',
    'wiki:get-icon',
  ]),
};

function isTrustedLocalIpcEvent(event, channel = '') {
  // Direct in-memory unit-test invocations pass event === null or undefined
  if (event === null || event === undefined) return true;
  if (typeof event !== 'object') return false;
  // Production IPC events MUST carry a valid top-level local renderer senderFrame (never allow missing senderFrame!)
  const frame = event.senderFrame;
  if (!frame || typeof frame !== 'object') return false;
  if (frame.top && frame.top !== frame) return false;
  const rawUrl = String(frame.url || '');
  if (!rawUrl.startsWith('file://')) return false;
  let pageName = '';
  try {
    const filePath = decodeURIComponent(new URL(rawUrl).pathname);
    const normalized = process.platform === 'win32' && /^\/[A-Za-z]:/.test(filePath)
      ? path.resolve(filePath.slice(1))
      : path.resolve(filePath);
    const rel = path.relative(ALLOWED_LOCAL_RENDERER_DIR, normalized);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
    pageName = path.basename(normalized).toLowerCase();
  } catch {
    return false;
  }

  const ch = String(channel || '');
  if (pageName === 'index.html') {
    return ch.startsWith('helper:') || ch === 'wiki:get-icon' || ch === '';
  }
  if (pageName === 'wiki.html') {
    return ch.startsWith('wiki:') || ch === '';
  }
  if (IPC_PAGE_ALLOWLIST[pageName]) {
    return IPC_PAGE_ALLOWLIST[pageName].has(ch);
  }
  return false;
}

if (ipcMain && typeof ipcMain.handle === 'function') {
  const rawIpcHandle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) =>
    rawIpcHandle(channel, (event, ...args) => {
      if (!isTrustedLocalIpcEvent(event, channel)) {
        throw new Error(`拒绝非受信任来源调用 IPC (${channel})`);
      }
      return listener(event, ...args);
    });
}

function isAllowedGameNavigationUrl(rawUrl, { allowConfiguredCustom = true } = {}) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    if (!host) return false;
    if (
      ALLOWED_POPUP_HOST_RE.test(host) ||
      ALLOWED_GAME_CLIENT_HOST_RE.test(host) ||
      ALLOWED_NAVIGATION_EXTRA_HOST_RE.test(host)
    ) {
      return true;
    }
    if (allowConfiguredCustom && config && config.twEntryUrl) {
      try {
        const customUrl = new URL(config.twEntryUrl);
        if (customUrl.protocol === 'https:' && !customUrl.username && !customUrl.password) {
          const customHost = customUrl.hostname.toLowerCase();
          if (customHost && host === customHost) return true;
        }
      } catch {}
    }
    return false;
  } catch {
    return false;
  }
}

function isAllowedExternalLinkUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    return ALLOWED_EXTERNAL_LINK_HOST_RE.test(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isAllowedWikiAssetUrl(parsed, allowedOrigin = '') {
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) return false;
  if (allowedOrigin && parsed.origin === allowedOrigin) return true;
  const host = parsed.hostname.toLowerCase();
  return Boolean(host && (ALLOWED_POPUP_HOST_RE.test(host) || ALLOWED_GAME_CLIENT_HOST_RE.test(host)));
}

function getSlotEdition(slotId) {
  const sid = normalizeSlotId(slotId);
  const profile = getSlotProfile(sid);
  const fallback = sid === 2 || sid === 4 ? 'jp_r18' : DEFAULT_EDITION;
  return normalizeEditionId((profile && profile.edition) || fallback);
}

function getSlotRegion(slotId) {
  return getRegionGroup(getSlotEdition(slotId)); // 'jp' | 'tw'
}

function getSlotPartition(slotId) {
  return getPartitionForSlot(getSlotEdition(slotId), slotId);
}

function getTwConfiguredEntryUrl() {
  const raw = config && config.twEntryUrl ? String(config.twEntryUrl).trim() : '';
  if (!raw) return DEFAULT_ENTRY_URL;
  const normalized = normalizeEntryUrl(raw, DEFAULT_ENTRY_URL);
  if (DMM_HOST_RE.test(normalized)) return DEFAULT_ENTRY_URL;
  return normalized;
}

function getGameEntryUrl(slotId = 1) {
  const ed = getSlotEdition(slotId);
  const meta = getEditionMeta(ed);
  if (meta.region === 'jp') return meta.entryUrl;
  // For tw_com/tw_cloud, respect explicit custom mirror only if user entered a non-preset non-DMM URL
  const custom = config && config.twEntryUrl ? String(config.twEntryUrl).trim() : '';
  if (custom && !DMM_HOST_RE.test(custom)) {
    const normalized = normalizeEntryUrl(custom, meta.entryUrl);
    const isPreset = normalized === EDITIONS.tw_com.entryUrl || normalized === EDITIONS.tw_cloud.entryUrl;
    if (!isPreset) return normalized;
  }
  return meta.entryUrl;
}

function getGameLoginUrl(slotId = 1) {
  const ed = getSlotEdition(slotId);
  return deriveLoginUrl(getGameEntryUrl(slotId), ed);
}

function getEditionLabel(slotId = 1) {
  return getEditionMeta(getSlotEdition(slotId)).label;
}

const ALL_SLOTS = [1, 2, 3, 4];

const TOPBAR_HEIGHT = 48;
const DUAL_BAR_HEIGHT = 34;
const DUAL_DIVIDER_WIDTH = 2;
const DEFAULT_PANEL_WIDTH = 416;
const MIN_PANEL_WIDTH = 340;
const MAX_PANEL_WIDTH = 620;

function getPanelWidth() {
  const raw = Number(config && config.panelWidth);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_PANEL_WIDTH;
  return Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, Math.round(raw)));
}

// Block hanging 3rd-party ad/tracker domains on DMM that stall TLS handshakes & window.onload
const BLOCKED_AD_TRACKERS =
  /(googletagmanager\.com|analytics\.google\.com|doubleclick\.net|googlesyndication\.com|googleadservices\.com|s\.yimg\.jp|unpkg\.com\/web-vitals|ssgtm\.trac\.i3\.dmm\.com|criteo\.com|facebook\.net|facebook\.com\/tr|bat\.bing\.com|smartnews-ads\.com|shinobi\.jp|healthroundprince\.com|bzrcdn\.openai\.com|bzr\.openai\.com|zetacx\.net|gsspat\.jp|bance\.jp|yahoo\.co\.jp\/rt|yahoo\.co\.jp\/pagead|analytics\.twitter\.com|t\.co\/1?\/?i\/adsct|tr\.line\.me)/i;

const IS_HARDENED = Boolean(global.__CS_VAULT__ && global.__CS_VAULT__.hardened);
const ENGINE_BRIDGE_CODE =
  global.__CS_VAULT__ && typeof global.__CS_VAULT__.readText === 'function'
    ? global.__CS_VAULT__.readText('src/engine-bridge.js')
    : fs.readFileSync(path.join(__dirname, 'engine-bridge.js'), 'utf8');

const DEFAULT_TASKS = { ...TW_DEFAULT_TASKS };

const DEFAULT_OPTIONS = {
  // Daily options
  trainingScope: 'all', // 'all' | 'gold'
  trainingLimit: 10,
  growthAttrJp: 0,
  growthAttrTw: 0,
  onlyZeroAp: false,
  apReserve: 0,
  dailyUseApPotion: false,
  dailyApLimitedOnly: true,
  maxApPotions: 5,
  deckId: 0,
  allowSkipTickets: false,
  harvestAutoReceive: true,
  harvestAutoReplant: true,
  claimEventMissions: false,
  allowApOverflow: false,
  skipPresentStamina: true,

  // Story mining options
  miningCategories: ['character', 'summon', 'main', 'side', 'event'],
  miningLimit: 25,

  // Quest auto-push options
  pushTarget: 'main_normal', // 'main_normal' | 'main_hard' | 'event' | 'repeat_stage' | 'event_repeat' | 'weapon_repeat'
  pushEventId: 0,
  pushApBoostMult: 6, // 1 | 4 | 6 (auto-downgrades by current AP)
  repeatStageId: 0,
  repeatStageSource: 'event',
  pushMaxStages: 15,
  pushDeckStrategy: 'counter', // 'counter' | 'last' | 'fixed'
  pushDeckId: 0,
  pushFriendAttr: 0, // 0 = auto match deck attr; 1..6 = Fire/Water/Wind/Earth/Light/Dark
  pushUseApPotion: false,
  pushApLimitedOnly: true,
  pushMaxApPotions: 5,

  // RAID auto-farm options
  raidCategory: 'auto', // 'auto' | 'event' | 'regular'
  raidMode: 'rescue', // 'rescue' | 'host' | 'both'
  raidMaxBattles: 20,
  raidDifficulties: [20, 30, 40, 41, 50, 60],
  raidRescueSource: 'all', // 'all' | 'guild' | 'friend'
  raidMaxEntryCount: 0, // 0 = unlimited; e.g. 5 -> only join rooms with < 5 players (0-4)
  raidMinBossHpPct: 0, // 0 = unlimited; e.g. 50 -> only join rooms with Boss HP >= 50%
  raidHostAttr: 0,
  raidAutoRescue: true,
  raidRescueScope: 'all', // 'all' | 'guild' | 'friend'
  raidSwitchTurn: 0, // 0 = fight till end; 1/2/3 = background switch after N turns
  raidDeckStrategy: 'last', // 'last' | 'counter' | 'fixed'
  raidDeckId: 0,
  raidFriendAttr: 0, // 0 = auto match deck attr; 1..6 = Fire/Water/Wind/Earth/Light/Dark
  raidFollowGameBossFilter: true, // Preserve in-game Boss enemyIds filter instead of clearing it
  raidUseBpPotion: false,
  raidBpLimitedOnly: true,
  raidMaxBpPotions: 5,
  raidUseApPotion: false,
  raidApLimitedOnly: true,
  raidMaxApPotions: 3,
  raidMaxDurationMin: 0, // 0 = unlimited; stop RAID loop after N minutes
  raidMaxConsecutiveLosses: 0, // 0 = unlimited; stop RAID loop after N consecutive losses/wipes
  raidRelayMode: 'off', // 'off' | 'prefer' | 'only' (multi-slot same-region host->follower relay)
  raidBossDecks: {}, // raid:event:<id> / raid:regular:<id> or legacy name, stage ID, attr:<n>

  // Unified per-run consumption caps (0 = follow individual module limit)
  runMaxApPotions: 0,
  runMaxBpPotions: 0,
  runMaxSkipTickets: 0,
  runMaxGold: 0,

  // Unified daily global consumption caps shared across all modules per account (0 = unlimited)
  dailyMaxApPotions: 0,
  dailyMaxBpPotions: 0,
  dailyMaxSkipTickets: 0,
  dailyMaxGold: 0,

  // New Ring Forging (draw & install) options
  ringUnitType: 'character', // 'character' | 'summon'
  ringBookKey: '', // "itemType:itemId"
  ringBatchSize: 50, // 10 | 50 | 100 | 999
  ringMaxDraws: 100,
  ringDrawAll: false,
  ringStopMinRank: 0, // 0 = no stop by rank; 3/4 = stop when rank >= N
  ringStopKeyword: '', // comma-separated effect name keywords to stop on
  ringStopMatchMode: 'any', // 'any' | 'all'
  ringStopMinValue: 0, // 0 = disabled; minimum numeric value threshold
  equipSaleMaxRarity: 2, // 1=N, 2=N+R (default safe), 3=N+R+SR (never SSR+)
  equipOrgMinDuplicates: 2,
  equipOrgKeepCopies: 1,
};

const DEFAULT_CONFIG = {
  uiVersion: 24,
  theme: 'light', // 'light' | 'dark'
  panelWidth: DEFAULT_PANEL_WIDTH,
  miniMode: false,
  globalStopShortcut: 'CommandOrControl+Shift+S',
  edition: 'tw_com', // Slot 1 edition: 'tw_com' | 'tw_cloud' | 'jp_r18' | 'jp_all'
  twEntryUrl: DEFAULT_ENTRY_URL, // Optional custom EROLABS mirror URL
  raidReconnect: false,
  twAutoEnterGame: true, // Auto-click "开始线上游戏" on logged-in EROLABS game page
  proxyMode: 'system', // Legacy/fallback
  proxyRules: '',
  proxyJp: { mode: 'system', rules: '' },
  proxyTw: { mode: 'system', rules: '' },
  assetCacheEnabled: true, // Local persistent static asset cache shared by all accounts
  pureCanvas: true,
  rawPageZoom: 1, // Page zoom factor (0.5 - 1.5) when pureCanvas is false (non-pure mode)
  powerSaverMode: false, // 15fps frame-rate cap for multi-account AFK power saving
  dualMode: false,
  slotCount: 1, // 1 = 单开, 2 = 双开, 3 = 三开, 4 = 四开
  activeSlot: 1,
  muted: false, // Slot 1 mute state
  activeTab: 'daily', // 'daily' | 'push' | 'raid' | 'mining' | 'ring' | 'deck'
  deckPresets: [], // Privacy-safe local deck presets (template IDs only, never any Cd)
  deckSnapshots: [], // Auto-saved deck snapshots before destructive overwrite
  cnPatchEnabled: true, // Runtime Cocos UI localization (automatically applies ONLY to JP slots!)
  cnProvider: 'free', // 'offline' | 'free' | 'openai'
  cnApiBaseUrl: 'https://api.openai.com/v1',
  cnApiKey: '',
  cnApiKeyOrigin: '', // Canonical origin (protocol//host) bound to cnApiKey
  cnApiAllowLocalHttp: false, // Explicit opt-in for localhost/127.0.0.1 HTTP dev endpoints
  cnApiModel: 'gpt-4o-mini',
  humanizedDelay: true, // Anti-ban randomized pacing between automated requests
  desktopNotifyEnabled: true, // System native desktop notifications when background/minimized
  autoGuardEnabled: false,
  autoGuardIntervalMin: 60, // 30 | 60 | 120 | 180
  autoGuardExpedition: true,
  autoGuardDailyAp: false,
  autoGuardRaidRp: false,
  tasks: { ...TW_DEFAULT_TASKS }, // Slot 1 tasks
  options: { ...DEFAULT_OPTIONS }, // Slot 1 options
  slot2: {
    edition: 'jp_r18', // Default Slot 2 to JP R18 so dual-server mix works out of the box!
    muted: true,
    tasks: { ...JP_DEFAULT_TASKS },
    options: { ...DEFAULT_OPTIONS },
  },
  slot3: {
    edition: 'tw_com',
    muted: true,
    tasks: { ...TW_DEFAULT_TASKS },
    options: { ...DEFAULT_OPTIONS },
  },
  slot4: {
    edition: 'jp_r18',
    muted: true,
    tasks: { ...JP_DEFAULT_TASKS },
    options: { ...DEFAULT_OPTIONS },
  },
};

function makeEmptySnapshot(label = '等待进入游戏页面…') {
  return {
    connected: false,
    frameFound: false,
    pageUrl: '',
    ready: false,
    loggedIn: false,
    place: { key: 'DISCONNECTED', label, inGame: false },
    player: null,
    badges: null,
    decks: [],
  };
}

function makeEmptyRunningState() {
  return {
    running: false,
    stopping: false,
    mode: null, // 'daily' | 'push' | 'raid' | 'mining'
    currentTask: null,
    progressText: '',
    taskStatuses: {},
    lastFault: null,
  };
}

let mainWindow = null;
let wikiWindow = null;
let smartDeckWindow = null;
const smartDeckRosterCache = new Map();
let logWindow = null;
let partyStatusWindow = null;
let config = null;
let logs = [];
let pollTimer = null;
let blockerId = null;
let autoGuardTimer = null;
let autoGuardNextAt = 0;
let autoGuardTickInFlight = false;
let updater = null;
let assetCache = null;

// Runtime Cocos i18n translation cache & scheduler
let translationCache = {};
let i18nConfigRevision = 1;
let i18nSaveTimer = null;
const i18nInFlight = new Set();
let i18nBusy = false;

function getTranslationCachePath() {
  return path.join(app.getPath('userData'), 'translation-cache.json');
}

let customGlossary = {};
let twOfficialMasters = null;
let officialJpZhDict = {};

function getCustomGlossaryPath() {
  return path.join(app.getPath('userData'), 'custom-glossary.json');
}

function getTwOfficialMastersPath() {
  return path.join(app.getPath('userData'), 'tw-official-masters.json');
}

function getOfficialJpZhDictPath() {
  return path.join(app.getPath('userData'), 'official-jp-zh-dict.json');
}

function writeJsonAtomicSafe(filePath, data) {
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
    return true;
  } catch {
    return false;
  }
}

function loadOfficialI18nData() {
  const merged = {};
  try {
    const bundledPath = path.join(__dirname, 'official-jp-zh-bundled.json');
    const rawBundled = JSON.parse(fs.readFileSync(bundledPath, 'utf8'));
    if (rawBundled && typeof rawBundled === 'object' && !Array.isArray(rawBundled)) {
      Object.assign(merged, rawBundled);
    }
  } catch {}
  try {
    const rawTw = JSON.parse(fs.readFileSync(getTwOfficialMastersPath(), 'utf8'));
    if (rawTw && typeof rawTw === 'object' && rawTw.tables && typeof rawTw.tables === 'object') {
      twOfficialMasters = rawTw;
    }
  } catch {}
  try {
    const rawDict = JSON.parse(fs.readFileSync(getOfficialJpZhDictPath(), 'utf8'));
    if (rawDict && typeof rawDict === 'object' && !Array.isArray(rawDict)) {
      Object.assign(merged, rawDict);
    }
  } catch {}
  officialJpZhDict = merged;
}

function alignOfficialJpZhFromTables(jpTables, twTables) {
  if (!jpTables || !twTables) return 0;
  let added = 0;
  const next = { ...officialJpZhDict };
  for (const [tableName, jpMap] of Object.entries(jpTables)) {
    const twMap = twTables[tableName];
    if (!jpMap || !twMap || typeof jpMap !== 'object' || typeof twMap !== 'object') continue;
    for (const [id, jpRaw] of Object.entries(jpMap)) {
      const twRaw = twMap[id];
      if (!jpRaw || !twRaw) continue;
      const jpKey = String(jpRaw).trim();
      const zhVal = toSimplifiedZh(String(twRaw).trim());
      if (!jpKey || !zhVal || jpKey === zhVal) continue;
      if (next[jpKey] !== zhVal) {
        next[jpKey] = zhVal;
        added++;
      }
    }
  }
  if (added > 0) {
    officialJpZhDict = next;
    writeJsonAtomicSafe(getOfficialJpZhDictPath(), officialJpZhDict);
    // Upgrade any previously machine-translated cache entries with official TW/CN translations!
    let upgradedCache = 0;
    for (const [jpKey, zhVal] of Object.entries(officialJpZhDict)) {
      if (translationCache[jpKey] && translationCache[jpKey] !== zhVal) {
        translationCache[jpKey] = zhVal;
        upgradedCache++;
      }
    }
    if (upgradedCache > 0) scheduleSaveTranslationCache();
    i18nConfigRevision++;
  }
  return added;
}

function getMergedExactDict() {
  return { ...EXACT_DICT, ...officialJpZhDict, ...customGlossary };
}

function loadCustomGlossary() {
  try {
    const raw = JSON.parse(fs.readFileSync(getCustomGlossaryPath(), 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      customGlossary = { ...raw };
      mergeCustomGlossary(customGlossary);
      return;
    }
  } catch {}
  customGlossary = {};
}

function saveCustomGlossary(nextMap) {
  const clean = {};
  if (nextMap && typeof nextMap === 'object' && !Array.isArray(nextMap)) {
    for (const [k, v] of Object.entries(nextMap)) {
      const key = String(k || '').trim();
      const val = String(v || '').trim();
      if (key && val) clean[key] = val;
    }
  }
  customGlossary = clean;
  mergeCustomGlossary(customGlossary);
  try {
    fs.mkdirSync(path.dirname(getCustomGlossaryPath()), { recursive: true });
    const file = getCustomGlossaryPath();
    const tmp = file + '.tmp-' + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(customGlossary, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {}
  i18nConfigRevision++;
  return customGlossary;
}

function loadTranslationCache() {
  loadCustomGlossary();
  loadOfficialI18nData();
  try {
    const raw = JSON.parse(fs.readFileSync(getTranslationCachePath(), 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      translationCache = raw;
      // Upgrade any stale machine-translated cache entries with official TW/CN simplified names!
      let upgraded = 0;
      for (const [jpKey, zhVal] of Object.entries(officialJpZhDict)) {
        if (translationCache[jpKey] && translationCache[jpKey] !== zhVal) {
          translationCache[jpKey] = zhVal;
          upgraded++;
        }
      }
      if (upgraded > 0) scheduleSaveTranslationCache();
      return;
    }
  } catch {}
  translationCache = {};
}

function scheduleSaveTranslationCache() {
  if (i18nSaveTimer) return;
  i18nSaveTimer = setTimeout(() => {
    i18nSaveTimer = null;
    try {
      fs.writeFileSync(getTranslationCachePath(), JSON.stringify(translationCache, null, 2), 'utf8');
    } catch {}
  }, 1500);
}

const anonProxySignatureByRegion = { tw: '', jp: '' };

async function getAnonymousProxySession(regionGroup = 'tw') {
  const rg = regionGroup === 'jp' ? 'jp' : 'tw';
  const anonSession = session.fromPartition(`anon-proxy-${rg}`);
  try {
    const cfg = getRegionProxyConfig(rg);
    const sig = `${cfg.mode}|${cfg.rules}`;
    if (anonProxySignatureByRegion[rg] !== sig) {
      await applyProxyToSingleSession(anonSession, rg, false);
      anonProxySignatureByRegion[rg] = sig;
    }
  } catch {}
  return anonSession;
}

function normalizeApiOrigin(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return '';
    return u.origin.toLowerCase();
  } catch {
    return '';
  }
}

function isLocalLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

function validateCnApiEndpoint(rawUrl, allowLocalHttp = false) {
  const s = String(rawUrl || '').trim();
  if (!s) return { ok: false, error: '自定义大模型 API 地址未填写' };
  let u;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, error: '自定义大模型 API 地址格式无效' };
  }
  if (u.username || u.password) {
    return { ok: false, error: 'API 地址不应包含内嵌账号密码' };
  }
  if (u.protocol === 'https:') {
    return { ok: true, origin: u.origin.toLowerCase(), url: u.toString() };
  }
  if (u.protocol === 'http:') {
    if (allowLocalHttp === true && isLocalLoopbackHost(u.hostname)) {
      return { ok: true, origin: u.origin.toLowerCase(), url: u.toString(), isLocalHttp: true };
    }
    return {
      ok: false,
      error: isLocalLoopbackHost(u.hostname)
        ? '本机 HTTP 翻译接口需要明确开启「允许本机 HTTP」授权后才能发送密钥'
        : '出于安全考虑，禁止通过非加密外部 HTTP 地址发送翻译 API 密钥，请改用 HTTPS',
    };
  }
  return { ok: false, error: '仅支持 HTTPS 翻译接口地址' };
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const { rejectCrossOriginRedirect, ...fetchOpts } = options || {};
  try {
    // Privacy guard: use an anonymous cookie-free proxy session (never the game account's persistent partition)
    const activeEd = getSlotEdition(config ? config.activeSlot : 1);
    const rg = String(activeEd || '').startsWith('jp') ? 'jp' : 'tw';
    const netSession = await getAnonymousProxySession(rg);
    const fetchFn = netSession && typeof netSession.fetch === 'function' ? netSession.fetch.bind(netSession) : electronNet.fetch;
    const reqInit = {
      ...fetchOpts,
      credentials: 'omit',
      signal: controller.signal,
      ...(rejectCrossOriginRedirect ? { redirect: 'manual' } : {}),
    };
    const res = await fetchFn(url, reqInit);
    if (rejectCrossOriginRedirect && res && res.status >= 300 && res.status < 400) {
      const loc = res.headers && typeof res.headers.get === 'function' ? res.headers.get('location') : '';
      const reqOrigin = normalizeApiOrigin(url);
      const locOrigin = loc ? normalizeApiOrigin(new URL(loc, url).toString()) : '';
      if (!locOrigin || locOrigin !== reqOrigin) {
        throw new Error('翻译接口发生跨来源重定向，已阻止转发 API 密钥');
      }
      throw new Error(`翻译接口返回重定向 (HTTP ${res.status})，请直接填写最终地址`);
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function fetchJsonDirectWithTimeout(url, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    // Use Node's native https.get so it bypasses OS/Clash HTTP proxy and uses the user's clean direct IP
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          Accept: 'application/json',
        },
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          try {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve(JSON.parse(text));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
  });
}

function splitLongText(text, maxLen = 380) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLen) return [trimmed];

  const chunks = [];
  let buf = '';
  const pushPiece = (piece) => {
    if (!piece) return;
    if (piece.length <= maxLen) {
      if (buf && buf.length + piece.length + 1 > maxLen) {
        chunks.push(buf);
        buf = piece;
      } else {
        buf = buf ? `${buf}\n${piece}` : piece;
      }
      return;
    }
    if (buf) {
      chunks.push(buf);
      buf = '';
    }
    // Single line exceeds maxLen: split cleanly on Japanese sentence endings or hard width
    const sentences = piece.match(/[^。！？!?]+[。！？!?]?/g) || [piece];
    let sbuf = '';
    for (const s of sentences) {
      if (s.length > maxLen) {
        if (sbuf) {
          chunks.push(sbuf);
          sbuf = '';
        }
        for (let i = 0; i < s.length; i += maxLen) {
          chunks.push(s.slice(i, i + maxLen));
        }
      } else if (sbuf && sbuf.length + s.length > maxLen) {
        chunks.push(sbuf);
        sbuf = s;
      } else {
        sbuf += s;
      }
    }
    if (sbuf) chunks.push(sbuf);
  };

  for (const line of trimmed.split('\n')) {
    pushPiece(line);
  }
  if (buf) chunks.push(buf);
  return chunks;
}

async function translateSingleMyMemory(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';
  // MyMemory GET supports up to ~500 chars per request; split long multi-line texts cleanly
  const chunks = splitLongText(trimmed, 380);

  const outParts = [];
  for (const part of chunks) {
    const url =
      'https://api.mymemory.translated.net/get?langpair=ja|zh-CN&q=' +
      encodeURIComponent(part);
    let data = null;
    try {
      data = await fetchJsonDirectWithTimeout(url, 10000);
    } catch {
      try {
        data = await fetchJsonWithTimeout(url, { method: 'GET' }, 10000);
      } catch {}
    }
    const raw =
      data &&
      data.responseData &&
      typeof data.responseData.translatedText === 'string' &&
      !data.quotaFinished &&
      !/MYMEMORY WARNING/i.test(data.responseData.translatedText)
        ? decodeHtmlEntities(data.responseData.translatedText).trim()
        : '';
    if (!raw) return '';
    outParts.push(raw);
  }
  return normalizeCnTranslation(outParts.join('\n'));
}

let googleBlockedUntil = 0;

async function translateSingleFree(text) {
  const { text: protectedText, placeholders } = protectGlossaryTerms(text);
  const finish = (raw) => normalizeCnTranslation(restoreGlossaryTerms(raw, placeholders));

  const now = Date.now();
  if (now >= googleBlockedUntil) {
    const chunks = splitLongText(protectedText, 1200);
    const outParts = [];
    let ok = chunks.length > 0;
    for (const part of chunks) {
      const body = `q=${encodeURIComponent(part)}`;
      const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=ja&tl=zh-CN&dt=t';
      try {
        const data = await fetchJsonWithTimeout(
          url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body,
          },
          10000
        );
        if (Array.isArray(data) && Array.isArray(data[0])) {
          const zh = data[0].map((seg) => (Array.isArray(seg) ? seg[0] || '' : '')).join('').trim();
          if (zh) {
            outParts.push(zh);
            continue;
          }
        }
        ok = false;
        break;
      } catch {
        // Google often returns 302 /sorry on shared VPN IPs; cool down for 5 min and use MyMemory Direct
        googleBlockedUntil = Date.now() + 5 * 60 * 1000;
        ok = false;
        break;
      }
    }
    if (ok && outParts.length === chunks.length) {
      return finish(outParts.join('\n'));
    }
  }
  const mm = await translateSingleMyMemory(protectedText);
  return mm ? finish(mm) : '';
}

async function translateBatchFree(texts) {
  const out = {};
  if (!texts.length) return out;

  const singleItems = [];
  const shortItems = [];
  for (const t of texts) {
    if (t.length > 90 || t.includes('\n')) singleItems.push(t);
    else shortItems.push(t);
  }

  // 1. Try fast Google micro-batches only if Google isn't currently rate-limiting this VPN IP
  if (Date.now() >= googleBlockedUntil && shortItems.length > 0) {
    const batches = [];
    let cur = [];
    let curLen = 0;
    for (const s of shortItems) {
      if (cur.length >= 12 || (cur.length > 0 && curLen + s.length > 420)) {
        batches.push(cur);
        cur = [];
        curLen = 0;
      }
      cur.push(s);
      curLen += s.length + 14;
    }
    if (cur.length > 0) batches.push(cur);

    const SEP = '\n9098877\n';
    for (const batch of batches) {
      if (Date.now() < googleBlockedUntil) {
        singleItems.push(...batch);
        continue;
      }
      let batchOk = false;
      try {
        const protectedBatch = batch.map((s) => protectGlossaryTerms(s));
        const joined = protectedBatch.map((p) => p.text).join(SEP);
        const body = `q=${encodeURIComponent(joined)}`;
        const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=ja&tl=zh-CN&dt=t';
        const data = await fetchJsonWithTimeout(
          url,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
            body,
          },
          8000
        );
        if (Array.isArray(data) && Array.isArray(data[0])) {
          const full = data[0].map((seg) => (Array.isArray(seg) ? seg[0] || '' : '')).join('');
          const parts = full.split(/\s*9098877\s*/);
          if (parts.length === batch.length) {
            for (let i = 0; i < batch.length; i++) {
              const restored = restoreGlossaryTerms(String(parts[i] || '').trim(), protectedBatch[i].placeholders);
              const zh = normalizeCnTranslation(restored);
              if (zh) out[batch[i]] = zh;
            }
            batchOk = true;
          }
        }
      } catch {
        googleBlockedUntil = Date.now() + 5 * 60 * 1000;
      }
      if (!batchOk) {
        singleItems.push(...batch);
      }
    }
  } else {
    singleItems.push(...shortItems);
  }

  // 2. Translate remaining items with bounded concurrency (Google or MyMemory Direct fallback)
  if (singleItems.length > 0) {
    let idx = 0;
    const workers = [];
    const concurrency = Math.min(4, singleItems.length);
    for (let w = 0; w < concurrency; w++) {
      workers.push(
        (async () => {
          while (idx < singleItems.length) {
            const item = singleItems[idx++];
            try {
              const zh = await translateSingleFree(item);
              if (zh) out[item] = zh;
            } catch {}
          }
        })()
      );
    }
    await Promise.all(workers);
  }

  return out;
}

async function translateBatchOpenAI(texts) {
  const out = {};
  const baseUrl = String(config.cnApiBaseUrl || '').trim().replace(/\/+$/, '');
  const apiKey = String(config.cnApiKey || '').trim();
  const model = String(config.cnApiModel || 'gpt-4o-mini').trim();
  if (!baseUrl || !apiKey) {
    throw new Error('自定义大模型 API 地址或 Key 未填写');
  }
  const epCheck = validateCnApiEndpoint(baseUrl, config.cnApiAllowLocalHttp === true);
  if (!epCheck.ok) {
    throw new Error(epCheck.error);
  }
  const boundOrigin = normalizeApiOrigin(config.cnApiKeyOrigin || '');
  if (!boundOrigin || boundOrigin !== epCheck.origin) {
    throw new Error('翻译接口来源与已保存 API 密钥的绑定来源不一致，请重新填写并授权 API 密钥');
  }
  const endpoint = /\/chat\/completions$/i.test(baseUrl) ? baseUrl : `${baseUrl}/chat/completions`;
  const endpointCheck = validateCnApiEndpoint(endpoint, config.cnApiAllowLocalHttp === true);
  if (!endpointCheck.ok || endpointCheck.origin !== boundOrigin) {
    throw new Error('翻译请求地址校验失败，已阻止发送 API 密钥');
  }

  // Pack by character budget so long Boss guides / skill descriptions never time out or truncate JSON
  const batches = [];
  let cur = [];
  let curChars = 0;
  for (const t of texts) {
    const len = t.length;
    if (cur.length > 0 && (cur.length >= 18 || curChars + len > 1600)) {
      batches.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(t);
    curChars += len;
    if (curChars >= 1600) {
      batches.push(cur);
      cur = [];
      curChars = 0;
    }
  }
  if (cur.length > 0) batches.push(cur);

  for (const batch of batches) {
    const totalChars = batch.reduce((sum, s) => sum + s.length, 0);
    const timeoutMs = totalChars > 600 ? 40000 : 24000;
    const data = await fetchJsonWithTimeout(
      endpoint,
      {
        method: 'POST',
        rejectCrossOriginRedirect: true,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          messages: [
            { role: 'system', content: buildDynamicLlmPrompt(batch) },
            { role: 'user', content: JSON.stringify(batch) },
          ],
        }),
      },
      timeoutMs
    );
    const content = data?.choices?.[0]?.message?.content || '';
    const cleaned = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) {
      for (let i = 0; i < Math.min(batch.length, parsed.length); i++) {
        const zh = String(parsed[i] || '').trim();
        if (zh) out[batch[i]] = zh;
      }
    }
  }
  return out;
}

async function syncI18nToSlot(slotId, force = false) {
  const ctx = slots[slotId];
  const frame = findGameClientFrame(slotId);
  if (!frame) return;
  const isJpSlot = getSlotRegion(slotId) === 'jp';
  if (!force && ctx.i18nSyncedVersion === i18nConfigRevision && ctx.i18nFrameRef === frame) {
    return;
  }
  try {
    const payload = {
      // TW client is natively Chinese; runtime JP->CN i18n automatically applies ONLY to JP slots
      enabled: Boolean(isJpSlot && config.cnPatchEnabled),
      autoTranslate: isJpSlot && config.cnProvider !== 'offline',
      exactDict: getMergedExactDict(),
      regexRules: REGEX_RULES,
      cache: translationCache,
      resetPending: force,
    };
    await frame.executeJavaScript(
      `window.__CS_HELPER__ && window.__CS_HELPER__.configureI18n(${JSON.stringify(payload)})`,
      true
    );
    ctx.i18nSyncedVersion = i18nConfigRevision;
    ctx.i18nFrameRef = frame;
  } catch {}
}

async function pumpSlotTranslations(slotId) {
  if (!config.cnPatchEnabled || config.cnProvider === 'offline' || i18nBusy) return;
  const frame = findGameClientFrame(slotId);
  if (!frame) return;
  let pending = [];
  try {
    pending = await frame.executeJavaScript(
      'window.__CS_HELPER__ && window.__CS_HELPER__.drainPendingTranslations ? window.__CS_HELPER__.drainPendingTranslations(35) : []',
      true
    );
  } catch {
    return;
  }
  if (!Array.isArray(pending) || pending.length === 0) return;

  const cachedHits = {};
  const toFetch = [];
  for (const text of pending) {
    if (typeof text !== 'string' || !text.trim()) continue;
    const key = text.trim();
    if (translationCache[key]) {
      cachedHits[key] = translationCache[key];
    } else if (!i18nInFlight.has(key)) {
      i18nInFlight.add(key);
      toFetch.push(key);
    }
  }

  if (Object.keys(cachedHits).length > 0) {
    try {
      await frame.executeJavaScript(
        `window.__CS_HELPER__ && window.__CS_HELPER__.applyTranslations(${JSON.stringify(cachedHits)})`,
        true
      );
    } catch {}
  }

  if (toFetch.length === 0) return;
  i18nBusy = true;
  const validPatch = {};
  try {
    const translated =
      config.cnProvider === 'openai'
        ? await translateBatchOpenAI(toFetch)
        : await translateBatchFree(toFetch);
    for (const [k, v] of Object.entries(translated || {})) {
      if (typeof v === 'string' && v.trim()) {
        translationCache[k] = v.trim();
        validPatch[k] = v.trim();
      }
    }
    if (Object.keys(validPatch).length > 0) {
      scheduleSaveTranslationCache();
      for (const sid of ALL_SLOTS) {
        const f = findGameClientFrame(sid);
        if (!f) continue;
        await f
          .executeJavaScript(
            `window.__CS_HELPER__ && window.__CS_HELPER__.applyTranslations(${JSON.stringify(validPatch)})`,
            true
          )
          .catch(() => {});
      }
      pushState();
    }
  } catch (err) {
    addLog('warn', `底层汉化在线补翻暂不可用 (${err.message || err})，已继续使用离线词典与本地缓存`);
  } finally {
    const failedKeys = toFetch.filter((k) => !validPatch[k]);
    if (failedKeys.length > 0) {
      for (const sid of ALL_SLOTS) {
        const f = findGameClientFrame(sid);
        if (!f) continue;
        await f
          .executeJavaScript(
            `window.__CS_HELPER__ && window.__CS_HELPER__.releaseFailedTranslations && window.__CS_HELPER__.releaseFailedTranslations(${JSON.stringify(failedKeys)}, 20000)`,
            true
          )
          .catch(() => {});
      }
    }
    for (const k of toFetch) i18nInFlight.delete(k);
    i18nBusy = false;
  }
}

const configuredPartitions = new Set();
const changingConnections = new Set();

// Per-account runtime contexts (Slot 1 = 主号, Slot 2 = 副号, Slot 3 = 三号)
const slots = {
  1: {
    id: 1,
    partition: getPartitionForSlot('tw_com', 1),
    sessionConfigured: false,
    cacheEpoch: 0,
    stopSeq: 0,
    view: null,
    engine: makeEmptySnapshot(),
    runningState: makeEmptyRunningState(),
    storyScan: null,
    ringOverview: null,
    deckOverview: null,
    scoreAttackOverview: null,
  },
  2: {
    id: 2,
    partition: getPartitionForSlot('jp_r18', 2),
    sessionConfigured: false,
    cacheEpoch: 0,
    stopSeq: 0,
    view: null,
    engine: makeEmptySnapshot('点击顶栏「多开」启动账号 2（默认日服 R18）'),
    runningState: makeEmptyRunningState(),
    storyScan: null,
    ringOverview: null,
    deckOverview: null,
    scoreAttackOverview: null,
  },
  3: {
    id: 3,
    partition: getPartitionForSlot('tw_com', 3),
    sessionConfigured: false,
    cacheEpoch: 0,
    stopSeq: 0,
    view: null,
    engine: makeEmptySnapshot('点击顶栏「多开」切换到三开启动账号 3'),
    runningState: makeEmptyRunningState(),
    storyScan: null,
    ringOverview: null,
    deckOverview: null,
    scoreAttackOverview: null,
  },
  4: {
    id: 4,
    partition: getPartitionForSlot('jp_r18', 4),
    sessionConfigured: false,
    cacheEpoch: 0,
    stopSeq: 0,
    view: null,
    engine: makeEmptySnapshot('点击顶栏「多开」切换到四开启动账号 4'),
    runningState: makeEmptyRunningState(),
    storyScan: null,
    ringOverview: null,
    deckOverview: null,
    scoreAttackOverview: null,
  },
};

function getSlotCount() {
  if (!config) return 1;
  const n = Number(config.slotCount);
  if (n === 1 || n === 2 || n === 3 || n === 4) return n;
  if (config.dualMode) return 2;
  return 1;
}

function normalizeSlotId(slotId) {
  if (slotId === 4 || slotId === '4') return 4;
  if (slotId === 3 || slotId === '3') return 3;
  if (slotId === 2 || slotId === '2') return 2;
  if (slotId === 1 || slotId === '1') return 1;
  const visible = getVisibleSlots();
  const cur = Number(config && config.activeSlot) || 1;
  if (visible.includes(cur)) return cur;
  return visible[visible.length - 1] || 1;
}

function getSlotProfile(slotId) {
  if (slotId === 2) {
    if (!config.slot2) {
      config.slot2 = {
        muted: true,
        tasks: { ...DEFAULT_TASKS },
        options: { ...DEFAULT_OPTIONS },
      };
    }
    return config.slot2;
  }
  if (slotId === 3) {
    if (!config.slot3) {
      config.slot3 = {
        muted: true,
        tasks: { ...DEFAULT_TASKS },
        options: { ...DEFAULT_OPTIONS },
      };
    }
    return config.slot3;
  }
  if (slotId === 4) {
    if (!config.slot4) {
      config.slot4 = {
        edition: 'jp_r18',
        muted: true,
        tasks: { ...JP_DEFAULT_TASKS },
        options: { ...DEFAULT_OPTIONS },
      };
    }
    return config.slot4;
  }
  return config;
}

function isSlotMuted(slotId) {
  return Boolean(getSlotProfile(slotId).muted);
}

function setSlotMuted(slotId, val) {
  getSlotProfile(slotId).muted = Boolean(val);
}

function getLocalSecretKey() {
  return crypto.createHash('sha256').update(`cs-dual-helper:${app.getPath('userData')}`).digest();
}

function isSystemSafeStorageAvailable() {
  try {
    return Boolean(safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable());
  } catch {
    return false;
  }
}

let cnApiKeySessionOnly = false;

function encryptSecretString(plain) {
  const s = String(plain || '');
  if (!s) return '';
  if (isSystemSafeStorageAvailable()) {
    try {
      return `safe:${safeStorage.encryptString(s).toString('base64')}`;
    } catch {}
  }
  // Do not persist keys with weak path-derived encryption when OS safeStorage is unavailable
  return '';
}

function decryptSecretString(encoded) {
  const raw = String(encoded || '');
  if (!raw) return '';
  try {
    if (raw.startsWith('safe:') && safeStorage && typeof safeStorage.decryptString === 'function') {
      return safeStorage.decryptString(Buffer.from(raw.slice(5), 'base64'));
    }
    if (raw.startsWith('aes:')) {
      const parts = raw.slice(4).split(':');
      if (parts.length === 3) {
        const iv = Buffer.from(parts[0], 'base64');
        const tag = Buffer.from(parts[1], 'base64');
        const data = Buffer.from(parts[2], 'base64');
        const decipher = crypto.createDecipheriv('aes-256-gcm', getLocalSecretKey(), iv);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
      }
    }
  } catch {}
  return '';
}

function sanitizeUrlForShare(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const u = new URL(s);
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return s.replace(/\/\/[^/\s@]+@/g, '//').replace(/[?#].*$/, '');
  }
}

function sanitizeProxyRulesForShare(rules) {
  const s = String(rules || '').trim();
  if (!s) return '';
  return s
    .split(/[;\s,]+/)
    .filter(Boolean)
    .map((part) => {
      const eqIdx = part.indexOf('=');
      if (eqIdx > 0 && !part.slice(0, eqIdx).includes('://')) {
        const prefix = part.slice(0, eqIdx + 1);
        return prefix + sanitizeUrlForShare(part.slice(eqIdx + 1));
      }
      return sanitizeUrlForShare(part);
    })
    .join(';');
}

function sanitizeLogText(text) {
  return String(text || '')
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, (m) => sanitizeUrlForShare(m))
    .replace(/\b(Bearer)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, '$1 ***')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, 'sk-***')
    .replace(
      /\b(userCd|displayId|raidCd|access_?token|refresh_?token|session_?id|cookie|authorization|api_?key|passwd|password|secret)\s*([=:]\s*)(["']?)[^\s"',;)}\]]+\3/gi,
      '$1$2$3***$3'
    );
}

const ALLOWED_TASK_KEYS = new Set([
  ...Object.keys(JP_DEFAULT_TASKS),
  ...Object.keys(TW_DEFAULT_TASKS),
]);

function sanitizeSlotTasks(rawTasks) {
  if (!rawTasks || typeof rawTasks !== 'object' || Array.isArray(rawTasks)) return {};
  const clean = {};
  for (const [k, v] of Object.entries(rawTasks)) {
    if (ALLOWED_TASK_KEYS.has(k) && typeof v === 'boolean') {
      clean[k] = v;
    }
  }
  return clean;
}

function maskSecretPreview(plain) {
  const s = String(plain || '').trim();
  if (!s) return '';
  if (s.length <= 6) return '***';
  return `${s.slice(0, 3)}***${s.slice(-3)}`;
}

let configStartupNotices = [];

function sanitizeSlotOptions(rawOpts) {
  if (!rawOpts || typeof rawOpts !== 'object') return {};
  const clean = { ...rawOpts };
  for (const key of ['growthAttrJp', 'growthAttrTw']) {
    if (!Number.isInteger(clean[key]) || clean[key] < 0 || clean[key] > 6) delete clean[key];
  }
  const intClamps = {
    raidMaxApPotions: [0, 999],
    raidMaxBpPotions: [0, 999],
    raidMaxDurationMin: [0, 720],
    raidMaxConsecutiveLosses: [0, 50],
    runMaxApPotions: [0, 999],
    runMaxBpPotions: [0, 999],
    runMaxSkipTickets: [0, 9999],
    runMaxGold: [0, 999999999],
    dailyMaxApPotions: [0, 999],
    dailyMaxBpPotions: [0, 999],
    dailyMaxSkipTickets: [0, 9999],
    dailyMaxGold: [0, 999999999],
    pushMaxApPotions: [0, 999],
    maxApPotions: [0, 999],
    raidMaxEntryCount: [0, 50],
    raidMinBossHpPct: [0, 100],
    raidFriendAttr: [0, 6],
    pushFriendAttr: [0, 6],
    equipSaleMaxRarity: [1, 3],
    equipOrgMinDuplicates: [2, 50],
    equipOrgKeepCopies: [1, 20],
    trainingLimit: [1, 20],
    apReserve: [0, 900],
    pushMaxStages: [1, 100],
    raidMaxBattles: [1, 500],
    miningLimit: [1, 200],
    ringBatchSize: [1, 999],
    ringMaxDraws: [1, 9999],
    ringStopMinRank: [0, 10],
    ringStopMinValue: [0, 9999],
  };
  for (const [k, [minV, maxV]] of Object.entries(intClamps)) {
    if (k in clean) {
      const n = Math.floor(Number(clean[k]));
      if (Number.isFinite(n)) {
        clean[k] = Math.max(minV, Math.min(maxV, n));
      } else {
        delete clean[k];
      }
    }
  }
  if ('raidRelayMode' in clean && !['off', 'prefer', 'only'].includes(clean.raidRelayMode)) {
    delete clean.raidRelayMode;
  }
  return clean;
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'helper-config.json');
}

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(getConfigPath(), 'utf8'));
    const rawSlot2 = raw.slot2 || {};
    const rawSlot3 = raw.slot3 || {};
    const rawSlot4 = raw.slot4 || {};
    const slotCount = [1, 2, 3, 4].includes(Number(raw.slotCount))
      ? Number(raw.slotCount)
      : raw.dualMode
        ? 2
        : 1;
    const rawActive = Number(raw.activeSlot) || 1;
    const decryptedKey = raw.cnApiKeyEnc
      ? decryptSecretString(raw.cnApiKeyEnc)
      : (typeof raw.cnApiKey === 'string' ? raw.cnApiKey : '');
    const loadedBaseUrl = typeof raw.cnApiBaseUrl === 'string' && raw.cnApiBaseUrl.trim()
      ? raw.cnApiBaseUrl.trim()
      : DEFAULT_CONFIG.cnApiBaseUrl;
    const loadedAllowLocalHttp = raw.cnApiAllowLocalHttp === true;
    const loadedEpCheck = validateCnApiEndpoint(loadedBaseUrl, loadedAllowLocalHttp);
    const savedOrigin = normalizeApiOrigin(raw.cnApiKeyOrigin || '');
    // Backward compatibility: legacy config with saved key but no cnApiKeyOrigin binds to its saved valid URL origin
    const effectiveBoundOrigin = decryptedKey
      ? (savedOrigin || (loadedEpCheck.ok ? loadedEpCheck.origin : ''))
      : '';
    const keyValidForLoadedUrl = Boolean(decryptedKey && loadedEpCheck.ok && effectiveBoundOrigin && effectiveBoundOrigin === loadedEpCheck.origin);
    const merged = {
      ...DEFAULT_CONFIG,
      ...raw,
      proxyMode: normalizeProxyMode(raw.proxyMode),
      raidReconnect: raw.raidReconnect === true,
      miniMode: false,
      cnApiAllowLocalHttp: loadedAllowLocalHttp,
      cnApiKey: keyValidForLoadedUrl ? decryptedKey : '',
      cnApiKeyOrigin: keyValidForLoadedUrl ? effectiveBoundOrigin : '',
      uiVersion: 24,
      edition: normalizeEditionId(raw.edition || DEFAULT_EDITION),
      proxyJp: {
        mode: normalizeProxyMode(raw.proxyJp?.mode || raw.proxyMode),
        rules: (raw.proxyJp && typeof raw.proxyJp.rules === 'string' ? raw.proxyJp.rules : raw.proxyRules) || '',
      },
      proxyTw: {
        mode: normalizeProxyMode(raw.proxyTw?.mode || raw.proxyMode),
        rules: (raw.proxyTw && typeof raw.proxyTw.rules === 'string' ? raw.proxyTw.rules : raw.proxyRules) || '',
      },
      slotCount,
      dualMode: slotCount >= 2,
      activeSlot: rawActive >= 1 && rawActive <= slotCount ? rawActive : 1,
      tasks: { ...DEFAULT_TASKS, ...(raw.tasks || {}) },
      options: { ...DEFAULT_OPTIONS, ...(raw.options || {}) },
      slot2: {
        edition: normalizeEditionId(rawSlot2.edition || 'jp_r18'),
        muted: rawSlot2.muted !== undefined ? Boolean(rawSlot2.muted) : true,
        tasks: { ...JP_DEFAULT_TASKS, ...(rawSlot2.tasks || {}) },
        options: { ...DEFAULT_OPTIONS, ...(rawSlot2.options || {}) },
      },
      slot3: {
        edition: normalizeEditionId(rawSlot3.edition || 'tw_com'),
        muted: rawSlot3.muted !== undefined ? Boolean(rawSlot3.muted) : true,
        tasks: { ...TW_DEFAULT_TASKS, ...(rawSlot3.tasks || {}) },
        options: { ...DEFAULT_OPTIONS, ...(rawSlot3.options || {}) },
      },
      slot4: {
        edition: normalizeEditionId(rawSlot4.edition || 'jp_r18'),
        muted: rawSlot4.muted !== undefined ? Boolean(rawSlot4.muted) : true,
        tasks: { ...JP_DEFAULT_TASKS, ...(rawSlot4.tasks || {}) },
        options: { ...DEFAULT_OPTIONS, ...(rawSlot4.options || {}) },
      },
    };
    if (!raw.uiVersion || raw.uiVersion < 22) {
      merged.theme = 'light';
    }
    if (!raw.uiVersion || raw.uiVersion < 21) {
      if (!raw.options || raw.options.raidCategory === 'event') {
        merged.options.raidCategory = 'auto';
      }
      if (!rawSlot2.options || rawSlot2.options.raidCategory === 'event') {
        merged.slot2.options.raidCategory = 'auto';
      }
      if (!rawSlot3.options || rawSlot3.options.raidCategory === 'event') {
        merged.slot3.options.raidCategory = 'auto';
      }
    }
    if (!raw.uiVersion || raw.uiVersion < 24) {
      if (merged.twEntryUrl === 'https://www.ero-labs.com/zh/game/crave-saga-x') {
        merged.twEntryUrl = EDITIONS.tw_com.entryUrl;
      } else if (merged.twEntryUrl === 'https://www.ero-labs.cloud/zh/game/crave-saga-x') {
        merged.twEntryUrl = EDITIONS.tw_cloud.entryUrl;
      }
    }
    // Older builds did not store pauses. Never infer permission to resume from a missing record.
    const pauses = raw.guardPauses;
    delete merged.guardPauses;
    if (!Array.isArray(pauses) || pauses.length === 0 || pauses.length > ALL_SLOTS.length) {
      if (raw.autoGuardEnabled) {
        configStartupNotices.push('检测到旧版本配置升级（缺少安全暂停记录），已自动关闭定时自动守护，请核对后再手动开启。');
      }
      merged.autoGuardEnabled = false;
    } else {
      for (let i = 0; i < pauses.length; i++) {
        const sid = ALL_SLOTS[i];
        const entry = pauses[i];
        if (entry === null) continue;
        const valid = entry && entry.slot === sid && Number.isSafeInteger(entry.at) &&
          entry.at > 0 && typeof entry.reason === 'string' && entry.reason.trim();
        Object.assign(slots[sid], {
          guardPausedByStop: true,
          guardPausedAt: valid ? entry.at : Date.now(),
          guardPauseReason: valid ? entry.reason : '暂停记录异常，请核对后再恢复',
        });
      }
      if (pauses.length < ALL_SLOTS.length) {
        if (raw.autoGuardEnabled) {
          configStartupNotices.push('检测到旧版本配置升级（已保留原有账号的安全暂停记录，新增槽位为独立状态），已自动关闭定时自动守护，请核对后再手动开启。');
        }
        merged.autoGuardEnabled = false;
      }
    }
    delete merged.closedSlots;
    const rawClosed = Array.isArray(raw.closedSlots) ? raw.closedSlots : [];
    const closedSet = new Set(
      rawClosed.map(Number).filter((sid) => sid >= 2 && sid <= (merged.slotCount || 1) && ALL_SLOTS.includes(sid))
    );
    for (const sid of ALL_SLOTS) {
      if (sid >= 2) slots[sid].hiddenInMulti = closedSet.has(sid);
    }
    const initVisible = [1];
    for (let sid = 2; sid <= (merged.slotCount || 1); sid++) {
      if (!slots[sid].hiddenInMulti) initVisible.push(sid);
    }
    merged.dualMode = initVisible.length >= 2;
    if (!initVisible.includes(merged.activeSlot)) {
      merged.activeSlot = initVisible[initVisible.length - 1] || 1;
    }
    return merged;
  } catch {
    try {
      const cfgPath = getConfigPath();
      if (fs.existsSync(cfgPath)) {
        const bakName = `helper-config.corrupt-${Date.now()}.json`;
        const bakPath = path.join(path.dirname(cfgPath), bakName);
        fs.copyFileSync(cfgPath, bakPath);
        configStartupNotices.push(`原配置文件读取异常，已自动备份至 ${bakName} 并使用默认安全配置启动。`);
      }
    } catch {}
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  }
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
    const snapshot = JSON.parse(JSON.stringify(config));
    // Never persist temporary AutoGuard overrides to disk
    for (const sid of ALL_SLOTS) {
      const backup = slots[sid] && slots[sid].tempOptionBackup;
      if (!backup) continue;
      const targetObj = sid === 1 ? snapshot : snapshot[`slot${sid}`];
      if (targetObj && targetObj.options) {
        Object.assign(targetObj.options, backup);
      }
    }
    // Never write plaintext API key to helper-config.json
    const plainKey = typeof snapshot.cnApiKey === 'string' ? snapshot.cnApiKey : '';
    delete snapshot.cnApiKey;
    if (plainKey) {
      const enc = encryptSecretString(plainKey);
      if (enc) {
        snapshot.cnApiKeyEnc = enc;
        cnApiKeySessionOnly = false;
      } else {
        delete snapshot.cnApiKeyEnc;
        delete snapshot.cnApiKeyOrigin;
        cnApiKeySessionOnly = true;
      }
    } else {
      delete snapshot.cnApiKeyEnc;
      delete snapshot.cnApiKeyOrigin;
      cnApiKeySessionOnly = false;
    }
    // Keep local safety state out of exported settings and ordinary config patches.
    snapshot.guardPauses = ALL_SLOTS.map((sid) => {
      const ctx = slots[sid];
      return ctx.guardPausedByStop
        ? { slot: sid, at: ctx.guardPausedAt, reason: ctx.guardPauseReason }
        : null;
    });
    snapshot.closedSlots = ALL_SLOTS.filter((sid) => sid >= 2 && Boolean(slots[sid] && slots[sid].hiddenInMulti));
    const file = getConfigPath();
    const temp = file + '.tmp-' + process.pid;
    fs.writeFileSync(temp, JSON.stringify(snapshot, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, file);
    return true;
  } catch (err) {
    console.error('[config] Failed to save config:', err);
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function interruptibleSleep(slotId, ms) {
  const rs = slots[slotId].runningState;
  const end = Date.now() + ms;
  while (Date.now() < end && !rs.stopping) {
    await sleep(Math.min(200, end - Date.now()));
  }
}

function computeHumanizedMs(baseMs, minHumanMs, maxHumanMs) {
  if (config && config.humanizedDelay === false) return baseMs;
  const lo = Math.max(baseMs, minHumanMs);
  const hi = Math.max(lo, maxHumanMs);
  // Triangular distribution (avg of two uniform draws) feels closer to natural human rhythm
  const r = (Math.random() + Math.random()) / 2;
  return Math.round(lo + r * (hi - lo));
}

async function humanizedSleep(slotId, baseMs, minHumanMs, maxHumanMs) {
  return interruptibleSleep(slotId, computeHumanizedMs(baseMs, minHumanMs, maxHumanMs));
}

function addLog(level, text, slotId = 0) {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const safeText = sanitizeLogText(text);
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    time: `${hh}:${mm}:${ss}`,
    level,
    slotId: slotId || 0,
    text: safeText,
  };
  logs.push(entry);
  if (logs.length > 240) logs = logs.slice(-240);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('helper:log', entry);
  }
  if (logWindow && !logWindow.isDestroyed()) {
    logWindow.webContents.send('helper:log', entry);
  }
}

function getTodayDateStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getDailyReportPath() {
  return path.join(app.getPath('userData'), 'daily-report.json');
}

function makeEmptyDailyReport(dateStr = getTodayDateStr()) {
  return {
    date: dateStr,
    storiesMined: 0,
    gemsMined: 0,
    dailyTasksDone: 0,
    raidBattles: 0,
    raidMvp: 0,
    raidSemiMvp: 0,
    raidRanked: 0,
    reconnects: 0,
    ringDraws: 0,
    unitsUpgraded: 0,
    unitsBroken: 0,
  };
}

function recordReconnectEvent(slotId, reason, outcome, ok = true) {
  const sid = normalizeSlotId(slotId);
  const ctx = slots[sid];
  if (!ctx) return;
  if (!Array.isArray(ctx.reconnectHistory)) ctx.reconnectHistory = [];
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const timeStr = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  ctx.reconnectHistory.unshift({
    at: d.getTime(),
    timeStr,
    reason: String(reason || '网络波动'),
    outcome: String(outcome || (ok ? '重连成功' : '已安全暂停')),
    ok: Boolean(ok),
  });
  if (ctx.reconnectHistory.length > 12) ctx.reconnectHistory.length = 12;
  if (ok) {
    recordDailyStat({ reconnects: 1 });
    if (ctx.raidSessionReport && ctx.raidSessionReport.active) {
      ctx.raidSessionReport.reconnectCount = (ctx.raidSessionReport.reconnectCount || 0) + 1;
    }
  }
  pushState();
}

let dailyReport = null;

function ensureDailyReport() {
  const today = getTodayDateStr();
  if (!dailyReport) {
    try {
      const raw = JSON.parse(fs.readFileSync(getDailyReportPath(), 'utf8'));
      if (raw && raw.date === today) {
        dailyReport = { ...makeEmptyDailyReport(today), ...raw };
        return dailyReport;
      }
    } catch {}
    dailyReport = makeEmptyDailyReport(today);
    return dailyReport;
  }
  if (dailyReport.date !== today) {
    dailyReport = makeEmptyDailyReport(today);
  }
  return dailyReport;
}

function recordDailyStat(delta = {}) {
  const rep = ensureDailyReport();
  for (const [k, v] of Object.entries(delta)) {
    if (typeof rep[k] === 'number' && Number(v) > 0) {
      rep[k] += Number(v);
    }
  }
  try {
    fs.mkdirSync(path.dirname(getDailyReportPath()), { recursive: true });
    fs.writeFileSync(getDailyReportPath(), JSON.stringify(rep, null, 2), 'utf8');
  } catch {}
}

function getAssetHistoryPath() {
  return path.join(app.getPath('userData'), 'asset-history.json');
}

// ==================== RAID MULTI-SLOT RELAY & DUAL-SERVER SNAPSHOTS ====================
// Memory-only room relay table (strictly hashed roomKey only, never plaintext raidCd, never persisted)
const RAID_RELAY_TTL_MS = 10 * 60 * 1000;
const raidRelayRooms = new Map(); // roomHash -> { roomHash, region, hostSlotId, stageId, stageName, isEventRaid, createdAt }

function pruneExpiredRaidRelayRooms(now = Date.now()) {
  for (const [k, v] of raidRelayRooms.entries()) {
    if (!v || now - (v.createdAt || 0) > RAID_RELAY_TTL_MS) {
      raidRelayRooms.delete(k);
    }
  }
}

function registerRaidRelayRoom(hostSlotId, step) {
  if (!step || !step.room || typeof step.room !== 'string') return;
  pruneExpiredRaidRelayRooms();
  const region = getSlotRegion(hostSlotId);
  raidRelayRooms.set(step.room, {
    roomHash: step.room,
    region,
    hostSlotId: Number(hostSlotId) || 1,
    stageId: Number(step.stageId) || 0,
    stageName: String(step.stageName || '自发 RAID'),
    isEventRaid: Boolean(step.isEventRaid),
    createdAt: Date.now(),
  });
}

function clearSlotRaidRelayRooms(slotId, roomHash = '') {
  const sid = Number(slotId) || 0;
  if (roomHash && raidRelayRooms.has(roomHash)) {
    const entry = raidRelayRooms.get(roomHash);
    if (!sid || entry.hostSlotId === sid) raidRelayRooms.delete(roomHash);
    return;
  }
  for (const [k, v] of raidRelayRooms.entries()) {
    if (v && v.hostSlotId === sid) raidRelayRooms.delete(k);
  }
}

function getRaidRelayTargetsForSlot(slotId) {
  pruneExpiredRaidRelayRooms();
  const sid = Number(slotId) || 1;
  const region = getSlotRegion(sid);
  const targets = [];
  for (const entry of raidRelayRooms.values()) {
    if (!entry || entry.region !== region || entry.hostSlotId === sid) continue;
    targets.push({
      roomHash: entry.roomHash,
      hostSlotId: entry.hostSlotId,
      stageId: entry.stageId,
      isEventRaid: entry.isEventRaid,
    });
  }
  return targets;
}

function getPublicRaidRelaySummary(activeSlotId) {
  pruneExpiredRaidRelayRooms();
  const sid = normalizeSlotId(activeSlotId);
  const activeRegion = getSlotRegion(sid);
  const visible = getVisibleSlots();
  const sameRegionSlots = visible.filter((id) => getSlotRegion(id) === activeRegion);
  const peerSlots = sameRegionSlots.filter((id) => id !== sid);
  const activeRooms = [];
  for (const entry of raidRelayRooms.values()) {
    if (!entry || entry.region !== activeRegion) continue;
    activeRooms.push({
      hostSlotId: entry.hostSlotId,
      stageName: entry.stageName,
      isEventRaid: entry.isEventRaid,
      createdAt: entry.createdAt,
    });
  }
  return {
    region: activeRegion,
    sameRegionSlots,
    peerSlots,
    canRelay: peerSlots.length > 0,
    activeRooms,
  };
}

let dualSnapshotsCache = null;

function getDualSnapshotPath() {
  return path.join(app.getPath('userData'), 'dual-server-snapshot.json');
}

function loadDualSnapshots() {
  if (dualSnapshotsCache) return dualSnapshotsCache;
  try {
    const raw = JSON.parse(fs.readFileSync(getDualSnapshotPath(), 'utf8'));
    if (raw && typeof raw === 'object') {
      dualSnapshotsCache = {
        jp: raw.jp && typeof raw.jp === 'object' ? raw.jp : null,
        tw: raw.tw && typeof raw.tw === 'object' ? raw.tw : null,
      };
      return dualSnapshotsCache;
    }
  } catch {}
  dualSnapshotsCache = { jp: null, tw: null };
  return dualSnapshotsCache;
}

function saveDualSnapshots(snaps) {
  dualSnapshotsCache = {
    jp: snaps && snaps.jp ? snaps.jp : null,
    tw: snaps && snaps.tw ? snaps.tw : null,
  };
  try {
    writeJsonAtomicSafe(getDualSnapshotPath(), dualSnapshotsCache);
  } catch {}
}

function updateRegionalDualSnapshot(slotId, payload) {
  const target = normalizeSlotId(slotId);
  const region = getSlotRegion(target);
  const snaps = loadDualSnapshots();
  const nextRegionSnap = buildRegionalSnapshot(snaps[region], {
    slotId: target,
    region,
    wikiData: payload.wikiData || null,
    scheduleData: payload.scheduleData || null,
    now: Date.now(),
  });
  snaps[region] = nextRegionSnap;
  saveDualSnapshots(snaps);
  return nextRegionSnap;
}

function translateDualJpName(rawName) {
  const s = String(rawName || '').trim();
  if (!s) return '';
  if (customGlossary && customGlossary[s]) return customGlossary[s];
  if (officialJpZhDict && officialJpZhDict[s]) return officialJpZhDict[s];
  if (EXACT_DICT && EXACT_DICT[s]) return EXACT_DICT[s];
  if (translationCache && translationCache[s]) return translationCache[s];
  return s;
}

// ==================== DAILY GLOBAL QUOTA LEDGER & LOCAL GACHA HISTORY ====================
let dailyLedgerCache = null;
let dailyLedgerState = { ok: true, status: 'unloaded', error: '' };
let gachaHistoryCache = null;

function getDailyLedgerPath() {
  return path.join(app.getPath('userData'), 'daily-ledger.json');
}

function getGachaHistoryPath() {
  return path.join(app.getPath('userData'), 'gacha-history.json');
}

function loadDailyLedger() {
  if (dailyLedgerCache) return dailyLedgerCache;
  const ledgerPath = getDailyLedgerPath();
  if (!fs.existsSync(ledgerPath)) {
    dailyLedgerCache = { accounts: {} };
    dailyLedgerState = { ok: true, status: 'fresh', error: '' };
    return dailyLedgerCache;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    if (raw && typeof raw === 'object' && raw.accounts && typeof raw.accounts === 'object' && !Array.isArray(raw.accounts)) {
      dailyLedgerCache = raw;
      dailyLedgerState = { ok: true, status: 'loaded', error: '' };
      return dailyLedgerCache;
    }
    throw new Error('账本结构损坏（缺少 accounts 字段）');
  } catch (err) {
    const msg = `读取每日消耗账本失败：${(err && err.message) || err}`;
    try {
      const backupPath = `${ledgerPath}.corrupt-${Date.now()}`;
      if (fs.existsSync(ledgerPath)) fs.copyFileSync(ledgerPath, backupPath);
    } catch {}
    dailyLedgerCache = { accounts: {} };
    dailyLedgerState = { ok: false, status: 'corrupt', error: msg };
    try {
      addLog('error', `⚠️ ${msg}；原文件已保留备份，受每日上限保护的自动消耗已暂停以防超限`, 0);
    } catch {}
    return dailyLedgerCache;
  }
}

function saveDailyLedger() {
  if (!dailyLedgerCache) return false;
  if (dailyLedgerState.status === 'corrupt') {
    return false;
  }
  try {
    const ok = writeJsonAtomicSafe(getDailyLedgerPath(), dailyLedgerCache);
    if (!ok) {
      const msg = '保存每日消耗账本失败（磁盘满或无写权限），受每日上限保护的自动消耗已暂停以防重启超限';
      dailyLedgerState = { ok: false, status: 'write_failed', error: msg };
      try {
        addLog('error', `⚠️ ${msg}`, 0);
      } catch {}
      return false;
    }
    dailyLedgerState = { ok: true, status: 'saved', error: '' };
    return true;
  } catch (err) {
    const msg = `保存每日消耗账本异常：${(err && err.message) || err}`;
    dailyLedgerState = { ok: false, status: 'write_failed', error: msg };
    try {
      addLog('error', `⚠️ ${msg}`, 0);
    } catch {}
    return false;
  }
}

function loadGachaHistory() {
  if (gachaHistoryCache) return gachaHistoryCache;
  try {
    const raw = JSON.parse(fs.readFileSync(getGachaHistoryPath(), 'utf8'));
    if (raw && typeof raw === 'object' && raw.accounts) {
      gachaHistoryCache = raw;
      return gachaHistoryCache;
    }
  } catch {}
  gachaHistoryCache = { accounts: {} };
  return gachaHistoryCache;
}

function saveGachaHistory() {
  if (!gachaHistoryCache) return;
  try {
    writeJsonAtomicSafe(getGachaHistoryPath(), gachaHistoryCache);
  } catch {}
}

function getSlotAccountLedgerKey(slotId) {
  const sid = normalizeSlotId(slotId);
  const region = getSlotRegion(sid);
  const fp = slots[sid]?.engine?.player?.accountFingerprint || slots[sid]?.runningState?.accountFingerprint || '';
  return { accountKey: makeAccountLedgerKey(region, fp, sid), region, hasFingerprint: Boolean(fp) };
}

function getDailyCapsFromOptions(opts = {}) {
  return {
    apPotions: Math.max(0, Math.floor(Number(opts.dailyMaxApPotions) || 0)),
    bpPotions: Math.max(0, Math.floor(Number(opts.dailyMaxBpPotions) || 0)),
    skipTickets: Math.max(0, Math.floor(Number(opts.dailyMaxSkipTickets) || 0)),
    gold: Math.max(0, Math.floor(Number(opts.dailyMaxGold) || 0)),
  };
}

function recordSlotDailyConsumption(slotId, resource, amount, source = 'auto', note = '', explicitIdentity = null) {
  const amt = Math.floor(Number(amount) || 0);
  if (amt <= 0) return { ok: true, recorded: false };
  const ident = explicitIdentity && explicitIdentity.accountKey
    ? explicitIdentity
    : getSlotAccountLedgerKey(slotId);
  const store = loadDailyLedger();
  if (recordDailyConsumption(store, { accountKey: ident.accountKey, region: ident.region, resource, amount: amt, source, note })) {
    const saved = saveDailyLedger();
    return { ok: saved, recorded: true };
  }
  return { ok: true, recorded: false };
}

function createDailyAwareRunBudget(slotId, opts = {}, source = 'auto') {
  const startIdentity = getSlotAccountLedgerKey(slotId);
  const { accountKey, region } = startIdentity;
  const store = loadDailyLedger();
  const todayRow = getOrCreateDailyUsage(store, accountKey, region);
  const runCaps = {
    apPotions: Math.max(0, Math.floor(Number(opts.runMaxApPotions) || 0)),
    bpPotions: Math.max(0, Math.floor(Number(opts.runMaxBpPotions) || 0)),
    skipTickets: Math.max(0, Math.floor(Number(opts.runMaxSkipTickets) || 0)),
    gold: Math.max(0, Math.floor(Number(opts.runMaxGold) || 0)),
  };
  const dailyCaps = getDailyCapsFromOptions(opts);
  const hasAnyDailyCap = Object.values(dailyCaps).some((v) => v > 0);
  const merged = mergeRunWithDailyCaps(runCaps, dailyCaps, todayRow);
  const pendingOps = getPendingConsumptions(store, accountKey, region);
  let writeFailed = false;
  let activePendingOpId = '';

  function lockDailyProtectedResources(reasonText) {
    for (const r of ['apPotions', 'bpPotions', 'skipTickets', 'gold']) {
      if (dailyCaps[r] > 0) {
        merged.exhausted[r] = true;
        merged.effectiveCaps[r] = 0;
        merged.dailyRemaining[r] = 0;
        if (base && base.caps) base.caps[r] = 0;
      }
    }
    if (reasonText) budgetObj.ledgerError = reasonText;
    budgetObj.ledgerOk = false;
  }

  // Fail-closed: if ledger persistence is corrupt/failed OR unresolved pending ops exist OR daily cap on a connected/active slot lacks verified account fingerprint
  const sid = normalizeSlotId(slotId);
  const initialPendingBlocked = hasAnyDailyCap && pendingOps.length > 0;
  const missingFingerprintBlocked = hasAnyDailyCap && !startIdentity.hasFingerprint && Boolean(
    opts.requireFingerprint || slots[sid]?.engine?.connected || slots[sid]?.view
  );
  if (!dailyLedgerState.ok || initialPendingBlocked || missingFingerprintBlocked) {
    for (const r of ['apPotions', 'bpPotions', 'skipTickets', 'gold']) {
      if (dailyCaps[r] > 0) {
        merged.exhausted[r] = true;
        merged.effectiveCaps[r] = 0;
        merged.dailyRemaining[r] = 0;
      }
    }
  }
  const base = createRunBudget(merged.effectiveCaps);

  const budgetObj = {
    caps: base.caps,
    used: base.used,
    startIdentity,
    hasAnyDailyCap,
    dailyCaps,
    dailyExhausted: merged.exhausted,
    dailyRemaining: merged.dailyRemaining,
    ledgerOk: dailyLedgerState.ok && !initialPendingBlocked && !missingFingerprintBlocked,
    ledgerError: !dailyLedgerState.ok
      ? dailyLedgerState.error
      : missingFingerprintBlocked
        ? '无法核实当前角色身份指纹，受每日上限保护的自动消耗已暂停（请先进入游戏主页后再重试）'
        : initialPendingBlocked
          ? `检测到上次未完成结账的消耗记录（共 ${pendingOps.length} 笔），核对并清零前已暂停受每日上限保护的自动消耗`
          : '',
    get writeFailed() {
      return writeFailed || !dailyLedgerState.ok || initialPendingBlocked || missingFingerprintBlocked;
    },
    beginProtectedStep(stepNote = '') {
      if (!hasAnyDailyCap) return { ok: true };
      if (!dailyLedgerState.ok || writeFailed || missingFingerprintBlocked) {
        lockDailyProtectedResources(budgetObj.ledgerError || '每日账本保存失败，已中止后续消耗');
        return { ok: false, error: budgetObj.ledgerError };
      }
      const livePending = getPendingConsumptions(loadDailyLedger(), accountKey, region);
      if (livePending.length > 0 && !(livePending.length === 1 && livePending[0].opId === activePendingOpId)) {
        lockDailyProtectedResources('检测到未核对的历史待结算记录，已中止后续消耗');
        return { ok: false, error: budgetObj.ledgerError };
      }
      const opId = `op_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      beginPendingConsumption(loadDailyLedger(), { accountKey, region, opId, source, note: stepNote });
      if (!saveDailyLedger()) {
        clearPendingConsumption(loadDailyLedger(), accountKey, opId);
        writeFailed = true;
        lockDailyProtectedResources(dailyLedgerState.error || '预写每日账本失败，已阻止本次消耗提交');
        return { ok: false, error: budgetObj.ledgerError };
      }
      activePendingOpId = opId;
      return { ok: true, opId };
    },
    finishProtectedStep(opId = '') {
      const targetOp = opId || activePendingOpId;
      if (!targetOp) return true;
      const cleared = clearPendingConsumption(loadDailyLedger(), accountKey, targetOp);
      if (targetOp === activePendingOpId) activePendingOpId = '';
      if (!cleared) return true;
      if (!saveDailyLedger()) {
        writeFailed = true;
        lockDailyProtectedResources(dailyLedgerState.error || '更新每日账本结账状态失败，已中止后续消耗');
        return false;
      }
      return true;
    },
    getRemaining(resource) {
      if (merged.exhausted[resource] || (writeFailed && dailyCaps[resource] > 0)) return 0;
      return base.getRemaining(resource);
    },
    effectiveCap(resource, moduleLimit) {
      if (merged.exhausted[resource] || (writeFailed && dailyCaps[resource] > 0)) return 0;
      return base.effectiveCap(resource, moduleLimit);
    },
    canConsume(resource, amount = 1) {
      if (merged.exhausted[resource] || (writeFailed && dailyCaps[resource] > 0)) return false;
      return base.canConsume(resource, amount);
    },
    consume(resource, amount = 1, note = '') {
      return budgetObj.commitStep({ [resource]: amount }, { note });
    },
    /**
     * Atomically record ALL resources consumed in a single step and clear (or keep)
     * the pending WAL op in ONE disk write. Prevents partial-write desync where
     * resource #1 clears the pending op and resource #2 fails to persist.
     */
    commitStep(consumptions = {}, { note = '', keepPending = false, pendingReason = '' } = {}) {
      const storeNow = loadDailyLedger();
      const entries = [];
      for (const r of ['apPotions', 'bpPotions', 'skipTickets', 'gold']) {
        const amt = Math.floor(Number(consumptions && consumptions[r]) || 0);
        if (amt > 0) entries.push([r, amt]);
      }

      // Snapshot previous state for clean memory rollback if disk write fails
      const prevOpId = activePendingOpId;
      for (const [r, amt] of entries) {
        base.consume(r, amt);
        recordDailyConsumption(storeNow, { accountKey, region, resource: r, amount: amt, source, note });
      }

      if (keepPending) {
        const keepId = prevOpId || `unconf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        beginPendingConsumption(storeNow, {
          accountKey,
          region,
          opId: keepId,
          source,
          note: pendingReason || note || '回执未确认待核对',
        });
        activePendingOpId = keepId;
      } else if (prevOpId) {
        clearPendingConsumption(storeNow, accountKey, prevOpId);
      }

      const needWrite = entries.length > 0 || Boolean(prevOpId) || Boolean(keepPending);
      const saved = needWrite ? saveDailyLedger() : true;
      if (!saved) {
        writeFailed = true;
        // Disk still holds the pre-flight pendingOp; keep it marked in memory too so current process stays locked
        const keepId = prevOpId || `wf_${Date.now()}`;
        beginPendingConsumption(storeNow, { accountKey, region, opId: keepId, source, note: note || '账本写入失败待核对' });
        activePendingOpId = keepId;
        lockDailyProtectedResources(dailyLedgerState.error || '每日消耗落盘失败，已立即阻断本轮后续消耗');
        return { ok: false, persisted: false };
      }

      if (keepPending) {
        lockDailyProtectedResources(pendingReason || '操作回执未确认，已保留待核对锁定以防超限');
        return { ok: true, persisted: true, pendingLocked: true };
      }
      activePendingOpId = '';
      return { ok: true, persisted: true };
    },
    isExhausted(resource) {
      return Boolean(merged.exhausted[resource] || (writeFailed && dailyCaps[resource] > 0) || base.isExhausted(resource));
    },
    getSnapshot: base.getSnapshot,
  };
  return budgetObj;
}

function getSlotDailyQuotaSummary(slotId) {
  const sid = normalizeSlotId(slotId);
  const { accountKey, region } = getSlotAccountLedgerKey(sid);
  const opts = getSlotProfile(sid).options || {};
  const store = loadDailyLedger();
  const pendingOps = getPendingConsumptions(store, accountKey, region);
  const dailyCaps = getDailyCapsFromOptions(opts);
  const hasAnyDailyCap = Object.values(dailyCaps).some((v) => v > 0);
  const pendingBlocked = hasAnyDailyCap && pendingOps.length > 0;
  const summary = summarizeAccountLedger(store, accountKey, region, dailyCaps);
  if (!dailyLedgerState.ok || pendingBlocked) {
    for (const r of ['apPotions', 'bpPotions', 'skipTickets', 'gold']) {
      if (dailyCaps[r] > 0) {
        summary.exhausted[r] = true;
        summary.remaining[r] = 0;
      }
    }
  }
  return {
    ...summary,
    pendingOpsCount: pendingOps.length,
    ledgerOk: dailyLedgerState.ok && !pendingBlocked,
    ledgerStatus: !dailyLedgerState.ok ? dailyLedgerState.status : pendingBlocked ? 'pending_reconcile' : dailyLedgerState.status,
    ledgerError: !dailyLedgerState.ok
      ? dailyLedgerState.error
      : pendingBlocked
        ? `存在 ${pendingOps.length} 笔未结账消耗记录，请核对后点击「清零今日记录」恢复`
        : '',
  };
}

async function pumpSlotGachaRecords(slotId, frame) {
  try {
    if (!frame || (typeof frame.isDestroyed === 'function' && frame.isDestroyed())) return;
    const target = normalizeSlotId(slotId);
    const ctx = slots[target];
    if (!ctx) return;
    // Capture account & frame identity BEFORE awaiting executeJavaScript to prevent cross-account attribution on mid-flight switch
    const startView = ctx.view;
    const startGen = ctx.loadGeneration || 0;
    const startRegion = getSlotRegion(target);
    const startFp = String(ctx.engine?.player?.accountFingerprint || ctx.runningState?.accountFingerprint || '').trim();
    if (!startFp) return;

    const records = await frame
      .executeJavaScript(
        `window.__CS_HELPER__ && window.__CS_HELPER__.drainGachaRecords ? window.__CS_HELPER__.drainGachaRecords(${JSON.stringify(startFp)}) : []`,
        true
      )
      .catch(() => null);
    if (!Array.isArray(records) || records.length === 0) return;

    const sameContext =
      ctx.view === startView &&
      (ctx.loadGeneration || 0) === startGen &&
      getSlotRegion(target) === startRegion;
    const store = loadGachaHistory();
    let added = 0;
    for (const r of records) {
      if (!r || typeof r !== 'object') continue;
      const recFp = String(r.accountFingerprint || '').trim();
      if (recFp) {
        if (recFp !== startFp) continue;
      } else if (!sameContext || String(ctx.engine?.player?.accountFingerprint || '').trim() !== startFp) {
        continue;
      }
      const ownerKey = makeAccountLedgerKey(startRegion, recFp || startFp, target);
      if (appendGachaRecord(store, ownerKey, r)) added++;
    }
    if (added > 0) {
      saveGachaHistory();
    }
  } catch {}
}

let assetHistoryCache = null;

function loadAssetHistory() {
  if (assetHistoryCache) return assetHistoryCache;
  try {
    const raw = JSON.parse(fs.readFileSync(getAssetHistoryPath(), 'utf8'));
    if (raw && typeof raw === 'object') {
      assetHistoryCache = raw;
      return assetHistoryCache;
    }
  } catch {}
  assetHistoryCache = {};
  return assetHistoryCache;
}

function recordAssetHistorySnapshot(slotId, snapshot) {
  if (!snapshot) return;
  const hist = loadAssetHistory();
  const sid = Number(slotId) || 1;
  const key = String(sid);
  const region = getSlotRegion(sid);
  if (!Array.isArray(hist[key])) hist[key] = [];
  const today = getTodayDateStr();
  const hasFreeGem = snapshot.freeGem !== undefined || snapshot.gem !== undefined;
  const entry = {
    date: today,
    region,
    freeGem: Number(snapshot.freeGem ?? snapshot.gem ?? 0),
    totalGem: Number(snapshot.totalGem ?? snapshot.gem ?? 0),
    level: Number(snapshot.level || 0),
    charOwned: snapshot.charOwned !== undefined ? Number(snapshot.charOwned) : undefined,
    summonOwned: snapshot.summonOwned !== undefined ? Number(snapshot.summonOwned) : undefined,
  };
  const existingIdx = hist[key].findIndex((x) => x && x.date === today && (x.region || region) === region);
  if (existingIdx >= 0) {
    const prev = hist[key][existingIdx];
    const nextEntry = {
      ...prev,
      ...entry,
      freeGem: hasFreeGem ? entry.freeGem : Number(prev.freeGem || 0),
      charOwned: entry.charOwned !== undefined ? entry.charOwned : prev.charOwned,
      summonOwned: entry.summonOwned !== undefined ? entry.summonOwned : prev.summonOwned,
    };
    if (
      prev.region === nextEntry.region &&
      prev.freeGem === nextEntry.freeGem &&
      prev.totalGem === nextEntry.totalGem &&
      prev.level === nextEntry.level &&
      prev.charOwned === nextEntry.charOwned &&
      prev.summonOwned === nextEntry.summonOwned
    ) {
      return;
    }
    hist[key][existingIdx] = nextEntry;
  } else {
    hist[key].push(entry);
    if (hist[key].length > 60) hist[key] = hist[key].slice(-60);
  }
  try {
    fs.mkdirSync(path.dirname(getAssetHistoryPath()), { recursive: true });
    fs.writeFileSync(getAssetHistoryPath(), JSON.stringify(hist, null, 2), 'utf8');
  } catch {}
}

function getVisibleSlots() {
  const count = getSlotCount();
  if (count === 1) return [1];
  const list = [1];
  for (let sid = 2; sid <= count; sid++) {
    if (!slots[sid].hiddenInMulti) list.push(sid);
  }
  return list;
}

function resetSlotModuleCaches(slotId) {
  const ctx = slots[slotId];
  if (!ctx) return;
  ctx.cacheEpoch = (ctx.cacheEpoch || 0) + 1;
  ctx.storyScan = null;
  ctx.ringOverview = null;
  ctx.deckOverview = null;
  ctx.scoreAttackOverview = null;
  ctx.weaponQuestOverview = null;
  ctx.weaponScanError = '';
  ctx.weaponScan = null;
  ctx.wikiAssetOrigin = '';
  smartDeckRosterCache.delete(String(slotId));
  ctx.powerSaverAppliedFrame = null;
  ctx.powerSaverAppliedUrl = '';
  ctx.powerSaverAppliedState = null;
}

function beginSlotModuleQuery(slotId, field) {
  const ctx = slots[slotId];
  if (!ctx.moduleSeq) ctx.moduleSeq = {};
  const seq = (ctx.moduleSeq[field] || 0) + 1;
  ctx.moduleSeq[field] = seq;
  return {
    slotId,
    field,
    seq,
    epoch: ctx.cacheEpoch || 0,
    edition: getSlotEdition(slotId),
    region: getSlotRegion(slotId),
  };
}

function commitSlotModuleCache(token, value) {
  const ctx = slots[token.slotId];
  if (!ctx) return false;
  if ((ctx.cacheEpoch || 0) !== token.epoch) return false;
  if ((ctx.moduleSeq && ctx.moduleSeq[token.field]) !== token.seq) return false;
  if (getSlotEdition(token.slotId) !== token.edition || getSlotRegion(token.slotId) !== token.region) return false;
  ctx[token.field] = value;
  return true;
}

// Include all repeat targeting inputs in the confirmation snapshot.
function repeatQuestPlan(o) {
  if (!['repeat_stage', 'event_repeat', 'event_daily_battle', 'favorite_repeat'].includes(o.pushTarget)) return null;
  return {
    mode: o.pushTarget,
    source: o.repeatStageSource,
    stage: o.repeatStageId,
    event: o.pushEventId,
    mult: o.pushApBoostMult,
    reserve: o.apReserve,
    strategy: o.pushDeckStrategy,
    deck: o.pushDeckId,
    friend: o.pushFriendAttr,
  };
}

// The renderer displays this exact plan. Recompute it at dispatch so stale UI
// (including a pending configuration write) cannot authorize a different cost.
function buildLaunchPlan(kind, slotId) {
  const o = getSlotProfile(slotId).options;
  const raid = kind === 'raid';
  const mode = raid ? o.raidMode || 'rescue' : o.pushTarget;
  const repeat = raid ? null : repeatQuestPlan(o);
  const potions = [];
  const budget = createDailyAwareRunBudget(slotId, o, raid ? 'raid' : 'push');
  function add(resource, enabled, limited, cap) {
    const resKey = resource === 'RP' ? 'bpPotions' : 'apPotions';
    const limit = budget.effectiveCap(resKey, Math.max(0, Math.floor(Number(cap) || 0)));
    if (enabled !== false && limit > 0) potions.push({ resource, limited: Boolean(limited), limit });
  }
  if (!raid) add('AP', o.pushUseApPotion, o.pushApLimitedOnly, o.pushMaxApPotions ?? 5);
  else {
    if (mode !== 'host') add('RP', o.raidUseBpPotion, o.raidBpLimitedOnly, o.raidMaxBpPotions ?? 5);
    if (mode === 'host' || mode === 'both') add('AP', o.raidUseApPotion, o.raidApLimitedOnly, o.raidMaxApPotions ?? 3);
  }
  return {
    kind, slotId, edition: getSlotEdition(slotId), mode, potions,
    max: raid ? o.raidMaxBattles || 20 : o.pushMaxStages || 15,
    followBoss: raid && o.raidFollowGameBossFilter !== false,
    category: raid ? o.raidCategory : o.pushEventId,
    ...(repeat ? { repeat } : {}),
  };
}

function buildPublicState() {
  const slotCount = getSlotCount();
  const activeSlot = normalizeSlotId(config.activeSlot);
  const activeCtx = slots[activeSlot];
  const activeProfile = getSlotProfile(activeSlot);

  const slotsMap = {};
  const visibleSlots = getVisibleSlots();
  for (const sid of ALL_SLOTS) {
    const ed = getSlotEdition(sid);
    const meta = getEditionMeta(ed);
    slotsMap[sid] = {
      id: sid,
      edition: ed,
      region: meta.region,
      editionMeta: meta,
      visible: visibleSlots.includes(sid),
      active: Boolean(slots[sid].view && !slots[sid].view.webContents.isDestroyed()),
      muted: isSlotMuted(sid),
      engine: slots[sid].engine,
      runningState: slots[sid].runningState,
      guardPaused: Boolean(slots[sid].guardPausedByStop),
      guardPauseReason: slots[sid].guardPausedByStop ? (slots[sid].guardPauseReason || '安全暂停') : '',
      guardPausedAt: slots[sid].guardPausedByStop ? (slots[sid].guardPausedAt || 0) : 0,
      lastFault: slots[sid].lastFault || null,
    };
  }

  const activeEdition = getSlotEdition(activeSlot);
  const activeEditionMeta = getEditionMeta(activeEdition);

  return {
    editions: EDITION_LIST,
    activeEdition,
    activeRegion: activeEditionMeta.region,
    activeEditionMeta,
    visibleSlots,
    panelWidth: getPanelWidth(),
    miniMode: Boolean(config.miniMode),
    lastFault: activeCtx.lastFault || null,
    config: {
      ...config,
      cnApiKey: '',
      cnApiKeyEnc: undefined,
      hasCnApiKey: Boolean(config.cnApiKey),
      cnApiKeyMasked: maskSecretPreview(config.cnApiKey),
      cnApiKeySessionOnly,
      panelWidth: getPanelWidth(),
      miniMode: Boolean(config.miniMode),
      slotCount,
      dualMode: slotCount >= 2,
      activeSlot,
      edition: activeEdition,
      // Expose active slot's profile at top-level `.muted`, `.tasks`, `.options` so sidebar controls bind seamlessly!
      muted: Boolean(activeProfile.muted),
      tasks: activeProfile.tasks,
      options: activeProfile.options,
    },
    launchPlans: { raid: buildLaunchPlan('raid', activeSlot), push: buildLaunchPlan('push', activeSlot) },
    runningState: activeCtx.runningState,
    engine: activeCtx.engine,
    storyScan: activeCtx.storyScan,
    ringOverview: activeCtx.ringOverview,
    deckOverview: activeCtx.deckOverview,
    scoreAttackOverview: activeCtx.scoreAttackOverview,
    weaponQuestOverview: activeCtx.weaponQuestOverview || null,
    weaponScanError: activeCtx.weaponScanError || '',
    i18nStats: {
      dictCount: Object.keys(EXACT_DICT).length + REGEX_RULES.length,
      officialDictCount: Object.keys(officialJpZhDict).length,
      twMastersCount: Number((twOfficialMasters && twOfficialMasters.totalEntries) || 0),
      cacheCount: Object.keys(translationCache).length,
      customGlossaryCount: Object.keys(customGlossary).length,
    },
    autoGuardNextAt,
    dailyReport: ensureDailyReport(),
    dailyQuota: getSlotDailyQuotaSummary(activeSlot),
    raidSessionReport: activeCtx.raidSessionReport || null,
    raidRelay: getPublicRaidRelaySummary(activeSlot),
    reconnectHistory: Array.isArray(activeCtx.reconnectHistory) ? activeCtx.reconnectHistory : [],
    updater: updater ? updater.getPublicState() : null,
    assetCache: assetCache ? assetCache.getPublicState() : null,
    slots: slotsMap,
    logs,
  };
}

function sendDesktopNotice(title, body, slotId = 1, force = false) {
  try {
    if (!config || config.desktopNotifyEnabled === false) return;
    if (!Notification || typeof Notification.isSupported !== 'function' || !Notification.isSupported()) return;
    if (!force && mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused() && !mainWindow.isMinimized()) {
      return;
    }
    const slotTag = getSlotCount() >= 2 ? `[账号${slotId}] ` : '';
    const n = new Notification({
      title: `${APP_DISPLAY_NAME} · ${slotTag}${title}`,
      body: sanitizeLogText(body),
      silent: false,
    });
    n.on('click', () => {
      try {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
        const count = getSlotCount();
        const sid = Number(slotId) || 1;
        if (sid >= 1 && sid <= count && config.activeSlot !== sid) {
          config.activeSlot = sid;
          saveConfig();
          pushState();
        }
      } catch {}
    });
    n.show();
  } catch {}
}

async function probeMirrorUrl(url, timeoutMs = 6000) {
  // Use an isolated ephemeral (non-persistent) session with TW proxy so mirror probing never carries account cookies or JP proxy
  const probeSes = session.fromPartition('cs-mirror-probe-tw');
  try {
    await applyProxyToSingleSession(probeSes, 'tw', false);
  } catch {}
  return new Promise((resolve) => {
    const started = Date.now();
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve({ url, ...result });
    };
    let req = null;
    const timer = setTimeout(() => {
      try {
        if (req) req.abort();
      } catch {}
      done({ ok: false, latencyMs: null, status: 0, error: '连接超时' });
    }, timeoutMs);
    try {
      req = electronNet.request({ method: 'HEAD', url, session: probeSes, redirect: 'follow', credentials: 'omit' });
      req.on('response', (res) => {
        clearTimeout(timer);
        const latencyMs = Date.now() - started;
        const status = res.statusCode || 0;
        // 2xx / 3xx / 403(CF) all indicate reachable server; mark 2xx-3xx as ok, 403 as cf
        const ok = status >= 200 && status < 405;
        try {
          res.on('data', () => {});
          res.on('end', () => {});
        } catch {}
        done({ ok, latencyMs, status, error: ok ? '' : `HTTP ${status}` });
      });
      req.on('error', (err) => {
        clearTimeout(timer);
        done({ ok: false, latencyMs: null, status: 0, error: err.message || '网络不可达' });
      });
      req.end();
    } catch (err) {
      clearTimeout(timer);
      done({ ok: false, latencyMs: null, status: 0, error: err.message || '探测异常' });
    }
  });
}

function sanitizeConfigForExport() {
  const pickProfile = (sid, p) => ({
    edition: getSlotEdition(sid),
    muted: Boolean(p && p.muted),
    tasks: p && p.tasks ? { ...p.tasks } : { ...DEFAULT_TASKS },
    options: p && p.options ? { ...p.options } : { ...DEFAULT_OPTIONS },
  });
  return {
    schema: 'cravesaga-dual-helper-config',
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    appVersion: (getRuntimeInfo && getRuntimeInfo().version) || '1.0.0',
    settings: {
      theme: config.theme || 'light',
      slotCount: getSlotCount(),
      twEntryUrl: sanitizeUrlForShare(getTwConfiguredEntryUrl()),
      twAutoEnterGame: config.twAutoEnterGame !== false,
      proxyMode: normalizeProxyMode(config.proxyMode),
      proxyRules: sanitizeProxyRulesForShare(config.proxyRules || ''),
      proxyJp: {
        mode: normalizeProxyMode(config.proxyJp?.mode || config.proxyMode),
        rules: sanitizeProxyRulesForShare((config.proxyJp && typeof config.proxyJp.rules === 'string' ? config.proxyJp.rules : config.proxyRules) || ''),
      },
      proxyTw: {
        mode: normalizeProxyMode(config.proxyTw?.mode || config.proxyMode),
        rules: sanitizeProxyRulesForShare((config.proxyTw && typeof config.proxyTw.rules === 'string' ? config.proxyTw.rules : config.proxyRules) || ''),
      },
      assetCacheEnabled: config.assetCacheEnabled !== false,
      pureCanvas: config.pureCanvas !== false,
      rawPageZoom: Number(config.rawPageZoom) || 1,
      powerSaverMode: Boolean(config.powerSaverMode),
      humanizedDelay: config.humanizedDelay !== false,
      desktopNotifyEnabled: config.desktopNotifyEnabled !== false,
      autoGuardEnabled: Boolean(config.autoGuardEnabled),
      autoGuardIntervalMin: Number(config.autoGuardIntervalMin) || 60,
      autoGuardExpedition: config.autoGuardExpedition !== false,
      autoGuardDailyAp: Boolean(config.autoGuardDailyAp),
      autoGuardRaidRp: Boolean(config.autoGuardRaidRp),
      deckPresets: Array.isArray(config.deckPresets) ? config.deckPresets : [],
    },
    profiles: Object.fromEntries(
      ALL_SLOTS.map((sid) => [sid, pickProfile(sid, sid === 1 ? config : getSlotProfile(sid))])
    ),
  };
}

function pushState() {
  const pub = buildPublicState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('helper:state', pub);
  }
  if (logWindow && !logWindow.isDestroyed()) {
    logWindow.webContents.send('helper:state', {
      config: { theme: pub.config && pub.config.theme },
      logs: pub.logs,
    });
  }
  if (partyStatusWindow && !partyStatusWindow.isDestroyed()) {
    partyStatusWindow.webContents.send('helper:state', {
      config: {
        theme: pub.config && pub.config.theme,
        activeSlot: pub.config && pub.config.activeSlot,
        slotCount: pub.config && pub.config.slotCount,
      },
      visibleSlots: pub.visibleSlots,
    });
  }
}

function updatePowerBlocker() {
  const anyRunning = ALL_SLOTS.some((sid) => slots[sid].runningState.running);
  if (anyRunning) {
    if (blockerId === null) {
      blockerId = powerSaveBlocker.start('prevent-app-suspension');
    }
  } else if (blockerId !== null) {
    try { powerSaveBlocker.stop(blockerId); } catch {}
    blockerId = null;
  }
}

function cleanUserAgent(ua) {
  return ua
    .replace(/\s+Electron\/[^\s]+/gi, '')
    .replace(/\s+cravesaga[-_](?:jp|tw)[-_]helper\/[^\s]+/gi, '');
}

// Legacy 'auto' follows the OS too. Never look for local proxy listeners.
function normalizeProxyMode(mode) {
  return mode === 'direct' || mode === 'custom' ? mode : 'system';
}

function getRegionProxyConfig(regionGroup) {
  const rg = regionGroup === 'jp' ? 'jp' : 'tw';
  const cfg = rg === 'jp' ? config.proxyJp : config.proxyTw;
  return {
    mode: normalizeProxyMode(cfg?.mode || config.proxyMode),
    rules: (cfg && typeof cfg.rules === 'string' ? cfg.rules : config.proxyRules) || '',
  };
}

async function applyProxyToSingleSession(targetSession, regionGroup = 'tw', announce = false) {
  const rg = regionGroup === 'jp' ? 'jp' : 'tw';
  const rgLabel = rg === 'jp' ? '日服' : '台服';
  const { mode, rules } = getRegionProxyConfig(rg);

  if (mode === 'direct') {
    await targetSession.setProxy({ mode: 'direct' });
    if (announce) addLog('info', `${rgLabel}网络模式：直连 (Direct)`);
    return;
  }
  if (mode === 'custom' && rules && rules.trim()) {
    await targetSession.setProxy({
      proxyRules: rules.trim(),
      proxyBypassRules: 'localhost,127.0.0.1,<local>',
    });
    if (announce) addLog('info', `${rgLabel}自定义代理已启用：${sanitizeProxyRulesForShare(rules.trim())}`);
    return;
  }

  await targetSession.setProxy({ mode: 'system' });
  if (announce) addLog('info', `${rgLabel}网络模式：跟随系统代理 / TUN`);
}

async function applyProxyToAllActiveSessions(announce = true, affected = ALL_SLOTS) {
  const count = getSlotCount();
  const announcedRegions = new Set();
  for (const sid of affected) {
    const part = getSlotPartition(sid);
    const rg = getSlotRegion(sid);
    if (sid === 1 || configuredPartitions.has(part) || slots[sid].view || count >= sid) {
      const shouldAnnounce = announce && !announcedRegions.has(rg);
      if (shouldAnnounce) announcedRegions.add(rg);
      await applyProxyToSingleSession(gameSession(part), rg, shouldAnnounce);
    }
  }
}

function getSlotBounds(slotId) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { x: 0, y: TOPBAR_HEIGHT, width: 470, height: 740 };
  }
  if (config && config.miniMode) {
    return { x: 0, y: TOPBAR_HEIGHT, width: 0, height: 0, hidden: true };
  }
  const [contentWidth, contentHeight] = mainWindow.getContentSize();
  const totalGameWidth = Math.max(0, contentWidth - getPanelWidth());
  const visible = getVisibleSlots();
  const idx = visible.indexOf(slotId);

  if (idx < 0) {
    return { x: 0, y: TOPBAR_HEIGHT, width: 0, height: 0, hidden: true };
  }

  if (visible.length === 1) {
    return {
      x: 0,
      y: TOPBAR_HEIGHT,
      width: totalGameWidth,
      height: Math.max(320, contentHeight - TOPBAR_HEIGHT),
      hidden: false,
    };
  }

  // Multi-screen split geometry: 34px account header bar above 2 / 3 / 4 side-by-side 9:16 portrait viewports
  const topY = TOPBAR_HEIGHT + DUAL_BAR_HEIGHT;
  const viewHeight = Math.max(300, contentHeight - topY);
  const n = visible.length;
  const usableW = Math.max(n, totalGameWidth - DUAL_DIVIDER_WIDTH * (n - 1));
  const baseW = Math.max(1, Math.floor(usableW / n));
  const width = idx === n - 1 ? Math.max(1, usableW - baseW * (n - 1)) : baseW;
  const x = idx * (baseW + DUAL_DIVIDER_WIDTH);
  return { x, y: topY, width, height: viewHeight, hidden: false };
}

function layoutGameViews() {
  if (!mainWindow || mainWindow.isDestroyed()) return;

  for (const slotId of ALL_SLOTS) {
    const view = slots[slotId].view;
    if (!view || view.webContents.isDestroyed()) continue;
    const b = getSlotBounds(slotId);
    if (b.hidden) {
      if (typeof view.setVisible === 'function') view.setVisible(false);
      view.setBounds({ x: 0, y: TOPBAR_HEIGHT, width: 0, height: 0 });
    } else {
      if (typeof view.setVisible === 'function') view.setVisible(true);
      view.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
      if (config && config.pureCanvas) {
        applyPureCanvasFormatting(slotId).catch(() => {});
      } else {
        applyRawPageZoom(slotId);
      }
    }
  }
}

function isLikelyGameClientUrl(u) {
  if (!u || typeof u !== 'string') return false;
  if (/^about:|^data:|^chrome-error:/i.test(u)) return false;
  if (GAME_CLIENT_URL_RE.test(u) && (/index[_a-z0-9-]*\.html/i.test(u) || /\/client\//i.test(u))) {
    return true;
  }
  return false;
}

function findGameClientFrame(slotId) {
  const ctx = slots[slotId];
  const view = ctx && ctx.view;
  if (!view || view.webContents.isDestroyed()) return null;
  const mainFrame = view.webContents.mainFrame;
  if (!mainFrame) return null;
  const frames = mainFrame.framesInSubtree || [];
  for (const frame of frames) {
    try {
      const u = frame.url || '';
      if (ctx.detectedGameFrameUrl && u === ctx.detectedGameFrameUrl) {
        return frame;
      }
      if (isLikelyGameClientUrl(u)) {
        return frame;
      }
    } catch {}
  }
  return null;
}

const IGNORED_PROBE_FRAME_RE =
  /(cloudflare\.com|challenges\.cloudflare|recaptcha|gstatic\.com|hcaptcha\.com|google\.com\/recaptcha|turnstile|\/login|\/signin|\/auth)/i;

async function findGameClientFrameAsync(slotId) {
  const fast = findGameClientFrame(slotId);
  if (fast) return fast;
  const ctx = slots[slotId];
  const view = ctx && ctx.view;
  if (!view || view.webContents.isDestroyed()) return null;
  const topUrl = view.webContents.getURL() || '';
  if (IGNORED_PROBE_FRAME_RE.test(topUrl)) return null;
  const mainFrame = view.webContents.mainFrame;
  if (!mainFrame) return null;
  const frames = mainFrame.framesInSubtree || [];
  for (const frame of frames) {
    let u = '';
    try {
      u = frame.url || '';
    } catch {
      continue;
    }
    if (!u || /^about:|^data:|^chrome-error:/i.test(u)) continue;
    if (IGNORED_PROBE_FRAME_RE.test(u)) continue;
    try {
      const hasCocos = await frame.executeJavaScript(
        'Boolean(window.cc && window.cc.director && typeof window.__require === "function")',
        true
      );
      if (hasCocos) {
        ctx.detectedGameFrameUrl = u;
        try {
          const parsed = new URL(u);
          ctx.detectedGameFrameOrigin = parsed.origin;
          if (!ctx.wikiAssetOrigin) ctx.wikiAssetOrigin = parsed.origin;
        } catch {}
        if (assetCache && typeof assetCache.registerAssetHost === 'function') {
          assetCache.registerAssetHost(u);
        }
        return frame;
      }
    } catch {}
  }
  return null;
}

function clampRawZoom(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 1;
  return Math.round(Math.max(0.5, Math.min(1.5, n)) * 100) / 100;
}

function applyRawPageZoom(slotId) {
  const view = slots[slotId] && slots[slotId].view;
  if (!view || view.webContents.isDestroyed()) return;
  try {
    const factor = config && config.pureCanvas ? 1 : clampRawZoom(config && config.rawPageZoom);
    if (Math.abs((view.webContents.getZoomFactor() || 1) - factor) > 0.005) {
      view.webContents.setZoomFactor(factor);
    }
  } catch {}
}

async function applyPureCanvasFormatting(slotId) {
  const view = slots[slotId] && slots[slotId].view;
  if (!view || view.webContents.isDestroyed()) return;
  applyRawPageZoom(slotId);
  const b = getSlotBounds(slotId);
  if (b.hidden || b.width < 100 || b.height < 100) return;

  const mainFrame = view.webContents.mainFrame;
  if (!mainFrame) return;
  const enabled = Boolean(config.pureCanvas);
  const vpW = b.width;
  const vpH = b.height;
  const frames = mainFrame.framesInSubtree || [];

  const gameFrame = findGameClientFrame(slotId);
  // Never inject layout styles into login/verification pages before the game client frame exists
  if (!gameFrame) return;
  const gameFrameUrl = (() => {
    try {
      return (gameFrame && gameFrame.url) || '';
    } catch {
      return '';
    }
  })();

  for (const frame of frames) {
    let url = '';
    try { url = frame.url || ''; } catch { continue; }
    if (!url) continue;

    // On EROLABS or DMM/FANZA outer shell, only apply pure-canvas fullscreen when the game iframe is actually present,
    // so login / age-check / "Start Game" buttons are never hidden.
    if ((EROLABS_HOST_RE.test(url) || DMM_HOST_RE.test(url)) && frame !== gameFrame) {
      const shouldHideOuter = Boolean(enabled && gameFrame);
      frame.executeJavaScript(`(() => {
        const id = 'cs-helper-pure-outer';
        let style = document.getElementById(id);
        const iframes = [...document.querySelectorAll('iframe')];
        const gameIframe = iframes.find((f) => {
          const src = String(f.src || '');
          return /(crave-saga|cravesaga|c-saga|csaga|game|osapi\.dmm)/i.test(src) || f.id === 'game_frame' || f.name === 'game_frame' || f.id === 'ifm' || f.name === 'ifm';
        }) || iframes.find((f) => {
          const r = f.getBoundingClientRect();
          return r.width >= 300 && r.height >= 300;
        });
        if (!${shouldHideOuter} || !gameIframe) {
          if (style) style.remove();
          document.querySelectorAll('[data-cs-anc]').forEach((el) => el.removeAttribute('data-cs-anc'));
          if (gameIframe) gameIframe.removeAttribute('data-cs-outer-game');
          return;
        }
        gameIframe.setAttribute('data-cs-outer-game', '1');
        let p = gameIframe.parentElement;
        while (p && p !== document.documentElement) {
          p.setAttribute('data-cs-anc', '1');
          p = p.parentElement;
        }
        if (!style) {
          style = document.createElement('style');
          style.id = id;
          document.documentElement.appendChild(style);
        }
        style.textContent = \`
          html, body {
            margin: 0 !important; padding: 0 !important; overflow: hidden !important;
            background: #070b0f !important; width: ${vpW}px !important; height: ${vpH}px !important;
          }
          header, footer, nav, aside, .dmm-ntgnavi, [class*="ntgnavi"], #ntg-recommend {
            display: none !important;
          }
          [data-cs-anc="1"] {
            transform: none !important; filter: none !important; perspective: none !important;
            contain: none !important; clip-path: none !important; opacity: 1 !important;
            visibility: visible !important; overflow: visible !important;
          }
          iframe[data-cs-outer-game="1"] {
            position: fixed !important; top: 0 !important; left: 0 !important;
            width: ${vpW}px !important; height: ${vpH}px !important;
            min-height: 0 !important; max-width: none !important; max-height: none !important;
            border: 0 !important; margin: 0 !important; padding: 0 !important;
            opacity: 1 !important; visibility: visible !important; display: block !important;
            z-index: 2147483640 !important; background: transparent !important;
          }
        \`;
      })()`, true).catch(() => {});
    }

    // On DMM/FANZA mid-frame (osapi / artemis), expand inner game iframe to fill viewport cleanly
    if (/osapi\.dmm\.(com|co\.jp)\/gadgets\/ifr/i.test(url) || /artemis\.games\.dmm\.(com|co\.jp)/i.test(url)) {
      frame.executeJavaScript(`(() => {
        const id = 'cs-helper-pure-mid';
        let style = document.getElementById(id);
        const gameIframe = [...document.querySelectorAll('iframe')].find(
          (f) => /crave-saga\\.net/i.test(f.src || '') || f.id === 'ifm' || f.name === 'ifm'
        );
        if (!${enabled} || !gameIframe) {
          if (style) style.remove();
          if (gameIframe) gameIframe.removeAttribute('data-cs-mid-game');
          return;
        }
        gameIframe.setAttribute('data-cs-mid-game', '1');
        let p = gameIframe.parentElement;
        while (p && p !== document.documentElement) {
          p.setAttribute('data-cs-anc', '1');
          p = p.parentElement;
        }
        if (!style) {
          style = document.createElement('style');
          style.id = id;
          document.documentElement.appendChild(style);
        }
        style.textContent = \`
          html, body {
            margin: 0 !important; padding: 0 !important; overflow: hidden !important;
            background: #070b0f !important; width: ${vpW}px !important; height: ${vpH}px !important;
          }
          [data-cs-anc="1"] {
            transform: none !important; filter: none !important; contain: none !important;
            opacity: 1 !important; visibility: visible !important; overflow: visible !important;
          }
          iframe:not([data-cs-mid-game="1"]) {
            pointer-events: none !important; width: 0 !important; height: 0 !important; opacity: 0 !important;
          }
          iframe[data-cs-mid-game="1"] {
            position: fixed !important; top: 0 !important; left: 0 !important;
            width: ${vpW}px !important; height: ${vpH}px !important;
            min-height: 0 !important; max-width: none !important; max-height: none !important;
            border: 0 !important; margin: 0 !important; padding: 0 !important;
            opacity: 1 !important; visibility: visible !important; display: block !important;
            z-index: 2147483640 !important; background: transparent !important;
          }
        \`;
      })()`, true).catch(() => {});
    }

    if ((gameFrame && frame === gameFrame) || (gameFrameUrl && url === gameFrameUrl) || isLikelyGameClientUrl(url)) {
      frame.executeJavaScript(`(() => {
        const id = 'cs-helper-pure-inner';
        let style = document.getElementById(id);
        if (!${enabled}) {
          if (style) style.remove();
          if (window.cc && cc.view && typeof cc.view.getDesignResolutionSize === 'function') {
            const d = cc.view.getDesignResolutionSize();
            const restoreW = d && d.width > d.height ? 1186 : 375;
            cc.view.setFrameSize(restoreW, 667);
          }
          return;
        }
        window.scrollTo(0, 0);
        if (!style) {
          style = document.createElement('style');
          style.id = id;
          document.documentElement.appendChild(style);
        }
        style.textContent = \`
          html, body {
            margin: 0 !important; padding: 0 !important; overflow: hidden !important;
            scrollbar-width: none !important;
            background: #070b0f !important;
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
            margin: 0 !important; padding: 0 !important;
            width: ${vpW}px !important; height: ${vpH}px !important;
            display: flex !important; align-items: center !important; justify-content: center !important;
          }
          .GG_header {
            position: fixed !important; top: 0 !important; left: 0 !important;
            width: ${vpW}px !important; height: ${vpH}px !important;
            margin: 0 !important; padding: 0 !important;
            display: flex !important; align-items: center !important; justify-content: center !important;
            background: #070b0f !important;
          }
          #GameDiv, #Cocos2dGameContainer {
            position: relative !important; top: auto !important; left: auto !important;
            right: auto !important; bottom: auto !important;
            margin: 0 auto !important;
            flex-shrink: 0 !important;
            box-shadow: 0 0 28px rgba(0, 0, 0, 0.85) !important;
          }
        \`;
        if (window.cc && cc.view && cc.game && cc.game.frame && typeof cc.view.setFrameSize === 'function') {
          const pad = 8;
          const availW = Math.max(200, ${vpW} - pad);
          const availH = Math.max(240, ${vpH} - pad);
          const d = typeof cc.view.getDesignResolutionSize === 'function' ? cc.view.getDesignResolutionSize() : null;
          const isLandscape = Boolean(d && d.width > d.height);
          const ratio = isLandscape ? (1186 / 667) : (375 / 667);
          let h = availH;
          let w = Math.round(h * ratio);
          if (w > availW) {
            w = availW;
            h = Math.round(w / ratio);
          }
          const cur = typeof cc.view.getFrameSize === 'function' ? cc.view.getFrameSize() : { width: 0, height: 0 };
          if (Math.abs(cur.width - w) > 2 || Math.abs(cur.height - h) > 2) {
            cc.view.setFrameSize(w, h);
          }
          // Ensure Cocos frame/container stays centered horizontally even if EROLABS sets inline left/margin
          const frameEl = cc.game.frame || document.getElementById('GameDiv') || document.getElementById('Cocos2dGameContainer');
          if (frameEl && frameEl.style) {
            frameEl.style.marginLeft = 'auto';
            frameEl.style.marginRight = 'auto';
            frameEl.style.left = '0px';
          }
        }
      })()`, true).catch(() => {});
    }
  }
}

async function ensureEngineBridgeInjected(frame) {
  const alreadyLoaded = await frame
    .executeJavaScript('Boolean(window.__CS_HELPER__ && window.__CS_HELPER__.version === "3.0.0-tw.14.quest6")', true)
    .catch(() => false);
  if (!alreadyLoaded) {
    await frame.executeJavaScript(ENGINE_BRIDGE_CODE, true);
  }
}

async function applyPowerSaverToSlot(slotId, force = false) {
  const ctx = slots[slotId];
  const frame = findGameClientFrame(slotId);
  if (!ctx || !frame) return false;
  const enabled = Boolean(config && config.powerSaverMode);
  const frameUrl = typeof frame.url === 'string' ? frame.url : '';
  if (
    !force &&
    ctx.powerSaverAppliedFrame === frame &&
    ctx.powerSaverAppliedUrl === frameUrl &&
    ctx.powerSaverAppliedState === enabled
  ) {
    return false;
  }
  try {
    await ensureEngineBridgeInjected(frame);
    const res = await frame.executeJavaScript(
      `window.__CS_HELPER__ && window.__CS_HELPER__.setPowerSaver(${enabled})`,
      true
    );
    if (res && res.ok) {
      ctx.powerSaverAppliedFrame = frame;
      ctx.powerSaverAppliedUrl = frameUrl;
      ctx.powerSaverAppliedState = enabled;
      return true;
    }
  } catch {}
  return false;
}

const READONLY_ENGINE_EXPR_RE = /^(?:\(?window\.__CS_HELPER__\s*&&\s*(?:typeof\s+)?)?window\.__CS_HELPER__\.(?:locateWikiTarget|getWikiDetail|getSnapshot|getAccountIdentity|requestStop|clearStop|setPowerSaver|reclaimIdleMemory|getPartyStatus|getRepeatableQuestStages|getFavoriteQuestStages|collectSmartDeckRoster|getDeckOverview|getRingOverview|getScoreAttackOverview|getRaidBossCatalog|getWeaponQuestOverview|exportMasterTextById|installI18nPatch|runDiagnosticsProbe|detectCapabilities|scanUnreadStories|drainGachaRecords|previewEventExchange)\b/;

class DispatchStoppedError extends Error {}

async function execInEngine(slotId, expression, beforeDispatch) {
  const rs = slots[slotId] && slots[slotId].runningState;
  const isReadonly = READONLY_ENGINE_EXPR_RE.test(String(expression || ''));
  const token = rs?.running ? rs.runToken : null;
  const checkStop = () => {
    if (!isReadonly && (rs?.stopping || (token != null && (!rs.running || token !== rs.runToken)))) throw new DispatchStoppedError('已收到停止指令，不再向游戏发送新的操作请求');
  };
  checkStop();
  const watching = config?.raidReconnect && rs?.running && rs.mode === 'raid' && rs.accountFingerprint;
  const poll = watching && expression.startsWith('window.__CS_HELPER__.pollActiveBattle(');
  const frame = findGameClientFrame(slotId);
  if (!frame) {
    if (poll && !slots[slotId].rendererGone) return {state:'loading'};
    throw new Error(`账号 ${slotId} 尚未检测到 ${getEditionLabel(slotId)} 游戏画面，请先在对应窗口登录并进入游戏。`);
  }
  await ensureEngineBridgeInjected(frame);
  checkStop();
  const entering = /^window\.__CS_HELPER__\.ensureInGame\(/.test(expression);
  if (rs?.running && !isReadonly && (!entering || rs.accountFingerprint)) {
    const liveId = await frame
      .executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.getAccountIdentity ? window.__CS_HELPER__.getAccountIdentity() : null', true)
      .catch(() => null);
    checkStop();
    const liveFp = liveId?.ready === true && typeof liveId.accountFingerprint === 'string' ? liveId.accountFingerprint.trim() : '';
    if (!liveFp) {
      // No identity means no dispatch. Only propagate a read-only connection signal.
      if (poll && liveId?.connection === 'loading') return {state:'loading'};
      if (watching && ['title','disconnected'].includes(liveId?.connection)) {
        const reason = '战斗连接中断或已返回标题';
        if (poll) return {state:'disconnected', reason};
        if (expression.startsWith('window.__CS_HELPER__.raidNextStep(')) return {action:'disconnected',summary:reason};
      }
      stopSlotRunInternal(slotId, '执行前无法确认当前账号身份');
      throw new Error('执行前无法确认当前账号身份，已暂停操作以防跨号误操作');
    }
    checkConcurrentAccount(slotId, liveFp);
    if (!rs.accountFingerprint) rs.accountFingerprint = liveFp;
    if (liveFp !== rs.accountFingerprint) {
      stopSlotRunInternal(slotId, '执行中检测到账号切换');
      throw new Error('执行中检测到账号已切换，已立即拦截并停止当前任务');
    }
  } else if (!isReadonly && ALL_SLOTS.some(id => Number(id) !== Number(slotId) &&
      slots[id]?.runningState?.running && getSlotRegion(id) === getSlotRegion(slotId))) {
    const liveId = await frame
      .executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.getAccountIdentity ? window.__CS_HELPER__.getAccountIdentity() : null', true)
      .catch(() => null);
    const fp = (liveId?.ready === true && typeof liveId.accountFingerprint === 'string' && liveId.accountFingerprint.trim()) ||
      slots[slotId]?.engine?.player?.accountFingerprint || '';
    if (!fp) {
      throw new Error(`同区服已有其他窗口正在执行任务，且无法确认账号 ${slotId} 的角色身份，已阻止并发写操作`);
    }
    checkConcurrentAccount(slotId, fp);
  }
  checkStop();
  if (beforeDispatch) beforeDispatch();
  return frame.executeJavaScript(expression, true);
}

async function tryAutoEnterTwErolabsGame(slotId, view, pageUrl) {
  const ctx = slots[slotId];
  if (!ctx || !view || view.webContents.isDestroyed()) return;
  if (!config || config.twAutoEnterGame === false) return;
  if (!EROLABS_HOST_RE.test(pageUrl) || /\/(?:login|register|signup|checkout|pay|payment)/i.test(pageUrl)) return;

  const now = Date.now();
  if (ctx.twAutoEnterLastUrl !== pageUrl) {
    ctx.twAutoEnterLastUrl = pageUrl;
    ctx.twAutoEnterClicks = 0;
    ctx.twAutoEnterLastClickAt = 0;
  }
  if ((ctx.twAutoEnterClicks || 0) >= 2) return;
  if (ctx.twAutoEnterLastClickAt && now - ctx.twAutoEnterLastClickAt < 8000) return;
  if (ctx.twAutoEnterLastProbeAt && now - ctx.twAutoEnterLastProbeAt < 2000) return;
  ctx.twAutoEnterLastProbeAt = now;

  try {
    const res = await view.webContents.executeJavaScript(
      `(() => {
        try {
          if (document.readyState === 'loading') return { status: 'loading' };
          // Never interfere with CAPTCHA / anti-bot gates
          const hasCaptcha = Boolean(
            document.querySelector('iframe[src*="challenges.cloudflare"], iframe[src*="recaptcha"], iframe[src*="hcaptcha"], .cf-turnstile, .g-recaptcha, .h-captcha')
          );
          if (hasCaptcha) return { status: 'captcha' };
          const isVisible = (el) => {
            if (!el) return false;
            const st = window.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 12 && r.height > 12;
          };
          const pwInputs = Array.from(document.querySelectorAll('input[type="password"]'));
          if (pwInputs.some(isVisible)) return { status: 'login_form' };
          const loginLinks = Array.from(document.querySelectorAll('header a, nav a, .header a, a[href*="login"]'));
          const hasVisibleLoginCta = loginLinks.some((a) => {
            if (!isVisible(a)) return false;
            const txt = (a.innerText || a.textContent || '').trim();
            return /^(?:登录|登入|登錄|login|sign\\s*in)$/i.test(txt);
          });
          if (hasVisibleLoginCta) return { status: 'not_logged_in' };

          // 1) Explicit online-play / start-game text buttons (desktop & mobile)
          const PLAY_RE = /(?:开始线上游戏|開始線上遊戲|开始网页游戏|開始網頁遊戲|线上开始游戏|線上開始遊戲|立即开始游戏|立即開始遊戲|^开始游戏$|^開始遊戲$|^play\\s*online$|^play\\s*now$)/i;
          const clickableSel = 'button, a, [role="button"], .btn, .play-btn, div[class*="play"], div[class*="start"], div[class*="web"], div[class*="btn"]';
          const candidates = Array.from(document.querySelectorAll(clickableSel));
          for (const el of candidates) {
            if (!isVisible(el)) continue;
            const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
            if (!txt || txt.length > 24) continue;
            if (PLAY_RE.test(txt)) {
              el.click();
              return { status: 'clicked', text: txt };
            }
          }

          // 2) EROLABS narrow/mobile layout: "线上游玩 / 線上遊玩 / Play Online" section containing a "Web" button
          const ONLINE_HEAD_RE = /(?:线上游玩|線上遊玩|在线游玩|在線遊玩|网页版|網頁版|play\\s*online|browser\\s*play)/i;
          const WEB_BTN_RE = /^(?:web|web\\s*play|web版|网页游玩|網頁遊玩)$/i;
          const allEls = Array.from(document.querySelectorAll('button, a, [role="button"], div, span'));
          for (const el of allEls) {
            if (!isVisible(el)) continue;
            const txt = (el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim();
            if (!WEB_BTN_RE.test(txt)) continue;
            // Verify this "Web" control belongs to the "线上游玩 / 線上遊玩" section (or is a wide pill button on the game page)
            let p = el.parentElement;
            let inOnlineSection = false;
            for (let depth = 0; p && depth < 4; depth++, p = p.parentElement) {
              const pTxt = (p.innerText || p.textContent || '').slice(0, 120);
              if (ONLINE_HEAD_RE.test(pTxt)) {
                inOnlineSection = true;
                break;
              }
            }
            const rect = el.getBoundingClientRect();
            if (inOnlineSection || (rect.width >= 160 && rect.height >= 28 && rect.height <= 90)) {
              const target = el.closest('a, button, [role="button"]') || el;
              target.click();
              return { status: 'clicked', text: '线上游玩 · ' + txt };
            }
          }
          return { status: 'no_button' };
        } catch (err) {
          return { status: 'error', error: String(err) };
        }
      })()`,
      true
    );
    if (res && res.status === 'clicked') {
      ctx.twAutoEnterClicks = (ctx.twAutoEnterClicks || 0) + 1;
      ctx.twAutoEnterLastClickAt = Date.now();
      addLog('info', `已检测到已登录的 EROLABS 页面，自动点击「${res.text}」进入游戏…`, slotId);
    }
  } catch {}
}

async function pollSingleSlotState(slotId) {
  const ctx = slots[slotId];
  const view = ctx.view;
  if (!view || view.webContents.isDestroyed()) return;
  const pollSeq = (ctx.pollSeq || 0) + 1;
  ctx.pollSeq = pollSeq;
  const pollEpoch = ctx.cacheEpoch || 0;
  const pollEdition = getSlotEdition(slotId);
  const isStalePoll = () =>
    ctx.pollSeq !== pollSeq || (ctx.cacheEpoch || 0) !== pollEpoch || getSlotEdition(slotId) !== pollEdition;

  const pageUrl = view.webContents.getURL() || '';
  const frame = await findGameClientFrameAsync(slotId);
  if (isStalePoll()) return;

  if (config.pureCanvas && slotId <= getSlotCount()) {
    applyPureCanvasFormatting(slotId).catch(() => {});
  }

  if (!frame) {
    const slotRegion = getSlotRegion(slotId);
    const edLabel = getEditionLabel(slotId);
    const isErolabsLogin = /ero-labs\.[a-z0-9.-]+\/.*login/i.test(pageUrl);
    const isDmmLogin = /accounts\.dmm\.(co\.jp|com)/i.test(pageUrl);
    const isErolabsPage = EROLABS_HOST_RE.test(pageUrl);
    const isDmmPage = DMM_HOST_RE.test(pageUrl);

    let key = 'WAITING_FRAME';
    let label = `正在连接 ${edLabel}…`;
    if (isDmmLogin) {
      key = 'DMM_LOGIN';
      label = `请登录账号 ${slotId} 的 DMM / FANZA 账号`;
    } else if (isErolabsLogin) {
      key = 'EROLABS_LOGIN';
      label = `请登录账号 ${slotId} 的 EROLABS 账号`;
    } else if (isDmmPage && slotRegion === 'jp') {
      key = 'DMM_ENTRY';
      label = `请在左侧完成年龄确认并进入 ${edLabel}`;
    } else if (isErolabsPage) {
      key = 'EROLABS_ENTRY';
      label = `请在左侧登录并点击「開始遊戲」进入 ${edLabel}`;
      if (slotRegion === 'tw' && config && config.twAutoEnterGame !== false) {
        void tryAutoEnterTwErolabsGame(slotId, view, pageUrl);
      }
    }

    ctx.engine = {
      connected: false,
      frameFound: false,
      pageUrl,
      ready: false,
      loggedIn: false,
      place: { key, label, inGame: false },
      capabilities: null,
      player: null,
      badges: null,
      decks: [],
    };
    return;
  }

  try {
    await ensureEngineBridgeInjected(frame);
    if (isStalePoll()) return;
    const snap = await frame.executeJavaScript('window.__CS_HELPER__.getSnapshot()', true);
    if (isStalePoll()) return;
    ctx.engine = {
      connected: Boolean(snap && snap.ready),
      frameFound: true,
      pageUrl,
      ...snap,
    };
    if (snap && snap.ready) {
      if (snap.player && snap.player.level > 0) {
        recordAssetHistorySnapshot(slotId, {
          freeGem: snap.player.freeGem ?? snap.player.gem,
          totalGem: snap.player.totalGem ?? snap.player.gem,
          level: snap.player.level,
        });
        const { accountKey, region } = getSlotAccountLedgerKey(slotId);
        const ledger = loadDailyLedger();
        if (
          recordResourceBalanceSnapshot(ledger, {
            accountKey,
            region,
            freeGem: snap.player.freeGem ?? snap.player.gem,
            paidGem: snap.player.paidGem,
            gold: snap.player.gold,
            apPotions: snap.player.apPotions,
            bpPotions: snap.player.bpPotions,
            skipTickets: snap.player.skipTickets,
          })
        ) {
          saveDailyLedger();
        }
        void pumpSlotGachaRecords(slotId, frame);
      }
      if (config && config.powerSaverMode) {
        void applyPowerSaverToSlot(slotId);
      }
      // Runtime JP->CN i18n hook applies automatically ONLY to JP slots
      if (getSlotRegion(slotId) === 'jp') {
        void syncI18nToSlot(slotId, false);
        if (config && config.cnPatchEnabled && config.cnProvider !== 'offline') {
          void pumpSlotTranslations(slotId);
        }
      }
      if (snap.place && snap.place.inGame && ctx.officialI18nSyncedFrame !== frame) {
        ctx.officialI18nSyncedFrame = frame;
        void maybeAutoSyncOfficialI18n(slotId);
      }
    }
  } catch {
    if (isStalePoll()) return;
    ctx.engine = {
      connected: false,
      frameFound: true,
      pageUrl,
      ready: false,
      loggedIn: false,
      place: { key: 'LOADING', label: '正在连接 Cocos 游戏引擎…', inGame: false },
      player: null,
      badges: null,
      decks: [],
    };
  }
}

async function pollEngineState() {
  const tasks = [pollSingleSlotState(1)];
  for (const sid of ALL_SLOTS) {
    if (sid !== 1 && slots[sid].view && !slots[sid].view.webContents.isDestroyed()) {
      tasks.push(pollSingleSlotState(sid));
    }
    trySoftReclaimSlotMemory(sid);
  }
  await Promise.all(tasks);
  pushState();
}

// Keep persistent login partitions, but avoid a second HTTP disk cache
// alongside the managed resource store. Set on first use of each partition.
function gameSession(partition) {
  return session.fromPartition(partition, { cache: false });
}

async function ensureSlotViewCreated(slotId) {
  const ctx = slots[slotId];
  const targetPartition = getSlotPartition(slotId);
  const slotRegion = getSlotRegion(slotId);
  ctx.partition = targetPartition;

  if (ctx.view && !ctx.view.webContents.isDestroyed()) {
    return ctx.view;
  }

  const slotSession = gameSession(targetPartition);
  if (!configuredPartitions.has(targetPartition)) {
    configuredPartitions.add(targetPartition);
    ctx.sessionConfigured = true;
    slotSession.setUserAgent(cleanUserAgent(slotSession.getUserAgent()));
    if (typeof slotSession.setPermissionRequestHandler === 'function') {
      slotSession.setPermissionRequestHandler((_wc, _permission, callback) => {
        try { callback(false); } catch {}
      });
    }
    if (typeof slotSession.setPermissionCheckHandler === 'function') {
      slotSession.setPermissionCheckHandler(() => false);
    }

    slotSession.webRequest.onBeforeRequest((details, callback) => {
      if (BLOCKED_AD_TRACKERS.test(details.url)) {
        callback({ cancel: true });
        return;
      }
      if (assetCache && !(ctx.bypassAssetsUntil > Date.now()) && details.method === 'GET') {
        const redirectURL = assetCache.getRedirectUrlIfCached(details.url);
        if (redirectURL) {
          callback({ redirectURL });
          return;
        }
      }
      callback({});
    });

    slotSession.webRequest.onCompleted((details) => {
      if (ctx.partition === targetPartition && details.resourceType === 'xhr' &&
          details.statusCode >= 200 && details.statusCode < 400 && !details.fromCache &&
          (!details.webContentsId || details.webContentsId === ctx.view?.webContents.id)) {
        ctx.lastResponse = Date.now();
      }
      if (assetCache && !(ctx.bypassAssetsUntil > Date.now()) && details.webContentsId > 0 && details.method === 'GET' && details.statusCode === 200) {
        assetCache.recordCompletedAsset(details.url, slotSession);
      }
    });

    if (typeof slotSession.webRequest.onErrorOccurred === 'function') {
      slotSession.webRequest.onErrorOccurred((details) => {
        if (assetCache && typeof assetCache.isLocalCacheUrl === 'function' && assetCache.isLocalCacheUrl(details.url)) {
          const now = Date.now();
          if (!(ctx.bypassAssetsUntil > now)) {
            ctx.bypassAssetsUntil = now + 10 * 60 * 1000;
            addLog('warn', `检测到本地资源缓存回环加载失败（${details.error || 'network_error'}），已自动绕过本地缓存直连官方资源 10 分钟；如画面卡住请点右上角刷新`, slotId);
          }
        }
      });
    }
  }

  await applyProxyToSingleSession(slotSession, slotRegion, slotId === 1);

  const view = new WebContentsView({
    webPreferences: {
      partition: targetPartition,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      sandbox: true,
      devTools: !IS_HARDENED,
    },
  });

  ctx.view = view;
  view.setBackgroundColor('#070b0f');
  view.webContents.setUserAgent(cleanUserAgent(view.webContents.getUserAgent()));
  view.webContents.setAudioMuted(isSlotMuted(slotId));

  // Auto-focus activeSlot in sidebar whenever user clicks directly inside either game screen in dual mode!
  view.webContents.on('focus', () => {
    if (config && config.dualMode && config.activeSlot !== slotId) {
      config.activeSlot = slotId;
      saveConfig();
      pushState();
    }
  });

  // Restrict top-level navigations in game views to allowlisted HTTPS game/login/captcha origins
  view.webContents.on('will-navigate', (event, navUrl) => {
    if (!isAllowedGameNavigationUrl(navUrl)) {
      event.preventDefault();
      addLog('warn', `已拦截游戏窗口跳往非白名单地址：${sanitizeUrlForShare(navUrl)}`, slotId);
    }
  });

  view.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        return { action: 'deny' };
      }
      if (ALLOWED_POPUP_HOST_RE.test(parsed.hostname)) {
        // If EROLABS / DMM opens the web game client in a new tab/window, load it directly in the current game slot!
        if (
          GAME_CLIENT_URL_RE.test(url) ||
          /play|game|client|index/i.test(parsed.pathname)
        ) {
          if (!/login|oauth|signin|auth/i.test(parsed.pathname)) {
            view.webContents.loadURL(url);
            return { action: 'deny' };
          }
        }
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            width: 520,
            height: 680,
            parent: mainWindow,
            title: `${getEditionLabel(slotId)} 登录 · 账号 ${slotId}`,
            webPreferences: {
              partition: targetPartition,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: true,
            },
          },
        };
      }
      if (isAllowedExternalLinkUrl(url)) {
        shell.openExternal(url).catch(() => {});
      } else {
        addLog('warn', `已拦截非白名单外链弹窗：${sanitizeUrlForShare(url)}`, slotId);
      }
    } catch {}
    return { action: 'deny' };
  });

  view.webContents.on('render-process-gone', () => {
    if (ctx.view !== view) return;
    const msg = '游戏渲染进程已退出，已停止本窗口任务，请重新打开游戏并核对战况';
    ctx.rendererGone = true;
    ctx.rendererAbort?.abort(new Error(msg));
    ctx.runAbort?.abort(new Error(msg));
    stopSlotRunInternal(slotId, msg);
    addLog('error', msg, slotId);
    sendDesktopNotice('游戏窗口已退出', msg, slotId);
  });

  view.webContents.on('did-finish-load', () => {
    if (ctx.view !== view) return;
    ctx.rendererGone = false;
    ctx.loadGeneration = (ctx.loadGeneration || 0) + 1;
    applyPureCanvasFormatting(slotId).catch(() => {});
    pollSingleSlotState(slotId).then(pushState).catch(() => {});
  });

  view.webContents.on('did-frame-finish-load', () => {
    applyPureCanvasFormatting(slotId).catch(() => {});
    pollSingleSlotState(slotId).then(pushState).catch(() => {});
  });

  view.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame && errorCode !== -3 && !String(validatedURL).startsWith('data:')) {
      const edLbl = getEditionLabel(slotId);
      addLog('warn', `${edLbl} 页面加载失败 (${errorDescription})：请检查对应区服的网络代理设置后点击刷新。`, slotId);
      if (ctx.reconnecting) return; // 保留原入口，禁止把错误说明页当作刷新目标。
      const errHtml = encodeURIComponent(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
  body { margin:0; height:100vh; display:grid; place-items:center; background:#070b0f; color:#e7f1f6;
         font-family:-apple-system,"PingFang SC",sans-serif; text-align:center; padding:20px; }
  .box { max-width:400px; background:#121b24; border:1px solid rgba(145,179,201,.2); border-radius:14px; padding:20px; }
  h2 { margin:0 0 8px; font-size:16px; color:#ff9685; }
  p { margin:0 0 12px; font-size:12.5px; color:#93aab9; line-height:1.6; word-break:break-all; }
  code { display:inline-block; padding:3px 8px; border-radius:6px; background:#090e13; color:#f5c76b; font-size:11.5px; }
</style></head><body><div class="box">
  <h2>账号 ${slotId} · 无法连接 ${edLbl}</h2>
  <p>请点击右上角「设置 → 网络与区服」检查该区服独立代理配置，随后点击「刷新」。</p>
  <code>${errorDescription} (${errorCode})</code>
</div></body></html>`);
      view.webContents.loadURL(`data:text/html;charset=utf-8,${errHtml}`).catch(() => {});
    }
  });

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.contentView.addChildView(view);
    layoutGameViews();
  }

  addLog('info', `正在为账号 ${slotId} 打开《神绊的导师》${getEditionLabel(slotId)}（独立分区 ${slotRegion.toUpperCase()}）…`, slotId);
  view.webContents.loadURL(getGameEntryUrl(slotId));

  return view;
}

async function switchSlotEdition(slotId, nextEditionId) {
  const target = normalizeSlotId(slotId);
  const busy = getSlotBusyBlockReason(target, '切换区服');
  if (busy) {
    addLog('warn', busy, target);
    return { ok: false, blocked: true, error: busy };
  }
  const nextEd = normalizeEditionId(nextEditionId);
  const prevEd = getSlotEdition(target);
  if (nextEd === prevEd) return buildPublicState();

  return withConnectionChange([target], async () => {
    const prevRegion = getRegionGroup(prevEd);
    const nextRegion = getRegionGroup(nextEd);
    const ctx = slots[target];
    if (ctx.runningState.running || ctx.runningState.stopping) {
      const activeBusy = `已拦截切换区服：账号 ${target} 当前正在执行任务或等待结算停止`;
      addLog('warn', activeBusy, target);
      return { ok: false, blocked: true, error: activeBusy };
    }

    const profile = getSlotProfile(target);
    profile.edition = nextEd;
    if (nextEd === 'tw_com' || nextEd === 'tw_cloud') {
      config.twEntryUrl = EDITIONS[nextEd].entryUrl;
    }
    saveConfig();

    ctx.detectedGameFrameUrl = '';
    ctx.detectedGameFrameOrigin = '';
    ctx.i18nFrameRef = null;
    resetSlotModuleCaches(target);
    ctx.engine = makeEmptySnapshot(`正在切换至 ${getEditionMeta(nextEd).label}…`);

    if (prevRegion !== nextRegion) {
      // Recreate WebContentsView on the new region's isolated partition so BOTH JP & TW login cookies stay preserved!
      if (ctx.view) {
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.contentView.removeChildView(ctx.view);
          }
          if (!ctx.view.webContents.isDestroyed()) {
            ctx.view.webContents.close();
          }
        } catch {}
        ctx.view = null;
      }
      if (target <= getSlotCount()) {
        await ensureSlotViewCreated(target);
        layoutGameViews();
      }
      addLog('success', `账号 ${target} 已切换至 ${getEditionMeta(nextEd).label}（原区服登录态已保留）`, target);
    } else {
      if (ctx.view && !ctx.view.webContents.isDestroyed()) {
        ctx.view.webContents.loadURL(getGameEntryUrl(target));
      }
      addLog('info', `账号 ${target} 已切换入口为 ${getEditionMeta(nextEd).label}`, target);
    }

    pushState();
    return buildPublicState();
  });
}

function destroySlotView(slotId) {
  const sid = Number(slotId);
  if (!ALL_SLOTS.includes(sid) || sid === 1) return { ok: false, error: '无效的槽位' };
  const busy = getSlotBusyBlockReason(sid, '关闭账号窗口');
  if (busy) {
    addLog('warn', busy, sid);
    return { ok: false, blocked: true, error: busy };
  }
  const ctx = slots[sid];
  if (ctx.view) {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(ctx.view);
      }
      if (!ctx.view.webContents.isDestroyed()) {
        ctx.view.webContents.close();
      }
    } catch {}
    ctx.view = null;
  }
  ctx.rendererAbort?.abort(new DispatchStoppedError('窗口已关闭'));
  ctx.runSeq = (ctx.runSeq || 0) + 1;
  ctx.engine = makeEmptySnapshot(`账号 ${sid} 进程已关闭（重新切换多开将自动恢复登录态）`);
  ctx.runningState = makeEmptyRunningState();
  resetSlotModuleCaches(sid);

  // Step down slotCount cleanly without closing other active slots
  const curCount = getSlotCount();
  if (sid >= 2) {
    slots[sid].hiddenInMulti = true;
    let maxVisible = 1;
    for (let i = curCount; i >= 2; i--) {
      if (!slots[i].hiddenInMulti) {
        maxVisible = i;
        break;
      }
    }
    if (maxVisible < curCount) {
      for (let i = maxVisible + 1; i <= curCount; i++) {
        slots[i].hiddenInMulti = false;
      }
      config.slotCount = maxVisible;
    }
  }
  const visible = getVisibleSlots();
  config.dualMode = visible.length >= 2;
  if (!visible.includes(config.activeSlot)) {
    config.activeSlot = visible[visible.length - 1] || 1;
  }
  saveConfig();
  layoutGameViews();
  updatePowerBlocker();
  pushState();
  return { ok: true };
}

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
  equipSale: '武器仓库安全清理（狗粮出售）',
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

function checkConcurrentAccount(slotId, fingerprint) {
  if (!fingerprint) return;
  const other = ALL_SLOTS.find(id => Number(id) !== Number(slotId) &&
    slots[id]?.runningState?.running && slots[id].runningState.accountFingerprint === fingerprint &&
    getSlotRegion(id) === getSlotRegion(slotId));
  if (other) throw new Error(`同区服角色已在窗口 ${other} 执行任务，已阻止重复操作`);
}

function beginSlotRun(slotId, mode, progressText = '') {
  const ctx = slots[slotId];
  const rs = ctx.runningState;
  if (changingConnections.has(slotId)) throw new Error('正在切换连接，请等待完成后再启动任务');
  if (rs.running || rs.stopping) {
    throw new Error(`账号 ${slotId} 已有自动化任务正在执行中，请等待完成或先点击「停止」。`);
  }
  if (ctx.rendererGone) throw new Error('游戏窗口已退出，请先重新打开游戏');
  checkConcurrentAccount(slotId, ctx.engine?.player?.accountFingerprint);
  ctx.runAbort = reconnect.controller();
  ctx.rendererAbort = reconnect.controller();
  const runToken = (ctx.runSeq || 0) + 1;
  ctx.runSeq = runToken;
  rs.runToken = runToken;
  rs.running = true;
  rs.stopping = false;
  rs.accountFingerprint = (ctx.engine && ctx.engine.player && ctx.engine.player.accountFingerprint) || null;
  rs.mode = mode;
  rs.currentTask = mode;
  rs.progressText = progressText;
  rs.taskStatuses = {};
  const frame = findGameClientFrame(slotId);
  if (frame) {
    frame.executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.clearStop && window.__CS_HELPER__.clearStop()', true).catch(() => {});
  }
  updatePowerBlocker();
  pushState();
  return runToken;
}

async function withSlotActionLock(slotId, mode, progressText, fn) {
  const target = normalizeSlotId(slotId);
  const busy = getSlotBusyBlockReason(target, '执行当前操作');
  if (busy) {
    return { ok: false, busy: true, blocked: true, error: busy };
  }
  let runToken;
  try {
    runToken = beginSlotRun(target, mode, progressText);
  } catch (err) {
    return { ok: false, busy: true, error: (err && err.message) || String(err) };
  }
  try {
    return await fn();
  } finally {
    await finishSlotRun(target, runToken);
  }
}

async function finishSlotRun(slotId, runToken = null) {
  const ctx = slots[slotId];
  const rs = ctx && ctx.runningState;
  if (!rs) return;
  if (runToken !== null && rs.runToken !== runToken) {
    return;
  }
  rs.running = false;
  rs.stopping = false;
  rs.mode = null;
  rs.currentTask = null;
  rs.progressText = '';
  ctx.runAbort?.abort();
  ctx.runAbort = null;
  ctx.rendererAbort?.abort();
  ctx.rendererAbort = null;
  const frame = ctx.rendererGone ? null : findGameClientFrame(slotId);
  if (frame) {
    await reconnect.bounded(() => frame.executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.clearStop && window.__CS_HELPER__.clearStop()', true), 2500, null, '清理任务').catch(() => {});
  }
  updatePowerBlocker();
  if (!ctx.rendererGone) await reconnect.bounded(() => pollSingleSlotState(slotId), 4000, null, '同步状态').catch(() => {});
  pushState();
}

const FATAL_SESSION_OR_MAINT_RE =
  /维护|維護|メンテナンス|maintenance|HTTP\s*(?:401|403|503)|登录已过期|登入已過期|会话失效|セッション|session\s*expired|invalid\s*token/i;

function getSlotGemSnapshot(slotId) {
  const slot = slots[slotId];
  const p = slot && slot.engine && slot.engine.player;
  if (!p) return null;
  const paid = Number(p.paidGem);
  const free = Number(p.freeGem);
  if (!Number.isFinite(paid) || !Number.isFinite(free)) return null;
  return {
    paidGem: paid,
    freeGem: free,
    edition: getSlotEdition(slotId),
    cacheEpoch: slot.cacheEpoch || 0,
  };
}

function pauseSlotGuard(slotId, reason) {
  const target = normalizeSlotId(slotId);
  const ctx = slots[target];
  if (!ctx) return;
  ctx.stopSeq = (ctx.stopSeq || 0) + 1;
  ctx.guardPausedByStop = true;
  ctx.guardPauseReason = sanitizeLogText(String(reason || '已触发安全暂停')).slice(0, 240);
  ctx.guardPausedAt = Math.max(Date.now(), (ctx.guardPausedAt || 0) + 1);
  if (!saveConfig()) {
    config.autoGuardEnabled = false;
    addLog('error', '暂停状态保存失败，已关闭本次托管。重启前请检查磁盘和配置文件权限。', target);
  }
}

function recordSlotFault(slotId, errMsg, contextLabel = '') {
  const target = normalizeSlotId(slotId);
  const fault = classifyFault(sanitizeLogText(errMsg), contextLabel);
  if (slots[target]) {
    slots[target].lastFault = fault;
    if (slots[target].runningState) slots[target].runningState.lastFault = fault;
  }
  pushState();
  return fault;
}

function checkFatalErrorAndPause(slotId, errMsg, contextLabel) {
  const msg = String(errMsg || '');
  recordSlotFault(slotId, msg, contextLabel);
  if (/安全熔断|余额异常|安全告警/.test(msg)) {
    pauseSlotGuard(slotId, `${contextLabel}触发余额或消费安全告警`);
    return true;
  }
  if (FATAL_SESSION_OR_MAINT_RE.test(msg)) {
    pauseSlotGuard(slotId, `${contextLabel}检测到维护或登录失效`);
    return true;
  }
  return false;
}

function checkGemCircuitBreaker(slotId, beforeSnap, contextLabel) {
  if (!beforeSnap) return false;
  const afterSnap = getSlotGemSnapshot(slotId);
  if (!afterSnap) return false;
  if (afterSnap.edition !== beforeSnap.edition || afterSnap.cacheEpoch !== beforeSnap.cacheEpoch) {
    return false;
  }
  const paidDrop = beforeSnap.paidGem - afterSnap.paidGem;
  const freeDrop = beforeSnap.freeGem - afterSnap.freeGem;
  if (paidDrop > 0 || freeDrop > 0) {
    const rs = slots[slotId].runningState;
    rs.stopping = true;
    const frame = findGameClientFrame(slotId);
    if (frame) {
      frame
        .executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.requestStop && window.__CS_HELPER__.requestStop()', true)
        .catch(() => {});
    }
    const parts = [];
    if (paidDrop > 0) parts.push(`付费石 -${paidDrop}`);
    if (freeDrop > 0) parts.push(`免费石 -${freeDrop}`);
    const detail = parts.join('、');
    pauseSlotGuard(slotId, `${contextLabel}神绊石异常（${detail}）`);
    addLog(
      'error',
      `🚨 全局神绊石安全熔断（${contextLabel}）：检测到神绊石余额异常下降（${detail}），已立即中止该账号后续操作！请核对游戏内余额。`,
      slotId
    );
    sendDesktopNotice('神绊石安全熔断', `${contextLabel}检测到${detail}，已紧急停止`, slotId);
    pushState();
    return true;
  }
  return false;
}

async function maybeTakeMicroRest(slotId, doneCount, interval, label) {
  if (!config || config.humanizedDelay === false) return;
  if (!doneCount || doneCount % interval !== 0) return;
  const rs = slots[slotId] && slots[slotId].runningState;
  if (!rs || rs.stopping) return;
  const restMs = 3500 + Math.floor(Math.random() * 3500);
  const prevText = rs.progressText;
  rs.progressText = `${label} · 拟人化短暂停顿 (${(restMs / 1000).toFixed(1)}s)…`;
  pushState();
  await interruptibleSleep(slotId, restMs);
  if (rs && !rs.stopping) {
    rs.progressText = prevText;
    pushState();
  }
}

function sanitizeTransientTaskOptions(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  if (Number.isSafeInteger(Number(raw.eventId)) && Number(raw.eventId) > 0) {
    out.eventId = Number(raw.eventId);
  }
  if (raw.apReserve !== undefined && Number.isFinite(Number(raw.apReserve)) && Number(raw.apReserve) >= 0) {
    out.apReserve = Math.min(9999, Math.floor(Number(raw.apReserve)));
  }
  if (typeof raw.allowSkipTickets === 'boolean') out.allowSkipTickets = raw.allowSkipTickets;
  if (raw.eventDeckId !== undefined) {
    if (!out.eventId || !Number.isSafeInteger(raw.eventDeckId) || raw.eventDeckId < 0) throw new Error('活动扫荡队无效');
    out.eventDeckId = raw.eventDeckId;
  }
  if (typeof raw.onlyZeroAp === 'boolean') out.onlyZeroAp = raw.onlyZeroAp;
  if (raw.maxRuns !== undefined && Number.isFinite(Number(raw.maxRuns)) && Number(raw.maxRuns) > 0) {
    out.maxRuns = Math.min(99, Math.floor(Number(raw.maxRuns)));
  }
  if (typeof raw.allowBoxReset === 'boolean') out.allowBoxReset = raw.allowBoxReset;
  if (raw.boxStrategy !== undefined) {
    if (!['current', 'first', 'all', 'reset'].includes(raw.boxStrategy) || !out.eventId ||
        !Number.isSafeInteger(raw.maxDraws) || raw.maxDraws < 1 || raw.maxDraws > 9999) {
      throw new Error('请选择活动并检查抽箱策略和抽数上限');
    }
    out.boxStrategy = raw.boxStrategy;
    out.allowBoxReset = raw.boxStrategy === 'reset' && raw.allowBoxReset === true;
  }
  if (raw.boxReserve !== undefined) {
    if (!Number.isSafeInteger(raw.boxReserve) || raw.boxReserve < 0 || raw.boxReserve > 999999999) {
      throw new Error('预留箱币数量无效');
    }
    out.boxReserve = raw.boxReserve;
  }
  if (raw.maxDraws !== undefined && Number.isFinite(Number(raw.maxDraws)) && Number(raw.maxDraws) > 0) {
    out.maxDraws = Math.min(9999, Math.floor(Number(raw.maxDraws)));
  }
  if (typeof raw.equipSaleConfirmed === 'boolean') {
    out.equipSaleConfirmed = raw.equipSaleConfirmed;
  }
  if (Array.isArray(raw.expectedCds)) {
    out.expectedCds = raw.expectedCds
      .map((x) => String(x || '').trim())
      .filter(Boolean)
      .slice(0, 2000);
  }
  if (typeof raw.expectedAccountKey === 'string' && raw.expectedAccountKey.trim()) {
    out.expectedAccountKey = raw.expectedAccountKey.trim();
  }
  return out;
}

/**
 * 1) Daily Pipeline Orchestrator (Per-Slot Independent!)
 */
async function verifySlotRunIdentity(slotId, startCtx) {
  const ctx = slots[slotId];
  if (!ctx || ctx.view !== startCtx.view || (ctx.cacheEpoch || 0) !== startCtx.cacheEpoch || getSlotEdition(slotId) !== startCtx.edition) {
    throw new Error(`账号 ${slotId} 窗口或区服已变化，已安全中止后续操作以防串号`);
  }
  const cachedFp = ctx.engine?.player?.accountFingerprint || '';
  if (startCtx.fingerprint && cachedFp && cachedFp !== startCtx.fingerprint) {
    throw new Error(`账号 ${slotId} 登录角色身份已变更，已安全中止后续操作以防串号`);
  }
  if (startCtx.fingerprint) {
    const frame = findGameClientFrame(slotId);
    if (frame) {
      await ensureEngineBridgeInjected(frame).catch(() => {});
      const live = await frame
        .executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.getAccountIdentity ? window.__CS_HELPER__.getAccountIdentity() : null', true)
        .catch(() => null);
      const liveFp = live?.ready === true && typeof live.accountFingerprint === 'string' ? live.accountFingerprint.trim() : '';
      if (!liveFp) {
        throw new Error(`账号 ${slotId} 无法核实当前实时角色身份，已安全中止后续操作以防串号`);
      }
      if (liveFp !== startCtx.fingerprint) {
        throw new Error(`账号 ${slotId} 实时角色身份与启动时不一致，已安全中止后续操作以防串号`);
      }
    }
  }
}

async function syncPostEnterSlotState(slotId, enterRes, startCtx = null) {
  const ctx = slots[slotId];
  const rs = ctx && ctx.runningState;
  if (!ctx || !rs || rs.stopping) return getSlotGemSnapshot(slotId);
  let gemSnap = getSlotGemSnapshot(slotId);
  if (enterRes?.entered || !rs.accountFingerprint || (!gemSnap && ctx.engine?.place?.inGame === false)) {
    const prevEngine = ctx.engine;
    await reconnect.bounded(
      () => pollSingleSlotState(slotId),
      15000,
      ctx.runAbort?.signal,
      '同步账号状态'
    ).catch(() => {});
    if (!ctx.engine?.connected && prevEngine?.connected) {
      ctx.engine = prevEngine;
    }
    if (rs.stopping) return getSlotGemSnapshot(slotId);
    const snapFp = String(ctx.engine?.player?.accountFingerprint || '').trim();
    if (!rs.accountFingerprint && snapFp) {
      rs.accountFingerprint = snapFp;
    }
    if (!rs.accountFingerprint) {
      const frame = await findGameClientFrameAsync(slotId).catch(() => null);
      let live = null;
      if (frame) {
        await ensureEngineBridgeInjected(frame).catch(() => {});
        live = await frame
          .executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.getAccountIdentity ? window.__CS_HELPER__.getAccountIdentity() : null', true)
          .catch(() => null);
      } else if (enterRes?.entered) {
        live = await execInEngine(
          slotId,
          'window.__CS_HELPER__.getAccountIdentity()'
        ).catch(() => null);
      }
      const liveFp = live?.ready === true && typeof live.accountFingerprint === 'string'
        ? live.accountFingerprint.trim()
        : '';
      if (liveFp) {
        rs.accountFingerprint = liveFp;
        if (ctx.engine?.player && !ctx.engine.player.accountFingerprint) {
          ctx.engine.player.accountFingerprint = liveFp;
        }
      }
    }
    if (rs.accountFingerprint) {
      checkConcurrentAccount(slotId, rs.accountFingerprint);
    }
    gemSnap = getSlotGemSnapshot(slotId);
  }
  if (startCtx) {
    startCtx.fingerprint = rs.accountFingerprint || ctx.engine?.player?.accountFingerprint || startCtx.fingerprint || '';
  }
  return gemSnap;
}

async function executeTaskFlow(slotId, taskKeys, flowOpts = {}) {
  const ctx = slots[slotId];
  const rs = ctx.runningState;
  const guardOverrides =
    flowOpts && flowOpts.autoGuardOverrides && typeof flowOpts.autoGuardOverrides === 'object'
      ? flowOpts.autoGuardOverrides
      : {};
  const slotOptions = { ...(getSlotProfile(slotId).options || {}), ...guardOverrides };
  const transientTaskOpts = sanitizeTransientTaskOptions(flowOpts && flowOpts.taskOptions);

  const runToken = beginSlotRun(slotId, 'daily', '正在检查游戏主场景状态…');
  for (const k of taskKeys) rs.taskStatuses[k] = 'pending';
  pushState();

  const startCtx = {
    view: ctx.view,
    cacheEpoch: ctx.cacheEpoch || 0,
    edition: getSlotEdition(slotId),
    fingerprint: ctx.engine?.player?.accountFingerprint || '',
  };

  try {
    const startDelayMs = Math.max(0, Math.min(15000, Number(flowOpts && flowOpts.startDelayMs) || 0));
    if (startDelayMs > 0 && config && config.humanizedDelay !== false) {
      rs.progressText = `多账号错峰启动等待 (${(startDelayMs / 1000).toFixed(1)}s)…`;
      pushState();
      await interruptibleSleep(slotId, startDelayMs);
      if (rs.stopping) {
        addLog('warn', '已按请求取消错峰等待中的日常任务', slotId);
        return;
      }
    }

    await verifySlotRunIdentity(slotId, startCtx);
    addLog('info', '正在检查游戏主场景状态…', slotId);
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    let gemSnap = await syncPostEnterSlotState(slotId, enterRes, startCtx);
    let consecutiveErrors = 0;
    const taskRunBudget = createDailyAwareRunBudget(slotId, slotOptions, 'daily');

    for (const key of taskKeys) {
      if (rs.stopping) {
        addLog('warn', '已按请求停止后续日常任务', slotId);
        break;
      }
      if (key === 'enter') continue;

      await verifySlotRunIdentity(slotId, startCtx);

      const title = TASK_META[key] || key;
      if (key === 'equipSale' && (taskKeys.length > 1 || transientTaskOpts.equipSaleConfirmed !== true)) {
        rs.taskStatuses[key] = 'skipped';
        addLog('warn', `${title}：自动出售武器须经单次预览与二次确认后单独执行，已安全跳过`, slotId);
        pushState();
        continue;
      }

      rs.currentTask = key;
      rs.progressText = `正在执行：${title}`;
      rs.taskStatuses[key] = 'running';
      pushState();
      addLog('info', `开始执行：${title}…`, slotId);

      try {
        const effectiveMaxApPotions = taskRunBudget.effectiveCap('apPotions', slotOptions.maxApPotions ?? 5);
        const runAccountKey = startCtx.fingerprint ? `${getSlotRegion(slotId)}:${startCtx.fingerprint}` : (transientTaskOpts.expectedAccountKey || '');
        const extraSafeOpts = runAccountKey ? { expectedAccountKey: runAccountKey } : {};
        const payloadObj = {
          ...slotOptions,
          ...transientTaskOpts,
          ...extraSafeOpts,
          ...(key === 'growthQuest' ? {
            growthAttr: slotOptions[getSlotRegion(slotId) === 'jp' ? 'growthAttrJp' : 'growthAttrTw'] ?? 0,
          } : {}),
          maxApPotions: effectiveMaxApPotions,
          runMaxSkipTickets: taskRunBudget.caps.skipTickets,
          runMaxGold: taskRunBudget.caps.gold,
          humanizedDelay: config.humanizedDelay !== false,
        };
        if (taskRunBudget.caps.skipTickets > 0 || taskRunBudget.dailyExhausted?.skipTickets) {
          payloadObj.runMaxSkipTickets = Math.max(0, taskRunBudget.getRemaining('skipTickets'));
          payloadObj.skipTicketBudgetExhausted = taskRunBudget.isExhausted('skipTickets');
        }
        if (taskRunBudget.caps.gold > 0 || taskRunBudget.dailyExhausted?.gold) {
          payloadObj.goldBudgetExhausted = taskRunBudget.isExhausted('gold');
          payloadObj.runMaxGold = Math.max(0, taskRunBudget.getRemaining('gold'));
        }
        const stepConsumesQuota = ['dailyTraining', 'eventDailyQuests', 'goldShop', 'growthQuest'].includes(key);
        let stepPendingOp = '';
        if (stepConsumesQuota && taskRunBudget.hasAnyDailyCap) {
          const pre = taskRunBudget.beginProtectedStep(title);
          if (!pre.ok) {
            rs.taskStatuses[key] = 'skipped';
            addLog('error', `🛑 ${title} 已中止：${pre.error}`, slotId);
            rs.stopping = true;
            pushState();
            break;
          }
          stepPendingOp = pre.opId || '';
        }
        const payload = JSON.stringify(payloadObj);
        const result = await execInEngine(slotId, `window.__CS_HELPER__.runTask(${JSON.stringify(key)}, ${payload})`);
        const keepUnconfirmedPending = Boolean(
          stepConsumesQuota &&
          taskRunBudget.hasAnyDailyCap &&
          result?.status === 'unconfirmed' &&
          result?.submittedUnknown !== false
        );
        const commitRes = taskRunBudget.commitStep(
          {
            skipTickets: Number(result?.ticketsSpent) || 0,
            apPotions: Number(result?.apPotionsUsed) || 0,
            gold: Number(result?.goldSpent) || 0,
          },
          {
            note: title,
            keepPending: keepUnconfirmedPending,
            pendingReason: keepUnconfirmedPending ? `${title}回执未确认，已锁定受每日上限保护的额度待核对` : '',
          }
        );
        if (!commitRes.persisted || (stepConsumesQuota && taskRunBudget.hasAnyDailyCap && taskRunBudget.writeFailed)) {
          addLog('error', `🛑 ${title} 后每日账本落盘失败，已立即中止后续日常消耗以防超限`, slotId);
          rs.stopping = true;
          pushState();
          break;
        }
        if (['partial', 'needs_selection', 'unconfirmed', 'stopped'].includes(result?.status)) {
          rs.taskStatuses[key] = result.status;
          addLog('warn', `${title}：${result.summary}`, slotId);
          if (result.details) addLog('info', `└ 明细：${result.details}`, slotId);
          if (result.status === 'unconfirmed') {
            consecutiveErrors++;
            if (result.fatal || FATAL_SESSION_OR_MAINT_RE.test(result.fatalReason || result.summary || '')) {
              addLog('error', '检测到服务器维护或登录态失效，已立即停止该账号后续任务以保护账号安全！', slotId);
              sendDesktopNotice('日常已安全暂停', `${title}检测到维护或登录失效，已停止后续任务`, slotId);
              pauseSlotGuard(slotId, `${title}检测到维护或登录失效`);
              rs.stopping = true;
              break;
            }
            pauseSlotGuard(slotId, title + '结果未确认，请核对后再继续');
            rs.stopping = true;
            break;
          } else {
            consecutiveErrors = 0;
          }
        } else if (result && result.status === 'failed') {
          rs.taskStatuses[key] = 'failed';
          consecutiveErrors++;
          const failMsg = (result && result.summary) || '执行失败';
          addLog('error', `${title}失败：${failMsg}`, slotId);
          if (result.details) addLog('info', `└ 明细：${result.details}`, slotId);
          recordSlotFault(slotId, failMsg, title);
          if (result.fatal || FATAL_SESSION_OR_MAINT_RE.test(result.fatalReason || failMsg)) {
            addLog('error', '检测到服务器维护或登录态失效，已立即停止该账号后续任务以保护账号安全！', slotId);
            sendDesktopNotice('日常已安全暂停', `${title}检测到维护或登录失效，已停止后续任务`, slotId);
            pauseSlotGuard(slotId, `${title}检测到维护或登录失效`);
            rs.stopping = true;
            break;
          }
          if (consecutiveErrors >= 3) {
            addLog('error', `⚠️ 连续 ${consecutiveErrors} 项日常任务异常失败，已触发异常熔断停止后续任务，请检查网络或游戏状态。`, slotId);
            sendDesktopNotice('日常连续异常熔断', `连续 ${consecutiveErrors} 项任务失败，已自动停止`, slotId);
            pauseSlotGuard(slotId, `连续 ${consecutiveErrors} 项日常任务异常失败`);
            rs.stopping = true;
            break;
          }
        } else if (result && result.status === 'blocked') {
          consecutiveErrors = 0;
          rs.taskStatuses[key] = 'blocked';
          addLog('warn', `${title}：${result.summary || '条件不足，已跳过'}`, slotId);
          if (result.details) addLog('info', `└ 明细：${result.details}`, slotId);
        } else if (result && result.status === 'done') {
          consecutiveErrors = 0;
          rs.taskStatuses[key] = 'done';
          recordDailyStat({ dailyTasksDone: 1 });
          addLog('success', `${title}：${result.summary}`, slotId);
          if (result.details) {
            addLog('info', `└ 明细：${result.details}`, slotId);
          }
        } else {
          consecutiveErrors = 0;
          rs.taskStatuses[key] = 'skipped';
          addLog('skip', `${title}：${(result && result.summary) || '无需执行'}`, slotId);
        }
      } catch (taskErr) {
        const errMsg = taskErr.message || String(taskErr);
        rs.taskStatuses[key] = 'failed';
        consecutiveErrors++;
        addLog('error', `${title}失败：${errMsg}`, slotId);
        if (/安全熔断|余额异常|安全告警/.test(errMsg)) {
          addLog('error', '检测到余额或消费安全告警，已立即暂停该账号后续消费任务，请核对游戏内余额！', slotId);
          sendDesktopNotice('日常已熔断暂停', `${title}触发安全告警，已停止后续任务，请核对余额`, slotId);
          pauseSlotGuard(slotId, `${title}触发余额安全告警`);
          rs.stopping = true;
          break;
        }
        if (/超时|timeout|在途结果未知|未收到有效回执|上一项操作尚未|提交前账号|战斗会话与操作不符|游戏仍在加载|资料无效|資料無效|数据不一致|返回标题/i.test(errMsg)) {
          addLog('error', `${title}响应超时或回执未知，已暂停本账号自动托管以防重复购买/提交，请先在游戏内核对实际结果！`, slotId);
          sendDesktopNotice('消费/领取结果未知已暂停', `${title}超时或回执异常，已暂停托管防重购，请核对游戏内记录`, slotId);
          pauseSlotGuard(slotId, `${title}响应超时或回执未知`);
          rs.stopping = true;
          break;
        }
        if (FATAL_SESSION_OR_MAINT_RE.test(errMsg)) {
          addLog('error', '检测到服务器维护或登录态失效，已立即停止该账号后续任务以保护账号安全！', slotId);
          sendDesktopNotice('日常已安全暂停', `${title}检测到维护或登录失效，已停止后续任务`, slotId);
          pauseSlotGuard(slotId, `${title}检测到维护或登录失效`);
          rs.stopping = true;
          break;
        }
        if (consecutiveErrors >= 3) {
          addLog('error', `⚠️ 连续 ${consecutiveErrors} 项日常任务异常失败，已触发异常熔断停止后续任务，请检查网络或游戏状态。`, slotId);
          sendDesktopNotice('日常连续异常熔断', `连续 ${consecutiveErrors} 项任务失败，已自动停止`, slotId);
          pauseSlotGuard(slotId, `连续 ${consecutiveErrors} 项日常任务异常失败`);
          rs.stopping = true;
          break;
        }
      }
      await pollSingleSlotState(slotId);
      if (checkGemCircuitBreaker(slotId, gemSnap, title)) break;
      gemSnap = getSlotGemSnapshot(slotId) || gemSnap;
      pushState();
      await humanizedSleep(slotId, 360, 900, 2100);
    }

    if (!rs.stopping && taskKeys.length > 1) {
      const execKeys = taskKeys.filter((k) => k !== 'enter');
      let doneCount = 0;
      let skipCount = 0;
      let failCount = 0;
      let pendingCount = 0;
      for (const k of execKeys) {
        const st = rs.taskStatuses[k];
        if (st === 'done') doneCount++;
        else if (st === 'failed') failCount++;
        else if (['partial', 'needs_selection', 'unconfirmed', 'stopped', 'blocked'].includes(st)) pendingCount++;
        else skipCount++;
      }
      if (pendingCount) {
        const summary = `完成 ${doneCount} 项，跳过 ${skipCount} 项，失败 ${failCount} 项，待处理 ${pendingCount} 项，请查看执行记录`;
        addLog('warn', summary, slotId);
        sendDesktopNotice('日常仍有待处理项目', summary, slotId);
      } else if (failCount > 0 && doneCount === 0 && skipCount === 0) {
        addLog('error', `一键日常执行结束：全部 ${failCount} 项任务均失败，请检查日志或重新连接游戏。`, slotId);
        sendDesktopNotice('日常执行失败', `全部 ${failCount} 项日常任务均失败，请查看日志。`, slotId);
      } else if (failCount > 0) {
        addLog('warn', `一键日常执行完毕：成功 ${doneCount} 项，跳过 ${skipCount} 项，失败 ${failCount} 项。`, slotId);
        sendDesktopNotice('日常部分失败', `成功 ${doneCount} 项 · 跳过 ${skipCount} 项 · 失败 ${failCount} 项`, slotId);
      } else {
        addLog('success', `🎉 一键日常流水线全部执行完毕！（成功 ${doneCount} 项，跳过 ${skipCount} 项）`, slotId);
        sendDesktopNotice('日常已完成', `成功 ${doneCount} 项 · 跳过 ${skipCount} 项`, slotId);
      }
    }
  } catch (err) {
    const errMsg = (err && err.message) || String(err);
    checkFatalErrorAndPause(slotId, errMsg, '日常流水线');
    addLog('error', errMsg, slotId);
    sendDesktopNotice('日常执行异常', errMsg, slotId);
  } finally {
    await finishSlotRun(slotId, runToken);
  }
}

/**
 * 2) Unread Story Gem Mining Orchestrator (Per-Slot Independent!)
 */
async function executeStoryMiningFlow(slotId) {
  const ctx = slots[slotId];
  const rs = ctx.runningState;
  const opts = getSlotProfile(slotId).options || {};
  const categories = Array.isArray(opts.miningCategories) && opts.miningCategories.length > 0
    ? opts.miningCategories
    : ['character', 'summon', 'main', 'side', 'event'];
  const limit = Math.max(1, Math.min(200, Number(opts.miningLimit) || 25));

  const runToken = beginSlotRun(slotId, 'mining', `准备扫描并挖掘最多 ${limit} 篇未读剧情…`);
  const startCtx = {
    view: ctx.view,
    cacheEpoch: ctx.cacheEpoch || 0,
    edition: getSlotEdition(slotId),
    fingerprint: ctx.engine?.player?.accountFingerprint || '',
  };

  let minedCount = 0;
  let totalGems = 0;

  try {
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    let gemSnap = await syncPostEnterSlotState(slotId, enterRes, startCtx);
    await verifySlotRunIdentity(slotId, startCtx);
    const runAccountKey = startCtx.fingerprint ? `${getSlotRegion(slotId)}:${startCtx.fingerprint}` : '';

    const scanToken = beginSlotModuleQuery(slotId, 'storyScan');
    const scan = await execInEngine(
      slotId,
      `window.__CS_HELPER__.scanUnreadStories(${JSON.stringify({ categories, sync: true })})`
    );
    if (!commitSlotModuleCache(scanToken, scan)) return;
    pushState();

    if (!scan || scan.total === 0) {
      const adultHint = scan && scan.skippedAdult > 0
        ? `（另有 ${scan.skippedAdult} 篇 R18 剧情需在 FANZA 版客户端读取）`
        : '';
      addLog('skip', `当前所选分类没有可挖掘的未读剧情${adultHint}`, slotId);
      return;
    }

    addLog('info', `扫描到 ${scan.total} 篇已解锁未读剧情（预计可得 ${scan.estimatedGems} 神绊石），本次上限 ${limit} 篇…`, slotId);
    const seenStoryIds = [];

    for (let i = 0; i < limit; i++) {
      if (rs.stopping) {
        addLog('warn', `已按请求停止挖矿（已完成 ${minedCount} 篇，累计获得 ${totalGems} 神绊石）`, slotId);
        break;
      }

      await verifySlotRunIdentity(slotId, startCtx);
      rs.progressText = `正在挖矿 (${i + 1}/${Math.min(limit, scan.total)}) · 已领 ${totalGems} 石`;
      pushState();

      const res = await execInEngine(
        slotId,
        `window.__CS_HELPER__.mineNextStory(${JSON.stringify({
          categories,
          syncFirst: false,
          excludeStoryIds: seenStoryIds,
          ...(runAccountKey ? { expectedAccountKey: runAccountKey } : {}),
        })})`
      );

      if (res && res.stopped) {
        addLog('warn', `已按请求停止挖矿（已完成 ${minedCount} 篇，累计获得 ${totalGems} 神绊石）`, slotId);
        break;
      }
      if (res && res.status === 'unconfirmed') {
        const msg = res.summary || '剧情挖矿回执未确认，已停止以防状态异常';
        pauseSlotGuard(slotId, msg);
        recordSlotFault(slotId, msg, '剧情挖矿');
        addLog('warn', `⚠️ ${msg}`, slotId);
        break;
      }
      if (res && (res.status === 'blocked' || res.status === 'failed')) {
        const msg = res.summary || (res.status === 'blocked' ? '剧情挖矿条件不足，已停止' : '剧情挖矿失败，已停止');
        if (res.status === 'failed') recordSlotFault(slotId, msg, '剧情挖矿');
        addLog(res.status === 'failed' ? 'error' : 'warn', msg, slotId);
        break;
      }
      if (!res || res.done) {
        addLog('success', '所选分类的所有已解锁未读剧情已全部挖掘完毕！', slotId);
        break;
      }
      if (res.storyId != null) seenStoryIds.push(res.storyId);

      minedCount++;
      totalGems += res.gemsEarned || 0;
      recordDailyStat({ storiesMined: 1, gemsMined: res.gemsEarned || 0 });
      addLog(
        'success',
        `[${minedCount}/${limit}] 已读「${res.title}」→ ${res.rewardSummary}（剩余 ${res.remaining} 篇）`,
        slotId
      );

      await pollSingleSlotState(slotId);
      if (checkGemCircuitBreaker(slotId, gemSnap, '剧情挖矿')) break;
      gemSnap = getSlotGemSnapshot(slotId) || gemSnap;
      pushState();
      await humanizedSleep(slotId, 520, 1500, 3500);
      await maybeTakeMicroRest(slotId, minedCount, 8, '剧情挖矿');
    }

    const updatedScanToken = beginSlotModuleQuery(slotId, 'storyScan');
    const updatedScan = await execInEngine(
      slotId,
      `window.__CS_HELPER__.scanUnreadStories(${JSON.stringify({ categories, sync: true })})`
    ).catch(() => null);
    if (updatedScan) commitSlotModuleCache(updatedScanToken, updatedScan);

    if (minedCount > 0) {
      const msg = `共读完 ${minedCount} 篇未读剧情，累计入账 ${totalGems.toLocaleString()} 神绊石！`;
      addLog('success', `💎 剧情挖矿完成：${msg}`, slotId);
      sendDesktopNotice('剧情挖矿完成', msg, slotId);
    }
  } catch (err) {
    const errMsg = (err && err.message) || String(err);
    checkFatalErrorAndPause(slotId, errMsg, '剧情挖矿');
    addLog('error', `剧情挖矿异常中止：${errMsg}`, slotId);
  } finally {
    await finishSlotRun(slotId, runToken);
  }
}

/**
 * Shared Battle Wait Loop (Per-Slot Independent!)
 */
let raidPollSequence = 0;
// Never replay a lost raidNextStep. Only a confirmed read failure or a battle
// monitor with an exact room key may enter this path.
async function reconnectRaid(slotId, reason, prior, deadline) {
  const ctx = slots[slotId];
  const {view, runningState:rs, runAbort} = ctx;
  const {runToken, accountFingerprint:fp} = rs;
  const edition = getSlotEdition(slotId);
  const epoch = ctx.cacheEpoch;
  if (!config.raidReconnect || !fp || (prior && (!prior.room || !prior.stage))) {
    throw new Error(reason + '，未启用重连或无法核实原账号及房间，请手动检查');
  }
  let generation;
  const check = () => {
    if (ctx.rendererGone || !view || view.webContents.isDestroyed()) throw new Error('游戏窗口已退出');
    if (rs.stopping || !rs.running || rs.runToken !== runToken || !config.raidReconnect) throw new DispatchStoppedError('已取消重连');
    if (ctx.view !== view || ctx.cacheEpoch !== epoch || getSlotEdition(slotId) !== edition || rs.accountFingerprint !== fp) {
      throw new Error('重连期间窗口、区服或账号已变化');
    }
    if (/\/(?:login|signin|signup|captcha|register|checkout|payment)(?:[/?#]|$)|accounts\.dmm\./i.test(view.webContents.getURL())) {
      throw new Error('已回到登录或验证页，请手动处理');
    }
  };
  const progress = text => {
    rs.progressText = text;
    addLog('warn', text, slotId);
    pushState();
  };
  const result = await reconnect.recover(ctx, {
    check, signal: runAbort?.signal, deadline,
    wait: ms => interruptibleSleep(slotId, ms),
    reload(attempt) {
      generation = ctx.loadGeneration || 0;
      progress('RAID 重连 ' + attempt + '/3 · ' + reason);
      view.webContents.reload();
      recordRecovery(slotId, 'reload', attempt);
    },
    report: seconds => progress('RAID 重连中，已等待 ' + seconds + ' 秒，正在核实原账号'),
    async probe() {
      if ((ctx.loadGeneration || 0) === generation) return null;
      const frame = await findGameClientFrameAsync(slotId);
      if (!frame) return null;
      check();
      await ensureEngineBridgeInjected(frame);
      check();
      return frame.executeJavaScript('window.__CS_HELPER__.recoveryProbe(' + JSON.stringify(fp) + ')', true);
    },
    reconcile: expiresAt => execInEngine(slotId,
      'window.__CS_HELPER__.reconcileRaid(' + JSON.stringify(fp) + ',' + JSON.stringify(prior) + ',' + expiresAt + ')', check),
  }).catch(err => {
    recordRecovery(slotId, rs.stopping ? 'stopped' : 'failed');
    recordReconnectEvent(slotId, reason, rs.stopping ? '已手动停止重连' : ((err && err.message) || '重连失败，已安全暂停'), false);
    throw err;
  });
  recordRecovery(slotId, result);
  const okOutcome =
    result === 'resumed'
      ? '重连成功（已回到原房间继续）'
      : result === 'ended'
        ? '重连成功（原房间已结束，等待结算）'
        : '重连成功（已核实账号，继续救援扫描）';
  recordReconnectEvent(slotId, reason, okOutcome, true);
  addLog('info', result === 'resumed' ? '已恢复原 RAID，继续监控' :
    result === 'ended' ? '原房间战历已确认，等待结算' : '账号已核实，继续原救援扫描', slotId);
  return result;
}

async function reconnectQuestBattle(slotId, reason, prior, deadline) {
  const ctx = slots[slotId];
  const { view, runningState: rs, runAbort } = ctx;
  const { runToken, accountFingerprint: fp } = rs;
  const edition = getSlotEdition(slotId);
  const epoch = ctx.cacheEpoch;
  if (!fp || !prior || !prior.stage) {
    throw new Error(reason + '，无法核实原账号或关卡信息，请手动刷新');
  }
  let generation;
  const check = () => {
    if (ctx.rendererGone || !view || view.webContents.isDestroyed()) throw new Error('游戏窗口已退出');
    if (rs.stopping || !rs.running || rs.runToken !== runToken) throw new DispatchStoppedError('已取消重连');
    if (ctx.view !== view || ctx.cacheEpoch !== epoch || getSlotEdition(slotId) !== edition || rs.accountFingerprint !== fp) {
      throw new Error('重连期间窗口、区服或账号已变化');
    }
    if (/\/(?:login|signin|signup|captcha|register|checkout|payment)(?:[/?#]|$)|accounts\.dmm\./i.test(view.webContents.getURL())) {
      throw new Error('已回到登录或验证页，请手动处理');
    }
  };
  const progress = text => {
    rs.progressText = text;
    addLog('warn', text, slotId);
    pushState();
  };
  const result = await reconnect.recover(ctx, {
    check,
    signal: runAbort?.signal,
    deadline,
    wait: ms => interruptibleSleep(slotId, ms),
    reload(attempt) {
      generation = ctx.loadGeneration || 0;
      progress('关卡战斗卡死自动刷新恢复 ' + attempt + '/3 · 正在续打原战斗（不重复出击）');
      view.webContents.reload();
      recordRecovery(slotId, 'reload', attempt);
    },
    report: seconds => progress('关卡战斗自动恢复中，已等待 ' + seconds + ' 秒，正在核实原账号'),
    async probe() {
      if ((ctx.loadGeneration || 0) === generation) return null;
      const frame = await findGameClientFrameAsync(slotId);
      if (!frame) return null;
      check();
      await ensureEngineBridgeInjected(frame);
      check();
      return frame.executeJavaScript('window.__CS_HELPER__.recoveryProbe(' + JSON.stringify(fp) + ')', true);
    },
    reconcile: expiresAt => execInEngine(
      slotId,
      'window.__CS_HELPER__.reconcileQuestBattle(' + JSON.stringify(fp) + ',' + JSON.stringify(prior) + ',' + expiresAt + ')',
      check
    ),
  }).catch(err => {
    recordRecovery(slotId, rs.stopping ? 'stopped' : 'failed');
    recordReconnectEvent(slotId, reason, rs.stopping ? '已手动停止自动恢复' : ((err && err.message) || '自动恢复失败，已安全暂停'), false);
    throw err;
  });
  recordRecovery(slotId, result);
  recordReconnectEvent(slotId, reason, '自动刷新并续打原关卡战斗成功', true);
  addLog('success', '✅ 已自动刷新并续打原关卡战斗（0 额外 AP 消耗），继续监控…', slotId);
  return result;
}

const PREVENTIVE_MEM_THRESHOLD_MB = 2600;
const PREVENTIVE_MEM_ROUNDS_STEP = 150;
const PREVENTIVE_MEM_ROUNDS_MIN_MB = 1200;
const PREVENTIVE_MEM_COOLDOWN_MS = 30 * 60 * 1000;
const IDLE_MEM_RECLAIM_INTERVAL_MS = 12 * 60 * 1000;

function getEffectiveMemThresholdMb() {
  const activeViews = ALL_SLOTS.filter((sid) => slots[sid] && slots[sid].view && !slots[sid].view.webContents.isDestroyed()).length;
  if (activeViews >= 4) return 1400;
  if (activeViews === 3) return 1800;
  if (activeViews === 2) return 2200;
  return PREVENTIVE_MEM_THRESHOLD_MB;
}

function trySoftReclaimSlotMemory(slotId, opts = false) {
  const allowDuringSafeGap = opts === true || Boolean(opts && opts.allowDuringSafeGap);
  const ctx = slots[slotId];
  if (!ctx || !ctx.view || ctx.view.webContents.isDestroyed()) return;
  if (!allowDuringSafeGap && ctx.runningState && ctx.runningState.running) return;
  if (ctx.runningState && ctx.runningState.stopping) return;
  if (ctx.softReclaimInFlight) return;
  const now = Date.now();
  if (ctx.lastSoftReclaimAt && now - ctx.lastSoftReclaimAt < IDLE_MEM_RECLAIM_INTERVAL_MS) return;
  if (ctx.engine && ctx.engine.place && ctx.engine.place.key === 'BATTLE') return;
  const frame = findGameClientFrame(slotId);
  if (!frame) return;
  ctx.softReclaimInFlight = true;
  const uncacheAudio = isSlotMuted(slotId) || Boolean(config && config.powerSaverMode);
  Promise.resolve(
    frame.executeJavaScript(
      `window.__CS_HELPER__ && window.__CS_HELPER__.reclaimIdleMemory && window.__CS_HELPER__.reclaimIdleMemory(${JSON.stringify({ uncacheAudio })})`,
      true
    )
  )
    .then((res) => {
      if (res && res.ok) {
        ctx.lastSoftReclaimAt = Date.now();
      }
    })
    .catch(() => {})
    .finally(() => {
      ctx.softReclaimInFlight = false;
    });
}

function getSlotRendererMemoryMb(slotId) {
  try {
    const view = slots[slotId] && slots[slotId].view;
    if (!view || view.webContents.isDestroyed()) return 0;
    const pid = typeof view.webContents.getOSProcessId === 'function' ? view.webContents.getOSProcessId() : 0;
    if (!pid || typeof app.getAppMetrics !== 'function') return 0;
    const metrics = app.getAppMetrics();
    const hit = Array.isArray(metrics) ? metrics.find((m) => m && m.pid === pid) : null;
    const kb = Number(hit && hit.memory && (hit.memory.workingSetSize || hit.memory.privateBytes)) || 0;
    return kb > 0 ? Math.round(kb / 1024) : 0;
  } catch {
    return 0;
  }
}

async function maybePreventiveMemoryReloadInSafeGap(slotId, battlesDone, deadline) {
  const ctx = slots[slotId];
  const rs = ctx && ctx.runningState;
  if (!ctx || !rs || rs.stopping || !rs.running) return false;
  if (ctx.engine && ctx.engine.place && ctx.engine.place.key === 'BATTLE') return false;
  const now = Date.now();
  const memMb = getSlotRendererMemoryMb(slotId);
  if (memMb >= 850) {
    trySoftReclaimSlotMemory(slotId, { allowDuringSafeGap: true });
  }
  if (ctx.lastMemoryReloadAt && now - ctx.lastMemoryReloadAt < PREVENTIVE_MEM_COOLDOWN_MS) return false;

  const thresholdMb = getEffectiveMemThresholdMb();
  const hitThreshold = memMb >= thresholdMb;
  const hitRounds = battlesDone > 0 && battlesDone % PREVENTIVE_MEM_ROUNDS_STEP === 0 && memMb >= PREVENTIVE_MEM_ROUNDS_MIN_MB;
  if (!hitThreshold && !hitRounds) return false;

  ctx.lastMemoryReloadAt = now;
  if (!config || !config.raidReconnect) {
    addLog(
      'warn',
      `⚠️ 内存提醒：当前窗口渲染进程占用 ${memMb} MB（已连刷 ${battlesDone} 场）。如需通宵挂机防爆内存，可在设置中开启「RAID 掉线自动重连」启用安全间隙自动刷新。`,
      slotId
    );
    return false;
  }
  const reason = `内存保护安全刷新（${memMb} MB / ${battlesDone} 场）`;
  addLog('info', `🧹 ${reason}：当前处于两局安全间隙，刷新单窗口释放内存…`, slotId);
  await reconnectRaid(slotId, reason, null, deadline);
  return true;
}

function recordRecovery(slotId, event, attempt) {
  try {
    const file = path.join(app.getPath('userData'), 'raid-reconnect.json');
    const previous = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
    const rows = Array.isArray(previous) ? previous.slice(-1999) : [];
    rows.push({at:Date.now(), slotId, region:getSlotRegion(slotId), event, attempt});
    fs.writeFileSync(file + '.tmp', JSON.stringify(rows));
    fs.renameSync(file + '.tmp', file);
  } catch { addLog('warn','重连记录写入失败',slotId); }
}

async function waitForActiveBattle(slotId, stageName, exitRoot, battleOptions = {}) {
  if (typeof formatStageNameForDisplay === 'function') stageName = formatStageNameForDisplay(slotId, stageName);
  const rs = slots[slotId].runningState;
  if (rs.stopping) return { outcome: 'stopped' };
  const startedAt = Date.now();
  const maxBattleMs = 12 * 60 * 1000;
  const ctx = slots[slotId];
  let enteredAt = startedAt;
  let stall = reconnect.watchdog();
  const deadline = Math.min(startedAt + maxBattleMs, battleOptions.runDeadline || Infinity);
  let lastReportTurn = 0;
  let lastLoggedNetRetry = 0;
  let settlingSince = null;
  let lastSettlementStep = -1, lastSettlementAt = 0;
  let unconfirmedSince = null;
  let questReconnectCount = 0;

  await interruptibleSleep(slotId, 1600);

  while (Date.now() - startedAt < maxBattleMs) {
    if (rs.stopping) return { outcome: 'stopped' };
    let poll;
    try {
      poll = await reconnect.bounded(() => execInEngine(
        slotId,
        `window.__CS_HELPER__.pollActiveBattle(${JSON.stringify({ exitRoot, ...battleOptions })})`
      ), 30000, ctx.runAbort?.signal, '战斗监控回调');
    } catch (err) {
      if (rs.stopping && !ctx.rendererGone) return { outcome: 'stopped' };
      throw err;
    }
    if (poll?.sceneRetried) {
      addLog('warn', '原战斗未加载，已尝试重建一次画面，没有再次出击' +
        (poll.diag?.lastErr ? ' · ' + poll.diag.lastErr + (poll.diag.site ? ' @' + poll.diag.site : '') : ''), slotId);
      rs.progressText = stageName + ' · 正在恢复原战斗画面…';
      pushState();
    }
    const stalled = stall(poll, ctx.lastResponse);
    let issue = poll?.state === 'disconnected' || poll?.recoverable ? poll.reason : stalled;
    if (stalled && poll?.diag && issue === stalled) {
      const d = poll.diag;
      const parts = [
        `st=${d.state || poll.state}`,
        `root=${d.root || d.place || '?'}`,
        `tr=${d.inTrans ? 1 : 0}`,
        `ld=${d.clientLoading ? 1 : 0}`,
        `bl=${d.loader}/${d.bSys}`,
        `ses=${d.session}`,
      ];
      if (d.webglLost) parts.push('webglLost=1');
      if (d.rebuilt) parts.push('rebuilt=1');
      if (d.lastErr) parts.push('err=' + d.lastErr, 't=' + d.errMs + 'ms');
      if (d.site) parts.push('at=' + d.site);
      issue = `${stalled} [${parts.join(' ')}]`;
    }
    if (issue) {
      if (exitRoot !== 'RAID' && settlingSince === null && questReconnectCount < 1 &&
          poll?.diag?.session && battleOptions.expectedStageId && battleOptions.questPollId &&
          typeof reconnectQuestBattle === 'function') {
        questReconnectCount += 1;
        try {
          await reconnectQuestBattle(slotId, issue, {
            stage: battleOptions.expectedStageId,
            questPollId: battleOptions.questPollId,
            isEvent: Boolean(battleOptions.isEvent || exitRoot === 'EVENT'),
          }, deadline);
          enteredAt = Date.now();
          stall = reconnect.watchdog();
          lastLoggedNetRetry = 0;
          continue;
        } catch (recErr) {
          if (rs.stopping || (typeof DispatchStoppedError === 'function' && recErr instanceof DispatchStoppedError)) return { outcome: 'stopped' };
          return {
            outcome: 'desync_title',
            reason: `${issue}；自动刷新续战未成功（${recErr?.message || recErr}），请点顶栏「刷新」核对原战斗，勿重复出击`,
          };
        }
      }
      if (exitRoot !== 'RAID' || settlingSince !== null || !config.raidReconnect) {
        if (exitRoot !== 'RAID' && poll?.diag?.session) {
          issue += '，仍有战斗会话，请点顶栏「刷新」后继续或结算原战斗，勿重复出击';
        }
        return {outcome:'desync_title',reason:issue};
      }
      const status = await reconnectRaid(slotId, issue, {
        room:battleOptions.room, stage:battleOptions.expectedStageId, event:battleOptions.isEventRaid,
        autoRescue:battleOptions.raidAutoRescue,
      }, deadline);
      if (status === 'ended') return {outcome:'ended'};
      enteredAt = Date.now();
      stall = reconnect.watchdog();
      lastLoggedNetRetry = 0;
      continue;
    }
    if (rs.stopping) return { outcome: 'stopped' };

    if (!poll) {
      await interruptibleSleep(slotId, 1000);
      continue;
    }

    if (exitRoot !== 'RAID' && poll.state === 'fatal_title') {
      return { outcome: poll.state, reason: poll.reason };
    }
    if (exitRoot !== 'RAID' && poll.state === 'unconfirmed_result') {
      // Allow the result component a few frames to populate its fields.
      unconfirmedSince ??= Date.now();
      if (Date.now() - unconfirmedSince >= 5000) return { outcome: poll.state, reason: poll.reason };
      await interruptibleSleep(slotId, 500);
      continue;
    }
    if (poll.state === 'win' && battleOptions.verifyRepeatStage &&
        (poll.stageId == null || String(poll.stageId) !== String(battleOptions.expectedStageId))) {
      return { outcome: 'unconfirmed_result', reason: '结算关卡编号缺失或不符' };
    }
    if (poll.state === 'win') return { outcome: 'win', stageId: poll.stageId };
    if (poll.state === 'lose') return { outcome: 'lose', stageId: poll.stageId };
    if (poll.state === 'desync_title') return { outcome: 'desync_title', reason: poll.reason || '发生数据不一致' };
    if (poll.state === 'suspended_wipe') return { outcome: 'suspended_wipe', turn: poll.turn };
    if (poll.state === 'suspended_turn') return { outcome: 'suspended_turn', turn: poll.turn, damage: poll.damage };
    if (poll.state === 'not_in_battle' && Date.now() - enteredAt > 6000) {
      return { outcome: 'not_in_battle' };
    }

    if (poll.state === 'retrying_network') {
      const cnt = Number(poll.retryCount || 0);
      const maxR = Number(poll.maxRetries || 3);
      if (cnt > lastLoggedNetRetry) {
        lastLoggedNetRetry = cnt;
        addLog('warn', `战斗中检测到轻度网络波动，已自动点击游戏重试（第 ${cnt}/${maxR} 次）…`, slotId);
      }
      rs.progressText = `战斗中网络波动 · 自动重试 (${cnt}/${maxR})…`;
      pushState();
      await interruptibleSleep(slotId, 1500);
      continue;
    }

    if (poll.state === 'settling') {
      settlingSince ??= Date.now();
      if (exitRoot === 'RAID') {
        if (Date.now() - settlingSince >= 45000) throw new Error('RAID 结算超过 45 秒仍未确认，请核实战况');
        rs.progressText = stageName + ' · 等待 RAID 结算和战斗会话结束…';
      } else {
        // Only forward progress counts. Repeated popup/loading states cannot extend the deadline.
        const step = Number(poll.progress) || 0;
        if (step > lastSettlementStep) {
          lastSettlementStep = step;
          lastSettlementAt = Date.now();
        }
        const phase = poll.phase || '等待战斗结算';
        if (Date.now() - lastSettlementAt >= 45000 || Date.now() - settlingSince >= 90000) {
          const why = Date.now() - settlingSince >= 90000 ? '结算累计超过 90 秒' : '结算超过 45 秒无进展';
          return { outcome: 'unconfirmed_result', reason: why + '，' + phase + '，请核对关卡进度再继续' };
        }
        rs.progressText = stageName + ' · ' + phase + '…';
      }
      pushState();
    } else if (poll.state === 'fighting') {
      settlingSince = null;
      lastSettlementStep = -1;
      const hpStr = poll.bossHpPct !== null && poll.bossHpPct !== undefined ? ` · 敌方HP ${poll.bossHpPct}%` : '';
      rs.progressText = `${stageName} · Wave ${poll.wave} / Turn ${poll.turn}${hpStr}`;
      pushState();
      if (poll.turn && poll.turn !== lastReportTurn && poll.turn % 4 === 0) {
        lastReportTurn = poll.turn;
        addLog('info', `战斗进行中：${stageName}（Turn ${poll.turn}${hpStr}）`, slotId);
      }
    }

    await interruptibleSleep(slotId, 1250);
  }

  throw new Error(`战斗「${stageName}」超过 12 分钟仍未结束，已安全停止`);
}

/**
 * 3) Mainline & Event Quest Auto-Push Orchestrator (Per-Slot Independent!)
 */
async function executeQuestPushFlow(slotId, fromEventHub = false, extra = null, weapon = null) {
  const rs = slots[slotId].runningState;
  const scopedEventId =
    fromEventHub && extra && Number.isSafeInteger(Number(extra.eventId)) && Number(extra.eventId) > 0
      ? Number(extra.eventId)
      : 0;
  const scopedMaxStages =
    fromEventHub && extra && Number.isFinite(Number(extra.maxStages)) && Number(extra.maxStages) > 0
      ? Math.max(1, Math.min(100, Math.floor(Number(extra.maxStages))))
      : null;
  const eventOverrides = weapon ? {
    pushTarget: weapon.mode === 'battle' ? 'weapon_repeat' : 'weapon_first',
    targets: weapon.targets,
    includeExchanged: Boolean(weapon.includeExchanged),
    pushMaxStages: weapon.maxRuns,
    apReserve: weapon.apReserve,
    pushUseApPotion: weapon.useApPotion,
    pushMaxApPotions: weapon.maxApPotions,
    ...(Number(weapon.deckId) > 0 ? { deckId: Number(weapon.deckId), pushDeckId: Number(weapon.deckId), pushDeckStrategy: 'fixed' } : {}),
    ...(Number(weapon.areaId) > 0 ? { areaId: Number(weapon.areaId) } : {}),
    ...(Number(weapon.stageId) > 0 ? { stageId: Number(weapon.stageId) } : {}),
    ...(typeof weapon.pushApLimitedOnly === 'boolean' ? { pushApLimitedOnly: weapon.pushApLimitedOnly } : {}),
    ...(typeof weapon.dailyApLimitedOnly === 'boolean' ? { dailyApLimitedOnly: weapon.dailyApLimitedOnly } : {}),
    ...(weapon.expectedAccountKey ? { expectedAccountKey: weapon.expectedAccountKey } : {}),
    ...(weapon.mode === 'battle' ? { pushApBoostMult: weapon.pushApBoostMult || 6 } : {}),
  } : fromEventHub
    ? {
        pushTarget: extra.eventDailyBattle ? 'event_daily_battle' : 'event',
        eventHubOnly: true,
        pushUseApPotion: false,
        pushDeckStrategy: extra.strategy,
        pushDeckId: extra.deckId,
        apReserve: extra.apReserve,
        ...(extra.eventDailyBattle ? { pushApBoostMult: 1 } : {}),
        ...(scopedEventId > 0 ? { pushEventId: scopedEventId } : {}),
        ...(scopedMaxStages ? { pushMaxStages: scopedMaxStages } : {}),
      }
    : {};
  const opts = { ...getSlotProfile(slotId).options, ...eventOverrides };
  const maxStages = Math.max(1, Math.min(100, Number(opts.pushMaxStages) || 15));
  if (!weapon && !fromEventHub && opts.pushTarget === 'favorite_repeat' && opts.repeatStageSource === 'event_raid') {
    const favStageId = Number(opts.repeatStageId) || 0;
    if (!favStageId) {
      addLog('warn', '请先点击「刷新关卡」并选择要连刷的收藏活动 RAID 自开本', slotId);
      pushState();
      return;
    }
    return executeRaidFarmFlow(slotId, false, {
      favoriteRaidOverrides: {
        raidCategory: 'event',
        raidMode: 'host',
        raidTargetStageId: favStageId,
        raidMaxBattles: maxStages,
        raidDeckStrategy: opts.pushDeckStrategy || 'last',
        raidDeckId: Number(opts.pushDeckId) || 0,
        raidFriendAttr: Number(opts.pushFriendAttr) || 0,
        raidUseApPotion: Boolean(opts.pushUseApPotion),
        raidApLimitedOnly: opts.pushApLimitedOnly !== false,
        raidMaxApPotions: Math.max(0, Math.floor(Number(opts.pushMaxApPotions ?? 5) || 0)),
        apReserve: Math.max(0, Math.floor(Number(opts.apReserve) || 0)),
      },
    });
  }
  const isRepeatMode = ['repeat_stage', 'event_repeat', 'event_daily_battle', 'weapon_repeat', 'favorite_repeat'].includes(opts.pushTarget);
  const modeLabel = weapon
    ? (weapon.mode === 'battle' ? '武器碎片普通打关' : '武器关首通')
    : opts.pushTarget === 'main_hard'
      ? '主线 HARD'
      : opts.pushTarget === 'event'
        ? '当前活动关卡'
        : opts.pushTarget === 'repeat_stage'
          ? '指定关卡 4/6 倍连战'
          : opts.pushTarget === 'favorite_repeat'
            ? '收藏副本 4/6 倍连战'
            : opts.pushTarget === 'event_repeat'
              ? '活动关卡 4/6 倍连战'
              : opts.pushTarget === 'event_daily_battle'
                ? '活动每日限次关（免扫荡券直接打）'
                : opts.pushTarget === 'weapon_repeat'
                  ? '武器碎片关 4/6 倍连战'
                  : '主线 NORMAL';

  const ctx = slots[slotId];
  const runToken = beginSlotRun(slotId, 'push', `准备推进 ${modeLabel}（上限 ${maxStages} 战）…`);
  const startCtx = {
    view: ctx.view,
    cacheEpoch: ctx.cacheEpoch || 0,
    edition: getSlotEdition(slotId),
    fingerprint: ctx.engine?.player?.accountFingerprint || '',
  };

  let pushBudget;
  const budgetState = { apPotionsUsed: 0, cleared: [], readStoryIds: [] };
  let completed = false;
  let stagesCleared = 0;
  let storiesRead = 0;
  let storyGems = 0;

  try {
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    let gemSnap = await syncPostEnterSlotState(slotId, enterRes, startCtx);
    pushBudget = createDailyAwareRunBudget(slotId, opts, 'push');
    addLog('info', `开始自动推图：${modeLabel}（最多通关 ${maxStages} 场战斗，自动跳过关联剧情）…`, slotId);

    while (stagesCleared < maxStages) {
      if (rs.stopping) {
        addLog('warn', `已按请求停止推图（本次已通关 ${stagesCleared} 关，读完 ${storiesRead} 篇剧情）`, slotId);
        break;
      }

      await verifySlotRunIdentity(slotId, startCtx);
      rs.progressText = `正在检索下一处未通关节点 (${stagesCleared}/${maxStages})…`;
      pushState();

      const liveOpts = getSlotProfile(slotId).options || {};
      if (!weapon && !fromEventHub && JSON.stringify(repeatQuestPlan(opts)) !== JSON.stringify(repeatQuestPlan(liveOpts))) {
        addLog('warn', '连战关卡、倍率或编队设置已变化，已在下一次出击前停止，请核对后重新启动', slotId);
        break;
      }
      const rawPushApCap = weapon ? weapon.maxApPotions : Math.min(
        Math.max(0, Math.floor(Number(opts.pushMaxApPotions ?? 5) || 0)),
        Math.max(0, Math.floor(Number(liveOpts.pushMaxApPotions ?? 5) || 0))
      );
      const effectivePushApCap = pushBudget.dailyExhausted?.apPotions
        ? 0
        : pushBudget.caps.apPotions > 0
          ? Math.min(rawPushApCap, pushBudget.caps.apPotions)
          : rawPushApCap;
      const runAccountKey = startCtx.fingerprint ? `${getSlotRegion(slotId)}:${startCtx.fingerprint}` : (opts.expectedAccountKey || '');
      const stepOpts = {
        ...opts,
        ...liveOpts,
        ...eventOverrides,
        ...(runAccountKey ? { expectedAccountKey: runAccountKey } : {}),
        pushApLimitedOnly: Boolean(opts.pushApLimitedOnly || liveOpts.pushApLimitedOnly),
        pushUseApPotion: weapon ? weapon.useApPotion : Boolean(opts.pushUseApPotion !== false && liveOpts.pushUseApPotion !== false),
        pushMaxApPotions: effectivePushApCap,
      };

      let pushPendingOp = '';
      if (stepOpts.pushUseApPotion && pushBudget.dailyCaps?.apPotions > 0) {
        const pre = pushBudget.beginProtectedStep(modeLabel);
        if (!pre.ok) {
          addLog('error', `🛑 自动推图已中止：${pre.error}`, slotId);
          break;
        }
        pushPendingOp = pre.opId || '';
      }

      const step = await execInEngine(
        slotId,
        `window.__CS_HELPER__.pushNextQuestStep(${JSON.stringify(stepOpts)}, ${JSON.stringify(budgetState)})`
      );

      const pushKeepPending = Boolean(
        pushBudget.hasAnyDailyCap &&
        step &&
        step.action === 'unconfirmed' &&
        step.submittedUnknown === true
      );
      if ((step && (step.apPotionsUsed || 0) > 0) || pushKeepPending) {
        budgetState.apPotionsUsed += (step && step.apPotionsUsed) || 0;
        const c = pushBudget.commitStep(
          { apPotions: (step && step.apPotionsUsed) || 0 },
          {
            note: modeLabel,
            keepPending: pushKeepPending,
            pendingReason: pushKeepPending ? ((step && step.summary) || `${modeLabel}补药回执未确认，已锁定每日配额待核对`) : '',
          }
        );
        if (step && (step.apPotionsUsed || 0) > 0) {
          const itemsText =
            step.potionItems && step.potionItems.length > 0
              ? step.potionItems.join('、')
              : `AP×${step.apPotionsUsed}`;
          addLog('info', `🧪 自动补充体力：${itemsText}`, slotId);
        }
        if (c && c.persisted === false) {
          addLog('error', '🛑 每日账本落盘失败，已中止后续推图补药', slotId);
          break;
        }
      } else if (pushPendingOp) {
        if (!pushBudget.finishProtectedStep(pushPendingOp)) {
          addLog('error', '🛑 每日账本状态更新失败，已中止后续推图', slotId);
          break;
        }
      }

      if (step && step.action === 'unconfirmed') {
        const err = step.summary || `${modeLabel}回执未确认，请核对库存后再继续`;
        pauseSlotGuard(slotId, err);
        recordSlotFault(slotId, err, modeLabel);
        addLog('warn', `⚠️ ${err}`, slotId);
        return { ok: false, error: err };
      }

      if (!step || step.action === 'disconnected') {
        const error = step?.summary || '未收到推图状态，已停止，请检查当前账号画面';
        addLog('warn', error, slotId);
        return {ok:false, error};
      }
      if (step.action === 'complete') {
        completed = true;
        addLog('success', (step && step.summary) || `${modeLabel}已全部推进完成！`, slotId);
        break;
      }

      if (step.lateAccepted || (rs.stopping && step.action === 'battle_started')) {
        addLog('warn', step.summary || '开战已受理，请在游戏内接管或结算', slotId);
        return;
      }
      if (step.action === 'stopped') {
        addLog('warn', `已按请求停止推图（本次已通关 ${stagesCleared} 关，读完 ${storiesRead} 篇剧情）`, slotId);
        break;
      }

      if (step.action === 'blocked') {
        const error = step.summary || '推图条件不足，已停止';
        addLog('warn', error, slotId);
        return {ok:false, error};
      }

      if (step.action === 'story') {
        if (step.storyId != null) budgetState.readStoryIds.push(step.storyId);
        storiesRead++;
        storyGems += step.gemsEarned || 0;
        const gemStr = step.gemsEarned ? `（+${step.gemsEarned} 神绊石）` : '';
        addLog('success', `📖 自动完成前置/后置剧情：「${step.title}」${gemStr}`, slotId);
        await pollSingleSlotState(slotId);
        if (checkGemCircuitBreaker(slotId, gemSnap, '推图剧情')) break;
        gemSnap = getSlotGemSnapshot(slotId) || gemSnap;
        pushState();
        await humanizedSleep(slotId, 450, 1000, 2200);
        continue;
      }

      if (step.action === 'battle_started') {
        const multTag = (step.apBoostMult || 1) > 1 ? ` ×${step.apBoostMult}` : '';
        addLog(
          'info',
          `⚔️ [${stagesCleared + 1}/${maxStages}] 出击「${step.stageName}」${multTag}（-${step.apCost} AP · ${step.deckNote} · 助战 ${step.friendName}）`,
          slotId
        );

        // Event battles exit safely to HOME (avoiding QUEST_TOP black screen when event quest data is active)
        const questExitRoot = step.isEvent ? 'HOME' : 'QUEST_TOP';
        const battleOutcome = await waitForActiveBattle(slotId, step.stageName, questExitRoot, {
          expectedStageId: step.stageId,
          questPollId: step.battlePollId,
          isEvent: Boolean(step.isEvent),
          verifyRepeatStage: isRepeatMode && step.isEvent,
        });
        await pollSingleSlotState(slotId);
        if (checkGemCircuitBreaker(slotId, gemSnap, `推图「${step.stageName}」`)) break;
        gemSnap = getSlotGemSnapshot(slotId) || gemSnap;
        pushState();

        if (battleOutcome.outcome === 'stopped') {
          addLog('warn', `已按请求停止自动推图（当前关卡「${step.stageName}」停止监控）`, slotId);
          break;
        }

        if (battleOutcome.outcome === 'lose') {
          addLog('error', `关卡「${step.stageName}」战斗失败（未消耗神绊石复活），已安全停止自动推图`, slotId);
          sendDesktopNotice('推图已暂停', `关卡「${step.stageName}」战斗失败，已安全停止（未碎石复活）`, slotId);
          break;
        }

        if (
          battleOutcome.outcome !== 'win' ||
          (battleOutcome.stageId != null && step.stageId != null && Number(battleOutcome.stageId) !== Number(step.stageId))
        ) {
          const faultReason = battleOutcome.reason || `关卡「${step.stageName}」未确认胜负结果（${battleOutcome.outcome || 'unknown'}）`;
          if (['fatal_title', 'desync_title', 'unconfirmed_result'].includes(battleOutcome.outcome) ||
              (battleOutcome.stageId != null && step.stageId != null && Number(battleOutcome.stageId) !== Number(step.stageId))) {
            pauseSlotGuard(slotId, faultReason);
            recordSlotFault(slotId, faultReason, `推图「${step.stageName}」`);
          }
          addLog('warn', `关卡「${step.stageName}」未确认胜负结果（${battleOutcome.reason || battleOutcome.outcome || 'unknown'}），已暂停自动推图，请核对关卡进度`, slotId);
          return {ok:false, error:battleOutcome.reason || '战果未确认，请核对进度'};
        }

        if (!isRepeatMode && step.stageId != null) budgetState.cleared.push(step.stageId);
        stagesCleared++;
        addLog('success', `✅ ${isRepeatMode ? '连战完成' : '通关'}「${step.stageName}」${multTag}（已完成 ${stagesCleared}/${maxStages} 战）`, slotId);
        if (getSlotRendererMemoryMb(slotId) >= 850) {
          trySoftReclaimSlotMemory(slotId, { allowDuringSafeGap: true });
        }
        await humanizedSleep(slotId, 550, 1100, 2400);
      }
    }

    if (!completed && stagesCleared < maxStages) return {ok:false, error:'推图已停止，请核对执行记录'};
    if (stagesCleared > 0 || storiesRead > 0) {
      const gemNote = storyGems > 0 ? `，剧情领石 +${storyGems}` : '';
      const msg = isRepeatMode
        ? `共完成 ${stagesCleared} 轮连战战斗！`
        : `共首通 ${stagesCleared} 场战斗、完成 ${storiesRead} 篇关卡剧情${gemNote}！`;
      addLog('success', `🏁 ${isRepeatMode ? '关卡连战' : '自动推图'}结束：${msg}`, slotId);
      sendDesktopNotice(isRepeatMode ? '关卡连战完成' : '自动推图完成', msg, slotId);
    }
    return {ok:true};
  } catch (err) {
    const errMsg = (err && err.message) || String(err);
    checkFatalErrorAndPause(slotId, errMsg, '自动推图');
    addLog('error', `自动推图异常中止：${errMsg}`, slotId);
    return {ok:false, error:errMsg};
  } finally {
    await finishSlotRun(slotId, runToken);
  }
}

/**
 * 4) Regular & Event RAID Auto-Farm Orchestrator (Per-Slot Independent!)
 */
async function executeRaidFarmFlow(slotId, fromEventHub = false, extra = null) {
  const rs = slots[slotId].runningState;
  const scopedEventId =
    fromEventHub && extra && Number.isSafeInteger(Number(extra.eventId)) && Number(extra.eventId) > 0
      ? Number(extra.eventId)
      : 0;
  const scopedMaxBattles =
    fromEventHub && extra && Number.isFinite(Number(extra.maxBattles)) && Number(extra.maxBattles) > 0
      ? Math.max(1, Math.min(500, Math.floor(Number(extra.maxBattles))))
      : null;
  const guardOverrides =
    extra && extra.autoGuardOverrides && typeof extra.autoGuardOverrides === 'object'
      ? extra.autoGuardOverrides
      : {};
  const relayOverrides =
    extra && extra.raidRelayOverrides && typeof extra.raidRelayOverrides === 'object'
      ? extra.raidRelayOverrides
      : {};
  const eventOverrides = fromEventHub
    ? {
        raidCategory: 'event',
        eventHubOnly: true,
        raidMode: extra.mode,
        raidDifficulties: extra.levels,
        raidRescueSource: extra.source,
        raidAutoRescue: extra.help,
        raidUseApPotion: false,
        raidUseBpPotion: false,
        raidFollowGameBossFilter: false,
        apReserve: extra.apReserve,
        ...(scopedEventId > 0 ? { raidEventId: scopedEventId } : {}),
        ...(scopedMaxBattles ? { raidMaxBattles: scopedMaxBattles } : {}),
      }
    : {};
  const favoriteRaidOverrides =
    extra && extra.favoriteRaidOverrides && typeof extra.favoriteRaidOverrides === 'object'
      ? extra.favoriteRaidOverrides
      : {};
  const opts = {
    ...getSlotProfile(slotId).options,
    ...guardOverrides,
    ...relayOverrides,
    ...eventOverrides,
    ...favoriteRaidOverrides,
  };
  const maxBattles = Math.max(1, Math.min(500, Number(opts.raidMaxBattles) || 20));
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

  const runToken = beginSlotRun(slotId, 'raid', `准备启动 ${catLabel} · ${modeLabel}…`);
  const prevRep = slots[slotId].raidSessionReport;
  const sessionRep = prevRep && typeof prevRep === 'object'
    ? {
        ...prevRep,
        active: true,
        endedAt: 0,
        catLabel,
        modeLabel,
        stopReason: '',
        startedAt: Date.now(),
      }
    : {
        elapsedMs: 0,
        startedAt: Date.now(),
        endedAt: 0,
        active: true,
        catLabel,
        modeLabel,
        battles: 0,
        claimedResults: 0,
        mvpCount: 0,
        semiMvpCount: 0,
        rankedCount: 0,
        rpPotions: 0,
        apPotions: 0,
        relayHits: 0,
        reconnectCount: 0,
        stopReason: '',
      };
  const baseBattles = sessionRep.battles || 0;
  const baseRpPotions = sessionRep.rpPotions || 0;
  const baseApPotions = sessionRep.apPotions || 0;
  slots[slotId].raidSessionReport = sessionRep;
  pushState();

  // Keep waiting for an in-flight spending receipt on manual stop. A dead renderer
  // cannot deliver one, and an unknown result must never be replayed.
  const ctx = slots[slotId];
  const startCtx = {
    view: ctx.view,
    cacheEpoch: ctx.cacheEpoch || 0,
    edition: getSlotEdition(slotId),
    fingerprint: ctx.engine?.player?.accountFingerprint || '',
  };
  const raidAction = expr => reconnect.bounded(() => execInEngine(slotId, expr),
    120000, slots[slotId].rendererAbort.signal, 'RAID 操作回执');
  const budgetState = { bpPotionsUsed: 0, apPotionsUsed: 0 };
  let runBudget;
  const maxDurationMin = Math.max(0, Math.floor(Number(opts.raidMaxDurationMin) || 0));
  const maxConsecutiveLosses = Math.max(0, Math.floor(Number(opts.raidMaxConsecutiveLosses) || 0));
  const raidStartedAt = Date.now();
  let consecutiveLosses = 0;
  let battlesDone = 0;
  let resultsClaimed = 0;
  let emptyWaitStreak = 0;
  let pendingClaims = 0;
  let phase = '检查游戏入口';
  let lastBattleCategory = opts.raidCategory || 'auto';
  let lockedRaidCategory = '';
  let loggedFallbackTip = false;
  let gemSnap = null;
  let gemBreakerTripped = false;

  try {
    const enterRes = await raidAction('window.__CS_HELPER__.ensureInGame({ requireInGame: true })');
    gemSnap = await syncPostEnterSlotState(slotId, enterRes, startCtx);
    runBudget = createDailyAwareRunBudget(slotId, opts, 'raid');
    const extraCaps = [];
    if (maxDurationMin > 0) extraCaps.push(`限时 ${maxDurationMin} 分钟`);
    if (maxConsecutiveLosses > 0) extraCaps.push(`连败 ${maxConsecutiveLosses} 次停手`);
    addLog('info', `开始 ${catLabel} 挂机（模式：${modeLabel}，上限 ${maxBattles} 场${extraCaps.length ? `，${extraCaps.join(' / ')}` : ''}）…`, slotId);

    while (battlesDone < maxBattles) {
      if (rs.stopping) {
        addLog('warn', `已按请求停止 RAID 挂机（已参战 ${battlesDone} 场，领取结算 ${resultsClaimed} 场）`, slotId);
        break;
      }
      if (maxDurationMin > 0 && Date.now() - raidStartedAt >= maxDurationMin * 60 * 1000) {
        addLog('info', `⏱ 已达到设定时长上限（${maxDurationMin} 分钟），已安全停止 RAID 挂机`, slotId);
        break;
      }
      if (maxConsecutiveLosses > 0 && consecutiveLosses >= maxConsecutiveLosses) {
        addLog('warn', `🛑 已连续失败/全灭 ${consecutiveLosses} 场（达上限 ${maxConsecutiveLosses}），已安全停止 RAID 挂机`, slotId);
        break;
      }

      rs.progressText = `正在扫描 ${catLabel} (${battlesDone}/${maxBattles})…`;
      pushState();

      const liveOpts = getSlotProfile(slotId).options || {};
      const hasFavRaid = Boolean(favoriteRaidOverrides && Number(favoriteRaidOverrides.raidTargetStageId) > 0);
      const rawApCap = hasFavRaid
        ? Math.max(0, Math.floor(Number(favoriteRaidOverrides.raidMaxApPotions ?? 5) || 0))
        : Math.min(
            Math.max(0, Math.floor(Number(opts.raidMaxApPotions ?? 3) || 0)),
            Math.max(0, Math.floor(Number(liveOpts.raidMaxApPotions ?? 3) || 0))
          );
      const rawBpCap = Math.min(
        Math.max(0, Math.floor(Number(opts.raidMaxBpPotions ?? 5) || 0)),
        Math.max(0, Math.floor(Number(liveOpts.raidMaxBpPotions ?? 5) || 0))
      );
      const relayTargets = getRaidRelayTargetsForSlot(slotId);
      const effectiveRelayMode =
        relayOverrides.raidRelayMode ||
        (opts.raidRelayMode === 'prefer' || opts.raidRelayMode === 'only'
          ? opts.raidRelayMode
          : liveOpts.raidRelayMode === 'prefer' || liveOpts.raidRelayMode === 'only'
            ? liveOpts.raidRelayMode
            : 'off');
      const stepOpts = {
        ...opts,
        ...liveOpts,
        ...guardOverrides,
        ...relayOverrides,
        ...eventOverrides,
        ...favoriteRaidOverrides,
        recoverRead: config.raidReconnect === true,
        ...(lockedRaidCategory ? { raidCategory: lockedRaidCategory } : {}),
        raidMode: opts.raidMode,
        raidRelayMode: fromEventHub || hasFavRaid ? 'off' : effectiveRelayMode,
        raidRelayTargets: fromEventHub || hasFavRaid ? [] : relayTargets,
        raidApLimitedOnly: hasFavRaid
          ? Boolean(favoriteRaidOverrides.raidApLimitedOnly)
          : Boolean(opts.raidApLimitedOnly || liveOpts.raidApLimitedOnly),
        raidBpLimitedOnly: Boolean(opts.raidBpLimitedOnly || liveOpts.raidBpLimitedOnly),
        raidUseApPotion: hasFavRaid
          ? Boolean(favoriteRaidOverrides.raidUseApPotion)
          : Boolean(opts.raidUseApPotion !== false && liveOpts.raidUseApPotion !== false),
        raidUseBpPotion: Boolean(opts.raidUseBpPotion !== false && liveOpts.raidUseBpPotion !== false),
        raidMaxApPotions: runBudget.dailyExhausted?.apPotions ? 0 : (runBudget.caps.apPotions > 0 ? Math.min(rawApCap, runBudget.caps.apPotions) : rawApCap),
        raidMaxBpPotions: runBudget.dailyExhausted?.bpPotions ? 0 : (runBudget.caps.bpPotions > 0 ? Math.min(rawBpCap, runBudget.caps.bpPotions) : rawBpCap),
      };

      let raidPendingOp = '';
      if (
        (stepOpts.raidUseApPotion && runBudget.dailyCaps?.apPotions > 0) ||
        (stepOpts.raidUseBpPotion && runBudget.dailyCaps?.bpPotions > 0)
      ) {
        const pre = runBudget.beginProtectedStep(catLabel);
        if (!pre.ok) {
          sessionRep.stopReason = pre.error || '每日账本写入异常';
          addLog('error', `🛑 RAID 挂机已中止：${pre.error}`, slotId);
          break;
        }
        raidPendingOp = pre.opId || '';
      }

      phase = modeLabel + ' · 扫描、结算或入场';
      const step = await raidAction(
        `window.__CS_HELPER__.raidNextStep(${JSON.stringify(stepOpts)}, ${JSON.stringify(budgetState)})`
      );

      if (!step) throw new Error('RAID 操作没有返回结果');

      let raidLedgerOk = true;
      const raidKeepPending = Boolean(
        runBudget.hasAnyDailyCap &&
        step &&
        step.action === 'unconfirmed' &&
        step.submittedUnknown === true
      );
      if ((step.bpPotionsUsed || 0) > 0 || (step.apPotionsUsed || 0) > 0 || raidKeepPending) {
        budgetState.bpPotionsUsed += step.bpPotionsUsed || 0;
        budgetState.apPotionsUsed += step.apPotionsUsed || 0;
        sessionRep.rpPotions = baseRpPotions + budgetState.bpPotionsUsed;
        sessionRep.apPotions = baseApPotions + budgetState.apPotionsUsed;
        const c = runBudget.commitStep(
          { apPotions: step.apPotionsUsed || 0, bpPotions: step.bpPotionsUsed || 0 },
          {
            note: catLabel,
            keepPending: raidKeepPending,
            pendingReason: raidKeepPending ? ((step && step.summary) || `${catLabel}补药回执未确认，已锁定每日配额待核对`) : '',
          }
        );
        if (!c.persisted) raidLedgerOk = false;
        if (step.potionItems && step.potionItems.length > 0) {
          addLog('info', `🧪 自动补充药水：${step.potionItems.join('、')}`, slotId);
        }
      } else if (raidPendingOp) {
        if (!runBudget.finishProtectedStep(raidPendingOp)) raidLedgerOk = false;
      }
      if (!raidLedgerOk) {
        sessionRep.stopReason = '每日账本保存失败';
        addLog('error', '🛑 每日账本落盘失败，已中止后续 RAID 补药循环', slotId);
        break;
      }
      if (step.action === 'disconnected' && !rs.stopping) {
        await reconnectRaid(slotId, step.summary, null, maxDurationMin ? raidStartedAt + maxDurationMin * 60000 : Infinity);
        continue;
      }
      if (step && step.action === 'unconfirmed') {
        sessionRep.stopReason = step.summary || '补药回执未确认';
        pauseSlotGuard(slotId, step.summary || `${catLabel}补药回执未确认，请核对库存后再继续`);
        addLog('warn', `⚠️ ${step.summary || `${catLabel}补药回执未确认，已停止`}`, slotId);
        break;
      }

      if (step.action === 'stopped' || rs.stopping) {
        if (step.claimedCount > 0) {
          resultsClaimed += step.claimedCount;
          sessionRep.claimedResults += step.claimedCount;
          sessionRep.mvpCount += step.mvpCount || 0;
          sessionRep.semiMvpCount += step.semiMvpCount || 0;
          sessionRep.rankedCount += step.rankedCount || 0;
          recordDailyStat({ raidMvp: step.mvpCount || 0, raidSemiMvp: step.semiMvpCount || 0, raidRanked: step.rankedCount || 0 });
        }
        sessionRep.stopReason = '手动停止';
        const lateHint = step.lateAccepted || step.action === 'battle_started'
          ? '（停止期间收到在途开战回执，已阻止切入监控，请在游戏内核对战况）'
          : '';
        addLog('warn', `已按请求停止 RAID 挂机（已参战 ${battlesDone} 场，领取结算 ${resultsClaimed} 场）${lateHint}`, slotId);
        break;
      }

      if (step.fallbackTip && !loggedFallbackTip) {
        loggedFallbackTip = true;
        addLog('info', step.fallbackTip, slotId);
      }

      if (step.action === 'blocked') {
        sessionRep.stopReason = step.summary || '条件不满足停手';
        addLog('warn', step.summary || 'RAID 条件不满足，已停止挂机', slotId);
        break;
      }

      if (step.action === 'claimed_results') {
        pendingClaims = 0;
        resultsClaimed += step.claimedCount || 0;
        sessionRep.claimedResults += step.claimedCount || 0;
        sessionRep.mvpCount += step.mvpCount || 0;
        sessionRep.semiMvpCount += step.semiMvpCount || 0;
        sessionRep.rankedCount += step.rankedCount || 0;
        recordDailyStat({ raidMvp: step.mvpCount || 0, raidSemiMvp: step.semiMvpCount || 0, raidRanked: step.rankedCount || 0 });
        addLog('success', `🎁 ${step.summary}`, slotId);
        await reconnect.bounded(() => pollSingleSlotState(slotId), 15000, slots[slotId].runAbort.signal, '同步 RAID 状态');
        pushState();
        await humanizedSleep(slotId, 400, 900, 2000);
        continue;
      }

      if (step.action !== 'retry_claim') pendingClaims = 0;
      if (step.action === 'retry_claim') {
        if (++pendingClaims >= 4) throw new Error('RAID 待领奖标记与列表连续不一致，请手动核对结算');
        await interruptibleSleep(slotId, 1000 * pendingClaims);
        continue;
      }

      if (step.action === 'waiting_rescue') {
        emptyWaitStreak++;
        if (emptyWaitStreak === 1 || emptyWaitStreak % 4 === 0) {
          addLog('info', step.summary, slotId);
        }
        rs.progressText = step.relayWaitingActiveHost
          ? `联动蹲守本机发车中（第 ${emptyWaitStreak} 次刷新）…`
          : `等待新救援房间出现（第 ${emptyWaitStreak} 次刷新）…`;
        pushState();
        await interruptibleSleep(slotId, step.relayWaitingActiveHost ? 1800 : 3500);
        continue;
      }

      if (step.action !== 'battle_started') throw new Error('未识别的 RAID 操作结果');
      // A requested event can fall back to regular RAID, or resume a different category.
      if (typeof step.isEventRaid === 'boolean') {
        const resolvedCategory = step.isEventRaid ? 'event' : 'regular';
        lastBattleCategory = resolvedCategory;
        if (!lockedRaidCategory && (!opts.raidCategory || opts.raidCategory === 'auto')) {
          lockedRaidCategory = resolvedCategory;
        }
      }
      const displayStageName = formatStageNameForDisplay(slotId, step.stageName);
      phase = '战斗监控 · ' + displayStageName;
      emptyWaitStreak = 0;

      if (step.isHost && step.room) {
        registerRaidRelayRoom(slotId, step);
        pushState();
      }
      if (step.relayHit) {
        sessionRep.relayHits = (sessionRep.relayHits || 0) + 1;
      }

      addLog(
        step.relayHit ? 'success' : 'info',
        `${step.relayHit ? '🤝 ' : '🔥 '}[${battlesDone + 1}/${maxBattles}] 进入「${displayStageName}」${step.deckNote ? `（${step.deckNote}）` : ''}`,
        slotId
      );

      let battleOutcome;
      try {
        battleOutcome = await waitForActiveBattle(slotId, displayStageName, 'RAID', {
          raidPollId: ++raidPollSequence,
          room: step.room,
          runDeadline: maxDurationMin ? raidStartedAt + maxDurationMin * 60000 : null,
          expectedStageId: step.stageId,
          isEventRaid: Boolean(step.isEventRaid),
          raidAutoRescue: opts.raidAutoRescue !== false,
          raidRescueScope: opts.raidRescueScope || 'all',
          raidSwitchTurn: Number(opts.raidSwitchTurn) || 0,
        });
      } finally {
        if (step.isHost && step.room) {
          clearSlotRaidRelayRooms(slotId, step.room);
          pushState();
        }
      }

      if (battleOutcome.outcome === 'desync_title') {
        throw new Error(battleOutcome.reason || '发生数据不一致，已返回标题');
      }
      if (battleOutcome.outcome === 'stopped' || rs.stopping) {
        addLog('warn', '已停止 RAID 战斗监控，请在游戏内核对战况。', slotId);
        return;
      }
      if (!['win', 'lose', 'ended', 'suspended_wipe', 'suspended_turn'].includes(battleOutcome.outcome)) {
        throw new Error('未确认讨伐结果（' + (battleOutcome.outcome || 'unknown') + '）');
      }

      battlesDone++;
      sessionRep.battles = baseBattles + battlesDone;
      recordDailyStat({ raidBattles: 1 });

      if (battleOutcome.outcome === 'ended') {
        addLog('warn','原 RAID 已结束，计入参战次数，不推定胜利',slotId);
        if (maxConsecutiveLosses > 0) break;
      } else if (battleOutcome.outcome === 'suspended_wipe') {
        consecutiveLosses++;
        addLog('warn', `⚡「${displayStageName}」队伍全灭，已切至后台等待结算。`, slotId);
      } else if (battleOutcome.outcome === 'suspended_turn') {
        consecutiveLosses = 0;
        addLog(
          'success',
          `⚡「${displayStageName}」已打满 ${opts.raidSwitchTurn} 回合（伤害 ${(battleOutcome.damage || 0).toLocaleString()}），已挂入后台切下一车！`,
          slotId
        );
      } else if (battleOutcome.outcome === 'lose') {
        consecutiveLosses++;
        addLog('warn', `「${displayStageName}」讨伐超时或失败`, slotId);
      } else if (battleOutcome.outcome === 'win') {
        consecutiveLosses = 0;
        addLog('success', `✅ 讨伐完成：「${displayStageName}」（进度 ${battlesDone}/${maxBattles}）`, slotId);
      }

      await reconnect.bounded(() => pollSingleSlotState(slotId), 15000, slots[slotId].runAbort.signal, '同步 RAID 状态');
      if (checkGemCircuitBreaker(slotId, gemSnap, `${catLabel}「${displayStageName}」`)) {
        gemBreakerTripped = true;
        break;
      }
      gemSnap = getSlotGemSnapshot(slotId) || gemSnap;
      pushState();
      await humanizedSleep(slotId, 500, 1200, 2500);
      await maybeTakeMicroRest(slotId, battlesDone, 6, catLabel);
      if (battlesDone < maxBattles && !rs.stopping) {
        await maybePreventiveMemoryReloadInSafeGap(
          slotId,
          battlesDone,
          maxDurationMin ? raidStartedAt + maxDurationMin * 60000 : Infinity
        );
      }
    }

    if (!rs.stopping && battlesDone > 0) {
      phase = '收尾领奖';
      const finalSweep = await raidAction(
        'window.__CS_HELPER__.claimRaidResultsOnly(' + JSON.stringify({ raidCategory: lastBattleCategory, ...(scopedEventId ? { raidEventId: scopedEventId } : {}) }) + ')'
      );
      if (rs.stopping || finalSweep?.action === 'stopped') return;
      if (finalSweep?.action === 'claimed_results') {
        resultsClaimed += finalSweep.claimedCount || 0;
        sessionRep.claimedResults += finalSweep.claimedCount || 0;
        sessionRep.mvpCount += finalSweep.mvpCount || 0;
        sessionRep.semiMvpCount += finalSweep.semiMvpCount || 0;
        sessionRep.rankedCount += finalSweep.rankedCount || 0;
        recordDailyStat({ raidMvp: finalSweep.mvpCount || 0, raidSemiMvp: finalSweep.semiMvpCount || 0, raidRanked: finalSweep.rankedCount || 0 });
        addLog('success', '收尾结算：' + finalSweep.summary, slotId);
      } else if (finalSweep?.action !== 'none') {
        throw new Error('未确认 RAID 收尾结算结果');
      }
    }

    if (!sessionRep.stopReason) {
      sessionRep.stopReason = rs.stopping
        ? '手动停止'
        : battlesDone >= maxBattles
          ? `已完成设定 ${maxBattles} 场`
          : '挂机结束';
    }

    const raidSummary = `共参战 ${battlesDone} 场，自动领取结算 ${resultsClaimed} 场（用药：RP×${budgetState.bpPotionsUsed} / AP×${budgetState.apPotionsUsed}）`;
    if (rs.stopping) {
      addLog('warn', catLabel + ' 挂机结束（已停止）：' + raidSummary, slotId);
      return;
    }
    addLog('success', `🏆 ${catLabel} 挂机结束：${raidSummary}`, slotId);
    if (battlesDone > 0 || resultsClaimed > 0) {
      sendDesktopNotice(`${catLabel} 挂机完成`, raidSummary, slotId);
    }
  } catch (err) {
    if (slots[slotId].runningState !== rs || rs.runToken !== runToken) return;
    const errMsg = (err && err.message) || String(err);
    if (rs.stopping && err instanceof DispatchStoppedError) {
      addLog('warn', catLabel + ' 已按请求停止，未发送后续操作。', slotId);
      return;
    }
    // A torn-down renderer may have submitted an action before losing its response.
    // Do not retry or sweep rewards until the user has checked the account.
    const lost = /JavaScriptExecuteRequestForTestsHandler|destroyed without running the callback|execution context was destroyed|render frame was disposed/i.test(errMsg);
    const reason = lost ? '游戏页面回调丢失，操作结果未知' : sanitizeLogText(errMsg);
    const message = 'RAID 挂机异常中止（' + phase + '）：' + reason;
    sessionRep.stopReason = message;
    stopSlotRunInternal(slotId, message);
    recordSlotFault(slotId, message, `RAID 挂机（${phase}）`);
    addLog('error', message + '。本账号托管已暂停，请手动核对战况、消耗和结算。', slotId);
    sendDesktopNotice('RAID 异常已安全停止', message, slotId);
  } finally {
    if (gemSnap && !gemBreakerTripped && !slots[slotId].rendererGone) {
      await reconnect.bounded(() => pollSingleSlotState(slotId), 4000, null, '核对神绊石').catch(() => {});
      if (checkGemCircuitBreaker(slotId, gemSnap, catLabel)) {
        gemBreakerTripped = true;
      }
    }
    if (slots[slotId].raidSessionReport === sessionRep) {
      sessionRep.active = false;
      sessionRep.endedAt = Date.now();
      sessionRep.elapsedMs = (sessionRep.elapsedMs || 0) + Math.max(0, sessionRep.endedAt - sessionRep.startedAt);
      if (!sessionRep.stopReason) sessionRep.stopReason = rs.stopping ? '手动停止' : '挂机结束';
    }
    clearSlotRaidRelayRooms(slotId);
    await finishSlotRun(slotId, runToken);
  }
}

/**
 * 5) New Ring Forging Batch Draw Orchestrator (Per-Slot Independent!)
 */
async function executeRingDrawFlow(slotId, confirmed) {
  if (!confirmed?.bookKey || !confirmed.accountKey || !Number.isSafeInteger(confirmed.bookCount) || confirmed.bookCount <= 0) {
    throw new Error('请先确认洗练书和目标账号');
  }
  const rs = slots[slotId].runningState;
  const opts = getSlotProfile(slotId).options || {};
  const unitType = opts.ringUnitType === 'summon' ? 'summon' : 'character';
  const unitLabel = unitType === 'summon' ? '神器' : '魂友';
  const batchSize = Math.max(1, Math.min(999, Number(opts.ringBatchSize) || 50));
  const drawAll = Boolean(opts.ringDrawAll);
  const maxDraws = drawAll ? 999999 : Math.max(1, Math.min(9999, Number(opts.ringMaxDraws) || 100));
  const stopMinRank = Math.max(0, Math.min(10, Number(opts.ringStopMinRank) || 0));
  const stopKeywords = String(opts.ringStopKeyword || '')
    .split(/[,，、;\s]+/)
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

  const ctx = slots[slotId];
  const runToken = beginSlotRun(slotId, 'ring', `准备为${unitLabel}批量抽取洗练词条…`);
  const startCtx = {
    view: ctx.view,
    cacheEpoch: ctx.cacheEpoch || 0,
    edition: getSlotEdition(slotId),
    fingerprint: ctx.engine?.player?.accountFingerprint || '',
  };

  let totalDrawn = 0;
  let batchNo = 0;
  const gainedMap = new Map();
  let stoppedReason = '';

  try {
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    let gemSnap = await syncPostEnterSlotState(slotId, enterRes, startCtx);

    const overviewToken = beginSlotModuleQuery(slotId, 'ringOverview');
    const overview = await execInEngine(
      slotId,
      `window.__CS_HELPER__.getRingOverview(${JSON.stringify({ unitType })})`
    );
    if (!commitSlotModuleCache(overviewToken, overview)) return;
    pushState();

    const books = (overview && overview.books) || [];
    const targetBook = books.find(b => `${b.itemType}:${b.itemId}` === confirmed.bookKey);
    if (!targetBook || targetBook.count !== confirmed.bookCount) {
      addLog('warn', '所选洗练书已失效或库存已变化，请刷新后重新确认', slotId);
      return;
    }
    const targetCap = drawAll ? targetBook.count : Math.min(maxDraws, targetBook.count);
    const overshootInfo = computeBatchOvershoot(batchSize, targetCap);
    const modeTag = opts.ringStopMatchMode === 'all' ? '全部关键词匹配' : '任一关键词匹配';
    const minValTag = Number(opts.ringStopMinValue) > 0 ? `，数值≥${Number(opts.ringStopMinValue)}` : '';
    addLog(
      'info',
      `开始${unitLabel}洗练抽词条：「${targetBook.name}」（库存 ${targetBook.count}，本次目标 ${targetCap} 抽，每批 ${batchSize} 抽，${modeTag}${minValTag}；${overshootInfo.hint}）`,
      slotId
    );
    gemSnap = getSlotGemSnapshot(slotId) || gemSnap;

    while (totalDrawn < targetCap) {
      if (rs.stopping) {
        stoppedReason = '用户手动停止';
        addLog('warn', `已按请求停止洗练抽取（累计已抽 ${totalDrawn} 次）`, slotId);
        break;
      }

      const remainTarget = targetCap - totalDrawn;
      const curBatch = Math.min(batchSize, remainTarget);
      batchNo++;
      rs.progressText = `洗练抽取中 (${totalDrawn}/${targetCap}) · 第 ${batchNo} 批 (${curBatch}抽)`;
      pushState();

      const res = await execInEngine(
        slotId,
        `window.__CS_HELPER__.drawRingBatch(${JSON.stringify({
          unitType,
          itemType: targetBook.itemType,
          itemId: targetBook.itemId,
          drawCount: curBatch,
          expectedAccountKey: confirmed.accountKey,
          expectedBookCount: confirmed.bookCount - totalDrawn,
        })})`,
        () => {
          if (rs.stopping || overviewToken.epoch !== (slots[slotId].cacheEpoch || 0) ||
              overviewToken.edition !== getSlotEdition(slotId)) throw new Error('洗练已停止或账号已变化');
        }
      );

      if (res && res.status === 'unconfirmed') {
        await pollSingleSlotState(slotId);
        checkGemCircuitBreaker(slotId, gemSnap, `${unitLabel}洗练抽取`);
        const reason = res.summary || '洗练抽取回执未确认，已停止';
        pauseSlotGuard(slotId, reason);
        recordSlotFault(slotId, reason, `${unitLabel}洗练抽取`);
        stoppedReason = reason;
        addLog('warn', `⚠️ ${reason}`, slotId);
        break;
      }
      if (!res || res.done) {
        await pollSingleSlotState(slotId);
        if (checkGemCircuitBreaker(slotId, gemSnap, `${unitLabel}洗练抽取`)) {
          stoppedReason = '触发神绊石安全熔断';
          break;
        }
        stoppedReason = '所选洗练书已抽完';
        break;
      }

      totalDrawn += res.drawn || 0;
      if (res.drawn > 0) recordDailyStat({ ringDraws: res.drawn });
      const batchItems = Array.isArray(res.items) ? res.items : [];
      for (const it of batchItems) {
        const prev = gainedMap.get(it.ringEffectId);
        if (prev) prev.count += it.count;
        else gainedMap.set(it.ringEffectId, { ...it });
      }

      const evalRes = evaluateRingBatch(batchItems, {
        ringStopMinRank: stopMinRank,
        ringStopKeyword: opts.ringStopKeyword || '',
        ringStopMatchMode: opts.ringStopMatchMode === 'all' ? 'all' : 'any',
        ringStopMinValue: Number(opts.ringStopMinValue) || 0,
      });
      const hits = evalRes.hits;

      const topPreview = batchItems
        .slice(0, 4)
        .map((it) => `R${it.rank} ${it.name}×${it.count}`)
        .join('、');
      addLog(
        hits.length > 0 ? 'success' : 'info',
        `第 ${batchNo} 批抽 ${res.drawn} 次（余书 ${res.remainingBooks}）→ ${topPreview || '已入库'}`,
        slotId
      );

      await pollSingleSlotState(slotId);
      if (checkGemCircuitBreaker(slotId, gemSnap, `${unitLabel}洗练抽取`)) {
        stoppedReason = '触发神绊石安全熔断';
        break;
      }
      gemSnap = getSlotGemSnapshot(slotId) || gemSnap;

      if (evalRes.hit) {
        stoppedReason = evalRes.reason;
        addLog('success', `🎯 ${stoppedReason}，已自动停手！`, slotId);
        break;
      }

      if ((res.remainingBooks || 0) <= 0) {
        stoppedReason = '所选洗练书已全部抽完';
        break;
      }

      await humanizedSleep(slotId, 420, 1000, 2300);
    }

    const updatedOverviewToken = beginSlotModuleQuery(slotId, 'ringOverview');
    const updatedOverview = await execInEngine(
      slotId,
      `window.__CS_HELPER__.getRingOverview(${JSON.stringify({ unitType })})`
    ).catch(() => null);
    if (updatedOverview) commitSlotModuleCache(updatedOverviewToken, updatedOverview);

    if (totalDrawn > 0) {
      const sortedGained = [...gainedMap.values()].sort((a, b) => b.rank - a.rank || b.count - a.count);
      const topSummary = sortedGained
        .slice(0, 5)
        .map((x) => `R${x.rank} ${x.name}×${x.count}`)
        .join('、');
      addLog(
        'success',
        `✨ ${unitLabel}洗练抽取完成：共抽 ${totalDrawn} 次${stoppedReason ? `（${stoppedReason}）` : ''}，主要收获：${topSummary}`,
        slotId
      );
    }
  } catch (err) {
    const errMsg = (err && err.message) || String(err);
    checkFatalErrorAndPause(slotId, errMsg, '洗练抽取');
    addLog('error', `洗练抽取异常中止：${errMsg}`, slotId);
  } finally {
    await finishSlotRun(slotId, runToken);
  }
}

/**
 * 6) Score Attack / Budokai Auto-Battle Orchestrator (Per-Slot Independent!)
 */
function formatDailyMissionLog(ms) {
  if (!ms || !ms.daily) return '';
  const d = ms.daily;
  const e = ms.event;
  const parts = [`每日任务：可领 ${d.receivable} / 已领 ${d.received} / 未完 ${d.incomplete}`];
  if (e && e.total > 0) parts.push(`活动任务：可领 ${e.receivable} / 已领 ${e.received} / 未完 ${e.incomplete}`);
  return parts.join('；');
}

async function executeScoreAttackFlow(slotId, payload = {}) {
  const ctx = slots[slotId];
  const rs = ctx.runningState;
  const maxBattles = Math.max(1, Math.min(30, Number(payload.maxBattles) || 5));

  const runToken = beginSlotRun(slotId, 'scoreAttack', `准备进入武斗会自动挑战（最多 ${maxBattles} 场）…`);
  const startCtx = {
    view: ctx.view,
    cacheEpoch: ctx.cacheEpoch || 0,
    edition: getSlotEdition(slotId),
    fingerprint: ctx.engine?.player?.accountFingerprint || '',
  };
  let doneCount = 0;

  try {
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }
    let gemSnap = await syncPostEnterSlotState(slotId, enterRes, startCtx);
    const runAccountKey = startCtx.fingerprint ? `${getSlotRegion(slotId)}:${startCtx.fingerprint}` : '';

    for (let i = 0; i < maxBattles; i++) {
      if (rs.stopping) {
        addLog('warn', `已按请求停止武斗会挑战（已完成 ${doneCount} 场）`, slotId);
        break;
      }

      await verifySlotRunIdentity(slotId, startCtx);
      rs.progressText = `武斗会准备出击 (${i + 1}/${maxBattles})…`;
      pushState();

      const step = await execInEngine(
        slotId,
        `window.__CS_HELPER__.scoreAttackNextStep(${JSON.stringify({
          ...(payload || {}),
          ...(runAccountKey && !(payload && payload.expectedAccountKey) ? { expectedAccountKey: runAccountKey } : {}),
        })})`
      );

      if (step && step.action === 'unconfirmed') {
        const reason = step.summary || '武斗会出击回执未确认，已停止以防重复扣减次数';
        pauseSlotGuard(slotId, reason);
        recordSlotFault(slotId, reason, '武斗会挑战');
        addLog('warn', `⚠️ ${reason}`, slotId);
        break;
      }
      if (!step || step.action === 'done') {
        addLog('skip', (step && step.summary) || '当前没有可挑战的武斗会场次', slotId);
        break;
      }
      if (step.lateAccepted || (rs.stopping && step.action === 'battle_started')) {
        addLog('warn', step.summary || '开战已受理，请在游戏内接管或结算', slotId);
        return;
      }
      if (step.action === 'stopped') {
        addLog('warn', step.summary || `已按请求停止武斗会挑战（已完成 ${doneCount} 场）`, slotId);
        break;
      }
      if (step.action === 'blocked') {
        addLog('warn', step.summary || '武斗会出击条件未满足，已安全停止', slotId);
        break;
      }

      if (step.action === 'battle_started') {
        addLog('info', `开始第 ${i + 1} 场：${step.stageName}（${step.deckNote}）`, slotId);
        const battleRes = await waitForActiveBattle(slotId, step.stageName, 'HOME', {
          isRaid: false,
          switchTurn: 0,
          expectedStageId: step.stageId,
          questPollId: step.battlePollId,
        });
        await pollSingleSlotState(slotId);
        if (checkGemCircuitBreaker(slotId, gemSnap, `武斗会「${step.stageName}」`)) break;
        gemSnap = getSlotGemSnapshot(slotId) || gemSnap;
        pushState();
        if (battleRes.outcome === 'stopped') {
          addLog('warn', `已按请求停止监控武斗会「${step.stageName}」`, slotId);
          break;
        }
        if (battleRes.outcome === 'lose') {
          addLog('warn', `武斗会「${step.stageName}」战败（绝不碎石复活），已安全停止以防浪费剩余挑战次数`, slotId);
          break;
        }
        if (battleRes.outcome !== 'win') {
          const reason = battleRes.reason || `武斗会「${step.stageName}」未确认战斗结果（${battleRes.outcome || 'unknown'}）`;
          if (['fatal_title', 'desync_title', 'unconfirmed_result'].includes(battleRes.outcome)) {
            pauseSlotGuard(slotId, reason);
            recordSlotFault(slotId, reason, `武斗会「${step.stageName}」`);
          }
          addLog('warn', `武斗会「${step.stageName}」未确认战斗结果（${battleRes.outcome || 'unknown'}），已暂停`, slotId);
          break;
        }

        const postSaToken = beginSlotModuleQuery(slotId, 'scoreAttackOverview');
        const postOv = await execInEngine(slotId, 'window.__CS_HELPER__.getScoreAttackOverview()').catch(() => null);
        if (postOv) commitSlotModuleCache(postSaToken, postOv);
        const postEv = postOv && Array.isArray(postOv.events)
          ? postOv.events.find((e) => e.eventId === step.eventId)
          : null;
        const deducted = postEv && Number.isFinite(step.beforeUsed)
          ? Math.max(0, postEv.todayUsedTotal - step.beforeUsed)
          : null;
        const missionNote = formatDailyMissionLog(postOv && postOv.dailyMissionSummary);
        if (deducted === null || deducted <= 0) {
          const warnMsg = `武斗会「${step.stageName}」已通关但未核实到次数扣减（前 ${step.beforeUsed} 次），已暂停以防计数异常${missionNote ? '；' + missionNote : ''}`;
          pauseSlotGuard(slotId, warnMsg);
          recordSlotFault(slotId, warnMsg, `武斗会「${step.stageName}」`);
          addLog('warn', warnMsg, slotId);
          break;
        }

        doneCount++;
        addLog(
          'success',
          `完成第 ${doneCount} 场武斗会：${step.stageName}（回执核减 ${deducted} 次，剩余 ${postEv.remainDailyCount}/${postEv.maxDailyCount} 次${missionNote ? '；' + missionNote : ''}）`,
          slotId
        );
        await humanizedSleep(slotId, 900, 1300, 2800);
      }
    }

    const updatedSaToken = beginSlotModuleQuery(slotId, 'scoreAttackOverview');
    const updated = await execInEngine(slotId, 'window.__CS_HELPER__.getScoreAttackOverview()').catch(() => null);
    if (updated) commitSlotModuleCache(updatedSaToken, updated);

    if (doneCount > 0) {
      addLog('success', `🏆 武斗会自动挑战完成：共打完 ${doneCount} 场！`, slotId);
    }
  } catch (err) {
    const errMsg = (err && err.message) || String(err);
    checkFatalErrorAndPause(slotId, errMsg, '武斗会挑战');
    addLog('error', `武斗会挑战异常中止：${errMsg}`, slotId);
  } finally {
    await finishSlotRun(slotId, runToken);
  }
}

function rescheduleAutoGuard() {
  if (autoGuardTimer) {
    clearTimeout(autoGuardTimer);
    autoGuardTimer = null;
  }
  if (!config || !config.autoGuardEnabled) {
    autoGuardNextAt = 0;
    return;
  }
  const mins = Math.max(15, Math.min(360, Number(config.autoGuardIntervalMin) || 60));
  const jitterMs = Math.round((Math.random() * 120 - 60) * 1000);
  const delayMs = Math.max(60000, mins * 60 * 1000 + jitterMs);
  const scheduledAt = Date.now();
  autoGuardNextAt = scheduledAt + delayMs;
  autoGuardTimer = setTimeout(async () => {
    autoGuardTimer = null;
    const elapsed = Date.now() - scheduledAt;
    if (elapsed > delayMs + 10 * 60 * 1000) {
      addLog('info', '⏰ 检测到系统休眠唤醒，已跳过本次定时托管追补以保护账号节奏');
    } else {
      try {
        await runAutoGuardTick();
      } catch {}
    }
    rescheduleAutoGuard();
    pushState();
  }, delayMs);
}

async function runAutoGuardTick() {
  if (!config || !config.autoGuardEnabled) return;
  if (autoGuardTickInFlight) return;
  autoGuardTickInFlight = true;
  try {
    const visible = getVisibleSlots();
    for (const slotId of visible) {
      if (!config || !config.autoGuardEnabled) break;
      try {
        if (!slots[slotId].view) continue;
        const ctx = slots[slotId];
        if (!ctx.view || ctx.view.webContents.isDestroyed()) continue;
        if (changingConnections.has(slotId) || ctx.runningState.running || ctx.runningState.stopping || ctx.guardPausedByStop) continue;
        await pollSingleSlotState(slotId).catch(() => {});
        if (!config || !config.autoGuardEnabled) break;
        if (changingConnections.has(slotId) || ctx.runningState.running || ctx.runningState.stopping || ctx.guardPausedByStop) continue;
        const eng = ctx.engine;
        if (!eng || !eng.connected || !eng.place || !eng.place.inGame || !eng.player) continue;

        const tasksToRun = [];
        if (config.autoGuardExpedition && eng.badges && eng.badges.receivableExpedition) {
          tasksToRun.push('expedition');
        }
        if (
          config.autoGuardDailyAp &&
          eng.player.maxAp > 0 &&
          eng.player.ap >= Math.floor(eng.player.maxAp * 0.8) &&
          eng.badges &&
          eng.badges.dailyAreasRemain > 0
        ) {
          tasksToRun.push('dailyTraining');
        }

        const stopSeqBefore = ctx.stopSeq || 0;
        if (tasksToRun.length > 0) {
          const taskNames = tasksToRun.map((k) => TASK_META[k] || k).join('、');
          addLog('info', `⏰ 定时托管守护触发：自动执行 ${taskNames}`, slotId);
          const taskFlowOpts = tasksToRun.includes('dailyTraining')
            ? { autoGuardOverrides: { dailyUseApPotion: false, allowSkipTickets: false } }
            : {};
          await executeTaskFlow(slotId, tasksToRun, taskFlowOpts);
          if (
            (ctx.stopSeq || 0) !== stopSeqBefore ||
            ctx.guardPausedByStop ||
            !config ||
            !config.autoGuardEnabled
          ) {
            continue;
          }
          sendDesktopNotice('定时托管完成', `已自动完成：${taskNames}`, slotId);
        }

        if (
          config &&
          config.autoGuardEnabled &&
          config.autoGuardRaidRp &&
          !changingConnections.has(slotId) &&
          !ctx.guardPausedByStop &&
          (ctx.stopSeq || 0) === stopSeqBefore &&
          !ctx.runningState.running &&
          !ctx.runningState.stopping &&
          (ctx.engine.player?.bp || 0) >= 4
        ) {
          addLog('info', '⏰ 定时托管守护触发：RP 接近上限，自动参与轻量救援（最多 3 场，不喝药）', slotId);
          await executeRaidFarmFlow(slotId, false, {
            autoGuardOverrides: {
              raidMaxBattles: 3,
              raidUseApPotion: false,
              raidUseBpPotion: false,
              raidMode: 'rescue',
              raidRelayMode: 'off',
              raidMaxDurationMin: 20,
            },
          });
        }
      } catch (slotErr) {
        addLog('warn', `定时托管执行异常：${(slotErr && slotErr.message) || slotErr}`, slotId);
      }
    }
  } finally {
    autoGuardTickInFlight = false;
  }
}

function setupAppMenu() {
  const activeView = () => slots[normalizeSlotId(config?.activeSlot)]?.view || null;
  const template = [
    {
      label: APP_DISPLAY_NAME,
      submenu: [
        { role: 'about', label: `关于${APP_DISPLAY_NAME}` },
        { type: 'separator' },
        {
          label: '切换双开同屏模式',
          accelerator: 'CmdOrCtrl+D',
          click: () => toggleDualScreenMode(),
        },
        {
          label: '重新加载当前操控画面',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            const target = normalizeSlotId();
            const busyReason = getSlotBusyBlockReason(target, '刷新游戏画面');
            if (busyReason) {
              addLog('warn', busyReason, target);
              return;
            }
            const v = slots[target] && slots[target].view;
            if (v && !v.webContents.isDestroyed()) v.webContents.reload();
          },
        },
        { type: 'separator' },
        { role: 'hide', label: '隐藏' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '全部显示' },
        { type: 'separator' },
        { role: 'quit', label: `退出${APP_DISPLAY_NAME}` },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: IS_HARDENED
        ? [{ role: 'togglefullscreen', label: '切换全屏' }]
        : [
            {
              label: '账号 1 游戏开发者工具',
              accelerator: 'Alt+CmdOrCtrl+I',
              click: () => slots[1].view && slots[1].view.webContents.openDevTools({ mode: 'detach' }),
            },
            {
              label: '账号 2 游戏开发者工具',
              click: () => slots[2].view && slots[2].view.webContents.openDevTools({ mode: 'detach' }),
            },
            {
              label: '控制面板开发者工具',
              click: () => mainWindow && mainWindow.webContents.openDevTools({ mode: 'detach' }),
            },
            { type: 'separator' },
            { role: 'togglefullscreen', label: '切换全屏' },
          ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { role: 'close', label: '关闭窗口' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function setSlotCountMode(nextCount) {
  const target = [1, 2, 3, 4].includes(Number(nextCount)) ? Number(nextCount) : 1;
  slots[2].hiddenInMulti = false;
  slots[3].hiddenInMulti = false;
  slots[4].hiddenInMulti = false;
  config.slotCount = target;
  config.dualMode = target >= 2;
  if (config.activeSlot > target) {
    config.activeSlot = target;
  }

  if (target === 1) {
    config.activeSlot = 1;
    saveConfig();
    layoutGameViews();
    addLog('info', '已切回单画面视图（已启动的其他账号保持后台待命，可随时切回；如需释放内存可在多开栏点 × 关闭）');
    pushState();
    return target;
  }

  // Expand window width smoothly to fit 2 / 3 / 4 side-by-side 9:16 canvases + 416px sidebar
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFullScreen()) {
    const [curW, curH] = mainWindow.getSize();
    const display = screen.getDisplayMatching(mainWindow.getBounds());
    const maxW = (display && display.workAreaSize && display.workAreaSize.width) || 1512;
    const maxH = (display && display.workAreaSize && display.workAreaSize.height) || 920;
    const desiredW = target === 4 ? 1920 : target === 3 ? 1680 : 1340;
    const targetW = Math.min(maxW, Math.max(curW, desiredW));
    const targetH = Math.min(maxH, Math.max(curH, 830));
    if (targetW > curW || targetH > curH) {
      mainWindow.setSize(targetW, targetH, true);
    }
  }

  saveConfig();
  for (let sid = 2; sid <= target; sid++) {
    await ensureSlotViewCreated(sid);
  }
  layoutGameViews();
  await pollEngineState();
  const modeMsg =
    target === 4
      ? '已切换至「四开同屏」模式（账号 1 / 2 / 3 / 4 独立 Cookie 会话隔离）'
      : target === 3
        ? '已切换至「三开同屏」模式（账号 1 / 2 / 3 独立 Cookie 会话隔离）'
        : '已切换至「双开同屏」模式';
  addLog('info', modeMsg);
  return target;
}

async function toggleDualScreenMode() {
  const visible = getVisibleSlots();
  const next = visible.length === 1 ? 2 : visible.length === 2 ? 3 : visible.length === 3 ? 4 : 1;
  return setSlotCountMode(next);
}

function applyWindowTheme(theme) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const isLight = theme !== 'dark';
  try {
    mainWindow.setBackgroundColor(isLight ? '#ffffff' : '#0b0f18');
  } catch {}
  if (logWindow && !logWindow.isDestroyed()) {
    try {
      logWindow.setBackgroundColor(isLight ? '#f4f6fa' : '#0a0f18');
    } catch {}
  }
  if (partyStatusWindow && !partyStatusWindow.isDestroyed()) {
    try {
      partyStatusWindow.setBackgroundColor(isLight ? '#f4f6fa' : '#0a0f18');
    } catch {}
  }
  if (process.platform === 'win32' && typeof mainWindow.setTitleBarOverlay === 'function') {
    try {
      mainWindow.setTitleBarOverlay({
        color: isLight ? '#ffffff' : '#0d121d',
        symbolColor: isLight ? '#182234' : '#cbd5e1',
        height: TOPBAR_HEIGHT,
      });
    } catch {}
  }
}

// Window geometry belongs to this computer, not to a slot or an exported profile.
function mainWindowStatePath() {
  return path.join(app.getPath('userData'), 'main-window.json');
}

function readMainWindowState() {
  try {
    const { x, y, width, height, maximized } = JSON.parse(fs.readFileSync(mainWindowStatePath(), 'utf8'));
    if (![x, y, width, height].every(n => Number.isInteger(n) && Math.abs(n) <= 100000) ||
        width <= 0 || height <= 0) return null;
    const bounds = clampBoundsToWorkArea({ x, y, width, height });
    return { bounds, maximized: maximized === true };
  } catch {
    return null;
  }
}

function saveMainWindowState(win) {
  try {
    const mini = config.miniMode && normalWindowBounds;
    const bounds = mini || win.getNormalBounds();
    const maximized = mini ? maximizedBeforeMini : !win.isFullScreen() && win.isMaximized();
    const file = mainWindowStatePath();
    const temp = file + '.tmp-' + process.pid;
    fs.writeFileSync(temp, JSON.stringify({ ...bounds, maximized }), { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch (err) {
    console.warn('[window] 保存主窗口位置失败', err.message);
  }
}

function hardenAppWindowNavigation(win) {
  if (!win || !win.webContents) return;
  if (typeof win.webContents.on === 'function') {
    win.webContents.on('will-navigate', (event) => {
      event.preventDefault();
    });
  }
  if (typeof win.webContents.setWindowOpenHandler === 'function') {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  }
}

async function createMainWindow() {
  config = loadConfig();
  setupAppMenu();

  const isMac = process.platform === 'darwin';
  const isLight = config.theme !== 'dark';
  const runtimeInfo = getRuntimeInfo();
  const localIconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  const bundledIconPath = path.join(runtimeInfo.bundledAppDir, 'assets', 'icon.png');
  const iconPath = fs.existsSync(localIconPath) ? localIconPath : bundledIconPath;
  const initSlotCount = getSlotCount();
  const savedWindow = readMainWindowState();
  const winOpts = {
    width: initSlotCount >= 4 ? 1760 : initSlotCount === 3 ? 1680 : initSlotCount === 2 ? 1360 : 1280,
    height: 830,
    ...savedWindow?.bounds,
    minWidth: Math.min(980, savedWindow?.bounds.width ?? 980),
    minHeight: Math.min(680, savedWindow?.bounds.height ?? 680),
    backgroundColor: isLight ? '#ffffff' : '#0b0f18',
    title: APP_DISPLAY_NAME,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      devTools: !IS_HARDENED,
    },
  };

  if (fs.existsSync(iconPath)) {
    winOpts.icon = iconPath;
  }

  if (isMac) {
    winOpts.titleBarStyle = 'hiddenInset';
    winOpts.trafficLightPosition = { x: 15, y: 16 };
  } else {
    winOpts.titleBarStyle = 'hidden';
    winOpts.autoHideMenuBar = true;
    winOpts.titleBarOverlay = {
      color: isLight ? '#ffffff' : '#0d121d',
      symbolColor: isLight ? '#182234' : '#cbd5e1',
      height: TOPBAR_HEIGHT,
    };
  }

  mainWindow = new BrowserWindow(winOpts);
  hardenAppWindowNavigation(mainWindow);
  mainWindow.on('close', function (e) {
    saveMainWindowState(this);
    const blockReason = getActiveRunOrSettlementBlockReason();
    if (blockReason && !process.env.CS_HELPER_FORCE_QUIT && dialog && typeof dialog.showMessageBoxSync === 'function') {
      const choice = dialog.showMessageBoxSync(this, {
        type: 'warning',
        title: '确认退出神绊双服助手',
        message: '当前仍有自动化任务或结算尚未完成',
        detail: `${blockReason}\n\n强行关闭可能导致战斗结算未确认或消耗记账中断，确定要退出吗？`,
        buttons: ['继续等待（取消关闭）', '强制停止并退出'],
        defaultId: 0,
        cancelId: 0,
      });
      if (choice !== 1) {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        return;
      }
    }
  });
  if (savedWindow?.maximized) mainWindow.maximize();

  if (IS_HARDENED) {
    mainWindow.webContents.on('context-menu', (event) => {
      event.preventDefault();
    });
  }

  if (!isMac) {
    mainWindow.setMenuBarVisibility(false);
  }

  mainWindow.on('resize', layoutGameViews);
  mainWindow.on('maximize', layoutGameViews);
  mainWindow.on('unmaximize', layoutGameViews);
  mainWindow.on('closed', () => {
    if (pollTimer) clearInterval(pollTimer);
    if (blockerId !== null) {
      try { powerSaveBlocker.stop(blockerId); } catch {}
      blockerId = null;
    }
    mainWindow = null;
    for (const sid of ALL_SLOTS) {
      slots[sid].view = null;
    }
  });

  if (!updater) {
    updater = createUpdater({
      getNetworkSession: () => getAnonymousProxySession(getSlotRegion(1)),
      canSafelyRestart: () => {
        const reason = getActiveRunOrSettlementBlockReason();
        return reason ? { ok: false, reason } : { ok: true };
      },
      onStateChange: () => pushState(),
      onLog: (level, text) => addLog(level, text),
    });
  }

  if (!assetCache) {
    assetCache = createAssetCacheManager({
      location: config.assetCacheDirectory,
      saveLocation(directory) {
        const previous = config.assetCacheDirectory;
        config.assetCacheDirectory = directory;
        if (saveConfig()) return true;
        config.assetCacheDirectory = previous;
        return false;
      },
      isEnabled: () => config.assetCacheEnabled !== false,
      onStateChange: () => pushState(),
      onLog: (level, text) => addLog(level, text),
    });
  }

  await mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  markRuntimeHealthy();
  if (runtimeInfo.prebootUpdatedFrom) {
    addLog('success', `🚀 启动前已自动完成热更新（v${runtimeInfo.prebootUpdatedFrom} → v${runtimeInfo.version}，免重启直接生效）`);
  }
  if (runtimeInfo.fallbackReason) {
    addLog('warn', runtimeInfo.fallbackReason);
  }
  if (configStartupNotices.length > 0) {
    for (const notice of configStartupNotices) {
      addLog('warn', notice);
    }
    configStartupNotices = [];
  }
  await ensureSlotViewCreated(1);
  for (let sid = 2; sid <= getSlotCount(); sid++) {
    if (!slots[sid].hiddenInMulti) {
      await ensureSlotViewCreated(sid);
    }
  }
  layoutGameViews();

  setTimeout(() => {
    if (updater && mainWindow && !mainWindow.isDestroyed()) {
      updater.checkForUpdates({ silent: true }).catch(() => {});
    }
  }, 5000);

  pollTimer = setInterval(() => {
    pollEngineState().catch(() => {});
  }, 1600);
  rescheduleAutoGuard();
}

// IPC Handlers
ipcMain.handle('helper:get-state', () => buildPublicState());

ipcMain.handle('helper:update-config', (_event, patch) => {
  if (!patch || typeof patch !== 'object') return buildPublicState();
  const targetSlot = normalizeSlotId(patch.slotId ?? config.activeSlot);
  if (patch.expectedAccountKey && !checkExpectedAccountMatch(targetSlot, patch.expectedAccountKey).ok) {
    return buildPublicState();
  }
  const profile = getSlotProfile(targetSlot);

  if (patch.tasks) profile.tasks = { ...profile.tasks, ...sanitizeSlotTasks(patch.tasks) };
  if (patch.options) {
    profile.options = { ...profile.options, ...sanitizeSlotOptions(patch.options) };
  }
  if ('muted' in patch) {
    profile.muted = Boolean(patch.muted);
    const v = slots[targetSlot].view;
    if (v && !v.webContents.isDestroyed()) v.webContents.setAudioMuted(profile.muted);
  }
  if ('cnApiAllowLocalHttp' in patch) {
    config.cnApiAllowLocalHttp = Boolean(patch.cnApiAllowLocalHttp);
  }
  const prevApiOrigin = normalizeApiOrigin(config.cnApiKeyOrigin || config.cnApiBaseUrl);
  const nextBaseUrl = 'cnApiBaseUrl' in patch ? String(patch.cnApiBaseUrl || '').trim() : String(config.cnApiBaseUrl || '').trim();
  const nextEpCheck = validateCnApiEndpoint(nextBaseUrl, config.cnApiAllowLocalHttp === true);
  const incomingKey = typeof patch.cnApiKey === 'string' ? patch.cnApiKey.trim() : '';
  const originChanged = Boolean('cnApiBaseUrl' in patch && nextEpCheck.origin !== prevApiOrigin);

  if (patch.clearCnApiKey === true) {
    config.cnApiKey = '';
    config.cnApiKeyOrigin = '';
  } else if (incomingKey) {
    if (!nextEpCheck.ok) {
      addLog('warn', `拒绝保存翻译 API 密钥：${nextEpCheck.error}`, targetSlot);
      config.cnApiKey = '';
      config.cnApiKeyOrigin = '';
    } else {
      config.cnApiKey = incomingKey;
      config.cnApiKeyOrigin = nextEpCheck.origin;
      if (!isSystemSafeStorageAvailable()) {
        addLog('warn', '系统安全存储不可用：翻译 API 密钥仅在本次运行会话内存中生效，重启后需重新输入', targetSlot);
      }
    }
  } else if (originChanged || ('cnApiBaseUrl' in patch && !nextEpCheck.ok)) {
    if (config.cnApiKey) {
      addLog('warn', '翻译 API 服务来源已变更，已自动清除旧 API 密钥（防止误发往新地址），请为新地址重新输入密钥', targetSlot);
    }
    config.cnApiKey = '';
    config.cnApiKeyOrigin = '';
  } else if (config.cnApiKey && (!nextEpCheck.ok || normalizeApiOrigin(config.cnApiKeyOrigin || '') !== nextEpCheck.origin)) {
    config.cnApiKey = '';
    config.cnApiKeyOrigin = '';
  }
  if ('proxyMode' in patch) config.proxyMode = normalizeProxyMode(patch.proxyMode);
  for (const k of ['proxyRules', 'assetCacheEnabled', 'pureCanvas', 'twAutoEnterGame', 'activeTab', 'theme', 'cnPatchEnabled', 'cnProvider', 'cnApiBaseUrl', 'cnApiModel', 'humanizedDelay', 'desktopNotifyEnabled', 'autoGuardEnabled', 'autoGuardIntervalMin', 'autoGuardExpedition', 'autoGuardDailyAp', 'autoGuardRaidRp']) {
    if (k in patch) config[k] = k === 'assetCacheEnabled' ? Boolean(patch[k]) : patch[k];
  }
  if (typeof patch.raidReconnect === 'boolean') {
    config.raidReconnect = patch.raidReconnect;
    if (!patch.raidReconnect) {
      for (const id of ALL_SLOTS) {
        if (slots[id].reconnecting) stopSlotRunInternal(id, '自动重连已关闭');
      }
    }
  }
  if ('autoGuardEnabled' in patch || 'autoGuardIntervalMin' in patch) {
    rescheduleAutoGuard();
  }
  if ('cnPatchEnabled' in patch || 'cnProvider' in patch || 'cnApiBaseUrl' in patch || 'cnApiKey' in patch || 'cnApiModel' in patch) {
    i18nConfigRevision++;
    for (const sid of ALL_SLOTS) {
      void syncI18nToSlot(sid, true);
    }
  }
  if ('theme' in patch) {
    applyWindowTheme(config.theme);
  }
  saveConfig();
  pushState();
  return buildPublicState();
});

ipcMain.handle('helper:toggle-dual-mode', async () => {
  return toggleDualScreenMode();
});

ipcMain.handle('helper:set-slot-count', async (_event, count) => {
  return setSlotCountMode(count);
});

ipcMain.handle('helper:select-slot', (_event, slotId) => {
  const visible = getVisibleSlots();
  const n = Number(slotId) || 1;
  const target = visible.includes(n) ? n : (visible.includes(config.activeSlot) ? config.activeSlot : (visible[0] || 1));
  config.activeSlot = target;
  saveConfig();
  pushState();
  return buildPublicState();
});

ipcMain.handle('helper:set-slot-edition', async (_event, slotId, editionId) => {
  return switchSlotEdition(slotId, editionId);
});

ipcMain.handle('helper:close-slot2', () => {
  const res = destroySlotView(2);
  if (res && res.blocked) return res;
  addLog('info', '已关闭账号 2 游戏进程并释放内存（登录 Cookie 仍安全保留在独立分区中）');
  return buildPublicState();
});

ipcMain.handle('helper:close-slot', (_event, slotId) => {
  const sid = Number(slotId);
  if (ALL_SLOTS.includes(sid) && sid !== 1) {
    const res = destroySlotView(sid);
    if (res && res.blocked) return res;
    addLog('info', `已关闭账号 ${sid} 游戏进程并释放内存（登录 Cookie 仍安全保留在独立分区中）`);
  }
  return buildPublicState();
});

ipcMain.handle('helper:apply-proxy', async (_event, proxyConfig) => {
  const affectedSlots = [];
  let entryChanged = false;
  let jpProxyChanged = false;
  let twProxyChanged = false;
  if (proxyConfig && typeof proxyConfig === 'object') {
    const prevJp = config.proxyJp || {};
    const prevTw = config.proxyTw || {};
    let willChangeJp = false;
    let willChangeTw = false;
    let willChangeEntry = false;
    if (proxyConfig.proxyJp && typeof proxyConfig.proxyJp === 'object') {
      const nextMode = normalizeProxyMode(proxyConfig.proxyJp.mode || prevJp.mode);
      const nextRules = typeof proxyConfig.proxyJp.rules === 'string' ? proxyConfig.proxyJp.rules.trim() : (prevJp.rules || '');
      if (prevJp.mode !== nextMode || (prevJp.rules || '') !== nextRules) willChangeJp = true;
    }
    if (proxyConfig.proxyTw && typeof proxyConfig.proxyTw === 'object') {
      const nextMode = normalizeProxyMode(proxyConfig.proxyTw.mode || prevTw.mode);
      const nextRules = typeof proxyConfig.proxyTw.rules === 'string' ? proxyConfig.proxyTw.rules.trim() : (prevTw.rules || '');
      if (prevTw.mode !== nextMode || (prevTw.rules || '') !== nextRules) willChangeTw = true;
    }
    if (proxyConfig.proxyMode && normalizeProxyMode(proxyConfig.proxyMode) !== config.proxyMode) {
      willChangeJp = true;
      willChangeTw = true;
    }
    if (typeof proxyConfig.proxyRules === 'string' && proxyConfig.proxyRules.trim() !== (config.proxyRules || '')) {
      willChangeJp = true;
      willChangeTw = true;
    }
    if (typeof proxyConfig.twEntryUrl === 'string') {
      const trimmed = proxyConfig.twEntryUrl.trim();
      const normalized = trimmed ? normalizeEntryUrl(trimmed) : DEFAULT_ENTRY_URL;
      if (!DMM_HOST_RE.test(normalized) && (config.twEntryUrl || DEFAULT_ENTRY_URL) !== normalized) {
        willChangeEntry = true;
      }
    }
    const affectedBusy = [];
    for (const sid of ALL_SLOTS) {
      const rs = slots[sid] && slots[sid].runningState;
      const rg = getSlotRegion(sid);
      const affected = (rg === 'jp' && willChangeJp) || (rg === 'tw' && (willChangeTw || willChangeEntry));
      if (!affected) continue;
      affectedSlots.push(sid);
      if (changingConnections.has(sid)) affectedBusy.push('账号 ' + sid + ' 正在切换连接');
      if (rs?.running || rs?.stopping) affectedBusy.push(`账号 ${sid}（${rs.stopping ? '等待结算停止' : (rs.currentTask || rs.mode || '任务执行中')}）`);
    }
    if (affectedBusy.length > 0) {
      const msg = `已暂缓应用代理或入口变更：受影响的 ${affectedBusy.join('、')} 尚未完成，请等待停止结算后再应用`;
      addLog('warn', msg);
      return { ok: false, blocked: true, error: msg, state: buildPublicState() };
    }
    if (proxyConfig.proxyJp && typeof proxyConfig.proxyJp === 'object') {
      const prevJp = config.proxyJp || {};
      const nextJp = {
        mode: normalizeProxyMode(proxyConfig.proxyJp.mode || prevJp.mode),
        rules: typeof proxyConfig.proxyJp.rules === 'string' ? proxyConfig.proxyJp.rules.trim() : (prevJp.rules || ''),
      };
      if (prevJp.mode !== nextJp.mode || (prevJp.rules || '') !== nextJp.rules) jpProxyChanged = true;
      config.proxyJp = nextJp;
    }
    if (proxyConfig.proxyTw && typeof proxyConfig.proxyTw === 'object') {
      const prevTw = config.proxyTw || {};
      const nextTw = {
        mode: normalizeProxyMode(proxyConfig.proxyTw.mode || prevTw.mode),
        rules: typeof proxyConfig.proxyTw.rules === 'string' ? proxyConfig.proxyTw.rules.trim() : (prevTw.rules || ''),
      };
      if (prevTw.mode !== nextTw.mode || (prevTw.rules || '') !== nextTw.rules) twProxyChanged = true;
      config.proxyTw = nextTw;
    }
    // Backwards compatibility if flat proxyMode/proxyRules passed
    if (proxyConfig.proxyMode && normalizeProxyMode(proxyConfig.proxyMode) !== config.proxyMode) {
      config.proxyMode = normalizeProxyMode(proxyConfig.proxyMode);
      jpProxyChanged = true;
      twProxyChanged = true;
    }
    if (typeof proxyConfig.proxyRules === 'string' && proxyConfig.proxyRules.trim() !== (config.proxyRules || '')) {
      config.proxyRules = proxyConfig.proxyRules.trim();
      jpProxyChanged = true;
      twProxyChanged = true;
    }
    if (typeof proxyConfig.twEntryUrl === 'string') {
      const trimmed = proxyConfig.twEntryUrl.trim();
      const normalized = trimmed ? normalizeEntryUrl(trimmed) : DEFAULT_ENTRY_URL;
      if (!DMM_HOST_RE.test(normalized) && (config.twEntryUrl || DEFAULT_ENTRY_URL) !== normalized) {
        config.twEntryUrl = normalized;
        entryChanged = true;
        // If user picked a built-in TW preset mirror in settings, sync TW slots' edition so getGameEntryUrl reflects it
        const matchedPresetEd =
          normalized === EDITIONS.tw_cloud.entryUrl
            ? 'tw_cloud'
            : normalized === EDITIONS.tw_com.entryUrl
              ? 'tw_com'
              : null;
        if (matchedPresetEd) {
          for (const sid of ALL_SLOTS) {
            if (getSlotRegion(sid) === 'tw') {
              getSlotProfile(sid).edition = matchedPresetEd;
            }
          }
        }
      }
    }
    saveConfig();
  }
  return withConnectionChange(affectedSlots, async () => {
    await applyProxyToAllActiveSessions(true, affectedSlots);
    if (entryChanged) {
      addLog('success', `已更新台服镜像地址为 ${config.twEntryUrl}`);
    }
    for (const slotId of ALL_SLOTS) {
      const v = slots[slotId].view;
      if (v && !v.webContents.isDestroyed()) {
        const region = getSlotRegion(slotId);
        if (entryChanged && region === 'tw') {
          slots[slotId].detectedGameFrameUrl = '';
          slots[slotId].i18nFrameRef = null;
          v.webContents.loadURL(getGameEntryUrl(slotId));
        } else if ((region === 'tw' && twProxyChanged) || (region === 'jp' && jpProxyChanged)) {
          v.webContents.reload();
        }
      }
    }
    pushState();
    return buildPublicState();
  });

});

ipcMain.handle('helper:test-mirrors', async () => {
  const targets = EROLABS_PRESET_LIST.map((p) => ({ ...p }));
  const currentUrl = getTwConfiguredEntryUrl();
  if (!targets.some((t) => t.url === currentUrl) && !DMM_HOST_RE.test(currentUrl)) {
    targets.push({ key: 'custom', label: `当前自定义 (${new URL(currentUrl).hostname})`, url: currentUrl });
  }
  const results = await Promise.all(
    targets.map(async (item) => {
      const r = await probeMirrorUrl(item.url, 6000);
      return { ...item, ...r };
    })
  );
  const reachable = results.filter((r) => r.ok && Number.isFinite(r.latencyMs)).sort((a, b) => a.latencyMs - b.latencyMs);
  const fastest = reachable[0] || null;
  const summary = results
    .map((r) => `${r.key}: ${r.ok ? `${r.latencyMs}ms` : (r.error || '超时')}`)
    .join(' · ');
  addLog('info', `🌐 EROLABS 镜像测速完成：${summary}${fastest ? `（推荐：${fastest.label}）` : ''}`);
  return { ok: true, results, fastest };
});

ipcMain.handle('helper:export-config', async () => {
  try {
    const payload = sanitizeConfigForExport();
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow || undefined, {
      title: '导出神绊双服助手配置备份（已脱敏）',
      defaultPath: `神绊双服助手-配置备份-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON 配置文件', extensions: ['json'] }],
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
    addLog('success', `💾 已导出脱敏配置备份至：${path.basename(filePath)}`);
    return { ok: true, filePath };
  } catch (err) {
    const msg = `导出配置失败：${err.message || err}`;
    addLog('error', msg);
    return { ok: false, error: msg };
  }
});

function sanitizeImportedProxyRules(rawRules) {
  const s = String(rawRules || '').trim();
  if (!s) return { ok: true, rules: '', hadUnsafe: false };
  if (/[\r\n\0"'`<>\\]/.test(s)) return { ok: false, rules: '', hadUnsafe: true };
  const parts = s.split(/[;\s,]+/).filter(Boolean);
  if (!parts.length) return { ok: true, rules: '', hadUnsafe: false };
  const clean = [];
  let hadUnsafe = false;
  for (const part of parts) {
    let prefix = '';
    let target = part;
    const eqIdx = part.indexOf('=');
    if (eqIdx > 0 && !part.slice(0, eqIdx).includes('://')) {
      const scheme = part.slice(0, eqIdx).toLowerCase();
      if (!['http', 'https', 'socks', 'socks4', 'socks5'].includes(scheme)) {
        return { ok: false, rules: '', hadUnsafe: true };
      }
      prefix = `${scheme}=`;
      target = part.slice(eqIdx + 1);
    }
    if (/^direct:\/\/$/i.test(target)) {
      clean.push(`${prefix}direct://`);
      continue;
    }
    const hasProto = target.includes('://');
    let u;
    try {
      u = new URL(hasProto ? target : `http://${target}`);
    } catch {
      return { ok: false, rules: '', hadUnsafe: true };
    }
    if (hasProto && !['http:', 'https:', 'socks:', 'socks4:', 'socks5:'].includes(u.protocol)) {
      return { ok: false, rules: '', hadUnsafe: true };
    }
    if (!u.hostname || !isLocalLoopbackHost(u.hostname)) {
      return { ok: false, rules: '', hadUnsafe: true };
    }
    if (u.username || u.password || u.pathname !== '/' || u.search || u.hash) {
      hadUnsafe = true;
    }
    const hostPort = u.port ? `${u.hostname}:${u.port}` : u.hostname;
    clean.push(hasProto ? `${prefix}${u.protocol}//${hostPort}` : `${prefix}${hostPort}`);
  }
  return { ok: clean.length > 0, rules: clean.join(';'), hadUnsafe };
}

ipcMain.handle('helper:import-config', async () => {
  const prevConfig = JSON.parse(JSON.stringify(config));
  let committed = false;
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow || undefined, {
      title: '导入神绊双服助手配置备份',
      properties: ['openFile'],
      filters: [{ name: 'JSON 配置文件', extensions: ['json'] }],
    });
    if (canceled || !filePaths || !filePaths.length) return { ok: false, canceled: true };
    const raw = fs.readFileSync(filePaths[0], 'utf8');
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      (parsed.schema !== 'cravesaga-tw-helper-config' && parsed.schema !== 'cravesaga-dual-helper-config') ||
      !parsed.settings ||
      typeof parsed.settings !== 'object' ||
      Array.isArray(parsed.settings)
    ) {
      throw new Error('不是有效的神绊双服助手配置备份文件');
    }
    if (parsed.profiles !== undefined && (!parsed.profiles || typeof parsed.profiles !== 'object' || Array.isArray(parsed.profiles))) {
      throw new Error('配置备份中的 profiles 结构异常，已保留原配置');
    }
    const prevEditions = Object.fromEntries(ALL_SLOTS.map((sid) => [sid, getSlotEdition(sid)]));
    const prevTwEntryUrl = getTwConfiguredEntryUrl();
    const isLegacyTwBackup = parsed.schema === 'cravesaga-tw-helper-config';
    const nextConfig = JSON.parse(JSON.stringify(config));
    if (!nextConfig.slot2) nextConfig.slot2 = { edition: 'jp_r18', muted: true, tasks: { ...JP_DEFAULT_TASKS }, options: { ...DEFAULT_OPTIONS } };
    if (!nextConfig.slot3) nextConfig.slot3 = { edition: 'tw_com', muted: true, tasks: { ...TW_DEFAULT_TASKS }, options: { ...DEFAULT_OPTIONS } };
    if (!nextConfig.slot4) nextConfig.slot4 = { edition: 'jp_r18', muted: true, tasks: { ...JP_DEFAULT_TASKS }, options: { ...DEFAULT_OPTIONS } };

    const s = parsed.settings || {};
    const validProxyModes = ['auto', 'system', 'custom', 'direct'];
    const validEditionTokens = new Set(['jp_r18', 'jp_all', 'tw_com', 'tw_cloud', 'r18', 'jp', 'all', 'tw', 'com', 'cloud']);
    const safeBool = (k) => { if (typeof s[k] === 'boolean') nextConfig[k] = s[k]; };
    safeBool('assetCacheEnabled');
    safeBool('pureCanvas');
    safeBool('twAutoEnterGame');
    safeBool('powerSaverMode');
    safeBool('humanizedDelay');
    safeBool('desktopNotifyEnabled');
    // For account safety, never auto-enable unattended guard when importing a config backup
    nextConfig.autoGuardEnabled = false;
    safeBool('autoGuardExpedition');
    safeBool('autoGuardDailyAp');
    safeBool('autoGuardRaidRp');
    if (s.theme === 'light' || s.theme === 'dark') nextConfig.theme = s.theme;
    if (s.slotCount !== undefined) {
      if (![1, 2, 3, 4].includes(Number(s.slotCount))) {
        throw new Error('配置备份中的多开窗口数量无效，已保留原配置');
      }
      nextConfig.slotCount = Number(s.slotCount);
      nextConfig.dualMode = nextConfig.slotCount >= 2;
      if (nextConfig.activeSlot > nextConfig.slotCount) nextConfig.activeSlot = nextConfig.slotCount;
    }
    if (typeof s.twEntryUrl === 'string' && s.twEntryUrl.trim()) {
      const normalizedTw = normalizeEntryUrl(s.twEntryUrl);
      let twHost = '';
      try { twHost = new URL(normalizedTw).hostname.toLowerCase(); } catch {}
      if (
        !DMM_HOST_RE.test(normalizedTw) &&
        isAllowedGameNavigationUrl(normalizedTw, { allowConfiguredCustom: false }) &&
        twHost &&
        !ALLOWED_NAVIGATION_EXTRA_HOST_RE.test(twHost)
      ) {
        nextConfig.twEntryUrl = normalizedTw;
      } else {
        nextConfig.twEntryUrl = DEFAULT_ENTRY_URL;
        addLog('warn', `已拦截配置备份中非白名单的台服入口地址：${sanitizeUrlForShare(s.twEntryUrl)}`);
      }
    }
    const applySanitizedImportedProxy = (rawMode, rawRules, fallbackMode, fallbackRules, label) => {
      const mode = normalizeProxyMode(validProxyModes.includes(rawMode) ? rawMode : fallbackMode);
      const checked = sanitizeImportedProxyRules(typeof rawRules === 'string' ? rawRules : fallbackRules);
      if (checked.hadUnsafe) {
        addLog('warn', `配置备份中的${label}包含不安全或非本机代理覆盖，已自动净化处理`);
      }
      if (mode === 'custom' && (!checked.ok || !checked.rules)) {
        return { mode: 'system', rules: '' };
      }
      return { mode, rules: checked.ok ? checked.rules : '' };
    };
    if (validProxyModes.includes(s.proxyMode) || typeof s.proxyRules === 'string') {
      const flatProxy = applySanitizedImportedProxy(
        validProxyModes.includes(s.proxyMode) ? s.proxyMode : nextConfig.proxyMode,
        typeof s.proxyRules === 'string' ? s.proxyRules : nextConfig.proxyRules,
        nextConfig.proxyMode,
        nextConfig.proxyRules,
        '全局代理规则'
      );
      nextConfig.proxyMode = flatProxy.mode;
      nextConfig.proxyRules = flatProxy.rules;
    }
    if (s.proxyJp && typeof s.proxyJp === 'object' && !Array.isArray(s.proxyJp)) {
      nextConfig.proxyJp = applySanitizedImportedProxy(
        s.proxyJp.mode,
        s.proxyJp.rules,
        nextConfig.proxyJp?.mode,
        nextConfig.proxyJp?.rules || '',
        '日服代理规则'
      );
    }
    if (s.proxyTw && typeof s.proxyTw === 'object' && !Array.isArray(s.proxyTw)) {
      nextConfig.proxyTw = applySanitizedImportedProxy(
        s.proxyTw.mode,
        s.proxyTw.rules,
        nextConfig.proxyTw?.mode,
        nextConfig.proxyTw?.rules || '',
        '台服代理规则'
      );
    }
    if (Number.isFinite(Number(s.rawPageZoom))) {
      nextConfig.rawPageZoom = Math.max(0.5, Math.min(1.5, Number(s.rawPageZoom)));
    }
    if (Number.isFinite(Number(s.autoGuardIntervalMin))) {
      nextConfig.autoGuardIntervalMin = Math.max(15, Math.min(360, Number(s.autoGuardIntervalMin)));
    }
    if (s.deckPresets !== undefined) {
      if (!Array.isArray(s.deckPresets)) {
        throw new Error('配置备份中的编队预设格式异常，已保留原配置');
      }
      nextConfig.deckPresets = s.deckPresets
        .filter((p) => p && typeof p === 'object' && !Array.isArray(p))
        .slice(0, 60);
    }
    const profiles = parsed.profiles || {};
    const skippedCrossRegionSlots = [];
    for (const sid of ALL_SLOTS) {
      const src = profiles[sid] !== undefined ? profiles[sid] : profiles[String(sid)];
      if (src === undefined) continue;
      if (!src || typeof src !== 'object' || Array.isArray(src)) {
        throw new Error(`配置备份中账号 ${sid} 的结构异常，已保留原配置`);
      }
      const dst = sid === 1 ? nextConfig : nextConfig[`slot${sid}`];
      const hasExplicitEdition = typeof src.edition === 'string' && src.edition.trim().length > 0;
      if (hasExplicitEdition) {
        const rawEd = src.edition.trim().toLowerCase();
        if (!validEditionTokens.has(rawEd)) {
          throw new Error(`配置备份中账号 ${sid} 的区服标识无效（${src.edition}），已保留原配置`);
        }
        dst.edition = normalizeEditionId(rawEd);
      } else if (isLegacyTwBackup && getRegionGroup(prevEditions[sid]) !== 'tw') {
        // Legacy single-server TW backup without explicit edition must never overwrite a JP account's config
        skippedCrossRegionSlots.push(sid);
        continue;
      }
      if (src.tasks !== undefined) {
        if (!src.tasks || typeof src.tasks !== 'object' || Array.isArray(src.tasks)) {
          throw new Error(`配置备份中账号 ${sid} 的任务配置异常，已保留原配置`);
        }
        dst.tasks = { ...dst.tasks, ...sanitizeSlotTasks(src.tasks) };
      }
      if (src.options !== undefined) {
        if (!src.options || typeof src.options !== 'object' || Array.isArray(src.options)) {
          throw new Error(`配置备份中账号 ${sid} 的参数配置异常，已保留原配置`);
        }
        dst.options = { ...dst.options, ...sanitizeSlotOptions(src.options) };
      }
      if (typeof src.muted === 'boolean') dst.muted = src.muted;
    }

    const busy = ALL_SLOTS.map(id => getSlotBusyBlockReason(id, '导入配置')).find(Boolean);
    if (busy) return { ok: false, blocked: true, error: busy };
    return await withConnectionChange(ALL_SLOTS, async () => {
      const activeBusy = ALL_SLOTS.map((id) => {
        const rs = slots[id] && slots[id].runningState;
        if (rs && (rs.running || rs.stopping)) {
          return `已拦截导入配置：账号 ${id} ${rs.stopping ? '正在等待在途结算停止' : `正在执行 ${rs.currentTask || rs.mode || '任务'}`}，请先停止并等待结算完成`;
        }
        return '';
      }).find(Boolean);
      if (activeBusy) return { ok: false, blocked: true, error: activeBusy };

      // Atomic commit: only replace active config after full validation and disk persistence succeed
      config = nextConfig;
      if (!saveConfig()) {
        config = prevConfig;
        throw new Error('保存导入配置到磁盘失败，已回滚并保留原配置');
      }
      committed = true;

      if (skippedCrossRegionSlots.length > 0) {
        addLog('warn', `⚠️ 旧版台服备份已跳过日服槽位（账号 ${skippedCrossRegionSlots.join('、')}），避免跨区服混用配置`);
      }
      applyWindowTheme(config.theme);
      rescheduleAutoGuard();
      for (const sid of ALL_SLOTS) {
        if (sid >= 2) slots[sid].hiddenInMulti = false;
      }

      // Sync active proxy, audio, and open game views with imported config
      await applyProxyToAllActiveSessions(true);
      let needRestart = false;
      const targetCount = getSlotCount();
      const twUrlChanged = prevTwEntryUrl !== getTwConfiguredEntryUrl();
      for (const sid of ALL_SLOTS) {
        const ctx = slots[sid];
        const nextEd = getSlotEdition(sid);
        const prevEd = prevEditions[sid];
        const regionChanged = getRegionGroup(prevEd) !== getRegionGroup(nextEd);
        const editionChanged = prevEd !== nextEd;
        const shouldExist = sid <= targetCount;

        if (regionChanged || editionChanged) {
          resetSlotModuleCaches(sid);
        }

        if (ctx.view && !ctx.view.webContents.isDestroyed()) {
          if (typeof ctx.view.webContents.setAudioMuted === 'function') {
            ctx.view.webContents.setAudioMuted(isSlotMuted(sid));
          }
          if (regionChanged) {
            if (ctx.runningState.running) ctx.runningState.stopping = true;
            try {
              if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(ctx.view);
              ctx.view.webContents.close();
            } catch {}
            ctx.view = null;
            ctx.detectedGameFrameUrl = '';
            ctx.detectedGameFrameOrigin = '';
            ctx.i18nFrameRef = null;
            ctx.engine = makeEmptySnapshot(`正在切换至 ${getEditionMeta(nextEd).label}…`);
          } else if (editionChanged || (getRegionGroup(nextEd) === 'tw' && twUrlChanged)) {
            ctx.detectedGameFrameUrl = '';
            ctx.i18nFrameRef = null;
            ctx.view.webContents.loadURL(getGameEntryUrl(sid));
          }
        }

        if (shouldExist && (!ctx.view || ctx.view.webContents.isDestroyed())) {
          try {
            await ensureSlotViewCreated(sid);
          } catch {
            needRestart = true;
          }
        }
      }
      layoutGameViews();
      pushState();
      addLog(
        'success',
        needRestart
          ? `📥 已导入配置备份：${path.basename(filePaths[0])}（区服或多开窗口数量已变更，请重启应用以完成窗口同步）`
          : `📥 已成功导入配置备份并同步窗口：${path.basename(filePaths[0])}`
      );
      return { ok: true, state: buildPublicState() };
    });
  } catch (err) {
    if (!committed) {
      config = prevConfig;
    }
    const msg = `导入配置失败：${err.message || err}`;
    addLog('error', msg);
    return { ok: false, error: msg };
  }
});

ipcMain.handle('helper:export-diagnostics', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  let probe = null;
  let probeNote = '游戏未进入主页，未包含 Cocos 模块探针';
  try {
    const frame = await findGameClientFrameAsync(target);
    if (frame) {
      await ensureEngineBridgeInjected(frame);
      probe = await frame.executeJavaScript('window.__CS_HELPER__.runDiagnosticsProbe()', true);
      probeNote = `已包含台服兼容探针（支持 ${probe.supportedCount} 项 / 未实装 ${probe.unsupportedCount} 项）`;
    }
  } catch (err) {
    probeNote = `探针读取失败：${err.message || err}`;
  }
  const bundle = {
    schema: 'cravesaga-dual-helper-diagnostics',
    exportedAt: new Date().toISOString(),
    appVersion: (getRuntimeInfo && getRuntimeInfo().version) || '1.0.0',
    platform: `${process.platform}-${process.arch}`,
    electron: process.versions.electron,
    network: {
      twEntryUrl: sanitizeUrlForShare(getTwConfiguredEntryUrl()),
      twAutoEnterGame: config.twAutoEnterGame !== false,
      proxyMode: normalizeProxyMode(config.proxyMode),
      proxyJp: config.proxyJp
        ? { mode: normalizeProxyMode(config.proxyJp.mode), rules: sanitizeProxyRulesForShare(config.proxyJp.rules || '') }
        : null,
      proxyTw: config.proxyTw
        ? { mode: normalizeProxyMode(config.proxyTw.mode), rules: sanitizeProxyRulesForShare(config.proxyTw.rules || '') }
        : null,
      slotCount: getSlotCount(),
      assetCacheEnabled: config.assetCacheEnabled !== false,
    },
    probeNote,
    probe,
    recentLogs: (logs || []).slice(-120).map((entry) => ({
      ...entry,
      text: sanitizeLogText(entry && entry.text),
    })),
  };
  const jsonText = JSON.stringify(bundle, null, 2);
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow || undefined, {
      title: '保存脱敏诊断报告',
      defaultPath: `神绊双服助手-诊断报告-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON 诊断报告', extensions: ['json'] }],
    });
    if (!canceled && filePath) {
      fs.writeFileSync(filePath, jsonText, 'utf8');
      try {
        clipboard.writeText(jsonText);
      } catch {}
      addLog('success', `🩺 脱敏诊断报告已保存至 ${path.basename(filePath)} 并同步复制到剪贴板（${probeNote}）`, target);
      return { ok: true, filePath, probeNote };
    }
    return { ok: false, canceled: true };
  } catch (err) {
    const msg = `导出诊断报告失败：${err.message || err}`;
    addLog('error', msg, target);
    return { ok: false, error: msg };
  }
});

ipcMain.handle('helper:run-diagnostics', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const frame = await findGameClientFrameAsync(target);
  if (!frame) {
    const msg = '未检测到 Cocos 游戏引擎帧：请先在左侧登录 EROLABS 并点击「開始遊戲」进入游戏后再运行探针。';
    addLog('warn', msg, target);
    return { ok: false, error: msg };
  }
  try {
    await ensureEngineBridgeInjected(frame);
    const report = await frame.executeJavaScript('window.__CS_HELPER__.runDiagnosticsProbe()', true);
    const jsonText = JSON.stringify(report, null, 2);
    try {
      clipboard.writeText(jsonText);
    } catch {}
    const unsupNames = (report.unsupported || []).map((x) => x.key).join(', ') || '无';
    addLog(
      'success',
      `🔍 台服兼容探针完成：已支持 ${report.supportedCount} 项，暂未实装 ${report.unsupportedCount} 项（${unsupNames}）；完整报告已自动复制到剪贴板！`,
      target
    );
    return { ok: true, report };
  } catch (err) {
    const msg = `兼容探针执行失败：${err.message || err}`;
    addLog('error', msg, target);
    return { ok: false, error: msg };
  }
});

async function withConnectionChange(ids, change) {
  for (const id of ids) changingConnections.add(id);
  try {
    return await change();
  } finally {
    for (const id of ids) changingConnections.delete(id);
  }
}

function getSlotBusyBlockReason(slotId, actionLabel = '刷新画面') {
  if (changingConnections.has(slotId)) return '正在切换连接，请稍后再试';
  const rs = slots[slotId] && slots[slotId].runningState;
  if (rs && (rs.running || rs.stopping)) {
    return `已拦截${actionLabel}：账号 ${slotId} ${rs.stopping ? '正在等待在途结算停止' : `正在执行 ${rs.currentTask || rs.mode || '任务'}`}，请先停止并等待结算完成`;
  }
  return '';
}

ipcMain.handle('helper:reload-game', async (_event, slotId, bypassCache = false) => {
  const target = normalizeSlotId(slotId);
  const ctx = slots[target];
  if (ctx.lastManualReload && ctx.lastManualReload.view === ctx.view &&
      ctx.lastManualReload.bypass === !!bypassCache && Date.now() - ctx.lastManualReload.at < 2500) return true;
  const busyReason = getSlotBusyBlockReason(target, '刷新游戏窗口');
  if (busyReason) {
    addLog('warn', busyReason, target);
    return { ok: false, blocked: true, error: busyReason };
  }
  const v = slots[target].view;
  if (v && !v.webContents.isDestroyed()) {
    return withConnectionChange([target], async () => {
      const rg = getSlotRegion(target);
      if (getRegionProxyConfig(rg).mode === 'auto') {
        await applyProxyToSingleSession(gameSession(getSlotPartition(target)), rg, false);
      }
      if (slots[target].view !== v || v.webContents.isDestroyed()) return false;
      ctx.lastManualReload = {view:v, bypass:!!bypassCache, at:Date.now()};
      ctx.weaponScan = null;
      beginSlotModuleQuery(target, 'weaponQuestOverview');
      ctx.weaponQuestOverview = null;
      ctx.weaponScanError = '游戏窗口已刷新，请回到主页后刷新武器列表';
      addLog('info', '正在刷新游戏窗口…', target);
      slots[target].bypassAssetsUntil = bypassCache ? Date.now() + 300000 : 0;
      if (bypassCache) {
        addLog('info', '当前账号将在 5 分钟内绕过资源缓存，普通刷新可提前恢复', target);
        v.webContents.reloadIgnoringCache();
      } else v.webContents.reload();
      return true;
    });
  }
  return !v && bypassCache ? {ok:false,error:'游戏窗口尚未打开'} : true;
});

ipcMain.handle('helper:go-dmm-entry', (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const busy = getSlotBusyBlockReason(target, '切换游戏页面');
  if (busy) return { ok: false, blocked: true, error: busy };
  const v = slots[target].view;
  if (v && !v.webContents.isDestroyed()) {
    addLog('info', `正在打开《神绊的导师》${getEditionLabel(target)}入口…`, target);
    v.webContents.loadURL(getGameEntryUrl(target));
  }
  return true;
});

ipcMain.handle('helper:go-dmm-login', (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const busy = getSlotBusyBlockReason(target, '切换游戏页面');
  if (busy) return { ok: false, blocked: true, error: busy };
  const v = slots[target].view;
  if (v && !v.webContents.isDestroyed()) {
    addLog('info', `正在打开 ${getEditionLabel(target)} 登录页…`, target);
    v.webContents.loadURL(getGameLoginUrl(target));
  }
  return true;
});

ipcMain.handle('helper:logout-relogin', async (_event, slotId, edition) => {
  const target = normalizeSlotId(slotId);
  if (edition && (target !== normalizeSlotId() || edition !== getSlotEdition(target) || !getVisibleSlots().includes(target))) {
    return { ok: false, error: '账号或区服已变更，请重新确认退出' };
  }
  const ctx = slots[target];
  const busy = getSlotBusyBlockReason(target, '退出登录');
  if (busy) return { ok: false, blocked: true, error: busy };
  return withConnectionChange([target], async () => {
    try {
      const slotSession = gameSession(getSlotPartition(target));
      await slotSession.clearStorageData({
        storages: ['cookies', 'localstorage', 'sessionstorage', 'indexdb', 'cachestorage'],
      });
      await slotSession.clearAuthCache().catch(() => {});
      ctx.engine = makeEmptySnapshot(`账号 ${target} 已退出登录，请在左侧重新登录账号`);
      resetSlotModuleCaches(target);
      ctx.i18nFrameRef = null;
      if (ctx.view && !ctx.view.webContents.isDestroyed()) {
        ctx.view.webContents.loadURL(getGameLoginUrl(target));
      }
      addLog('warn', `已清除账号 ${target} 当前区服的独立登录态（不影响其他账号或另一区服），已跳转至 ${getEditionLabel(target)} 登录页`, target);
      pushState();
      return { ok: true };
    } catch (err) {
      addLog('error', `退出账号 ${target} 登录失败：${err.message || err}`, target);
      return { ok: false, error: err.message || String(err) };
    }
  });
});

ipcMain.handle('helper:toggle-mute', (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const nextMuted = !isSlotMuted(target);
  setSlotMuted(target, nextMuted);
  saveConfig();
  const v = slots[target].view;
  if (v && !v.webContents.isDestroyed()) {
    v.webContents.setAudioMuted(nextMuted);
  }
  pushState();
  return nextMuted;
});

ipcMain.handle('helper:toggle-pure-canvas', async () => {
  config.pureCanvas = !config.pureCanvas;
  saveConfig();
  for (const sid of ALL_SLOTS) {
    if (slots[sid].view) {
      applyRawPageZoom(sid);
      await applyPureCanvasFormatting(sid);
    }
  }
  addLog(
    'info',
    config.pureCanvas
      ? '已开启纯净画布模式（自动隐藏 DMM 顶栏与底部海报并自适应缩放）'
      : `已切换回原始 DMM 网页视图（当前缩放 ${Math.round(clampRawZoom(config.rawPageZoom) * 100)}%，可在顶栏调整大小）`
  );
  pushState();
  return config.pureCanvas;
});

ipcMain.handle('helper:set-raw-zoom', (_event, zoom) => {
  config.rawPageZoom = clampRawZoom(zoom);
  saveConfig();
  for (const sid of ALL_SLOTS) {
    applyRawPageZoom(sid);
  }
  pushState();
  return config.rawPageZoom;
});

ipcMain.handle('helper:toggle-power-saver', async () => {
  config.powerSaverMode = !config.powerSaverMode;
  saveConfig();
  for (const sid of ALL_SLOTS) {
    if (slots[sid].view && !slots[sid].view.webContents.isDestroyed()) {
      await applyPowerSaverToSlot(sid, true);
      if (config.powerSaverMode) {
        trySoftReclaimSlotMemory(sid);
      }
    }
  }
  addLog(
    'info',
    config.powerSaverMode
      ? '⚡ 已开启挂机省电降帧模式（游戏画布限制为 15fps，大幅降低多开 CPU/GPU 占用与发热）'
      : '已关闭省电降帧模式，恢复 60fps 流畅帧率'
  );
  pushState();
  return config.powerSaverMode;
});

ipcMain.handle('helper:get-party-status', async (_event, payload, slotId) => {
  const target = normalizeSlotId(slotId || (config && config.activeSlot) || 1);
  const deckId = Number(payload && payload.deckId) || 0;
  try {
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.getPartyStatus(${JSON.stringify({ deckId })})`
    );
    return res || { ok: false, error: '未读取到队伍属性' };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('helper:scan-repeat-stages', async (_event, slotId) => {
  const target = normalizeSlotId(slotId || (config && config.activeSlot) || 1);
  try {
    return await execInEngine(target, 'window.__CS_HELPER__.getRepeatableQuestStages()');
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err), stages: [] };
  }
});

ipcMain.handle('helper:scan-favorite-stages', async (_event, slotId) => {
  const target = normalizeSlotId(slotId || (config && config.activeSlot) || 1);
  try {
    return await execInEngine(target, 'window.__CS_HELPER__.getFavoriteQuestStages()');
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err), stages: [] };
  }
});

ipcMain.handle('helper:skip-favorite-stages', async (_event, payload = {}, slotId) => {
  const target = normalizeSlotId(slotId || (config && config.activeSlot) || 1);
  const expectedAccountKey = typeof payload?.expectedAccountKey === 'string' ? payload.expectedAccountKey.trim() : '';
  if (expectedAccountKey) {
    const idCheck = checkExpectedAccountMatch(target, expectedAccountKey);
    if (!idCheck.ok) {
      addLog('warn', idCheck.error, target);
      return idCheck;
    }
  }
  const busy = getSlotBusyBlockReason(target, '扫荡收藏副本');
  if (busy) {
    addLog('warn', busy, target);
    return { ok: false, blocked: true, error: busy };
  }
  const opts = getSlotProfile(target).options || {};
  const scope = payload && payload.scope === 'all' ? 'all' : 'selected';
  const stageId = Number(payload && payload.stageId) || Number(opts.repeatStageId) || 0;
  const source = String((payload && payload.source) || opts.repeatStageSource || '');
  const maxCount = Math.max(1, Math.min(50, Math.floor(Number((payload && payload.maxCount) || opts.pushMaxStages || 10))));
  const deckId = opts.pushDeckStrategy === 'fixed' ? (Number(opts.pushDeckId) || 0) : 0;
  const budget = createDailyAwareRunBudget(target, opts, 'push');
  const ticketCap = budget.dailyExhausted?.skipTickets ? 0 : budget.caps.skipTickets;
  if (budget.dailyExhausted?.skipTickets) {
    const msg = budget.ledgerError || '今日扫荡券消耗已触及红线上限，已阻止收藏扫荡';
    addLog('warn', msg, target);
    return { ok: false, error: msg };
  }
  let runToken;
  try {
    runToken = beginSlotRun(target, 'favoriteSkip', scope === 'all' ? '正在一键扫荡全部可扫荡收藏副本…' : '正在扫荡当前选中的收藏副本…');
  } catch (lockErr) {
    const msg = (lockErr && lockErr.message) || String(lockErr);
    addLog('warn', msg, target);
    return { ok: false, busy: true, error: msg };
  }
  const gemSnap = getSlotGemSnapshot(target);
  let favPendingOp = '';
  try {
    const liveKey = expectedAccountKey || (slots[target].engine?.player?.accountFingerprint ? `${getSlotRegion(target)}:${slots[target].engine.player.accountFingerprint}` : '');
    if (budget.dailyCaps?.skipTickets > 0 || budget.hasAnyDailyCap) {
      const pre = budget.beginProtectedStep('收藏副本扫荡');
      if (!pre.ok) {
        addLog('error', `🛑 收藏副本扫荡已中止：${pre.error}`, target);
        return { ok: false, error: pre.error };
      }
      favPendingOp = pre.opId || '';
    }
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.skipFavoriteQuests(${JSON.stringify({
        scope,
        stageId,
        source,
        maxCount,
        deckId,
        apReserve: Math.max(0, Math.floor(Number(opts.apReserve) || 0)),
        runMaxSkipTickets: ticketCap,
        skipTicketBudgetExhausted: Boolean(budget.dailyExhausted?.skipTickets),
        ...(liveKey ? { expectedAccountKey: liveKey } : {}),
      })})`
    );
    const keepUnconfirmed = Boolean(
      budget.hasAnyDailyCap &&
      res?.status === 'unconfirmed' &&
      res?.submittedUnknown !== false
    );
    const commitRes = budget.commitStep(
      { skipTickets: Number(res?.ticketsSpent) || 0 },
      {
        note: '收藏副本扫荡',
        keepPending: keepUnconfirmed,
        pendingReason: keepUnconfirmed ? ((res && res.summary) || '收藏副本扫荡回执未确认，已锁定每日配额待核对') : '',
      }
    );
    favPendingOp = '';
    await pollSingleSlotState(target);
    if (checkGemCircuitBreaker(target, gemSnap, '收藏副本扫荡')) {
      return { ...(res || {}), ok: false, error: '检测到神绊石异常下降，已紧急停止收藏副本扫荡' };
    }
    if (!commitRes || !commitRes.persisted) {
      const errMsg = budget.ledgerError || '每日账本保存失败，已停止后续扫荡，请核对扫荡券消耗记录';
      addLog('error', `🛑 ${errMsg}`, target);
      return { ...(res || {}), ok: false, ledgerError: true, error: errMsg, summary: errMsg };
    }
    if (res?.status === 'unconfirmed') {
      const reason = res.summary || '收藏副本扫荡回执未确认，请核对库存与次数后再继续';
      pauseSlotGuard(target, reason);
      recordSlotFault(target, reason, '收藏副本扫荡');
      addLog('warn', reason, target);
      return { ...(res || {}), ok: false, error: reason };
    }
    if (res && res.ok) {
      addLog(res.skippedTotal > 0 ? 'success' : 'info', res.summary || '收藏扫荡完成', target);
    } else {
      addLog('warn', (res && (res.summary || res.error)) || '收藏扫荡未执行', target);
    }
    return res || { ok: false, error: '未收到扫荡结果' };
  } catch (err) {
    const msg = (err && err.message) || String(err);
    const isTimeoutOrAborted =
      (typeof DispatchStoppedError === 'function' && err instanceof DispatchStoppedError) ||
      /超时|timeout|aborted|中断|未收到有效回执|结果未知|destroyed|disposed/i.test(msg);
    if (favPendingOp && budget.hasAnyDailyCap) {
      if (isTimeoutOrAborted) {
        budget.commitStep({}, {
          note: '收藏副本扫荡',
          keepPending: true,
          pendingReason: `收藏副本扫荡异常或超时（${msg}），已锁定每日配额待核对`,
        });
      } else {
        budget.finishProtectedStep(favPendingOp);
      }
      favPendingOp = '';
    }
    if (isTimeoutOrAborted) {
      pauseSlotGuard(target, '收藏副本扫荡异常或超时，请核对扫荡券库存后再继续');
    }
    await pollSingleSlotState(target).catch(() => {});
    checkGemCircuitBreaker(target, gemSnap, '收藏副本扫荡');
    checkFatalErrorAndPause(target, msg, '收藏副本扫荡');
    addLog('error', `收藏副本扫荡异常：${msg}`, target);
    return { ok: false, error: msg };
  } finally {
    await finishSlotRun(target, runToken);
    pushState();
  }
});

ipcMain.handle('helper:toggle-mute-all', () => {
  const visible = getVisibleSlots();
  let allMuted = true;
  for (const sid of visible) {
    if (!isSlotMuted(sid)) allMuted = false;
  }
  const nextMuted = !allMuted;
  for (const sid of visible) {
    setSlotMuted(sid, nextMuted);
    const v = slots[sid].view;
    if (v && !v.webContents.isDestroyed()) v.webContents.setAudioMuted(nextMuted);
  }
  saveConfig();
  addLog('info', nextMuted ? '🔇 已一键静音全部已开启账号' : '🔊 已一键恢复全部已开启账号声音');
  pushState();
  return nextMuted;
});

ipcMain.handle('helper:toggle-cn-patch', async () => {
  config.cnPatchEnabled = !config.cnPatchEnabled;
  saveConfig();
  i18nConfigRevision++;
  for (const sid of ALL_SLOTS) {
    await syncI18nToSlot(sid, true);
  }
  addLog(
    'info',
    config.cnPatchEnabled
      ? `已开启底层简体中文汉化（离线词典 ${Object.keys(EXACT_DICT).length} 条 + 本地缓存 ${Object.keys(translationCache).length} 条）`
      : '已关闭底层汉化，游戏画面已无损还原为原始日文'
  );
  pushState();
  return config.cnPatchEnabled;
});

ipcMain.handle('helper:clear-i18n-cache', async () => {
  translationCache = {};
  try {
    fs.writeFileSync(getTranslationCachePath(), '{}', 'utf8');
  } catch {}
  i18nConfigRevision++;
  for (const sid of ALL_SLOTS) {
    await syncI18nToSlot(sid, true);
  }
  addLog('info', '已清空本地在线翻译缓存（内置离线官译词典保留不变）');
  pushState();
  return true;
});

ipcMain.handle('helper:open-game-devtools', (_event, slotId) => {
  if (IS_HARDENED) return false;
  const target = normalizeSlotId(slotId);
  const v = slots[target].view;
  if (v && !v.webContents.isDestroyed()) {
    v.webContents.openDevTools({ mode: 'detach' });
  }
  return true;
});

ipcMain.handle('helper:teleport', async (_event, targetScene, slotId, navOpts) => {
  const target = normalizeSlotId(slotId);
  const busy = getSlotBusyBlockReason(target, '快捷跳转');
  if (busy) {
    addLog('warn', busy, target);
    return { ok: false, blocked: true, error: busy };
  }
  const cleanNavOpts =
    navOpts && typeof navOpts === 'object'
      ? {
          eventId: Number.isSafeInteger(Number(navOpts.eventId)) && Number(navOpts.eventId) > 0 ? Number(navOpts.eventId) : 0,
          eventHubOnly: Boolean(navOpts.eventHubOnly),
        }
      : {};
  return withSlotActionLock(target, 'teleport', '正在快捷跳转游戏页面…', async () => {
    try {
      await execInEngine(
        target,
        `window.__CS_HELPER__.navigateTo(${JSON.stringify(targetScene)}, ${JSON.stringify(cleanNavOpts)})`
      );
      await pollSingleSlotState(target);
      pushState();
      return { ok: true };
    } catch (err) {
      addLog('warn', err.message || String(err), target);
      return { ok: false, error: err.message || String(err) };
    }
  });
});

function checkExpectedAccountMatch(target, expectedAccountKey) {
  if (!expectedAccountKey || typeof expectedAccountKey !== 'string') return { ok: true };
  if (!getVisibleSlots().includes(target) || !slots[target]?.view || slots[target].view.webContents.isDestroyed()) {
    return { ok: false, error: `账号 ${target} 窗口已关闭或未激活，已取消执行以防串号` };
  }
  const fp = slots[target].engine?.player?.accountFingerprint || '';
  const currentKey = fp ? `${getSlotRegion(target)}:${fp}` : '';
  if (!currentKey || currentKey !== expectedAccountKey) {
    return { ok: false, error: `账号 ${target} 身份或区服已变更，请刷新后重新操作` };
  }
  return { ok: true };
}

ipcMain.handle('helper:run-daily-all', async (_event, slotId, expectedAccountKey) => {
  const target = normalizeSlotId(slotId);
  const idCheck = checkExpectedAccountMatch(target, expectedAccountKey);
  if (!idCheck.ok) {
    addLog('warn', idCheck.error, target);
    return idCheck;
  }
  if (slots[target].runningState.running) {
    const msg = `账号 ${target} 已有自动化任务正在执行中，请等待完成或先点击「停止」。`;
    addLog('warn', msg, target);
    return { ok: false, error: msg };
  }
  const profile = getSlotProfile(target);
  const enabledTasks = DAILY_SEQUENCE.filter((k) => Boolean(profile.tasks[k]));
  if (enabledTasks.length === 0) {
    addLog('warn', '请至少勾选一项要执行的日常任务', target);
    return { ok: false };
  }
  Promise.resolve(executeTaskFlow(target, enabledTasks)).catch((err) => {
    addLog('warn', (err && err.message) || String(err), target);
  });
  return { ok: true };
});

ipcMain.handle('helper:run-dual-daily-all', async () => {
  let started = 0;
  for (const slotId of getVisibleSlots()) {
    if (!slots[slotId].view) continue;
    if (slots[slotId].runningState.running) continue;
    const snap = slots[slotId].engine;
    if (!snap || !snap.connected) {
      addLog('warn', `账号 ${slotId} 尚未连接引擎，跳过并发日常`, slotId);
      continue;
    }
    const profile = getSlotProfile(slotId);
    const enabledTasks = DAILY_SEQUENCE.filter((k) => Boolean(profile.tasks[k]));
    if (enabledTasks.length > 0) {
      const staggerIndex = started;
      started++;
      const startDelayMs =
        staggerIndex > 0 && config && config.humanizedDelay !== false
          ? staggerIndex * 1500 + Math.floor(Math.random() * 1200)
          : 0;
      Promise.resolve(executeTaskFlow(slotId, enabledTasks, { startDelayMs })).catch((err) => {
        addLog('warn', (err && err.message) || String(err), slotId);
      });
    }
  }
  return { ok: started > 0, started };
});

function slotUsesPermanentRaidPotions(slotId, raidMode) {
  const o = getSlotProfile(slotId).options || {};
  const budget = createDailyAwareRunBudget(slotId, o, 'raid');
  const usesPermanentAp =
    (raidMode === 'host' || raidMode === 'both') &&
    o.raidUseApPotion !== false &&
    o.raidApLimitedOnly === false &&
    budget.effectiveCap('apPotions', Math.max(0, Math.floor(Number(o.raidMaxApPotions ?? 3) || 0))) > 0;
  const usesPermanentRp =
    raidMode !== 'host' &&
    o.raidUseBpPotion !== false &&
    o.raidBpLimitedOnly === false &&
    budget.effectiveCap('bpPotions', Math.max(0, Math.floor(Number(o.raidMaxBpPotions ?? 5) || 0))) > 0;
  return usesPermanentAp || usesPermanentRp;
}

ipcMain.handle('helper:run-raid-relay', async (_event, payload = {}) => {
  const hostSlotId = normalizeSlotId(payload.hostSlotId || config.activeSlot);
  const followerRelayMode = payload.followerRelayMode === 'only' ? 'only' : 'prefer';
  const hostRegion = getSlotRegion(hostSlotId);

  if (payload.expectedAccountKey) {
    const idCheck = checkExpectedAccountMatch(hostSlotId, payload.expectedAccountKey);
    if (!idCheck.ok) return idCheck;
  }
  if (!getVisibleSlots().includes(hostSlotId) || !slots[hostSlotId].view || slots[hostSlotId].view.webContents.isDestroyed() || !slots[hostSlotId].engine?.connected) {
    return { ok: false, error: `发车主号（账号 ${hostSlotId}）尚未连接游戏引擎` };
  }
  const hostBusy = getSlotBusyBlockReason(hostSlotId, 'RAID 联动发车');
  if (hostBusy) {
    return { ok: false, busy: true, error: hostBusy };
  }

  const hostFp = String(slots[hostSlotId].engine?.player?.accountFingerprint || '').trim();
  const peerSlots = getVisibleSlots().filter((sid) => {
    if (sid === hostSlotId || getSlotRegion(sid) !== hostRegion) return false;
    const peerCtx = slots[sid];
    if (!peerCtx?.view || peerCtx.view.webContents.isDestroyed() || !peerCtx.engine?.connected) return false;
    if (getSlotBusyBlockReason(sid, 'RAID 联动抢车')) return false;
    const peerFp = String(peerCtx.engine?.player?.accountFingerprint || '').trim();
    if (hostFp && peerFp && peerFp === hostFp) return false;
    return true;
  });
  if (peerSlots.length === 0) {
    return {
      ok: false,
      error: `当前没有空闲且已连接的同服（${hostRegion === 'jp' ? '日服' : '台服'}）副号可联动抢车，请先开启多开并切到同一区服。`,
    };
  }
  if (payload.peerAccountKeys && typeof payload.peerAccountKeys === 'object') {
    for (const fid of peerSlots) {
      const expectedPeerKey = payload.peerAccountKeys[fid] ?? payload.peerAccountKeys[String(fid)];
      if (expectedPeerKey) {
        const peerCheck = checkExpectedAccountMatch(fid, expectedPeerKey);
        if (!peerCheck.ok) return peerCheck;
      }
    }
  }
  if (payload.confirmed !== true) {
    const permanentRisk =
      slotUsesPermanentRaidPotions(hostSlotId, 'host') ||
      peerSlots.some((fid) => slotUsesPermanentRaidPotions(fid, 'rescue'));
    if (permanentRisk) {
      return {
        ok: false,
        needsConfirm: true,
        error: '联动账号中存在「允许消耗常驻体力/精力药水」配置，请确认后再启动联动',
      };
    }
  }

  addLog(
    'success',
    `🤝 启动多开 RAID 联动：号${hostSlotId} 自发开房 + 号${peerSlots.join('/')} ${followerRelayMode === 'only' ? '专蹲本机车' : '优先抢本机车'}`,
    hostSlotId
  );

  // Start host slot in 'host' mode with autoRescue enabled so followers see the room immediately
  const prevHostToken = slots[hostSlotId].runningState.runToken;
  const hostTask = executeRaidFarmFlow(hostSlotId, false, {
    raidRelayOverrides: {
      raidMode: 'host',
      raidAutoRescue: true,
      raidRelayMode: 'off',
    },
  });
  Promise.resolve(hostTask).catch((err) => {
    addLog('warn', (err && err.message) || String(err), hostSlotId);
  });
  const hostRunToken = slots[hostSlotId].runningState.runToken;
  if (hostRunToken === prevHostToken || !slots[hostSlotId].runningState.running) {
    return { ok: false, error: `发车主号（账号 ${hostSlotId}）未能成功启动联动发车` };
  }

  // Start同区服 followers slightly staggered to avoid simultaneous API burst
  const peerStopSeqs = Object.fromEntries(peerSlots.map((fid) => [fid, slots[fid].stopSeq || 0]));
  peerSlots.forEach((fid, idx) => {
    const delayMs = 1200 + idx * 800;
    setTimeout(() => {
      const hostRs = slots[hostSlotId]?.runningState;
      if (!hostRs || !hostRs.running || hostRs.stopping || hostRs.runToken !== hostRunToken) return;
      const peerCtx = slots[fid];
      const peerRs = peerCtx?.runningState;
      if (!peerCtx || !peerCtx.view || peerCtx.view.webContents.isDestroyed()) return;
      if (!getVisibleSlots().includes(fid)) return;
      if (changingConnections.has(fid)) return;
      if (peerRs.running || peerRs.stopping) return;
      if ((peerCtx.stopSeq || 0) !== peerStopSeqs[fid] || peerCtx.guardPausedByStop) return;
      if (!peerCtx.engine?.connected) return;
      if (getSlotRegion(fid) !== hostRegion) return;
      const curHostFp = String(slots[hostSlotId].engine?.player?.accountFingerprint || '').trim();
      const curPeerFp = String(peerCtx.engine?.player?.accountFingerprint || '').trim();
      if (curHostFp && curPeerFp && curHostFp === curPeerFp) return;
      Promise.resolve(
        executeRaidFarmFlow(fid, false, {
          raidRelayOverrides: {
            raidMode: 'rescue',
            raidRelayMode: followerRelayMode,
          },
        })
      ).catch((err) => {
        addLog('warn', (err && err.message) || String(err), fid);
      });
    }, delayMs);
  });

  return { ok: true, hostSlotId, followerSlots: peerSlots, followerRelayMode };
});

ipcMain.handle('helper:run-single-task', async (_event, taskKey, slotId, taskOptions, expectedAccountKey) => {
  const target = normalizeSlotId(slotId);
  if (!TASK_META[taskKey] && taskKey !== 'enter') {
    throw new Error('未知任务类型');
  }
  const idCheck = checkExpectedAccountMatch(target, expectedAccountKey);
  if (!idCheck.ok) {
    addLog('warn', idCheck.error, target);
    return idCheck;
  }
  if (slots[target].runningState.running) {
    const msg = `账号 ${target} 已有自动化任务正在执行中，请等待完成或先点击「停止」。`;
    addLog('warn', msg, target);
    return { ok: false, error: msg };
  }
  Promise.resolve(executeTaskFlow(target, [taskKey], { taskOptions })).catch((err) => {
    addLog('warn', (err && err.message) || String(err), target);
  });
  return { ok: true };
});

ipcMain.handle('helper:scan-stories', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const token = beginSlotModuleQuery(target, 'storyScan');
  try {
    const categories = getSlotProfile(target).options.miningCategories;
    const scan = await execInEngine(
      target,
      `window.__CS_HELPER__.scanUnreadStories(${JSON.stringify({ categories, sync: true })})`
    );
    if (!commitSlotModuleCache(token, scan)) {
      return { ok: false, stale: true };
    }
    addLog(
      'info',
      `剧情扫描完成：所选分类共有 ${scan.total} 篇已解锁未读剧情（预计可得 ${scan.estimatedGems} 神绊石）`,
      target
    );
    await pollSingleSlotState(target);
    pushState();
    return { ok: true, scan };
  } catch (err) {
    addLog('warn', `扫描未读剧情失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:run-story-mining', async (_event, slotId, expectedAccountKey) => {
  const target = normalizeSlotId(slotId);
  const idCheck = checkExpectedAccountMatch(target, expectedAccountKey);
  if (!idCheck.ok) {
    addLog('warn', idCheck.error, target);
    return idCheck;
  }
  if (slots[target].runningState.running) {
    return { ok: false, error: `账号 ${target} 已有自动化任务正在执行中` };
  }
  Promise.resolve(executeStoryMiningFlow(target)).catch((err) => addLog('warn', (err && err.message) || String(err), target));
  return { ok: true };
});

function launchFromPanel(kind) {
  return async (_event, slotId, origin, extra, expectedAccountKey) => {
    const target = normalizeSlotId(slotId);
    const idCheck = checkExpectedAccountMatch(target, expectedAccountKey);
    if (!idCheck.ok) { pushState(); return idCheck; }
    const events = origin === 'events';
    const plan = buildLaunchPlan(kind, target);
    if (!events && plan.repeat && plan.mode === 'repeat_stage' && !(Number(plan.repeat.stage) > 0)) {
      return { ok: false, error: '请先选择要连战的关卡' };
    }
    if (!events && kind === 'push' && plan.mode === 'weapon_repeat') {
      return { ok: false, error: '武器碎片连战请前往「专武 / 武器碎片」页勾选具体角色后启动（通用推图入口不自动选角）' };
    }
    if (target !== normalizeSlotId(config.activeSlot)) {
      pushState();
      return { ok: false, error: '当前操控账号已切换，已刷新状态，请重新确认' };
    }
    if (!events && plan.potions.some(p => !p.limited) && extra?.confirmed !== true) {
      pushState();
      return { ok: false, error: '当前配置允许消耗常驻药水，已同步最新设置，请重新点击确认' };
    }
    if (extra?.plan !== JSON.stringify(plan)) {
      pushState();
      return { ok: false, stalePlan: true, error: '任务配置已同步为最新状态，请再点一次启动' };
    }
    const rs = slots[target].runningState;
    if (rs.running || rs.stopping) {
      pushState();
      return { ok: false, error: `账号 ${target} 已有自动化任务正在执行中` };
    }
    let scope = null;
    if (events) {
      const event = slots[target].engine?.badges?.activeEvents?.find(e => Number(e.eventId) === extra.eventId);
      const settings = kind === 'raid' ? extra.eventRaid : extra.eventPush;
      const inRange = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
      if (!event || event.isScoreAttack || !inRange(extra.eventId, 1, Number.MAX_SAFE_INTEGER) ||
          !inRange(settings?.apReserve, 0, 9999)) {
        pushState();
        return { ok: false, error: '活动或 AP 预留无效，请刷新' };
      }
      scope = { eventId: extra.eventId, apReserve: settings.apReserve };
      if (kind === 'raid') {
        const { mode, levels, source, help, max } = settings;
        if (!event.isRaidEvent || !['host', 'both', 'rescue'].includes(mode) ||
            !['all', 'guild', 'friend'].includes(source) || typeof help !== 'boolean' ||
            !inRange(max, 1, 500) || !Array.isArray(levels) || !levels.length ||
            !levels.every(d => event.raidLevels?.some(row => row.value === d))) {
          return { ok: false, error: '请重新选择当前活动开放的 RAID 难度和参战设置' };
        }
        Object.assign(scope, { mode, levels: [...new Set(levels)], source, help, maxBattles: max });
      } else {
        const { strategy, deckId, maxStages, eventDailyBattle } = settings;
        if (!['counter', 'last', 'fixed'].includes(strategy) || !inRange(maxStages, 1, 100) ||
            (strategy === 'fixed' && !slots[target].engine.decks?.some(d => d.id === deckId && d.hasCharacters))) {
          return { ok: false, error: '请检查推图队伍和关数上限' };
        }
        Object.assign(scope, {
          strategy,
          deckId: strategy === 'fixed' ? deckId : 0,
          maxStages,
          ...(eventDailyBattle === true || extra?.eventDailyBattle === true ? { eventDailyBattle: true } : {}),
        });
      }
    }
    const execute = kind === 'raid' ? executeRaidFarmFlow : executeQuestPushFlow;
    // Both flows acquire the run token synchronously before their first await.
    const previous = rs.runToken;
    const task = execute(target, events, scope);
    if (rs.runToken === previous || !rs.running) {
      try { await task; } catch (err) { return { ok: false, error: err.message || String(err) }; }
      return { ok: false, error: '任务未能启动' };
    }
    task.catch(err => addLog('warn', err.message || String(err), target));
    return { ok: true };
  };
}

ipcMain.handle('helper:run-quest-push', launchFromPanel('push'));
ipcMain.handle('helper:run-raid-farm', launchFromPanel('raid'));

ipcMain.handle('helper:scan-ring', async (_event, unitType, slotId) => {
  const target = normalizeSlotId(slotId);
  const token = beginSlotModuleQuery(target, 'ringOverview');
  const effectiveUnitType =
    unitType === 'summon' || unitType === 'character'
      ? unitType
      : getSlotProfile(target).options.ringUnitType || 'character';
  try {
    const overview = await execInEngine(
      target,
      `window.__CS_HELPER__.getRingOverview(${JSON.stringify({ unitType: effectiveUnitType })})`
    );
    if (!commitSlotModuleCache(token, overview)) {
      return { ok: false, stale: true };
    }
    pushState();
    return { ok: true, overview };
  } catch (err) {
    addLog('warn', `读取洗练数据失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:run-ring-draw', async (_event, slotId, confirmed) => {
  const target = normalizeSlotId(slotId);
  const opts = getSlotProfile(target).options;
  const fingerprint = slots[target].engine?.player?.accountFingerprint;
  if (slotId !== target || !fingerprint || !confirmed?.bookKey || !Number.isSafeInteger(confirmed.bookCount) || confirmed.bookCount <= 0 ||
      target !== normalizeSlotId() || slots[target].runningState.running ||
      (opts.ringBookKey || '') !== confirmed.savedKey ||
      (opts.ringBookKey && opts.ringBookKey !== confirmed.bookKey) ||
      (opts.ringUnitType || 'character') !== confirmed.unitType ||
      (opts.ringBatchSize ?? 50) !== confirmed.batchSize ||
      (opts.ringMaxDraws ?? 100) !== confirmed.maxDraws || Boolean(opts.ringDrawAll) !== confirmed.drawAll ||
      !confirmed.accountKey || confirmed.accountKey !== `${getSlotRegion(target)}:${fingerprint}`) {
    return { ok: false, error: '洗练目标、库存或设置已变化，请刷新并重新确认' };
  }
  Promise.resolve(executeRingDrawFlow(target, confirmed)).catch((err) => {
    addLog('warn', (err && err.message) || String(err), target);
  });
  return { ok: true };
});

ipcMain.handle('helper:preview-equip-sale', async (_event, maxRarity, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    const fallbackRarity = getSlotProfile(target).options.equipSaleMaxRarity || 2;
    const effRarity = Math.min(3, Math.max(1, Number(maxRarity) || fallbackRarity));
    const preview = await execInEngine(
      target,
      `window.__CS_HELPER__.previewEquipSale(${JSON.stringify({ equipSaleMaxRarity: effRarity })})`
    );
    return { ok: true, preview };
  } catch (err) {
    const msg = err.message || String(err);
    addLog('error', `预览待售武器失败：${msg}`, target);
    return { ok: false, error: msg };
  }
});

ipcMain.handle('helper:install-ring-ability', async (_event, payload, slotId) => {
  const target = normalizeSlotId(slotId);
  const safePayload = payload && typeof payload === 'object' ? { ...payload } : {};
  const expectedAccountKey = typeof safePayload.expectedAccountKey === 'string' ? safePayload.expectedAccountKey.trim() : '';
  if (!expectedAccountKey) {
    const msg = '缺少目标账号校验标识，请刷新洗练面板后重新确认安装';
    addLog('warn', msg, target);
    return { ok: false, error: msg };
  }
  const preCheck = checkExpectedAccountMatch(target, expectedAccountKey);
  if (!preCheck.ok) {
    addLog('warn', preCheck.error, target);
    return preCheck;
  }
  return withSlotActionLock(target, 'ring', '正在安装洗练词条…', async () => {
    const gemSnap = getSlotGemSnapshot(target);
    try {
      const lockCheck = checkExpectedAccountMatch(target, expectedAccountKey);
      if (!lockCheck.ok) {
        addLog('warn', lockCheck.error, target);
        return lockCheck;
      }
      const res = await execInEngine(
        target,
        `window.__CS_HELPER__.installRingAbility(${JSON.stringify(safePayload)})`
      );
      await pollSingleSlotState(target);
      const gemTripped = checkGemCircuitBreaker(target, gemSnap, '安装洗练词条');
      const unitType = safePayload.unitType === 'summon' ? 'summon' : 'character';
      const token = beginSlotModuleQuery(target, 'ringOverview');
      const updated = await execInEngine(
        target,
        `window.__CS_HELPER__.getRingOverview(${JSON.stringify({ unitType })})`
      ).catch(() => null);
      if (updated) commitSlotModuleCache(token, updated);
      if (gemTripped) {
        return { ok: false, error: '检测到神绊石异常下降，已紧急停止安装词条', result: res };
      }
      const isUnconfirmed = res?.status === 'unconfirmed' || res?.status === 'overcharged' || Boolean(res?.overcharged);
      if (isUnconfirmed) {
        const reason = (res && res.summary) || '安装洗练词条回执未确认';
        pauseSlotGuard(target, reason);
        recordSlotFault(target, reason, '安装洗练词条');
      } else if (res?.status === 'failed') {
        recordSlotFault(target, (res && res.summary) || '安装洗练词条失败', '安装洗练词条');
      }
      const isFailureStatus = !res || ['unconfirmed', 'blocked', 'overcharged', 'failed', 'stopped'].includes(res.status) || Boolean(res.overcharged);
      addLog(
        res && res.status === 'done' ? 'success' : (isFailureStatus ? 'warn' : 'skip'),
        (res && res.summary) || (isFailureStatus ? '词条安装未完成' : '词条安装完成'),
        target
      );
      if (isFailureStatus) {
        return { ok: false, error: (res && res.summary) || '词条安装未完成', result: res };
      }
      return { ok: true, result: res };
    } catch (err) {
      const msg = err.message || String(err);
      await pollSingleSlotState(target).catch(() => {});
      checkGemCircuitBreaker(target, gemSnap, '安装洗练词条');
      checkFatalErrorAndPause(target, msg, '安装洗练词条');
      addLog('error', `安装洗练词条失败：${msg}`, target);
      return { ok: false, error: msg };
    }
  });
});

// ==================== Smart Deck Builder IPCs ====================
async function runDeckAction(slotId, label, engineExpr) {
  const target = normalizeSlotId(slotId);
  return withSlotActionLock(target, 'deck', `正在执行：${label}…`, async () => {
    try {
      const res = await execInEngine(target, engineExpr);
      if (res && res.summary) {
        addLog('success', res.summary, target);
      }
      const token = beginSlotModuleQuery(target, 'deckOverview');
      const updated = await execInEngine(target, 'window.__CS_HELPER__.getDeckOverview()').catch(() => null);
      if (updated) commitSlotModuleCache(token, updated);
      return { ok: true, result: res };
    } catch (err) {
      const msg = err.message || String(err);
      addLog('error', `${label}失败：${msg}`, target);
      return { ok: false, error: msg };
    }
  });
}

ipcMain.handle('helper:scan-decks', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const token = beginSlotModuleQuery(target, 'deckOverview');
  try {
    const overview = await execInEngine(target, 'window.__CS_HELPER__.getDeckOverview()');
    if (!commitSlotModuleCache(token, overview)) {
      return { ok: false, stale: true };
    }
    pushState();
    return { ok: true, overview };
  } catch (err) {
    addLog('warn', `读取编队数据失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
});

function isDeckWindowOpen(target) {
  const contents = slots[target]?.view?.webContents;
  return Boolean(contents && !contents.isDestroyed() && getVisibleSlots().includes(target));
}

// Never authorize a deck write using the last UI poll.
async function getSlotAccountIdentity(target) {
  const live = await execInEngine(
    target,
    '(window.__CS_HELPER__ && typeof window.__CS_HELPER__.getAccountIdentity === "function") ? window.__CS_HELPER__.getAccountIdentity() : null'
  ).catch(() => null);
  const fingerprint = live?.ready === true && typeof live.accountFingerprint === 'string'
    ? live.accountFingerprint.trim() : '';
  if (!fingerprint) {
    throw new Error(`无法确认账号 ${target} 的实时角色身份，已中止编队操作，请回游戏主页刷新后重试`);
  }
  return {
    playerName: typeof live.name === 'string' ? live.name.trim() : '',
    accountKey: `${getSlotRegion(target)}:${fingerprint}`,
  };
}

function validateExportedDeckPreset(exported) {
  if (!exported || typeof exported !== 'object' || Array.isArray(exported)) return false;
  if (typeof exported.name !== 'string') return false;
  if (!Array.isArray(exported.characters) || !Array.isArray(exported.summons)) return false;
  return true;
}

function persistDeckSnapshotsAtomically(newSnaps) {
  const prevSnapshots = Array.isArray(config.deckSnapshots) ? config.deckSnapshots : [];
  const nextSnapshots = [...newSnaps, ...prevSnapshots].slice(0, 30);
  config.deckSnapshots = nextSnapshots;
  const savedOk = saveConfig();
  if (!savedOk) {
    config.deckSnapshots = prevSnapshots;
    return false;
  }
  return true;
}

function checkDeckWindowContext(target, startIdentity) {
  const slot = slots[target];
  if (slot?.runningState.stopping) return { ok: false, error: '已停止，不再修改编队或消耗材料' };
  if (!isDeckWindowOpen(target) || slot.view !== startIdentity.view) {
    return { ok: false, error: `账号 ${target} 窗口已关闭或未激活，已中止编队操作` };
  }
  if (startIdentity.requireActiveSlotMatch && normalizeSlotId() !== target) {
    return { ok: false, error: `当前活动窗口已切换（原目标账号 ${target}），已中止编队操作` };
  }
  if ((slot.cacheEpoch || 0) !== startIdentity.cacheEpoch) {
    return { ok: false, error: `账号 ${target} 会话或区服已发生变化，已中止编队操作` };
  }
  if (getSlotEdition(target) !== startIdentity.edition || getSlotRegion(target) !== startIdentity.region) {
    return { ok: false, error: `账号 ${target} 区服已切换，已中止编队操作` };
  }
  return { ok: true };
}

async function verifySlotContextUnchanged(target, startIdentity) {
  const before = checkDeckWindowContext(target, startIdentity);
  if (!before.ok) return before;
  const nowIdentity = await getSlotAccountIdentity(target);
  const after = checkDeckWindowContext(target, startIdentity);
  if (!after.ok) return after;
  if (nowIdentity.accountKey !== startIdentity.accountKey) {
    return { ok: false, error: `账号 ${target} 当前登录角色已变更，已中止编队操作以防误覆盖` };
  }
  return { ok: true, identity: nowIdentity };
}

async function runGuardedDeckAction({
  slotId,
  expectedRegion = '',
  expectedAccountKey = '',
  deckIdsToBackup = [],
  needsBackup = true,
  resolveDeckIdsToBackup = null,
  snapshotReason = '覆盖前快照',
  label = '编队操作',
  beforeBackup = null,
  buildEngineExpr,
}) {
  // Resolve target slot ONCE at entry — never re-derive from activeSlot after async awaits!
  const hadExplicitSlot = slotId !== undefined && slotId !== null && slotId !== '';
  const target = normalizeSlotId(slotId);
  const requireActiveSlotMatch = !hadExplicitSlot || normalizeSlotId() === target;
  return withSlotActionLock(target, 'deck', `正在执行：${label}…`, async () => {
    let gemSnap = null;
    try {
      const slot = slots[target];
      if (!isDeckWindowOpen(target)) {
        const msg = `账号 ${target} 窗口未开启，已中止${label}`;
        addLog('warn', msg, target);
        return { ok: false, error: msg };
      }
      gemSnap = getSlotGemSnapshot(target);
      const startIdentity = {
        view: slot.view,
        region: getSlotRegion(target),
        edition: getSlotEdition(target),
        cacheEpoch: slot.cacheEpoch || 0,
        requireActiveSlotMatch,
        ...(await getSlotAccountIdentity(target)),
      };
      const initialCheck = checkDeckWindowContext(target, startIdentity);
      if (!initialCheck.ok) {
        addLog('warn', initialCheck.error, target);
        return initialCheck;
      }
      if (expectedRegion && expectedRegion !== startIdentity.region) {
        const msg = `目标区服已切换，已中止${label}`;
        addLog('warn', msg, target);
        return { ok: false, error: msg };
      }
      if (expectedAccountKey && expectedAccountKey !== startIdentity.accountKey) {
        const msg = `目标角色身份已变化，已中止${label}`;
        addLog('warn', msg, target);
        return { ok: false, error: msg };
      }

      if (typeof beforeBackup === 'function') {
        const pre = await beforeBackup(target, startIdentity);
        if (pre && pre.ok === false) {
          if (pre.error) addLog('warn', pre.error, target);
          return pre;
        }
      }

      let targetDeckIds = Array.isArray(deckIdsToBackup)
        ? deckIdsToBackup.map((n) => Number(n) || 0).filter((n) => n > 0)
        : [];
      if (typeof resolveDeckIdsToBackup === 'function') {
        targetDeckIds = await resolveDeckIdsToBackup(target, startIdentity);
      }
      if (needsBackup && targetDeckIds.length === 0) {
        const msg = `未指定有效的备份目标编队，已中止${label}`;
        addLog('error', msg, target);
        return { ok: false, error: msg };
      }

      // Export all target decks before modifying anything
      const newSnaps = [];
      for (const did of targetDeckIds) {
        const exported = await execInEngine(
          target,
          `window.__CS_HELPER__.exportDeckPreset(${JSON.stringify({ deckId: did })})`
        );
        if (!validateExportedDeckPreset(exported)) {
          const msg = `${snapshotReason}读取编队 #${did} 失败或数据不完整，已中止${label}以保护原编队`;
          addLog('error', msg, target);
          return { ok: false, error: msg };
        }
        const ctxCheck = await verifySlotContextUnchanged(target, startIdentity);
        if (!ctxCheck.ok) {
          addLog('warn', ctxCheck.error, target);
          return ctxCheck;
        }
        newSnaps.push({
          id: `snap-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          slotId: target,
          region: startIdentity.region,
          playerName: startIdentity.playerName,
          accountKey: startIdentity.accountKey,
          ownerUnknown: false,
          deckId: did,
          name: exported.name || `编队 #${did}`,
          reason: snapshotReason,
          characters: exported.characters,
          summons: exported.summons,
          savedAt: Date.now(),
        });
      }

      // Persist snapshots atomically; abort & roll back in-memory state if saveConfig() fails!
      const persisted = !needsBackup || persistDeckSnapshotsAtomically(newSnaps);
      if (!persisted) {
        const msg = `${snapshotReason}持久化保存失败，已中止${label}并保留原快照列表`;
        addLog('error', msg, target);
        return { ok: false, error: msg };
      }

      // Final session/identity verification immediately before executing mutation
      const finalCheck = await verifySlotContextUnchanged(target, startIdentity);
      if (!finalCheck.ok) {
        addLog('warn', finalCheck.error, target);
        return finalCheck;
      }

      const engineExpr = typeof buildEngineExpr === 'function' ? buildEngineExpr(target, startIdentity, newSnaps) : buildEngineExpr;
      const res = await execInEngine(target, engineExpr, () => {
        const check = checkDeckWindowContext(target, startIdentity);
        if (!check.ok) throw new Error(check.error);
      });
      await pollSingleSlotState(target);
      const gemTripped = checkGemCircuitBreaker(target, gemSnap, label);
      const token = beginSlotModuleQuery(target, 'deckOverview');
      const updated = await execInEngine(target, 'window.__CS_HELPER__.getDeckOverview()').catch(() => null);
      if (updated) commitSlotModuleCache(token, updated);
      if (gemTripped) {
        return {
          ok: false,
          error: `检测到神绊石异常下降，已紧急停止${label}`,
          result: res,
          snapshots: newSnaps,
        };
      }
      const isUnconfirmedOrOvercharged =
        res?.status === 'unconfirmed' || res?.status === 'overcharged' || Boolean(res?.overcharged);
      if (isUnconfirmedOrOvercharged) {
        const reason = res?.summary || `${label}回执未确认`;
        pauseSlotGuard(target, reason);
        recordSlotFault(target, reason, label);
      } else if (res?.status === 'failed') {
        recordSlotFault(target, res?.summary || `${label}失败`, label);
      }
      if (res?.status === 'stopped') {
        addLog('warn', res.summary, target);
        return { ok: false, stopped: true, error: res.summary, result: res, snapshots: newSnaps };
      }
      if (isUnconfirmedOrOvercharged || ['partial', 'blocked', 'failed'].includes(res?.status)) {
        addLog('warn', res.summary || `${label}未完全确认`, target);
        return {
          ok: false,
          unconfirmed: res?.status === 'unconfirmed',
          partial: res?.status === 'partial',
          error: res?.summary || `${label}部分失败或未确认`,
          result: res,
          snapshots: newSnaps,
        };
      }
      if (res && res.summary) {
        addLog('success', res.summary, target);
      }
      return { ok: true, result: res, snapshots: newSnaps };
    } catch (err) {
      const msg = err.message || String(err);
      await pollSingleSlotState(target).catch(() => {});
      checkGemCircuitBreaker(target, gemSnap, label);
      checkFatalErrorAndPause(target, msg, label);
      addLog('error', `${label}失败：${msg}`, target);
      return { ok: false, error: msg };
    }
  });
}

ipcMain.handle('helper:deck-auto-organize', async (_event, payload, slotId) => {
  const p = payload || {};
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    deckIdsToBackup: p.deckId ? [p.deckId] : [],
    snapshotReason: '智能配队前',
    label: '智能配队',
    buildEngineExpr: (_slot, identity) => `window.__CS_HELPER__.autoOrganizeDeck(${JSON.stringify({ ...p, expectedAccountKey: identity.accountKey })})`,
  });
});

ipcMain.handle('helper:deck-upgrade-preview', async (_event, payload, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    const p = payload || {};
    const preview = await execInEngine(
      target,
      `window.__CS_HELPER__.previewDeckUpgradeAndForge(${JSON.stringify(p)})`
    );
    return { ok: true, preview };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:deck-upgrade-forge', async (_event, payload, slotId) => {
  const p = payload || {};
  const label = p.autoOrganizeFirst ? '配队并一键升级洗练' : '一键升级与洗练编队';
  if (!p.expectedAccountKey || !p.expectedRegion) {
    return { ok: false, error: '无法确认养成目标账号，请回到主页刷新后再试' };
  }
  const res = await runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion,
    expectedAccountKey: p.expectedAccountKey,
    needsBackup: Boolean(p.autoOrganizeFirst),
    deckIdsToBackup: p.autoOrganizeFirst && p.deckId ? [p.deckId] : [],
    snapshotReason: '配队升级前',
    label,
    buildEngineExpr: (_slot, identity) => `window.__CS_HELPER__.upgradeAndForgeDeck(${JSON.stringify({ ...p, expectedAccountKey: identity.accountKey })})`,
  });
  if (res?.result?.stats) {
    const st = res.result.stats;
    const upg = (st.charsUpgraded || 0) + (st.summonsUpgraded || 0) + (st.equipsUpgraded || 0);
    if (upg > 0) recordDailyStat({ unitsUpgraded: upg });
    pushState();
  }
  return res;
});

ipcMain.handle('helper:deck-organize-equips', async (_event, payload, slotId) => {
  const p = payload || {};
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    deckIdsToBackup: p.deckId ? [p.deckId] : [],
    snapshotReason: '自动配装武器前',
    label: '自动配装武器',
    buildEngineExpr: (_slot, identity) => `window.__CS_HELPER__.organizeDeckEquipmentsOnly(${JSON.stringify({ ...p, expectedAccountKey: identity.accountKey })})`,
  });
});

ipcMain.handle('helper:deck-six-attrs', async (_event, payload, slotId) => {
  const p = payload || {};
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    resolveDeckIdsToBackup: async (target) => {
      const ids = await execInEngine(
        target,
        `window.__CS_HELPER__.getSixAttrTargetDeckIds(${JSON.stringify({ startDeckId: p.startDeckId || 0 })})`
      );
      if (!Array.isArray(ids) || ids.length !== 6 || new Set(ids).size !== 6 ||
          ids[0] !== Number(p.startDeckId) || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
        throw new Error('未能确认 6 支目标属性编队，已中止生成');
      }
      return ids;
    },
    snapshotReason: '一键六属性队前',
    label: '一键生成六属性队',
    buildEngineExpr: (_slot, identity, snapshots) => {
      const expectedDecks = snapshots.map(({ deckId, characters, summons }) => ({ deckId, characters, summons }));
      return `window.__CS_HELPER__.autoOrganizeSixAttrDecks(${JSON.stringify({
        ...p, expectedDecks, expectedAccountKey: identity.accountKey,
      })})`;
    },
  });
});

ipcMain.handle('helper:deck-event-boost', async (_event, payload, slotId) => {
  const p = payload || {};
  const normalizedPayload = {
    ...p,
    lockedSlots: Array.isArray(p.lockedSlots)
      ? p.lockedSlots.map((n) => Math.floor(Number(n))).filter((n) => n >= 1 && n <= 5)
      : [],
  };
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    deckIdsToBackup: normalizedPayload.deckId ? [normalizedPayload.deckId] : [],
    snapshotReason: '活动加成队前',
    label: '组建活动加成队',
    buildEngineExpr: (_slot, identity) => `window.__CS_HELPER__.buildEventBoostDeck(${JSON.stringify({ ...normalizedPayload, expectedAccountKey: identity.accountKey })})`,
  });
});

ipcMain.handle('helper:deck-copy', async (_event, payload, slotId) => {
  const p = payload || {};
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    deckIdsToBackup: p.targetDeckId ? [p.targetDeckId] : [],
    snapshotReason: '复制覆盖前',
    label: '复制编队',
    buildEngineExpr: (_slot, identity) => `window.__CS_HELPER__.copyDeck(${JSON.stringify({ ...p, expectedAccountKey: identity.accountKey })})`,
  });
});

ipcMain.handle('helper:deck-rename', async (_event, payload, slotId) => {
  const p = payload || {};
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    needsBackup: false,
    label: '修改队名',
    buildEngineExpr: (_slot, identity) => `window.__CS_HELPER__.renameDeck(${JSON.stringify({ ...p, expectedAccountKey: identity.accountKey })})`,
  });
});

ipcMain.handle('helper:deck-clear', async (_event, payload, slotId) => {
  const p = payload || {};
  const isEquipsOnly = Number(p.releaseType) === 2;
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    deckIdsToBackup: p.deckId ? [p.deckId] : [],
    snapshotReason: isEquipsOnly ? '卸下武器前' : '清空编队前',
    label: isEquipsOnly ? '卸下编队武器' : '清空编队',
    buildEngineExpr: (_slot, identity) => `window.__CS_HELPER__.clearDeck(${JSON.stringify({ ...p, expectedAccountKey: identity.accountKey })})`,
  });
});

ipcMain.handle('helper:deck-restore-snapshot', async (_event, payload, slotId) => {
  const p = payload || {};
  const list = Array.isArray(config.deckSnapshots) ? config.deckSnapshots : [];
  const snap = list.find((s) => s.id === p.snapshotId);
  if (!snap) {
    return { ok: false, error: '未找到指定编队快照' };
  }
  const deckId = Number(p.deckId || snap.deckId) || 0;
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    deckIdsToBackup: deckId ? [deckId] : [],
    snapshotReason: '还原快照前',
    label: `还原编队快照「${snap.name}」`,
    beforeBackup: async (_target, startIdentity) => {
      if (!snap.accountKey || snap.ownerUnknown) {
        return { ok: false, error: '该旧快照归属账号未知，禁止直接还原以防跨号误覆盖' };
      }
      if (snap.region !== startIdentity.region || snap.accountKey !== startIdentity.accountKey) {
        const snapReg = snap.region === 'jp' ? '日服' : '台服';
        return {
          ok: false,
          error: `快照归属账号（${snapReg}·${snap.playerName || '未知'}）与当前登录角色不符，已拦截跨号恢复`,
        };
      }
      return { ok: true };
    },
    buildEngineExpr: (_slot, identity) => `window.__CS_HELPER__.applyDeckPreset(${JSON.stringify({
      deckId, preset: snap, strictSnapshot: true, expectedAccountKey: identity.accountKey,
    })})`,
  });
});

ipcMain.handle('helper:deck-delete-snapshot', (_event, snapshotId) => {
  const prev = Array.isArray(config.deckSnapshots) ? config.deckSnapshots : [];
  config.deckSnapshots = prev.filter((s) => s.id !== snapshotId);
  if (!saveConfig()) {
    config.deckSnapshots = prev;
    return { ok: false, error: '删除快照保存配置失败' };
  }
  pushState();
  return { ok: true };
});

ipcMain.handle('helper:deck-save-preset', async (_event, payload, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    const exported = await execInEngine(
      target,
      `window.__CS_HELPER__.exportDeckPreset(${JSON.stringify(payload || {})})`
    );
    if (!exported) throw new Error('未能导出编队数据');
    const presets = Array.isArray(config.deckPresets) ? config.deckPresets : [];
    const preset = {
      id: `preset-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: exported.name,
      characters: exported.characters || [],
      summons: exported.summons || [],
      savedAt: Date.now(),
    };
    config.deckPresets = [preset, ...presets].slice(0, 30);
    if (!saveConfig()) {
      config.deckPresets = presets;
      throw new Error('保存编队预设到配置文件失败');
    }
    addLog(
      'success',
      `已保存本地编队预设「${preset.name}」（魂友 ${preset.characters.length} / 神器 ${preset.summons.length}）`,
      target
    );
    pushState();
    return { ok: true, preset };
  } catch (err) {
    const msg = err.message || String(err);
    addLog('error', `保存编队预设失败：${msg}`, target);
    return { ok: false, error: msg };
  }
});

ipcMain.handle('helper:deck-apply-preset', async (_event, payload, slotId) => {
  const p = payload || {};
  const presets = Array.isArray(config.deckPresets) ? config.deckPresets : [];
  const preset = presets.find((x) => x.id === p.presetId);
  if (!preset) {
    return { ok: false, error: '未找到指定预设' };
  }
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    deckIdsToBackup: p.deckId ? [p.deckId] : [],
    snapshotReason: '套用预设前',
    label: '套用编队预设',
    buildEngineExpr: (_slot, identity) => `window.__CS_HELPER__.applyDeckPreset(${JSON.stringify({
      deckId: p.deckId, preset, expectedAccountKey: identity.accountKey,
    })})`,
  });
});

ipcMain.handle('helper:deck-delete-preset', (_event, presetId) => {
  const presets = Array.isArray(config.deckPresets) ? config.deckPresets : [];
  config.deckPresets = presets.filter((p) => p.id !== presetId);
  saveConfig();
  pushState();
  return { ok: true };
});

// ==================== Score Attack / Budokai IPCs ====================
ipcMain.handle('helper:scan-score-attack', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const token = beginSlotModuleQuery(target, 'scoreAttackOverview');
  try {
    const overview = await execInEngine(target, 'window.__CS_HELPER__.getScoreAttackOverview()');
    if (!commitSlotModuleCache(token, overview)) {
      return { ok: false, stale: true };
    }
    pushState();
    return { ok: true, overview };
  } catch (err) {
    addLog('warn', `读取武斗会数据失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:sa-toggle-order', async (_event, payload = {}, slotId) => {
  const target = normalizeSlotId(slotId);
  if (payload && payload.owner && payload.owner !== (slots[target].engine && slots[target].engine.player && slots[target].engine.player.accountFingerprint)) {
    return { ok: false, error: '账号已变更，请先刷新武斗会列表' };
  }
  return withSlotActionLock(target, 'scoreAttack', '正在更新武斗会词条…', async () => {
    const gemSnap = getSlotGemSnapshot(target);
    try {
      const res = await execInEngine(
        target,
        `window.__CS_HELPER__.toggleScoreAttackOrder(${JSON.stringify(payload || {})})`
      );
      await pollSingleSlotState(target);
      const gemTripped = checkGemCircuitBreaker(target, gemSnap, '更新武斗会词条');
      const token = beginSlotModuleQuery(target, 'scoreAttackOverview');
      const updated = await execInEngine(target, 'window.__CS_HELPER__.getScoreAttackOverview()').catch(() => null);
      if (updated) commitSlotModuleCache(token, updated);
      if (gemTripped) {
        return { ok: false, error: '检测到神绊石异常下降，已紧急停止更新武斗会词条', result: res };
      }
      const isUnconfirmed = res?.status === 'unconfirmed' || res?.status === 'overcharged' || Boolean(res?.overcharged);
      if (isUnconfirmed) {
        const reason = (res && res.summary) || '更新武斗会词条回执未确认';
        pauseSlotGuard(target, reason);
        recordSlotFault(target, reason, '武斗会词条');
      } else if (res?.status === 'failed') {
        recordSlotFault(target, (res && res.summary) || '更新武斗会词条失败', '武斗会词条');
      }
      const isFailureStatus = !res || ['unconfirmed', 'blocked', 'overcharged', 'failed', 'stopped'].includes(res.status) || Boolean(res.overcharged);
      if (res && res.summary) addLog(isFailureStatus ? 'warn' : 'success', res.summary, target);
      if (isFailureStatus) {
        return { ok: false, error: (res && res.summary) || '更新武斗会词条未完成', result: res };
      }
      return { ok: true, result: res };
    } catch (err) {
      const msg = err.message || String(err);
      await pollSingleSlotState(target).catch(() => {});
      checkGemCircuitBreaker(target, gemSnap, '更新武斗会词条');
      checkFatalErrorAndPause(target, msg, '武斗会词条');
      addLog('error', `更新武斗会词条失败：${msg}`, target);
      return { ok: false, error: msg };
    }
  });
});

ipcMain.handle('helper:sa-skip', async (_event, payload = {}, slotId) => {
  const target = normalizeSlotId(slotId);
  if (payload && payload.owner && payload.owner !== (slots[target].engine && slots[target].engine.player && slots[target].engine.player.accountFingerprint)) {
    return { ok: false, error: '账号已变更，请先刷新武斗会列表' };
  }
  return withSlotActionLock(target, 'scoreAttack', '正在扫荡武斗会…', async () => {
    const gemSnap = getSlotGemSnapshot(target);
    try {
      const res = await execInEngine(
        target,
        `window.__CS_HELPER__.skipScoreAttackStage(${JSON.stringify(payload || {})})`
      );
      await pollSingleSlotState(target);
      const gemTripped = checkGemCircuitBreaker(target, gemSnap, '武斗会扫荡');
      const token = beginSlotModuleQuery(target, 'scoreAttackOverview');
      const updated = await execInEngine(target, 'window.__CS_HELPER__.getScoreAttackOverview()').catch(() => null);
      if (updated) commitSlotModuleCache(token, updated);
      if (gemTripped) {
        return { ok: false, error: '检测到神绊石异常下降，已紧急停止武斗会扫荡', result: res };
      }
      const isUnconfirmed = res?.status === 'unconfirmed' || res?.status === 'overcharged' || Boolean(res?.overcharged);
      if (isUnconfirmed) {
        const reason = (res && res.summary) || '武斗会扫荡回执未确认';
        pauseSlotGuard(target, reason);
        recordSlotFault(target, reason, '武斗会扫荡');
      } else if (res?.status === 'failed') {
        recordSlotFault(target, (res && res.summary) || '武斗会扫荡失败', '武斗会扫荡');
      }
      const missionNote = formatDailyMissionLog(res && res.dailyMissionSummary);
      const isFailureStatus = !res || ['unconfirmed', 'blocked', 'overcharged', 'failed', 'stopped'].includes(res.status) || Boolean(res.overcharged);
      const logLevel = res && res.status === 'done'
        ? 'success'
        : isFailureStatus
          ? 'warn'
          : 'skip';
      addLog(logLevel, `${(res && res.summary) || '武斗会扫荡完成'}${missionNote ? '；' + missionNote : ''}`, target);
      if (isFailureStatus) {
        return { ok: false, error: (res && res.summary) || '武斗会扫荡未完成', result: res };
      }
      return { ok: Boolean(res && (res.status === 'done' || res.status === 'skipped')), result: res };
    } catch (err) {
      const msg = err.message || String(err);
      await pollSingleSlotState(target).catch(() => {});
      checkGemCircuitBreaker(target, gemSnap, '武斗会扫荡');
      checkFatalErrorAndPause(target, msg, '武斗会扫荡');
      addLog('error', `武斗会扫荡失败：${msg}`, target);
      return { ok: false, error: msg };
    }
  });
});

ipcMain.handle('helper:run-score-attack', async (_event, payload = {}, slotId) => {
  let effectivePayload = payload;
  let effectiveSlotId = slotId;
  if (typeof payload === 'number') {
    effectiveSlotId = payload;
    effectivePayload = {};
  }
  effectivePayload = effectivePayload && typeof effectivePayload === 'object' ? effectivePayload : {};
  const target = normalizeSlotId(effectiveSlotId);
  const busy = getSlotBusyBlockReason(target, '武斗会挑战');
  if (busy) {
    return { ok: false, busy: true, blocked: true, error: busy };
  }
  if (effectivePayload.owner && effectivePayload.owner !== (slots[target].engine && slots[target].engine.player && slots[target].engine.player.accountFingerprint)) {
    return { ok: false, error: '账号已变更，请先刷新武斗会列表' };
  }
  if (!Number(effectivePayload.eventId) || !Number(effectivePayload.stageId)) {
    return { ok: false, error: '请先刷新并明确选择武斗会活动与关卡' };
  }
  Promise.resolve(executeScoreAttackFlow(target, effectivePayload)).catch((err) => {
    addLog('warn', (err && err.message) || String(err), target);
  });
  return { ok: true };
});

function stopSlotRunInternal(slotId, reason = '用户手动停止') {
  const target = normalizeSlotId(slotId);
  const ctx = slots[target];
  pauseSlotGuard(target, reason);
  const rs = ctx.runningState;
  if (rs.running && !rs.stopping) {
    rs.stopping = true;
    ctx.runAbort?.abort(new DispatchStoppedError('已停止当前等待'));
    rs.progressText = '正在安全停止当前步骤…';
    addLog('warn', `已收到停止指令（${reason}），将在当前动作返回后立即停止…`, target);
    const frame = ctx.rendererGone ? null : findGameClientFrame(target);
    if (frame) {
      frame.executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.requestStop && window.__CS_HELPER__.requestStop()', true).catch(() => {});
    }
  }
}

function stopAllRunningSlots(reason = '全局一键停止') {
  for (const sid of ALL_SLOTS) {
    if (slots[sid].runningState.running || slots[sid].view) {
      stopSlotRunInternal(sid, reason);
    }
  }
  pushState();
  return true;
}

ipcMain.handle('helper:stop-run', (_event, slotId) => {
  stopSlotRunInternal(slotId, '用户手动停止');
  pushState();
  return true;
});

ipcMain.handle('helper:stop-all-runs', () => {
  return stopAllRunningSlots('用户一键全部停止');
});

ipcMain.handle('helper:dismiss-fault', (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  if (slots[target]) {
    slots[target].lastFault = null;
    if (slots[target].runningState) slots[target].runningState.lastFault = null;
  }
  pushState();
  return true;
});

ipcMain.handle('helper:get-action-preview', (_event, kind, params) => {
  const preview = buildActionPreview(kind, params || {});
  return { ok: true, preview, ...preview };
});

ipcMain.handle('helper:compare-ring-abilities', (_event, oldAbility, newAbility) => {
  return compareRingAbilities(oldAbility, newAbility);
});

async function maybeAutoSyncOfficialI18n(slotId) {
  try {
    const region = getSlotRegion(slotId);
    const frame = findGameClientFrame(slotId);
    if (!frame) return;
    if (region === 'tw') {
      const exported = await frame
        .executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.exportMasterTextById ? window.__CS_HELPER__.exportMasterTextById() : null', true)
        .catch(() => null);
      if (exported && exported.tables && exported.totalEntries > 0) {
        twOfficialMasters = { updatedAt: Date.now(), totalEntries: exported.totalEntries, tables: exported.tables };
        writeJsonAtomicSafe(getTwOfficialMastersPath(), twOfficialMasters);
        for (const sid of ALL_SLOTS) {
          if (getSlotRegion(sid) === 'jp' && slots[sid].engine && slots[sid].engine.connected) {
            const jpFrame = findGameClientFrame(sid);
            if (!jpFrame) continue;
            const jpExp = await jpFrame
              .executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.exportMasterTextById ? window.__CS_HELPER__.exportMasterTextById() : null', true)
              .catch(() => null);
            if (jpExp && jpExp.tables) {
              const added = alignOfficialJpZhFromTables(jpExp.tables, twOfficialMasters.tables);
              if (added > 0) {
                await syncI18nToSlot(sid, true);
                addLog('success', `📖 已自动从国际/台服同步官译词条 +${added} 条（累计 ${Object.keys(officialJpZhDict).length} 条官译覆盖机翻）`, sid);
                pushState();
              }
            }
          }
        }
      }
    } else if (region === 'jp' && twOfficialMasters && twOfficialMasters.tables) {
      const jpExp = await frame
        .executeJavaScript('window.__CS_HELPER__ && window.__CS_HELPER__.exportMasterTextById ? window.__CS_HELPER__.exportMasterTextById() : null', true)
        .catch(() => null);
      if (jpExp && jpExp.tables) {
        const added = alignOfficialJpZhFromTables(jpExp.tables, twOfficialMasters.tables);
        if (added > 0) {
          await syncI18nToSlot(slotId, true);
          addLog('success', `📖 已自动对照台服官译库同步 +${added} 条官译词条（累计 ${Object.keys(officialJpZhDict).length} 条）`, slotId);
          pushState();
        }
      }
    }
  } catch {}
}

ipcMain.handle('helper:sync-official-i18n', async () => {
  let twUpdated = 0;
  let alignedAdded = 0;
  for (const sid of ALL_SLOTS) {
    if (getSlotRegion(sid) !== 'tw') continue;
    const frame = findGameClientFrame(sid);
    if (!frame) continue;
    try {
      await ensureEngineBridgeInjected(frame);
      const exported = await frame.executeJavaScript('window.__CS_HELPER__.exportMasterTextById()', true);
      if (exported && exported.tables && exported.totalEntries > 0) {
        twOfficialMasters = { updatedAt: Date.now(), totalEntries: exported.totalEntries, tables: exported.tables };
        writeJsonAtomicSafe(getTwOfficialMastersPath(), twOfficialMasters);
        twUpdated = exported.totalEntries;
        break;
      }
    } catch {}
  }
  if (!twOfficialMasters || !twOfficialMasters.tables) {
    return {
      ok: false,
      error: '请先在任意槽位登录并进入一次台服/国际服主页，助手将自动提取官方简体词库后再同步至日服。',
    };
  }
  for (const sid of ALL_SLOTS) {
    if (getSlotRegion(sid) !== 'jp') continue;
    const frame = findGameClientFrame(sid);
    if (!frame) continue;
    try {
      await ensureEngineBridgeInjected(frame);
      const jpExp = await frame.executeJavaScript('window.__CS_HELPER__.exportMasterTextById()', true);
      if (jpExp && jpExp.tables) {
        alignedAdded += alignOfficialJpZhFromTables(jpExp.tables, twOfficialMasters.tables);
        await syncI18nToSlot(sid, true);
      }
    } catch {}
  }
  const totalOfficial = Object.keys(officialJpZhDict).length;
  addLog(
    'success',
    `📖 官译词库同步完成：台服官译底库 ${twOfficialMasters.totalEntries || twUpdated} 条，本次新增对齐 ${alignedAdded} 条，日服生效官译共 ${totalOfficial} 条`
  );
  pushState();
  return {
    ok: true,
    twMastersCount: twOfficialMasters.totalEntries || twUpdated,
    alignedAdded,
    officialDictCount: totalOfficial,
  };
});

async function refreshWeaponOverview(target) {
  const ctx = slots[target];
  const owner = ctx.engine?.player?.accountFingerprint;
  if (ctx.weaponScan && ctx.weaponScan.owner === owner) return ctx.weaponScan.promise;
  const token = beginSlotModuleQuery(target, 'weaponQuestOverview');
  const request = {owner};
  ctx.weaponScan = request;
  request.promise = readWeaponOverview(target, token, owner).finally(() => {
    if (ctx.weaponScan === request) ctx.weaponScan = null;
  });
  return request.promise;
}

async function readWeaponOverview(target, token, owner) {
  const ctx = slots[target];
  let overview;
  try {
    overview = await execInEngine(target, 'window.__CS_HELPER__.getWeaponQuestOverview()');
    if (!overview) throw new Error('武器列表未就绪，请回到游戏主页后刷新列表');
  } catch (err) {
    if (ctx.engine?.player?.accountFingerprint !== owner || !commitSlotModuleCache(token, null)) return null;
    const msg = String(err?.message || err).split(/\s+at (?:<anonymous>|async |\w+ \()/)[0].replace(/^Error:\s*/, '');
    ctx.weaponScanError = msg;
    pushState();
    throw new Error(msg);
  }
  if (ctx.engine?.player?.accountFingerprint !== owner || !commitSlotModuleCache(token, overview)) return null;
  ctx.weaponScanError = '';
  if (getSlotRegion(target) === 'jp') {
    const names = wikiUnitNames({characters:overview.areas});
    for (const row of overview.areas || []) row.displayName = names[row.name] || translationCache[row.name] || row.name;
  }
  pushState();
  return overview;
}

function translateRaidBossTitle(rawName, dict) {
  const s = String(rawName || '').trim();
  if (!s) return s;
  if (dict && Object.hasOwn(dict, s)) return dict[s];
  if (Object.hasOwn(translationCache, s) && translationCache[s] !== s) return translationCache[s];
  const m = s.match(/^((?:[\[【（(]?(?:復刻|复刻|極・|極|极・|极|真・|VS)[\]】）)]?\s*)*)(.+?)(降臨戦|降临战|降臨[!！]?|降临[!！]?|レイド)?$/i);
  if (m) {
    const rawPrefix = m[1] || '';
    const base = (m[2] || '').trim();
    const rawSuffix = m[3] || '';
    const baseZh =
      (dict && Object.hasOwn(dict, base) && dict[base]) ||
      (Object.hasOwn(translationCache, base) && translationCache[base] !== base && translationCache[base]) ||
      '';
    if (baseZh) {
      const prefixZh = rawPrefix
        .replace(/復刻/g, '复刻')
        .replace(/極/g, '极');
      const suffixZh = rawSuffix
        .replace(/降臨戦/g, '降临战')
        .replace(/降臨/g, '降临')
        .replace(/レイド/g, '团体战');
      return `${prefixZh}${baseZh}${suffixZh}`;
    }
  }
  return s;
}

function formatStageNameForDisplay(slotId, rawStageName) {
  const s = String(rawStageName || '').trim();
  if (!s || getSlotRegion(slotId) !== 'jp') return s;
  try {
    const dict = getMergedExactDict();
    const translateSegment = (seg) => {
      const trimmed = String(seg || '').trim();
      if (!trimmed) return trimmed;
      const m = trimmed.match(/^((?:\[[^\]]+\]\s*)*)(.+?)((?:\s*[\[\(（【][^\]\)）】]+[\]\)）】])*)$/);
      if (!m) return translateRaidBossTitle(trimmed, dict);
      const head = m[1] || '';
      const body = (m[2] || '').trim();
      const tail = m[3] || '';
      return `${head}${translateRaidBossTitle(body, dict)}${tail}`;
    };
    return s.split(/\s*·\s*/).map(translateSegment).join(' · ');
  } catch {
    return s;
  }
}

ipcMain.handle('helper:reset-raid-report', (_event, slotId, includeReconnects = false) => {
  const target = normalizeSlotId(slotId);
  const ctx = slots[target];
  if (ctx) {
    if (ctx.runningState.running && ctx.runningState.mode === 'raid') {
      return { ok: false, error: '请先停止 RAID 挂机，再清空战报' };
    }
    ctx.raidSessionReport = null;
    if (includeReconnects) ctx.reconnectHistory = [];
  }
  pushState();
  return { ok: true };
});

ipcMain.handle('helper:scan-raid-bosses', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const slot = slots[target];
  const edition = getSlotEdition(target);
  const epoch = slot.cacheEpoch;
  try {
    const groups = await execInEngine(target, 'window.__CS_HELPER__.getRaidBossCatalog()');
    if (target !== normalizeSlotId() || epoch !== slot.cacheEpoch || edition !== getSlotEdition(target)) {
      return { ok: false, error: '账号或区服已切换，请刷新 Boss 列表' };
    }
    if (Array.isArray(groups)) {
      for (const g of groups) {
        if (g && g.iconUrl) {
          try {
            const origin = new URL(g.iconUrl).origin;
            if (slots[target]) slots[target].wikiAssetOrigin = origin;
            break;
          } catch {}
        }
      }
      if (getSlotRegion(target) === 'jp') {
        const dict = getMergedExactDict();
        const needOnline = [];
        for (const g of groups) {
          if (!g || !g.name) continue;
          const tr = translateRaidBossTitle(g.name, dict);
          g.displayName = tr;
          if (/[\u3041-\u3096\u30a1-\u30fa]/.test(tr)) needOnline.push(g.name);
        }
        if (needOnline.length > 0 && config.cnPatchEnabled && config.cnProvider !== 'offline') {
          try {
            const uniqueNeed = [...new Set(needOnline)].slice(0, 24);
            const translated =
              config.cnProvider === 'openai'
                ? await translateBatchOpenAI(uniqueNeed)
                : await translateBatchFree(uniqueNeed);
            let added = 0;
            for (const [k, v] of Object.entries(translated || {})) {
              if (typeof v === 'string' && v.trim() && v.trim() !== k) {
                translationCache[k] = v.trim();
                added++;
              }
            }
            if (added > 0) scheduleSaveTranslationCache();
            for (const g of groups) {
              if (g && g.name && translationCache[g.name] && /[\u3041-\u3096\u30a1-\u30fa]/.test(g.displayName || g.name)) {
                g.displayName = translationCache[g.name];
              }
            }
          } catch {}
        }
      }
    }
    return { ok: true, groups };
  } catch (err) {
    return { ok: false, error: err.message || '读取 Boss 列表失败' };
  }
});

ipcMain.handle('helper:scan-weapon-quests', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  if (slots[target].runningState.running) return {ok:false, error:'请等待当前任务结束'};
  try {
    const overview = await refreshWeaponOverview(target);
    return {ok:Boolean(overview), overview};
  } catch (err) {
    const msg = (err && err.message) || String(err);
    addLog('error', `扫描武器关卡失败：${msg}`, target);
    return { ok: false, error: msg };
  }
});

ipcMain.handle('helper:run-weapon-quest', async (_event, payload = {}, slotId) => {
  const target = normalizeSlotId(slotId);
  if (slots[target].weaponScan) return {ok:false,error:'武器关卡正在同步，请稍候'};
  const first = payload.mode === 'first';
  const battle = payload.mode === 'battle';
  const targets = Array.isArray(payload.targets) ? payload.targets.map(t => ({
    areaId:Number(t.areaId), unitId:Number(t.unitId), equipmentId:Number(t.equipmentId),
  })).filter(t => [t.areaId,t.unitId,t.equipmentId].every(n=>Number.isSafeInteger(n) && n>0)) : null;
  const busy = getSlotBusyBlockReason(target, '武器碎片关卡');
  if (busy) return {ok:false, busy:true, blocked:true, error:busy};
  if (!targets?.length || (!first && !battle && payload.mode !== 'farm')) return {ok:false,error:'请先选择模式和角色'};
  if (target !== normalizeSlotId(config.activeSlot) || !slots[target].weaponQuestOverview ||
      !payload.owner || payload.owner !== slots[target].engine?.player?.accountFingerprint) {
    return {ok:false,error:'账号已变更，请重新扫描'};
  }
  const profOpts = getSlotProfile(target).options || {};
  const reqMaxAp = Math.max(0, Math.floor(Number(payload.maxApPotions ?? profOpts.maxApPotions ?? 0) || 0));
  const budget = createDailyAwareRunBudget(target, profOpts, 'weapon_quest');
  const effMaxAp = budget.effectiveCap('apPotions', reqMaxAp);
  const runCapTickets = budget.dailyExhausted?.skipTickets ? 0 : budget.caps.skipTickets;
  const expectedAccountKey = `${getSlotRegion(target)}:${payload.owner}`;
  const runOpts = {
      targets, includeExchanged:payload.includeExchanged === true,
      stageId: Math.max(0, Math.floor(Number(payload.stageId) || 0)),
      areaId: Math.max(0, Math.floor(Number(payload.areaId) || 0)),
      maxRuns: Math.max(1, Math.min(200, Math.floor(Number(payload.maxRuns) || 10))),
      apReserve: Math.max(0, Math.floor(Number(payload.apReserve ?? profOpts.apReserve ?? 0) || 0)),
      allowSkipTickets: Boolean(payload.allowSkipTickets),
      useApPotion: Boolean(payload.useApPotion) && !budget.dailyExhausted?.apPotions,
      maxApPotions: effMaxAp,
      apPotionBudgetExhausted: Boolean(budget.dailyExhausted?.apPotions),
      runMaxSkipTickets: runCapTickets,
      skipTicketBudgetExhausted: Boolean(budget.dailyExhausted?.skipTickets),
      deckId: Math.max(0, Math.floor(Number(payload.deckId ?? profOpts.deckId ?? 0) || 0)),
      pushApLimitedOnly: profOpts.pushApLimitedOnly !== false,
      dailyApLimitedOnly: profOpts.dailyApLimitedOnly !== false,
      expectedAccountKey,
    };
  const refresh = async () => {
    if (slots[target].runningState.running || slots[target].engine?.player?.accountFingerprint !== payload.owner) return;
    await refreshWeaponOverview(target).catch(err => addLog('warn', err.message, target));
  };
  if (first || battle) {
    let outcome;
    try {
      outcome = await executeQuestPushFlow(target, false, null, {
        ...runOpts,
        mode: battle ? 'battle' : 'first',
        pushApBoostMult: [1, 4, 6].includes(Number(payload.apBoostMult)) ? Number(payload.apBoostMult) : 6,
      });
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
    if (!outcome?.ok) return outcome || {ok:false, error:'已停止，请核对原战斗和执行记录'};
    await refresh();
    return {ok:true};
  }
  const result = await withSlotActionLock(target, 'weaponQuest', '正在扫荡武器碎片关卡…', async () => {
    const gemSnap = getSlotGemSnapshot(target);
    let wqPendingOp = '';
    try {
      if (
        (runOpts.allowSkipTickets && budget.dailyCaps?.skipTickets > 0) ||
        (runOpts.useApPotion && budget.dailyCaps?.apPotions > 0)
      ) {
        const pre = budget.beginProtectedStep('武器碎片扫荡');
        if (!pre.ok) {
          addLog('error', `🛑 武器碎片扫荡已中止：${pre.error}`, target);
          return { ok: false, error: pre.error };
        }
        wqPendingOp = pre.opId || '';
      }
      const res = await execInEngine(target, `window.__CS_HELPER__.runWeaponQuestFarm(${JSON.stringify(runOpts)})`);
      const keepUnconfirmed = Boolean(
        budget.hasAnyDailyCap &&
        res?.status === 'unconfirmed' &&
        res?.submittedUnknown === true
      );
      const commitRes = budget.commitStep(
        {
          skipTickets: Number(res?.ticketsSpent) || 0,
          apPotions: Number(res?.apPotionsUsed) || 0,
        },
        {
          note: '武器碎片扫荡',
          keepPending: keepUnconfirmed,
          pendingReason: keepUnconfirmed ? ((res && res.summary) || '武器碎片扫荡或补药回执未确认，已锁定每日配额待核对') : '',
        }
      );
      wqPendingOp = '';
      await pollSingleSlotState(target);
      const gemTripped = checkGemCircuitBreaker(target, gemSnap, '武器碎片扫荡');
      if (gemTripped) {
        return { ok: false, error: '检测到神绊石异常下降，已紧急停止武器碎片扫荡', result: res };
      }
      if (!commitRes.persisted) {
        const errMsg = budget.ledgerError || '每日消耗账本保存失败，已锁定受限额度待核对';
        addLog('error', `🛑 武器碎片扫荡记账失败：${errMsg}`, target);
        return { ok: false, error: errMsg, result: res };
      }
      if (res?.status === 'unconfirmed' || res?.status === 'stopped') {
        if (res.status === 'unconfirmed') {
          const reason = res.summary || '武器碎片扫荡回执未确认，请核对库存与次数后再继续';
          pauseSlotGuard(target, reason);
          recordSlotFault(target, reason, '武器碎片扫荡');
        }
        addLog('warn', `🗡️ 武器碎片扫荡：${(res && res.summary) || '未执行'}`, target);
        return { ok: false, result: res, error: res.summary || '武器碎片扫荡已停止或未确认' };
      }
      if (res && res.status === 'done') {
        addLog('success', `🗡️ 武器碎片扫荡：${res.summary}`, target);
        if (res.details) addLog('info', `└ 明细：${res.details}`, target);
      } else {
        if (res?.status === 'failed') recordSlotFault(target, (res && res.summary) || '武器碎片扫荡失败', '武器碎片扫荡');
        addLog('skip', `🗡️ 武器碎片扫荡：${(res && res.summary) || '未执行'}`, target);
      }
      return { ok: true, result: res };
    } catch (err) {
      const msg = (err && err.message) || String(err);
      const isTimeoutOrAborted =
        (typeof DispatchStoppedError === 'function' && err instanceof DispatchStoppedError) ||
        /超时|timeout|aborted|中断|未收到有效回执|结果未知|destroyed|disposed/i.test(msg);
      if (wqPendingOp && budget.hasAnyDailyCap) {
        if (isTimeoutOrAborted) {
          budget.commitStep({}, {
            note: '武器碎片扫荡',
            keepPending: true,
            pendingReason: `武器碎片扫荡异常或超时（${msg}），已锁定每日配额待核对`,
          });
        } else {
          budget.finishProtectedStep(wqPendingOp);
        }
        wqPendingOp = '';
      }
      if (isTimeoutOrAborted) {
        pauseSlotGuard(target, '武器碎片扫荡异常或超时，请核对库存与次数后再继续');
      }
      await pollSingleSlotState(target).catch(() => {});
      checkGemCircuitBreaker(target, gemSnap, '武器碎片扫荡');
      checkFatalErrorAndPause(target, msg, '武器碎片扫荡');
      addLog('error', `武器碎片扫荡失败：${msg}`, target);
      return {ok:false, error:msg};
    }
  });
  if (result?.result?.status === 'done') await refresh();
  return result;

});

ipcMain.handle('helper:get-custom-glossary', () => {
  return { ok: true, glossary: { ...customGlossary } };
});

ipcMain.handle('helper:save-custom-glossary', async (_event, nextMap) => {
  const saved = saveCustomGlossary(nextMap || {});
  for (const [k, v] of Object.entries(saved)) {
    translationCache[k] = v;
  }
  scheduleSaveTranslationCache();
  for (const sid of ALL_SLOTS) {
    await syncI18nToSlot(sid, true);
  }
  addLog('success', `已更新个人术语表（共 ${Object.keys(saved).length} 条）并实时同步到日服窗口`);
  pushState();
  return { ok: true, glossary: { ...saved } };
});

ipcMain.handle('helper:correct-translation', async (_event, sourceText, targetText) => {
  const src = String(sourceText || '').trim();
  const dst = String(targetText || '').trim();
  if (!src || !dst) return { ok: false, error: '原文与译文均不能为空' };
  const next = { ...customGlossary, [src]: dst };
  saveCustomGlossary(next);
  translationCache[src] = dst;
  scheduleSaveTranslationCache();
  for (const sid of ALL_SLOTS) {
    const f = findGameClientFrame(sid);
    if (!f) continue;
    await f.executeJavaScript(`window.__CS_HELPER__ && window.__CS_HELPER__.applyTranslations(${JSON.stringify({ [src]: dst })})`, true).catch(() => {});
  }
  addLog('success', `已保存翻译纠错：「${src}」→「${dst}」`);
  pushState();
  return { ok: true, glossary: { ...customGlossary } };
});

let normalWindowBounds = null;
let maximizedBeforeMini = false;

function getEffectiveMaxPanelWidth() {
  let limit = MAX_PANEL_WIDTH;
  if (mainWindow && !mainWindow.isDestroyed()) {
    const [contentWidth] = mainWindow.getContentSize();
    const n = Math.max(1, getVisibleSlots().length);
    const minGameW = n >= 4 ? 560 : n === 3 ? 540 : n === 2 ? 440 : 360;
    limit = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, contentWidth - minGameW));
  }
  return limit;
}

ipcMain.handle('helper:set-panel-width', (_event, width) => {
  const maxPanel = getEffectiveMaxPanelWidth();
  const n = Math.max(MIN_PANEL_WIDTH, Math.min(maxPanel, Math.round(Number(width) || DEFAULT_PANEL_WIDTH)));
  config.panelWidth = n;
  saveConfig();
  layoutGameViews();
  pushState();
  return { ok: true, panelWidth: n };
});

function clampBoundsToWorkArea(bounds) {
  try {
    const display = screen && typeof screen.getDisplayMatching === 'function'
      ? screen.getDisplayMatching(bounds)
      : null;
    const wa = display && display.workArea;
    if (!wa) return bounds;
    const width = Math.min(Math.max(980, bounds.width || 1280), wa.width);
    const height = Math.min(Math.max(680, bounds.height || 830), wa.height);
    const x = Math.max(wa.x, Math.min(bounds.x, wa.x + wa.width - width));
    const y = Math.max(wa.y, Math.min(bounds.y, wa.y + wa.height - height));
    return { x, y, width, height };
  } catch {
    return bounds;
  }
}

ipcMain.handle('helper:toggle-mini-mode', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
  const next = !Boolean(config.miniMode);
  config.miniMode = next;
  if (next) {
    normalWindowBounds = mainWindow.getNormalBounds();
    maximizedBeforeMini = !mainWindow.isFullScreen() && mainWindow.isMaximized();
    if (maximizedBeforeMini) mainWindow.unmaximize();
    mainWindow.setMinimumSize(360, 140);
    mainWindow.setBounds({ ...normalWindowBounds, width: Math.max(380, getPanelWidth()), height: 220 });
    mainWindow.setAlwaysOnTop(true, 'floating');
  } else {
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setMinimumSize(980, 680);
    if (normalWindowBounds) {
      mainWindow.setBounds(clampBoundsToWorkArea(normalWindowBounds));
      if (maximizedBeforeMini) mainWindow.maximize();
      maximizedBeforeMini = false;
      normalWindowBounds = null;
    } else {
      mainWindow.setSize(1280, 830);
    }
  }
  saveConfig();
  layoutGameViews();
  pushState();
  addLog('info', next ? '已切换至迷你挂机窗口（后台任务正常运行）' : '已还原标准窗口布局');
  return { ok: true, miniMode: next };
});

ipcMain.handle('helper:resume-slot-guard', (_event, target, pausedAt, edition) => {
  // Never fall back to the currently selected account for an explicit resume.
  if (!ALL_SLOTS.includes(target) || !getVisibleSlots().includes(target)) {
    return { ok: false, error: '无效或已关闭的账号槽位' };
  }
  const ctx = slots[target];
  if (!ctx.view || ctx.view.webContents.isDestroyed() || ctx.runningState.running) {
    return { ok: false, error: '请先打开对应账号并等待当前任务停止。' };
  }
  if (!ctx.guardPausedByStop) {
    return { ok: true, slotId: target, resumed: false, state: buildPublicState() };
  }
  if (pausedAt !== ctx.guardPausedAt || edition !== getSlotEdition(target)) {
    return { ok: false, error: '区服或暂停状态已变化，请重新核实。' };
  }
  const prevReason = ctx.guardPauseReason || '安全暂停';
  ctx.guardPausedByStop = false;
  if (!saveConfig()) {
    ctx.guardPausedByStop = true;
    return { ok: false, error: '恢复状态保存失败，仍保持暂停。' };
  }
  ctx.guardPauseReason = '';
  ctx.guardPausedAt = 0;
  addLog('info', `✅ 已由用户确认并解除账号 ${target} 的托管安全暂停（原暂停原因：${prevReason}）`, target);
  pushState();
  return { ok: true, slotId: target, resumed: true, state: buildPublicState() };
});

ipcMain.handle('helper:clear-logs', () => {
  logs = [];
  pushState();
  return true;
});

// ==================== GitHub Hot-Update IPCs ====================
ipcMain.handle('helper:check-update', async () => {
  if (!updater) return { ok: false, error: '更新模块尚未初始化' };
  return updater.checkForUpdates({ silent: false });
});

ipcMain.handle('helper:download-update', async () => {
  if (!updater) return { ok: false, error: '更新模块尚未初始化' };
  return updater.downloadAndApplyUpdate();
});

function getActiveRunOrSettlementBlockReason() {
  const busySlots = [];
  for (const sid of ALL_SLOTS) {
    const rs = slots[sid] && slots[sid].runningState;
    if (rs && (rs.running || rs.stopping)) {
      busySlots.push(`账号 ${sid}${rs.stopping ? '（正在等待在途结算停止）' : `（正在执行 ${rs.currentTask || rs.mode || '任务'}）`}`);
    }
  }
  if (busySlots.length > 0) {
    return `检测到 ${busySlots.join('、')} 尚未完成，为避免中断结算，请先点击停止并等待结算结束后再执行重启或回滚。`;
  }
  return '';
}

ipcMain.handle('helper:restart-update', () => {
  if (!updater) return { ok: false, error: '更新模块尚未初始化' };
  const blockReason = getActiveRunOrSettlementBlockReason();
  if (blockReason) {
    addLog('warn', `已拦截热更新重启：${blockReason}`);
    return { ok: false, blocked: true, error: blockReason };
  }
  return updater.restartToApply();
});

ipcMain.handle('helper:rollback-update', () => {
  if (!updater) return { ok: false, error: '更新模块尚未初始化' };
  const blockReason = getActiveRunOrSettlementBlockReason();
  if (blockReason) {
    addLog('warn', `已拦截版本回滚：${blockReason}`);
    return { ok: false, blocked: true, error: blockReason };
  }
  return updater.rollbackToBundled();
});

ipcMain.handle('helper:open-releases', () => {
  if (!updater) return { ok: false, error: '更新模块尚未初始化' };
  return updater.openReleasesPage();
});

ipcMain.handle('helper:preload-assets', async (_event, scope, slotId) => {
  if (!assetCache) return { ok: false, error: '资源缓存模块尚未初始化' };
  if (choosingCacheLocation) return { ok: false, error: '请等待缓存目录切换结束' };
  const preferred = normalizeSlotId(slotId);
  const candidates = [preferred, ...ALL_SLOTS.filter((s) => s !== preferred)];
  let target = preferred;
  for (const sid of candidates) {
    if (findGameClientFrame(sid)) {
      target = sid;
      break;
    }
  }
  assetCache.setStatusText('正在读取游戏资源清单…');
  try {
    const manifestInfo = await execInEngine(
      target,
      `window.__CS_HELPER__.getPreloadAssetManifest(${JSON.stringify(scope === 'all' ? 'all' : 'raid')})`
    );
    if (!manifestInfo || !manifestInfo.ok) {
      const errMsg = (manifestInfo && manifestInfo.error) || '无法读取游戏资源清单';
      assetCache.setStatusText(errMsg);
      addLog('warn', `预下载未启动：${errMsg}`, target);
      return { ok: false, error: errMsg };
    }
    return assetCache.startPreload({
      urls: manifestInfo.urls,
      scope: manifestInfo.scope,
      hostUrl: manifestInfo.hostUrl || '',
      getSession: () => gameSession(getSlotPartition(target)),
    });
  } catch (err) {
    const msg = (err && err.message) || String(err);
    assetCache.setStatusText(`读取游戏资源清单失败：${msg}`);
    addLog('warn', `读取游戏资源清单失败：${msg}`, target);
    return { ok: false, error: msg };
  }
});

ipcMain.handle('helper:stop-preload-assets', () => {
  if (!assetCache) return { ok: true };
  return assetCache.stopPreload();
});

let choosingCacheLocation = false;
ipcMain.handle('helper:choose-asset-cache', async (_event, reset) => {
  if (!assetCache) return { ok: false, error: '资源缓存模块尚未初始化' };
  if (choosingCacheLocation || assetCache.getPublicState().preload.running) {
    return { ok: false, error: '请等待缓存任务结束' };
  }
  choosingCacheLocation = true;
  try {
    let parent = '';
    if (reset !== true) {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: '选择游戏资源缓存的存放位置',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) return { canceled: true };
      parent = result.filePaths[0];
    }
    const target = assetCache.locationFor(parent);
    if (target === assetCache.cacheRoot) return assetCache.changeLocation(target, false);
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question', title: '游戏资源缓存',
      message: reset === true ? '恢复默认缓存目录？' : '切换游戏资源缓存目录？',
      detail: `当前目录：${assetCache.cacheRoot}\n新目录：${target}\n\n迁移会复制并校验资源，成功后删除已迁移的旧缓存。仅切换会保留原目录的文件。两个区服共用此设置。`,
      buttons: ['迁移并切换', '仅切换', '取消'], defaultId: 1, cancelId: 2,
    });
    if (response !== 0 && response !== 1) return { canceled: true };
    return await assetCache.changeLocation(target, response === 0);
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  } finally {
    choosingCacheLocation = false;
  }
});

ipcMain.handle('helper:open-asset-cache', async () => {
  const folder = assetCache?.cacheRoot;
  if (!folder) return { ok: false, error: '资源缓存模块尚未初始化' };
  try {
    assetCache.ensureAvailable();
    const error = await shell.openPath(folder);
    return error ? { ok: false, error } : { ok: true };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:clear-asset-cache', () => {
  if (!assetCache) return { ok: false, error: '资源缓存模块尚未初始化' };
  return assetCache.clearCache();
});

function openWikiWindow() {
  if (wikiWindow && !wikiWindow.isDestroyed()) {
    if (wikiWindow.isMinimized()) wikiWindow.restore();
    wikiWindow.focus();
    return true;
  }
  const isMac = process.platform === 'darwin';
  const isLight = (config && config.theme) === 'light';
  const bg = isLight ? '#f4f6fa' : '#0a0f18';
  const runtimeInfo = getRuntimeInfo();
  const localIconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  const bundledIconPath = path.join(runtimeInfo.bundledAppDir, 'assets', 'icon.png');
  const iconPath = fs.existsSync(localIconPath) ? localIconPath : bundledIconPath;
  const wikiOpts = {
    width: 1020,
    height: 700,
    minWidth: 780,
    minHeight: 540,
    title: '神绊百科全书 & 账号档案',
    backgroundColor: bg,
    webPreferences: {
      preload: path.join(__dirname, 'wiki-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (fs.existsSync(iconPath)) {
    wikiOpts.icon = iconPath;
  }
  if (!isMac) {
    wikiOpts.autoHideMenuBar = true;
  }
  wikiWindow = new BrowserWindow(wikiOpts);
  hardenAppWindowNavigation(wikiWindow);
  if (!isMac) {
    wikiWindow.setMenuBarVisibility(false);
  }
  wikiWindow.loadFile(path.join(__dirname, 'renderer', 'wiki.html'));
  wikiWindow.on('closed', () => {
    wikiWindow = null;
    wikiIconCache.clear();
  });
  return true;
}

ipcMain.handle('helper:open-wiki', () => {
  return openWikiWindow();
});

function openSmartDeckWindow() {
  if (smartDeckWindow && !smartDeckWindow.isDestroyed()) {
    if (smartDeckWindow.isMinimized()) smartDeckWindow.restore();
    smartDeckWindow.focus();
    return true;
  }
  const isMac = process.platform === 'darwin';
  const isLight = !config || config.theme !== 'dark';
  const bg = isLight ? '#f3f6fb' : '#0f141e';
  const runtimeInfo = getRuntimeInfo();
  const localIconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  const bundledIconPath = path.join(runtimeInfo.bundledAppDir, 'assets', 'icon.png');
  const iconPath = fs.existsSync(localIconPath) ? localIconPath : bundledIconPath;
  const winOpts = {
    width: 1180,
    height: 760,
    minWidth: 920,
    minHeight: 600,
    title: '智能配队与排轴工作台 · 神绊双服助手',
    backgroundColor: bg,
    webPreferences: {
      preload: path.join(__dirname, 'smart-deck-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (fs.existsSync(iconPath)) {
    winOpts.icon = iconPath;
  }
  if (!isMac) {
    winOpts.autoHideMenuBar = true;
  }
  smartDeckWindow = new BrowserWindow(winOpts);
  hardenAppWindowNavigation(smartDeckWindow);
  if (!isMac) {
    smartDeckWindow.setMenuBarVisibility(false);
  }
  smartDeckWindow.loadFile(path.join(__dirname, 'renderer', 'smart-deck.html'));
  smartDeckWindow.on('closed', () => {
    smartDeckWindow = null;
    smartDeckRosterCache.clear();
  });
  return true;
}

ipcMain.handle('helper:open-smart-deck', () => {
  return openSmartDeckWindow();
});

ipcMain.handle('smart-deck:get-meta', () => {
  const count = getSlotCount();
  const list = [];
  for (let i = 1; i <= count; i++) {
    const s = slots[i];
    if (s && s.view && !s.view.webContents.isDestroyed()) {
      const rg = getSlotRegion(i);
      const regionName = rg === 'jp' ? '日服' : (rg === 'tw' ? '台服' : String(rg || ''));
      list.push({
        slotId: String(i),
        label: `窗口 ${i}${regionName ? `（${regionName}）` : ''}`,
      });
    }
  }
  return {
    theme: !config || config.theme !== 'dark' ? 'light' : 'dark',
    activeSlotId: String(normalizeSlotId(config && config.activeSlot)),
    slots: list,
  };
});

async function fetchAndCacheSmartDeckRoster(target, deckId = 0, eventId = 0) {
  const roster = await execInEngine(
    target,
    `window.__CS_HELPER__.collectSmartDeckRoster(${JSON.stringify({ deckId: Number(deckId || 0), eventId: Number(eventId || 0) })})`
  );
  if (!roster || typeof roster !== 'object') {
    throw new Error('未能读取账号阵容，请确认已进入游戏主页');
  }
  if (roster.assetHostUrl) {
    try {
      slots[target].wikiAssetOrigin = new URL(roster.assetHostUrl).origin;
    } catch {}
  }
  const rg = getSlotRegion(target);
  const rawIdent = roster.accountIdentity && typeof roster.accountIdentity === 'object' ? roster.accountIdentity : {};
  const fp = typeof rawIdent.accountFingerprint === 'string' ? rawIdent.accountFingerprint.trim() : '';
  roster.accountIdentity = {
    ...rawIdent,
    region: rg,
    accountKey: fp ? `${rg}:${fp}` : '',
  };
  const dict = getMergedExactDict();
  const trName = (raw) => {
    const k = String(raw || '').trim();
    if (!k) return '';
    if (Object.hasOwn(dict, k)) return dict[k];
    const norm = k.normalize('NFKC').replace(/\s+/g, ' ');
    if (Object.hasOwn(dict, norm)) return dict[norm];
    return '';
  };
  for (const c of roster.characters || []) {
    c.zhName = trName(c.name) || '';
  }
  for (const s of roster.summons || []) {
    s.zhName = trName(s.name) || '';
  }
  for (const e of roster.equipments || []) {
    e.zhName = trName(e.name) || '';
  }
  smartDeckRosterCache.set(String(target), roster);
  return roster;
}

ipcMain.handle('smart-deck:load-roster', async (_event, slotId, deckId, eventId) => {
  const target = normalizeSlotId(slotId);
  try {
    const roster = await fetchAndCacheSmartDeckRoster(target, deckId, eventId);
    const charCatalog = (roster.characters || [])
      .slice()
      .sort((a, b) => b.rarity - a.rarity || (b.isLimited ? 1 : 0) - (a.isLimited ? 1 : 0) || b.level - a.level || b.characterId - a.characterId)
      .map((c) => ({
        characterId: c.characterId,
        name: c.zhName || c.name,
        rawName: c.name,
        attr: c.attr,
        rarity: c.rarity,
        level: c.level,
        isLimited: c.isLimited,
      }));
    const summonCatalog = (roster.summons || [])
      .slice()
      .sort((a, b) => b.rarity - a.rarity || (b.isLimited ? 1 : 0) - (a.isLimited ? 1 : 0) || b.level - a.level || b.summonId - a.summonId)
      .map((s) => ({
        summonId: s.summonId,
        name: s.zhName || s.name,
        rawName: s.name,
        attr: s.attr,
        rarity: s.rarity,
        level: s.level,
        isLimited: s.isLimited,
      }));
    const equipCatalog = (roster.equipments || [])
      .slice()
      .sort((a, b) => b.rarity - a.rarity || (b.stats ? b.stats.spd : 0) - (a.stats ? a.stats.spd : 0) || (b.stats ? b.stats.total : 0) - (a.stats ? a.stats.total : 0))
      .map((e) => ({
        equipmentCd: e.equipmentCd,
        equipmentId: e.equipmentId,
        name: e.zhName || e.name,
        attr: e.attr,
        rarity: e.rarity,
        atk: e.stats ? e.stats.atk : 0,
        matk: e.stats ? e.stats.matk : 0,
        spd: e.stats ? e.stats.spd : 0,
      }));
    return {
      ok: true,
      syncedAt: Date.now(),
      accountIdentity: roster.accountIdentity || null,
      openEvents: roster.openEvents || [],
      selectedEventId: Number(roster.selectedEventId || 0),
      decks: roster.decks || [],
      currentDeck: roster.currentDeck || null,
      charCatalog,
      summonCatalog,
      equipCatalog,
      counts: {
        characters: (roster.characters || []).length,
        summons: (roster.summons || []).length,
        equipments: (roster.equipments || []).length,
      },
    };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('smart-deck:compare-draft', async (_event, slotId, draftSelection, baselineSelection, options) => {
  const target = normalizeSlotId(slotId);
  try {
    const roster = smartDeckRosterCache.get(String(target));
    if (!roster) throw new Error('尚未同步账号阵容，请先同步');
    const metrics = compareDraftMetrics(roster, draftSelection || {}, baselineSelection || null, options || {});
    return { ok: true, metrics };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('smart-deck:suggest-speed', async (_event, slotId, plan, lockedEquipCds) => {
  const target = normalizeSlotId(slotId);
  try {
    const roster = smartDeckRosterCache.get(String(target));
    if (!roster) throw new Error('尚未同步账号阵容');
    const suggestions = suggestSpeedFixes(roster, plan || {}, lockedEquipCds || []);
    return { ok: true, suggestions };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('smart-deck:recommend', async (_event, slotId, options) => {
  const target = normalizeSlotId(slotId);
  try {
    let roster = smartDeckRosterCache.get(String(target));
    if (!roster) {
      roster = await fetchAndCacheSmartDeckRoster(target, Number((options && options.deckId) || 0), Number((options && options.eventId) || 0));
    }
    const reqDeckId = Number((options && options.deckId) || 0);
    const activeRoster = reqDeckId && Array.isArray(roster.decks)
      ? { ...roster, currentDeck: roster.decks.find((d) => d && d.deckId === reqDeckId) || roster.currentDeck }
      : roster;
    const result = recommendSmartDecks(activeRoster, options || {});
    return { ok: true, result };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('smart-deck:evaluate-custom', async (_event, slotId, customSelection, options) => {
  const target = normalizeSlotId(slotId);
  try {
    const roster = smartDeckRosterCache.get(String(target));
    if (!roster) throw new Error('尚未同步账号阵容，请先点击「同步账号阵容」');
    const plan = evaluateCustomDeck(roster, customSelection || {}, options || {});
    return { ok: true, plan };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('smart-deck:simulate-boss', async (_event, plan, bossConfig) => {
  try {
    const simulation = simulateBossBattle(plan, bossConfig || {});
    return { ok: true, simulation };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
});

ipcMain.handle('smart-deck:optimize-turns', (_event, plan, bossConfig) => {
  try {
    return { ok: true, result: optimizeTurnPlan(plan, bossConfig || {}) };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('smart-deck:apply-plan', async (_event, slotId, payload) => {
  const p = payload || {};
  return runGuardedDeckAction({
    slotId,
    expectedRegion: p.expectedRegion || '',
    expectedAccountKey: p.expectedAccountKey || '',
    deckIdsToBackup: p.deckId ? [p.deckId] : [],
    snapshotReason: '智能配队工作台应用前',
    label: '应用智能配队方案',
    buildEngineExpr: (_target, startIdentity) => {
      const fp = String((startIdentity && startIdentity.accountKey) || '').split(':').slice(1).join(':');
      return `window.__CS_HELPER__.applySmartDeckPlan(${JSON.stringify({
        ...p,
        expectedAccountKey: startIdentity.accountKey,
        expectedAccountFingerprint: fp,
      })})`;
    },
  });
});

function openLogWindow() {
  if (logWindow && !logWindow.isDestroyed()) {
    if (logWindow.isMinimized()) logWindow.restore();
    logWindow.focus();
    return true;
  }
  const isMac = process.platform === 'darwin';
  const isLight = !config || config.theme !== 'dark';
  const bg = isLight ? '#f4f6fa' : '#0a0f18';
  const runtimeInfo = getRuntimeInfo();
  const localIconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  const bundledIconPath = path.join(runtimeInfo.bundledAppDir, 'assets', 'icon.png');
  const iconPath = fs.existsSync(localIconPath) ? localIconPath : bundledIconPath;
  const logOpts = {
    width: 440,
    height: 760,
    minWidth: 320,
    minHeight: 320,
    resizable: true,
    title: '执行记录 · 神绊双服助手',
    backgroundColor: bg,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (fs.existsSync(iconPath)) {
    logOpts.icon = iconPath;
  }
  if (!isMac) {
    logOpts.autoHideMenuBar = true;
  }
  logWindow = new BrowserWindow(logOpts);
  hardenAppWindowNavigation(logWindow);
  if (!isMac) {
    logWindow.setMenuBarVisibility(false);
  }
  logWindow.loadFile(path.join(__dirname, 'renderer', 'logs.html'));
  logWindow.on('closed', () => {
    logWindow = null;
  });
  return true;
}

ipcMain.handle('helper:open-logs', () => {
  return openLogWindow();
});

function openPartyStatusWindow() {
  if (partyStatusWindow && !partyStatusWindow.isDestroyed()) {
    if (partyStatusWindow.isMinimized()) partyStatusWindow.restore();
    partyStatusWindow.focus();
    return true;
  }
  const isMac = process.platform === 'darwin';
  const isLight = !config || config.theme !== 'dark';
  const bg = isLight ? '#f4f6fa' : '#0a0f18';
  const runtimeInfo = getRuntimeInfo();
  const localIconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  const bundledIconPath = path.join(runtimeInfo.bundledAppDir, 'assets', 'icon.png');
  const iconPath = fs.existsSync(localIconPath) ? localIconPath : bundledIconPath;
  const winOpts = {
    width: 410,
    height: 700,
    minWidth: 340,
    minHeight: 380,
    resizable: true,
    title: '队伍属性监控（排速）· 神绊双服助手',
    backgroundColor: bg,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  };
  if (fs.existsSync(iconPath)) {
    winOpts.icon = iconPath;
  }
  if (!isMac) {
    winOpts.autoHideMenuBar = true;
  }
  partyStatusWindow = new BrowserWindow(winOpts);
  hardenAppWindowNavigation(partyStatusWindow);
  if (!isMac) {
    partyStatusWindow.setMenuBarVisibility(false);
  }
  partyStatusWindow.loadFile(path.join(__dirname, 'renderer', 'party-status.html'));
  partyStatusWindow.on('closed', () => {
    partyStatusWindow = null;
  });
  return true;
}

ipcMain.handle('helper:open-party-status', () => {
  return openPartyStatusWindow();
});

ipcMain.handle('helper:set-party-status-ontop', (_event, onTop) => {
  if (partyStatusWindow && !partyStatusWindow.isDestroyed()) {
    partyStatusWindow.setAlwaysOnTop(Boolean(onTop));
    return partyStatusWindow.isAlwaysOnTop();
  }
  return false;
});

ipcMain.handle('wiki:get-meta', () => {
  return {
    theme: (config && config.theme) || 'light',
    slotCount: getSlotCount(),
    dualMode: getSlotCount() >= 2,
    activeSlot: normalizeSlotId(config && config.activeSlot),
    slot2Active: Boolean(slots[2].view && !slots[2].view.webContents.isDestroyed()),
    slot3Active: Boolean(slots[3].view && !slots[3].view.webContents.isDestroyed()),
    slot4Active: Boolean(slots[4].view && !slots[4].view.webContents.isDestroyed()),
    dict: getMergedExactDict(),
    cache: translationCache,
  };
});

// Keep synthesized names local to this snapshot. A later official full name takes precedence.
function wikiUnitNames(data) {
  const dict = getMergedExactDict();
  const names = Object.create(null);
  const lookup = key => Object.hasOwn(dict, key) ? dict[key] : '';
  for (const unit of [...(data?.characters || []), ...(data?.summons || [])]) {
    const raw = String(unit?.name || '').trim();
    if (!raw || names[raw]) continue;
    const key = raw.normalize('NFKC').replace(/\s+/g, ' ');
    const full = lookup(raw) || lookup(key);
    if (full) {
      names[raw] = full;
      continue;
    }
    // JP variants often add a new title to an existing translated unit name.
    const fields = key.split(' ');
    for (let i = 1; i < fields.length; i++) {
      const base = fields.slice(i).join(' ');
      const name = lookup(base);
      if (!name || name === base) continue;
      const title = fields.slice(0, i).join(' ');
      names[raw] = (lookup(title) || toSimplifiedZh(title)) + ' ' + name;
      break;
    }
  }
  return names;
}

ipcMain.handle('wiki:get-data', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    const data = await execInEngine(target, 'window.__CS_HELPER__.getWikiData()');
    if (data && data.assetHostUrl) {
      try {
        slots[target].wikiAssetOrigin = new URL(data.assetHostUrl).origin;
      } catch {}
    }
    if (data && data.account) {
      recordAssetHistorySnapshot(target, {
        freeGem: data.account.freeGem,
        totalGem: data.account.totalGem,
        level: data.account.level,
        charOwned: data.account.charOwned,
        summonOwned: data.account.summonOwned,
      });
    }
    const region = getSlotRegion(target);
    updateRegionalDualSnapshot(target, { wikiData: data });
    const history = (loadAssetHistory()[String(target)] || [])
      .filter((x) => x && (!x.region || x.region === region))
      .slice(-30);
    return { ok: true, slotId: target, data, history, region,
      unitNames: region === 'jp' ? wikiUnitNames(data) : {},
      autoTranslateNames: region === 'jp' && config.cnPatchEnabled && config.cnProvider === 'free',
      canTranslate: config.cnProvider !== 'offline',
    };
  } catch (err) {
    return { ok: false, slotId: target, error: err.message || String(err) };
  }
});

ipcMain.handle('wiki:quick-mine', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const busy = getSlotBusyBlockReason(target, '剧情挖矿');
  if (busy) {
    return { ok: false, busy: true, blocked: true, error: busy };
  }
  Promise.resolve(executeStoryMiningFlow(target)).catch((err) => {
    addLog('warn', (err && err.message) || String(err), target);
  });
  return { ok: true, message: `已启动账号 ${target} 一键剧情挖矿，可在主界面查看进度` };
});

ipcMain.handle('wiki:preview-upgrade', async (_event, slotId, kind, unitId, expectedAccountFingerprint) => {
  const target = normalizeSlotId(slotId);
  try {
    const opts = expectedAccountFingerprint ? { expectedAccountFingerprint: String(expectedAccountFingerprint) } : {};
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.previewWikiUpgrade(${JSON.stringify(kind)}, ${JSON.stringify(Number(unitId) || 0)}, ${JSON.stringify(opts)})`
    );
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('wiki:preview-breakthrough', async (_event, slotId, kind, unitId, expectedAccountFingerprint) => {
  const target = normalizeSlotId(slotId);
  try {
    const opts = expectedAccountFingerprint ? { expectedAccountFingerprint: String(expectedAccountFingerprint) } : {};
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.previewWikiBreakthrough(${JSON.stringify(kind)}, ${JSON.stringify(Number(unitId) || 0)}, ${JSON.stringify(opts)})`
    );
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('wiki:upgrade-unit', async (_event, slotId, kind, unitId, expectedAccountFingerprint) => {
  const target = normalizeSlotId(slotId);
  return withSlotActionLock(target, 'wiki', '正在强化单位…', async () => {
    const gemSnap = getSlotGemSnapshot(target);
    try {
      const opts = expectedAccountFingerprint ? { expectedAccountFingerprint: String(expectedAccountFingerprint) } : {};
      const res = await execInEngine(
        target,
        `window.__CS_HELPER__.upgradeSingleUnit(${JSON.stringify(kind)}, ${JSON.stringify(Number(unitId) || 0)}, ${JSON.stringify(opts)})`
      );
      await pollSingleSlotState(target);
      if (checkGemCircuitBreaker(target, gemSnap, '强化单位')) {
        return { ok: false, error: '检测到神绊石异常下降，已紧急停止强化', ...(res || {}) };
      }
      if (res && res.upgraded) recordDailyStat({ unitsUpgraded: res.upgraded });
      const isUnconfirmed = res?.status === 'unconfirmed' || res?.status === 'overcharged' || Boolean(res?.overcharged);
      if (isUnconfirmed) {
        const reason = (res && res.summary) || '强化单位回执未确认';
        pauseSlotGuard(target, reason);
        recordSlotFault(target, reason, '强化单位');
      } else if (res?.status === 'failed') {
        recordSlotFault(target, (res && res.summary) || '强化单位失败', '强化单位');
      }
      const isFailureStatus = !res || ['unconfirmed', 'blocked', 'overcharged', 'failed', 'stopped'].includes(res.status) || Boolean(res.overcharged);
      if (res && res.summary) addLog(res.status === 'done' ? 'success' : (isFailureStatus ? 'warn' : 'info'), res.summary, target);
      return { ...(res || {}), ok: !isFailureStatus };
    } catch (err) {
      const msg = (err && err.message) || String(err);
      await pollSingleSlotState(target).catch(() => {});
      checkGemCircuitBreaker(target, gemSnap, '强化单位');
      checkFatalErrorAndPause(target, msg, '强化单位');
      return { ok: false, error: msg };
    }
  });
});

ipcMain.handle('wiki:breakthrough-unit', async (_event, slotId, kind, unitId, expectedAccountFingerprint) => {
  const target = normalizeSlotId(slotId);
  return withSlotActionLock(target, 'wiki', '正在执行碎片突破…', async () => {
    const gemSnap = getSlotGemSnapshot(target);
    try {
      const opts = expectedAccountFingerprint ? { expectedAccountFingerprint: String(expectedAccountFingerprint) } : {};
      const res = await execInEngine(
        target,
        `window.__CS_HELPER__.exceedLimitByPiece(${JSON.stringify(kind)}, ${JSON.stringify(Number(unitId) || 0)}, ${JSON.stringify(opts)})`
      );
      await pollSingleSlotState(target);
      if (checkGemCircuitBreaker(target, gemSnap, '碎片突破')) {
        return { ok: false, error: '检测到神绊石异常下降，已紧急停止碎片突破', ...(res || {}) };
      }
      if (res && res.broken) recordDailyStat({ unitsBroken: res.broken });
      const goldCost = Number(res?.goldCost ?? res?.goldSpent) || 0;
      if (goldCost > 0) {
        recordSlotDailyConsumption(target, 'gold', goldCost, 'wiki_breakthrough', (res && res.summary) || '碎片突破');
      }
      const isUnconfirmed = res?.status === 'unconfirmed' || res?.status === 'overcharged' || Boolean(res?.overcharged);
      if (isUnconfirmed) {
        const reason = (res && res.summary) || '碎片突破回执未确认';
        pauseSlotGuard(target, reason);
        recordSlotFault(target, reason, '碎片突破');
      } else if (res?.status === 'failed') {
        recordSlotFault(target, (res && res.summary) || '碎片突破失败', '碎片突破');
      }
      const isFailureStatus = !res || ['unconfirmed', 'blocked', 'overcharged', 'failed', 'stopped'].includes(res.status) || Boolean(res.overcharged);
      if (res && res.summary) addLog(res.status === 'done' ? 'success' : (isFailureStatus ? 'warn' : 'info'), res.summary, target);
      return { ...(res || {}), ok: !isFailureStatus };
    } catch (err) {
      const msg = (err && err.message) || String(err);
      await pollSingleSlotState(target).catch(() => {});
      checkGemCircuitBreaker(target, gemSnap, '碎片突破');
      checkFatalErrorAndPause(target, msg, '碎片突破');
      return { ok: false, error: msg };
    }
  });
});

ipcMain.handle('wiki:breakthrough-all', async (_event, slotId, list, expectedAccountFingerprint) => {
  const target = normalizeSlotId(slotId);
  const items = Array.isArray(list) ? list : [];
  return withSlotActionLock(target, 'wiki', `正在批量突破 (${items.length} 项)…`, async () => {
    const startEdition = getSlotEdition(target);
    const startEpoch = slots[target].cacheEpoch || 0;
    const startStopSeq = slots[target].stopSeq || 0;
    let gemSnap = getSlotGemSnapshot(target);
    let doneCount = 0;
    let failedCount = 0;
    let aborted = false;
    const summaries = [];
    const errors = [];
    const modified = [];
    const failed = [];
    const opts = expectedAccountFingerprint ? { expectedAccountFingerprint: String(expectedAccountFingerprint) } : {};
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx];
      if (
        slots[target].runningState.stopping ||
        getSlotEdition(target) !== startEdition ||
        (slots[target].cacheEpoch || 0) !== startEpoch ||
        (slots[target].stopSeq || 0) !== startStopSeq
      ) {
        aborted = true;
        addLog('warn', '检测到停止指令或区服切换，已安全中止剩余批量突破', target);
        break;
      }
      slots[target].runningState.progressText = `正在批量突破 (${idx + 1}/${items.length})…`;
      pushState();
      const label = it.name || `${it.kind === 'summon' ? '神器' : '魂友'} #${it.id}`;
      try {
        const res = await execInEngine(
          target,
          `window.__CS_HELPER__.exceedLimitByPiece(${JSON.stringify(it.kind)}, ${JSON.stringify(Number(it.id) || 0)}, ${JSON.stringify(opts)})`
        );
        await pollSingleSlotState(target);
        const gemTripped = checkGemCircuitBreaker(target, gemSnap, `批量突破「${label}」`);
        gemSnap = getSlotGemSnapshot(target) || gemSnap;
        const goldCost = Number(res?.goldCost ?? res?.goldSpent) || 0;
        if (goldCost > 0) {
          recordSlotDailyConsumption(target, 'gold', goldCost, 'wiki_breakthrough', `${label} 碎片突破`);
        }
        if (gemTripped) {
          failedCount++;
          const msg = `${label} 触发神绊石安全熔断`;
          errors.push(msg);
          failed.push({ kind: it.kind, id: it.id, name: label, error: msg });
          aborted = true;
          break;
        }
        if (res && res.status === 'done' && res.broken) {
          doneCount += res.broken;
          summaries.push(res.summary);
          modified.push({ kind: it.kind, id: it.id, name: label, summary: res.summary });
          addLog('success', res.summary, target);
        } else if (res && (res.status === 'unconfirmed' || res.status === 'overcharged' || res.overcharged)) {
          failedCount++;
          const msg = res.summary || `${label} 回执异常`;
          pauseSlotGuard(target, msg);
          recordSlotFault(target, msg, '批量突破');
          errors.push(msg);
          failed.push({ kind: it.kind, id: it.id, name: label, error: msg });
          addLog('warn', `批量突破未确认，已停止剩余突破：${msg}`, target);
          aborted = true;
          break;
        } else if (res && res.status === 'stopped') {
          failedCount++;
          const msg = res.summary || `${label} 已停止`;
          errors.push(msg);
          failed.push({ kind: it.kind, id: it.id, name: label, error: msg });
          addLog('warn', msg, target);
          aborted = true;
          break;
        } else {
          failedCount++;
          const msg = (res && res.summary) || `${label} 未满足突破条件`;
          if (res?.status === 'failed') recordSlotFault(target, msg, '批量突破');
          errors.push(msg);
          failed.push({ kind: it.kind, id: it.id, name: label, error: msg });
          addLog(res?.status === 'failed' ? 'error' : 'info', msg, target);
        }
      } catch (err) {
        failedCount++;
        const msg = (err && err.message) || String(err);
        await pollSingleSlotState(target).catch(() => {});
        checkGemCircuitBreaker(target, gemSnap, `批量突破「${label}」`);
        gemSnap = getSlotGemSnapshot(target) || gemSnap;
        checkFatalErrorAndPause(target, msg, '批量突破');
        errors.push(msg);
        failed.push({ kind: it.kind, id: it.id, name: label, error: msg });
        addLog('error', `批量突破失败：${msg}`, target);
        if (
          (typeof DispatchStoppedError === 'function' && err instanceof DispatchStoppedError) ||
          FATAL_SESSION_OR_MAINT_RE.test(msg) ||
          /账号已切换|战斗|battle|超时|timeout|拒绝|rejected|未确认|中断|destroyed|disposed/i.test(msg)
        ) {
          aborted = true;
          break;
        }
      }
      await interruptibleSleep(target, 220);
    }
    if (doneCount > 0) recordDailyStat({ unitsBroken: doneCount });
    if (items.length > 0 && failedCount === items.length) {
      return { ok: false, doneCount, failedCount, aborted, summaries, modified, failed, error: errors[0] || '全部突破失败' };
    }
    return { ok: failedCount === 0 && !aborted, doneCount, failedCount, aborted, summaries, modified, failed, error: errors[0] || '' };
  });
});

ipcMain.handle('wiki:get-schedule', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    const data = await execInEngine(target, 'window.__CS_HELPER__.getUpdateAndScheduleArchive()');
    if (data && data.assetHostUrl) {
      try {
        const origin = new URL(data.assetHostUrl).origin;
        if (slots[target]) slots[target].wikiAssetOrigin = origin;
      } catch {}
    }
    updateRegionalDualSnapshot(target, { scheduleData: data });
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
});

ipcMain.handle('wiki:get-dual-compare', async (_event, slotId, options = {}) => {
  const target = normalizeSlotId(slotId || config.activeSlot);
  let snaps = loadDualSnapshots();
  const targetRegion = getSlotRegion(target);

  const onlineSlots = getVisibleSlots().map((sid) => ({
    slotId: sid,
    region: getSlotRegion(sid),
    edition: getSlotEdition(sid),
    connected: Boolean(slots[sid].engine && slots[sid].engine.connected),
    inGame: Boolean(slots[sid].engine && slots[sid].engine.place && slots[sid].engine.place.inGame),
  }));

  // Auto-backfill legacy snapshots that lacked iconUrl/attrLabel when a slot for that region is online
  for (const rg of ['jp', 'tw']) {
    const snap = snaps[rg];
    const missingIcons =
      snap &&
      Array.isArray(snap.characters) &&
      snap.characters.length > 0 &&
      !snap.characters.some((u) => u && u.iconUrl);
    if (!missingIcons) continue;
    const online = onlineSlots.find((s) => s.region === rg && s.connected);
    if (!online) continue;
    try {
      const wikiData = await execInEngine(online.slotId, 'window.__CS_HELPER__.getWikiData()');
      if (wikiData && Array.isArray(wikiData.characters) && wikiData.characters.length > 0) {
        if (wikiData.assetHostUrl) {
          try {
            slots[online.slotId].wikiAssetOrigin = new URL(wikiData.assetHostUrl).origin;
          } catch {}
        }
        updateRegionalDualSnapshot(online.slotId, { wikiData });
        snaps = loadDualSnapshots();
      }
    } catch {}
  }

  const history = (loadAssetHistory()[String(target)] || [])
    .filter((x) => x && (!x.region || x.region === targetRegion))
    .slice(-60);
  const incomeEstimate = estimateDailyGemIncome(history);
  const comparison = computeDualServerComparison(snaps.jp, snaps.tw, {
    overrideLagDays: options && options.overrideLagDays,
    translateName: translateDualJpName,
  });

  return {
    ok: true,
    slotId: target,
    targetRegion,
    onlineSlots,
    jpAccountSummary: snaps.jp ? snaps.jp.accountSummary : null,
    twAccountSummary: snaps.tw ? snaps.tw.accountSummary : null,
    incomeEstimate,
    history: history.slice(-30),
    comparison,
  };
});

ipcMain.handle('wiki:sync-dual-snapshots', async (_event, preferredSlotId) => {
  const visible = getVisibleSlots();
  const syncedRegions = [];
  const errors = [];

  const pickBestSlotForRegion = (region) => {
    const pref = normalizeSlotId(preferredSlotId || config.activeSlot);
    if (getSlotRegion(pref) === region && slots[pref].engine && slots[pref].engine.connected) return pref;
    return visible.find((sid) => getSlotRegion(sid) === region && slots[sid].engine && slots[sid].engine.connected) || 0;
  };

  for (const region of ['jp', 'tw']) {
    const sid = pickBestSlotForRegion(region);
    if (!sid) continue;
    try {
      const [wikiData, scheduleData] = await Promise.all([
        execInEngine(sid, 'window.__CS_HELPER__.getWikiData()'),
        execInEngine(sid, 'window.__CS_HELPER__.getUpdateAndScheduleArchive()').catch(() => null),
      ]);
      if (wikiData && wikiData.assetHostUrl) {
        try {
          slots[sid].wikiAssetOrigin = new URL(wikiData.assetHostUrl).origin;
        } catch {}
      }
      if (wikiData && wikiData.account) {
        recordAssetHistorySnapshot(sid, {
          freeGem: wikiData.account.freeGem,
          totalGem: wikiData.account.totalGem,
          level: wikiData.account.level,
          charOwned: wikiData.account.charOwned,
          summonOwned: wikiData.account.summonOwned,
        });
      }
      updateRegionalDualSnapshot(sid, { wikiData, scheduleData });
      syncedRegions.push({ region, slotId: sid });
    } catch (err) {
      errors.push(`${region === 'jp' ? '日服' : '台服'}(号${sid})：${(err && err.message) || err}`);
    }
  }

  return {
    ok: syncedRegions.length > 0,
    syncedRegions,
    errors,
  };
});

ipcMain.handle('helper:reset-daily-quota', async (_event, slotId) => {
  const target = normalizeSlotId(slotId || config.activeSlot);
  if (slots[target].runningState.running) {
    return { ok: false, error: '当前账号正在运行任务，请先停止后再清零今日配额记录' };
  }
  const { accountKey, region } = getSlotAccountLedgerKey(target);
  const store = loadDailyLedger();
  if (!dailyLedgerState.ok && dailyLedgerState.status === 'corrupt') {
    return { ok: false, error: dailyLedgerState.error || '每日账本文件已损坏，请先核对备份文件后再操作' };
  }
  const row = getOrCreateDailyUsage(store, accountKey, region);
  const prevBackup = {
    apPotions: row.apPotions,
    bpPotions: row.bpPotions,
    skipTickets: row.skipTickets,
    gold: row.gold,
    events: Array.isArray(row.events) ? row.events.slice() : [],
  };
  row.apPotions = 0;
  row.bpPotions = 0;
  row.skipTickets = 0;
  row.gold = 0;
  row.events = [];
  const prevPending = store.accounts?.[accountKey]?.pendingOps
    ? { ...store.accounts[accountKey].pendingOps }
    : {};
  clearPendingConsumption(store, accountKey);
  if (!saveDailyLedger()) {
    Object.assign(row, prevBackup);
    if (store.accounts?.[accountKey]) store.accounts[accountKey].pendingOps = prevPending;
    pushState();
    return { ok: false, error: dailyLedgerState.error || '保存每日配额账本失败，未清零' };
  }
  pushState();
  return { ok: true };
});

ipcMain.handle('wiki:get-ledger-and-gacha', async (_event, slotId) => {
  const target = normalizeSlotId(slotId || config.activeSlot);
  const frame = findGameClientFrame(target);
  if (frame) await pumpSlotGachaRecords(target, frame);
  const { accountKey, region } = getSlotAccountLedgerKey(target);
  const ledger = getSlotDailyQuotaSummary(target);
  const gacha = summarizeGachaHistory(loadGachaHistory(), accountKey);
  return {
    ok: true,
    slotId: target,
    region,
    accountKey,
    ledger,
    gacha,
  };
});

ipcMain.handle('wiki:add-manual-gacha', async (_event, slotId, payload = {}) => {
  const target = normalizeSlotId(slotId || config.activeSlot);
  const { accountKey } = getSlotAccountLedgerKey(target);
  const store = loadGachaHistory();
  const rec = appendGachaRecord(store, accountKey, {
    ...payload,
    source: 'manual',
    ts: payload.date ? Date.parse(payload.date + 'T12:00:00') || Date.now() : Date.now(),
  });
  if (!rec) return { ok: false, error: '抽卡记录参数无效' };
  saveGachaHistory();
  return { ok: true, record: rec, gacha: summarizeGachaHistory(store, accountKey) };
});

ipcMain.handle('wiki:delete-gacha-record', async (_event, slotId, recordId) => {
  const target = normalizeSlotId(slotId || config.activeSlot);
  const { accountKey } = getSlotAccountLedgerKey(target);
  const store = loadGachaHistory();
  const list = store.accounts && Array.isArray(store.accounts[accountKey]) ? store.accounts[accountKey] : [];
  const next = list.filter((x) => x && x.id !== String(recordId || ''));
  if (next.length === list.length) return { ok: false, error: '未找到指定记录' };
  store.accounts[accountKey] = next;
  saveGachaHistory();
  return { ok: true, gacha: summarizeGachaHistory(store, accountKey) };
});

ipcMain.handle('wiki:export-gacha-csv', async (_event, slotId) => {
  const target = normalizeSlotId(slotId || config.activeSlot);
  const { accountKey, region } = getSlotAccountLedgerKey(target);
  const store = loadGachaHistory();
  const records = (store.accounts && Array.isArray(store.accounts[accountKey]) ? store.accounts[accountKey] : [])
    .slice()
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));
  const csv = exportGachaCsv(records);
  const defaultName = `神绊抽卡记录-${region === 'jp' ? '日服' : '台服'}-号${target}-${getTodayDateStr()}.csv`;
  const saveRes = await dialog.showSaveDialog({
    title: '导出本地抽卡记录 (CSV)',
    defaultPath: path.join(app.getPath('downloads'), defaultName),
    filters: [{ name: 'CSV 表格', extensions: ['csv'] }],
  });
  if (saveRes.canceled || !saveRes.filePath) return { ok: false, canceled: true };
  fs.writeFileSync(saveRes.filePath, csv, 'utf8');
  return { ok: true, filePath: saveRes.filePath, count: records.length };
});

ipcMain.handle('wiki:preview-event-exchange', async (_event, slotId, exchangeId, itemsReq, expectedAccountFingerprint, reserveTokens = 0) => {
  const target = normalizeSlotId(slotId || config.activeSlot);
  try {
    const opts = {
      ...(expectedAccountFingerprint ? { expectedAccountFingerprint: String(expectedAccountFingerprint) } : {}),
      reserveTokens: Math.max(0, Math.floor(Number(reserveTokens) || 0)),
    };
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.previewEventExchange(${JSON.stringify(Number(exchangeId) || 0)}, ${JSON.stringify(itemsReq || [])}, ${JSON.stringify(opts)})`
    );
    return { ok: true, preview: res };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
});

ipcMain.handle('wiki:run-event-exchange', async (_event, slotId, payload = {}) => {
  const target = normalizeSlotId(slotId || config.activeSlot);
  const busy = getSlotBusyBlockReason(target, '活动商店兑换');
  if (busy) {
    return { ok: false, busy: true, blocked: true, error: busy };
  }
  let runToken;
  try {
    runToken = beginSlotRun(target, 'exchange', '正在安全核对并兑换活动商店道具…');
  } catch (err) {
    return { ok: false, busy: true, error: (err && err.message) || String(err) };
  }
  const gemSnap = getSlotGemSnapshot(target);
  try {
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.runEventExchange(${JSON.stringify(payload || {})})`
    );
    await pollSingleSlotState(target);
    if (checkGemCircuitBreaker(target, gemSnap, '活动商店兑换')) {
      return { ok: false, error: '检测到神绊石异常下降，已紧急停止活动商店兑换', result: res };
    }
    const isUnconfirmed = res?.status === 'unconfirmed' || res?.status === 'overcharged' || Boolean(res?.overcharged);
    if (isUnconfirmed) {
      const reason = (res && res.summary) || '活动商店兑换回执未确认';
      pauseSlotGuard(target, reason);
      recordSlotFault(target, reason, '活动商店兑换');
      addLog('warn', `🛒 ${reason}`, target);
      return { ok: false, error: reason, result: res };
    }
    if (res && res.status === 'done') {
      addLog('success', `🛒 ${res.summary}`, target);
      return { ok: true, result: res };
    }
    if (res?.status === 'failed') {
      recordSlotFault(target, (res && res.summary) || '活动商店兑换失败', '活动商店兑换');
    }
    if (res && res.summary) {
      addLog('warn', `🛒 ${res.summary}`, target);
    }
    return { ok: false, error: (res && res.summary) || '活动商店兑换未完成', result: res };
  } catch (err) {
    const msg = (err && err.message) || String(err);
    await pollSingleSlotState(target).catch(() => {});
    checkGemCircuitBreaker(target, gemSnap, '活动商店兑换');
    checkFatalErrorAndPause(target, msg, '活动商店兑换');
    addLog('error', `活动商店兑换异常：${msg}`, target);
    return { ok: false, error: msg };
  } finally {
    await finishSlotRun(target, runToken);
    pushState();
  }
});

ipcMain.handle('wiki:get-gacha-detail', async (_event, slotId, gachaId) => {
  const target = normalizeSlotId(slotId);
  try {
    const detail = await execInEngine(
      target,
      `window.__CS_HELPER__.getGachaPoolDetail(${JSON.stringify(Number(gachaId) || 0)})`
    );
    return { ok: true, detail };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
});

ipcMain.handle('wiki:get-notice-detail', async (_event, slotId, noticeId, fallbackUrl) => {
  const target = normalizeSlotId(slotId);
  try {
    const detail = await execInEngine(
      target,
      `window.__CS_HELPER__.getNoticeDetail(${JSON.stringify(Number(noticeId) || 0)})`
    );
    const out = detail && typeof detail === 'object' ? { ...detail } : { id: Number(noticeId) || 0, bodyText: '', detailUrl: '', images: [] };
    const pageUrl = String(out.detailUrl || fallbackUrl || '').trim();
    if ((!out.bodyText || out.bodyText.length < 20) && pageUrl) {
      try {
        const parsed = new URL(pageUrl);
        const allowedOrigin = slots[target] && slots[target].wikiAssetOrigin;
        if (isAllowedWikiAssetUrl(parsed, allowedOrigin)) {
          const rg = String(getSlotEdition(target) || '').startsWith('jp') ? 'jp' : 'tw';
          const netSession = await getAnonymousProxySession(rg);
          const fetchFn = netSession && typeof netSession.fetch === 'function' ? netSession.fetch.bind(netSession) : electronNet.fetch;
          const res = await fetchFn(pageUrl, { method: 'GET', credentials: 'omit' });
          if (res && res.ok) {
            const html = await res.text();
            const imgs = Array.isArray(out.images) ? [...out.images] : [];
            const imgMatches = html.match(/<img[^>]+src=["']([^"']+)["']/gi) || [];
            for (const m of imgMatches) {
              const sm = m.match(/src=["']([^"']+)["']/i);
              if (!sm || !sm[1]) continue;
              try {
                const absUrl = new URL(sm[1], pageUrl);
                if (isAllowedWikiAssetUrl(absUrl, allowedOrigin) && !imgs.includes(absUrl.href)) imgs.push(absUrl.href);
              } catch {}
            }
            const text = html
              .replace(/<script[\s\S]*?<\/script>/gi, '')
              .replace(/<style[\s\S]*?<\/style>/gi, '')
              .replace(/<br\s*\/?>/gi, '\n')
              .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
              .replace(/<[^>]+>/g, '')
              .replace(/&nbsp;/g, ' ')
              .replace(/&amp;/g, '&')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .replace(/&quot;/g, '"')
              .replace(/[ \t]+\n/g, '\n')
              .replace(/\n{3,}/g, '\n\n')
              .trim();
            if (text.length > (out.bodyText || '').length) out.bodyText = text.slice(0, 6000);
            out.images = imgs.slice(0, 12);
          }
        }
      } catch {}
    }
    return { ok: true, detail: out };
  } catch (err) {
    return { ok: false, error: (err && err.message) || String(err) };
  }
});

ipcMain.handle('wiki:locate', async (_event, slotId) => {
  const slot = normalizeSlotId(slotId);
  try {
    const target = await execInEngine(slot, 'window.__CS_HELPER__.locateWikiTarget()');
    if (!['character','summon','equipment'].includes(target?.kind) ||
        !Number.isSafeInteger(target.id) || target.id <= 0) throw new Error('未找到当前详情');
    return { ok: true, target: {kind: target.kind, id: target.id} };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('wiki:get-detail', async (_event, slotId, kind, id) => {
  const target = normalizeSlotId(slotId);
  try {
    const detail = await execInEngine(
      target,
      `window.__CS_HELPER__.getWikiDetail(${JSON.stringify(kind)}, ${JSON.stringify(Number(id) || 0)})`
    );
    return { ok: true, detail };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('wiki:search-effect', async (_event, slotId, query) => {
  const target = normalizeSlotId(slotId);
  try {
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.searchWikiByEffect(${JSON.stringify(String(query || ''))})`
    );
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message || String(err), results: [] };
  }
});

ipcMain.handle('wiki:find-drops', async (_event, slotId, itemType, itemId) => {
  const target = normalizeSlotId(slotId);
  try {
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.findWikiDrops(${JSON.stringify(Number(itemType) || 0)}, ${JSON.stringify(Number(itemId) || 0)})`
    );
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message || String(err), sources: [] };
  }
});

ipcMain.handle('wiki:translate-texts', async (_event, texts, options) => {
  if (options?.automatic && (!config.cnPatchEnabled || config.cnProvider !== 'free')) {
    return { ok: false, map: {}, newlyTranslated: 0 };
  }
  const list = Array.isArray(texts) ? [...new Set(texts.map((x) => String(x || '').trim()).filter(Boolean))] : [];
  if (list.length === 0) return { ok: true, map: {}, newlyTranslated: 0 };
  const resultMap = {};
  const needFetch = [];
  const dict = getMergedExactDict();
  for (const t of list) {
    if (Object.hasOwn(dict, t)) resultMap[t] = dict[t];
    else if (Object.hasOwn(translationCache, t) && translationCache[t] !== t) resultMap[t] = translationCache[t];
    else needFetch.push(t);
  }
  if (needFetch.length > 0 && config.cnProvider === 'offline') {
    return {
      ok: false,
      map: resultMap,
      newlyTranslated: 0,
      error: '当前为「仅离线词典」模式，请在顶栏「网络」中开启在线补翻',
    };
  }
  let newlyTranslated = 0;
  if (needFetch.length > 0) {
    try {
      const batch = needFetch.slice(0, 60);
      const translated =
        config.cnProvider === 'openai'
          ? await translateBatchOpenAI(batch)
          : await translateBatchFree(batch);
      for (const [k, v] of Object.entries(translated || {})) {
        if (typeof v === 'string' && v.trim()) {
          translationCache[k] = v.trim();
          resultMap[k] = v.trim();
          newlyTranslated++;
        }
      }
      if (newlyTranslated > 0) scheduleSaveTranslationCache();
      if (newlyTranslated === 0 && batch.length > 0) {
        return {
          ok: false,
          map: resultMap,
          newlyTranslated: 0,
          error: '在线翻译未返回结果，请检查代理网络',
        };
      }
    } catch (err) {
      return { ok: false, map: resultMap, newlyTranslated, error: err.message || String(err) };
    }
  }
  return { ok: true, map: resultMap, newlyTranslated };
});

const WIKI_ICON_CACHE_LIMIT = 400;
let wikiIconCacheEpoch = 0;
const wikiIconCache = new Map();
const _rawWikiIconCacheClear = wikiIconCache.clear.bind(wikiIconCache);
wikiIconCache.clear = () => {
  wikiIconCacheEpoch++;
  return _rawWikiIconCacheClear();
};
ipcMain.handle('wiki:get-icon', async (_event, rawUrl, slotId, regionHint) => {
  const target = normalizeSlotId(slotId);
  const allowedWikiAssetOrigin = slots[target].wikiAssetOrigin;
  const url = String(rawUrl || '').trim();
  let parsed = null;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!isAllowedWikiAssetUrl(parsed, allowedWikiAssetOrigin)) {
    return null;
  }
  const rg =
    regionHint === 'jp' || regionHint === 'tw'
      ? regionHint
      : String(getSlotEdition(target) || '').startsWith('jp')
        ? 'jp'
        : 'tw';
  const cacheKey = rg + ':' + url;
  if (wikiIconCache.has(cacheKey)) {
    const hit = wikiIconCache.get(cacheKey);
    wikiIconCache.delete(cacheKey);
    wikiIconCache.set(cacheKey, hit);
    return hit;
  }
  const reqEpoch = wikiIconCacheEpoch;
  try {
    // Privacy guard: fetch public game icons/illustrations via an anonymous cookie-free session, never the account's game session
    const netSession = await getAnonymousProxySession(rg);
    const fetchFn = netSession && typeof netSession.fetch === 'function' ? netSession.fetch.bind(netSession) : electronNet.fetch;
    const res = await fetchFn(url, {
      method: 'GET',
      credentials: 'omit',
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const mime = (res.headers.get('content-type') || 'image/png').split(';')[0].trim().toLowerCase();
    if (!buf.length || !/^image\/(?:png|jpeg|jpg|webp|gif|avif|bmp|x-icon)$/i.test(mime)) return null;
    const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    if (reqEpoch !== wikiIconCacheEpoch) return null;
    // Large illustrations belong to the active detail view, not the thumbnail cache.
    if (buf.length > 256 * 1024 || url.includes('/stand/')) return dataUrl;
    while (wikiIconCache.size >= WIKI_ICON_CACHE_LIMIT) {
      const firstKey = wikiIconCache.keys().next().value;
      wikiIconCache.delete(firstKey);
    }
    wikiIconCache.set(cacheKey, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
});

if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') {
  app.setAppUserModelId('com.cravesaga.dual.helper');
}

function registerGlobalStopShortcut() {
  try {
    if (!globalShortcut || typeof globalShortcut.register !== 'function') return;
    const accel = (config && config.globalStopShortcut) || 'CommandOrControl+Shift+S';
    globalShortcut.unregisterAll();
    globalShortcut.register(accel, () => {
      stopAllRunningSlots(`全局快捷键 ${accel}`);
    });
  } catch {}
}

app.whenReady().then(async () => {
  loadTranslationCache();
  await createMainWindow();
  registerGlobalStopShortcut();
});

app.on('will-quit', () => {
  try {
    if (globalShortcut && typeof globalShortcut.unregisterAll === 'function') {
      globalShortcut.unregisterAll();
    }
  } catch {}
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    void createMainWindow();
  }
});
