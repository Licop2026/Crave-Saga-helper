'use strict';

const $ = (id) => document.getElementById(id);

let meta = { theme: 'light', dualMode: false, activeSlot: 1, slot2Active: false, dict: {}, cache: {} };
let currentSlot = 1;
let currentSection = 'account';
let wikiData = null;
let wikiHistory = [];
let currentDetail = null;
let lastRenderedTexts = [];
let compareList = []; // [{ kind, id, name }]
let effectSearchQuery = '';
let effectSearchResults = null;
const iconDataCache = new Map();
let iconObserver = null;

function fmt(n) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '--';
  return Number(n).toLocaleString('zh-CN');
}

function trLocal(text) {
  if (!text) return '';
  const k = String(text).trim();
  return (meta.dict && meta.dict[k]) || (meta.cache && meta.cache[k]) || k;
}

function matchKeyword(rawText, kw) {
  if (!kw) return true;
  const low = kw.toLowerCase();
  const orig = String(rawText || '').toLowerCase();
  if (orig.includes(low)) return true;
  const zh = trLocal(rawText).toLowerCase();
  return zh.includes(low);
}

function buildIconUrl(iconPath) {
  if (!iconPath || !wikiData || !wikiData.assetHostUrl) return '';
  if (/^https?:\/\//i.test(iconPath)) return iconPath;
  return `${wikiData.assetHostUrl}${iconPath}`;
}

async function hydrateIconContainer(boxEl) {
  const url = boxEl && boxEl.dataset ? boxEl.dataset.iconUrl : '';
  if (!url || boxEl.dataset.loaded === '1') return;
  boxEl.dataset.loaded = '1';

  let dataUrl = iconDataCache.get(url);
  if (dataUrl === undefined) {
    dataUrl = await window.wikiApi.getIcon(url).catch(() => null);
    iconDataCache.set(url, dataUrl || null);
  }
  if (dataUrl && boxEl.isConnected) {
    const imgEl = boxEl.querySelector('img');
    const fbEl = boxEl.querySelector('.thumb-fb');
    if (imgEl) {
      imgEl.src = dataUrl;
      imgEl.hidden = false;
    }
    if (fbEl) fbEl.hidden = true;
  }
}

function observeLazyIcons(container) {
  if (iconObserver) iconObserver.disconnect();
  const boxes = container.querySelectorAll('[data-icon-url]');
  if (!boxes.length) return;
  iconObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          iconObserver.unobserve(entry.target);
          void hydrateIconContainer(entry.target);
        }
      }
    },
    { root: $('wiki-content'), rootMargin: '160px' }
  );
  for (const box of boxes) iconObserver.observe(box);
}

function thumbHtml(iconPath, fallbackChar, cls = 'entry-thumb') {
  const url = buildIconUrl(iconPath);
  if (!url) {
    return `<div class="${cls}"><span class="thumb-fb">${fallbackChar}</span></div>`;
  }
  return `<div class="${cls}" data-icon-url="${url}"><img alt="" hidden><span class="thumb-fb">${fallbackChar}</span></div>`;
}

async function loadWikiData(slotId) {
  currentSlot = slotId || currentSlot;
  $('wiki-status').textContent = `正在同步账号 ${currentSlot} 实时数据…`;
  $('btn-wiki-refresh').disabled = true;
  for (const btn of document.querySelectorAll('#wiki-slot-pills .pill-btn')) {
    btn.dataset.active = String(Number(btn.dataset.slot) === currentSlot);
  }
  try {
    const res = await window.wikiApi.getData(currentSlot);
    if (!res || !res.ok) {
      $('wiki-status').textContent = (res && res.error) || '请先在主窗口进入游戏主页';
      $('wiki-content').innerHTML = `<div class="empty-state">${(res && res.error) || '游戏尚未进入主页，请登录进入游戏后点击右上角「刷新数据」。'}</div>`;
      return;
    }
    wikiData = res.data;
    wikiHistory = Array.isArray(res.history) ? res.history : [];
    const acc = wikiData.account || {};
    $('wiki-status').textContent = `账号 ${currentSlot} · ${acc.name || '导师'} (Rank ${acc.level || '--'})`;
    $('nav-cnt-account').textContent = `Lv.${acc.level || '--'}`;
    $('nav-cnt-characters').textContent = `${acc.charOwned}/${acc.charTotal}`;
    $('nav-cnt-summons').textContent = `${acc.summonOwned}/${acc.summonTotal}`;
    $('nav-cnt-equipments').textContent = `${wikiData.equipments.length}`;
    $('nav-cnt-rings').textContent = `${wikiData.ringEffects.length}`;
    $('nav-cnt-items').textContent = `${wikiData.items.length}`;
    if ($('nav-cnt-events')) $('nav-cnt-events').textContent = `${(wikiData.activeEvents || []).length}`;
    if ($('nav-cnt-pieces')) $('nav-cnt-pieces').textContent = `${(wikiData.pieces || []).length}`;
    renderCurrentSection();
  } finally {
    $('btn-wiki-refresh').disabled = false;
  }
}

