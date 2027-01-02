'use strict';

/**
 * Ring forging multi-condition matcher, affix comparator, and safe duplicate weapon filter.
 */

function parseKeywords(raw) {
  return String(raw || '')
    .split(/[,，、\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Extract a comparable numeric magnitude from a ring ability item.
 * Checks explicit numeric fields first, then parses numbers from name/description (e.g. "+15%", "20").
 */
function extractAffixNumericValue(item) {
  if (!item || typeof item !== 'object') return 0;
  for (const key of ['value', 'effectValue', 'num', 'power', 'rate']) {
    const n = Number(item[key]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const rawText = `${item.name || ''} ${item.description || ''} ${item.desc || ''}`;
  // Strip IDs (#10420), level tags (Lv.30), and turn durations (3ターン / 3回合 / 3T) before scanning affix values
  const text = rawText
    .replace(/#\s*\d+(?:\.\d+)?/gi, ' ')
    .replace(/\bLv\.?\s*\d+(?:\.\d+)?/gi, ' ')
    .replace(/\d+(?:\.\d+)?\s*(?:ターン|回合|T\b)/gi, ' ');
  const matches = text.match(/(\d+(?:\.\d+)?)\s*%?/g);
  if (!matches || !matches.length) return 0;
  let best = 0;
  for (const m of matches) {
    const n = parseFloat(m);
    if (Number.isFinite(n) && n > best) best = n;
  }
  return best;
}

/**
 * Evaluate a batch of drawn ring abilities against user stop criteria:
 * - ringStopMinRank: rank >= N (0 = disabled)
 * - ringStopKeyword: comma-separated keywords
 * - ringStopMatchMode: 'any' (default) | 'all'
 * - ringStopMinValue: minimum numeric value threshold (0 = disabled)
 */
function evaluateRingBatch(batchItems, opts = {}) {
  const items = Array.isArray(batchItems) ? batchItems : [];
  const stopMinRank = Math.max(0, Number(opts.ringStopMinRank) || 0);
  const stopMinValue = Math.max(0, Number(opts.ringStopMinValue) || 0);
  const stopKeywords = parseKeywords(opts.ringStopKeyword);
  const matchMode = opts.ringStopMatchMode === 'all' ? 'all' : 'any';

  const hasCriteria = stopMinRank > 0 || stopKeywords.length > 0 || stopMinValue > 0;
  if (!hasCriteria || items.length === 0) {
    return { hit: false, hits: [], matchedKeywords: [], reason: '' };
  }

  const hits = [];
  const batchMatchedKeywords = new Set();

  for (const it of items) {
    const rank = Number(it.rank || 0);
    const val = extractAffixNumericValue(it);
    const haystack = `${it.name || ''} ${it.description || ''} ${it.desc || ''}`.toLowerCase();

    const rankOk = stopMinRank <= 0 || rank >= stopMinRank;
    const valOk = stopMinValue <= 0 || val >= stopMinValue;

    const itemKws = stopKeywords.filter((kw) => haystack.includes(kw));
    for (const kw of itemKws) batchMatchedKeywords.add(kw);

    // When only rank or value or keywords are set, check matching cleanly:
    // - If matchMode === 'any': hitting rank (when set & no keywords), OR hitting any keyword (and meeting rank/value thresholds if also set), OR hitting value threshold
    // - If matchMode === 'all': an item must satisfy ALL active thresholds (rank, value, and ALL keywords on the item)
    let itemHit = false;
    if (matchMode === 'all') {
      const allKwOk = stopKeywords.length === 0 || itemKws.length === stopKeywords.length;
      itemHit = rankOk && valOk && allKwOk;
    } else {
      const rankTrigger = stopMinRank > 0 && rank >= stopMinRank && (stopMinValue <= 0 || val >= stopMinValue);
      const valTrigger = stopMinValue > 0 && val >= stopMinValue && (stopMinRank <= 0 || rank >= stopMinRank);
      const kwTrigger = stopKeywords.length > 0 && itemKws.length > 0 && rankOk && valOk;
      if (stopKeywords.length > 0) {
        // If user set keywords AND rank/value, require keyword + rank/value, OR rank alone if they only want either?
        // Preserve backward compatibility with v1.0.3: rankHit || kwHit when stopMinValue === 0!
        if (stopMinValue > 0) {
          itemHit = kwTrigger || (rankTrigger && valTrigger);
        } else {
          itemHit = (stopMinRank > 0 && rank >= stopMinRank) || itemKws.length > 0;
        }
      } else {
        itemHit = rankOk && valOk;
      }
    }

    if (itemHit) {
      const valTag = val > 0 ? `(${val})` : '';
      hits.push(`R${rank} ${it.name}${valTag}×${it.count || 1}`);
    }
  }

  if (hits.length > 0) {
    return {
      hit: true,
      hits,
      matchedKeywords: [...batchMatchedKeywords],
      reason: `命中目标词条：${hits.slice(0, 3).join('、')}`,
    };
  }
  return { hit: false, hits: [], matchedKeywords: [...batchMatchedKeywords], reason: '' };
}

function computeBatchOvershoot(batchSize, maxDraws) {
  const b = Math.max(1, Math.floor(Number(batchSize) || 1));
  const m = Math.max(1, Math.floor(Number(maxDraws) || b));
  const maxExtra = Math.max(0, Math.min(b - 1, m - 1));
  return {
    batchSize: b,
    maxOvershoot: maxExtra,
    hint: maxExtra > 0 ? `每批 ${b} 抽停手时，命中当批最多可能多抽 ${maxExtra} 次` : '单抽模式无多抽余量',
  };
}

function compareRingAbilities(oldAbility, newAbility) {
  const oldRank = Number(oldAbility && oldAbility.rank) || 0;
  const newRank = Number(newAbility && newAbility.rank) || 0;
  const oldVal = extractAffixNumericValue(oldAbility);
  const newVal = extractAffixNumericValue(newAbility);
  return {
    oldText: oldAbility ? `R${oldRank} ${oldAbility.name || '未知词条'}` : '（空槽位）',
    newText: newAbility ? `R${newRank} ${newAbility.name || '未知词条'}` : '（无）',
    rankDelta: newRank - oldRank,
    valueDelta: Number((newVal - oldVal).toFixed(2)),
    isUpgrade: newRank > oldRank || (newRank === oldRank && newVal > oldVal),
  };
}

/**
 * Filter duplicate weapons/equipments safely.
 * Strictly excludes: locked, equipped, rarity >= 4 (SSR+), or unknown status (missing id/rarity/lock flag).
 */
function filterSafeDuplicateEquips(equips, opts = {}) {
  const list = Array.isArray(equips) ? equips : [];
  const minDuplicates = Math.max(2, Math.floor(Number(opts.minDuplicates) || 2));
  const keepCopies = Math.max(1, Math.floor(Number(opts.keepCopies) || 1));
  const maxRarity = Math.max(1, Math.min(3, Math.floor(Number(opts.maxRarity) || 3)));

  const groups = new Map();
  let protectedCount = 0;

  for (const eq of list) {
    if (!eq || typeof eq !== 'object') {
      protectedCount++;
      continue;
    }
    const masterId = eq.masterId ?? eq.equipmentId ?? eq.equipId ?? eq.id;
    const masterIdStr = masterId !== undefined && masterId !== null ? String(masterId).trim() : '';
    const rarity = Number(eq.rarity);
    const level = Number(eq.level);
    const limitBreak = Number(eq.limitBreak);
    const hasFavoriteField = 'favorite' in eq;
    const hasEvolutionField = 'evolutionCount' in eq;
    const evolutionCount = Number(eq.evolutionCount);
    // Unknown status or missing safety flags -> protect by default (preserve legacy fixtures omitting favorite/evolutionCount)
    const statusKnown =
      masterIdStr.length > 0 &&
      Number.isFinite(rarity) &&
      rarity >= 1 &&
      rarity < 4 &&
      typeof eq.locked === 'boolean' &&
      typeof eq.equipped === 'boolean' &&
      Number.isFinite(level) &&
      Number.isFinite(limitBreak) &&
      (!hasFavoriteField || eq.favorite === false) &&
      (!hasEvolutionField || Number.isFinite(evolutionCount)) &&
      eq.exclusive !== true &&
      eq.isExclusive !== true &&
      eq.isAwake !== true;

    if (!statusKnown || eq.locked || eq.equipped || rarity > maxRarity) {
      protectedCount++;
      continue;
    }
    const key = masterIdStr;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(eq);
  }

  const candidates = [];
  const groupSummaries = [];
  for (const [masterId, items] of groups.entries()) {
    if (items.length < minDuplicates) continue;
    // Keep highest level / limitBreak / evolutionCount copies first, select lowest-investment duplicates for disposal
    const sorted = items
      .slice()
      .sort(
        (a, b) =>
          (Number(b.level) || 0) - (Number(a.level) || 0) ||
          (Number(b.limitBreak) || 0) - (Number(a.limitBreak) || 0) ||
          (Number(b.evolutionCount) || 0) - (Number(a.evolutionCount) || 0)
      );
    const rawToProcess = sorted.slice(keepCopies);
    const toProcess = [];
    for (const eq of rawToProcess) {
      const lv = Number(eq.level);
      const lb = Number(eq.limitBreak);
      const evoOk = !('evolutionCount' in eq) || Number(eq.evolutionCount) === 0;
      const favOk = !('favorite' in eq) || eq.favorite === false;
      if (lv === 1 && lb === 0 && evoOk && favOk && eq.exclusive !== true && Number(eq.rarity) < 4) {
        toProcess.push(eq);
      } else {
        protectedCount++;
      }
    }
    if (!toProcess.length) continue;
    candidates.push(...toProcess);
    groupSummaries.push({
      masterId,
      name: sorted[0].name || `武器 #${masterId}`,
      rarity: sorted[0].rarity,
      total: items.length,
      keep: Math.min(items.length, keepCopies),
      processCount: toProcess.length,
    });
  }

  return {
    candidates,
    groupSummaries,
    protectedCount,
    candidateCount: candidates.length,
  };
}

module.exports = {
  parseKeywords,
  extractAffixNumericValue,
  evaluateRingBatch,
  computeBatchOvershoot,
  compareRingAbilities,
  filterSafeDuplicateEquips,
};
