'use strict';

const {
  app,
  BrowserWindow,
  WebContentsView,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  net: electronNet,
  Notification,
  screen,
  session,
  shell,
  powerSaveBlocker,
} = require('electron');
const net = require('net');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { createUpdater, getRuntimeInfo, markRuntimeHealthy } = require('./updater');
const { createAssetCacheManager } = require('./asset-cache');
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
  EROLABS_PRESET_LIST,
  DEFAULT_ENTRY_URL,
  SLOT_PARTITIONS,
  ALLOWED_POPUP_HOST_RE,
  EROLABS_HOST_RE,
  GAME_CLIENT_URL_RE,
  TW_DEFAULT_TASKS,
  normalizeEntryUrl,
  deriveLoginUrl,
} = require('./region-config');

function getGameEntryUrl() {
  return normalizeEntryUrl(config && config.twEntryUrl);
}

function getGameLoginUrl() {
  return deriveLoginUrl(getGameEntryUrl());
}

function getEditionLabel() {
  return 'EROLABS 台服网页版';
}

const ALL_SLOTS = [1, 2, 3];

const TOPBAR_HEIGHT = 48;
const DUAL_BAR_HEIGHT = 34;
const DUAL_DIVIDER_WIDTH = 2;
const PANEL_WIDTH = 416;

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
  onlyZeroAp: false,
  apReserve: 0,
  dailyUseApPotion: false,
  maxApPotions: 5,
  deckId: 0,
  allowSkipTickets: false,
  harvestAutoReceive: true,
  harvestAutoReplant: true,
  claimEventMissions: true,
  allowApOverflow: false,
  skipPresentStamina: true,

  // Story mining options
  miningCategories: ['character', 'summon', 'main', 'side', 'event'],
  miningLimit: 25,

  // Quest auto-push options
  pushTarget: 'main_normal', // 'main_normal' | 'main_hard' | 'event'
  pushEventId: 0,
  pushMaxStages: 15,
  pushDeckStrategy: 'counter', // 'counter' | 'last' | 'fixed'
  pushDeckId: 0,
  pushUseApPotion: true,
  pushMaxApPotions: 5,

  // RAID auto-farm options
  raidCategory: 'auto', // 'auto' | 'event' | 'regular'
  raidMode: 'rescue', // 'rescue' | 'host' | 'both'
  raidMaxBattles: 20,
  raidDifficulties: [20, 30, 40, 41, 50, 60],
  raidRescueSource: 'all', // 'all' | 'guild' | 'friend'
  raidHostAttr: 0,
  raidAutoRescue: true,
  raidRescueScope: 'all', // 'all' | 'guild' | 'friend'
  raidSwitchTurn: 0, // 0 = fight till end; 1/2/3 = background switch after N turns
  raidDeckStrategy: 'counter', // 'counter' | 'last' | 'fixed'
  raidDeckId: 0,
  raidUseBpPotion: true,
  raidMaxBpPotions: 5,
  raidUseApPotion: true,
  raidMaxApPotions: 3,

  // New Ring Forging (draw & install) options
  ringUnitType: 'character', // 'character' | 'summon'
  ringBookKey: '', // "itemType:itemId"
  ringBatchSize: 50, // 10 | 50 | 100 | 999
  ringMaxDraws: 100,
  ringDrawAll: false,
  ringStopMinRank: 0, // 0 = no stop by rank; 3/4 = stop when rank >= N
  ringStopKeyword: '', // comma-separated effect name keywords to stop on
  equipSaleMaxRarity: 2, // 1=N, 2=N+R (default safe), 3=N+R+SR (never SSR+)
};

const DEFAULT_CONFIG = {
  uiVersion: 22,
  theme: 'light', // 'light' | 'dark'
  twEntryUrl: DEFAULT_ENTRY_URL, // EROLABS TW web entry URL (customizable for mirror domains)
  proxyMode: 'auto', // 'auto' | 'system' | 'direct' | 'custom'
  proxyRules: 'http://127.0.0.1:7897',
  assetCacheEnabled: true, // Local persistent static asset cache shared by dual accounts
  pureCanvas: true,
  rawPageZoom: 1, // Page zoom factor (0.5 - 1.5) when pureCanvas is false (non-pure mode)
  powerSaverMode: false, // 15fps frame-rate cap for multi-account AFK power saving
  dualMode: false,
  slotCount: 1, // 1 = 单开, 2 = 双开, 3 = 三开
  activeSlot: 1,
  muted: false, // Slot 1 mute state (preserved for v1 config compatibility)
  activeTab: 'daily', // 'daily' | 'push' | 'raid' | 'mining' | 'ring' | 'deck'
  deckPresets: [], // Privacy-safe local deck presets (template IDs only, never any Cd)
  cnPatchEnabled: false, // Runtime Cocos UI localization master switch
  cnProvider: 'free', // 'offline' | 'free' | 'openai'
  cnApiBaseUrl: 'https://api.openai.com/v1',
  cnApiKey: '',
  cnApiModel: 'gpt-4o-mini',
  humanizedDelay: true, // Anti-ban randomized pacing between automated requests
  desktopNotifyEnabled: true, // System native desktop notifications when background/minimized
  autoGuardEnabled: false,
  autoGuardIntervalMin: 60, // 30 | 60 | 120 | 180
  autoGuardExpedition: true,
  autoGuardDailyAp: false,
  autoGuardRaidRp: false,
  tasks: { ...DEFAULT_TASKS }, // Slot 1 tasks
  options: { ...DEFAULT_OPTIONS }, // Slot 1 options
  slot2: {
    muted: true, // Default Slot 2 muted so dual BGM never clashes out of the box!
    tasks: { ...DEFAULT_TASKS },
    options: { ...DEFAULT_OPTIONS },
  },
  slot3: {
    muted: true,
    tasks: { ...DEFAULT_TASKS },
    options: { ...DEFAULT_OPTIONS },
  },
};

function makeEmptySnapshot(label = '等待进入 EROLABS 台服游戏页…') {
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
  };
}

let mainWindow = null;
let wikiWindow = null;
let config = null;
let logs = [];
let pollTimer = null;
let blockerId = null;
let autoGuardTimer = null;
let autoGuardNextAt = 0;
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

function getCustomGlossaryPath() {
  return path.join(app.getPath('userData'), 'custom-glossary.json');
}

function loadCustomGlossary() {
  try {
    const raw = JSON.parse(fs.readFileSync(getCustomGlossaryPath(), 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      mergeCustomGlossary(raw);
    }
  } catch {}
}

function loadTranslationCache() {
  loadCustomGlossary();
  try {
    const raw = JSON.parse(fs.readFileSync(getTranslationCachePath(), 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      translationCache = raw;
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

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 12000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Reuse Slot 1's configured proxy session so Google Translate / LLM API works seamlessly behind user's proxy!
    const netSession = session.fromPartition(SLOT_PARTITIONS[1]);
    const fetchFn = netSession && typeof netSession.fetch === 'function' ? netSession.fetch.bind(netSession) : electronNet.fetch;
    const res = await fetchFn(url, { ...options, signal: controller.signal });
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
  const endpoint = /\/chat\/completions$/i.test(baseUrl) ? baseUrl : `${baseUrl}/chat/completions`;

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
  if (!force && ctx.i18nSyncedVersion === i18nConfigRevision && ctx.i18nFrameRef === frame) {
    return;
  }
  try {
    const payload = {
      enabled: Boolean(config.cnPatchEnabled),
      autoTranslate: config.cnProvider !== 'offline',
      exactDict: EXACT_DICT,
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

// Per-account runtime contexts (Slot 1 = 主号, Slot 2 = 副号, Slot 3 = 三号)
const slots = {
  1: {
    id: 1,
    partition: SLOT_PARTITIONS[1],
    sessionConfigured: false,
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
    partition: SLOT_PARTITIONS[2],
    sessionConfigured: false,
    view: null,
    engine: makeEmptySnapshot('点击顶栏「多开」启动账号 2'),
    runningState: makeEmptyRunningState(),
    storyScan: null,
    ringOverview: null,
    deckOverview: null,
    scoreAttackOverview: null,
  },
  3: {
    id: 3,
    partition: SLOT_PARTITIONS[3],
    sessionConfigured: false,
    view: null,
    engine: makeEmptySnapshot('点击顶栏「多开」切换到三开启动账号 3'),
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
  if (n === 3) return 3;
  if (n === 2) return 2;
  if (config.dualMode) return 2;
  return 1;
}

function normalizeSlotId(slotId) {
  if (slotId === 3 || slotId === '3') return 3;
  if (slotId === 2 || slotId === '2') return 2;
  if (slotId === 1 || slotId === '1') return 1;
  const count = getSlotCount();
  const cur = Number(config && config.activeSlot) || 1;
  return cur >= 1 && cur <= count ? cur : 1;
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
  return config;
}

function isSlotMuted(slotId) {
  return Boolean(getSlotProfile(slotId).muted);
}

function setSlotMuted(slotId, val) {
  getSlotProfile(slotId).muted = Boolean(val);
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'helper-config.json');
}

function loadConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(getConfigPath(), 'utf8'));
    const rawSlot2 = raw.slot2 || {};
    const rawSlot3 = raw.slot3 || {};
    const slotCount = [1, 2, 3].includes(Number(raw.slotCount))
      ? Number(raw.slotCount)
      : raw.dualMode
        ? 2
        : 1;
    const rawActive = Number(raw.activeSlot) || 1;
    const merged = {
      ...DEFAULT_CONFIG,
      ...raw,
      uiVersion: 22,
      slotCount,
      dualMode: slotCount >= 2,
      activeSlot: rawActive >= 1 && rawActive <= slotCount ? rawActive : 1,
      tasks: { ...DEFAULT_TASKS, ...(raw.tasks || {}) },
      options: { ...DEFAULT_OPTIONS, ...(raw.options || {}) },
      slot2: {
        muted: rawSlot2.muted !== undefined ? Boolean(rawSlot2.muted) : true,
        tasks: { ...DEFAULT_TASKS, ...(rawSlot2.tasks || {}) },
        options: { ...DEFAULT_OPTIONS, ...(rawSlot2.options || {}) },
      },
      slot3: {
        muted: rawSlot3.muted !== undefined ? Boolean(rawSlot3.muted) : true,
        tasks: { ...DEFAULT_TASKS, ...(rawSlot3.tasks || {}) },
        options: { ...DEFAULT_OPTIONS, ...(rawSlot3.options || {}) },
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
    }
    return merged;
  } catch {
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  }
}

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
    fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2), 'utf8');
  } catch (err) {
    console.error('[config] Failed to save config:', err);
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
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    time: `${hh}:${mm}:${ss}`,
    level,
    slotId: slotId || 0,
    text,
  };
  logs.push(entry);
  if (logs.length > 240) logs = logs.slice(-240);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('helper:log', entry);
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
    ringDraws: 0,
    unitsUpgraded: 0,
    unitsBroken: 0,
  };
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
  const key = String(slotId || 1);
  if (!Array.isArray(hist[key])) hist[key] = [];
  const today = getTodayDateStr();
  const entry = {
    date: today,
    freeGem: Number(snapshot.freeGem ?? snapshot.gem ?? 0),
    totalGem: Number(snapshot.totalGem ?? snapshot.gem ?? 0),
    level: Number(snapshot.level || 0),
    charOwned: snapshot.charOwned !== undefined ? Number(snapshot.charOwned) : undefined,
    summonOwned: snapshot.summonOwned !== undefined ? Number(snapshot.summonOwned) : undefined,
  };
  const existingIdx = hist[key].findIndex((x) => x && x.date === today);
  if (existingIdx >= 0) {
    const prev = hist[key][existingIdx];
    hist[key][existingIdx] = {
      ...prev,
      ...entry,
      charOwned: entry.charOwned !== undefined ? entry.charOwned : prev.charOwned,
      summonOwned: entry.summonOwned !== undefined ? entry.summonOwned : prev.summonOwned,
    };
  } else {
    hist[key].push(entry);
    if (hist[key].length > 30) hist[key] = hist[key].slice(-30);
  }
  try {
    fs.mkdirSync(path.dirname(getAssetHistoryPath()), { recursive: true });
    fs.writeFileSync(getAssetHistoryPath(), JSON.stringify(hist, null, 2), 'utf8');
  } catch {}
}