function renderAccountSection() {
  const acc = wikiData && wikiData.account;
  if (!acc) {
    $('wiki-content').innerHTML = '<div class="empty-state">暂无账号数据，请先进入游戏后点击刷新。</div>';
    return;
  }
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
  const charPct = pct(acc.charOwned, acc.charTotal);
  const sumPct = pct(acc.summonOwned, acc.summonTotal);
  const ssrChar = acc.charByRarity[4] || { owned: 0, total: 0 };
  const ssrSum = acc.summonByRarity[4] || { owned: 0, total: 0 };
  const attrs = [
    [1, '火属性'], [2, '水属性'], [3, '风属性'], [4, '土属性'], [5, '光属性'], [6, '暗属性'],
  ];

  const charMetaById = new Map((wikiData.characters || []).map((c) => [c.id, c]));
  const todoHtml = (list) => {
    if (!list || !list.length) return '<span style="color:var(--ink-muted);font-size:12px;">全部已持有 SSR 魂友均已达 Lv.80+！</span>';
    return `<div class="card-grid">${list
      .map((u) => {
        const cm = charMetaById.get(u.id);
        const ic = (cm && cm.iconPath) || '';
        const attrCode = (cm && cm.attrCode) || 0;
        const attrTag = attrCode ? `<span class="tag tag-attr-${attrCode}">${u.attr}</span>` : `<span class="tag">${u.attr}</span>`;
        const typeTag = cm && cm.statusTypeLabel ? `<span class="tag">${cm.statusTypeLabel}</span>` : '';
        return `<div class="entry-card" data-kind="character" data-id="${u.id}">
          ${thumbHtml(ic, u.attr)}
          <div class="entry-info">
            <div class="entry-top">
              <div style="display:flex;gap:4px;align-items:center;">
                <span class="tag tag-ssr">SSR</span>
                ${attrTag}
                ${typeTag}
              </div>
              <span class="tag">Lv.${u.level} / 突${u.exceedLimit}</span>
            </div>
            <div class="entry-name">${trLocal(u.name)}</div>
            <div class="entry-meta">
              <button type="button" class="cmp-mini-btn" data-quick-upgrade="${u.id}" title="仅消耗魂友经验书一键拉满当前等级上限">一键升级</button>
            </div>
          </div>
        </div>`;
      })
      .join('')}</div>`;
  };

  const eqc = acc.equipRarityCounts || {};
  const fg = acc.freeGemSummary || { totalGems: acc.unreadStoryGems || 0, claimableNowGems: acc.unreadStoryGems || 0, sources: [] };
  const freeGemRowsHtml = (fg.sources || []).length
    ? `<table class="data-table">
        <thead><tr><th>来源分类</th><th>具体获取途径</th><th>剩余数量</th><th style="text-align:right;">可获免费石</th></tr></thead>
        <tbody>${fg.sources
          .map(
            (s) => `<tr>
              <td><span class="tag ${s.claimableNow ? 'tag-owned' : ''}">${s.category}</span></td>
              <td><strong>${s.label}</strong>${s.category === '剧情挖矿' ? ' <button type="button" class="cmp-mini-btn" data-quick-mine="1" style="margin-left:6px;">立即挖矿</button>' : ''}</td>
              <td style="color:var(--ink-sub);">${s.countText}</td>
              <td style="text-align:right;font-weight:700;color:var(--gold);">+${fmt(s.gems)}</td>
            </tr>`
          )
          .join('')}</tbody>
      </table>`
    : '<div class="empty-state" style="padding:14px 0;">当前所有可统计的剧情、关卡、RAID 首通与任务免费石均已拿满！</div>';

  // Render 30-day Gem Growth SVG Trend Card
  const renderGemHistoryCard = () => {
    const pts = (wikiHistory || []).filter((x) => x && x.date);
    if (pts.length === 0) return '';
    const first = pts[0];
    const last = pts[pts.length - 1];
    const delta = Number(last.totalGem || 0) - Number(first.totalGem || 0);
    const deltaStr = delta >= 0 ? `+${fmt(delta)}` : `${fmt(delta)}`;
    if (pts.length === 1) {
      return `<div class="section-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <h2 style="margin:0;">攒石与养号成长曲线</h2>
          <span class="tag">已记录首日基线：${first.date} · ${fmt(first.totalGem)} 石（明天起自动绘制趋势折线）</span>
        </div>
      </div>`;
    }
    const vals = pts.map((x) => Number(x.totalGem || 0));
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = Math.max(1, maxV - minV);
    const W = 520;
    const H = 88;
    const padX = 12;
    const padY = 12;
    const coords = pts.map((x, idx) => {
      const px = padX + (idx / (pts.length - 1)) * (W - padX * 2);
      const py = H - padY - ((Number(x.totalGem || 0) - minV) / span) * (H - padY * 2);
      return [px.toFixed(1), py.toFixed(1)];
    });
    const linePoints = coords.map((c) => c.join(',')).join(' ');
    const areaPoints = `${coords[0][0]},${H - padY} ${linePoints} ${coords[coords.length - 1][0]},${H - padY}`;
    return `<div class="section-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px;">
        <h2 style="margin:0;">攒石与养号成长曲线（近 ${pts.length} 天记录）</h2>
        <span class="tag ${delta >= 0 ? 'tag-owned' : ''}">期间神绊石净变化：${deltaStr}</span>
      </div>
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="92" style="display:block;overflow:visible;">
        <polygon points="${areaPoints}" fill="var(--accent-soft)" opacity="0.65"></polygon>
        <polyline points="${linePoints}" fill="none" stroke="var(--accent)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"></polyline>
        ${coords.map(([cx, cy], i) => `<circle cx="${cx}" cy="${cy}" r="3.2" fill="var(--accent)"><title>${pts[i].date}: ${fmt(pts[i].totalGem)} 石 (Rank ${pts[i].level || '--'})</title></circle>`).join('')}
      </svg>
      <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ink-muted);margin-top:4px;">
        <span>${first.date}（${fmt(first.totalGem)} 石 · Rank ${first.level || '--'}）</span>
        <span>${last.date}（${fmt(last.totalGem)} 石 · Rank ${last.level || '--'}）</span>
      </div>
    </div>`;
  };

  const defaultTargetDate = (() => {
    const d = new Date(Date.now() + 30 * 86400000);
    return d.toISOString().slice(0, 10);
  })();
  let savedPlan = null;
  try {
    savedPlan = JSON.parse(localStorage.getItem('cs_tw_gem_plan_v1') || 'null');
  } catch {}
  const histPts = (wikiHistory || []).filter((x) => x && x.date);
  let histDailyAvg = 450;
  if (histPts.length >= 2) {
    const d0 = new Date(histPts[0].date).getTime();
    const d1 = new Date(histPts[histPts.length - 1].date).getTime();
    const spanDays = Math.max(1, Math.round((d1 - d0) / 86400000));
    const delta = Number(histPts[histPts.length - 1].totalGem || 0) - Number(histPts[0].totalGem || 0);
    if (delta > 0) histDailyAvg = Math.round(delta / spanDays);
  }
  const planTargetDate = (savedPlan && savedPlan.targetDate) || defaultTargetDate;
  const planTargetPulls = Math.max(10, Number((savedPlan && savedPlan.targetPulls) || 200));
  const planDailyGems = Math.max(0, Number(savedPlan && savedPlan.dailyGems !== undefined ? savedPlan.dailyGems : histDailyAvg));
  const planIncludeMine = savedPlan ? Boolean(savedPlan.includeMine) : true;

  const gemPlannerHtml = `
    <div class="section-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
        <h2 style="margin:0;">抽卡攒石规划器（台服千里眼预算）</h2>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="cmp-mini-btn" data-plan-pulls="100">100 抽</button>
          <button type="button" class="cmp-mini-btn" data-plan-pulls="200">200 抽 (1井)</button>
          <button type="button" class="cmp-mini-btn" data-plan-pulls="400">400 抽 (2井)</button>
        </div>
      </div>
      <div class="planner-grid">
        <label class="planner-field">
          <span>目标卡池日期</span>
          <input type="date" id="plan-target-date" value="${planTargetDate}">
        </label>
        <label class="planner-field">
          <span>目标抽数（300 石/抽）</span>
          <input type="number" id="plan-target-pulls" min="10" max="2000" step="10" value="${planTargetPulls}">
        </label>
        <label class="planner-field">
          <span>预估日均攒石</span>
          <input type="number" id="plan-daily-gems" min="0" max="10000" step="50" value="${planDailyGems}">
        </label>
        <label class="planner-check">
          <input type="checkbox" id="plan-include-mine" ${planIncludeMine ? 'checked' : ''}>
          <span>计入立即可挖/领免费石 (+${fmt(fg.claimableNowGems)})</span>
        </label>
      </div>
      <div class="planner-summary" id="plan-summary"></div>
    </div>
  `;

  $('wiki-content').innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <span class="k-label">导师名 / Rank</span>
        <span class="k-val">${acc.name}</span>
        <span class="k-sub">Rank ${acc.level} · ${acc.joinedGuild ? '已加入公会' : '未入公会'}</span>
      </div>
      <div class="kpi-card">
        <span class="k-label">神绊石资产</span>
        <span class="k-val" style="color:var(--gold);">${fmt(acc.totalGem)}</span>
        <span class="k-sub">免费 ${fmt(acc.freeGem)} · 付费 ${fmt(acc.paidGem)}</span>
      </div>
      <div class="kpi-card">
        <span class="k-label">体力 / 救援 / 药水</span>
        <span class="k-val">${acc.ap}/${acc.maxAp} · RP ${acc.bp}/${acc.maxBp}</span>
        <span class="k-sub">AP药 ${fmt(acc.apPotions)} · RP药 ${fmt(acc.bpPotions)} · 扫荡券 ${fmt(acc.skipTickets)}</span>
      </div>
      <div class="kpi-card">
        <span class="k-label">还可免费获取神绊石</span>
        <span class="k-val" style="color:var(--accent);">+${fmt(fg.totalGems)}</span>
        <span class="k-sub">立即可挖/领 ≈ ${fmt(fg.claimableNowGems)} 石 · 金币 ${fmt(acc.gold)}</span>
      </div>
    </div>

    <div class="section-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;">
        <h2 style="margin:0;">还可免费获取神绊石统计（按来源明细）</h2>
        <span class="tag tag-ssr" style="font-size:12px;">总计可获 +${fmt(fg.totalGems)} 石（约 ${Math.floor(fg.totalGems / 300)} 抽）</span>
      </div>
      ${freeGemRowsHtml}
    </div>

    ${gemPlannerHtml}

    ${renderGemHistoryCard()}

    <div class="section-card">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
        <h2 style="margin:0;">图鉴收集进度</h2>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="cmp-mini-btn" id="btn-export-box-md" title="复制脱敏 SSR 魂友与神器清单（Markdown），方便发群或社区请教配队">📋 复制脱敏 BOX</button>
          <button type="button" class="cmp-mini-btn" id="btn-export-box-json" title="下载脱敏 SSR BOX JSON 数据（不含任何账号 ID）">💾 导出 BOX JSON</button>
        </div>
      </div>
      <div class="progress-row">
        <span class="p-name">全魂友图鉴</span>
        <div class="progress-bar"><div class="progress-fill" style="width:${charPct}%"></div></div>
        <span class="p-num">${acc.charOwned} / ${acc.charTotal} (${charPct}%)</span>
      </div>
      <div class="progress-row">
        <span class="p-name">SSR 魂友</span>
        <div class="progress-bar"><div class="progress-fill" style="width:${pct(ssrChar.owned, ssrChar.total)}%;background:var(--gold)"></div></div>
        <span class="p-num">${ssrChar.owned} / ${ssrChar.total} (${pct(ssrChar.owned, ssrChar.total)}%)</span>
      </div>
      <div class="progress-row">
        <span class="p-name">全神器图鉴</span>
        <div class="progress-bar"><div class="progress-fill" style="width:${sumPct}%"></div></div>
        <span class="p-num">${acc.summonOwned} / ${acc.summonTotal} (${sumPct}%)</span>
      </div>
      <div class="progress-row">
        <span class="p-name">SSR 神器</span>
        <div class="progress-bar"><div class="progress-fill" style="width:${pct(ssrSum.owned, ssrSum.total)}%;background:var(--gold)"></div></div>
        <span class="p-num">${ssrSum.owned} / ${ssrSum.total} (${pct(ssrSum.owned, ssrSum.total)}%)</span>
      </div>
    </div>

    <div class="section-card">
      <h2>已持有魂友六属性分布 & 仓库资产</h2>
      <div class="attr-grid" style="margin-bottom:11px;">
        ${attrs.map(([code, label]) => `<div class="attr-pill attr-pill-${code}">${label}<strong>${acc.charByAttr[code] || 0}</strong></div>`).join('')}
      </div>
      <div style="font-size:12px;color:var(--ink-sub);display:flex;gap:16px;flex-wrap:wrap;line-height:1.7;">
        <span>武器仓库：<strong>${acc.equipOwnedCount} / ${acc.equipMaxCount || '--'}</strong>（SSR×${eqc[4] || 0} / SR×${eqc[3] || 0} / R×${eqc[2] || 0} / N×${eqc[1] || 0}）</span>
        <span>洗练书：<strong>${fmt(acc.ringBooksTotal)}</strong> 本（攻${acc.ringBooksByGroup[1] || 0} / 防${acc.ringBooksByGroup[2] || 0} / 支${acc.ringBooksByGroup[3] || 0} / 他${acc.ringBooksByGroup[4] || 0}）</span>
        <span>背包高阶词条(R3+)：<strong>${fmt(acc.ownedHighRankAbilities)}</strong> 个</span>
      </div>
    </div>

    <div class="section-card">
      <h2>待养成提醒（未满 Lv.80 的已持有 SSR 魂友）</h2>
      ${todoHtml(acc.ssrTodoChars)}
    </div>
  `;

  for (const el of $('wiki-content').querySelectorAll('.entry-card[data-kind]')) {
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-quick-upgrade]')) return;
      openDetail(el.dataset.kind, Number(el.dataset.id));
    });
  }
  for (const btn of $('wiki-content').querySelectorAll('[data-quick-mine]')) {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = '已启动…';
      const r = await window.wikiApi.quickMine(currentSlot);
      btn.textContent = r && r.ok ? '挖矿中 ✓' : (r && r.error) || '失败';
    });
  }
  for (const btn of $('wiki-content').querySelectorAll('[data-quick-upgrade]')) {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const uid = Number(btn.dataset.quickUpgrade);
      btn.disabled = true;
      btn.textContent = '升级中…';
      const r = await window.wikiApi.upgradeUnit(currentSlot, 'character', uid);
      if (r && r.ok && r.status === 'done') {
        btn.textContent = '已满级 ✓';
        detailCache.clear();
        setTimeout(() => loadWikiData(currentSlot), 500);
      } else {
        btn.textContent = (r && (r.summary || r.error)) || '素材不足';
        btn.disabled = false;
      }
    });
  }
  observeLazyIcons($('wiki-content'));

  // Gem Planner live calculation & persistence
  const updateGemPlan = () => {
    const dateVal = ($('plan-target-date') && $('plan-target-date').value) || defaultTargetDate;
    const pullsVal = Math.max(10, Number(($('plan-target-pulls') && $('plan-target-pulls').value) || 200));
    const dailyVal = Math.max(0, Number(($('plan-daily-gems') && $('plan-daily-gems').value) || 0));
    const incMine = Boolean($('plan-include-mine') && $('plan-include-mine').checked);
    try {
      localStorage.setItem(
        'cs_tw_gem_plan_v1',
        JSON.stringify({ targetDate: dateVal, targetPulls: pullsVal, dailyGems: dailyVal, includeMine: incMine })
      );
    } catch {}
    const todayMid = new Date();
    todayMid.setHours(0, 0, 0, 0);
    const targetMid = new Date(`${dateVal}T00:00:00`);
    const daysLeft = Number.isNaN(targetMid.getTime())
      ? 0
      : Math.max(0, Math.round((targetMid.getTime() - todayMid.getTime()) / 86400000));
    const neededGems = pullsVal * 300;
    const curGems = Number(acc.totalGem || 0);
    const mineBonus = incMine ? Number(fg.claimableNowGems || 0) : 0;
    const futureIncome = daysLeft * dailyVal;
    const projectedGems = curGems + mineBonus + futureIncome;
    const projectedPulls = Math.floor(projectedGems / 300);
    const diff = projectedGems - neededGems;
    const summaryEl = $('plan-summary');
    if (!summaryEl) return;
    const statusHtml =
      diff >= 0
        ? `<span class="gap-ok">✅ 预算充足：预计溢出 +${fmt(diff)} 石（约多 ${Math.floor(diff / 300)} 抽）</span>`
        : `<span class="gap-miss">⚠️ 预计缺口 ${fmt(Math.abs(diff))} 石（约差 ${Math.ceil(Math.abs(diff) / 300)} 抽${daysLeft > 0 ? `，需日均增收 +${fmt(Math.ceil(Math.abs(diff) / daysLeft))} 石` : ''}）</span>`;
    summaryEl.innerHTML = `
      <div class="planner-metrics">
        <span>距目标 <strong>${daysLeft}</strong> 天</span>
        <span>目标需求 <strong>${fmt(neededGems)}</strong> 石（${pullsVal} 抽）</span>
        <span>届时预计 <strong>${fmt(projectedGems)}</strong> 石（<strong>${projectedPulls}</strong> 抽）</span>
      </div>
      <div class="planner-verdict">${statusHtml}</div>
    `;
  };
  for (const id of ['plan-target-date', 'plan-target-pulls', 'plan-daily-gems', 'plan-include-mine']) {
    if ($(id)) $(id).addEventListener('input', updateGemPlan);
    if ($(id)) $(id).addEventListener('change', updateGemPlan);
  }
  for (const btn of $('wiki-content').querySelectorAll('[data-plan-pulls]')) {
    btn.addEventListener('click', () => {
      if ($('plan-target-pulls')) $('plan-target-pulls').value = btn.dataset.planPulls;
      updateGemPlan();
    });
  }
  updateGemPlan();

  // Privacy-safe BOX export (Markdown & JSON)
  const buildSanitizedBox = () => {
    const attrLabels = { 1: '火', 2: '水', 3: '风', 4: '土', 5: '光', 6: '暗' };
    const ssrChars = (wikiData.characters || []).filter((c) => c.owned && Number(c.rarity) >= 4);
    const ssrSummons = (wikiData.summons || []).filter((s) => s.owned && Number(s.rarity) >= 4);
    const ssrEquips = (wikiData.equipments || []).filter((e) => e.owned && Number(e.rarity) >= 4);
    const groupByAttr = (list) => {
      const out = {};
      for (const code of [1, 2, 3, 4, 5, 6]) {
        const items = list.filter((x) => Number(x.attrCode) === code);
        if (items.length) out[attrLabels[code]] = items;
      }
      return out;
    };
    return {
      exportedAt: new Date().toISOString().slice(0, 10),
      region: 'TW (EROLABS)',
      rank: acc.level || 0,
      summary: {
        ssrCharacters: ssrChars.length,
        ssrSummons: ssrSummons.length,
        ssrEquipments: ssrEquips.length,
      },
      charactersByAttr: Object.fromEntries(
        Object.entries(groupByAttr(ssrChars)).map(([k, list]) => [
          k,
          list.map((c) => ({ name: trLocal(c.name), level: c.level || 1, limitBreak: c.exceedLimit || 0 })),
        ])
      ),
      summonsByAttr: Object.fromEntries(
        Object.entries(groupByAttr(ssrSummons)).map(([k, list]) => [
          k,
          list.map((s) => ({ name: trLocal(s.name), level: s.level || 1, limitBreak: s.exceedLimit || 0 })),
        ])
      ),
    };
  };

  if ($('btn-export-box-md')) {
    $('btn-export-box-md').addEventListener('click', async () => {
      const btn = $('btn-export-box-md');
      const box = buildSanitizedBox();
      const lines = [
        `### 神绊台服 BOX 概览（Rank ${box.rank} · ${box.exportedAt}）`,
        `- 已持有 SSR 魂友：**${box.summary.ssrCharacters}** | SSR 神器：**${box.summary.ssrSummons}** | SSR 武器：**${box.summary.ssrEquipments}**`,
        '',
        '#### SSR 魂友（按属性）',
      ];
      for (const [attrName, list] of Object.entries(box.charactersByAttr)) {
        lines.push(`- **${attrName} (${list.length})**：${list.map((c) => `${c.name}(Lv.${c.level}/突${c.limitBreak})`).join('、')}`);
      }
      lines.push('', '#### SSR 神器（按属性）');
      for (const [attrName, list] of Object.entries(box.summonsByAttr)) {
        lines.push(`- **${attrName} (${list.length})**：${list.map((s) => `${s.name}(Lv.${s.level}/突${s.limitBreak})`).join('、')}`);
      }
      try {
        await navigator.clipboard.writeText(lines.join('\n'));
        btn.textContent = '✅ 已复制 BOX';
        setTimeout(() => { btn.textContent = '📋 复制脱敏 BOX'; }, 1800);
      } catch {
        btn.textContent = '复制失败';
      }
    });
  }

  if ($('btn-export-box-json')) {
    $('btn-export-box-json').addEventListener('click', () => {
      const box = buildSanitizedBox();
      const blob = new Blob([JSON.stringify(box, null, 2)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `神绊台服-BOX-${box.exportedAt}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  }
}

function renderListSection() {
  if (!wikiData) {
    $('wiki-content').innerHTML = '<div class="empty-state">请先点击「刷新数据」读取游戏信息。</div>';
    return;
  }
  const kw = ($('wiki-search').value || '').trim();
  const attr = Number($('wiki-filter-attr').value || 0);
  const statusType = Number(($('wiki-filter-status-type') && $('wiki-filter-status-type').value) || 0);
  const rarity = Number($('wiki-filter-rarity').value || 0);
  const ownedMode = $('wiki-filter-owned').value || 'all';

  if (currentSection === 'characters' || currentSection === 'summons' || currentSection === 'equipments') {
    const kind = currentSection === 'characters' ? 'character' : currentSection === 'summons' ? 'summon' : 'equipment';
    const raw = wikiData[currentSection] || [];
    const filtered = raw.filter((item) => {
      if (attr > 0 && item.attrCode !== attr) return false;
      if (currentSection === 'characters' && statusType > 0 && item.statusType !== statusType) return false;
      if (rarity > 0 && item.rarity !== rarity) return false;
      if (ownedMode === 'owned' && !item.owned) return false;
      if (ownedMode === 'unowned' && item.owned) return false;
      if (kw && !matchKeyword(item.name, kw) && !(item.weaponLabel && item.weaponLabel.includes(kw)) && !(item.statusTypeLabel && item.statusTypeLabel.includes(kw))) return false;
      return true;
    });
    const sortBy = ($('wiki-sort-by') && $('wiki-sort-by').value) || 'default';
    if (sortBy !== 'default' && (currentSection === 'characters' || currentSection === 'summons')) {
      filtered.sort((a, b) => Number(b[sortBy] || 0) - Number(a[sortBy] || 0));
    }
    $('wiki-result-count').textContent = `${filtered.length} 项`;
    if (filtered.length === 0) {
      $('wiki-content').innerHTML = '<div class="empty-state">没有符合筛选条件的条目</div>';
      return;
    }
    const html = filtered
      .slice(0, 240)
      .map((it) => {
        const rightTag = it.owned
          ? `<span class="tag tag-owned">${kind === 'equipment' ? `持有×${it.ownedCount}` : `Lv.${it.level}`}</span>`
          : '<span class="tag">未持有</span>';
        const attrTag = it.attrCode ? `<span class="tag tag-attr-${it.attrCode}">${it.attr}</span>` : '';
        const typeTag = it.statusTypeLabel ? `<span class="tag">${it.statusTypeLabel}</span>` : '';
        const weaponTag = it.weaponLabel ? `<span class="tag">${it.weaponLabel}</span>` : '';
        const awakeTag = it.isAwake ? '<span class="tag tag-ssr">专武</span>' : '';
        const isPicked = compareList.some((c) => c.kind === kind && c.id === it.id);
        const statSub = sortBy !== 'default' && it[sortBy] ? `${sortBy.toUpperCase()} ${fmt(it[sortBy])}` : (it.total ? `战力 ${fmt(it.total)}` : '');
        return `<div class="entry-card" data-owned="${it.owned}" data-kind="${kind}" data-id="${it.id}">
          ${thumbHtml(it.iconPath, it.attr || it.rarityLabel)}
          <div class="entry-info">
            <div class="entry-top">
              <div style="display:flex;gap:4px;align-items:center;min-width:0;flex-wrap:wrap;">
                <span class="tag ${it.rarity >= 4 ? 'tag-ssr' : ''}">${it.rarityLabel}</span>
                ${attrTag}
                ${typeTag}
                ${weaponTag}
                ${awakeTag}
              </div>
              ${rightTag}
            </div>
            <div class="entry-name" title="${it.name}">${trLocal(it.name)}</div>
            <div class="entry-meta">
              <span style="flex:1;">${statSub}</span>
              <button type="button" class="cmp-mini-btn" data-cmp-kind="${kind}" data-cmp-id="${it.id}" data-cmp-name="${it.name}" data-picked="${isPicked}">${isPicked ? '已选' : '+对比'}</button>
            </div>
          </div>
        </div>`;
      })
      .join('');
    $('wiki-content').innerHTML = `<div class="card-grid">${html}</div>`;
    for (const el of $('wiki-content').querySelectorAll('.entry-card')) {
      el.addEventListener('click', (e) => {
        if (e.target && e.target.closest('.cmp-mini-btn')) return;
        openDetail(el.dataset.kind, Number(el.dataset.id));
      });
    }
    for (const cbtn of $('wiki-content').querySelectorAll('.cmp-mini-btn')) {
      cbtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleCompareItem(cbtn.dataset.cmpKind, Number(cbtn.dataset.cmpId), cbtn.dataset.cmpName);
      });
    }
    observeLazyIcons($('wiki-content'));
    return;
  }

  if (currentSection === 'rings') {
    const filtered = (wikiData.ringEffects || []).filter((r) => {
      if (rarity > 0 && r.rank !== rarity) return false;
      if (ownedMode === 'owned' && r.ownedCount <= 0) return false;
      if (ownedMode === 'unowned' && r.ownedCount > 0) return false;
      if (kw && !matchKeyword(r.name, kw) && !r.groupLabel.includes(kw) && !r.unitLabel.includes(kw)) return false;
      return true;
    });
    $('wiki-result-count').textContent = `${filtered.length} 条`;
    const rows = filtered
      .slice(0, 300)
      .map(
        (r) => `<tr>
          <td><span class="tag ${r.rank >= 4 ? 'tag-ssr' : ''}">R${r.rank}</span></td>
          <td>${r.unitLabel} · ${r.groupLabel}</td>
          <td><strong>${trLocal(r.name)}</strong>${trLocal(r.name) !== r.name ? `<div style="font-size:11px;color:var(--ink-muted)">${r.name}</div>` : ''}</td>
          <td style="text-align:right;font-weight:650;">${r.ownedCount > 0 ? `×${r.ownedCount}` : '-'}</td>
        </tr>`
      )
      .join('');
    $('wiki-content').innerHTML = `<table class="data-table"><thead><tr><th>品质</th><th>适用/分类</th><th>词条效果</th><th style="text-align:right">背包库存</th></tr></thead><tbody>${rows}</tbody></table>`;
    return;
  }

  if (currentSection === 'items') {
    const filtered = (wikiData.items || []).filter((it) => {
      if (ownedMode === 'owned' && it.count <= 0) return false;
      if (ownedMode === 'unowned' && it.count > 0) return false;
      if (kw && !matchKeyword(it.name, kw) && !matchKeyword(it.description, kw)) return false;
      return true;
    });
    $('wiki-result-count').textContent = `${filtered.length} 件`;
    const rows = filtered
      .slice(0, 300)
      .map(
        (it) => `<tr>
          <td>
            <div class="item-cell-flex">
              ${thumbHtml(it.iconPath, '物', 'item-mini-thumb')}
              <div>
                <strong>${trLocal(it.name)}</strong>
                ${trLocal(it.name) !== it.name ? `<div style="font-size:11px;color:var(--ink-muted)">${it.name}</div>` : ''}
              </div>
            </div>
          </td>
          <td style="color:var(--ink-sub);">${trLocal(it.description) || '-'}</td>
          <td style="text-align:right;font-weight:650;white-space:nowrap;">${it.count > 0 ? fmt(it.count) : '0'}</td>
          <td style="text-align:right;white-space:nowrap;"><button type="button" class="btn-ghost" data-drop-type="${it.itemType}" data-drop-id="${it.id}" data-drop-name="${it.name}">查掉落</button></td>
        </tr>`
      )
      .join('');
    $('wiki-content').innerHTML = `<table class="data-table"><thead><tr><th>道具 / 素材</th><th>说明</th><th style="text-align:right">持有数</th><th style="text-align:right">获取途径</th></tr></thead><tbody>${rows}</tbody></table>`;
    for (const dbtn of $('wiki-content').querySelectorAll('button[data-drop-id]')) {
      dbtn.addEventListener('click', () => openItemDrops(Number(dbtn.dataset.dropType), Number(dbtn.dataset.dropId), dbtn.dataset.dropName));
    }
    observeLazyIcons($('wiki-content'));
  }
}

function renderEffectSearchSection() {
  const presets = ['降防', '回血', '护盾', '减伤', '驱散', '净化', '充能', '暴击', '全体', '异常', '增伤', '加速'];
  const listHtml = (() => {
    if (!effectSearchResults) {
      return '<div class="empty-state">点击上方预设标签或输入效果关键词（如 降防 / 回血 / 驱散 / 全体），秒搜全图鉴魂友、神器与武器</div>';
    }
    if (effectSearchResults.length === 0) {
      return `<div class="empty-state">未找到包含「${effectSearchQuery}」效果的单位</div>`;
    }
    return `<table class="data-table"><thead><tr><th>类型</th><th>名称</th><th>属性/稀有度</th><th>命中技能与效果</th><th>状态</th></tr></thead><tbody>${effectSearchResults
      .map(
        (r) => `<tr style="cursor:pointer;" data-kind="${r.kind}" data-id="${r.id}">
          <td><span class="tag">${r.kindLabel}</span></td>
          <td><strong>${trLocal(r.name)}</strong></td>
          <td><span class="tag ${r.rarity >= 4 ? 'tag-ssr' : ''}">${r.rarityLabel}</span> <span class="tag">${r.attr}</span></td>
          <td><div style="font-weight:600;">${trLocal(r.matchedSkill)}</div><div style="font-size:11px;color:var(--ink-sub);">${trLocal(r.matchedDesc)}</div></td>
          <td><span class="tag ${r.owned ? 'tag-owned' : ''}">${r.owned ? '已持有' : '未持有'}</span></td>
        </tr>`
      )
      .join('')}</tbody></table>`;
  })();

  $('wiki-content').innerHTML = `
    <div class="effect-search-bar">
      <input id="effect-search-input" type="search" value="${effectSearchQuery}" placeholder="输入中文或日文效果词（如：降防、回血、驱散、神絆ゲージ、全体）…">
      <button type="button" class="btn-primary" id="btn-effect-search">反查全图鉴</button>
    </div>
    <div class="preset-chips">
      ${presets.map((p) => `<button type="button" class="preset-chip" data-preset="${p}">${p}</button>`).join('')}
    </div>
    ${listHtml}
  `;

  const trigger = async (q) => {
    const query = String(q || '').trim();
    if (!query) return;
    effectSearchQuery = query;
    $('btn-effect-search').disabled = true;
    $('btn-effect-search').textContent = '检索中…';
    const res = await window.wikiApi.searchEffect(currentSlot, query);
    effectSearchResults = (res && res.results) || [];
    renderEffectSearchSection();
  };

  $('btn-effect-search').addEventListener('click', () => trigger($('effect-search-input').value));
  $('effect-search-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') trigger($('effect-search-input').value);
  });
  for (const chip of $('wiki-content').querySelectorAll('.preset-chip')) {
    chip.addEventListener('click', () => trigger(chip.dataset.preset));
  }
  for (const tr of $('wiki-content').querySelectorAll('tr[data-kind]')) {
    tr.addEventListener('click', () => openDetail(tr.dataset.kind, Number(tr.dataset.id)));
  }
}

function renderEventsSection() {
  if (!wikiData) {
    $('wiki-content').innerHTML = '<div class="empty-state">请先刷新数据</div>';
    return;
  }
  const evs = wikiData.activeEvents || [];
  const exs = wikiData.exchanges || [];
  const evHtml = evs.length
    ? evs
        .map(
          (ev) => `<div class="section-card">
            <h2>${trLocal(ev.name)} <span style="font-size:11px;font-weight:400;color:var(--ink-muted);margin-left:8px;">${ev.toDate ? `截止 ${ev.toDate}` : ''}</span></h2>
            ${
              ev.boostUnits && ev.boostUnits.length
                ? `<div style="display:flex;flex-wrap:wrap;gap:6px;">${ev.boostUnits
                    .map(
                      (u) => `<button type="button" class="preset-chip" data-kind="${u.kind}" data-id="${u.id}" style="${u.owned ? 'border-color:var(--ok);color:var(--ok);background:var(--ok-soft);' : ''}">${u.kind === 'summon' ? '神器' : '魂友'} · ${trLocal(u.name)}${u.owned ? ' ✓' : ''}</button>`
                    )
                    .join('')}</div>`
                : '<span style="font-size:12px;color:var(--ink-muted);">该活动无特定倍率加成角色</span>'
            }
          </div>`
        )
        .join('')
    : '<div class="section-card"><div class="empty-state">当前没有开放中的限时活动</div></div>';

  const exHtml = exs.length
    ? exs
        .map(
          (ex) => `<div class="section-card">
            <h2>交换所：${trLocal(ex.name)}</h2>
            <table class="data-table">
              <thead><tr><th>可兑换道具</th><th>消耗</th><th style="text-align:right">剩余可换</th></tr></thead>
              <tbody>${ex.items
                .map(
                  (it) => `<tr style="${it.highValue ? 'background:var(--gold-soft);' : ''}">
                    <td><strong>${trLocal(it.name)}</strong>${it.highlightTag ? ` <span class="tag tag-ssr" style="margin-left:5px;">${it.highlightTag}</span>` : ''}</td>
                    <td style="color:var(--ink-sub);">${trLocal(it.costName) || '货币'} ×${fmt(it.costCount)}（持有 ${fmt(it.ownedCost)}）</td>
                    <td style="text-align:right;font-weight:650;">${it.remain < 0 ? '不限' : `余 ${it.remain}/${it.limit}`}</td>
                  </tr>`
                )
                .join('')}</tbody>
            </table>
          </div>`
        )
        .join('')
    : '';

  $('wiki-content').innerHTML = evHtml + exHtml;
  for (const btn of $('wiki-content').querySelectorAll('button[data-kind]')) {
    btn.addEventListener('click', () => openDetail(btn.dataset.kind, Number(btn.dataset.id)));
  }
}

function renderPiecesSection() {
  if (!wikiData) {
    $('wiki-content').innerHTML = '<div class="empty-state">请先刷新数据</div>';
    return;
  }
  const readyList = wikiData.breakthroughReady || [];
  const kw = ($('wiki-search').value || '').trim();
  const filtered = (wikiData.pieces || []).filter((p) => {
    if (kw && !matchKeyword(p.name, kw) && !p.kindLabel.includes(kw)) return false;
    return true;
  });
  $('wiki-result-count').textContent = `${filtered.length} 种（可突破 ${readyList.length}）`;

  const btCardHtml = readyList.length
    ? `<div class="section-card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;">
          <div>
            <h2 style="margin:0;">专属碎片可突破清单（${readyList.length} 位）</h2>
            <div style="font-size:11.5px;color:var(--ink-muted);margin-top:2px;">仅消耗对应单位专属碎片与金币，绝不动用通用突破石与神绊石</div>
          </div>
          <button type="button" class="btn-primary" id="btn-bt-all">一键全部用专属碎片突破</button>
        </div>
        <div class="card-grid">${readyList
          .map(
            (u) => `<div class="entry-card" data-kind="${u.kind}" data-id="${u.id}">
              ${thumbHtml(u.iconPath, u.attr)}
              <div class="entry-info">
                <div class="entry-top">
                  <div style="display:flex;gap:4px;align-items:center;">
                    <span class="tag ${u.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${u.rarityLabel || u.kindLabel}</span>
                    <span class="tag tag-attr-${u.attrCode}">${u.attr}</span>
                  </div>
                  <span class="tag tag-owned">突${u.curEx} → 突${u.curEx + 1}</span>
                </div>
                <div class="entry-name" title="${u.name}">${trLocal(u.name)}</div>
                <div class="entry-meta">
                  <span>碎片 ${u.ownedPieces}/${u.needPieces}</span>
                  <button type="button" class="cmp-mini-btn" data-bt-one="${u.kind}:${u.id}">突破</button>
                </div>
              </div>
            </div>`
          )
          .join('')}</div>
      </div>`
    : `<div class="section-card"><div style="font-size:12.5px;color:var(--ink-muted);">当前没有专属碎片已攒够的待突破魂友或神器。</div></div>`;

  const html = filtered
    .slice(0, 240)
    .map(
      (p) => `<div class="entry-card" data-kind="${p.kind}" data-id="${p.id}">
        ${thumbHtml(p.iconPath, '碎')}
        <div class="entry-info">
          <div class="entry-top">
            <span class="tag">${p.kindLabel}</span>
            <span class="tag ${p.ownedUnit ? 'tag-owned' : ''}">${p.ownedUnit ? '已持有本体' : '未持有本体'}</span>
          </div>
          <div class="entry-name" title="${p.name}">${trLocal(p.name)}</div>
          <div class="entry-meta"><span>碎片库存：<strong>×${fmt(p.count)}</strong></span></div>
        </div>
      </div>`
    )
    .join('');
  $('wiki-content').innerHTML = `${btCardHtml}<div class="card-grid">${html || '<div class="empty-state">仓库暂无匹配的碎片</div>'}</div>`;

  for (const el of $('wiki-content').querySelectorAll('.entry-card')) {
    if (['character', 'summon', 'equipment'].includes(el.dataset.kind)) {
      el.addEventListener('click', (e) => {
        if (e.target.closest('[data-bt-one]')) return;
        openDetail(el.dataset.kind, Number(el.dataset.id));
      });
    }
  }
  for (const btn of $('wiki-content').querySelectorAll('[data-bt-one]')) {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const [k, i] = btn.dataset.btOne.split(':');
      btn.disabled = true;
      btn.textContent = '突破中…';
      const r = await window.wikiApi.breakthroughUnit(currentSlot, k, Number(i));
      if (r && r.ok && r.status === 'done') {
        btn.textContent = '已突破 ✓';
        detailCache.clear();
        setTimeout(() => loadWikiData(currentSlot), 450);
      } else {
        btn.textContent = (r && (r.summary || r.error)) || '失败';
        btn.disabled = false;
      }
    });
  }
  const btAllBtn = $('btn-bt-all');
  if (btAllBtn) {
    btAllBtn.addEventListener('click', async () => {
      btAllBtn.disabled = true;
      btAllBtn.textContent = `正在依次突破 (${readyList.length})…`;
      const r = await window.wikiApi.breakthroughAll(
        currentSlot,
        readyList.map((u) => ({ kind: u.kind, id: u.id }))
      );
      btAllBtn.textContent = r && r.ok ? `已完成 ${r.doneCount} 位突破 ✓` : '突破失败';
      detailCache.clear();
      setTimeout(() => loadWikiData(currentSlot), 600);
    });
  }
  observeLazyIcons($('wiki-content'));
}

async function openItemDrops(itemType, itemId, itemName) {
  $('detail-backdrop').hidden = false;
  $('wiki-detail').hidden = false;
  $('detail-name').textContent = trLocal(itemName);
  $('detail-tags').innerHTML = '<span class="tag">掉落反查</span>';
  $('detail-avatar').hidden = true;
  $('detail-avatar-fallback').hidden = false;
  $('detail-avatar-fallback').textContent = '落';
  $('detail-body').innerHTML = '<div class="empty-state">正在全图鉴检索掉落关卡与 RAID…</div>';
  currentDetail = null;

  const res = await window.wikiApi.findDrops(currentSlot, itemType, itemId);
  const sources = (res && res.sources) || [];
  if (sources.length === 0) {
    $('detail-body').innerHTML = '<div class="empty-state">暂未在主线/日常/常驻与活动 RAID 中检索到该道具的直接掉落（可能来自商店/交换所/活动任务或抽箱）。</div>';
    return;
  }
  $('detail-body').innerHTML = `<table class="data-table"><thead><tr><th>分类</th><th>关卡 / RAID 名称</th><th>说明</th></tr></thead><tbody>${sources
    .map((s) => `<tr><td><span class="tag">${s.category}</span></td><td><strong>${trLocal(s.stageName)}</strong></td><td style="color:var(--ink-sub);">${s.detail}</td></tr>`)
    .join('')}</tbody></table>`;
}

function toggleCompareItem(kind, id, name) {
  const idx = compareList.findIndex((x) => x.kind === kind && x.id === id);
  if (idx >= 0) {
    compareList.splice(idx, 1);
  } else {
    if (compareList.length >= 3) compareList.shift();
    compareList.push({ kind, id, name });
  }
  renderCompareDock();
  renderCurrentSection();
}

function renderCompareDock() {
  const dock = $('compare-dock');
  if (!dock) return;
  if (compareList.length === 0) {
    dock.hidden = true;
    return;
  }
  dock.hidden = false;
  $('compare-dock-items').innerHTML = compareList
    .map((c) => `<span class="compare-chip">${trLocal(c.name)} <button type="button" class="cmp-mini-btn" data-rm="${c.kind}:${c.id}">✕</button></span>`)
    .join('');
  for (const rm of $('compare-dock-items').querySelectorAll('[data-rm]')) {
    rm.addEventListener('click', () => {
      const [k, i] = rm.dataset.rm.split(':');
      toggleCompareItem(k, Number(i), '');
    });
  }
}

async function openCompareModal() {
  if (compareList.length === 0) return;
  $('compare-modal').hidden = false;
  $('compare-modal-body').innerHTML = '<div class="empty-state">正在加载对比单位的完整面板与技能…</div>';
  const details = [];
  for (const item of compareList) {
    const res = await window.wikiApi.getDetail(currentSlot, item.kind, item.id);
    if (res && res.ok && res.detail) details.push(res.detail);
  }
  if (details.length === 0) {
    $('compare-modal-body').innerHTML = '<div class="empty-state">加载失败，请重试</div>';
    return;
  }
  const statKeys = ['total', 'hp', 'atk', 'matk', 'def', 'mdef', 'spd', 'mind'];
  const maxByKey = {};
  for (const k of statKeys) {
    maxByKey[k] = Math.max(...details.map((d) => (d.stats ? Number(d.stats[k] || 0) : 0)));
  }
  $('compare-modal-body').innerHTML = `<div class="compare-cols">${details
    .map((d) => {
      const s = d.stats || {};
      const cell = (label, key) => {
        const val = Number(s[key] || 0);
        const best = details.length > 1 && val > 0 && val === maxByKey[key];
        return `<div class="stat-cell">${label}<strong class="${best ? 'stat-best' : ''}">${fmt(val)}</strong></div>`;
      };
      return `<div class="compare-col">
        <div><strong>${trLocal(d.name)}</strong><div style="font-size:11px;color:var(--ink-muted);margin-top:2px;">${[d.rarityLabel, d.attr, d.statusTypeLabel, d.weaponLabel].filter(Boolean).join(' · ')}</div></div>
        ${d.stats ? `<div class="stat-table">${cell('战力', 'total')}${cell('HP', 'hp')}${cell('物攻', 'atk')}${cell('魔攻', 'matk')}${cell('物防', 'def')}${cell('魔防', 'mdef')}${cell('速度', 'spd')}${cell('回复', 'mind')}</div>` : ''}
        ${(d.skills || []).map((sk) => `<div class="skill-box"><div class="skill-box-head"><span class="tag">${sk.kind}</span><span>${trLocal(sk.name)}</span></div><p>${trLocal(sk.description)}</p></div>`).join('')}
      </div>`;
    })
    .join('')}</div>`;
}

function renderGuideSection() {
  const glossary = [
    ['オルトー', '欧特', '魂绊导精灵'],
    ['タストロ', '塔斯特洛', '官方固定译名'],
    ['グロースレクトロ', '格洛斯雷特洛', '简称格洛斯校长'],
    ['ボンショウ', '梵钟', '赤瞳恋人 梵钟'],
    ['マゲイロ', '马盖洛', '真心致圣夜 马盖洛'],
    ['エルベア / ノーチェ / アイギス', '艾尔贝 / 诺切 / 埃癸斯', '官方译名'],
    ['アルケー / カラハ / ゴットフリート', '阿尔基 / 卡拉赫 / 戈特弗里德', '官方译名'],
    ['エクスカリバー / カリバーン', '王者之剑 / 湖中剑', '神器官译'],
    ['セルドア / ガブ', '西奥多 / 葛卜', '官方译名'],
    ['ヴェストリア / テサロニア / クサン', '维斯托利亚 / 堤沙罗尼亚 / 库桑', '世界观地名'],
    ['スティリア / キンシュー / ラピマニア / イルヴァルド', '斯蒂利亚 / 畿州 / 拉皮玛尼亚 / 伊尔瓦尔德', '四大地区/魔法学校'],
  ];
  $('wiki-content').innerHTML = `
    <div class="section-card">
      <h2>六属性克制速查</h2>
      <div style="font-size:13px;line-height:1.9;color:var(--ink);">
        <div><strong>四元素循环：</strong> 火 → 克制 风 → 克制 土（日服原 THUNDER 图标） → 克制 水 → 克制 火</div>
        <div><strong>光暗互克：</strong> 光 ↔ 暗（互相克制，对彼此造成更高伤害）</div>
        <div style="color:var(--ink-sub);font-size:12px;">助手的「智能属性克制挑队」与「一键六属性队」均严格遵循此克制关系自动选队。</div>
      </div>
    </div>
    <div class="section-card">
      <h2>《神绊的导师》官译专有名词对照表</h2>
      <table class="data-table">
        <thead><tr><th>日文原名</th><th>简体中文官译</th><th>备注</th></tr></thead>
        <tbody>${glossary.map(([jp, zh, note]) => `<tr><td>${jp}</td><td><strong>${zh}</strong></td><td>${note}</td></tr>`).join('')}</tbody>
      </table>
    </div>
  `;
}

function renderCurrentSection() {
  const showToolbar = !['account', 'effectSearch', 'events'].includes(currentSection);
  $('wiki-toolbar').hidden = !showToolbar;
  $('wiki-filter-attr').hidden = ['rings', 'items', 'pieces'].includes(currentSection);
  if ($('wiki-filter-status-type')) $('wiki-filter-status-type').hidden = currentSection !== 'characters';
  $('wiki-filter-rarity').hidden = ['items', 'pieces'].includes(currentSection);
  $('wiki-filter-owned').hidden = currentSection === 'pieces';
  if ($('wiki-sort-by')) $('wiki-sort-by').hidden = !['characters', 'summons'].includes(currentSection);

  if (currentSection === 'account') renderAccountSection();
  else if (currentSection === 'effectSearch') renderEffectSearchSection();
  else if (currentSection === 'events') renderEventsSection();
  else if (currentSection === 'pieces') renderPiecesSection();
  else renderListSection();
}

function collectCurrentPageTexts() {
  if (!wikiData) return [];
  const texts = [];
  const push = (t) => {
    const s = String(t || '').trim();
    if (s && trLocal(s) === s && /[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(s)) {
      texts.push(s);
    }
  };
  if (currentSection === 'account') {
    for (const u of (wikiData.account && wikiData.account.ssrTodoChars) || []) push(u.name);
    for (const u of (wikiData.account && wikiData.account.ssrTodoSummons) || []) push(u.name);
  } else if (currentSection === 'characters' || currentSection === 'summons' || currentSection === 'equipments') {
    for (const el of $('wiki-content').querySelectorAll('.entry-name[title]')) {
      push(el.getAttribute('title'));
    }
  } else if (currentSection === 'rings') {
    const kw = ($('wiki-search').value || '').trim();
    const rarity = Number($('wiki-filter-rarity').value || 0);
    const ownedMode = $('wiki-filter-owned').value || 'all';
    for (const r of (wikiData.ringEffects || []).filter((x) => {
      if (rarity > 0 && x.rank !== rarity) return false;
      if (ownedMode === 'owned' && x.ownedCount <= 0) return false;
      if (ownedMode === 'unowned' && x.ownedCount > 0) return false;
      if (kw && !matchKeyword(x.name, kw) && !x.groupLabel.includes(kw) && !x.unitLabel.includes(kw)) return false;
      return true;
    }).slice(0, 60)) {
      push(r.name);
    }
  } else if (currentSection === 'items') {
    const kw = ($('wiki-search').value || '').trim();
    const ownedMode = $('wiki-filter-owned').value || 'all';
    for (const it of (wikiData.items || []).filter((x) => {
      if (ownedMode === 'owned' && x.count <= 0) return false;
      if (ownedMode === 'unowned' && x.count > 0) return false;
      if (kw && !matchKeyword(x.name, kw) && !matchKeyword(x.description, kw)) return false;
      return true;
    }).slice(0, 40)) {
      push(it.name);
      push(it.description);
    }
  }
  return [...new Set(texts)];
}

async function translateCurrentPage() {
  const btn = $('btn-wiki-translate-page');
  const candidates = collectCurrentPageTexts();
  if (candidates.length === 0) {
    const prev = btn.textContent;
    btn.textContent = '当前页已全部译完';
    setTimeout(() => { btn.textContent = prev; }, 1600);
    return;
  }
  btn.disabled = true;
  const total = Math.min(candidates.length, 180);
  let processed = 0;
  let actuallyTranslated = 0;
  let lastError = '';
  try {
    for (let i = 0; i < total; i += 24) {
      const chunk = candidates.slice(i, i + 24);
      btn.textContent = `翻译中 (${processed}/${total})…`;
      const res = await window.wikiApi.translateTexts(chunk);
      if (res && res.map) {
        Object.assign(meta.cache, res.map);
        actuallyTranslated += Number(res.newlyTranslated || 0);
      }
      if (res && res.ok === false && res.error) {
        lastError = res.error;
        if (res.error.includes('仅离线')) break;
      }
      processed += chunk.length;
      renderCurrentSection();
      if (currentDetail && !$('wiki-detail').hidden) {
        renderDetailPanel(currentDetail);
      }
    }
    if (actuallyTranslated > 0) {
      btn.textContent = `已译 ${actuallyTranslated} 条 ✓`;
    } else if (lastError) {
      btn.textContent = lastError.length > 14 ? '翻译失败，请查代理' : lastError;
      btn.title = lastError;
    } else {
      btn.textContent = '当前页已全部译完';
    }
    setTimeout(() => { btn.textContent = '一键翻译当前页'; }, 2400);
  } catch {
    btn.textContent = '翻译失败，请检查代理';
    setTimeout(() => { btn.textContent = '一键翻译当前页'; }, 2200);
  } finally {
    btn.disabled = false;
  }
}

function closeDetail() {
  $('wiki-detail').hidden = true;
  $('detail-backdrop').hidden = true;
}

const detailCache = new Map();

async function openDetail(kind, id) {
  const cacheKey = `${currentSlot}:${kind}:${id}`;
  $('detail-backdrop').hidden = false;
  $('wiki-detail').hidden = false;

  if (detailCache.has(cacheKey)) {
    currentDetail = detailCache.get(cacheKey);
    try {
      renderDetailPanel(currentDetail);
    } catch (err) {
      $('detail-body').innerHTML = `<div class="empty-state">渲染详情出错：${err.message || err}</div>`;
    }
    return;
  }

  $('detail-name').textContent = '加载详情中…';
  $('detail-tags').innerHTML = '';
  $('detail-avatar').hidden = true;
  $('detail-avatar-fallback').hidden = false;
  $('detail-avatar-fallback').textContent = '…';
  $('detail-body').innerHTML = '<div class="empty-state">正在读取完整技能与面板…</div>';

  const res = await window.wikiApi.getDetail(currentSlot, kind, id);
  if (!res || !res.ok) {
    $('detail-name').textContent = '读取失败';
    $('detail-body').innerHTML = `<div class="empty-state">${(res && res.error) || '请刷新后重试'}</div>`;
    return;
  }
  detailCache.set(cacheKey, res.detail);
  currentDetail = res.detail;
  try {
    renderDetailPanel(currentDetail);
  } catch (err) {
    $('detail-body').innerHTML = `<div class="empty-state">渲染详情出错：${err.message || err}</div>`;
  }
}

function renderDetailPanel(d) {
  $('detail-name').textContent = trLocal(d.name);
  const ATTR_NAME_TO_CODE = { '火': 1, '水': 2, '风': 3, '土': 4, '光': 5, '暗': 6 };
  const attrCode = ATTR_NAME_TO_CODE[d.attr] || 0;
  const tagParts = [];
  if (d.rarityLabel) tagParts.push(`<span class="tag ${d.rarityLabel === 'SSR' ? 'tag-ssr' : ''}">${d.rarityLabel}</span>`);
  if (d.attr) tagParts.push(`<span class="tag ${attrCode ? `tag-attr-${attrCode}` : ''}">${d.attr}属性</span>`);
  if (d.statusTypeLabel) tagParts.push(`<span class="tag">${d.statusTypeLabel}</span>`);
  if (d.weaponLabel) tagParts.push(`<span class="tag">${d.weaponLabel}</span>`);
  if (d.raceLabel) tagParts.push(`<span class="tag">${d.raceLabel}</span>`);
  tagParts.push(`<span class="tag ${d.owned ? 'tag-owned' : ''}">${d.owned ? '已持有' : '未持有'}</span>`);
  if (d.voiceActor) tagParts.push(`<span class="tag">CV：${d.voiceActor}</span>`);
  if (d.illustrator) tagParts.push(`<span class="tag">画师：${d.illustrator}</span>`);
  $('detail-tags').innerHTML = tagParts.join('');

  const avatarWrap = $('detail-avatar-wrap');
  const avatarImg = $('detail-avatar');
  const avatarFb = $('detail-avatar-fallback');
  avatarFb.textContent = d.attr || d.rarityLabel || '图';
  avatarImg.hidden = true;
  avatarFb.hidden = false;
  const fullUrl = buildIconUrl(d.iconPath);
  if (fullUrl && avatarWrap) {
    avatarWrap.dataset.iconUrl = fullUrl;
    avatarWrap.dataset.loaded = '0';
    void hydrateIconContainer(avatarWrap).then(() => {
      if (!avatarImg.hidden) avatarFb.hidden = true;
    });
  }

  const blocks = [];
  if (d.stats) {
    const s = d.stats;
    blocks.push(`
      <div>
        <div style="font-size:11.5px;color:var(--ink-muted);margin-bottom:6px;">${s.isOwnedStats ? `当前持有面板 (Lv.${s.level})` : `满级参考面板 (Lv.${s.level})`}</div>
        <div class="stat-table">
          <div class="stat-cell">战力<strong>${fmt(s.total)}</strong></div>
          <div class="stat-cell">HP<strong>${fmt(s.hp)}</strong></div>
          <div class="stat-cell">物攻<strong>${fmt(s.atk)}</strong></div>
          <div class="stat-cell">魔攻<strong>${fmt(s.matk)}</strong></div>
          <div class="stat-cell">物防<strong>${fmt(s.def)}</strong></div>
          <div class="stat-cell">魔防<strong>${fmt(s.mdef)}</strong></div>
          <div class="stat-cell">速度<strong>${fmt(s.spd)}</strong></div>
          <div class="stat-cell">回复<strong>${fmt(s.mind)}</strong></div>
        </div>
      </div>
    `);
  }
  if (d.description) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head">道具 / 武器说明</div><p>${trLocal(d.description)}</p></div>`);
  }
  for (const sk of d.skills || []) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">${sk.kind}</span><span>${trLocal(sk.name)}</span></div><p>${trLocal(sk.description) || '（无详细文本）'}</p></div>`);
  }
  for (const pf of d.profiles || []) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">${pf.title}</span></div><p>${trLocal(pf.text)}</p></div>`);
  }
  if (Array.isArray(d.growthGaps) && d.growthGaps.length > 0) {
    blocks.push(`<div class="skill-box"><div class="skill-box-head"><span class="tag">突破素材缺口</span></div>${d.growthGaps
      .map((g) => {
        const lack = Math.max(0, g.need - g.owned);
        const status = g.need === 0 ? `<span class="gap-ok">已满破 (余 ${g.owned})</span>` : lack === 0 ? `<span class="gap-ok">已足够 (${g.owned}/${g.need})</span>` : `<span class="gap-miss">缺 ${lack} (${g.owned}/${g.need})</span>`;
        return `<div class="gap-row"><span>${g.label}</span>${status}</div>`;
      })
      .join('')}</div>`);
  }
  $('detail-body').innerHTML = blocks.join('') || '<div class="empty-state">暂无更多详情数据</div>';
}

