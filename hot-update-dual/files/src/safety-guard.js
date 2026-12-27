'use strict';

/**
 * Safety Guard:
 * 1) Structured fault classification with actionable recovery hints
 * 2) Per-run unified consumption budget (AP/RP potions, skip tickets, gold)
 * 3) Destructive/batch operation preview builders
 */

const FAULT_PATTERNS = [
  {
    category: 'maintenance',
    label: '服务器维护',
    re: /(维护|メンテナンス|maintenance|503|service unavailable|メンテ)/i,
    title: '检测到游戏服务器维护',
    advice: '已暂停自动托管，请等待官方维护结束后再刷新游戏并恢复。',
    actions: ['reload', 'dismiss'],
  },
  {
    category: 'version_mismatch',
    label: '版本不兼容',
    re: /(版本|version|客户端更新|アセット|asset.*update|schema|接口缺失|not a function|无法识别.*引擎|incompatible)/i,
    title: '检测到游戏版本或接口变化',
    advice: '请先刷新游戏加载最新客户端资源，若仍报错请检查助手更新或导出诊断包。',
    actions: ['reload', 'checkUpdate', 'dismiss'],
  },
  {
    category: 'insufficient_resource',
    label: '资源或预算不足',
    re: /(不足|耗尽|上限|已达.*限|预算|没有.*药|无可用|余额异常|神绊石|not enough|insufficient|sold out|售罄)/i,
    title: '资源不足或已达到消耗上限',
    advice: '请检查当前 AP/RP、药水库存或单次运行消耗上限设置后再继续。',
    actions: ['dismiss'],
  },
  {
    category: 'disconnect',
    label: '掉线或回调丢失',
    re: /(断线|掉线|超时|timeout|econnreset|etimedout|err_network|err_proxy|err_tunnel|connection|destroyed without running|execution context was destroyed|render frame was disposed|JavaScriptExecuteRequestForTestsHandler|回调丢失|登录失效|session|返回标题|数据不一致|desync)/i,
    title: '网络连接中断或页面回调丢失',
    advice: '请先检查代理/网络并刷新游戏，核对上一步在游戏内的实际结果后再决定是否补做。',
    actions: ['reload', 'proxy', 'dismiss'],
  },
];

function classifyFault(errMsg, contextLabel = '') {
  const raw = String(errMsg || '').trim();
  const ctx = String(contextLabel || '').trim();
  for (const rule of FAULT_PATTERNS) {
    if (rule.re.test(raw)) {
      return {
        category: rule.category,
        label: rule.label,
        title: ctx ? `${ctx}：${rule.title}` : rule.title,
        detail: raw,
        advice: rule.advice,
        actions: rule.actions.slice(),
        at: Date.now(),
      };
    }
  }
  return {
    category: 'unknown',
    label: '运行异常',
    title: ctx ? `${ctx}发生异常` : '操作发生异常',
    detail: raw || '未知错误',
    advice: '请先核对游戏内当前状态，再查看日志或刷新游戏后重试。',
    actions: ['reload', 'dismiss'],
  };
}

function normalizeCap(v) {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0; // 0 = no unified cap override
}

/**
 * Per-run unified consumption budget ledger.
 * A cap of 0 means "unlimited at run level (follow individual task limit)".
 * A cap > 0 enforces Math.min(moduleLimit, remainingRunBudget).
 */
function createRunBudget(limits = {}) {
  const caps = {
    apPotions: normalizeCap(limits.runMaxApPotions ?? limits.apPotions),
    bpPotions: normalizeCap(limits.runMaxBpPotions ?? limits.bpPotions),
    skipTickets: normalizeCap(limits.runMaxSkipTickets ?? limits.skipTickets),
    gold: normalizeCap(limits.runMaxGold ?? limits.gold),
  };
  const used = {
    apPotions: 0,
    bpPotions: 0,
    skipTickets: 0,
    gold: 0,
  };

  function getRemaining(resource) {
    if (!(resource in caps)) return Infinity;
    if (caps[resource] <= 0) return Infinity;
    return Math.max(0, caps[resource] - used[resource]);
  }

  function effectiveCap(resource, moduleLimit) {
    const mod = Math.max(0, Math.floor(Number(moduleLimit) || 0));
    const rem = getRemaining(resource);
    if (!Number.isFinite(rem)) return mod;
    return Math.min(mod, rem);
  }

  function canConsume(resource, amount = 1) {
    const req = Math.max(0, Number(amount) || 0);
    if (req <= 0) return true;
    return req <= getRemaining(resource);
  }

  function consume(resource, amount = 1) {
    const req = Math.max(0, Math.floor(Number(amount) || 0));
    if (!(resource in used) || req <= 0) return { ok: true, used: used[resource] || 0 };
    if (caps[resource] > 0 && used[resource] + req > caps[resource]) {
      used[resource] = caps[resource];
      return { ok: false, exceeded: true, resource, cap: caps[resource], used: used[resource] };
    }
    used[resource] += req;
    return { ok: true, exceeded: false, resource, cap: caps[resource], used: used[resource] };
  }

  function isExhausted(resource) {
    return caps[resource] > 0 && used[resource] >= caps[resource];
  }

  function getSnapshot() {
    return {
      caps: { ...caps },
      used: { ...used },
      remaining: {
        apPotions: Number.isFinite(getRemaining('apPotions')) ? getRemaining('apPotions') : null,
        bpPotions: Number.isFinite(getRemaining('bpPotions')) ? getRemaining('bpPotions') : null,
        skipTickets: Number.isFinite(getRemaining('skipTickets')) ? getRemaining('skipTickets') : null,
        gold: Number.isFinite(getRemaining('gold')) ? getRemaining('gold') : null,
      },
    };
  }

  return {
    caps,
    used,
    getRemaining,
    effectiveCap,
    canConsume,
    consume,
    isExhausted,
    getSnapshot,
  };
}