function buildPublicState() {
  const slotCount = getSlotCount();
  const activeSlot = normalizeSlotId(config.activeSlot);
  const activeCtx = slots[activeSlot];
  const activeProfile = getSlotProfile(activeSlot);

  const slotsMap = {};
  for (const sid of ALL_SLOTS) {
    slotsMap[sid] = {
      id: sid,
      active: Boolean(slots[sid].view && !slots[sid].view.webContents.isDestroyed()),
      muted: isSlotMuted(sid),
      engine: slots[sid].engine,
      runningState: slots[sid].runningState,
    };
  }

  return {
    config: {
      ...config,
      slotCount,
      dualMode: slotCount >= 2,
      activeSlot,
      // Expose active slot's profile at top-level `.muted`, `.tasks`, `.options` so sidebar controls bind seamlessly!
      muted: Boolean(activeProfile.muted),
      tasks: activeProfile.tasks,
      options: activeProfile.options,
    },
    runningState: activeCtx.runningState,
    engine: activeCtx.engine,
    storyScan: activeCtx.storyScan,
    ringOverview: activeCtx.ringOverview,
    deckOverview: activeCtx.deckOverview,
    scoreAttackOverview: activeCtx.scoreAttackOverview,
    i18nStats: {
      dictCount: Object.keys(EXACT_DICT).length + REGEX_RULES.length,
      cacheCount: Object.keys(translationCache).length,
    },
    autoGuardNextAt,
    dailyReport: ensureDailyReport(),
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
      body: String(body || ''),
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

function probeMirrorUrl(url, timeoutMs = 6000) {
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
      const ses = session.fromPartition(SLOT_PARTITIONS[1]);
      req = electronNet.request({ method: 'HEAD', url, session: ses, redirect: 'follow' });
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
  const pickProfile = (p) => ({
    muted: Boolean(p && p.muted),
    tasks: p && p.tasks ? { ...p.tasks } : { ...DEFAULT_TASKS },
    options: p && p.options ? { ...p.options } : { ...DEFAULT_OPTIONS },
  });
  return {
    schema: 'cravesaga-tw-helper-config',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    appVersion: (getRuntimeInfo && getRuntimeInfo().version) || '1.0.0',
    settings: {
      theme: config.theme || 'light',
      twEntryUrl: getGameEntryUrl(),
      proxyMode: config.proxyMode || 'auto',
      proxyRules: config.proxyRules || '',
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
    profiles: {
      1: pickProfile(config),
      2: pickProfile(getSlotProfile(2)),
      3: pickProfile(getSlotProfile(3)),
    },
  };
}

function pushState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('helper:state', buildPublicState());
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

function probeLocalPort(port, timeoutMs = 220) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, '127.0.0.1');
  });
}

async function detectLocalProxyPort() {
  for (const port of [7897, 7890, 10809, 6152, 1087, 10808]) {
    if (await probeLocalPort(port)) return port;
  }
  return null;
}

async function applyProxyToSingleSession(targetSession, announce = false) {
  const mode = config.proxyMode || 'auto';
  if (mode === 'direct') {
    await targetSession.setProxy({ mode: 'direct' });
    if (announce) addLog('info', '网络模式：直连 (Direct)');
    return;
  }
  if (mode === 'custom' && config.proxyRules && config.proxyRules.trim()) {
    await targetSession.setProxy({
      proxyRules: config.proxyRules.trim(),
      proxyBypassRules: 'localhost,127.0.0.1,<local>',
    });
    if (announce) addLog('info', `网络代理已启用：${config.proxyRules.trim()}`);
    return;
  }
  if (mode === 'auto') {
    await targetSession.setProxy({ mode: 'system' });
    const resolved = await targetSession.resolveProxy(getGameEntryUrl()).catch(() => 'DIRECT');
    if (resolved && resolved !== 'DIRECT') {
      if (announce) addLog('info', `已跟随系统代理 (${resolved})`);
      return;
    }
    const localPort = await detectLocalProxyPort();
    if (localPort) {
      const rule = `http://127.0.0.1:${localPort}`;
      await targetSession.setProxy({
        proxyRules: rule,
        proxyBypassRules: 'localhost,127.0.0.1,<local>',
      });
      if (announce) addLog('success', `已自动识别并接入本地代理端口：${rule}`);
      return;
    }
    if (announce) addLog('info', '网络模式：智能自动（未检测到本地 7897/7890 端口，走系统/TUN 路由）');
    return;
  }
  await targetSession.setProxy({ mode: 'system' });
}

async function applyProxyToAllActiveSessions(announce = true) {
  const count = getSlotCount();
  await applyProxyToSingleSession(session.fromPartition(SLOT_PARTITIONS[1]), announce);
  for (const sid of [2, 3]) {
    if (slots[sid].sessionConfigured || slots[sid].view || count >= sid) {
      await applyProxyToSingleSession(session.fromPartition(SLOT_PARTITIONS[sid]), false);
    }
  }
}

