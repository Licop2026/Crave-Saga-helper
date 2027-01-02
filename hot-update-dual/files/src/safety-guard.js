'use strict';

/**
 * Safety Guard:
 * 1) Structured fault classification with actionable recovery hints
 * 2) Per-run unified consumption budget (AP/RP potions, skip tickets, gold)
 * 3) Destructive/batch operation preview builders
 */

const FAULT_PATTERNS = [
  {
    category: 'gem_circuit_breaker',
    label: '安全熔断',
    re: /(安全熔断|神[绊絆]石减少|神[绊絆]石減少)/i,
    title: '触发安全熔断：检测到神绊石异常减少',
    advice: '已立即中止自动任务并锁定定时托管，请先核对游戏内宝石余额与操作记录，确认无误后再手动恢复。',
    actions: ['dismiss'],
  },
  {
    category: 'maintenance',
    label: '服务器维护',
    re: /(维护|維護|メンテナンス|maintenance|503|service unavailable|メンテ)/i,
    title: '检测到游戏服务器维护',
    advice: '已暂停自动托管，请等待官方维护结束后再刷新游戏并恢复。',
    actions: ['reload', 'dismiss'],
  },
  {
    category: 'version_mismatch',
    label: '版本不兼容',
    re: /(版本|version|客户端更新|客戶端更新|クライアント更新|資料更新|數據更新|アップデート|新しいデータ|マスターデータ|アセット|asset.*update|schema|接口缺失|not a function|无法识别.*引擎|incompatible)/i,
    title: '检测到游戏版本或接口变化',
    advice: '请先刷新游戏加载最新客户端资源，若仍报错请检查助手更新或导出诊断包。',
    actions: ['reload', 'checkUpdate', 'dismiss'],
  },
  {
    category: 'disconnect',
    label: '掉线或回调丢失',
    re: /(断线|掉线|斷線|掉線|連線中斷|連線錯誤|連線失敗|網路錯誤|逾時|登入失效|重複登入|返回標題|回到標題|資料不一致|數據不一致|資料無效|日期已更新|日期已變更|系統錯誤|通信エラー|ネットワークエラー|接続が切断|データ不整合|タイトル[へに]|セッション|再ログイン|日付が変更|システムエラー|タイムアウト|连接中断|网络错误|网络波动|網路波動|网络重试|網路重試|资料无效|认证失败|認證失敗|認証失敗|加载停滞|连续 3 次刷新未恢复|超时|timeout|econnreset|etimedout|econnrefused|err_timed_out|err_internet_disconnected|err_network|err_proxy|err_tunnel|connection|destroyed without running|execution context was destroyed|render frame was disposed|JavaScriptExecuteRequestForTestsHandler|回调丢失|登录失效|session|返回标题|数据不一致|desync)/i,
    title: '网络连接中断或页面回调丢失',
    advice: '请先检查代理/网络并刷新游戏，核对上一步在游戏内的实际结果后再决定是否补做。',
    actions: ['reload', 'proxy', 'dismiss'],
  },
  {
    category: 'insufficient_resource',
    label: '资源或预算不足',
    re: /(不足|耗尽|耗盡|消耗上限|次数上限|体力上限|所持上限|药水上限|预算上限|已达.*限|已達.*限|预算|預算|没有.*药|沒有.*藥|无可用|余额异常|餘額異常|神绊石|神絆石|not enough|insufficient|sold out|售罄|售完|足りない)/i,
    title: '资源不足或已达到消耗上限',
    advice: '请检查当前 AP/RP、药水库存或单次运行消耗上限设置后再继续。',
    actions: ['dismiss'],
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
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return 0; // 0 = no unified cap override
  if (n < 1) return 1;
  return Math.floor(n);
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
    const raw = Number(amount);
    if (!Number.isFinite(raw) || raw < 0) return false;
    const req = raw > 0 ? Math.ceil(raw) : 0;
    if (req <= 0) return true;
    return req <= getRemaining(resource);
  }

  function consume(resource, amount = 1) {
    const raw = Number(amount);
    if (!Number.isFinite(raw) || raw < 0) {
      return { ok: false, invalid: true, exceeded: false, resource, cap: caps[resource] ?? 0, used: used[resource] || 0 };
    }
    const req = raw > 0 ? Math.ceil(raw) : 0;
    if (!(resource in used) || req <= 0) return { ok: true, used: used[resource] || 0 };
    used[resource] += req;
    if (caps[resource] > 0 && used[resource] > caps[resource]) {
      return { ok: false, exceeded: true, resource, cap: caps[resource], used: used[resource] };
    }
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
    title = '确认批量出售低稀有度狗粮武器';
    lines.push(`出售范围：${label}`);
    if (Number.isSafeInteger(params.candidateCount)) {
      const bd = params.rarityBreakdown || {};
      const parts = [];
      if (bd[1] > 0) parts.push(`N×${bd[1]}`);
      if (bd[2] > 0) parts.push(`R×${bd[2]}`);
      if (bd[3] > 0) parts.push(`SR×${bd[3]}`);
      const detail = parts.length ? `（${parts.join(' / ')}）` : '';
      lines.push(`拟出售数量：${params.candidateCount} 件${detail}`);
    }
    if (Array.isArray(params.sampleNames) && params.sampleNames.length > 0) {
      const more = Number(params.candidateCount || 0) > params.sampleNames.length ? ' 等' : '';
      lines.push(`样本预览：${params.sampleNames.slice(0, 5).join('、')}${more}`);
    }
    if (Number.isSafeInteger(params.protectedCount)) {
      lines.push(`保护规则：已自动排除 ${params.protectedCount} 件（含已锁定、收藏、已装备、专武、已强化/突破及 SSR+）`);
    } else {
      lines.push('保护规则：自动跳过已锁定、收藏、已装备、专武、已强化/突破及 SSR 及以上装备');
    }
    warning = '出售后不可撤回；确认期间若仓库库存或保护状态发生变化，助手将自动中止出售并要求重新预览。';
  } else if (kind === 'eventBoxGacha') {
    const stratLabels = {
      current: '抽空当前箱后停止（不换箱）',
      first: '逐次单抽，出任一大奖即停（不换箱）',
      all: '逐次单抽，本箱大奖全出即停（不换箱）',
      reset: '允许大奖抽完后自动重置换箱',
      daily: '日常一键抽完（允许自动换箱，沿用同池已保存大奖）',
    };
    const stratKey = params.boxStrategy || 'daily';
    title = '确认执行活动箱子抽取';
    if (params.eventName) lines.push(`目标活动：${params.eventName}`);
    lines.push(`抽箱策略：${stratLabels[stratKey] || stratKey}`);
    if (params.maxDraws) {
      lines.push(`抽数上限：${params.maxDraws === Infinity || params.maxDraws === '不限' ? '不限（抽完为止）' : `最多 ${params.maxDraws} 抽`}`);
    }
    if (Number.isSafeInteger(params.boxCoins)) {
      lines.push(`当前箱币：${params.boxCoins} 枚${Number(params.boxReserve) > 0 ? `（预留 ${params.boxReserve} 枚）` : ''}`);
    } else if (Number(params.boxReserve) > 0) {
      lines.push(`预留箱币：${params.boxReserve} 枚`);
    }
    warning = params.allowBoxReset
      ? '注意：已开启自动换箱重置，箱币消耗与换箱不可撤回，确认前请核对游戏内已保存的大奖设置。'
      : '箱币消耗后不可撤回，取消则不执行任何抽取。';
  } else if (kind === 'ringInstall') {
    title = '确认安装洗练词条';
    lines.push(`目标单位：${params.unitName || '当前单位'} · 槽位 ${params.slotNum || '?'}`);
    lines.push(`当前槽位：${params.oldText || '（空槽位）'}`);
    lines.push(`拟安装词条：${params.newText || '未知词条'}${Number.isSafeInteger(params.abilityCount) ? `（背包余 ${params.abilityCount}）` : ''}`);
    if (params.isOverwrite) {
      lines.push(params.isUpgrade ? '变更提示：将覆盖当前槽位已有词条（数值/星级提升）' : '⚠ 覆盖提示：将覆盖当前槽位已有词条（非明显提升，请仔细核对）');
    }
    if (params.willConsumeItem === false) {
      lines.push('材料消耗：0（该单位已习得此词条，免费切换）');
      warning = '不会消耗背包词条道具，取消则不改动当前槽位。';
    } else {
      lines.push('材料消耗：可能消耗 1 个背包词条道具（若该单位尚未习得）');
      warning = '词条道具消耗后不可撤回，取消则不改动当前槽位与库存。';
    }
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
    title = params.autoOrganizeFirst ? '确认配队并批量养成洗练' : '确认批量养成与洗练当前编队';
    if (params.deckName) lines.push(`目标编队：${params.deckName}`);
    if (params.autoOrganizeFirst) lines.push('将先自动备份当前编队快照，再重新配队并执行养成。');
    if (Array.isArray(params.materialLines) && params.materialLines.length > 0) {
      for (const ml of params.materialLines) lines.push(ml);
    } else {
      lines.push('将消耗对应角色/神器/武器的经验素材、金币、突破材料，并为已解锁空槽自动消耗背包洗练词条道具。');
    }
    warning = '注意：已消耗的养成材料与洗练词条道具无法通过编队快照回退，取消则不执行任何消耗。';
  } else if (kind === 'deckSixAttrs') {
    title = '确认一键生成六属性编队';
    if (params.deckName) lines.push(`起始编队：${params.deckName}（将连续覆盖 6 支编队）`);
    if (Array.isArray(params.targetDeckNames) && params.targetDeckNames.length > 0) {
      lines.push(`拟覆盖范围：${params.targetDeckNames.join('、')}`);
    }
    lines.push('覆盖前将先一次性备份全部 6 支目标编队，任一备份失败均不改队。');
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
    const savedAtLabel = params.savedAtText || params.savedAt || '';
    if (savedAtLabel) lines.push(`快照时间：${savedAtLabel}`);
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
