'use strict';

/**
 * Region & platform configuration for Crave Saga TW (EROLABS Web Edition).
 * Centralizes entry URLs, session partitions, and feature-gating metadata
 * so JP-ahead features degrade cleanly without deleting reusable code.
 */

const REGION_ID = 'tw';
const PLATFORM_ID = 'erolabs';
const APP_DISPLAY_NAME = '神绊台服助手';

const EROLABS_PRESET_URLS = {
  com: 'https://www.ero-labs.com/zh/game/crave-saga-x',
  cloud: 'https://www.ero-labs.cloud/zh/game/crave-saga-x',
};

const EROLABS_PRESET_LIST = [
  { key: 'com', label: 'EROLABS 主站 (ero-labs.com)', url: EROLABS_PRESET_URLS.com },
  { key: 'cloud', label: 'EROLABS 备用镜像 (ero-labs.cloud)', url: EROLABS_PRESET_URLS.cloud },
];

const DEFAULT_ENTRY_URL = EROLABS_PRESET_URLS.com;

function normalizeEntryUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return DEFAULT_ENTRY_URL;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.toString();
    }
  } catch {}
  return DEFAULT_ENTRY_URL;
}

function deriveLoginUrl(entryUrl) {
  const clean = normalizeEntryUrl(entryUrl);
  try {
    const u = new URL(clean);
    if (/ero-labs\./i.test(u.hostname)) {
      return `${u.origin}/zh/login.html`;
    }
    return `${u.origin}/`;
  } catch {
    return 'https://www.ero-labs.com/zh/login.html';
  }
}

const SLOT_PARTITIONS = {
  1: 'persist:erolabs-cravesaga-tw',
  2: 'persist:erolabs-cravesaga-tw-2',
  3: 'persist:erolabs-cravesaga-tw-3',
};

// Known host patterns for EROLABS login / OAuth popups and game frames
const ALLOWED_POPUP_HOST_RE =
  /(?:^|\.)(ero-labs\.[a-z0-9.-]+|erolabsshare\.net|crave-saga\.[a-z0-9.-]+|cravesaga[a-z0-9.-]*|google\.com|twitter\.com|x\.com|apple\.com|facebook\.com)$/i;

const EROLABS_HOST_RE = /(?:^|[/.])(ero-labs\.[a-z0-9.-]+|erolabsshare\.net)/i;
const GAME_CLIENT_URL_RE = /(crave-saga|cravesaga|c-saga|csaga)/i;

// Tasks that are more likely to differ or be unimplemented on TW (1 year behind JP).
// They are still checked dynamically by engine-bridge detectCapabilities(), and
// default to unchecked on TW until verified.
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
  REGION_ID,
  PLATFORM_ID,
  APP_DISPLAY_NAME,
  EROLABS_PRESET_URLS,
  EROLABS_PRESET_LIST,
  DEFAULT_ENTRY_URL,
  SLOT_PARTITIONS,
  ALLOWED_POPUP_HOST_RE,
  EROLABS_HOST_RE,
  GAME_CLIENT_URL_RE,
  TW_DEFAULT_TASKS,
  normalizeEntryUrl,
  deriveLoginUrl,
};