function getSlotBounds(slotId) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { x: 0, y: TOPBAR_HEIGHT, width: 470, height: 740 };
  }
  const [contentWidth, contentHeight] = mainWindow.getContentSize();
  const totalGameWidth = Math.max(360, contentWidth - PANEL_WIDTH);
  const count = getSlotCount();

  if (slotId > count) {
    return { x: 0, y: TOPBAR_HEIGHT, width: 0, height: 0, hidden: true };
  }

  if (count === 1) {
    return {
      x: 0,
      y: TOPBAR_HEIGHT,
      width: totalGameWidth,
      height: Math.max(320, contentHeight - TOPBAR_HEIGHT),
      hidden: false,
    };
  }

  // Multi-screen split geometry: 34px account header bar above 2 or 3 side-by-side 9:16 portrait viewports
  const topY = TOPBAR_HEIGHT + DUAL_BAR_HEIGHT;
  const viewHeight = Math.max(300, contentHeight - topY);

  if (count === 2) {
    const w1 = Math.max(220, Math.floor((totalGameWidth - DUAL_DIVIDER_WIDTH) / 2));
    const w2 = Math.max(220, totalGameWidth - DUAL_DIVIDER_WIDTH - w1);
    if (slotId === 1) return { x: 0, y: topY, width: w1, height: viewHeight, hidden: false };
    return { x: w1 + DUAL_DIVIDER_WIDTH, y: topY, width: w2, height: viewHeight, hidden: false };
  }

  // 3-screen split geometry
  const usableW = totalGameWidth - DUAL_DIVIDER_WIDTH * 2;
  const w1 = Math.max(200, Math.floor(usableW / 3));
  const w2 = Math.max(200, Math.floor((usableW - w1) / 2));
  const w3 = Math.max(200, usableW - w1 - w2);
  if (slotId === 1) return { x: 0, y: topY, width: w1, height: viewHeight, hidden: false };
  if (slotId === 2) return { x: w1 + DUAL_DIVIDER_WIDTH, y: topY, width: w2, height: viewHeight, hidden: false };
  return { x: w1 + w2 + DUAL_DIVIDER_WIDTH * 2, y: topY, width: w3, height: viewHeight, hidden: false };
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
          if (!allowedWikiAssetOrigin) allowedWikiAssetOrigin = parsed.origin;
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

    // On EROLABS outer shell, only apply pure-canvas fullscreen when the game iframe is actually present,
    // so EROLABS login / age-check / "Start Game" buttons are never hidden.
    if (EROLABS_HOST_RE.test(url) && frame !== gameFrame) {
      const shouldHideOuter = Boolean(enabled && gameFrame);
      frame.executeJavaScript(`(() => {
        const id = 'cs-helper-pure-outer';
        let style = document.getElementById(id);
        const iframes = [...document.querySelectorAll('iframe')];
        const gameIframe = iframes.find((f) => {
          const src = String(f.src || '');
          return /(crave-saga|cravesaga|c-saga|csaga|game)/i.test(src) || f.id === 'game_frame' || f.name === 'game_frame';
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
          header, footer, nav, aside {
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
    .executeJavaScript('Boolean(window.__CS_HELPER__ && window.__CS_HELPER__.version === "3.0.0-tw.1")', true)
    .catch(() => false);
  if (!alreadyLoaded) {
    await frame.executeJavaScript(ENGINE_BRIDGE_CODE, true);
  }
}

async function applyPowerSaverToSlot(slotId) {
  const frame = findGameClientFrame(slotId);
  if (!frame) return;
  try {
    await ensureEngineBridgeInjected(frame);
    await frame.executeJavaScript(
      `window.__CS_HELPER__ && window.__CS_HELPER__.setPowerSaver(${Boolean(config && config.powerSaverMode)})`,
      true
    );
  } catch {}
}

async function execInEngine(slotId, expression) {
  const frame = findGameClientFrame(slotId);
  if (!frame) {
    throw new Error(`账号 ${slotId} 尚未检测到台服游戏画面，请先在对应窗口登录 EROLABS 并进入游戏。`);
  }
  await ensureEngineBridgeInjected(frame);
  return frame.executeJavaScript(expression, true);
}

async function pollSingleSlotState(slotId) {
  const ctx = slots[slotId];
  const view = ctx.view;
  if (!view || view.webContents.isDestroyed()) return;

  const pageUrl = view.webContents.getURL() || '';
  const frame = await findGameClientFrameAsync(slotId);

  if (config.pureCanvas && slotId <= getSlotCount()) {
    applyPureCanvasFormatting(slotId).catch(() => {});
  }

  if (!frame) {
    const isLogin = /ero-labs\.[a-z0-9.-]+\/.*login/i.test(pageUrl);
    const isErolabsPage = EROLABS_HOST_RE.test(pageUrl);

    let key = 'WAITING_FRAME';
    let label = `正在连接 ${getEditionLabel()}…`;
    if (isLogin) {
      key = 'EROLABS_LOGIN';
      label = `请登录账号 ${slotId} 的 EROLABS 账号`;
    } else if (isErolabsPage) {
      key = 'EROLABS_ENTRY';
      label = '请在左侧登录并点击「開始遊戲」进入神绊台服';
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
    const snap = await frame.executeJavaScript('window.__CS_HELPER__.getSnapshot()', true);
    ctx.engine = {
      connected: Boolean(snap && snap.ready),
      frameFound: true,
      pageUrl,
      ...snap,
    };
    if (snap && snap.ready) {
      if (snap.player && snap.player.level > 0) {
        recordAssetHistorySnapshot(slotId, {
          freeGem: snap.player.gem,
          totalGem: snap.player.gem,
          level: snap.player.level,
        });
      }
      if (config && config.powerSaverMode) {
        void applyPowerSaverToSlot(slotId);
      }
      // TW client is natively Traditional Chinese; runtime JP->CN i18n hook is disabled.
    }
  } catch {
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
  for (const sid of [2, 3]) {
    if (slots[sid].view && !slots[sid].view.webContents.isDestroyed()) {
      tasks.push(pollSingleSlotState(sid));
    }
  }
  await Promise.all(tasks);
  pushState();
}

async function ensureSlotViewCreated(slotId) {
  const ctx = slots[slotId];
  if (ctx.view && !ctx.view.webContents.isDestroyed()) {
    return ctx.view;
  }

  const slotSession = session.fromPartition(ctx.partition);
  if (!ctx.sessionConfigured) {
    ctx.sessionConfigured = true;
    slotSession.setUserAgent(cleanUserAgent(slotSession.getUserAgent()));

    slotSession.webRequest.onBeforeRequest((details, callback) => {
      if (BLOCKED_AD_TRACKERS.test(details.url)) {
        callback({ cancel: true });
        return;
      }
      if (assetCache && details.method === 'GET') {
        const redirectURL = assetCache.getRedirectUrlIfCached(details.url);
        if (redirectURL) {
          callback({ redirectURL });
          return;
        }
      }
      callback({});
    });

    slotSession.webRequest.onCompleted((details) => {
      if (assetCache && details.method === 'GET' && details.statusCode === 200) {
        assetCache.recordCompletedAsset(details.url, slotSession);
      }
    });
  }

  await applyProxyToSingleSession(slotSession, slotId === 1);

  const view = new WebContentsView({
    webPreferences: {
      partition: ctx.partition,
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

  view.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (ALLOWED_POPUP_HOST_RE.test(parsed.hostname)) {
        // If EROLABS opens the web game client in a new tab/window, load it directly in the current game slot!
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
            title: `EROLABS 登录 · 账号 ${slotId}`,
            webPreferences: {
              partition: ctx.partition,
            },
          },
        };
      }
      if (parsed.protocol === 'https:') {
        shell.openExternal(url).catch(() => {});
      }
    } catch {}
    return { action: 'deny' };
  });

  view.webContents.on('did-finish-load', () => {
    applyPureCanvasFormatting(slotId).catch(() => {});
    pollSingleSlotState(slotId).then(pushState).catch(() => {});
  });

  view.webContents.on('did-frame-finish-load', () => {
    applyPureCanvasFormatting(slotId).catch(() => {});
    pollSingleSlotState(slotId).then(pushState).catch(() => {});
  });

  view.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (isMainFrame && errorCode !== -3 && !String(validatedURL).startsWith('data:')) {
      addLog('warn', `页面加载失败 (${errorDescription})：请检查网络或代理设置后点击刷新。`, slotId);
      const errHtml = encodeURIComponent(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
  body { margin:0; height:100vh; display:grid; place-items:center; background:#070b0f; color:#e7f1f6;
         font-family:-apple-system,"PingFang SC",sans-serif; text-align:center; padding:20px; }
  .box { max-width:400px; background:#121b24; border:1px solid rgba(145,179,201,.2); border-radius:14px; padding:20px; }
  h2 { margin:0 0 8px; font-size:16px; color:#ff9685; }
  p { margin:0 0 12px; font-size:12.5px; color:#93aab9; line-height:1.6; word-break:break-all; }
  code { display:inline-block; padding:3px 8px; border-radius:6px; background:#090e13; color:#f5c76b; font-size:11.5px; }
</style></head><body><div class="box">
  <h2>账号 ${slotId} · 无法连接 EROLABS 台服</h2>
  <p>请检查网络或代理设置（也可在右上角「网络」中切换 EROLABS 备用域名），随后点击「刷新」。</p>
  <code>${errorDescription} (${errorCode})</code>
</div></body></html>`);
      view.webContents.loadURL(`data:text/html;charset=utf-8,${errHtml}`).catch(() => {});
    }
  });

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.contentView.addChildView(view);
    layoutGameViews();
  }

  addLog('info', `正在为账号 ${slotId} 打开《神绊的导师》${getEditionLabel()}（独立 Cookie 分区）…`, slotId);
  view.webContents.loadURL(getGameEntryUrl());

  return view;
}