async function translateCurrentDetail() {
  if (!currentDetail) return;
  const btn = $('btn-detail-translate');
  btn.disabled = true;
  btn.textContent = '翻译中…';
  try {
    const texts = [currentDetail.name, currentDetail.description];
    for (const sk of currentDetail.skills || []) {
      texts.push(sk.name, sk.description);
    }
    for (const pf of currentDetail.profiles || []) {
      texts.push(pf.text);
    }
    const res = await window.wikiApi.translateTexts(texts.filter(Boolean));
    if (res && res.map) {
      Object.assign(meta.cache, res.map);
      renderDetailPanel(currentDetail);
    }
    if (res && res.ok === false && res.error) {
      btn.textContent = res.error.includes('仅离线') ? '当前为离线模式' : '翻译失败';
      btn.title = res.error;
      setTimeout(() => { btn.textContent = '译成中文'; }, 2400);
    } else {
      const n = Number(res && res.newlyTranslated) || 0;
      btn.textContent = n > 0 ? `已译 ${n} 条 ✓` : '已译完 ✓';
      setTimeout(() => { btn.textContent = '译成中文'; }, 1800);
    }
  } catch {
    btn.textContent = '翻译失败';
    setTimeout(() => { btn.textContent = '译成中文'; }, 2200);
  } finally {
    btn.disabled = false;
  }
}

