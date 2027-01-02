'use strict';

/**
 * Dual-Server Region & Platform Registry for Crave Saga (JP DMM/FANZA + TW EROLABS).
 * Supports per-slot independent server selection (1~3 slots, mix JP & TW freely),
 * per-region isolated session partitions, and per-region independent proxy routing.
 */

const APP_DISPLAY_NAME = '神绊双服助手';

const EDITIONS = {
  jp_r18: {
    id: 'jp_r18',
    region: 'jp',
    platform: 'dmm',
    shortLabel: '日服 R18',
    label: '日服 R18 (FANZA)',
    badgeText: '日服 R18',
    entryUrl: 'https://play.games.dmm.co.jp/game/cravesagax',
    loginUrl:
      'https://accounts.dmm.co.jp/service/login/password/=/path=https%3A%2F%2Fplay.games.dmm.co.jp%2Fgame%2Fcravesagax/channel=games',
    defaultCnPatch: true,
  },
  jp_all: {
    id: 'jp_all',
    region: 'jp',
    platform: 'dmm',
    shortLabel: '日服全年龄',
    label: '日服全年龄 (DMM)',
    badgeText: '日服',
    entryUrl: 'https://play.games.dmm.com/game/cravesaga',
    loginUrl:
      'https://accounts.dmm.com/service/login/password/=/path=https%3A%2F%2Fplay.games.dmm.com%2Fgame%2Fcravesaga/channel=games',
    defaultCnPatch: true,
  },
  tw_com: {
    id: 'tw_com',
    region: 'tw',
    platform: 'erolabs',
    shortLabel: '台服主站',
    label: '台服 EROLABS 简中 (.com)',
    badgeText: '台服',
    entryUrl: 'https://www.ero-labs.com/cn/game/crave-saga-x',
    loginUrl: 'https://www.ero-labs.com/cn/login.html',
    defaultCnPatch: false,
  },
  tw_cloud: {
    id: 'tw_cloud',
    region: 'tw',
    platform: 'erolabs',
    shortLabel: '台服镜像',
    label: '台服 EROLABS 简中 (.cloud)',
    badgeText: '台服镜像',
    entryUrl: 'https://www.ero-labs.cloud/cn/game/crave-saga-x',
    loginUrl: 'https://www.ero-labs.cloud/cn/login.html',
    defaultCnPatch: false,
  },
};

const EDITION_LIST = [
  EDITIONS.tw_com,
  EDITIONS.tw_cloud,
  EDITIONS.jp_r18,
  EDITIONS.jp_all,
];

const DEFAULT_EDITION = 'tw_com';

const EROLABS_PRESET_URLS = {
  com: EDITIONS.tw_com.entryUrl,
  cloud: EDITIONS.tw_cloud.entryUrl,
};

const EROLABS_PRESET_LIST = [
  { key: 'com', label: 'EROLABS 简中主站 (ero-labs.com)', url: EROLABS_PRESET_URLS.com },
  { key: 'cloud', label: 'EROLABS 简中备用镜像 (ero-labs.cloud)', url: EROLABS_PRESET_URLS.cloud },
];

const DEFAULT_ENTRY_URL = EDITIONS.tw_com.entryUrl;

function normalizeEditionId(raw) {
  const k = String(raw || '').trim().toLowerCase();
  if (EDITIONS[k]) return k;
  if (k === 'r18' || k === 'jp') return 'jp_r18';
  if (k === 'all') return 'jp_all';
  if (k === 'tw' || k === 'com') return 'tw_com';
  if (k === 'cloud') return 'tw_cloud';
  return DEFAULT_EDITION;
}

function getEditionMeta(editionId) {
  return EDITIONS[normalizeEditionId(editionId)] || EDITIONS[DEFAULT_EDITION];
}

function getRegionGroup(editionId) {
  return getEditionMeta(editionId).region; // 'jp' | 'tw'
}

const ALLOWED_ENTRY_HOST_RE =
  /^(?:[a-z0-9-]+\.)*(?:ero-labs\.com|ero-labs\.cloud|erolabs\.cloud|erolabsshare\.net|crave-saga\.net|crave-saga\.com|crave-saga\.jp|cravesaga\.com|cravesaga\.jp)$/i;

function normalizeEntryUrl(rawUrl, fallback = DEFAULT_ENTRY_URL) {
  const s = String(rawUrl || '').trim();
  if (!s) return fallback;
  try {
    const u = new URL(s);
    if (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      ALLOWED_ENTRY_HOST_RE.test(u.hostname.toLowerCase())
    ) {
      return u.toString();
    }
  } catch {}
  return fallback;
}