function destroySlotView(slotId) {
  const sid = Number(slotId);
  if (sid !== 2 && sid !== 3) return;
  const ctx = slots[sid];
  if (ctx.runningState.running) {
    ctx.runningState.stopping = true;
  }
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
  ctx.engine = makeEmptySnapshot(`账号 ${sid} 进程已关闭（重新切换多开将自动恢复登录态）`);
  ctx.runningState = makeEmptyRunningState();

  // Step down slotCount cleanly so no blank column remains
  const curCount = getSlotCount();
  if (sid === 3 && curCount === 3) {
    config.slotCount = 2;
  } else if (sid === 2) {
    if (curCount === 3) {
      // Also close slot 3 if slot 2 is explicitly destroyed while in 3-open
      if (slots[3].view) {
        try {
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(slots[3].view);
          if (!slots[3].view.webContents.isDestroyed()) slots[3].view.webContents.close();
        } catch {}
        slots[3].view = null;
      }
      slots[3].engine = makeEmptySnapshot('账号 3 进程已关闭（重新切换多开将自动恢复登录态）');
      slots[3].runningState = makeEmptyRunningState();
    }
    config.slotCount = 1;
  }
  config.dualMode = config.slotCount >= 2;
  if (config.activeSlot > config.slotCount) {
    config.activeSlot = config.slotCount;
  }
  saveConfig();
  layoutGameViews();
  updatePowerBlocker();
  pushState();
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

function beginSlotRun(slotId, mode, progressText = '') {
  const rs = slots[slotId].runningState;
  if (rs.running) {
    throw new Error(`账号 ${slotId} 已有自动化任务正在执行中，请等待完成或先点击「停止」。`);
  }
  rs.running = true;
  rs.stopping = false;
  rs.mode = mode;
  rs.currentTask = mode;
  rs.progressText = progressText;
  rs.taskStatuses = {};
  updatePowerBlocker();
  pushState();
}

async function finishSlotRun(slotId) {
  const rs = slots[slotId].runningState;
  rs.running = false;
  rs.stopping = false;
  rs.mode = null;
  rs.currentTask = null;
  rs.progressText = '';
  updatePowerBlocker();
  await pollSingleSlotState(slotId);
  pushState();
}

/**
 * 1) Daily Pipeline Orchestrator (Per-Slot Independent!)
 */
async function executeTaskFlow(slotId, taskKeys) {
  const rs = slots[slotId].runningState;
  const slotOptions = getSlotProfile(slotId).options || {};

  beginSlotRun(slotId, 'daily', '正在检查游戏主场景状态…');
  for (const k of taskKeys) rs.taskStatuses[k] = 'pending';
  pushState();

  try {
    addLog('info', '正在检查游戏主场景状态…', slotId);
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    for (const key of taskKeys) {
      if (rs.stopping) {
        addLog('warn', '已按请求停止后续日常任务', slotId);
        break;
      }
      if (key === 'enter') continue;

      const title = TASK_META[key] || key;
      rs.currentTask = key;
      rs.progressText = `正在执行：${title}`;
      rs.taskStatuses[key] = 'running';
      pushState();
      addLog('info', `开始执行：${title}…`, slotId);

      try {
        const payload = JSON.stringify({ ...slotOptions, humanizedDelay: config.humanizedDelay !== false });
        const result = await execInEngine(slotId, `window.__CS_HELPER__.runTask(${JSON.stringify(key)}, ${payload})`);
        if (result && result.status === 'done') {
          rs.taskStatuses[key] = 'done';
          recordDailyStat({ dailyTasksDone: 1 });
          addLog('success', `${title}：${result.summary}`, slotId);
          if (result.details) {
            addLog('info', `└ 明细：${result.details}`, slotId);
          }
        } else {
          rs.taskStatuses[key] = 'skipped';
          addLog('skip', `${title}：${(result && result.summary) || '无需执行'}`, slotId);
        }
      } catch (taskErr) {
        rs.taskStatuses[key] = 'failed';
        addLog('error', `${title}失败：${taskErr.message || taskErr}`, slotId);
      }
      await pollSingleSlotState(slotId);
      pushState();
      await humanizedSleep(slotId, 360, 900, 2100);
    }

    if (!rs.stopping && taskKeys.length > 1) {
      addLog('success', '🎉 一键日常流水线全部执行完毕！', slotId);
      sendDesktopNotice('日常已完成', '一键日常流水线全部执行完毕！', slotId);
    }
  } catch (err) {
    addLog('error', err.message || String(err), slotId);
    sendDesktopNotice('日常执行异常', err.message || String(err), slotId);
  } finally {
    await finishSlotRun(slotId);
  }
}

/**
 * 2) Unread Story Gem Mining Orchestrator (Per-Slot Independent!)
 */
async function executeStoryMiningFlow(slotId) {
  const rs = slots[slotId].runningState;
  const opts = getSlotProfile(slotId).options || {};
  const categories = Array.isArray(opts.miningCategories) && opts.miningCategories.length > 0
    ? opts.miningCategories
    : ['character', 'summon', 'main', 'side', 'event'];
  const limit = Math.max(1, Math.min(200, Number(opts.miningLimit) || 25));

  beginSlotRun(slotId, 'mining', `准备扫描并挖掘最多 ${limit} 篇未读剧情…`);

  let minedCount = 0;
  let totalGems = 0;

  try {
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    const scan = await execInEngine(
      slotId,
      `window.__CS_HELPER__.scanUnreadStories(${JSON.stringify({ categories, sync: true })})`
    );
    slots[slotId].storyScan = scan;
    pushState();

    if (!scan || scan.total === 0) {
      const adultHint = scan && scan.skippedAdult > 0
        ? `（另有 ${scan.skippedAdult} 篇 R18 剧情需在 FANZA 版客户端读取）`
        : '';
      addLog('skip', `当前所选分类没有可挖掘的未读剧情${adultHint}`, slotId);
      return;
    }

    addLog('info', `扫描到 ${scan.total} 篇已解锁未读剧情（预计可得 ${scan.estimatedGems} 神绊石），本次上限 ${limit} 篇…`, slotId);

    for (let i = 0; i < limit; i++) {
      if (rs.stopping) {
        addLog('warn', `已按请求停止挖矿（已完成 ${minedCount} 篇，累计获得 ${totalGems} 神绊石）`, slotId);
        break;
      }

      rs.progressText = `正在挖矿 (${i + 1}/${Math.min(limit, scan.total)}) · 已领 ${totalGems} 石`;
      pushState();

      const res = await execInEngine(
        slotId,
        `window.__CS_HELPER__.mineNextStory(${JSON.stringify({ categories, syncFirst: false })})`
      );

      if (!res || res.done) {
        addLog('success', '所选分类的所有已解锁未读剧情已全部挖掘完毕！', slotId);
        break;
      }

      minedCount++;
      totalGems += res.gemsEarned || 0;
      recordDailyStat({ storiesMined: 1, gemsMined: res.gemsEarned || 0 });
      addLog(
        'success',
        `[${minedCount}/${limit}] 已读「${res.title}」→ ${res.rewardSummary}（剩余 ${res.remaining} 篇）`,
        slotId
      );

      await pollSingleSlotState(slotId);
      pushState();
      await humanizedSleep(slotId, 520, 1500, 3500);
    }

    const updatedScan = await execInEngine(
      slotId,
      `window.__CS_HELPER__.scanUnreadStories(${JSON.stringify({ categories, sync: true })})`
    ).catch(() => null);
    if (updatedScan) slots[slotId].storyScan = updatedScan;

    if (minedCount > 0) {
      const msg = `共读完 ${minedCount} 篇未读剧情，累计入账 ${totalGems.toLocaleString()} 神绊石！`;
      addLog('success', `💎 剧情挖矿完成：${msg}`, slotId);
      sendDesktopNotice('剧情挖矿完成', msg, slotId);
    }
  } catch (err) {
    addLog('error', `剧情挖矿异常中止：${err.message || err}`, slotId);
  } finally {
    await finishSlotRun(slotId);
  }
}

/**
 * Shared Battle Wait Loop (Per-Slot Independent!)
 */
async function waitForActiveBattle(slotId, stageName, exitRoot, battleOptions = {}) {
  const rs = slots[slotId].runningState;
  const startedAt = Date.now();
  const maxBattleMs = 12 * 60 * 1000;
  let lastReportTurn = 0;

  await interruptibleSleep(slotId, 1600);

  while (Date.now() - startedAt < maxBattleMs) {
    const poll = await execInEngine(
      slotId,
      `window.__CS_HELPER__.pollActiveBattle(${JSON.stringify({ exitRoot, ...battleOptions })})`
    );

    if (!poll) {
      await sleep(1000);
      continue;
    }

    if (poll.state === 'win') return { outcome: 'win' };
    if (poll.state === 'lose') return { outcome: 'lose' };
    if (poll.state === 'suspended_wipe') return { outcome: 'suspended_wipe', turn: poll.turn };
    if (poll.state === 'suspended_turn') return { outcome: 'suspended_turn', turn: poll.turn, damage: poll.damage };
    if (poll.state === 'not_in_battle' && Date.now() - startedAt > 6000) {
      return { outcome: 'not_in_battle' };
    }

    if (poll.state === 'settling') {
      rs.progressText = `${stageName} · 正在自动结算并切换下一关…`;
      pushState();
    } else if (poll.state === 'fighting') {
      const hpStr = poll.bossHpPct !== null && poll.bossHpPct !== undefined ? ` · 敌方HP ${poll.bossHpPct}%` : '';
      rs.progressText = `${stageName} · Wave ${poll.wave} / Turn ${poll.turn}${hpStr}`;
      pushState();
      if (poll.turn && poll.turn !== lastReportTurn && poll.turn % 4 === 0) {
        lastReportTurn = poll.turn;
        addLog('info', `战斗进行中：${stageName}（Turn ${poll.turn}${hpStr}）`, slotId);
      }
    }

    await sleep(1250);
  }

  throw new Error(`战斗「${stageName}」超过 12 分钟仍未结束，已安全停止`);
}

/**
 * 3) Mainline & Event Quest Auto-Push Orchestrator (Per-Slot Independent!)
 */
async function executeQuestPushFlow(slotId) {
  const rs = slots[slotId].runningState;
  const opts = getSlotProfile(slotId).options || {};
  const maxStages = Math.max(1, Math.min(100, Number(opts.pushMaxStages) || 15));
  const modeLabel =
    opts.pushTarget === 'main_hard'
      ? '主线 HARD'
      : opts.pushTarget === 'event'
        ? '当前活动关卡'
        : '主线 NORMAL';

  beginSlotRun(slotId, 'push', `准备推进 ${modeLabel}（上限 ${maxStages} 战）…`);

  const budgetState = { apPotionsUsed: 0 };
  let stagesCleared = 0;
  let storiesRead = 0;
  let storyGems = 0;

  try {
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    addLog('info', `开始自动推图：${modeLabel}（最多通关 ${maxStages} 场战斗，自动跳过关联剧情）…`, slotId);

    while (stagesCleared < maxStages) {
      if (rs.stopping) {
        addLog('warn', `已按请求停止推图（本次已通关 ${stagesCleared} 关，读完 ${storiesRead} 篇剧情）`, slotId);
        break;
      }

      rs.progressText = `正在检索下一处未通关节点 (${stagesCleared}/${maxStages})…`;
      pushState();

      const step = await execInEngine(
        slotId,
        `window.__CS_HELPER__.pushNextQuestStep(${JSON.stringify(opts)}, ${JSON.stringify(budgetState)})`
      );

      if (!step || step.action === 'complete') {
        addLog('success', (step && step.summary) || `${modeLabel}已全部推进完成！`, slotId);
        break;
      }

      if (step.action === 'blocked') {
        addLog('warn', step.summary || '推图条件不足，已停止', slotId);
        break;
      }

      if (step.action === 'story') {
        storiesRead++;
        storyGems += step.gemsEarned || 0;
        const gemStr = step.gemsEarned ? `（+${step.gemsEarned} 神绊石）` : '';
        addLog('success', `📖 自动完成前置/后置剧情：「${step.title}」${gemStr}`, slotId);
        await pollSingleSlotState(slotId);
        pushState();
        await humanizedSleep(slotId, 450, 1000, 2200);
        continue;
      }

      if (step.action === 'battle_started') {
        budgetState.apPotionsUsed += step.apPotionsUsed || 0;
        if (step.apPotionsUsed > 0) {
          addLog('info', `🧪 自动补充体力：${(step.potionItems || []).join('、')}`, slotId);
        }
        addLog(
          'info',
          `⚔️ [${stagesCleared + 1}/${maxStages}] 出击「${step.stageName}」（-${step.apCost} AP · ${step.deckNote} · 助战 ${step.friendName}）`,
          slotId
        );

        const battleOutcome = await waitForActiveBattle(slotId, step.stageName, 'QUEST_TOP');
        await pollSingleSlotState(slotId);
        pushState();

        if (battleOutcome.outcome === 'lose') {
          addLog('error', `关卡「${step.stageName}」战斗失败（未消耗神绊石复活），已安全停止自动推图`, slotId);
          sendDesktopNotice('推图已暂停', `关卡「${step.stageName}」战斗失败，已安全停止（未碎石复活）`, slotId);
          break;
        }

        stagesCleared++;
        addLog('success', `✅ 通关「${step.stageName}」（已完成 ${stagesCleared}/${maxStages} 战）`, slotId);
        await humanizedSleep(slotId, 550, 1100, 2400);
      }
    }

    if (stagesCleared > 0 || storiesRead > 0) {
      const gemNote = storyGems > 0 ? `，剧情领石 +${storyGems}` : '';
      const msg = `共首通 ${stagesCleared} 场战斗、完成 ${storiesRead} 篇关卡剧情${gemNote}！`;
      addLog('success', `🏁 自动推图结束：${msg}`, slotId);
      sendDesktopNotice('自动推图完成', msg, slotId);
    }
  } catch (err) {
    addLog('error', `自动推图异常中止：${err.message || err}`, slotId);
  } finally {
    await finishSlotRun(slotId);
  }
}

/**
 * 4) Regular & Event RAID Auto-Farm Orchestrator (Per-Slot Independent!)
 */
async function executeRaidFarmFlow(slotId) {
  const rs = slots[slotId].runningState;
  const opts = getSlotProfile(slotId).options || {};
  const maxBattles = Math.max(1, Math.min(200, Number(opts.raidMaxBattles) || 20));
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

  beginSlotRun(slotId, 'raid', `准备启动 ${catLabel} · ${modeLabel}…`);

  const budgetState = { bpPotionsUsed: 0, apPotionsUsed: 0 };
  let battlesDone = 0;
  let resultsClaimed = 0;
  let emptyWaitStreak = 0;
  let loggedFallbackTip = false;

  try {
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    addLog('info', `开始 ${catLabel} 挂机（模式：${modeLabel}，上限 ${maxBattles} 场）…`, slotId);

    while (battlesDone < maxBattles) {
      if (rs.stopping) {
        addLog('warn', `已按请求停止 RAID 挂机（已参战 ${battlesDone} 场，领取结算 ${resultsClaimed} 场）`, slotId);
        break;
      }

      rs.progressText = `正在扫描 ${catLabel} (${battlesDone}/${maxBattles})…`;
      pushState();

      const step = await execInEngine(
        slotId,
        `window.__CS_HELPER__.raidNextStep(${JSON.stringify(opts)}, ${JSON.stringify(budgetState)})`
      );

      if (!step) break;

      if (step.fallbackTip && !loggedFallbackTip) {
        loggedFallbackTip = true;
        addLog('info', step.fallbackTip, slotId);
      }

      if (step.action === 'blocked') {
        addLog('warn', step.summary || 'RAID 条件不满足，已停止挂机', slotId);
        break;
      }

      if (step.action === 'claimed_results') {
        resultsClaimed += step.claimedCount || 0;
        addLog('success', `🎁 ${step.summary}`, slotId);
        await pollSingleSlotState(slotId);
        pushState();
        await humanizedSleep(slotId, 400, 900, 2000);
        continue;
      }

      if (step.action === 'retry_claim') {
        await interruptibleSleep(slotId, 350);
        continue;
      }

      if (step.action === 'waiting_rescue') {
        emptyWaitStreak++;
        if (emptyWaitStreak === 1 || emptyWaitStreak % 4 === 0) {
          addLog('info', step.summary, slotId);
        }
        rs.progressText = `等待新救援房间出现（第 ${emptyWaitStreak} 次刷新）…`;
        pushState();
        await interruptibleSleep(slotId, 3500);
        continue;
      }

      if (step.action === 'battle_started') {
        emptyWaitStreak = 0;
        budgetState.bpPotionsUsed += step.bpPotionsUsed || 0;
        budgetState.apPotionsUsed += step.apPotionsUsed || 0;
        if ((step.bpPotionsUsed || 0) + (step.apPotionsUsed || 0) > 0) {
          addLog('info', `🧪 自动补充药水：${(step.potionItems || []).join('、')}`, slotId);
        }

        addLog(
          'info',
          `🔥 [${battlesDone + 1}/${maxBattles}] 进入「${step.stageName}」${step.deckNote ? `（${step.deckNote}）` : ''}`,
          slotId
        );

        const battleOutcome = await waitForActiveBattle(slotId, step.stageName, 'RAID', {
          isEventRaid: Boolean(step.isEventRaid),
          raidAutoRescue: opts.raidAutoRescue !== false,
          raidRescueScope: opts.raidRescueScope || 'all',
          raidSwitchTurn: Number(opts.raidSwitchTurn) || 0,
        });

        battlesDone++;
        recordDailyStat({ raidBattles: 1 });
        await pollSingleSlotState(slotId);
        pushState();

        if (battleOutcome.outcome === 'suspended_wipe') {
          addLog('warn', `⚡「${step.stageName}」队伍全灭，已自动发出求援并挂入后台等待他人击杀，继续下一车！`, slotId);
        } else if (battleOutcome.outcome === 'suspended_turn') {
          addLog(
            'success',
            `⚡「${step.stageName}」已打满 ${opts.raidSwitchTurn} 回合（伤害 ${(battleOutcome.damage || 0).toLocaleString()}），已挂入后台切下一车！`,
            slotId
          );
        } else if (battleOutcome.outcome === 'lose') {
          addLog('warn', `「${step.stageName}」讨伐超时或失败`, slotId);
        } else {
          addLog('success', `✅ 讨伐完成：「${step.stageName}」（进度 ${battlesDone}/${maxBattles}）`, slotId);
        }

        await humanizedSleep(slotId, 500, 1200, 2500);
      }
    }

    if (!rs.stopping && battlesDone > 0) {
      try {
        const finalSweep = await execInEngine(
          slotId,
          `window.__CS_HELPER__.raidNextStep(${JSON.stringify({ ...opts, raidMode: 'rescue', raidDifficulties: [999] })}, ${JSON.stringify(budgetState)})`
        );
        if (finalSweep && finalSweep.action === 'claimed_results') {
          resultsClaimed += finalSweep.claimedCount || 0;
          addLog('success', `🎁 收尾结算：${finalSweep.summary}`, slotId);
        }
      } catch {}
    }

    const raidSummary = `共参战 ${battlesDone} 场，自动领取结算 ${resultsClaimed} 场（用药：BP×${budgetState.bpPotionsUsed} / AP×${budgetState.apPotionsUsed}）`;
    addLog('success', `🏆 ${catLabel} 挂机结束：${raidSummary}`, slotId);
    if (battlesDone > 0 || resultsClaimed > 0) {
      sendDesktopNotice(`${catLabel} 挂机完成`, raidSummary, slotId);
    }
  } catch (err) {
    addLog('error', `RAID 挂机异常中止：${err.message || err}`, slotId);
  } finally {
    await finishSlotRun(slotId);
  }
}

/**
 * 5) New Ring Forging Batch Draw Orchestrator (Per-Slot Independent!)
 */
async function executeRingDrawFlow(slotId) {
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

  beginSlotRun(slotId, 'ring', `准备为${unitLabel}批量抽取洗练词条…`);

  let totalDrawn = 0;
  let batchNo = 0;
  const gainedMap = new Map();
  let stoppedReason = '';

  try {
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    const overview = await execInEngine(
      slotId,
      `window.__CS_HELPER__.getRingOverview(${JSON.stringify({ unitType })})`
    );
    slots[slotId].ringOverview = overview;
    pushState();

    const books = (overview && overview.books) || [];
    let targetBook = null;
    if (opts.ringBookKey) {
      targetBook = books.find((b) => `${b.itemType}:${b.itemId}` === opts.ringBookKey) || null;
    }
    if (!targetBook) {
      targetBook = books.find((b) => b.count > 0) || null;
    }

    if (!targetBook || targetBook.count <= 0) {
      addLog('skip', `没有可用的${unitLabel}洗练书（所选书本库存为 0）`, slotId);
      return;
    }

    const targetCap = drawAll ? targetBook.count : Math.min(maxDraws, targetBook.count);
    addLog(
      'info',
      `开始${unitLabel}洗练抽词条：「${targetBook.name}」（库存 ${targetBook.count}，本次目标 ${targetCap} 抽，每批 ${batchSize} 抽）`,
      slotId
    );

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
        })})`
      );

      if (!res || res.done) {
        stoppedReason = '所选洗练书已抽完';
        break;
      }

      totalDrawn += res.drawn || 0;
      if (res.drawn > 0) recordDailyStat({ ringDraws: res.drawn });
      const batchItems = Array.isArray(res.items) ? res.items : [];
      const hits = [];

      for (const it of batchItems) {
        const prev = gainedMap.get(it.ringEffectId);
        if (prev) prev.count += it.count;
        else gainedMap.set(it.ringEffectId, { ...it });

        const rankHit = stopMinRank > 0 && Number(it.rank || 0) >= stopMinRank;
        const kwHit =
          stopKeywords.length > 0 &&
          stopKeywords.some((kw) => String(it.name || '').toLowerCase().includes(kw));
        if (rankHit || kwHit) {
          hits.push(`R${it.rank} ${it.name}×${it.count}`);
        }
      }

      const topPreview = batchItems
        .slice(0, 4)
        .map((it) => `R${it.rank} ${it.name}×${it.count}`)
        .join('、');
      addLog(
        hits.length > 0 ? 'success' : 'info',
        `第 ${batchNo} 批抽 ${res.drawn} 次（余书 ${res.remainingBooks}）→ ${topPreview || '已入库'}`,
        slotId
      );

      if (hits.length > 0) {
        stoppedReason = `命中目标词条：${hits.slice(0, 3).join('、')}`;
        addLog('success', `🎯 ${stoppedReason}，已自动停手！`, slotId);
        break;
      }

      if ((res.remainingBooks || 0) <= 0) {
        stoppedReason = '所选洗练书已全部抽完';
        break;
      }

      await humanizedSleep(slotId, 420, 1000, 2300);
    }

    const updatedOverview = await execInEngine(
      slotId,
      `window.__CS_HELPER__.getRingOverview(${JSON.stringify({ unitType })})`
    ).catch(() => null);
    if (updatedOverview) slots[slotId].ringOverview = updatedOverview;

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
    addLog('error', `洗练抽取异常中止：${err.message || err}`, slotId);
  } finally {
    await finishSlotRun(slotId);
  }
}

/**
 * 6) Score Attack / Budokai Auto-Battle Orchestrator (Per-Slot Independent!)
 */
async function executeScoreAttackFlow(slotId, payload = {}) {
  const rs = slots[slotId].runningState;
  const maxBattles = Math.max(1, Math.min(30, Number(payload.maxBattles) || 5));

  beginSlotRun(slotId, 'scoreAttack', `准备进入武斗会自动挑战（最多 ${maxBattles} 场）…`);
  let doneCount = 0;

  try {
    const enterRes = await execInEngine(slotId, 'window.__CS_HELPER__.ensureInGame()');
    if (enterRes && enterRes.entered) {
      addLog('success', '已自动从标题画面进入游戏主页', slotId);
    }

    for (let i = 0; i < maxBattles; i++) {
      if (rs.stopping) {
        addLog('warn', `已按请求停止武斗会挑战（已完成 ${doneCount} 场）`, slotId);
        break;
      }

      rs.progressText = `武斗会准备出击 (${i + 1}/${maxBattles})…`;
      pushState();

      const step = await execInEngine(
        slotId,
        `window.__CS_HELPER__.scoreAttackNextStep(${JSON.stringify(payload || {})})`
      );

      if (!step || step.action === 'done') {
        addLog('skip', (step && step.summary) || '当前没有可挑战的武斗会场次', slotId);
        break;
      }

      if (step.action === 'battle_started') {
        addLog('info', `开始第 ${i + 1} 场：${step.stageName}（${step.deckNote}）`, slotId);
        const battleRes = await waitForActiveBattle(slotId, step.stageName, 'EVENT', {
          isRaid: false,
          switchTurn: 0,
        });
        doneCount++;
        if (battleRes.outcome === 'lose') {
          addLog('warn', `武斗会战斗结束（战败/结算，绝不碎石复活）`, slotId);
        } else {
          addLog('success', `完成第 ${doneCount} 场武斗会：${step.stageName}`, slotId);
        }
        await pollSingleSlotState(slotId);
        pushState();
        await humanizedSleep(slotId, 900, 1300, 2800);
      }
    }

    const updated = await execInEngine(slotId, 'window.__CS_HELPER__.getScoreAttackOverview()').catch(() => null);
    if (updated) slots[slotId].scoreAttackOverview = updated;

    if (doneCount > 0) {
      addLog('success', `🏆 武斗会自动挑战完成：共打完 ${doneCount} 场！`, slotId);
    }
  } catch (err) {
    addLog('error', `武斗会挑战异常中止：${err.message || err}`, slotId);
  } finally {
    await finishSlotRun(slotId);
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
  autoGuardNextAt = Date.now() + delayMs;
  autoGuardTimer = setTimeout(async () => {
    autoGuardTimer = null;
    try {
      await runAutoGuardTick();
    } catch {}
    rescheduleAutoGuard();
    pushState();
  }, delayMs);
}

async function runAutoGuardTick() {
  if (!config || !config.autoGuardEnabled) return;
  const count = getSlotCount();
  for (const slotId of ALL_SLOTS) {
    if (slotId > count || !slots[slotId].view) continue;
    const ctx = slots[slotId];
    if (!ctx.view || ctx.view.webContents.isDestroyed()) continue;
    if (ctx.runningState.running) continue;
    await pollSingleSlotState(slotId).catch(() => {});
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

    if (tasksToRun.length > 0) {
      const taskNames = tasksToRun.map((k) => TASK_META[k] || k).join('、');
      addLog('info', `⏰ 定时托管守护触发：自动执行 ${taskNames}`, slotId);
      await executeTaskFlow(slotId, tasksToRun);
      sendDesktopNotice('定时托管完成', `已自动完成：${taskNames}`, slotId);
    }

    if (config.autoGuardRaidRp && !ctx.runningState.running && (ctx.engine.player?.bp || 0) >= 4) {
      addLog('info', '⏰ 定时托管守护触发：RP 接近上限，自动参与轻量救援（最多 3 场，不喝药）', slotId);
      const prof = getSlotProfile(slotId);
      const prevMax = prof.options.raidMaxBattles;
      const prevBpPot = prof.options.raidUseBpPotion;
      const prevMode = prof.options.raidMode;
      prof.options.raidMaxBattles = 3;
      prof.options.raidUseBpPotion = false;
      prof.options.raidMode = 'rescue';
      try {
        await executeRaidFarmFlow(slotId);
      } finally {
        prof.options.raidMaxBattles = prevMax;
        prof.options.raidUseBpPotion = prevBpPot;
        prof.options.raidMode = prevMode;
      }
    }
  }
}

function setupAppMenu() {
  const activeView = () => slots[normalizeSlotId(config?.activeSlot)].view || slots[1].view;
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
            const v = activeView();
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
  const target = [1, 2, 3].includes(Number(nextCount)) ? Number(nextCount) : 1;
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

  // Expand window width smoothly to fit 2 or 3 side-by-side 9:16 canvases + 416px sidebar
  if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFullScreen()) {
    const [curW, curH] = mainWindow.getSize();
    const display = screen.getDisplayMatching(mainWindow.getBounds());
    const maxW = (display && display.workAreaSize && display.workAreaSize.width) || 1512;
    const maxH = (display && display.workAreaSize && display.workAreaSize.height) || 920;
    const desiredW = target === 3 ? 1680 : 1340;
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
  addLog('info', target === 3 ? '已切换至「三开同屏」模式（账号 1 / 2 / 3 独立 Cookie 会话隔离）' : '已切换至「双开同屏」模式');
  return target;
}

async function toggleDualScreenMode() {
  const cur = getSlotCount();
  const next = cur === 1 ? 2 : cur === 2 ? 3 : 1;
  return setSlotCountMode(next);
}

function applyWindowTheme(theme) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const isLight = theme !== 'dark';
  try {
    mainWindow.setBackgroundColor(isLight ? '#ffffff' : '#0b0f18');
  } catch {}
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
  const winOpts = {
    width: initSlotCount === 3 ? 1680 : initSlotCount === 2 ? 1360 : 1280,
    height: 830,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: isLight ? '#ffffff' : '#0b0f18',
    title: APP_DISPLAY_NAME,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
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
    slots[1].view = null;
    slots[2].view = null;
    slots[3].view = null;
  });

  if (!updater) {
    updater = createUpdater({
      getNetworkSession: () => session.fromPartition(SLOT_PARTITIONS[1]),
      onStateChange: () => pushState(),
      onLog: (level, text) => addLog(level, text),
    });
  }

  if (!assetCache) {
    assetCache = createAssetCacheManager({
      isEnabled: () => config.assetCacheEnabled !== false,
      onStateChange: () => pushState(),
      onLog: (level, text) => addLog(level, text),
    });
  }

  await mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  markRuntimeHealthy();
  if (runtimeInfo.fallbackReason) {
    addLog('warn', runtimeInfo.fallbackReason);
  }
  await ensureSlotViewCreated(1);
  for (let sid = 2; sid <= getSlotCount(); sid++) {
    await ensureSlotViewCreated(sid);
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
  const profile = getSlotProfile(targetSlot);

  if (patch.tasks) profile.tasks = { ...profile.tasks, ...patch.tasks };
  if (patch.options) profile.options = { ...profile.options, ...patch.options };
  if ('muted' in patch) {
    profile.muted = Boolean(patch.muted);
    const v = slots[targetSlot].view;
    if (v && !v.webContents.isDestroyed()) v.webContents.setAudioMuted(profile.muted);
  }
  for (const k of ['proxyMode', 'proxyRules', 'pureCanvas', 'activeTab', 'theme', 'cnPatchEnabled', 'cnProvider', 'cnApiBaseUrl', 'cnApiKey', 'cnApiModel', 'humanizedDelay', 'desktopNotifyEnabled', 'autoGuardEnabled', 'autoGuardIntervalMin', 'autoGuardExpedition', 'autoGuardDailyAp', 'autoGuardRaidRp']) {
    if (k in patch) config[k] = patch[k];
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
  const count = getSlotCount();
  const n = Number(slotId) || 1;
  const target = n >= 1 && n <= count ? n : 1;
  config.activeSlot = target;
  saveConfig();
  pushState();
  return buildPublicState();
});

ipcMain.handle('helper:close-slot2', () => {
  destroySlotView(2);
  addLog('info', '已关闭账号 2 游戏进程并释放内存（EROLABS 登录 Cookie 仍安全保留在独立分区中）');
  return buildPublicState();
});

ipcMain.handle('helper:close-slot', (_event, slotId) => {
  const sid = Number(slotId);
  if (sid === 2 || sid === 3) {
    destroySlotView(sid);
    addLog('info', `已关闭账号 ${sid} 游戏进程并释放内存（EROLABS 登录 Cookie 仍安全保留在独立分区中）`);
  }
  return buildPublicState();
});

ipcMain.handle('helper:apply-proxy', async (_event, proxyConfig) => {
  let entryChanged = false;
  if (proxyConfig && typeof proxyConfig === 'object') {
    if (proxyConfig.proxyMode) config.proxyMode = proxyConfig.proxyMode;
    if (typeof proxyConfig.proxyRules === 'string') config.proxyRules = proxyConfig.proxyRules.trim();
    if (typeof proxyConfig.twEntryUrl === 'string' && proxyConfig.twEntryUrl.trim()) {
      const normalized = normalizeEntryUrl(proxyConfig.twEntryUrl);
      if ((config.twEntryUrl || DEFAULT_ENTRY_URL) !== normalized) {
        config.twEntryUrl = normalized;
        entryChanged = true;
      }
    }
    saveConfig();
  }
  await applyProxyToAllActiveSessions(true);
  if (entryChanged) {
    addLog('success', `已更新 EROLABS 入口网址为 ${getGameEntryUrl()}，正在重新进入…`);
  }
  for (const slotId of ALL_SLOTS) {
    const v = slots[slotId].view;
    if (v && !v.webContents.isDestroyed()) {
      if (entryChanged) {
        slots[slotId].detectedGameFrameUrl = '';
        slots[slotId].i18nFrameRef = null;
        v.webContents.loadURL(getGameEntryUrl());
      } else {
        v.webContents.reload();
      }
    }
  }
  pushState();
  return buildPublicState();
});

ipcMain.handle('helper:test-mirrors', async () => {
  const targets = EROLABS_PRESET_LIST.map((p) => ({ ...p }));
  const currentUrl = getGameEntryUrl();
  if (!targets.some((t) => t.url === currentUrl)) {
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
      title: '导出神绊台服助手配置备份（已脱敏）',
      defaultPath: `神绊台服助手-配置备份-${new Date().toISOString().slice(0, 10)}.json`,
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

ipcMain.handle('helper:import-config', async () => {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow || undefined, {
      title: '导入神绊台服助手配置备份',
      properties: ['openFile'],
      filters: [{ name: 'JSON 配置文件', extensions: ['json'] }],
    });
    if (canceled || !filePaths || !filePaths.length) return { ok: false, canceled: true };
    const raw = fs.readFileSync(filePaths[0], 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || (parsed.schema && parsed.schema !== 'cravesaga-tw-helper-config')) {
      throw new Error('不是有效的神绊台服助手配置备份文件');
    }
    const s = parsed.settings || {};
    const safeBool = (k) => { if (typeof s[k] === 'boolean') config[k] = s[k]; };
    safeBool('assetCacheEnabled');
    safeBool('pureCanvas');
    safeBool('powerSaverMode');
    safeBool('humanizedDelay');
    safeBool('desktopNotifyEnabled');
    safeBool('autoGuardEnabled');
    safeBool('autoGuardExpedition');
    safeBool('autoGuardDailyAp');
    safeBool('autoGuardRaidRp');
    if (s.theme === 'light' || s.theme === 'dark') config.theme = s.theme;
    if (typeof s.twEntryUrl === 'string' && s.twEntryUrl.trim()) config.twEntryUrl = normalizeEntryUrl(s.twEntryUrl);
    if (['auto', 'system', 'custom', 'direct'].includes(s.proxyMode)) config.proxyMode = s.proxyMode;
    if (typeof s.proxyRules === 'string') config.proxyRules = s.proxyRules.trim();
    if (Number.isFinite(Number(s.rawPageZoom))) {
      config.rawPageZoom = Math.max(0.5, Math.min(1.5, Number(s.rawPageZoom)));
    }
    if (Number.isFinite(Number(s.autoGuardIntervalMin))) {
      config.autoGuardIntervalMin = Math.max(15, Math.min(360, Number(s.autoGuardIntervalMin)));
    }
    if (Array.isArray(s.deckPresets)) {
      config.deckPresets = s.deckPresets.slice(0, 60);
    }
    const profiles = parsed.profiles || {};
    for (const sid of ALL_SLOTS) {
      const src = profiles[sid] || profiles[String(sid)];
      if (!src || typeof src !== 'object') continue;
      const dst = getSlotProfile(sid);
      if (src.tasks && typeof src.tasks === 'object') dst.tasks = { ...dst.tasks, ...src.tasks };
      if (src.options && typeof src.options === 'object') dst.options = { ...dst.options, ...src.options };
      if (typeof src.muted === 'boolean') dst.muted = src.muted;
    }
    applyWindowTheme(config.theme);
    rescheduleAutoGuard();
    saveConfig();
    pushState();
    addLog('success', `📥 已成功导入配置备份：${path.basename(filePaths[0])}`);
    return { ok: true, state: buildPublicState() };
  } catch (err) {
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
    schema: 'cravesaga-tw-helper-diagnostics',
    exportedAt: new Date().toISOString(),
    appVersion: (getRuntimeInfo && getRuntimeInfo().version) || '1.0.0',
    platform: `${process.platform}-${process.arch}`,
    electron: process.versions.electron,
    network: {
      twEntryUrl: getGameEntryUrl(),
      proxyMode: config.proxyMode || 'auto',
      slotCount: getSlotCount(),
      assetCacheEnabled: config.assetCacheEnabled !== false,
    },
    probeNote,
    probe,
    recentLogs: (logs || []).slice(-120),
  };
  const jsonText = JSON.stringify(bundle, null, 2);
  try {
    clipboard.writeText(jsonText);
  } catch {}
  try {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow || undefined, {
      title: '保存脱敏诊断报告',
      defaultPath: `神绊台服助手-诊断报告-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON 诊断报告', extensions: ['json'] }],
    });
    if (!canceled && filePath) {
      fs.writeFileSync(filePath, jsonText, 'utf8');
      addLog('success', `🩺 脱敏诊断报告已保存至 ${path.basename(filePath)} 并同步复制到剪贴板（${probeNote}）`, target);
      return { ok: true, filePath, probeNote };
    }
    addLog('info', `🩺 脱敏诊断报告已复制到剪贴板（${probeNote}）`, target);
    return { ok: true, copiedOnly: true, probeNote };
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