for (const btn of document.querySelectorAll('.nav-item[data-section]')) {
  btn.addEventListener('click', () => {
    currentSection = btn.dataset.section;
    for (const b of document.querySelectorAll('.nav-item[data-section]')) {
      b.dataset.active = String(b === btn);
    }
    closeDetail();
    renderCurrentSection();
  });
}

for (const btn of document.querySelectorAll('#wiki-slot-pills .pill-btn')) {
  btn.addEventListener('click', () => {
    closeDetail();
    loadWikiData(Number(btn.dataset.slot));
  });
}

$('btn-wiki-refresh').addEventListener('click', () => {
  detailCache.clear();
  loadWikiData(currentSlot);
});
$('btn-wiki-translate-page').addEventListener('click', translateCurrentPage);
$('wiki-search').addEventListener('input', renderCurrentSection);
$('wiki-filter-attr').addEventListener('change', renderCurrentSection);
if ($('wiki-filter-status-type')) $('wiki-filter-status-type').addEventListener('change', renderCurrentSection);
$('wiki-filter-rarity').addEventListener('change', renderCurrentSection);
$('wiki-filter-owned').addEventListener('change', renderCurrentSection);
if ($('wiki-sort-by')) $('wiki-sort-by').addEventListener('change', renderCurrentSection);
$('btn-compare-clear').addEventListener('click', () => {
  compareList = [];
  renderCompareDock();
  renderCurrentSection();
});
$('btn-compare-open').addEventListener('click', openCompareModal);
$('btn-compare-close').addEventListener('click', () => { $('compare-modal').hidden = true; });
$('compare-modal').addEventListener('click', (e) => {
  if (e.target === $('compare-modal')) $('compare-modal').hidden = true;
});
$('btn-detail-close').addEventListener('click', closeDetail);
$('detail-backdrop').addEventListener('click', closeDetail);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeDetail();
});
$('btn-detail-translate').addEventListener('click', translateCurrentDetail);

window.wikiApi.getMeta().then((m) => {
  meta = m || meta;
  document.documentElement.dataset.theme = meta.theme === 'dark' ? 'dark' : 'light';
  currentSlot = meta.activeSlot || 1;
  const hasSlot2 = Boolean(meta.slot2Active);
  const hasSlot3 = Boolean(meta.slot3Active);
  $('wiki-slot-pills').hidden = !(hasSlot2 || hasSlot3);
  const btn2 = document.querySelector('#wiki-slot-pills .pill-btn[data-slot="2"]');
  const btn3 = document.querySelector('#wiki-slot-pills .pill-btn[data-slot="3"]');
  if (btn2) btn2.hidden = !hasSlot2;
  if (btn3) btn3.hidden = !hasSlot3;
  loadWikiData(currentSlot);
});
