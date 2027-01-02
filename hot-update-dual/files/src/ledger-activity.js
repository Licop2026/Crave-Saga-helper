'use strict';

/**
 * Combo C pure logic module:
 * 1) Per-account + per-server-reset-day daily global consumption quota & budget merger
 * 2) Resource ledger (known automation sources vs unattributed balance changes)
 * 3) Local gacha record storage, per-pool statistics, and safe CSV export
 * 4) Event graduation estimator & safe priority exchange planner (strictly 0-gem)
 */

const DAY_MS = 86400000;

function toNonNegInt(v, fallback = 0) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * Compute server reset date key (YYYY-MM-DD).
 * - JP resets at 23:00 Beijing Time (UTC+8) = 00:00 JST (UTC+9) -> shift +9h from UTC
 * - TW resets at 08:00 Beijing Time (UTC+8) = 00:00 UTC       -> shift +0h from UTC
 */
function getServerResetDateKey(region = 'tw', nowMs = Date.now()) {
  const shiftHours = region === 'jp' ? 9 : 0;
  const shifted = new Date(Number(nowMs) + shiftHours * 3600000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function makeAccountLedgerKey(region, accountFingerprint, slotId = 1) {
  const rg = region === 'jp' ? 'jp' : 'tw';
  const fp = String(accountFingerprint || '').trim();
  return fp ? `${rg}:${fp}` : `${rg}:slot_${Number(slotId) || 1}`;
}

function emptyConsumptionRow(dateKey, region) {
  return {
    date: dateKey,
    region: region === 'jp' ? 'jp' : 'tw',
    apPotions: 0,
    bpPotions: 0,
    skipTickets: 0,
    gold: 0,
    events: [], // [{ ts, source, resource, amount, note }]
  };
}

function getOrCreateDailyUsage(store, accountKey, region, nowMs = Date.now()) {
  const dateKey = getServerResetDateKey(region, nowMs);
  if (!store || typeof store !== 'object') return emptyConsumptionRow(dateKey, region);
  if (!store.accounts || typeof store.accounts !== 'object') store.accounts = {};
  const acc = store.accounts[accountKey] && typeof store.accounts[accountKey] === 'object'
    ? store.accounts[accountKey]
    : (store.accounts[accountKey] = { days: {}, lastSnapshot: null, pendingOps: {} });
  if (!acc.days || typeof acc.days !== 'object') acc.days = {};
  if (!acc.pendingOps || typeof acc.pendingOps !== 'object') acc.pendingOps = {};
  if (!acc.days[dateKey]) {
    acc.days[dateKey] = emptyConsumptionRow(dateKey, region);
    // Keep last 45 reset days per account to bound file size
    const keys = Object.keys(acc.days).sort();
    while (keys.length > 45) {
      delete acc.days[keys.shift()];
    }
  }
  return acc.days[dateKey];
}

function beginPendingConsumption(store, { accountKey, region, opId, source = 'auto', note = '', nowMs = Date.now() }) {
  if (!store || !accountKey || !opId) return null;
  getOrCreateDailyUsage(store, accountKey, region, nowMs);
  const acc = store.accounts[accountKey];
  const entry = {
    opId: String(opId),
    date: getServerResetDateKey(region, nowMs),
    region: region === 'jp' ? 'jp' : 'tw',
    source: String(source || 'auto'),
    note: String(note || '').slice(0, 120),
    startedAt: Number(nowMs) || Date.now(),
  };
  acc.pendingOps[entry.opId] = entry;
  return entry;
}

function clearPendingConsumption(store, accountKey, opId = '') {
  if (!store || !store.accounts || !store.accounts[accountKey]) return false;
  const acc = store.accounts[accountKey];
  if (!acc.pendingOps || typeof acc.pendingOps !== 'object') return false;
  if (opId) {
    if (!(opId in acc.pendingOps)) return false;
    delete acc.pendingOps[opId];
    return true;
  }
  const had = Object.keys(acc.pendingOps).length > 0;
  acc.pendingOps = {};
  return had;
}

function getPendingConsumptions(store, accountKey, region, nowMs = Date.now()) {
  const acc = store && store.accounts && store.accounts[accountKey];
  if (!acc || !acc.pendingOps || typeof acc.pendingOps !== 'object') return [];
  const todayKey = getServerResetDateKey(region, nowMs);
  const active = [];
  for (const [opId, p] of Object.entries(acc.pendingOps)) {
    if (!p || typeof p !== 'object') {
      delete acc.pendingOps[opId];
      continue;
    }
    if (p.date && String(p.date) < todayKey) {
      delete acc.pendingOps[opId];
      continue;
    }
    if (!p.date || p.date === todayKey) {
      active.push(p);
    }
  }
  return active;
}

function recordDailyConsumption(store, { accountKey, region, resource, amount, source = 'auto', note = '', nowMs = Date.now() }) {
  const amt = toNonNegInt(amount, 0);
  if (!accountKey || amt <= 0) return null;
  if (!['apPotions', 'bpPotions', 'skipTickets', 'gold'].includes(resource)) return null;
  const row = getOrCreateDailyUsage(store, accountKey, region, nowMs);
  row[resource] = toNonNegInt(row[resource], 0) + amt;
  row.events.push({
    ts: Number(nowMs) || Date.now(),
    source: String(source || 'auto'),
    resource,
    amount: amt,
    note: String(note || '').slice(0, 120),
  });
  if (row.events.length > 200) row.events = row.events.slice(-200);
  return row;
}

/**
 * Merge per-run caps with daily global caps minus today's already-used amount.
 * A cap of 0 means "no cap at that layer".
 * When dailyCap > 0 and dailyUsed >= dailyCap, effective cap is 0 AND exhausted=true!
 */
function mergeRunWithDailyCaps(runCaps = {}, dailyCaps = {}, dailyUsed = {}) {
  const resources = ['apPotions', 'bpPotions', 'skipTickets', 'gold'];
  const effectiveCaps = {};
  const dailyRemaining = {};
  const exhausted = {};

  for (const r of resources) {
    const runCap = toNonNegInt(runCaps[r], 0);
    const dayCap = toNonNegInt(dailyCaps[r], 0);
    const used = toNonNegInt(dailyUsed[r], 0);

    if (dayCap > 0) {
      const rem = Math.max(0, dayCap - used);
      dailyRemaining[r] = rem;
      exhausted[r] = rem === 0;
      effectiveCaps[r] = runCap > 0 ? Math.min(runCap, rem) : rem;
    } else {
      dailyRemaining[r] = null;
      exhausted[r] = false;
      effectiveCaps[r] = runCap;
    }
  }

  return {
    effectiveCaps,
    dailyRemaining,
    exhausted,
  };
}

/**
 * Record periodic resource balance snapshots and detect unattributed deltas
 * (distinguishing known automation events vs manual/external changes).
 */
function recordResourceBalanceSnapshot(store, { accountKey, region, freeGem, paidGem, gold, apPotions, bpPotions, skipTickets, nowMs = Date.now() }) {
  if (!store || !accountKey) return null;
  if (!store.accounts || typeof store.accounts !== 'object') store.accounts = {};
  const acc = store.accounts[accountKey] || (store.accounts[accountKey] = { days: {}, lastSnapshot: null, balanceLog: [] });
  if (!Array.isArray(acc.balanceLog)) acc.balanceLog = [];

  const dateKey = getServerResetDateKey(region, nowMs);
  const curr = {
    ts: Number(nowMs) || Date.now(),
    date: dateKey,
    freeGem: freeGem != null && Number.isFinite(Number(freeGem)) ? Number(freeGem) : null,
    paidGem: paidGem != null && Number.isFinite(Number(paidGem)) ? Number(paidGem) : null,
    gold: gold != null && Number.isFinite(Number(gold)) ? Number(gold) : null,
    apPotions: apPotions != null && Number.isFinite(Number(apPotions)) ? Number(apPotions) : null,
    bpPotions: bpPotions != null && Number.isFinite(Number(bpPotions)) ? Number(bpPotions) : null,
    skipTickets: skipTickets != null && Number.isFinite(Number(skipTickets)) ? Number(skipTickets) : null,
  };

  const prev = acc.lastSnapshot;
  let deltaEntry = null;
  if (prev && typeof prev === 'object') {
    const deltas = {};
    let changed = false;
    for (const k of ['freeGem', 'paidGem', 'gold', 'apPotions', 'bpPotions', 'skipTickets']) {
      if (curr[k] != null && prev[k] != null && curr[k] !== prev[k]) {
        deltas[k] = curr[k] - prev[k];
        changed = true;
      }
    }
    if (changed) {
      deltaEntry = {
        ts: curr.ts,
        date: dateKey,
        deltas,
        attribution: 'observed_balance_change',
      };
      acc.balanceLog.push(deltaEntry);
      if (acc.balanceLog.length > 300) acc.balanceLog = acc.balanceLog.slice(-300);
    }
  }
  acc.lastSnapshot = curr;
  return deltaEntry;
}

function summarizeAccountLedger(store, accountKey, region, dailyCaps = {}, nowMs = Date.now()) {
  const dateKey = getServerResetDateKey(region, nowMs);
  const acc = store && store.accounts && store.accounts[accountKey] ? store.accounts[accountKey] : null;
  const todayRow = (acc && acc.days && acc.days[dateKey]) || emptyConsumptionRow(dateKey, region);
  const merged = mergeRunWithDailyCaps({}, dailyCaps, todayRow);

  const recentDays = acc && acc.days
    ? Object.values(acc.days)
        .filter((d) => d && d.date)
        .sort((a, b) => String(b.date).localeCompare(String(a.date)))
        .slice(0, 14)
        .map((d) => ({
          date: d.date,
          apPotions: toNonNegInt(d.apPotions, 0),
          bpPotions: toNonNegInt(d.bpPotions, 0),
          skipTickets: toNonNegInt(d.skipTickets, 0),
          gold: toNonNegInt(d.gold, 0),
          eventCount: Array.isArray(d.events) ? d.events.length : 0,
        }))
    : [];

  const balanceChanges = acc && Array.isArray(acc.balanceLog)
    ? acc.balanceLog.slice(-40).reverse()
    : [];

  return {
    accountKey,
    region: region === 'jp' ? 'jp' : 'tw',
    resetDate: dateKey,
    resetRule: region === 'jp' ? '日服每日北京时间 23:00 (00:00 JST) 重置' : '台服每日北京时间 08:00 (00:00 UTC) 重置',
    today: {
      apPotions: toNonNegInt(todayRow.apPotions, 0),
      bpPotions: toNonNegInt(todayRow.bpPotions, 0),
      skipTickets: toNonNegInt(todayRow.skipTickets, 0),
      gold: toNonNegInt(todayRow.gold, 0),
      events: Array.isArray(todayRow.events) ? todayRow.events.slice(-30).reverse() : [],
    },
    caps: {
      apPotions: toNonNegInt(dailyCaps.apPotions, 0),
      bpPotions: toNonNegInt(dailyCaps.bpPotions, 0),
      skipTickets: toNonNegInt(dailyCaps.skipTickets, 0),
      gold: toNonNegInt(dailyCaps.gold, 0),
    },
    remaining: merged.dailyRemaining,
    exhausted: merged.exhausted,
    recentDays,
    balanceChanges,
  };
}

// ==================== LOCAL GACHA TRACKER ====================

function sanitizeGachaItem(it) {
  if (!it || typeof it !== 'object') return null;
  const rarity = toNonNegInt(it.rarity, 0);
  return {
    kind: String(it.kind || 'unit'),
    id: toNonNegInt(it.id, 0),
    name: String(it.name || '未知获得物').slice(0, 80),
    rarity,
    rarityLabel: String(it.rarityLabel || (rarity >= 4 ? 'SSR' : rarity === 3 ? 'SR' : rarity === 2 ? 'R' : rarity === 1 ? 'N' : '')),
    isNew: Boolean(it.isNew),
  };
}

function appendGachaRecord(store, accountKey, rawRecord) {
  if (!store || !accountKey || !rawRecord) return null;
  if (!store.accounts || typeof store.accounts !== 'object') store.accounts = {};
  if (!Array.isArray(store.accounts[accountKey])) store.accounts[accountKey] = [];
  const list = store.accounts[accountKey];

  const ts = Number(rawRecord.ts) || Date.now();
  const items = Array.isArray(rawRecord.items) ? rawRecord.items.map(sanitizeGachaItem).filter(Boolean) : [];
  const drawCount = Math.max(1, toNonNegInt(rawRecord.drawCount, items.length || 1));
  const defaultDate = rawRecord.region
    ? getServerResetDateKey(rawRecord.region, ts)
    : new Date(ts).toISOString().slice(0, 10);
  const record = {
    id: String(rawRecord.id || `g_${ts}_${Math.random().toString(36).slice(2, 7)}`),
    ts,
    date: String(rawRecord.date || defaultDate),
    gachaId: toNonNegInt(rawRecord.gachaId, 0),
    gachaName: String(rawRecord.gachaName || (rawRecord.gachaId ? `卡池 #${rawRecord.gachaId}` : '手动记录卡池')).slice(0, 100),
    drawCount,
    costGems: toNonNegInt(rawRecord.costGems, 0),
    isFree: Boolean(rawRecord.isFree || toNonNegInt(rawRecord.costGems, 0) === 0),
    source: rawRecord.source === 'manual' ? 'manual' : 'auto',
    ssrCount: rawRecord.ssrCount != null ? toNonNegInt(rawRecord.ssrCount, 0) : items.filter((x) => x.rarity >= 4).length,
    srCount: rawRecord.srCount != null ? toNonNegInt(rawRecord.srCount, 0) : items.filter((x) => x.rarity === 3).length,
    items: items.slice(0, 50),
  };

  // Deduplicate exact id
  if (list.some((x) => x && x.id === record.id)) return null;
  list.push(record);
  if (list.length > 2000) store.accounts[accountKey] = list.slice(-2000);
  return record;
}

function summarizeGachaHistory(store, accountKey) {
  const records = (store && store.accounts && Array.isArray(store.accounts[accountKey]) ? store.accounts[accountKey] : [])
    .slice()
    .sort((a, b) => (b.ts || 0) - (a.ts || 0));

  let totalDraws = 0;
  let freeDraws = 0;
  let totalGemsSpent = 0;
  let totalSsr = 0;
  let totalSr = 0;
  let earliestTs = 0;
  const poolMap = new Map();

  for (const r of records) {
    const draws = Math.max(1, toNonNegInt(r.drawCount, 1));
    const gems = toNonNegInt(r.costGems, 0);
    const ssr = toNonNegInt(r.ssrCount, 0);
    const sr = toNonNegInt(r.srCount, 0);

    totalDraws += draws;
    if (r.isFree) freeDraws += draws;
    totalGemsSpent += gems;
    totalSsr += ssr;
    totalSr += sr;
    if (!earliestTs || (r.ts && r.ts < earliestTs)) earliestTs = r.ts || earliestTs;

    const poolKey = r.gachaId > 0 ? `id:${r.gachaId}` : `name:${r.gachaName}`;
    const p = poolMap.get(poolKey) || {
      poolKey,
      gachaId: r.gachaId || 0,
      gachaName: r.gachaName || '未知卡池',
      draws: 0,
      freeDraws: 0,
      gemsSpent: 0,
      ssrCount: 0,
      srCount: 0,
      lastTs: 0,
      ssrItems: [],
    };
    p.draws += draws;
    if (r.isFree) p.freeDraws += draws;
    p.gemsSpent += gems;
    p.ssrCount += ssr;
    p.srCount += sr;
    if ((r.ts || 0) > p.lastTs) p.lastTs = r.ts || 0;
    for (const it of r.items || []) {
      if (it && it.rarity >= 4) p.ssrItems.push({ name: it.name, date: r.date, isNew: it.isNew });
    }
    poolMap.set(poolKey, p);
  }

  const pools = [...poolMap.values()]
    .map((p) => ({
      ...p,
      ssrRatePct: p.draws > 0 ? Number(((p.ssrCount / p.draws) * 100).toFixed(2)) : 0,
      ssrItems: p.ssrItems.slice(0, 20),
    }))
    .sort((a, b) => b.lastTs - a.lastTs);

  return {
    totalRecords: records.length,
    totalDraws,
    freeDraws,
    paidOrGemDraws: Math.max(0, totalDraws - freeDraws),
    totalGemsSpent,
    totalSsr,
    totalSr,
    ssrRatePct: totalDraws > 0 ? Number(((totalSsr / totalDraws) * 100).toFixed(2)) : 0,
    coverageStartDate: earliestTs ? new Date(earliestTs).toISOString().slice(0, 10) : '',
    coverageNote: records.length > 0
      ? `覆盖自 ${new Date(earliestTs).toISOString().slice(0, 10)} 起的可核实记录（共 ${records.length} 条；保底/井进度请以游戏内卡池页为准）`
      : '暂无记录：启用助手后游戏内抽卡与每日免费抽将自动记录，也可手动补录历史。',
    pools,
    recentRecords: records.slice(0, 60),
  };
}

function escapeCsvCell(val) {
  let s = String(val == null ? '' : val);
  // Prevent CSV formula injection in Excel/Numbers
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  if (/[",\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
  return s;
}

function exportGachaCsv(records) {
  const header = ['日期', '卡池ID', '卡池名称', '抽数', '消耗神绊石', '是否免费', 'SSR数', 'SR数', '记录来源', 'SSR出货明细'];
  const rows = [header.map(escapeCsvCell).join(',')];
  for (const r of Array.isArray(records) ? records : []) {
    const ssrNames = (r.items || []).filter((x) => x && x.rarity >= 4).map((x) => x.name + (x.isNew ? '(NEW)' : '')).join(' / ');
    rows.push([
      r.date || '',
      r.gachaId || 0,
      r.gachaName || '',
      r.drawCount || 0,
      r.costGems || 0,
      r.isFree ? '是' : '否',
      r.ssrCount || 0,
      r.srCount || 0,
      r.source === 'manual' ? '手动补录' : '自动记录',
      ssrNames,
    ].map(escapeCsvCell).join(','));
  }
  return '\uFEFF' + rows.join('\n');
}

// ==================== EVENT GRADUATION & SAFE EXCHANGE PLANNER ====================

const FORBIDDEN_CURRENCY_RE = /(神絆石|神绊石|原神石|ジェム|有償|有偿|課金|课金|DMMポイント)/i;

function isSafeEventExchangeItem(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.isGemCost === true || item.isPaidCost === true) return false;
  if (FORBIDDEN_CURRENCY_RE.test(String(item.costName || ''))) return false;
  const cost = Number(item.costCount);
  if (!Number.isSafeInteger(cost) || cost <= 0) return false;
  if (item.skuId != null && Number(item.skuId) !== 0) return false;
  return true;
}

/**
 * Build a prioritized exchange execution plan & token shortage estimate.
 * Respects token reserve and strictly excludes any gem/paid-currency items.
 */
function buildExchangePlan({
  items = [],
  selectedIds = null, // Map/Object { [listId]: wantQty } or null -> auto-select highValue items
  ownedTokens = null,
  reserveTokens = 0,
  priorityOrder = ['必换·神绊石', '必换·抽卡券', '必换·突破素材', '推荐·药水券'],
}) {
  const safeReserve = toNonNegInt(reserveTokens, 0);
  const hasTokenInfo = ownedTokens != null && Number.isFinite(Number(ownedTokens));
  const rawOwned = hasTokenInfo ? Math.max(0, Math.floor(Number(ownedTokens))) : 0;
  let spendable = hasTokenInfo ? Math.max(0, rawOwned - safeReserve) : 0;

  const rankOf = (it) => {
    const tag = String(it.highlightTag || '');
    const idx = priorityOrder.indexOf(tag);
    return idx >= 0 ? idx : priorityOrder.length + 1;
  };

  const candidates = (Array.isArray(items) ? items : [])
    .filter((it) => it && isSafeEventExchangeItem(it))
    .map((it) => {
      const remain = Number(it.remain);
      const maxQty = remain > 0 ? remain : 1; // For unlimited items default to 1 unless user specifies
      let wantQty = 0;
      if (selectedIds && typeof selectedIds === 'object') {
        wantQty = toNonNegInt(selectedIds[String(it.listId)] ?? selectedIds[it.listId], 0);
        if (remain > 0) wantQty = Math.min(wantQty, remain);
      } else if (it.highValue && remain > 0) {
        wantQty = remain;
      }
      return {
        ...it,
        wantQty,
        maxQty,
        priorityRank: rankOf(it),
        totalCost: wantQty * Number(it.costCount),
      };
    })
    .filter((it) => it.wantQty > 0)
    .sort((a, b) => a.priorityRank - b.priorityRank || Number(a.costCount) - Number(b.costCount) || a.listId - b.listId);

  let totalNeededTokens = 0;
  let plannedSpendTokens = 0;
  const executableNow = [];
  const deferredByTokens = [];

  for (const it of candidates) {
    totalNeededTokens += it.totalCost;
    const unitCost = Number(it.costCount);
    if (!hasTokenInfo) {
      deferredByTokens.push({ ...it, affordableQty: 0, missingTokens: it.totalCost });
      continue;
    }
    const maxAffordable = Math.floor(spendable / unitCost);
    const execQty = Math.min(it.wantQty, maxAffordable);
    if (execQty > 0) {
      const spent = execQty * unitCost;
      spendable -= spent;
      plannedSpendTokens += spent;
      executableNow.push({ ...it, execQty, execCost: spent });
    }
    if (execQty < it.wantQty) {
      const remQty = it.wantQty - execQty;
      deferredByTokens.push({ ...it, affordableQty: execQty, missingTokens: remQty * unitCost });
    }
  }

  const effectiveAvailable = hasTokenInfo ? Math.max(0, rawOwned - safeReserve) : 0;
  const tokenShortage = Math.max(0, totalNeededTokens - effectiveAvailable);

  return {
    hasTokenInfo,
    ownedTokens: hasTokenInfo ? rawOwned : null,
    reserveTokens: safeReserve,
    totalSelectedItems: candidates.length,
    totalNeededTokens,
    plannedSpendTokens,
    remainingTokensAfterPlan: hasTokenInfo ? Math.max(0, rawOwned - plannedSpendTokens) : null,
    tokenShortage,
    executableNow,
    deferredByTokens,
  };
}

/**
 * Estimate runs, AP, AP potions, and daily runs needed to close an event token/box shortage.
 * Transparently reports missing inputs when drop samples are unavailable.
 */
function estimateEventGraduation({
  tokenShortage = 0,
  avgDropPerRun = 0,
  sampleCount = 0,
  apPerRun = 0,
  apPerPotion = 50,
  endTs = 0,
  nowMs = Date.now(),
}) {
  const shortage = toNonNegInt(tokenShortage, 0);
  const drop = Number(avgDropPerRun);
  const apCost = toNonNegInt(apPerRun, 0);
  const potionAp = Math.max(1, toNonNegInt(apPerPotion, 50));

  const remainingDays =
    endTs > nowMs ? Math.max(1, Math.ceil((endTs - nowMs) / DAY_MS)) : null;

  if (shortage === 0) {
    return {
      status: 'graduated',
      tokenShortage: 0,
      runsNeeded: 0,
      apNeeded: 0,
      potionsNeeded: 0,
      dailyRunsNeeded: 0,
      remainingDays,
      sampleCount: toNonNegInt(sampleCount, 0),
      note: '当前代币库存已足够覆盖所选目标（已扣除预留代币），可直接兑换毕业！',
    };
  }

  if (!Number.isFinite(drop) || drop <= 0) {
    return {
      status: 'insufficient_sample',
      tokenShortage: shortage,
      runsNeeded: null,
      apNeeded: null,
      potionsNeeded: null,
      dailyRunsNeeded: null,
      remainingDays,
      sampleCount: toNonNegInt(sampleCount, 0),
      note: `尚缺 ${shortage} 枚代币；填写或采集单场平均掉落数后即可估算所需场次与 AP 药水。`,
    };
  }

  const runsNeeded = Math.ceil(shortage / drop);
  const apNeeded = apCost > 0 ? runsNeeded * apCost : null;
  const potionsNeeded = apNeeded != null ? Math.ceil(apNeeded / potionAp) : null;
  const dailyRunsNeeded = remainingDays != null ? Math.ceil(runsNeeded / remainingDays) : null;

  return {
    status: 'estimated',
    tokenShortage: shortage,
    avgDropPerRun: drop,
    runsNeeded,
    apNeeded,
    potionsNeeded,
    dailyRunsNeeded,
    remainingDays,
    sampleCount: toNonNegInt(sampleCount, 0),
    note: sampleCount > 0
      ? `基于 ${sampleCount} 场样本（均掉 ${drop}/场）估算，实际结算仍以游戏内掉落为准`
      : `按手动预估（均掉 ${drop}/场）测算，实际结算以游戏内掉落为准`,
  };
}

module.exports = {
  getServerResetDateKey,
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
  isSafeEventExchangeItem,
  buildExchangePlan,
  estimateEventGraduation,
};