ipcMain.handle('helper:reload-game', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const v = slots[target].view;
  if (v && !v.webContents.isDestroyed()) {
    if ((config.proxyMode || 'auto') === 'auto') {
      await applyProxyToSingleSession(session.fromPartition(SLOT_PARTITIONS[target]), false);
    }
    addLog('info', '正在刷新游戏窗口…', target);
    v.webContents.reload();
  }
  return true;
});

ipcMain.handle('helper:go-dmm-entry', (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const v = slots[target].view;
  if (v && !v.webContents.isDestroyed()) {
    addLog('info', `正在打开《神绊的导师》${getEditionLabel()}入口…`, target);
    v.webContents.loadURL(getGameEntryUrl());
  }
  return true;
});

ipcMain.handle('helper:go-dmm-login', (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const v = slots[target].view;
  if (v && !v.webContents.isDestroyed()) {
    addLog('info', `正在打开 ${getEditionLabel()} 登录页…`, target);
    v.webContents.loadURL(getGameLoginUrl());
  }
  return true;
});

ipcMain.handle('helper:logout-relogin', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const ctx = slots[target];
  if (ctx.runningState.running) {
    ctx.runningState.stopping = true;
  }
  try {
    const slotSession = session.fromPartition(SLOT_PARTITIONS[target]);
    await slotSession.clearStorageData({
      storages: ['cookies', 'localstorage', 'sessionstorage', 'indexdb', 'cachestorage'],
    });
    await slotSession.clearAuthCache().catch(() => {});
    ctx.engine = makeEmptySnapshot(`账号 ${target} 已退出登录，请在左侧重新登录账号`);
    ctx.storyScan = null;
    ctx.ringOverview = null;
    ctx.deckOverview = null;
    ctx.scoreAttackOverview = null;
    ctx.i18nFrameRef = null;
    if (ctx.view && !ctx.view.webContents.isDestroyed()) {
      ctx.view.webContents.loadURL(getGameLoginUrl());
    }
    addLog('warn', `已清除账号 ${target} 的独立登录态（不影响另一账号），已跳转至 ${getEditionLabel()} 登录页`, target);
    pushState();
    return { ok: true };
  } catch (err) {
    addLog('error', `退出账号 ${target} 登录失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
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
      await applyPowerSaverToSlot(sid);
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

ipcMain.handle('helper:toggle-mute-all', () => {
  const count = getSlotCount();
  let allMuted = true;
  for (let sid = 1; sid <= count; sid++) {
    if (!isSlotMuted(sid)) allMuted = false;
  }
  const nextMuted = !allMuted;
  for (const sid of ALL_SLOTS) {
    setSlotMuted(sid, nextMuted);
    const v = slots[sid].view;
    if (v && !v.webContents.isDestroyed()) v.webContents.setAudioMuted(nextMuted);
  }
  saveConfig();
  addLog('info', nextMuted ? '🔇 已一键静音全部已开启账号' : '🔊 已一键恢复全部账号声音');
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

ipcMain.handle('helper:teleport', async (_event, targetScene, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    await execInEngine(target, `window.__CS_HELPER__.navigateTo(${JSON.stringify(targetScene)})`);
    await pollSingleSlotState(target);
    pushState();
    return { ok: true };
  } catch (err) {
    addLog('warn', err.message || String(err), target);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:run-daily-all', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const profile = getSlotProfile(target);
  const enabledTasks = DAILY_SEQUENCE.filter((k) => Boolean(profile.tasks[k]));
  if (enabledTasks.length === 0) {
    addLog('warn', '请至少勾选一项要执行的日常任务', target);
    return { ok: false };
  }
  void executeTaskFlow(target, enabledTasks);
  return { ok: true };
});

ipcMain.handle('helper:run-dual-daily-all', async () => {
  let started = 0;
  const count = getSlotCount();
  for (const slotId of ALL_SLOTS) {
    if (slotId > count || !slots[slotId].view) continue;
    if (slots[slotId].runningState.running) continue;
    const snap = slots[slotId].engine;
    if (!snap || !snap.connected) {
      addLog('warn', `账号 ${slotId} 尚未连接引擎，跳过并发日常`, slotId);
      continue;
    }
    const profile = getSlotProfile(slotId);
    const enabledTasks = DAILY_SEQUENCE.filter((k) => Boolean(profile.tasks[k]));
    if (enabledTasks.length > 0) {
      started++;
      void executeTaskFlow(slotId, enabledTasks);
    }
  }
  return { ok: started > 0, started };
});

ipcMain.handle('helper:run-single-task', async (_event, taskKey, slotId) => {
  const target = normalizeSlotId(slotId);
  if (!TASK_META[taskKey] && taskKey !== 'enter') {
    throw new Error('未知任务类型');
  }
  void executeTaskFlow(target, [taskKey]);
  return { ok: true };
});

ipcMain.handle('helper:scan-stories', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    const categories = getSlotProfile(target).options.miningCategories;
    const scan = await execInEngine(
      target,
      `window.__CS_HELPER__.scanUnreadStories(${JSON.stringify({ categories, sync: true })})`
    );
    slots[target].storyScan = scan;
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

ipcMain.handle('helper:run-story-mining', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  void executeStoryMiningFlow(target);
  return { ok: true };
});

ipcMain.handle('helper:run-quest-push', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  void executeQuestPushFlow(target);
  return { ok: true };
});

ipcMain.handle('helper:run-raid-farm', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  void executeRaidFarmFlow(target);
  return { ok: true };
});

ipcMain.handle('helper:scan-ring', async (_event, unitType, slotId) => {
  const target = normalizeSlotId(slotId);
  const effectiveUnitType =
    unitType === 'summon' || unitType === 'character'
      ? unitType
      : getSlotProfile(target).options.ringUnitType || 'character';
  try {
    const overview = await execInEngine(
      target,
      `window.__CS_HELPER__.getRingOverview(${JSON.stringify({ unitType: effectiveUnitType })})`
    );
    slots[target].ringOverview = overview;
    pushState();
    return { ok: true, overview };
  } catch (err) {
    addLog('warn', `读取洗练数据失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:run-ring-draw', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  void executeRingDrawFlow(target);
  return { ok: true };
});

ipcMain.handle('helper:install-ring-ability', async (_event, payload, slotId) => {
  const target = normalizeSlotId(slotId);
  const rs = slots[target].runningState;
  if (rs.running) {
    const msg = `账号 ${target} 正在执行其他任务，请等待完成后再安装词条`;
    addLog('warn', msg, target);
    return { ok: false, error: msg };
  }
  try {
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.installRingAbility(${JSON.stringify(payload || {})})`
    );
    addLog(res && res.status === 'done' ? 'success' : 'skip', (res && res.summary) || '词条安装完成', target);
    const unitType = payload && payload.unitType === 'summon' ? 'summon' : 'character';
    const updated = await execInEngine(
      target,
      `window.__CS_HELPER__.getRingOverview(${JSON.stringify({ unitType })})`
    ).catch(() => null);
    if (updated) slots[target].ringOverview = updated;
    await pollSingleSlotState(target);
    pushState();
    return { ok: true, result: res };
  } catch (err) {
    const msg = err.message || String(err);
    addLog('error', `安装洗练词条失败：${msg}`, target);
    return { ok: false, error: msg };
  }
});

// ==================== Smart Deck Builder IPCs ====================
async function runDeckAction(slotId, label, engineExpr) {
  const target = normalizeSlotId(slotId);
  const rs = slots[target].runningState;
  if (rs.running) {
    const msg = `账号 ${target} 正在执行其他任务，请等待完成后再操作编队`;
    addLog('warn', msg, target);
    return { ok: false, error: msg };
  }
  try {
    const res = await execInEngine(target, engineExpr);
    if (res && res.summary) {
      addLog('success', res.summary, target);
    }
    const updated = await execInEngine(target, 'window.__CS_HELPER__.getDeckOverview()').catch(() => null);
    if (updated) slots[target].deckOverview = updated;
    await pollSingleSlotState(target);
    pushState();
    return { ok: true, result: res };
  } catch (err) {
    const msg = err.message || String(err);
    addLog('error', `${label}失败：${msg}`, target);
    return { ok: false, error: msg };
  }
}

ipcMain.handle('helper:scan-decks', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    const overview = await execInEngine(target, 'window.__CS_HELPER__.getDeckOverview()');
    slots[target].deckOverview = overview;
    pushState();
    return { ok: true, overview };
  } catch (err) {
    addLog('warn', `读取编队数据失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:deck-auto-organize', async (_event, payload, slotId) => {
  return runDeckAction(
    slotId,
    '智能配队',
    `window.__CS_HELPER__.autoOrganizeDeck(${JSON.stringify(payload || {})})`
  );
});

ipcMain.handle('helper:deck-upgrade-forge', async (_event, payload, slotId) => {
  const res = await runDeckAction(
    slotId,
    payload && payload.autoOrganizeFirst ? '配队并一键升级洗练' : '一键升级与洗练编队',
    `window.__CS_HELPER__.upgradeAndForgeDeck(${JSON.stringify(payload || {})})`
  );
  if (res && res.ok && res.result && res.result.stats) {
    const st = res.result.stats;
    const upg = (st.charsUpgraded || 0) + (st.summonsUpgraded || 0) + (st.equipsUpgraded || 0);
    if (upg > 0) recordDailyStat({ unitsUpgraded: upg });
    pushState();
  }
  return res;
});

ipcMain.handle('helper:deck-organize-equips', async (_event, payload, slotId) => {
  return runDeckAction(
    slotId,
    '自动配装武器',
    `window.__CS_HELPER__.organizeDeckEquipmentsOnly(${JSON.stringify(payload || {})})`
  );
});

ipcMain.handle('helper:deck-six-attrs', async (_event, payload, slotId) => {
  return runDeckAction(
    slotId,
    '一键生成六属性队',
    `window.__CS_HELPER__.autoOrganizeSixAttrDecks(${JSON.stringify(payload || {})})`
  );
});

ipcMain.handle('helper:deck-event-boost', async (_event, payload, slotId) => {
  return runDeckAction(
    slotId,
    '组建活动加成队',
    `window.__CS_HELPER__.buildEventBoostDeck(${JSON.stringify(payload || {})})`
  );
});

ipcMain.handle('helper:deck-copy', async (_event, payload, slotId) => {
  return runDeckAction(
    slotId,
    '复制编队',
    `window.__CS_HELPER__.copyDeck(${JSON.stringify(payload || {})})`
  );
});

ipcMain.handle('helper:deck-rename', async (_event, payload, slotId) => {
  return runDeckAction(
    slotId,
    '修改队名',
    `window.__CS_HELPER__.renameDeck(${JSON.stringify(payload || {})})`
  );
});

ipcMain.handle('helper:deck-clear', async (_event, payload, slotId) => {
  return runDeckAction(
    slotId,
    '清空编队',
    `window.__CS_HELPER__.clearDeck(${JSON.stringify(payload || {})})`
  );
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
    presets.unshift(preset);
    config.deckPresets = presets.slice(0, 30);
    saveConfig();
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
  const presets = Array.isArray(config.deckPresets) ? config.deckPresets : [];
  const preset = presets.find((p) => p.id === (payload && payload.presetId));
  if (!preset) {
    return { ok: false, error: '未找到指定预设' };
  }
  return runDeckAction(
    slotId,
    '套用编队预设',
    `window.__CS_HELPER__.applyDeckPreset(${JSON.stringify({ deckId: payload.deckId, preset })})`
  );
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
  try {
    const overview = await execInEngine(target, 'window.__CS_HELPER__.getScoreAttackOverview()');
    slots[target].scoreAttackOverview = overview;
    pushState();
    return { ok: true, overview };
  } catch (err) {
    addLog('warn', `读取武斗会数据失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:sa-toggle-order', async (_event, payload, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.toggleScoreAttackOrder(${JSON.stringify(payload || {})})`
    );
    if (res && res.summary) addLog('success', res.summary, target);
    const updated = await execInEngine(target, 'window.__CS_HELPER__.getScoreAttackOverview()').catch(() => null);
    if (updated) slots[target].scoreAttackOverview = updated;
    pushState();
    return { ok: true, result: res };
  } catch (err) {
    addLog('error', `更新武斗会词条失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:sa-skip', async (_event, payload, slotId) => {
  const target = normalizeSlotId(slotId);
  const rs = slots[target].runningState;
  if (rs.running) {
    const msg = `账号 ${target} 正在执行其他任务，请等待完成后再扫荡武斗会`;
    addLog('warn', msg, target);
    return { ok: false, error: msg };
  }
  try {
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.skipScoreAttackStage(${JSON.stringify(payload || {})})`
    );
    addLog(res && res.status === 'done' ? 'success' : 'skip', (res && res.summary) || '武斗会扫荡完成', target);
    const updated = await execInEngine(target, 'window.__CS_HELPER__.getScoreAttackOverview()').catch(() => null);
    if (updated) slots[target].scoreAttackOverview = updated;
    await pollSingleSlotState(target);
    pushState();
    return { ok: true, result: res };
  } catch (err) {
    addLog('error', `武斗会扫荡失败：${err.message || err}`, target);
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('helper:run-score-attack', async (_event, payload, slotId) => {
  const target = normalizeSlotId(slotId);
  void executeScoreAttackFlow(target, payload || {});
  return { ok: true };
});

ipcMain.handle('helper:stop-run', (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  const rs = slots[target].runningState;
  if (rs.running) {
    rs.stopping = true;
    rs.progressText = '正在安全停止当前步骤…';
    addLog('warn', '已收到停止指令，将在当前动作返回后立即停止…', target);
    pushState();
  }
  return true;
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

ipcMain.handle('helper:restart-update', () => {
  if (!updater) return { ok: false, error: '更新模块尚未初始化' };
  return updater.restartToApply();
});

ipcMain.handle('helper:rollback-update', () => {
  if (!updater) return { ok: false, error: '更新模块尚未初始化' };
  return updater.rollbackToBundled();
});

ipcMain.handle('helper:open-releases', () => {
  if (!updater) return { ok: false, error: '更新模块尚未初始化' };
  return updater.openReleasesPage();
});

ipcMain.handle('helper:preload-assets', async (_event, scope, slotId) => {
  if (!assetCache) return { ok: false, error: '资源缓存模块尚未初始化' };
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
      getSession: () => session.fromPartition(SLOT_PARTITIONS[target]),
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
  const isLight = (config && config.theme) === 'light';
  const bg = isLight ? '#f4f6fa' : '#0a0f18';
  wikiWindow = new BrowserWindow({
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
  });
  wikiWindow.loadFile(path.join(__dirname, 'renderer', 'wiki.html'));
  wikiWindow.on('closed', () => {
    wikiWindow = null;
  });
  return true;
}

ipcMain.handle('helper:open-wiki', () => {
  return openWikiWindow();
});

ipcMain.handle('wiki:get-meta', () => {
  return {
    theme: (config && config.theme) || 'light',
    slotCount: getSlotCount(),
    dualMode: getSlotCount() >= 2,
    activeSlot: normalizeSlotId(config && config.activeSlot),
    slot2Active: Boolean(slots[2].view && !slots[2].view.webContents.isDestroyed()),
    slot3Active: Boolean(slots[3].view && !slots[3].view.webContents.isDestroyed()),
    dict: EXACT_DICT,
    cache: translationCache,
  };
});

let allowedWikiAssetOrigin = '';

ipcMain.handle('wiki:get-data', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  try {
    const data = await execInEngine(target, 'window.__CS_HELPER__.getWikiData()');
    if (data && data.assetHostUrl) {
      try {
        allowedWikiAssetOrigin = new URL(data.assetHostUrl).origin;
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
    const history = (loadAssetHistory()[String(target)] || []).slice(-30);
    return { ok: true, slotId: target, data, history };
  } catch (err) {
    return { ok: false, slotId: target, error: err.message || String(err) };
  }
});

ipcMain.handle('wiki:quick-mine', async (_event, slotId) => {
  const target = normalizeSlotId(slotId);
  if (slots[target].runningState.running) {
    return { ok: false, error: `账号 ${target} 当前正在执行其他自动化任务` };
  }
  void executeStoryMiningFlow(target);
  return { ok: true, message: `已启动账号 ${target} 一键剧情挖矿，可在主界面查看进度` };
});

ipcMain.handle('wiki:upgrade-unit', async (_event, slotId, kind, unitId) => {
  const target = normalizeSlotId(slotId);
  try {
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.upgradeSingleUnit(${JSON.stringify(kind)}, ${JSON.stringify(Number(unitId) || 0)})`
    );
    if (res && res.upgraded) recordDailyStat({ unitsUpgraded: res.upgraded });
    if (res && res.summary) addLog(res.status === 'done' ? 'success' : 'info', res.summary, target);
    await pollSingleSlotState(target);
    pushState();
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('wiki:breakthrough-unit', async (_event, slotId, kind, unitId) => {
  const target = normalizeSlotId(slotId);
  try {
    const res = await execInEngine(
      target,
      `window.__CS_HELPER__.exceedLimitByPiece(${JSON.stringify(kind)}, ${JSON.stringify(Number(unitId) || 0)})`
    );
    if (res && res.broken) recordDailyStat({ unitsBroken: res.broken });
    if (res && res.summary) addLog(res.status === 'done' ? 'success' : 'info', res.summary, target);
    await pollSingleSlotState(target);
    pushState();
    return { ok: true, ...res };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
});

ipcMain.handle('wiki:breakthrough-all', async (_event, slotId, list) => {
  const target = normalizeSlotId(slotId);
  const items = Array.isArray(list) ? list : [];
  let doneCount = 0;
  const summaries = [];
  for (const it of items) {
    try {
      const res = await execInEngine(
        target,
        `window.__CS_HELPER__.exceedLimitByPiece(${JSON.stringify(it.kind)}, ${JSON.stringify(Number(it.id) || 0)})`
      );
      if (res && res.broken) {
        doneCount += res.broken;
        summaries.push(res.summary);
        addLog('success', res.summary, target);
      }
    } catch {}
    await sleep(220);
  }
  if (doneCount > 0) recordDailyStat({ unitsBroken: doneCount });
  await pollSingleSlotState(target);
  pushState();
  return { ok: true, doneCount, summaries };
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

ipcMain.handle('wiki:translate-texts', async (_event, texts) => {
  const list = Array.isArray(texts) ? [...new Set(texts.map((x) => String(x || '').trim()).filter(Boolean))] : [];
  if (list.length === 0) return { ok: true, map: {}, newlyTranslated: 0 };
  const resultMap = {};
  const needFetch = [];
  for (const t of list) {
    if (EXACT_DICT[t]) resultMap[t] = EXACT_DICT[t];
    else if (translationCache[t]) resultMap[t] = translationCache[t];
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

const wikiIconCache = new Map();
ipcMain.handle('wiki:get-icon', async (_event, rawUrl) => {
  const url = String(rawUrl || '').trim();
  let parsed = null;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const isAllowedOrigin =
    (allowedWikiAssetOrigin && parsed.origin === allowedWikiAssetOrigin) ||
    /(crave-saga\.[a-z0-9.-]+|cravesaga[a-z0-9.-]*|ero-labs\.[a-z0-9.-]+|erolabsshare\.net|cloudfront\.net|amazonaws\.com|akamaized\.net|cdn[a-z0-9.-]*)$/i.test(
      parsed.hostname
    );
  if (parsed.protocol !== 'https:' || !isAllowedOrigin) {
    return null;
  }
  if (wikiIconCache.has(url)) return wikiIconCache.get(url);
  try {
    const netSession = session.fromPartition(SLOT_PARTITIONS[1]);
    const fetchFn = netSession && typeof netSession.fetch === 'function' ? netSession.fetch.bind(netSession) : electronNet.fetch;
    const refererOrigin = (slots[1] && slots[1].detectedGameFrameOrigin) || allowedWikiAssetOrigin || 'https://www.ero-labs.com';
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Referer: `${refererOrigin}/`,
      },
    });
    if (!res.ok) {
      wikiIconCache.set(url, null);
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const mime = res.headers.get('content-type') || 'image/png';
    const dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
    if (wikiIconCache.size > 1200) {
      const firstKey = wikiIconCache.keys().next().value;
      wikiIconCache.delete(firstKey);
    }
    wikiIconCache.set(url, dataUrl);
    return dataUrl;
  } catch {
    return null;
  }
});

app.whenReady().then(() => {
  loadTranslationCache();
  return createMainWindow();
});

app.on('window-all-closed', () => {
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    void createMainWindow();
  }
});