function buildActionPreview(kind, params = {}) {
  const lines = [];
  let title = '确认执行操作';
  let warning = '取消后不会改动任何库存或编队。';

  if (kind === 'equipSale') {
    const r = Number(params.maxRarity) || 2;
    const label = r === 1 ? '仅 N 级' : r === 3 ? 'N + R + SR 级（不含 SSR+）' : 'N + R 级（推荐）';
    title = '确认批量出售低稀有度装备';
    lines.push(`出售范围：${label}`);
    lines.push('保护规则：自动跳过已锁定、已装备及 SSR 及以上装备');
  } else if (kind === 'deckOverwrite') {
    title = `确认覆盖编队「${params.deckName || `编队 #${params.deckId || '?'}`}」`;
    if (params.actionLabel) lines.push(`操作类型：${params.actionLabel}`);
    if (params.lockedCount > 0) lines.push(`已锁定保留位置：${params.lockedCount} 个槽位`);
    lines.push('覆盖前将自动保存当前编队快照，可随时一键还原。');
  } else if (kind === 'deckClear') {
    title = `确认清空编队「${params.deckName || `编队 #${params.deckId || '?'}`}」`;
    lines.push('将清空该编队所有魂友与神器配置。');
    lines.push('清空前将自动保存快照，支持一键还原。');
  } else if (kind === 'deckUpgradeForge') {
    title = '确认批量养成与洗练当前编队';
    if (params.deckName) lines.push(`目标编队：${params.deckName}`);
    lines.push('将消耗对应角色/神器/武器的经验素材、金币与突破材料。');
    warning = '注意：已消耗的养成材料无法通过编队快照回退，取消则不执行任何消耗。';
  } else if (kind === 'ringDraw') {
    const batch = Math.max(1, Number(params.batchSize) || 50);
    const maxDraws = params.drawAll ? '全部余书' : `${Math.max(1, Number(params.maxDraws) || 100)} 抽`;
    title = '确认开始批量洗练抽书';
    lines.push(`目标洗练书：${params.bookName || '当前选中洗练书'}（库存 ${params.bookCount ?? '--'}）`);
    lines.push(`抽取设置：每批 ${batch} 抽，上限 ${maxDraws}`);
    if (batch > 1) {
      lines.push(`按批次停手提示：命中目标所在批次内最多可能多抽 ${batch - 1} 次`);
    }
    warning = '洗练书消耗后不可撤回，取消则不消耗库存。';
  } else if (kind === 'deckRestoreSnapshot') {
    const regLabel = params.region === 'jp' ? '日服' : '台服';
    title = `确认还原编队快照「${params.deckName || `编队 #${params.deckId || '?'}`}」`;
    lines.push(`目标账号：${regLabel} · ${params.playerName || '当前角色'}`);
    lines.push(`目标编队：${params.deckName || `编队 #${params.deckId || '?'}`}`);
    if (params.savedAtText) lines.push(`快照时间：${params.savedAtText}`);
    if (Array.isArray(params.diffLines) && params.diffLines.length > 0) {
      for (const d of params.diffLines) lines.push(d);
    }
    lines.push('还原前将先自动备份当前编队，备份失败则中止还原。');
    warning = '注意：已消耗的养成材料无法通过快照退回；武器按同类模板匹配，不能保证恢复到同一件实例。';
  } else if (kind === 'equipOrganize') {
    title = '确认批量整理重复武器';
    lines.push(`筛选条件：重复数 ≥ ${params.minDuplicates || 2}，每种保留 ${params.keepCopies || 1} 把`);
    lines.push(`拟处理数量：${params.candidateCount || 0} 把（已自动排除锁定、装备中、SSR+ 与状态未知武器）`);
    warning = '强化/突破/出售消耗后不可撤回，取消则不改动任何武器。';
  }

  return { kind, title, lines, warning };
}

module.exports = {
  classifyFault,
  createRunBudget,
  buildActionPreview,
};