function deriveLoginUrl(entryUrl, editionId) {
  const meta = getEditionMeta(editionId);
  if (meta.region === 'jp') {
    return meta.loginUrl;
  }
  const clean = normalizeEntryUrl(entryUrl, meta.entryUrl);
  try {
    const u = new URL(clean);
    if (/^(?:[a-z0-9-]+\.)*(?:ero-labs\.com|ero-labs\.cloud|erolabs\.cloud)$/i.test(u.hostname)) {
      const langSeg = /^\/(cn|zh|en|ja|ko)\//i.exec(u.pathname);
      const lang = langSeg ? langSeg[1].toLowerCase() : 'cn';
      return `${u.origin}/${lang}/login.html`;
    }
    return `${u.origin}/`;
  } catch {
    return meta.loginUrl;
  }
}

function getEntryUrlForEdition(editionId, customTwUrl) {
  const meta = getEditionMeta(editionId);
  if (meta.region === 'jp') {
    return meta.entryUrl;
  }
  if (customTwUrl && String(customTwUrl).trim()) {
    // Only override if customTwUrl differs from default presets or user explicitly typed a custom mirror
    return normalizeEntryUrl(customTwUrl, meta.entryUrl);
  }
  return meta.entryUrl;
}

/**
 * Isolated Electron session partitions keyed by (regionGroup, slotId).
 * Switching Slot 1 between JP and TW preserves BOTH login cookies!
 */
const REGION_SLOT_PARTITIONS = {
  jp: {
    1: 'persist:cravesaga-dual-jp-1',
    2: 'persist:cravesaga-dual-jp-2',
    3: 'persist:cravesaga-dual-jp-3',
    4: 'persist:cravesaga-dual-jp-4',
  },
  tw: {
    1: 'persist:cravesaga-dual-tw-1',
    2: 'persist:cravesaga-dual-tw-2',
    3: 'persist:cravesaga-dual-tw-3',
    4: 'persist:cravesaga-dual-tw-4',
  },
};

function getPartitionForSlot(editionId, slotId) {
  const rg = getRegionGroup(editionId);
  const sid = [1, 2, 3, 4].includes(Number(slotId)) ? Number(slotId) : 1;
  return REGION_SLOT_PARTITIONS[rg][sid];
}

// Known host patterns for DMM/FANZA & EROLABS login / OAuth popups and game frames
const ALLOWED_POPUP_HOST_RE =
  /^(?:[a-z0-9-]+\.)*(?:dmm\.co\.jp|dmm\.com|dmmgames\.com|fanza\.co\.jp|ero-labs\.com|ero-labs\.cloud|erolabs\.cloud|erolabsshare\.net|crave-saga\.net|crave-saga\.com|crave-saga\.jp|cravesaga\.com|cravesaga\.jp|google\.com|twitter\.com|x\.com|apple\.com|facebook\.com)$/i;

// Note: main.js tests DMM_HOST_RE / EROLABS_HOST_RE against both hostnames and full URLs
const DMM_HOST_RE =
  /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:dmm\.co\.jp|dmm\.com|dmmgames\.com|fanza\.co\.jp)(?::\d+)?(?:[/?#]|$)/i;
const EROLABS_HOST_RE =
  /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:ero-labs\.com|ero-labs\.cloud|erolabs\.cloud|erolabsshare\.net)(?::\d+)?(?:[/?#]|$)/i;
const GAME_CLIENT_URL_RE = /(crave-saga|cravesaga|c-saga|csaga)/i;

const JP_DEFAULT_TASKS = {
  freeGemShop: true,
  vipReward: true,
  dailyQuiz: true,
  freeGacha: true,
  goldShop: true,
  guildCheer: true,
  dailyTraining: true,
  growthQuest: false,
  eventDailyQuests: false,
  harvest: true,
  expedition: true,
  missions: true,
  battlePass: true,
  eventBoxGacha: false,
  equipSale: false,
  presents: false,
};

const TW_DEFAULT_TASKS = {
  freeGemShop: true,
  vipReward: false,
  dailyQuiz: false,
  freeGacha: true,
  goldShop: true,
  guildCheer: true,
  dailyTraining: true,
  growthQuest: false,
  eventDailyQuests: false,
  harvest: true,
  expedition: true,
  missions: true,
  battlePass: false,
  eventBoxGacha: false,
  equipSale: false,
  presents: false,
};

module.exports = {
  APP_DISPLAY_NAME,
  EDITIONS,
  EDITION_LIST,
  DEFAULT_EDITION,
  EROLABS_PRESET_URLS,
  EROLABS_PRESET_LIST,
  DEFAULT_ENTRY_URL,
  REGION_SLOT_PARTITIONS,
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
};
