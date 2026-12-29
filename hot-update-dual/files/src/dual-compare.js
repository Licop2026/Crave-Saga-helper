'use strict';

/**
 * Dual-server (JP vs TW) comparison & "JP Clairvoyance" gem planner.
 * Pure, deterministic, side-effect-free logic so both Electron main/renderer
 * and offline QA scripts can test it thoroughly.
 */

const DAY_MS = 86400000;
const DEFAULT_LAG_DAYS = 180;
const MIN_LAG_DAYS = 14;
const MAX_LAG_DAYS = 1095;

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeSeriesKey(name) {
  return String(name || '')
    .replace(/[\[【（(][^\]】）)]*(?:復刻|复刻|リバイバル|revival|rerun)[^\]】）)]*[\]】）)]/gi, '')
    .replace(/(?:復刻|复刻|リバイバル|revival|rerun)/gi, '')
    .replace(/第\s*\d+\s*[回弹彈期]/g, '')
    .replace(/[\s　・·\-_!！?？~～「」『』【】]/g, '')
    .toLowerCase();
}

function resolveAssetUrl(rawPath, assetHostUrl) {
  const p = String(rawPath || '').trim();
  if (!p) return '';
  if (/^https?:\/\//i.test(p)) return p;
  const host = String(assetHostUrl || '').trim();
  if (!host) return '';
  return host.replace(/\/?$/, '/') + p.replace(/^\/+/, '');
}

function compactUnit(u, kind, assetHostUrl = '') {
  if (!u || !u.id) return null;
  const rawAttrCode = u.attrCode != null ? Number(u.attrCode) : Number(u.attr);
  const attrCode = Number.isFinite(rawAttrCode) && rawAttrCode > 0 ? rawAttrCode : 0;
  const attrLabel = String(
    u.attrLabel ||
      (typeof u.attr === 'string' && u.attr && !/^\d+$/.test(u.attr) && u.attr !== '无' ? u.attr : '') ||
      ''
  );
  return {
    id: Number(u.id),
    kind: kind || (u.kind === 'summon' ? 'summon' : 'character'),
    name: String(u.name || ''),
    rarity: Number(u.rarity || 0),
    rarityLabel: String(u.rarityLabel || ''),
    attr: attrCode,
    attrLabel,
    statusType: Number(u.statusType || 0),
    statusTypeLabel: String(u.statusTypeLabel || ''),
    owned: u.owned === true ? true : u.owned === false ? false : null,
    level: u.level != null ? Number(u.level) : null,
    releaseStartDate: String(u.releaseStartDate || u.fromDate || ''),
    releaseStartTs: toNum(u.releaseStartTs || u.fromTs, 0),
    iconUrl: resolveAssetUrl(u.iconUrl || u.iconPath || u.icon || '', assetHostUrl),
  };
}

function estimateEventRewardGems(e) {
  const rg = e && e.rewardGems && typeof e.rewardGems === 'object' ? e.rewardGems : null;
  const daoTotal = rg ? Math.max(0, Math.round(toNum(rg.total, 0))) : 0;
  if (daoTotal > 0) {
    return {
      total: daoTotal,
      questClear: Math.max(0, Math.round(toNum(rg.questClear, 0))),
      questAchieve: Math.max(0, Math.round(toNum(rg.questAchieve, 0))),
      raidClear: Math.max(0, Math.round(toNum(rg.raidClear, 0))),
      story: Math.max(0, Math.round(toNum(rg.story, 0))),
      source: 'dao',
      estimated: false,
    };
  }
  const tp = String((e && e.typeLabel) || '');
  const isRerun = Boolean(e && e.isRerun);
  let fallback = 1200;
  if (/爬塔|魔塔/.test(tp)) fallback = 1500;
  else if (/公会武斗/.test(tp)) fallback = 1200;
  else if (/个人武斗/.test(tp)) fallback = 1000;
  else if (/剧情|RAID|箱子|关卡/.test(tp)) fallback = isRerun ? 600 : 1200;
  else if (isRerun) fallback = 600;
  return {
    total: fallback,
    questClear: 0,
    questAchieve: 0,
    raidClear: 0,
    story: 0,
    source: 'estimated',
    estimated: true,
  };
}

function compactEvent(e, assetHostUrl = '') {
  if (!e || !e.eventId) return null;
  const rg = e.rewardGems && typeof e.rewardGems === 'object'
    ? {
        total: Math.max(0, Math.round(toNum(e.rewardGems.total, 0))),
        questClear: Math.max(0, Math.round(toNum(e.rewardGems.questClear, 0))),
        questAchieve: Math.max(0, Math.round(toNum(e.rewardGems.questAchieve, 0))),
        raidClear: Math.max(0, Math.round(toNum(e.rewardGems.raidClear, 0))),
        story: Math.max(0, Math.round(toNum(e.rewardGems.story, 0))),
        source: String(e.rewardGems.source || 'none'),
      }
    : null;
  return {
    eventId: Number(e.eventId),
    name: String(e.name || ''),
    typeLabel: String(e.typeLabel || ''),
    status: String(e.status || 'unknown'),
    fromTs: toNum(e.fromTs, 0),
    toTs: toNum(e.toTs, 0),
    fromDate: String(e.fromDate || ''),
    toDate: String(e.toDate || ''),
    isRerun: Boolean(e.isRerun),
    seriesKey: String(e.seriesKey || normalizeSeriesKey(e.name)),
    bannerUrl: resolveAssetUrl(e.bannerUrl || '', assetHostUrl),
    boostUnitIds: Array.isArray(e.boostUnits)
      ? e.boostUnits.map((u) => Number(u.id || u.unitId || 0)).filter(Boolean)
      : Array.isArray(e.boostUnitIds)
        ? e.boostUnitIds.map(Number).filter(Boolean)
        : [],
    rewardGems: rg,
  };
}

function compactGacha(g, assetHostUrl = '') {
  if (!g || !g.gachaId) return null;
  const pickups = Array.isArray(g.pickupUnits)
    ? g.pickupUnits
        .map((u) => ({
          id: Number(u.id || u.unitId || 0),
          kind: u.kind === 'summon' ? 'summon' : 'character',
          name: String(u.name || ''),
          rarity: Number(u.rarity || 0),
          attr: Number(u.attrCode != null ? u.attrCode : u.attr || 0) || 0,
        }))
        .filter((u) => u.id > 0)
    : [];
  return {
    gachaId: Number(g.gachaId),
    name: String(g.name || ''),
    typeLabel: String(g.typeLabel || ''),
    status: String(g.status || 'unknown'),
    fromTs: toNum(g.fromTs, 0),
    toTs: toNum(g.toTs, 0),
    fromDate: String(g.fromDate || ''),
    toDate: String(g.toDate || ''),
    bannerUrl: resolveAssetUrl(g.bannerUrl || '', assetHostUrl),
    pickupUnits: pickups,
  };
}

/**
 * Build a privacy-safe regional snapshot (no userCd/displayId/credentials).
 */
function buildRegionalSnapshot(prevSnap, { slotId, region, wikiData, scheduleData, now = Date.now() }) {
  const base = prevSnap && typeof prevSnap === 'object' ? { ...prevSnap } : {};
  const next = {
    region: region === 'jp' ? 'jp' : 'tw',
    slotId: Number(slotId) || base.slotId || 1,
    updatedAt: now,
    wikiUpdatedAt: base.wikiUpdatedAt || 0,
    scheduleUpdatedAt: base.scheduleUpdatedAt || 0,
    assetHostUrl: String(
      (wikiData && wikiData.assetHostUrl) ||
        (scheduleData && scheduleData.assetHostUrl) ||
        base.assetHostUrl ||
        ''
    ),
    accountSummary: base.accountSummary || null,
    characters: Array.isArray(base.characters) ? base.characters : [],
    summons: Array.isArray(base.summons) ? base.summons : [],
    events: Array.isArray(base.events) ? base.events : [],
    gachas: Array.isArray(base.gachas) ? base.gachas : [],
  };

  if (wikiData && typeof wikiData === 'object') {
    next.wikiUpdatedAt = now;
    if (wikiData.account) {
      const a = wikiData.account;
      next.accountSummary = {
        level: toNum(a.level, 0),
        freeGem: a.freeGem != null ? toNum(a.freeGem, 0) : null,
        paidGem: a.paidGem != null ? toNum(a.paidGem, 0) : null,
        totalGem: a.totalGem != null ? toNum(a.totalGem, 0) : null,
        unreadStories: toNum(a.unreadStories, 0),
        unreadStoryGems: toNum(a.unreadStoryGems, 0),
        claimableNowGems: toNum(a.freeGemSummary && a.freeGemSummary.claimableNowGems, 0),
        charOwned: a.charOwned != null ? toNum(a.charOwned, 0) : null,
        charTotal: toNum(a.charTotal, 0),
        summonOwned: a.summonOwned != null ? toNum(a.summonOwned, 0) : null,
        summonTotal: toNum(a.summonTotal, 0),
      };
    }
    if (Array.isArray(wikiData.characters)) {
      next.characters = wikiData.characters.map((u) => compactUnit(u, 'character', next.assetHostUrl)).filter(Boolean);
    }
    if (Array.isArray(wikiData.summons)) {
      next.summons = wikiData.summons.map((u) => compactUnit(u, 'summon', next.assetHostUrl)).filter(Boolean);
    }
  }

  if (scheduleData && typeof scheduleData === 'object' && !scheduleData.error) {
    next.scheduleUpdatedAt = now;
    if (Array.isArray(scheduleData.events)) {
      next.events = scheduleData.events.map((e) => compactEvent(e, next.assetHostUrl)).filter(Boolean);
    }
    if (Array.isArray(scheduleData.gachas)) {
      next.gachas = scheduleData.gachas.map((g) => compactGacha(g, next.assetHostUrl)).filter(Boolean);
    }
  }

  return next;
}

/**
 * Estimate version lag in days between JP and TW by matching overlapping
 * events and gachas that have valid start timestamps on both servers.
 */
function estimateVersionLagDays(jpSnap, twSnap) {
  const samples = [];
  if (!jpSnap || !twSnap) {
    return { lagDays: DEFAULT_LAG_DAYS, sampleCount: 0, source: 'default', samples: [] };
  }

  const jpEventsById = new Map();
  for (const e of jpSnap.events || []) {
    if (e && e.eventId && e.fromTs > 0) jpEventsById.set(Number(e.eventId), e);
  }
  for (const e of twSnap.events || []) {
    if (!e || !e.eventId || !(e.fromTs > 0)) continue;
    const jpEv = jpEventsById.get(Number(e.eventId));
    if (!jpEv || !(jpEv.fromTs > 0)) continue;
    const diffDays = Math.round((e.fromTs - jpEv.fromTs) / DAY_MS);
    if (diffDays >= MIN_LAG_DAYS && diffDays <= MAX_LAG_DAYS) {
      samples.push({ kind: 'event', id: e.eventId, name: e.name || jpEv.name, diffDays, jpFromTs: jpEv.fromTs, twFromTs: e.fromTs });
    }
  }

  const jpGachasById = new Map();
  for (const g of jpSnap.gachas || []) {
    if (g && g.gachaId && g.fromTs > 0 && g.status !== 'permanent') jpGachasById.set(Number(g.gachaId), g);
  }
  for (const g of twSnap.gachas || []) {
    if (!g || !g.gachaId || !(g.fromTs > 0) || g.status === 'permanent') continue;
    const jpG = jpGachasById.get(Number(g.gachaId));
    if (!jpG || !(jpG.fromTs > 0)) continue;
    const diffDays = Math.round((g.fromTs - jpG.fromTs) / DAY_MS);
    if (diffDays >= MIN_LAG_DAYS && diffDays <= MAX_LAG_DAYS) {
      samples.push({ kind: 'gacha', id: g.gachaId, name: g.name || jpG.name, diffDays, jpFromTs: jpG.fromTs, twFromTs: g.fromTs });
    }
  }

  if (samples.length === 0) {
    return { lagDays: DEFAULT_LAG_DAYS, sampleCount: 0, source: 'default', samples: [] };
  }

  // Prefer recent matches (latest TW dates) to track current pacing accurately
  samples.sort((a, b) => b.twFromTs - a.twFromTs);
  const recent = samples.slice(0, 12);
  const diffs = recent.map((s) => s.diffDays).sort((a, b) => a - b);
  const mid = Math.floor(diffs.length / 2);
  const median = diffs.length % 2 === 1 ? diffs[mid] : Math.round((diffs[mid - 1] + diffs[mid]) / 2);

  return {
    lagDays: Math.max(MIN_LAG_DAYS, Math.min(MAX_LAG_DAYS, median)),
    sampleCount: samples.length,
    source: 'measured',
    samples: recent.slice(0, 5),
  };
}

function isStarterOrPermanentGacha(g) {
  if (!g) return true;
  if (g.status === 'permanent' || g.typeLabel === '常驻卡池') return true;
  return /白金|プラチナ|武器扭蛋|武器ガチャ|新玩家|初心者|スタートダッシュ|レアガチャ|チュートリアル/i.test(g.name || '');
}

function formatIsoDate(ts) {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Compute full JP vs TW comparison dataset (units, future gachas, future events, box diff).
 */
function computeDualServerComparison(jpSnap, twSnap, options = {}) {
  const nowMs = toNum(options.nowMs, Date.now());
  const translateName = typeof options.translateName === 'function' ? options.translateName : (s) => s;
  const lagEstimate = estimateVersionLagDays(jpSnap, twSnap);
  const effectiveLagDays =
    Number.isFinite(Number(options.overrideLagDays)) && Number(options.overrideLagDays) > 0
      ? Math.max(1, Math.min(MAX_LAG_DAYS, Math.round(Number(options.overrideLagDays))))
      : lagEstimate.lagDays;

  const hasJp = Boolean(jpSnap && ((jpSnap.characters && jpSnap.characters.length) || (jpSnap.events && jpSnap.events.length) || (jpSnap.gachas && jpSnap.gachas.length)));
  const hasTw = Boolean(twSnap && ((twSnap.characters && twSnap.characters.length) || (twSnap.events && twSnap.events.length) || (twSnap.gachas && twSnap.gachas.length)));

  // Index JP gachas by pickup unit so we can annotate future units with their JP debut date
  const unitDebutByKey = new Map();
  for (const g of (jpSnap && jpSnap.gachas) || []) {
    if (!g || isStarterOrPermanentGacha(g) || !(g.fromTs > 0)) continue;
    for (const u of g.pickupUnits || []) {
      const key = `${u.kind}:${u.id}`;
      const prev = unitDebutByKey.get(key);
      if (!prev || g.fromTs < prev.jpFromTs) {
        unitDebutByKey.set(key, {
          gachaId: g.gachaId,
          gachaName: g.name,
          jpFromTs: g.fromTs,
          jpFromDate: g.fromDate || formatIsoDate(g.fromTs),
        });
      }
    }
  }

  // Compare units (characters + summons)
  const compareUnitLists = (jpList, twList, kind) => {
    const jpMap = new Map();
    const twMap = new Map();
    for (const u of jpList || []) if (u && u.id) jpMap.set(Number(u.id), u);
    for (const u of twList || []) if (u && u.id) twMap.set(Number(u.id), u);
    const allIds = new Set([...jpMap.keys(), ...twMap.keys()]);

    const futureOnlyJp = [];
    const bothReleased = [];
    const onlyTw = [];

    for (const id of allIds) {
      const jp = jpMap.get(id) || null;
      const tw = twMap.get(id) || null;
      const debut = unitDebutByKey.get(`${kind}:${id}`) || null;
      const jpTs = toNum((jp && jp.releaseStartTs) || (debut && debut.jpFromTs), 0);
      const estTwTs = jpTs > 0 ? jpTs + effectiveLagDays * DAY_MS : 0;

      const jpDisplayName = jp ? translateName(jp.name) || jp.name : '';
      const merged = {
        id,
        kind,
        name: (tw && tw.name) || jpDisplayName || (jp && jp.name) || `#${id}`,
        jpName: jp ? jp.name : '',
        twName: tw ? tw.name : '',
        rarity: (tw && tw.rarity) || (jp && jp.rarity) || 0,
        rarityLabel: (tw && tw.rarityLabel) || (jp && jp.rarityLabel) || '',
        attr: (tw && tw.attr) || (jp && jp.attr) || 0,
        attrLabel: (tw && tw.attrLabel) || (jp && jp.attrLabel) || '',
        statusType: (tw && tw.statusType) || (jp && jp.statusType) || 0,
        statusTypeLabel: (tw && tw.statusTypeLabel) || (jp && jp.statusTypeLabel) || '',
        iconUrl: (tw && tw.iconUrl) || (jp && jp.iconUrl) || '',
        iconRegion: tw && tw.iconUrl ? 'tw' : jp && jp.iconUrl ? 'jp' : '',
        jpReleased: Boolean(jp),
        twReleased: Boolean(tw),
        jpOwned: jp ? jp.owned : null,
        twOwned: tw ? tw.owned : null,
        jpLevel: jp ? jp.level : null,
        twLevel: tw ? tw.level : null,
        jpDebutDate: (jp && jp.releaseStartDate) || (debut && debut.jpFromDate) || '',
        jpDebutTs: jpTs,
        jpDebutGachaName: debut ? debut.gachaName : '',
        estTwTs,
        estTwDate: estTwTs > 0 ? formatIsoDate(estTwTs) : '',
        daysUntilEstTw: estTwTs > 0 ? Math.ceil((estTwTs - nowMs) / DAY_MS) : null,
      };

      if (jp && !tw) {
        merged.releaseStatus = hasTw ? 'unreleased_tw' : 'tw_unknown';
        futureOnlyJp.push(merged);
      } else if (jp && tw) {
        merged.releaseStatus = 'both';
        if (jp.owned === true && tw.owned === true) merged.ownershipDiff = 'both_owned';
        else if (jp.owned === true && tw.owned === false) merged.ownershipDiff = 'jp_only_owned';
        else if (jp.owned === false && tw.owned === true) merged.ownershipDiff = 'tw_only_owned';
        else if (jp.owned === false && tw.owned === false) merged.ownershipDiff = 'neither_owned';
        else merged.ownershipDiff = 'unknown';
        bothReleased.push(merged);
      } else if (tw && !jp) {
        merged.releaseStatus = hasJp ? 'tw_exclusive_or_shifted' : 'jp_unknown';
        onlyTw.push(merged);
      }
    }

    futureOnlyJp.sort((a, b) => (b.rarity - a.rarity) || ((a.estTwTs || Number.MAX_SAFE_INTEGER) - (b.estTwTs || Number.MAX_SAFE_INTEGER)) || (b.id - a.id));
    bothReleased.sort((a, b) => (b.rarity - a.rarity) || (b.id - a.id));

    return { futureOnlyJp, bothReleased, onlyTw };
  };

  const charDiff = compareUnitLists(jpSnap && jpSnap.characters, twSnap && twSnap.characters, 'character');
  const summonDiff = compareUnitLists(jpSnap && jpSnap.summons, twSnap && twSnap.summons, 'summon');

  // Future Gachas (present in JP schedule, absent in TW schedule)
  const twGachaIds = new Set(((twSnap && twSnap.gachas) || []).map((g) => Number(g.gachaId)).filter(Boolean));
  const twCharIds = new Set(((twSnap && twSnap.characters) || []).map((u) => Number(u.id)).filter(Boolean));
  const twSummonIds = new Set(((twSnap && twSnap.summons) || []).map((u) => Number(u.id)).filter(Boolean));

  const futureGachas = [];
  for (const g of (jpSnap && jpSnap.gachas) || []) {
    if (!g || !g.gachaId || isStarterOrPermanentGacha(g)) continue;
    if (hasTw && twGachaIds.has(Number(g.gachaId))) continue;
    const estTwTs = g.fromTs > 0 ? g.fromTs + effectiveLagDays * DAY_MS : 0;
    const daysUntilEstTw = estTwTs > 0 ? Math.ceil((estTwTs - nowMs) / DAY_MS) : null;
    const pickups = (g.pickupUnits || []).map((u) => {
      const releasedInTw = hasTw
        ? (u.kind === 'summon' ? twSummonIds.has(u.id) : twCharIds.has(u.id))
        : null;
      return {
        ...u,
        displayName: translateName(u.name) || u.name,
        releasedInTw,
      };
    });
    const hasNewTwUnit = pickups.some((u) => u.releasedInTw === false);
    // Keep gachas that are either predicted in the future/recent window (-30d..+∞) or introduce unreleased TW units
    if (daysUntilEstTw !== null && daysUntilEstTw < -45 && !hasNewTwUnit) continue;
    futureGachas.push({
      gachaId: g.gachaId,
      name: g.name,
      displayName: translateName(g.name) || g.name,
      typeLabel: g.typeLabel,
      jpFromTs: g.fromTs,
      jpToTs: g.toTs,
      jpFromDate: g.fromDate || formatIsoDate(g.fromTs),
      jpToDate: g.toDate || formatIsoDate(g.toTs),
      estTwTs,
      estTwDate: estTwTs > 0 ? formatIsoDate(estTwTs) : '',
      daysUntilEstTw,
      hasNewTwUnit,
      pickupUnits: pickups,
      bannerUrl: g.bannerUrl || '',
    });
  }
  futureGachas.sort((a, b) => {
    const ta = a.estTwTs || a.jpFromTs || Number.MAX_SAFE_INTEGER;
    const tb = b.estTwTs || b.jpFromTs || Number.MAX_SAFE_INTEGER;
    return ta - tb;
  });

  // Future Events (present in JP schedule, absent in TW schedule)
  const twEventIds = new Set(((twSnap && twSnap.events) || []).map((e) => Number(e.eventId)).filter(Boolean));
  const futureEvents = [];
  for (const e of (jpSnap && jpSnap.events) || []) {
    if (!e || !e.eventId) continue;
    if (hasTw && twEventIds.has(Number(e.eventId))) continue;
    const estTwTs = e.fromTs > 0 ? e.fromTs + effectiveLagDays * DAY_MS : 0;
    const daysUntilEstTw = estTwTs > 0 ? Math.ceil((estTwTs - nowMs) / DAY_MS) : null;
    if (daysUntilEstTw !== null && daysUntilEstTw < -45) continue;
    const rewardInfo = estimateEventRewardGems(e);
    futureEvents.push({
      eventId: e.eventId,
      name: e.name,
      displayName: translateName(e.name) || e.name,
      typeLabel: e.typeLabel,
      isRerun: Boolean(e.isRerun),
      jpFromTs: e.fromTs,
      jpToTs: e.toTs,
      jpFromDate: e.fromDate || formatIsoDate(e.fromTs),
      jpToDate: e.toDate || formatIsoDate(e.toTs),
      estTwTs,
      estTwDate: estTwTs > 0 ? formatIsoDate(estTwTs) : '',
      daysUntilEstTw,
      bannerUrl: e.bannerUrl || '',
      rewardGems: rewardInfo.total,
      rewardBreakdown: rewardInfo,
      rewardEstimated: rewardInfo.estimated,
    });
  }
  futureEvents.sort((a, b) => {
    const ta = a.estTwTs || a.jpFromTs || Number.MAX_SAFE_INTEGER;
    const tb = b.estTwTs || b.jpFromTs || Number.MAX_SAFE_INTEGER;
    return ta - tb;
  });

  // JP actual upcoming/ongoing events (for JP-region gem planner so ended JP events are never counted)
  const jpFutureEvents = [];
  for (const e of (jpSnap && jpSnap.events) || []) {
    if (!e || !e.eventId) continue;
    const isEndedOnJp =
      (e.toTs > 0 && e.toTs < nowMs) ||
      (e.toTs <= 0 && e.fromTs > 0 && e.fromTs + 14 * DAY_MS < nowMs) ||
      e.status === 'ended';
    if (isEndedOnJp) continue;
    const jpStartTs = e.fromTs > 0 ? e.fromTs : 0;
    const daysUntilJp = jpStartTs > 0 ? Math.max(0, Math.ceil((jpStartTs - nowMs) / DAY_MS)) : null;
    const rewardInfo = estimateEventRewardGems(e);
    jpFutureEvents.push({
      eventId: e.eventId,
      name: e.name,
      displayName: translateName(e.name) || e.name,
      typeLabel: e.typeLabel,
      isRerun: Boolean(e.isRerun),
      jpFromTs: e.fromTs,
      jpToTs: e.toTs,
      jpFromDate: e.fromDate || formatIsoDate(e.fromTs),
      jpToDate: e.toDate || formatIsoDate(e.toTs),
      estTwTs: jpStartTs,
      estTwDate: e.fromDate ? String(e.fromDate).slice(0, 10) : formatIsoDate(jpStartTs),
      daysUntilEstTw: daysUntilJp,
      bannerUrl: e.bannerUrl || '',
      rewardGems: rewardInfo.total,
      rewardBreakdown: rewardInfo,
      rewardEstimated: rewardInfo.estimated,
    });
  }
  jpFutureEvents.sort((a, b) => {
    const ta = a.jpFromTs || Number.MAX_SAFE_INTEGER;
    const tb = b.jpFromTs || Number.MAX_SAFE_INTEGER;
    return ta - tb;
  });

  const allBothUnits = [...charDiff.bothReleased, ...summonDiff.bothReleased];
  const boxStats = {
    bothOwned: allBothUnits.filter((u) => u.ownershipDiff === 'both_owned').length,
    jpOnlyOwned: allBothUnits.filter((u) => u.ownershipDiff === 'jp_only_owned').length,
    twOnlyOwned: allBothUnits.filter((u) => u.ownershipDiff === 'tw_only_owned').length,
    neitherOwned: allBothUnits.filter((u) => u.ownershipDiff === 'neither_owned').length,
    unknown: allBothUnits.filter((u) => u.ownershipDiff === 'unknown').length,
  };

  return {
    hasJp,
    hasTw,
    jpUpdatedAt: (jpSnap && jpSnap.updatedAt) || 0,
    twUpdatedAt: (twSnap && twSnap.updatedAt) || 0,
    lagEstimate,
    effectiveLagDays,
    summary: {
      futureChars: charDiff.futureOnlyJp.length,
      futureSsrChars: charDiff.futureOnlyJp.filter((u) => u.rarity >= 4).length,
      futureSummons: summonDiff.futureOnlyJp.length,
      futureSsrSummons: summonDiff.futureOnlyJp.filter((u) => u.rarity >= 4).length,
      futureGachas: futureGachas.length,
      futureEvents: futureEvents.length,
      bothChars: charDiff.bothReleased.length,
      bothSummons: summonDiff.bothReleased.length,
      boxStats,
    },
    futureUnits: [...charDiff.futureOnlyJp, ...summonDiff.futureOnlyJp],
    bothUnits: allBothUnits,
    futureGachas,
    futureEvents,
    jpFutureEvents,
  };
}

/**
 * Estimate daily free-gem income from recorded assetHistory snapshots.
 * Excludes large negative deltas (gacha spending days) so spending doesn't
 * distort passive income estimation.
 */
function estimateDailyGemIncome(history) {
  const list = Array.isArray(history)
    ? history
        .filter((x) => x && x.date && Number.isFinite(Number(x.freeGem)))
        .slice()
        .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    : [];

  if (list.length < 2) {
    return {
      dailyIncome: 0,
      sampleDays: list.length,
      positiveDays: 0,
      source: 'insufficient',
      note: '攒石记录少于 2 天，暂无法自动测算日均收入，可手动填写预估日均收入。',
    };
  }

  let gainSum = 0;
  let gainDays = 0;
  let spendingDays = 0;
  for (let i = 1; i < list.length; i++) {
    const prev = list[i - 1];
    const cur = list[i];
    const tPrev = Date.parse(prev.date);
    const tCur = Date.parse(cur.date);
    const spanDays = Number.isFinite(tPrev) && Number.isFinite(tCur) ? Math.max(1, Math.round((tCur - tPrev) / DAY_MS)) : 1;
    const delta = Number(cur.freeGem) - Number(prev.freeGem);
    if (delta >= 0) {
      gainSum += delta;
      gainDays += spanDays;
    } else if (delta <= -1500) {
      spendingDays++;
    }
  }

  if (gainDays <= 0) {
    return {
      dailyIncome: 0,
      sampleDays: list.length,
      positiveDays: 0,
      spendingDays,
      source: 'insufficient',
      note: '近期记录以抽卡消耗为主，建议手动填写日均白嫖收入进行测算。',
    };
  }

  const dailyIncome = Math.round(gainSum / gainDays);
  return {
    dailyIncome,
    sampleDays: list.length,
    positiveDays: gainDays,
    spendingDays,
    source: 'history',
    note: `基于近 ${list.length} 天记录（累计正向增长 ${gainDays} 天${spendingDays ? `，已剔除 ${spendingDays} 天大额抽卡消耗` : ''}）测算`,
  };
}

/**
 * Simulate multi-target gem saving plan sequentially by target date.
 */
function calculateGemPlan({
  nowMs = Date.now(),
  currentFreeGem = 0,
  currentPaidGem = 0,
  includeCurrentFreeGem = true,
  includePaidGem = false,
  unreadStoryGems = 0,
  includeStoryMining = true,
  claimableNowGems = 0,
  includeClaimable = true,
  dailyIncome = 300,
  gemsPerPull = 300,
  futureRewards = [],
  targets = [],
}) {
  const safeGemsPerPull = Math.max(1, Math.round(toNum(gemsPerPull, 300)));
  const safeDailyIncome = Math.max(0, Math.round(toNum(dailyIncome, 0)));

  const startingLiquid =
    (includeCurrentFreeGem ? Math.max(0, toNum(currentFreeGem, 0)) : 0) +
    (includePaidGem ? Math.max(0, toNum(currentPaidGem, 0)) : 0);
  const miningReserve = includeStoryMining ? Math.max(0, toNum(unreadStoryGems, 0)) : 0;
  const claimableReserve = includeClaimable ? Math.max(0, toNum(claimableNowGems, 0)) : 0;
  const initialPool = startingLiquid + miningReserve + claimableReserve;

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

  const normalizedRewards = (Array.isArray(futureRewards) ? futureRewards : [])
    .filter((r) => r && toNum(r.gems, 0) > 0)
    .map((r) => {
      let rawDays = 0;
      if (r.date) {
        const dayMs = parseLocalDayStartMs(r.date);
        rawDays = dayMs > 0 ? Math.round((dayMs - todayStartMs) / DAY_MS) : 0;
      } else if (toNum(r.ts, 0) > 0) {
        const d = new Date(toNum(r.ts, 0));
        const dayMs = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
        rawDays = Math.round((dayMs - todayStartMs) / DAY_MS);
      } else if (r.daysUntil != null && Number.isFinite(Number(r.daysUntil))) {
        rawDays = Math.round(Number(r.daysUntil));
      }
      if (rawDays < 0 && !r.allowExpired) return null;
      return {
        id: String(r.id || ''),
        name: String(r.name || ''),
        kind: String(r.kind || 'event'),
        gems: Math.max(0, Math.round(toNum(r.gems, 0))),
        daysUntil: Math.max(0, rawDays),
      };
    })
    .filter(Boolean);

  const sortedTargets = (Array.isArray(targets) ? targets : [])
    .filter((t) => t && t.name)
    .map((t, idx) => {
      let daysUntil = 0;
      let targetTs = toNum(t.targetTs, 0);
      if (targetTs > 0) {
        daysUntil = Math.max(0, Math.ceil((targetTs - nowMs) / DAY_MS));
      } else if (t.targetDate) {
        const dayMs = parseLocalDayStartMs(t.targetDate);
        targetTs = dayMs;
        daysUntil = dayMs > 0 ? Math.max(0, Math.round((dayMs - todayStartMs) / DAY_MS)) : 0;
      } else {
        daysUntil = Math.max(0, Math.round(toNum(t.daysUntil, 0)));
        targetTs = nowMs + daysUntil * DAY_MS;
      }
      const targetPulls = Math.max(1, Math.round(toNum(t.targetPulls, 200)));
      const costGems = t.costGems != null ? Math.max(0, Math.round(toNum(t.costGems, 0))) : targetPulls * safeGemsPerPull;
      return {
        id: String(t.id || `target_${idx + 1}`),
        name: String(t.name),
        targetDate: t.targetDate || (targetTs > 0 ? formatIsoDate(targetTs) : ''),
        targetTs: targetTs || nowMs + daysUntil * DAY_MS,
        daysUntil,
        targetPulls,
        costGems,
      };
    })
    .sort((a, b) => a.daysUntil - b.daysUntil);

  let runningBalance = initialPool;
  let prevDays = 0;
  const claimedRewards = new Set();
  const results = [];

  for (const t of sortedTargets) {
    const deltaDays = Math.max(0, t.daysUntil - prevDays);
    const dailyEarnedInWindow = deltaDays * safeDailyIncome;
    let eventEarnedInWindow = 0;
    let eventCountInWindow = 0;
    let bonusEarnedInWindow = 0;
    for (let ri = 0; ri < normalizedRewards.length; ri++) {
      if (claimedRewards.has(ri)) continue;
      const rw = normalizedRewards[ri];
      if (rw.daysUntil > t.daysUntil) continue;
      claimedRewards.add(ri);
      if (rw.kind === 'event') {
        eventEarnedInWindow += rw.gems;
        eventCountInWindow++;
      } else {
        bonusEarnedInWindow += rw.gems;
      }
    }
    const earnedInWindow = dailyEarnedInWindow + eventEarnedInWindow + bonusEarnedInWindow;
    const projectedBeforePull = runningBalance + earnedInWindow;
    const surplus = projectedBeforePull - t.costGems;
    const deficit = surplus < 0 ? Math.abs(surplus) : 0;
    const status =
      surplus >= 0
        ? (startingLiquid + earnedInWindow >= t.costGems ? 'safe' : 'safe_with_mining')
        : 'short';
    const projectedPulls = Math.floor(projectedBeforePull / safeGemsPerPull);
    const remainingAfterPull = Math.max(0, projectedBeforePull - t.costGems);

    results.push({
      ...t,
      deltaDays,
      dailyEarnedInWindow,
      eventEarnedInWindow,
      eventCountInWindow,
      bonusEarnedInWindow,
      earnedInWindow,
      projectedBeforePull,
      projectedPulls,
      surplus,
      deficit,
      deficitPulls: deficit > 0 ? Math.ceil(deficit / safeGemsPerPull) : 0,
      remainingAfterPull,
      coveragePct: t.costGems > 0 ? Math.min(100, Math.round((projectedBeforePull / t.costGems) * 100)) : 100,
      status,
    });

    runningBalance = remainingAfterPull;
    prevDays = t.daysUntil;
  }

  return {
    startingLiquid,
    miningReserve,
    claimableReserve,
    initialPool,
    dailyIncome: safeDailyIncome,
    gemsPerPull: safeGemsPerPull,
    targets: results,
    totalCostGems: results.reduce((sum, r) => sum + r.costGems, 0),
    allFeasible: results.every((r) => r.deficit === 0),
  };
}

module.exports = {
  DEFAULT_LAG_DAYS,
  normalizeSeriesKey,
  estimateEventRewardGems,
  buildRegionalSnapshot,
  estimateVersionLagDays,
  computeDualServerComparison,
  estimateDailyGemIncome,
  calculateGemPlan,
};
