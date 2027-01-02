'use strict';

/**
 * 神绊双服助手 — 配队与排轴模拟引擎 v3
 *
 * 定位：
 * - 核心服务于玩家手动配队、自由换装、多草稿（只读原队 / 草稿A / 草稿B）同目标对比、逐回合排轴与调速预览；
 * - 一键参考配队退居新手辅助入口，统一标注「仅供参考」，不使用“推荐最优/世代偏老”等未经实测的主观结论。
 *
 * 核心计算规则：
 * 1. 精准双语+缩写技能解析（日文/繁中/简中/ATK/MATK/DEF/MDEF，防 MATK 误命中 ATK、防 MDEF 误判易伤）；
 * 2. 多段伤害与单段上限：明确按 hits × min(perHitRaw, perHitCap) 结算，未触顶时破限收益为 0；
 * 3. 神绊专属增伤与通用增伤隔离；纯增益技绝不编造攻击倍率；
 * 4. 主动武器技 vs 被动武器彻底分离：未释放的主动武器绝不提前并入整队倍率；
 * 5. 输出流派独立（武器流 / 神绊流 / 混合流 / 自动对比）；
 * 6. 魂友严格纯色纯物魔可选，副神器默认支持跨属性高面板/破限对比（同时保留严格同色开关）；
 * 7. 活动全队战斗增伤与掉落加成彻底隔离（掉落绝不换算成伤害）；
 * 8. 换队收益（同当前练度对比原队）与培养潜力（同一新队满练 vs 当前练度）完全分开。
 */

const ATTR_NAMES = { 1: '火', 2: '水', 3: '风', 4: '土', 5: '光', 6: '暗' };

const SCENE_CONFIGS = {
  raid: {
    key: 'raid',
    label: 'RAID 自发 / 长轴',
    defaultTurns: 5,
    weights: { singleDps: 1.35, aoeDps: 0.3, buff: 1.25, debuff: 1.35, sustain: 0.35, speed: 0.4, charge: 0.95, eventBoost: 0.0 },
    requireDebuff: true,
    requireSustain: false,
  },
  raid_rescue: {
    key: 'raid_rescue',
    label: 'RAID 救援 / 短轴 (1~3T)',
    defaultTurns: 2,
    weights: { singleDps: 1.45, aoeDps: 0.35, buff: 1.15, debuff: 1.3, sustain: 0.0, speed: 0.9, charge: 1.45, eventBoost: 0.0 },
    requireDebuff: true,
    requireSustain: false,
  },
  farm: {
    key: 'farm',
    label: '日常速刷 / 周回',
    defaultTurns: 2,
    weights: { singleDps: 0.45, aoeDps: 1.55, buff: 0.85, debuff: 0.65, sustain: 0.0, speed: 1.15, charge: 1.25, eventBoost: 0.0 },
    requireDebuff: false,
    requireSustain: false,
  },
  endurance: {
    key: 'endurance',
    label: '高难挑战 / 续航',
    defaultTurns: 8,
    weights: { singleDps: 1.0, aoeDps: 0.55, buff: 1.05, debuff: 1.1, sustain: 1.5, speed: 0.5, charge: 0.85, eventBoost: 0.0 },
    requireDebuff: true,
    requireSustain: true,
  },
  event: {
    key: 'event',
    label: '活动关卡 / 刷箱',
    defaultTurns: 3,
    weights: { singleDps: 0.85, aoeDps: 1.0, buff: 0.8, debuff: 0.75, sustain: 0.3, speed: 0.6, charge: 0.7, eventBoost: 2.0 },
    requireDebuff: false,
    requireSustain: false,
  },
};

const BUILD_STYLES = {
  hybrid: { key: 'hybrid', label: '混合流（自动统筹武器与神绊）' },
  weapon: { key: 'weapon', label: '武器流（优先武器技/得意连击/能力上限）' },
  burst: { key: 'burst', label: '神绊流（优先充能/神绊爆发/神绊增伤）' },
};

const LIMITED_TIER_BONUS = {
  fes: 0.14,
  anniversary: 0.14,
  seasonal: 0.10,
  limited: 0.08,
  permanent: 0.0,
  event: -0.05,
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function extractPercentNear(text, regex, fallback = 20, maxVal = 150) {
  const m = text.match(regex);
  if (!m) return fallback;
  for (let i = 1; i < m.length; i++) {
    if (m[i] !== undefined && m[i] !== '') {
      const val = Number(m[i]);
      if (Number.isFinite(val) && val > 0 && val <= maxVal) return val;
    }
  }
  return fallback;
}

/**
 * 解析单条技能/武器文本为结构化动作与效果描述。
 * 严格区分：
 * - 是否真的造成攻击伤害（纯 Buff 技能 isDamage = false，绝不编造 120% 伤害倍率）；
 * - 单段倍率 perHitPct 与命中段数 hitCount（MATK 180% × 3次 -> perHitPct=180, hitCount=3）；
 * - 缩写精准隔离：MATK 绝不命中 ATK，MDEF 绝不命中 DEF 或易伤；
 * - 神绊专属增伤（teamBurstDmgUp / selfBurstDmgUp）绝不混入通用增伤；
 * - 武器主动技 vs 武器被动彻底分离。
 */
function parseSingleSkill(sk) {
  const kind = String((sk && sk.kind) || '');
  const name = String((sk && sk.name) || '');
  const desc = String((sk && sk.description) || '');
  const text = `${name} ${desc}`.trim();

  const ctMatch = name.match(/CT\s*[:：]?\s*(\d+)/i) || desc.match(/CT\s*[:：]?\s*(\d+)/i);
  const ct = num(sk && sk.ct) || (ctMatch ? Number(ctMatch[1]) : 0);

  const isWeaponActive = /武器主动|武器主動/i.test(kind) || (/武器技能/i.test(kind) && (ct > 0 || /敵単体|敵全体|敌单体|敌全体|ダメージを与え|造成.{0,6}伤害|ターン|回合/.test(desc)));
  const isWeaponPassive = /武器被动|武器被動/i.test(kind) || (/武器技能/i.test(kind) && !isWeaponActive);
  const isNormal = /普通攻击|普通攻擊|通常攻撃/i.test(kind);
  const isBurst = /神绊|神絆|必杀|必殺|バースト|ブレイブ|burst/i.test(kind);
  const isField = /场地|場地|フィールド/i.test(kind);
  const isPassive = !isWeaponActive && (
    isWeaponPassive ||
    /被动|被動|パッシブ|passive/i.test(kind) ||
    isField ||
    (/バトル開始時|戦闘開始時|开场|開場|開戰時|开战时|常時|常驻|装備時|装备时/.test(desc) && ct <= 0)
  );
  const isActiveCmd = !isPassive && !isNormal;

  const res = {
    kind,
    name,
    description: desc,
    ct,
    isPassive,
    isNormal,
    isBurst,
    isField,
    isWeaponActive,
    isWeaponPassive,
    isActiveCmd,

    // 攻击与多段
    isDamage: false,
    isAoeEnemy: false,
    isSingleEnemy: false,
    perHitPct: 0,
    hitCount: 1,
    totalDmgPct: 0,
    chase: 0,
    ignoreDef: 0,
    dmgCapUp: 0,
    weaponDmgCapUp: 0,
    burstDmgCapUp: 0,

    // 物理 / 魔法信号
    physSignals: 0,
    magSignals: 0,

    // 团队/自身增益
    isTeamTarget: false,
    teamAtkUp: 0,
    teamMatkUp: 0,
    teamElemDmgUp: 0,
    teamAllDmgUp: 0,
    teamBurstDmgUp: 0,
    teamWeaponDmgUp: 0,
    teamCritRateUp: 0,
    teamCritDmgUp: 0,
    teamSpdUp: 0,
    selfAtkUp: 0,
    selfMatkUp: 0,
    selfDmgUp: 0,
    selfBurstDmgUp: 0,
    selfWeaponDmgUp: 0,

    // 破防 / 易伤
    defDown: 0,
    mdefDown: 0,
    elemResDown: 0,
    vulnUp: 0,

    // 充能 / 再动 / 生存
    charge: 0,
    selfCharge: 0,
    partyCharge: 0,
    openingCharge: 0,
    extraAction: 0,
    heal: 0,
    aoeHeal: 0,
    shield: 0,
    cleanse: 0,
    revive: 0,
    duration: 3,
  };

  if (!text) return res;

  // 持续回合提取
  const durMatch = desc.match(/(\d+)\s*(?:ターン|回合)/);
  if (durMatch && Number(durMatch[1]) > 0) res.duration = Number(durMatch[1]);

  // 精准物/魔信号（防 MATK 命中 ATK，防 MDEF 命中 DEF）
  const hasPhysWord = /物理(?:ダメージ|傷害|伤害|攻撃|攻擊|防御|防禦)|物攻|物防|(?<![A-Z])ATK(?![A-Z])|(?<![A-Z])DEF(?![A-Z])/.test(text);
  const hasMagWord = /魔法(?:ダメージ|傷害|伤害|攻撃|攻擊|防御|防禦)|魔攻|魔防|(?<![A-Z])MATK(?![A-Z])|(?<![A-Z])MDEF(?![A-Z])/.test(text);
  if (hasPhysWord) res.physSignals += isBurst ? 2 : 1;
  if (hasMagWord) res.magSignals += isBurst ? 2 : 1;

  res.isTeamTarget = /味方全体|味方全體|我方全体|我方全體|全队|全隊|自身を除く味方|味方全員|全体の味方|属性の味方|屬性的我方|己方全体|己方全體/i.test(text);
  res.isAoeEnemy = /敵全体|敵全體|敌全体|敌全體|範囲|範圍|全体攻撃|全體攻擊|敌方全体|敵方全體/i.test(text);
  res.isSingleEnemy = /敵単体|敵單體|敌单体|敌单體|単体|單體|单体/i.test(text);

  // 按子句拆分解析，防止前一句的伤害百分比串到后一句的 Buff，也防止纯 Buff 误判为攻击技！
  const clauses = text.split(/[。、\n，,]/).map((s) => s.trim()).filter(Boolean);

  for (const clause of clauses) {
    const clauseTeam = (!/自身|自己/.test(clause) && res.isTeamTarget) || /味方全体|味方全體|我方全体|我方全體|全队|全隊|味方全員|己方全体|己方全體/i.test(clause);

    // 1) 判断是否属于真实攻击伤害子句（明确排除 纯增伤UP / 伤害上限UP / 伤害减免 / 被伤害UP）
    const isBuffOrCapClause = /(?:攻撃力?|攻擊力?|攻击力?|物攻|魔攻|ATK)[^。、]{0,12}(?:UP|DOWN|アップ|上昇|提升|增加|降低|\+)/i.test(clause) ||
      /(?:ダメージ|傷害|伤害|威力)(?:を|が)?[^。、]{0,12}(?:UP|アップ|上昇|提升|増加|增加|軽減|減免|减免|カット|上限)/i.test(clause) ||
      /(?:被ダメージ|受到傷害|受到伤害|与ダメージ|與傷害|造成伤害|神絆(?:スキル)?ダメージ|神绊(?:技能)?伤害|バーストダメージ|ブレイブダメージ)[^。、]{0,14}(?:UP|アップ|上昇|提升|増加|增加|軽減|減免)/i.test(clause);

    const hasActualAttackVerb = /(?:ダメージ|傷害|伤害|攻撃|攻擊|攻击)/i.test(clause) &&
      !isBuffOrCapClause &&
      !isPassive &&
      !/回復|恢復|治疗|治療|護盾|护盾|バリア|シールド/.test(clause);

    // 如果子句像「敵単体にMATK180%の3回攻撃」或「对敌单体造成180%魔法伤害，攻击3次」或「180%×3」
    if (hasActualAttackVerb || (!isPassive && !isBuffOrCapClause && /(?:ATK|MATK)\s*\d{2,4}\s*[%％]/i.test(clause))) {
      // 提取段数（支持：3回、3次、×3、x3、3連撃、3段）
      let hits = 1;
      const hitPatterns = [
        /(\d+)\s*(?:回(?!合)|次|段)(?:連続|連續|连续)?(?:の)?(?:ダメージ|傷害|伤害|攻撃|攻擊|攻击)?/,
        /[×xX*]\s*(\d+)/,
        /(\d+)\s*(?:連撃|連擊|连击)/,
      ];
      for (const hp of hitPatterns) {
        const hm = clause.match(hp);
        if (hm && Number(hm[1]) >= 2 && Number(hm[1]) <= 20) {
          hits = Math.max(hits, Number(hm[1]));
        }
      }
      // 也在整条 desc 中检查“攻撃3回 / 3回攻撃 / 攻击3次”
      if (hits === 1) {
        const globalHit = desc.match(/(?:(\d+)\s*(?:回(?!合)|次|段)(?:連続|連續|连续)?(?:ダメージ|傷害|伤害|攻撃|攻擊|攻击)|(?:ダメージ|傷害|伤害|攻撃|攻擊|攻击)[^。]{0,6}?(\d+)\s*(?:回(?!合)|次|段)|[×xX]\s*(\d+))/);
        if (globalHit) {
          const h = Number(globalHit[1] || globalHit[2] || globalHit[3] || 1);
          if (h >= 2 && h <= 20) hits = h;
        }
      }

      // 提取每段倍率（支持小倍率多段，如 15%×6 / 25%×5；排除概率与增益/回复百分比）
      let pct = 0;
      const pctMatches = [...clause.matchAll(/(\d{1,4}(?:\.\d+)?)\s*[%％]/g)];
      for (const pm of pctMatches) {
        const val = Number(pm[1]);
        const after = clause.slice((pm.index || 0) + pm[0].length, (pm.index || 0) + pm[0].length + 10);
        if (/^\s*(?:の)?(?:確率|概率|機率|几率|UP|DOWN|アップ|ダウン|上昇|提升|降低|軽減|減免|减免|回復|恢復|治疗|治療)/i.test(after)) {
          continue;
        }
        if (val >= 5 && val <= 3000 && val > pct) pct = val;
      }
      if (pct === 0 && !isNormal && /敵単体|敵全体|敌单体|敌全体|ダメージを与え|造成.{0,6}伤害|攻撃|攻击/.test(clause)) {
        if (/超特大|極大|极大|超絶|超绝/.test(clause)) pct = 360;
        else if (/特大/.test(clause)) pct = 280;
        else if (/大/.test(clause)) pct = 210;
        else if (/中/.test(clause)) pct = 150;
        else pct = 120;
      }

      if (pct > 0) {
        res.isDamage = true;
        if (pct * hits > res.totalDmgPct) {
          res.perHitPct = pct;
          res.hitCount = hits;
          res.totalDmgPct = pct * hits;
        }
      }
    }

    // 2) 追击 / 无视防御 / 伤害上限（区分通用上限、能力/武器上限、神绊上限）
    if (/追撃|追擊|追击|追加ダメージ|追加傷害|追加伤害/i.test(clause)) res.chase = Math.max(res.chase, 1);
    if (/防御(?:力)?無視|防禦(?:力)?無視|无视防御|貫通|贯通/i.test(clause)) res.ignoreDef = Math.max(res.ignoreDef, 1);
    if (/ダメージ上限|傷害上限|伤害上限|上限(?:を)?\d*[%％]?(?:UP|アップ|上昇|提升)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:上限)[^。、]{0,10}?(\d{1,3})\s*[%％]|(\d{1,3})\s*[%％][^。、]{0,6}上限/i, 20, 200);
      if (/神絆|神绊|バースト|ブレイブ|必杀|必殺/i.test(clause)) {
        res.burstDmgCapUp = Math.max(res.burstDmgCapUp, val);
      } else if (/アビリティ|能力|武器|スキル|技能/i.test(clause)) {
        res.weaponDmgCapUp = Math.max(res.weaponDmgCapUp, val);
      } else {
        res.dmgCapUp = Math.max(res.dmgCapUp, val);
      }
    }

    // 3) 物理攻击力 UP（严格不匹配 MATK！）
    const physAtkUpRe = /(?:物理攻撃力|物理攻撃|物理攻擊力|物理攻擊|物理攻击力|物理攻击|物攻|(?<![A-Z])ATK(?![A-Z]))(?:を|が|の)?[^。、]{0,16}(?:UP|アップ|上昇|提升|增加|\+)/i;
    if (physAtkUpRe.test(clause) && !/ダメージを与え|造成.{0,6}伤害/.test(clause)) {
      const val = extractPercentNear(
        clause,
        /(?:物理攻撃力|物理攻撃|物理攻擊力|物理攻擊|物理攻击力|物理攻击|物攻|(?<![A-Z])ATK(?![A-Z]))[^。、]{0,14}?(\d{1,2}(?:\.\d+)?|100)\s*[%％]/i,
        20,
        100
      );
      if (clauseTeam) res.teamAtkUp = Math.max(res.teamAtkUp, val);
      else res.selfAtkUp = Math.max(res.selfAtkUp, val);
    }

    // 4) 魔法攻击力 UP（完整覆盖 日文 / 繁中 / 简中 / MATK 缩写）
    const magAtkUpRe = /(?:魔法攻撃力|魔法攻撃|魔法攻擊力|魔法攻擊|魔法攻击力|魔法攻击|魔攻|(?<![A-Z])MATK(?![A-Z]))(?:を|が|の)?[^。、]{0,16}(?:UP|アップ|上昇|提升|增加|\+)/i;
    if (magAtkUpRe.test(clause) && !/ダメージを与え|造成.{0,6}伤害/.test(clause)) {
      const val = extractPercentNear(
        clause,
        /(?:魔法攻撃力|魔法攻撃|魔法攻擊力|魔法攻擊|魔法攻击力|魔法攻击|魔攻|(?<![A-Z])MATK(?![A-Z]))[^。、]{0,14}?(\d{1,2}(?:\.\d+)?|100)\s*[%％]/i,
        20,
        100
      );
      if (clauseTeam) res.teamMatkUp = Math.max(res.teamMatkUp, val);
      else res.selfMatkUp = Math.max(res.selfMatkUp, val);
    }

    // 5) 通用全攻 UP（排除 物理/魔法/ATK/MATK 已匹配的）
    if (/(?:^|[^物理魔法])(?:攻撃力|攻擊力|攻击力)(?:を|が)?[^。、]{0,16}(?:UP|アップ|上昇|提升|增加|\+)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:攻撃力|攻擊力|攻击力)[^。、]{0,12}?(\d{1,2}(?:\.\d+)?|100)\s*[%％]/i, 20, 100);
      if (clauseTeam) {
        res.teamAtkUp = Math.max(res.teamAtkUp, val);
        res.teamMatkUp = Math.max(res.teamMatkUp, val);
      } else {
        res.selfAtkUp = Math.max(res.selfAtkUp, val);
        res.selfMatkUp = Math.max(res.selfMatkUp, val);
      }
    }

    // 6) 神绊专属增伤（独立记录，绝不混入通用全队增伤！）
    if (!/上限/.test(clause) && /(?:神絆|神绊|バースト|ブレイブ|必杀|必殺)(?:スキル|技能)?(?:ダメージ|傷害|伤害|威力)(?:を|が)?[^。、]{0,14}(?:UP|アップ|上昇|提升|增加|\+)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:ダメージ|傷害|伤害|威力)[^。、]{0,12}?(\d{1,3})\s*[%％]/i, 20, 150);
      if (clauseTeam) res.teamBurstDmgUp = Math.max(res.teamBurstDmgUp, val);
      else res.selfBurstDmgUp = Math.max(res.selfBurstDmgUp, val);
    }
    // 武器/能力技能专属增伤
    else if (!/上限/.test(clause) && /(?:アビリティ|能力|武器(?:スキル|技能)?)(?:ダメージ|傷害|伤害|威力)(?:を|が)?[^。、]{0,14}(?:UP|アップ|上昇|提升|增加|\+)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:ダメージ|傷害|伤害|威力)[^。、]{0,12}?(\d{1,3})\s*[%％]/i, 20, 150);
      if (clauseTeam) res.teamWeaponDmgUp = Math.max(res.teamWeaponDmgUp, val);
      else res.selfWeaponDmgUp = Math.max(res.selfWeaponDmgUp, val);
    }
    // 通用属性增伤 / 全伤害 UP（明确排除神绊专属、被伤害UP）
    else {
      if (/(?:火|水|風|风|土|光|闇|暗|属性|屬性)(?:属性|屬性)?(?:ダメージ|傷害|伤害|威力)[^。、]{0,14}(?:UP|アップ|上昇|提升|増加|增加|\+)/i.test(clause) && !/上限/.test(clause)) {
        const val = extractPercentNear(clause, /(?:ダメージ|傷害|伤害|威力)[^。、]{0,10}?(\d{1,2}(?:\.\d+)?|100)\s*[%％]/i, 20, 100);
        if (clauseTeam || isPassive) res.teamElemDmgUp = Math.max(res.teamElemDmgUp, clauseTeam ? val : val * 0.65);
        else res.selfDmgUp = Math.max(res.selfDmgUp, val);
      }
      if (/(?:与ダメージ|與傷害|造成伤害|全ダメージ|全傷害|全伤害)(?:を|が)?[^。、]{0,14}(?:UP|アップ|上昇|提升|增加|\+)/i.test(clause) && !/上限/.test(clause)) {
        const val = extractPercentNear(clause, /(?:与ダメージ|與傷害|造成伤害|全ダメージ|全傷害|全伤害)[^。、]{0,10}?(\d{1,2}(?:\.\d+)?|100)\s*[%％]/i, 20, 100);
        if (clauseTeam) res.teamAllDmgUp = Math.max(res.teamAllDmgUp, val);
        else res.selfDmgUp = Math.max(res.selfDmgUp, val);
      }
    }

    // 7) 暴击率 / 暴伤 UP
    if (/(?:クリティカル発生率|クリティカル率|暴擊率|暴击率|会心率)[^。、]{0,14}(?:UP|アップ|上昇|提升|增加|\+)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:クリティカル(?:発生)?率|暴擊率|暴击率|会心率)[^。、]{0,10}?(\d{1,3})\s*[%％]/i, 25, 100);
      res.teamCritRateUp = Math.max(res.teamCritRateUp, clauseTeam ? val : val * 0.45);
    }
    if (/(?:クリティカルダメージ|クリティカル威力|暴擊傷害|暴击伤害|爆傷|爆伤)[^。、]{0,14}(?:UP|アップ|上昇|提升|增加|\+)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:クリティカル(?:ダメージ|威力)|暴擊傷害|暴击伤害|爆傷|爆伤)[^。、]{0,10}?(\d{1,3})\s*[%％]/i, 25, 100);
      res.teamCritDmgUp = Math.max(res.teamCritDmgUp, clauseTeam ? val : val * 0.45);
    }

    // 8) 速度 / 充能 / 再动
    if (/(?:速度|(?<![A-Z])SPD(?![A-Z])|敏捷)[^。、]{0,14}(?:UP|アップ|上昇|提升|增加|\+)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:速度|(?<![A-Z])SPD(?![A-Z])|敏捷)[^。、]{0,10}?(\d{1,2}|100)\s*[%％]/i, 15, 100);
      if (clauseTeam) res.teamSpdUp = Math.max(res.teamSpdUp, val);
    }
    if (/(?:バーストゲージ|神絆ゲージ|神绊槽|神絆槽|奥义槽|(?<![A-Z])SP(?![A-Z])|ゲージ|チャージ|充能|行动条|行動條)[^。、]{0,14}(?:UP|アップ|上昇|増加|增加|回復|回复|恢復|チャージ|\+)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:ゲージ|神绊槽|神絆槽|奥义槽|(?<![A-Z])SP(?![A-Z])|充能)[^。、]{0,10}?(\d{1,3})/i, 25, 100);
      res.charge = Math.max(res.charge, clauseTeam ? val * 1.3 : val);
      // 推荐评分与战斗中实际读取到的充能数值分开。
      const key = clauseTeam ? 'partyCharge' : 'selfCharge';
      res[key] = Math.max(res[key] || 0, val);
      if (isPassive || /バトル開始時|戦闘開始時|开场|開場/.test(desc)) {
        res.openingCharge = Math.max(res.openingCharge, val);
      }
    }
    if (/(?:再行動|再行动|追加行動|追加行动|CT(?:を)?短縮|冷却缩短|冷卻縮短|リキャスト短縮)/i.test(clause)) {
      res.extraAction = Math.max(res.extraAction, clauseTeam ? 2 : 1);
    }

    // 9) 降物防 / 降魔防 / 降耐 / 易伤（严格防止 MDEF UP 被误认成易伤！）
    if (/(?:物理防御力|物理防禦|物理防御|物防|(?<![A-Z])DEF(?![A-Z]))(?:を|が)?[^。、]{0,16}(?:DOWN|ダウン|低下|下降|降低|減少|减少|-)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:物理防御力|物理防禦|物理防御|物防|(?<![A-Z])DEF(?![A-Z]))[^。、]{0,12}?(\d{1,2}|100)\s*[%％]/i, 20, 100);
      res.defDown = Math.max(res.defDown, val);
    }
    if (/(?:魔法防御力|魔法防禦|魔法防御|魔防|(?<![A-Z])MDEF(?![A-Z]))(?:を|が)?[^。、]{0,16}(?:DOWN|ダウン|低下|下降|降低|減少|减少|-)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:魔法防御力|魔法防禦|魔法防御|魔防|(?<![A-Z])MDEF(?![A-Z]))[^。、]{0,12}?(\d{1,2}|100)\s*[%％]/i, 20, 100);
      res.mdefDown = Math.max(res.mdefDown, val);
    }
    if (/(?:^|[^物理魔法])(?:防御力|防禦力|防御)(?:を|が)?[^。、]{0,16}(?:DOWN|ダウン|低下|下降|降低|減少|减少|-)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:防御力|防禦力|防御)[^。、]{0,12}?(\d{1,2}|100)\s*[%％]/i, 20, 100);
      res.defDown = Math.max(res.defDown, val);
      res.mdefDown = Math.max(res.mdefDown, val);
    }
    if (/(?:耐性|抗性)(?:を|が)?[^。、]{0,16}(?:DOWN|ダウン|低下|下降|降低|減少|减少|-)/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:耐性|抗性)[^。、]{0,12}?(\d{1,2}|100)\s*[%％]/i, 20, 100);
      res.elemResDown = Math.max(res.elemResDown, val);
    }
    if (/(?:被ダメージ|受到傷害|受到伤害|易傷|易伤)[^。、]{0,14}(?:UP|アップ|上昇|増加|增加|提升|\+)/i.test(clause) && !/防御|防禦|DEF|MDEF/i.test(clause)) {
      const val = extractPercentNear(clause, /(?:被ダメージ|受到傷害|受到伤害|易傷|易伤)[^。、]{0,10}?(\d{1,2}|100)\s*[%％]/i, 20, 100);
      res.vulnUp = Math.max(res.vulnUp, val);
    }

    // 10) 生存：治疗 / 护盾 / 驱散 / 复活
    if (/(?:HP(?:を)?(?:\d+[%％])?回復|HP(?:を)?(?:\d+[%％])?恢復|回復|恢復|治疗|治療|リジェネ|再生)/i.test(clause) && !/SP回復|ゲージ回復/i.test(clause)) {
      const val = extractPercentNear(
        clause,
        /(?:(?:回復|恢復|治疗|治療)[^。、]{0,10}?(\d{1,3})\s*[%％]|(\d{1,3})\s*[%％][^。、]{0,6}(?:回復|恢復|治疗|治療))/i,
        25,
        100
      );
      res.heal = Math.max(res.heal, val);
      if (clauseTeam) res.aoeHeal = Math.max(res.aoeHeal, val);
    }
    if (/(?:バリア|シールド|護盾|护盾|ダメージカット|被ダメージ(?:を)?軽減|傷害減免|伤害减免|無敵|无敌)/i.test(clause)) {
      const val = extractPercentNear(
        clause,
        /(?:(?:カット|軽減|減免|减免|バリア|護盾|护盾)[^。、]{0,10}?(\d{1,3})\s*[%％]|(\d{1,3})\s*[%％][^。、]{0,6}(?:カット|軽減|減免|减免|バリア|護盾|护盾))/i,
        25,
        100
      );
      res.shield = Math.max(res.shield, clauseTeam ? val * 1.2 : val * 0.7);
    }
    if (/(?:状態異常(?:を)?(?:回復|解除|無効)|異常狀態(?:を)?(?:回復|解除|無效)|(?:解除|淨化|净化|清除)[^。、]{0,8}(?:異常狀態|异常状态|負面|负面|弱體|弱体)|驱散|驅散|デバフ解除|弱体解除)/i.test(clause)) {
      res.cleanse = Math.max(res.cleanse, clauseTeam ? 2 : 1);
    }
    if (/(?:蘇生|復活|复活|ガッツ|不屈|自動復活|自动复活)/i.test(clause)) {
      res.revive = Math.max(res.revive, 1);
    }
  }

  return res;
}

/**
 * 汇总魂友/神器/武器的全部技能特征，保留每条解析明细（parsedSkills）供排轴使用。
 */
function parseSkillFeatures(skills) {
  const f = {
    singleDmgMax: 0,
    singlePerHitPct: 0,
    singleHitCount: 1,
    aoeDmgMax: 0,
    aoePerHitPct: 0,
    aoeHitCount: 1,
    multiHit: 0,
    chase: 0,
    ignoreDef: 0,
    dmgCapUp: 0,
    weaponDmgCapUp: 0,
    burstDmgCapUp: 0,

    teamAtkUp: 0,
    teamMatkUp: 0,
    teamElemDmgUp: 0,
    teamAllDmgUp: 0,
    teamBurstDmgUp: 0,
    teamWeaponDmgUp: 0,
    teamCritRateUp: 0,
    teamCritDmgUp: 0,
    teamSpdUp: 0,

    activeTeamAtkUp: 0,
    activeTeamMatkUp: 0,
    activeTeamDmgUp: 0,
    activeTeamBurstDmgUp: 0,
    activeTeamCritUp: 0,
    activeDefDown: 0,
    activeMdefDown: 0,
    activeElemResDown: 0,
    activeVulnUp: 0,
    passiveTeamBuff: 0,
    passiveDebuff: 0,

    selfAtkUp: 0,
    selfMatkUp: 0,
    selfDmgUp: 0,
    selfBurstDmgUp: 0,
    selfWeaponDmgUp: 0,

    charge: 0,
    openingCharge: 0,
    extraAction: 0,

    defDown: 0,
    mdefDown: 0,
    elemResDown: 0,
    vulnUp: 0,

    heal: 0,
    aoeHeal: 0,
    shield: 0,
    cleanse: 0,
    revive: 0,

    physSignals: 0,
    magSignals: 0,

    hasTeamAura: false,
    hasFieldEffect: false,
    hasActiveWeaponSkill: false,
    hasPassiveWeaponSkill: false,
    ctSum: 0,
    ctCount: 0,
    activeCtMin: 0,
    skillCount: 0,
    parsedSkills: [],
    tags: [],
  };

  if (!Array.isArray(skills) || skills.length === 0) return f;

  for (const sk of skills) {
    if (!sk) continue;
    const p = parseSingleSkill(sk);
    if (!p.name && !p.description) continue;
    f.skillCount++;
    f.parsedSkills.push(p);

    if (p.isWeaponActive) f.hasActiveWeaponSkill = true;
    if (p.isWeaponPassive) f.hasPassiveWeaponSkill = true;
    if (p.isField) f.hasFieldEffect = true;
    if (p.isPassive && p.isTeamTarget) f.hasTeamAura = true;

    if (p.ct > 0 && p.isActiveCmd) {
      f.ctSum += p.ct;
      f.ctCount++;
      if (f.activeCtMin === 0 || p.ct < f.activeCtMin) f.activeCtMin = p.ct;
    }

    f.physSignals += p.physSignals;
    f.magSignals += p.magSignals;

    if (p.isDamage && p.totalDmgPct > 0) {
      const burstFactor = p.isBurst ? 1.12 : 1.0;
      const effTotal = p.totalDmgPct * burstFactor;
      if (p.isAoeEnemy) {
        if (effTotal > f.aoeDmgMax) {
          f.aoeDmgMax = effTotal;
          f.aoePerHitPct = p.perHitPct;
          f.aoeHitCount = p.hitCount;
        }
        if (!p.isSingleEnemy && effTotal * 0.72 > f.singleDmgMax) {
          f.singleDmgMax = effTotal * 0.72;
          f.singlePerHitPct = p.perHitPct * 0.72;
          f.singleHitCount = p.hitCount;
        }
      }
      if (p.isSingleEnemy || !p.isAoeEnemy) {
        if (effTotal > f.singleDmgMax) {
          f.singleDmgMax = effTotal;
          f.singlePerHitPct = p.perHitPct;
          f.singleHitCount = p.hitCount;
        }
      }
      if (p.hitCount >= 2) f.multiHit = Math.max(f.multiHit, p.hitCount);
    }

    f.chase = Math.max(f.chase, p.chase);
    f.ignoreDef = Math.max(f.ignoreDef, p.ignoreDef);
    f.dmgCapUp = Math.max(f.dmgCapUp, p.dmgCapUp);
    f.weaponDmgCapUp = Math.max(f.weaponDmgCapUp, p.weaponDmgCapUp);
    f.burstDmgCapUp = Math.max(f.burstDmgCapUp, p.burstDmgCapUp);

    f.teamAtkUp = Math.max(f.teamAtkUp, p.teamAtkUp);
    f.teamMatkUp = Math.max(f.teamMatkUp, p.teamMatkUp);
    f.teamElemDmgUp = Math.max(f.teamElemDmgUp, p.teamElemDmgUp);
    f.teamAllDmgUp = Math.max(f.teamAllDmgUp, p.teamAllDmgUp);
    f.teamBurstDmgUp = Math.max(f.teamBurstDmgUp, p.teamBurstDmgUp);
    f.teamWeaponDmgUp = Math.max(f.teamWeaponDmgUp, p.teamWeaponDmgUp);
    f.teamCritRateUp = Math.max(f.teamCritRateUp, p.teamCritRateUp);
    f.teamCritDmgUp = Math.max(f.teamCritDmgUp, p.teamCritDmgUp);
    f.teamSpdUp = Math.max(f.teamSpdUp, p.teamSpdUp);

    f.selfAtkUp = Math.max(f.selfAtkUp, p.selfAtkUp);
    f.selfMatkUp = Math.max(f.selfMatkUp, p.selfMatkUp);
    f.selfDmgUp = Math.max(f.selfDmgUp, p.selfDmgUp);
    f.selfBurstDmgUp = Math.max(f.selfBurstDmgUp, p.selfBurstDmgUp);
    f.selfWeaponDmgUp = Math.max(f.selfWeaponDmgUp, p.selfWeaponDmgUp);

    f.defDown = Math.max(f.defDown, p.defDown);
    f.mdefDown = Math.max(f.mdefDown, p.mdefDown);
    f.elemResDown = Math.max(f.elemResDown, p.elemResDown);
    f.vulnUp = Math.max(f.vulnUp, p.vulnUp);

    f.charge = Math.max(f.charge, p.charge);
    f.openingCharge = Math.max(f.openingCharge, p.openingCharge);
    f.extraAction = Math.max(f.extraAction, p.extraAction);
    f.heal = Math.max(f.heal, p.heal);
    f.aoeHeal = Math.max(f.aoeHeal, p.aoeHeal);
    f.shield = Math.max(f.shield, p.shield);
    f.cleanse = Math.max(f.cleanse, p.cleanse);
    f.revive = Math.max(f.revive, p.revive);

    if (p.isActiveCmd && !p.isBurst) {
      f.activeTeamAtkUp = Math.max(f.activeTeamAtkUp, p.teamAtkUp);
      f.activeTeamMatkUp = Math.max(f.activeTeamMatkUp, p.teamMatkUp);
      f.activeTeamDmgUp = Math.max(f.activeTeamDmgUp, p.teamElemDmgUp, p.teamAllDmgUp);
      f.activeTeamBurstDmgUp = Math.max(f.activeTeamBurstDmgUp, p.teamBurstDmgUp);
      f.activeTeamCritUp = Math.max(f.activeTeamCritUp, p.teamCritDmgUp, p.teamCritRateUp * 0.6);
      f.activeDefDown = Math.max(f.activeDefDown, p.defDown);
      f.activeMdefDown = Math.max(f.activeMdefDown, p.mdefDown);
      f.activeElemResDown = Math.max(f.activeElemResDown, p.elemResDown);
      f.activeVulnUp = Math.max(f.activeVulnUp, p.vulnUp);
    } else if (p.isPassive) {
      f.passiveTeamBuff = Math.max(f.passiveTeamBuff, p.teamAtkUp, p.teamMatkUp, p.teamElemDmgUp, p.teamAllDmgUp, p.teamCritDmgUp);
      f.passiveDebuff = Math.max(f.passiveDebuff, p.defDown, p.mdefDown, p.elemResDown, p.vulnUp);
    }
  }

  // 生成事实性技能标签（不做主观定位评价）
  if (f.singleDmgMax >= 240) f.tags.push(f.singleHitCount >= 2 ? `单体${f.singleHitCount}段` : '高倍率单体');
  if (f.aoeDmgMax >= 150) f.tags.push('全体AOE');
  if (f.multiHit >= 2 && !f.tags.some((t) => t.includes('段'))) f.tags.push(`${f.multiHit}段连击`);
  if (f.chase > 0) f.tags.push('追击');
  if (f.dmgCapUp > 0 || f.weaponDmgCapUp > 0 || f.burstDmgCapUp > 0 || f.ignoreDef > 0) f.tags.push('破限/贯通');
  if (f.defDown > 0) f.tags.push(`降物防${Math.round(f.defDown)}%`);
  if (f.mdefDown > 0) f.tags.push(`降魔防${Math.round(f.mdefDown)}%`);
  if (f.elemResDown > 0) f.tags.push(`降耐${Math.round(f.elemResDown)}%`);
  if (f.vulnUp > 0) f.tags.push(`易伤${Math.round(f.vulnUp)}%`);
  if (f.teamAtkUp > 0) f.tags.push(`全队物攻+${Math.round(f.teamAtkUp)}%`);
  if (f.teamMatkUp > 0) f.tags.push(`全队魔攻+${Math.round(f.teamMatkUp)}%`);
  if (f.teamBurstDmgUp > 0) f.tags.push(`神绊增伤+${Math.round(f.teamBurstDmgUp)}%`);
  if (f.teamElemDmgUp > 0 || f.teamAllDmgUp > 0) f.tags.push(f.passiveTeamBuff > 0 && f.activeTeamDmgUp === 0 ? '开场全队增伤' : '全队增伤');
  if (f.teamCritRateUp > 0 || f.teamCritDmgUp > 0) f.tags.push('暴击/爆伤');
  if (f.charge > 0 || f.extraAction > 0) f.tags.push(f.openingCharge > 0 ? '开局充能' : '充能/再动');
  if (f.aoeHeal > 0) f.tags.push('群奶');
  else if (f.heal > 0) f.tags.push('治疗');
  if (f.shield > 0) f.tags.push('护盾/减伤');
  if (f.cleanse > 0) f.tags.push('驱散');
  if (f.revive > 0) f.tags.push('复活/不屈');

  return f;
}

/**
 * 世代与限定探索偏好（仅用于新手参考筛选时的探索与排序偏好，绝不进入模拟输出计算，绝不输出“机制偏老”主观评语！）
 */
function computeGenerationMultiplier(unit, catalogMeta, options) {
  if (options.preferNewLimited === false) {
    return { factor: 1.0, badge: '', note: '' };
  }

  let bonus = 0;
  const notes = [];
  const ts = num(unit.fromTs, 0);
  let recencyRatio = 0.5;
  if (ts > 0 && catalogMeta.maxTs > catalogMeta.minTs) {
    recencyRatio = clamp((ts - catalogMeta.minTs) / (catalogMeta.maxTs - catalogMeta.minTs), 0, 1);
  } else if (catalogMeta.maxId > catalogMeta.minId && num(unit.characterId || unit.summonId, 0) > 0) {
    const uid = num(unit.characterId || unit.summonId, 0);
    recencyRatio = clamp((uid - catalogMeta.minId) / (catalogMeta.maxId - catalogMeta.minId), 0, 1);
  }
  bonus += (recencyRatio - 0.45) * 0.12;
  if (recencyRatio >= 0.8) notes.push('近期实装');

  const tier = String(unit.limitedTier || (unit.isLimited ? 'limited' : 'permanent')).toLowerCase();
  bonus += LIMITED_TIER_BONUS[tier] !== undefined ? LIMITED_TIER_BONUS[tier] : 0;
  let badge = '';
  if (tier === 'fes' || tier === 'anniversary') badge = 'Fes/周年限定';
  else if (tier === 'seasonal') badge = '季节限定';
  else if (tier === 'limited' || unit.isLimited) badge = '限定';
  else if (tier === 'event') badge = '活动';
  if (badge) notes.push(badge);

  const rarity = num(unit.rarity, 4);
  if (rarity >= 4 && !badge && recencyRatio >= 0.8) badge = '新实装';

  const uid = String(unit.characterId || unit.summonId || '');
  const override = options.tierOverrides && uid ? options.tierOverrides[uid] : null;
  if (override && Number.isFinite(Number(override.bonus))) {
    bonus += Number(override.bonus);
    if (override.note) notes.push(override.note);
  }

  if (options.mode !== 'potential' && bonus > 0) {
    const lv = num(unit.level, 1);
    const maxLv = Math.max(num(unit.maxLevel, 80), 40);
    const lvRatio = clamp(lv / maxLv, 0, 1);
    if (lvRatio < 0.65) bonus *= clamp(lvRatio / 0.65, 0.15, 1);
  }

  return {
    factor: clamp(1 + bonus, 0.88, 1.22),
    badge,
    recencyRatio,
    note: notes.join('·'),
  };
}

function profileCharacter(raw, catalogMeta, options) {
  const usePotential = options.mode === 'potential';
  const hasRealMaxStats = Boolean(raw.hasMaxStats !== false && raw.maxStats && num(raw.maxStats.total) > 0);
  const st = (usePotential && hasRealMaxStats) ? raw.maxStats : (raw.stats || {});
  const stats = {
    hp: num(st.hp),
    atk: num(st.atk),
    matk: num(st.matk),
    def: num(st.def),
    mdef: num(st.mdef),
    spd: num(st.spd),
    mind: num(st.mind),
    total: num(st.total) || (num(st.hp) + num(st.atk) + num(st.matk) + num(st.def) + num(st.mdef) + num(st.spd) + num(st.mind)),
  };

  const weaponTypes = Array.isArray(raw.weaponTypes) && raw.weaponTypes.length > 0
    ? raw.weaponTypes.map(Number).filter((x, idx, arr) => x > 0 && arr.indexOf(x) === idx)
    : (num(raw.weaponType) > 0 ? [num(raw.weaponType)] : []);

  const feat = parseSkillFeatures(raw.skills || []);
  const gen = computeGenerationMultiplier(raw, catalogMeta, options);

  const statusType = num(raw.statusType, 0);
  let damageKind = 1;
  if (statusType === 1) damageKind = 1;
  else if (statusType === 2) damageKind = 2;
  else if (feat.physSignals !== feat.magSignals) damageKind = feat.physSignals > feat.magSignals ? 1 : 2;
  else damageKind = stats.atk >= stats.matk ? 1 : 2;

  const offStat = damageKind === 1 ? stats.atk : stats.matk;
  const surviveStat = stats.hp * 0.28 + (stats.def + stats.mdef) * 0.9 + stats.mind * 0.5;

  const ctFactor = feat.ctCount > 0 ? clamp(1.15 - (feat.ctSum / feat.ctCount) * 0.035, 0.85, 1.12) : 1.0;
  const selfMult = 1 + (damageKind === 1 ? feat.selfAtkUp : feat.selfMatkUp) * 0.008 + feat.selfDmgUp * 0.009 + feat.chase * 0.12 + feat.ignoreDef * 0.1 + feat.dmgCapUp * 0.004;

  const singleDpsRaw = (offStat * (0.7 + Math.min(feat.singleDmgMax, 750) / 300) * selfMult * ctFactor) * gen.factor;
  const aoeDpsRaw = (offStat * (0.45 + Math.min(feat.aoeDmgMax, 500) / 220) * selfMult * ctFactor) * gen.factor;

  const buffScore = (
    Math.max(feat.teamAtkUp, feat.teamMatkUp) * 24 +
    feat.teamElemDmgUp * 26 +
    feat.teamAllDmgUp * 26 +
    feat.teamBurstDmgUp * 18 +
    feat.teamWeaponDmgUp * 18 +
    feat.teamCritRateUp * 16 +
    feat.teamCritDmgUp * 20 +
    feat.teamSpdUp * 18 +
    feat.charge * 18 +
    feat.extraAction * 400 +
    num(raw.eventTeamDmgUp) * 42 +
    (feat.hasTeamAura ? 240 : 0)
  ) * gen.factor;

  const debuffScore = (
    Math.max(feat.defDown, feat.mdefDown) * 28 +
    feat.elemResDown * 32 +
    feat.vulnUp * 30
  ) * gen.factor;

  const sustainScore = (
    feat.aoeHeal * 30 +
    feat.heal * 14 +
    feat.shield * 22 +
    feat.cleanse * 360 +
    feat.revive * 480 +
    surviveStat * 0.08
  ) * gen.factor;

  const totalActiveDebuff = (damageKind === 1 ? feat.activeDefDown : feat.activeMdefDown) + feat.activeElemResDown + feat.activeVulnUp;
  const totalActiveBuff = (damageKind === 1 ? feat.activeTeamAtkUp : feat.activeTeamMatkUp) + feat.activeTeamDmgUp + feat.activeTeamBurstDmgUp * 0.7 + feat.activeTeamCritUp * 0.6;
  const isHealerType = statusType === 4 || feat.aoeHeal >= 20 || (feat.heal >= 25 && feat.shield >= 20);
  const isSupportType = statusType === 3;

  const roles = [];
  if (isHealerType) roles.push('奶盾');
  if (totalActiveDebuff >= 20 || debuffScore >= 850) roles.push('破防手');
  if (totalActiveBuff >= 20 || buffScore >= 950 || feat.extraAction >= 2) roles.push('增伤拐');
  const isStrongDps = !isHealerType && !isSupportType && (feat.singleDmgMax >= 240 || feat.aoeDmgMax >= 160 || roles.length === 0);
  if (isStrongDps) {
    roles.unshift(feat.aoeDmgMax >= 180 && feat.aoeDmgMax >= feat.singleDmgMax * 0.85 ? 'AOE主C' : '主C');
  } else if (roles.length === 0) {
    roles.push(feat.aoeDmgMax >= 180 ? 'AOE主C' : '主C');
  }
  const primaryRole = roles[0];

  // 严格区分：只有首回合主动破防 / 主动增伤才要求先手；开场被动光环绝不判乱速！
  const needsActiveFirstDebuff = totalActiveDebuff >= 15;
  const needsActiveFirstBuff = !needsActiveFirstDebuff && totalActiveBuff >= 15;
  let actOrderGroup = 4;
  if (needsActiveFirstDebuff) actOrderGroup = 1;
  else if (needsActiveFirstBuff) actOrderGroup = 2;
  else if (isHealerType) actOrderGroup = 3;

  return {
    ...raw,
    rawStats: raw.stats || {},
    weaponTypes,
    weaponType: weaponTypes[0] || 0,
    hasRealMaxStats,
    stats,
    feat,
    gen,
    damageKind,
    offStat,
    surviveStat,
    singleDpsRaw,
    aoeDpsRaw,
    buffScore,
    debuffScore,
    sustainScore,
    roles,
    primaryRole,
    needsActiveFirstDebuff,
    needsActiveFirstBuff,
    actOrderGroup,
  };
}

function stackDiminishing(values) {
  const sorted = values.filter((v) => v > 0).sort((a, b) => b - a);
  if (sorted.length === 0) return 0;
  let total = sorted[0];
  if (sorted.length >= 2) total += sorted[1] * 0.3;
  if (sorted.length >= 3) total += sorted[2] * 0.12;
  return total;
}

/**
 * 评估队伍结构与乘区覆盖（仅合并常驻/被动与角色技能，未释放的主动武器绝不提前并入！）。
 */
function evaluateTeam(members, context, extraPassiveFeats = []) {
  const sceneCfg = SCENE_CONFIGS[context.scene] || SCENE_CONFIGS.raid;
  const w = sceneCfg.weights;
  const n = members.length;
  if (n === 0) {
    return {
      score: 0, totalPower: 0, effectiveOffense: 0, totalMultiplier: 1,
      dominantDamageKind: context.damageType || 1, dominantAttr: context.targetAttr || 0,
      attrPurityRatio: 0, limitedCount: 0, eventDropRateSum: 0, eventTeamDmgUp: 0,
      covered: [], missing: [], hardWarnings: [], breakdown: {},
    };
  }

  let dominantDamageKind = context.damageType;
  if (dominantDamageKind !== 1 && dominantDamageKind !== 2) {
    let physSum = 0; let magSum = 0;
    for (const m of members) {
      if (m.damageKind === 1) physSum += Math.max(m.singleDpsRaw, m.offStat);
      else magSum += Math.max(m.singleDpsRaw, m.offStat);
    }
    dominantDamageKind = physSum >= magSum ? 1 : 2;
  }

  let dominantAttr = context.targetAttr;
  if (!dominantAttr) {
    const attrCounts = new Map();
    for (const m of members) {
      if (m.attr >= 1 && m.attr <= 6) attrCounts.set(m.attr, (attrCounts.get(m.attr) || 0) + 1);
    }
    let bestCount = 0;
    for (const [a, cnt] of attrCounts.entries()) {
      if (cnt > bestCount) { bestCount = cnt; dominantAttr = a; }
    }
  }

  const atkUps = [];
  const elemUps = [];
  const allDmgUps = [];
  const burstDmgUps = [];
  const weaponDmgUps = [];
  const critRates = [];
  const critDmgs = [];
  const defDowns = [];
  const resDowns = [];
  const vulns = [];
  const charges = [];
  const spdUps = [];
  const eventTeamDmgs = [];
  let extraActionTotal = 0;
  let aoeHealMax = 0;
  let shieldMax = 0;
  let cleanseTotal = 0;
  let reviveTotal = 0;
  let auraCount = 0;
  let limitedCount = 0;
  let eventDropRateSum = 0;
  let matchedAttrCount = 0;

  const collectFeat = (f, weight = 1.0) => {
    if (!f) return;
    if (dominantDamageKind === 1) {
      if (f.teamAtkUp > 0) atkUps.push(f.teamAtkUp * weight);
      if (f.defDown > 0) defDowns.push(f.defDown * weight);
    } else {
      if (f.teamMatkUp > 0) atkUps.push(f.teamMatkUp * weight);
      if (f.mdefDown > 0) defDowns.push(f.mdefDown * weight);
    }
    if (f.teamElemDmgUp > 0) elemUps.push(f.teamElemDmgUp * weight);
    if (f.teamAllDmgUp > 0) allDmgUps.push(f.teamAllDmgUp * weight);
    if (f.teamBurstDmgUp > 0) burstDmgUps.push(f.teamBurstDmgUp * weight);
    if (f.teamWeaponDmgUp > 0) weaponDmgUps.push(f.teamWeaponDmgUp * weight);
    if (f.teamCritRateUp > 0) critRates.push(f.teamCritRateUp * weight);
    if (f.teamCritDmgUp > 0) critDmgs.push(f.teamCritDmgUp * weight);
    if (f.elemResDown > 0) resDowns.push(f.elemResDown * weight);
    if (f.vulnUp > 0) vulns.push(f.vulnUp * weight);
    if (f.charge > 0) charges.push(f.charge * weight);
    if (f.teamSpdUp > 0) spdUps.push(f.teamSpdUp * weight);
    extraActionTotal += f.extraAction;
    aoeHealMax = Math.max(aoeHealMax, f.aoeHeal, f.heal * 0.65);
    shieldMax = Math.max(shieldMax, f.shield);
    cleanseTotal += f.cleanse;
    reviveTotal += f.revive;
    if (f.hasTeamAura) auraCount++;
  };

  for (const m of members) {
    collectFeat(m.feat, 1.0);
    if (m.gen.badge && /限定|Fes/.test(m.gen.badge)) limitedCount++;
    // 严格分离：掉落加成绝不计入战斗增伤；活动全队战斗增伤独立计入乘区！
    if (num(m.eventDropRate) > 0) eventDropRateSum += num(m.eventDropRate);
    if (num(m.eventTeamDmgUp) > 0) eventTeamDmgs.push(num(m.eventTeamDmgUp));
    if (dominantAttr && m.attr === dominantAttr) matchedAttrCount++;
  }
  for (const ef of extraPassiveFeats) {
    collectFeat(ef, 0.85);
  }

  const effAtkUp = stackDiminishing(atkUps);
  const effElemUp = stackDiminishing(elemUps);
  const effAllDmgUp = stackDiminishing(allDmgUps);
  const effBurstDmgUp = stackDiminishing(burstDmgUps);
  const effWeaponDmgUp = stackDiminishing(weaponDmgUps);
  const effCritRate = Math.min(stackDiminishing(critRates), 100);
  const effCritDmg = stackDiminishing(critDmgs);
  const effDefDown = stackDiminishing(defDowns);
  const effResDown = stackDiminishing(resDowns);
  const effVuln = stackDiminishing(vulns);
  const effCharge = stackDiminishing(charges);
  const effSpdUp = stackDiminishing(spdUps);
  const effEventTeamDmg = stackDiminishing(eventTeamDmgs);

  const mAtk = 1 + (effAtkUp / 100) * 0.85;
  const mDmg = 1 + ((effElemUp + effAllDmgUp) / 100) * 0.9;
  const mCrit = 1 + (effCritRate / 100) * 0.35 + (effCritDmg / 100) * 0.45;
  const mDebuff = 1 + (effDefDown / 100) * 1.05 + (effResDown / 100) * 1.15 + (effVuln / 100) * 1.0;
  const mEventTeam = 1 + (effEventTeamDmg / 100);
  const mCycle = 1 + (effCharge / 100) * 0.25 * w.charge + Math.min(extraActionTotal, 3) * 0.08 + (effSpdUp / 100) * 0.2 * w.speed;
  const totalMultiplier = mAtk * mDmg * mCrit * mDebuff * mEventTeam * mCycle;

  const buildStyle = context.buildStyle || 'hybrid';
  let dpsBase = 0;
  let aoeCount = 0;
  let avgSpd = 0;
  let totalPower = 0;

  for (const m of members) {
    totalPower += m.stats.total;
    avgSpd += m.stats.spd;
    if (m.feat.aoeDmgMax >= 140) aoeCount++;

    const isPureDps = m.actOrderGroup === 4;
    const purityFactor = (m.damageKind === dominantDamageKind) ? 1.0 : (isPureDps ? 0.55 : 0.82);
    const attrFactor = (!dominantAttr || m.attr === dominantAttr) ? 1.0 : 0.78;
    const styleBonus = buildStyle === 'burst'
      ? (1 + (m.feat.openingCharge / 100) * 0.3 + (effBurstDmgUp + m.feat.selfBurstDmgUp) * 0.005)
      : (buildStyle === 'weapon' ? (1 + (m.feat.multiHit >= 2 ? 0.14 : 0) + (effWeaponDmgUp + m.feat.selfWeaponDmgUp) * 0.005) : 1.0);
    const selfEventBonus = 1 + num(m.eventSelfDmgUp) / 100;

    dpsBase += (m.singleDpsRaw * w.singleDps + m.aoeDpsRaw * w.aoeDps) * purityFactor * attrFactor * styleBonus * selfEventBonus;
  }
  avgSpd /= n;

  const attrPurityRatio = dominantAttr ? matchedAttrCount / n : 0.6;
  const purityBonus = 1 + attrPurityRatio * 0.12 + Math.min(auraCount, 3) * 0.04;
  const offenseTotal = dpsBase * totalMultiplier * purityBonus;

  const sustainRaw = (aoeHealMax * 28 + shieldMax * 20 + Math.min(cleanseTotal, 2) * 320 + Math.min(reviveTotal, 1) * 420);
  let sustainTerm = sustainRaw * w.sustain;
  const hardWarnings = [];
  if (sceneCfg.requireSustain) {
    if (aoeHealMax <= 0 && shieldMax <= 0) {
      sustainTerm -= offenseTotal * 0.55;
      hardWarnings.push('当前组合缺少群奶或护盾技能，高难续航存在缺口');
    } else {
      sustainTerm += offenseTotal * 0.14;
    }
    if (cleanseTotal <= 0) {
      hardWarnings.push('高难提示：当前组合缺少异常状态驱散/净化技能');
    }
  } else if (context.scene === 'farm' || context.scene === 'raid_rescue') {
    const pureHealers = members.filter((m) => m.actOrderGroup === 3 && m.feat.aoeDmgMax < 120).length;
    sustainTerm -= pureHealers * offenseTotal * 0.14;
  }

  const speedBonus = context.scene === 'farm' ? (avgSpd * 3.2 + Math.min(aoeCount, 4) * 850) : avgSpd * 0.5;
  const eventDropTerm = context.scene === 'event' ? eventDropRateSum * 180 * w.eventBoost : 0;
  const debuffCoverageBonus = (sceneCfg.requireDebuff && (effDefDown > 0 || effResDown > 0)) ? offenseTotal * 0.06 : 0;
  const finalScore = offenseTotal + sustainTerm + speedBonus + eventDropTerm + debuffCoverageBonus;

  const covered = [];
  const missing = [];
  if (effAtkUp > 0) covered.push(`${dominantDamageKind === 1 ? '物攻' : '魔攻'}UP(${Math.round(effAtkUp)}%)`);
  else missing.push(dominantDamageKind === 1 ? '全队物攻UP' : '全队魔攻UP');
  if (effElemUp > 0 || effAllDmgUp > 0) covered.push(`通用增伤(${Math.round(effElemUp + effAllDmgUp)}%)`);
  if (effBurstDmgUp > 0) covered.push(`神绊增伤(${Math.round(effBurstDmgUp)}%)`);
  if (effWeaponDmgUp > 0) covered.push(`武器/能力增伤(${Math.round(effWeaponDmgUp)}%)`);
  if (effDefDown > 0) covered.push(`降${dominantDamageKind === 1 ? '物防' : '魔防'}(${Math.round(effDefDown)}%)`);
  else if (sceneCfg.requireDebuff) missing.push(dominantDamageKind === 1 ? '降物防' : '降魔防');
  if (effResDown > 0) covered.push(`降耐(${Math.round(effResDown)}%)`);
  else if (sceneCfg.requireDebuff) missing.push('降属性耐性');
  if (effCritRate > 0 || effCritDmg > 0) covered.push('暴击/爆伤');
  if (effCharge > 0 || extraActionTotal > 0) covered.push('充能/再动');
  if (effEventTeamDmg > 0) covered.push(`活动全队增伤(${Math.round(effEventTeamDmg)}%)`);
  if (aoeHealMax > 0 || shieldMax > 0) covered.push(aoeHealMax > 0 ? '群奶续航' : '护盾减伤');
  if (cleanseTotal > 0) covered.push('驱散');

  return {
    score: Math.round(finalScore),
    totalPower: Math.round(totalPower),
    effectiveOffense: Math.round(offenseTotal),
    totalMultiplier: Number(totalMultiplier.toFixed(2)),
    dominantDamageKind,
    dominantAttr,
    attrPurityRatio: Number(attrPurityRatio.toFixed(2)),
    limitedCount,
    eventDropRateSum: Math.round(eventDropRateSum),
    eventTeamDmgUp: Math.round(effEventTeamDmg),
    covered,
    missing,
    hardWarnings,
    breakdown: {
      effAtkUp: Math.round(effAtkUp),
      effDmgUp: Math.round(effElemUp + effAllDmgUp),
      effBurstDmgUp: Math.round(effBurstDmgUp),
      effWeaponDmgUp: Math.round(effWeaponDmgUp),
      effDefDown: Math.round(effDefDown),
      effResDown: Math.round(effResDown),
      effVuln: Math.round(effVuln),
      effCritRate: Math.round(effCritRate),
      effCritDmg: Math.round(effCritDmg),
      aoeHealMax: Math.round(aoeHealMax),
      shieldMax: Math.round(shieldMax),
      effCharge: Math.round(effCharge),
      effEventTeamDmg: Math.round(effEventTeamDmg),
    },
  };
}

/**
 * 匹配主副神器：
 * - 神器不限物理/魔法；
 * - 主神器优先匹配同属性光环/场地；
 * - 副神器默认全属性按综合面板 + 破限/被动价值对比（同色有适度同色连击/EXCEED加成，但异色超高面板或破限神器可入副位！）；
 * - 若用户显式勾选 strictSameAttrSummons=true，则副神器也强制优先同属性。
 */
function summonPassives(s) {
  // 召唤动作尚未纳入排轴，不能把召唤后的效果当作开场光环。
  return parseSkillFeatures((s.skills || []).filter((sk) => !/召唤技|召喚技|召喚スキル/.test(sk.kind)));
}

function isMainSummon(s, idx) {
  return num(s.position, idx + 1) === 1;
}

function assignSummons(teamMembers, evalResult, allSummons, catalogMeta, options) {
  const maxSummons = 5;
  if (!Array.isArray(allSummons) || allSummons.length === 0) return [];

  const usePotential = options.mode === 'potential';
  const domAttr = evalResult.dominantAttr;
  const domDmg = evalResult.dominantDamageKind;
  const strictSameAttr = Boolean(options.strictSameAttrSummons);
  const needResDown = evalResult.breakdown.effResDown <= 0;
  const needDefDown = evalResult.breakdown.effDefDown <= 0;
  const needAtkUp = evalResult.breakdown.effAtkUp <= 0;

  const profiled = allSummons.map((s) => {
    const hasRealMax = Boolean(s.hasMaxStats !== false && s.maxStats && num(s.maxStats.total) > 0);
    const st = (usePotential && hasRealMax) ? s.maxStats : (s.stats || {});
    const stats = {
      hp: num(st.hp), atk: num(st.atk), matk: num(st.matk), def: num(st.def), mdef: num(st.mdef), spd: num(st.spd), mind: num(st.mind),
      total: num(st.total) || (num(st.hp) + num(st.atk) + num(st.matk) + num(st.def) + num(st.mdef) + num(st.spd)),
    };
    const feat = options.summonCache?.get(s) || summonPassives(s);
    options.summonCache?.set(s, feat);
    const gen = computeGenerationMultiplier(s, catalogMeta, options);
    const teamMatchOff = domDmg === 1 ? stats.atk : stats.matk;
    const summonStatBase = Math.max(stats.atk, stats.matk) * 0.45 + teamMatchOff * 0.55 + stats.total * 0.16;
    const sameAttr = domAttr > 0 && s.attr === domAttr;
    const capBonus = (feat.dmgCapUp + feat.weaponDmgCapUp + feat.burstDmgCapUp) * 35;

    let mainScore = summonStatBase + stats.spd * 2.5 + capBonus;
    if (sameAttr) mainScore *= 1.38;
    if (feat.hasTeamAura) mainScore += 1800;
    if (feat.hasFieldEffect) mainScore += 1400;
    if (needResDown && feat.elemResDown > 0) mainScore += 1600;
    if (needDefDown && (feat.defDown > 0 || feat.mdefDown > 0)) mainScore += 1400;
    if (needAtkUp && (feat.teamAtkUp > 0 || feat.teamMatkUp > 0)) mainScore += 1200;
    if (feat.teamElemDmgUp > 0 || feat.teamAllDmgUp > 0) mainScore += 900;
    if (options.scene === 'event' && num(s.eventDropRate) > 0) mainScore += num(s.eventDropRate) * 160;
    mainScore *= gen.factor;

    // 副神器全属性公平对比：同属性享 1.18x 同色连击/EXCEED 优势，但高面板或破限异色副神器完全可胜出！
    let subScore = summonStatBase * 1.15 + stats.spd * 2.8 + stats.hp * 0.15 + capBonus * 1.25;
    if (sameAttr) subScore *= 1.18;
    if (options.scene === 'event' && num(s.eventDropRate) > 0) subScore += num(s.eventDropRate) * 180;
    subScore *= gen.factor;

    return { ...s, stats, feat, gen, sameAttr, mainScore, subScore };
  });

  const sameAttrSummons = domAttr > 0 ? profiled.filter((s) => s.sameAttr) : profiled;

  const mainPool = strictSameAttr || sameAttrSummons.length > 0 ? sameAttrSummons : profiled;
  const byMain = mainPool.slice().sort((a, b) => b.mainScore - a.mainScore);
  const picked = [];
  const usedIds = new Set();

  if (byMain.length > 0) {
    picked.push({ ...byMain[0], position: 1, slotRole: '主神器' });
    usedIds.add(byMain[0].summonCd || byMain[0].summonId);
  }

  const subOrdered = (strictSameAttr ? sameAttrSummons : profiled).slice().sort((a, b) => b.subScore - a.subScore);

  for (const s of subOrdered) {
    if (picked.length >= maxSummons) break;
    const key = s.summonCd || s.summonId;
    if (usedIds.has(key)) continue;
    usedIds.add(key);
    picked.push({ ...s, position: picked.length + 1, slotRole: '副神器' });
  }

  return picked;
}

function parseEquipEntry(eq, domDmg) {
  const st = eq.stats || {};
  const stats = {
    hp: num(st.hp), atk: num(st.atk), matk: num(st.matk), def: num(st.def), mdef: num(st.mdef), spd: num(st.spd), mind: num(st.mind),
    total: num(st.total),
  };
  const feat = parseSkillFeatures(eq.skills || []);
  const allSkillText = (eq.skills || []).map((s) => `${s.name || ''} ${s.description || ''}`).join(' ');
  const isAttrLockedSkill = /(?:火|水|風|风|土|光|闇|暗)(?:属性|屬性)(?:の|的)?(?:味方|キャラ|魂友|ダメージ|傷害|伤害|攻撃|攻擊|耐性)/i.test(allSkillText);
  const universalBuffPower =
    (domDmg === 1 ? feat.teamAtkUp : feat.teamMatkUp) * 1.4 +
    feat.teamAllDmgUp * 1.4 +
    feat.teamBurstDmgUp * 1.0 +
    feat.teamCritRateUp * 0.9 +
    feat.teamCritDmgUp * 1.1 +
    feat.teamSpdUp * 1.0 +
    feat.charge * 1.1 +
    feat.extraAction * 35;
  const universalDebuffPower =
    (domDmg === 1 ? feat.defDown : feat.mdefDown) * 1.4 +
    feat.vulnUp * 1.4;
  const isUniversalUtility = !isAttrLockedSkill && (universalBuffPower >= 15 || universalDebuffPower >= 15);
  const utilityBadge = universalDebuffPower >= 15 ? '★破防' : (universalBuffPower >= 15 ? '★Buff' : '');
  const activeWeaponSkills = feat.parsedSkills.filter((p) => p.isWeaponActive || (!p.isPassive && p.isActiveCmd));
  const passiveWeaponSkills = feat.parsedSkills.filter((p) => p.isWeaponPassive || p.isPassive);

  return {
    ...eq,
    stats,
    feat,
    isAttrLockedSkill,
    universalBuffPower,
    universalDebuffPower,
    isUniversalUtility,
    utilityBadge,
    activeWeaponSkills,
    passiveWeaponSkills,
    key: eq.equipmentCd || `eq_${eq.equipmentId}_${Math.random()}`,
  };
}

function isWeaponMatched(eq, ch) {
  const wt = num(eq.weaponType, 0);
  if (wt <= 0) return false;
  if (Array.isArray(ch.weaponTypes) && ch.weaponTypes.length > 0) return ch.weaponTypes.includes(wt);
  return ch.weaponType > 0 && ch.weaponType === wt;
}

/**
 * 分配武器与排速（支持 preserveManualEquips：手动沙盒中只改一人或一件武器时，绝不自动篡改其余人的装备！）。
 */
function assignEquipmentsAndTuneSpeed(teamMembers, assignedSummons, allEquipments, evalResult, options) {
  const slotCount = clamp(num(options.equipSlotCount, 3), 1, 5);
  const domDmg = evalResult.dominantDamageKind;
  const buildStyle = options.buildStyle || 'hybrid';
  const equipList = Array.isArray(allEquipments) ? allEquipments : [];
  // 同一轮参考搜索内复用解析结果。单件装备的站位和得意加成在装配时复制。
  const parsedEquips = options.equipmentCache?.get(domDmg) || equipList.map((eq) => parseEquipEntry(eq, domDmg));
  options.equipmentCache?.set(domDmg, parsedEquips);
  const hardWarnings = [];
  const byCd = new Map();
  const duplicatePoolCds = new Set();
  for (const e of parsedEquips) {
    const rawCd = e && e.equipmentCd;
    const cdStr = (typeof rawCd === 'string' || (typeof rawCd === 'number' && Number.isFinite(rawCd) && rawCd !== 0))
      ? String(rawCd).trim()
      : '';
    if (!cdStr) continue;
    if (byCd.has(cdStr)) {
      duplicatePoolCds.add(cdStr);
      continue;
    }
    byCd.set(cdStr, e);
  }
  for (const dupCd of duplicatePoolCds) {
    hardWarnings.push(`武器库存存在重复 equipmentCd (${dupCd})，已忽略重复实例`);
  }

  const scoreEquipForChar = (eq, ch, speedBias = 0) => {
    const sameWeapon = isWeaponMatched(eq, ch);
    const sameAttr = ch.attr > 0 && eq.attr === ch.attr;
    const isDps = ch.actOrderGroup === 4;
    const isSupport = ch.actOrderGroup <= 2;
    const isHealer = ch.actOrderGroup === 3;
    const elemSkillActive = !eq.isAttrLockedSkill || sameAttr;
    const utilityBonus = (eq.universalBuffPower + eq.universalDebuffPower) * (isSupport ? 38 : (isHealer ? 30 : 20));

    let score = 0;
    if (isDps) {
      const off = ch.damageKind === 1 ? eq.stats.atk : eq.stats.matk;
      score += off * 2.25 + eq.stats.spd * (0.35 + speedBias) + eq.stats.hp * 0.1;
      if (elemSkillActive) {
        score += (eq.feat.selfAtkUp + eq.feat.selfMatkUp + eq.feat.selfDmgUp + eq.feat.teamElemDmgUp + eq.feat.teamCritDmgUp) * 20;
        if (buildStyle === 'weapon') {
          score += (eq.feat.weaponDmgCapUp + eq.feat.dmgCapUp) * 22 + (eq.feat.multiHit >= 2 ? 420 : 0);
        } else if (buildStyle === 'burst') {
          score += (eq.feat.burstDmgCapUp + eq.feat.dmgCapUp) * 22 + eq.feat.charge * 28;
        } else if (eq.feat.dmgCapUp > 0 || eq.feat.weaponDmgCapUp > 0 || eq.feat.burstDmgCapUp > 0) {
          score += 360;
        }
      }
      score += utilityBonus;
    } else if (isSupport) {
      const off = domDmg === 1 ? eq.stats.atk : eq.stats.matk;
      score += eq.stats.spd * (4.3 + speedBias) + off * 0.7 + eq.stats.hp * 0.35 + (eq.stats.def + eq.stats.mdef) * 0.6;
      score += eq.feat.charge * 24 + eq.feat.teamSpdUp * 26 + utilityBonus;
    } else if (isHealer) {
      score += eq.stats.hp * 0.55 + eq.stats.mind * 1.6 + (eq.stats.def + eq.stats.mdef) * 0.9 + eq.stats.spd * (1.8 + speedBias);
      score += eq.feat.heal * 20 + utilityBonus;
    } else {
      score += eq.stats.total * 0.4 + eq.stats.spd * (1.5 + speedBias) + utilityBonus;
    }

    if (sameWeapon) score *= 1.25;
    if (sameAttr) score *= 1.12;
    else if (eq.isUniversalUtility) score *= 1.10;
    score += num(eq.rarity, 3) * 40 + num(eq.evolutionCount, 0) * 35;
    return score;
  };

  const usedKeys = new Set();
  const equipsByCharId = new Map();
  for (const ch of teamMembers) equipsByCharId.set(ch.characterId, []);

  const customEquipsMap = options.customEquipsByCharId || null;
  const preserveManualEquips = Boolean(options.preserveManualEquips);

  // 1) 若提供了手动/原队装备映射：先严格按映射填装（保留空槽不自动乱补，除非显式要求 autoFillEmptyEquips）
  if (customEquipsMap) {
    for (const ch of teamMembers) {
      if (!Object.prototype.hasOwnProperty.call(customEquipsMap, ch.characterId)) continue;
      const cds = Array.isArray(customEquipsMap[ch.characterId]) ? customEquipsMap[ch.characterId] : [];
      const list = [];
      cds.slice(0, slotCount).forEach((cd, idx) => {
        const cdStr = (typeof cd === 'string' || (typeof cd === 'number' && Number.isFinite(cd) && cd !== 0))
          ? String(cd).trim()
          : '';
        if (!cd || !cdStr) {
          list.push(null); // 保留显式空槽
          return;
        }
        const found = byCd.get(cdStr);
        const foundKey = found ? String(found.key) : '';
        if (found && !usedKeys.has(foundKey)) {
          usedKeys.add(foundKey);
          list.push({ ...found, position: idx + 1, sameWeapon: isWeaponMatched(found, ch) });
        } else {
          if (found && usedKeys.has(foundKey)) {
            hardWarnings.push(`武器「${found.zhName || found.name || cdStr}」(${cdStr}) 存在重复 equipmentCd 冲突，已跳过重复槽位`);
          }
          list.push(null);
        }
      });
      equipsByCharId.set(ch.characterId, list);
    }
  }

  // 2) 仅对尚未配置映射的角色（或非保留模式下）执行自动分配
  if (!preserveManualEquips) {
    const allocOrder = teamMembers
      .filter((ch) => !customEquipsMap || !Object.prototype.hasOwnProperty.call(customEquipsMap, ch.characterId))
      .sort((a, b) => {
        const prio = (m) => (m.actOrderGroup === 4 ? 1 : (m.actOrderGroup === 1 ? 2 : (m.actOrderGroup === 2 ? 3 : 4)));
        return prio(a) - prio(b) || b.singleDpsRaw - a.singleDpsRaw;
      });

    for (let slot = 0; slot < slotCount; slot++) {
      for (const ch of allocOrder) {
        let bestEq = null;
        let bestScore = -1;
        for (const eq of parsedEquips) {
          if (usedKeys.has(String(eq.key))) continue;
          const sc = scoreEquipForChar(eq, ch, 0);
          if (sc > bestScore) { bestScore = sc; bestEq = eq; }
        }
        if (bestEq) {
          usedKeys.add(String(bestEq.key));
          equipsByCharId.get(ch.characterId).push({ ...bestEq, position: slot + 1, sameWeapon: isWeaponMatched(bestEq, ch) });
        }
      }
    }
  }

  const summonSpdBonus = Math.round(
    assignedSummons.reduce((acc, s, idx) => acc + s.stats.spd * (isMainSummon(s, idx) ? 0.2 : 0.1), 0) * 0.2
  );
  const getCharNonNullEquips = (ch) => (equipsByCharId.get(ch.characterId) || []).filter(Boolean);
  const getEquipSpd = (ch) => Math.round(getCharNonNullEquips(ch).reduce((acc, e) => acc + e.stats.spd, 0));
  const computeFinalSpeed = (ch) => Math.round(ch.stats.spd + getEquipSpd(ch) + summonSpdBonus);

  // 3) 仅在自动参考配队时执行自动排速微调（手动沙盒绝不擅自改动玩家已配武器！）
  const activeSupports = teamMembers.filter((m) => m.actOrderGroup <= 2);
  const dpsList = teamMembers.filter((m) => m.actOrderGroup === 4);
  let speedTunedCount = 0;
  const allowAutoTune = !customEquipsMap && !preserveManualEquips;

  for (let round = 0; round < (allowAutoTune ? 2 : 0); round++) {
    if (activeSupports.length === 0 || dpsList.length === 0) break;
    const slowestSup = activeSupports.slice().sort((a, b) => computeFinalSpeed(a) - computeFinalSpeed(b))[0];
    const fastestDps = dpsList.slice().sort((a, b) => computeFinalSpeed(b) - computeFinalSpeed(a))[0];
    if (computeFinalSpeed(slowestSup) > computeFinalSpeed(fastestDps)) break;

    let improved = false;
    const supEqs = equipsByCharId.get(slowestSup.characterId) || [];
    if (supEqs.length > 0) {
      let minSpdIdx = -1;
      for (let i = 0; i < supEqs.length; i++) {
        if (!supEqs[i]) continue;
        if (minSpdIdx < 0 || supEqs[i].stats.spd < supEqs[minSpdIdx].stats.spd) minSpdIdx = i;
      }
      if (minSpdIdx >= 0) {
        const oldEq = supEqs[minSpdIdx];
        let bestFree = null;
        for (const eq of parsedEquips) {
          if (usedKeys.has(String(eq.key))) continue;
          if (eq.stats.spd > oldEq.stats.spd + 8 && (!bestFree || eq.stats.spd > bestFree.stats.spd)) bestFree = eq;
        }
        if (bestFree) {
          usedKeys.delete(String(oldEq.key));
          usedKeys.add(String(bestFree.key));
          supEqs[minSpdIdx] = { ...bestFree, position: oldEq.position, sameWeapon: isWeaponMatched(bestFree, slowestSup) };
          speedTunedCount++;
          improved = true;
        }
      }
    }
    if (!improved) break;
  }

  const verifiedMap = options.verifiedSpdByCharId || null;
  const turnOrder = teamMembers
    .map((ch) => {
      const equipSpd = getEquipSpd(ch);
      const estFinalSpd = Math.round(ch.stats.spd + equipSpd + summonSpdBonus);
      const verifiedSpd = verifiedMap && verifiedMap[ch.characterId] > 0 ? Math.round(verifiedMap[ch.characterId]) : 0;
      const finalSpd = verifiedSpd > 0 ? verifiedSpd : estFinalSpd;
      return {
        characterId: ch.characterId,
        name: ch.name,
        zhName: ch.zhName || '',
        actOrderGroup: ch.actOrderGroup,
        needsActiveFirstDebuff: ch.needsActiveFirstDebuff,
        needsActiveFirstBuff: ch.needsActiveFirstBuff,
        hasPassiveBuff: ch.feat.passiveTeamBuff > 0,
        baseSpd: Math.round(ch.stats.spd),
        equipSpd,
        summonSpd: summonSpdBonus,
        finalSpd,
        speedSource: verifiedSpd > 0 ? 'verified' : 'estimated',
      };
    })
    .sort((a, b) => b.finalSpd - a.finalSpd || a.actOrderGroup - b.actOrderGroup);

  const speedWarnings = [];
  const firstDpsIdx = turnOrder.findIndex((t) => t.actOrderGroup === 4);
  if (firstDpsIdx >= 0) {
    const firstDps = turnOrder[firstDpsIdx];
    const dpsName = firstDps.zhName || firstDps.name;
    for (let i = firstDpsIdx + 1; i < turnOrder.length; i++) {
      const behind = turnOrder[i];
      if (behind.actOrderGroup <= 2) {
        const needAdd = firstDps.finalSpd - behind.finalSpd + 1;
        const behindName = behind.zhName || behind.name;
        const reasonTag = behind.needsActiveFirstDebuff ? '主动破防' : '主动增伤';
        speedWarnings.push(
          `「${dpsName}」(${firstDps.finalSpd}速) 快于需首回合${reasonTag}的「${behindName}」(${behind.finalSpd}速)，若要早于其出手需补 +${needAdd} 速（目标 ${firstDps.finalSpd + 1}）`
        );
      }
    }
  }

  return {
    equipsByCharId,
    turnOrder,
    speedWarnings,
    hardWarnings,
    speedTunedCount,
    parsedEquips,
  };
}

function getAttrCounterFactor(attackerAttr, bossAttr) {
  const a = num(attackerAttr, 0);
  const b = num(bossAttr, 0);
  if (!a || !b) return 1.0;
  const strongAgainst = { 1: 3, 3: 4, 4: 2, 2: 1, 5: 6, 6: 5 };
  const weakAgainst = { 1: 2, 2: 4, 4: 3, 3: 1 };
  if (strongAgainst[a] === b) return 1.5;
  if (weakAgainst[a] === b) return 0.75;
  return 1.0;
}

/**
 * 为角色构建排轴可选行动列表（普攻 + 神绊必杀 + 角色主动技 + 已装配主动武器技）。
 */
function buildAvailableActions(ch, eqs) {
  const actions = [];

  // 1) 神绊必杀
  const burstSkill = ch.feat.parsedSkills.find((p) => p.isBurst) || null;
  actions.push({
    id: 'burst',
    label: burstSkill ? `★ 神绊：${burstSkill.name}` : '★ 神绊必杀',
    source: '神绊技能',
    requiresGauge: 100,
    ct: 0,
    isBurst: true,
    isWeaponAction: false,
    isDamage: burstSkill ? burstSkill.isDamage : true,
    perHitPct: burstSkill ? burstSkill.perHitPct : 360,
    hitCount: burstSkill ? Math.max(1, burstSkill.hitCount) : 1,
    parsed: burstSkill || { duration: 3 },
    description: burstSkill ? burstSkill.description : '消耗100能量释放神绊必杀',
  });

  // 2) 角色自身主动技
  let activeIdx = 0;
  for (const p of ch.feat.parsedSkills) {
    if (!p.isActiveCmd || p.isBurst) continue;
    activeIdx++;
    actions.push({
      id: `skill_${activeIdx}`,
      label: `技能${activeIdx}：${p.name || '主动技'}${p.ct > 0 ? ` (CT${p.ct})` : ''}`,
      source: '角色主动技',
      requiresGauge: 0,
      ct: p.ct || 3,
      isBurst: false,
      isWeaponAction: false,
      isDamage: p.isDamage,
      perHitPct: p.perHitPct,
      hitCount: Math.max(1, p.hitCount),
      parsed: p,
      description: p.description,
    });
  }

  // 3) 已装配武器的主动武器技（严格按武器槽序，未释放绝不提前生效！）
  (eqs || []).forEach((e, idx) => {
    if (!e) return;
    const eqName = e.zhName || e.name;
    const activeSk = (e.activeWeaponSkills && e.activeWeaponSkills[0]) || null;
    if (activeSk) {
      actions.push({
        id: `weapon_${idx + 1}`,
        label: `武器${idx + 1}：${eqName}${activeSk.ct > 0 ? ` (CT${activeSk.ct})` : ''}`,
        source: `武器槽${idx + 1}`,
        requiresGauge: 0,
        ct: activeSk.ct || 2,
        isBurst: false,
        isWeaponAction: true,
        sameWeapon: Boolean(e.sameWeapon),
        weaponAttr: e.attr || 0,
        isDamage: activeSk.isDamage,
        perHitPct: activeSk.perHitPct,
        hitCount: Math.max(1, activeSk.hitCount),
        parsed: activeSk,
        description: activeSk.description,
      });
    } else {
      // 无显式主动描述的武器提供标准武器攻击选项，供武器流排轴对比
      actions.push({
        id: `weapon_${idx + 1}`,
        label: `武器${idx + 1}：${eqName}（武器技）`,
        source: `武器槽${idx + 1}`,
        requiresGauge: 0,
        ct: 2,
        isBurst: false,
        isWeaponAction: true,
        sameWeapon: Boolean(e.sameWeapon),
        weaponAttr: e.attr || 0,
        isDamage: true,
        perHitPct: e.sameWeapon ? 185 : 150,
        hitCount: 1,
        parsed: { duration: 2 },
        description: (e.skills && e.skills[0] && e.skills[0].description) || '使用该槽位武器攻击',
      });
    }
  });

  // 4) 普通攻击
  actions.push({
    id: 'normal',
    label: '普通攻击',
    source: '普攻',
    requiresGauge: 0,
    ct: 0,
    isBurst: false,
    isWeaponAction: false,
    isDamage: true,
    perHitPct: 100,
    hitCount: 1,
    parsed: { duration: 0 },
    description: '常规普通攻击并积累神绊能量',
  });

  return actions;
}

/**
 * 组装单套完整方案（严格区分被动武器与主动武器、记录双口径面板与每名角色的可选排轴动作）。
 */
function materializePlan(planId, label, positionedChars, assignedSummons, rawEquips, profiledChars, opts, extraOpts = {}) {
  const initEval = evaluateTeam(positionedChars, opts);
  const domDmg = initEval.dominantDamageKind;
  const slotCount = clamp(num(opts.equipSlotCount, 3), 1, 5);

  const equipResult = assignEquipmentsAndTuneSpeed(positionedChars, assignedSummons, rawEquips, initEval, {
    ...opts,
    customEquipsByCharId: extraOpts.customEquipsByCharId || null,
    preserveManualEquips: Boolean(extraOpts.preserveManualEquips),
    verifiedSpdByCharId: extraOpts.verifiedSpdByCharId || null,
  });

  // 仅合并「主副神器被动/光环」和「武器被动」到开场/常驻乘区；主动武器技绝不提前并入！
  const extraPassiveFeats = [];
  let summonCapUp = 0;
  let summonWeaponCap = 0;
  let summonBurstCap = 0;
  let sameAttrSummonCount = 0;
  for (let i = 0; i < assignedSummons.length; i++) {
    const s = assignedSummons[i];
    if (initEval.dominantAttr && s.attr === initEval.dominantAttr) sameAttrSummonCount++;
    if (s.feat) {
      if (isMainSummon(s, i)) extraPassiveFeats.push(s.feat);
      // 副神器破限/被动仅在已解锁/有效时计入上限参考
      summonCapUp += s.feat.dmgCapUp;
      summonWeaponCap += s.feat.weaponDmgCapUp;
      summonBurstCap += s.feat.burstDmgCapUp;
    }
  }
  for (const ch of positionedChars) {
    const eqs = (equipResult.equipsByCharId.get(ch.characterId) || []).filter(Boolean);
    for (const e of eqs) {
      if (e.passiveWeaponSkills && e.passiveWeaponSkills.length > 0 && (!e.isAttrLockedSkill || e.attr === ch.attr)) {
        extraPassiveFeats.push(parseSkillFeatures(e.passiveWeaponSkills));
      }
    }
  }
  const ev = evaluateTeam(positionedChars, opts, extraPassiveFeats);

  const summonOffContrib = Math.round(
    assignedSummons.reduce((acc, s, idx) => {
      const sOff = domDmg === 1 ? num(s.stats && s.stats.atk) : num(s.stats && s.stats.matk);
      // 同色神器享 1.15x 同色白值协同，异色副神器按 1.0x 计算（诚实体现同色代价）
      const colorFactor = (!ev.dominantAttr || s.attr === ev.dominantAttr) ? 1.15 : 1.0;
      return acc + sOff * colorFactor * (isMainSummon(s, idx) ? 0.28 : 0.14);
    }, 0)
  );
  const summonPowerSum = assignedSummons.reduce((acc, s) => acc + num(s.stats && s.stats.total), 0);

  let equipPowerSum = 0;
  let teamEffectiveOffSum = 0;
  const deckEquipments = [];
  const upgradeHints = [];
  const unverifiedItems = [];

  const charSummaries = positionedChars.map((ch) => {
    const rawEqSlots = equipResult.equipsByCharId.get(ch.characterId) || [];
    const paddedSlots = [];
    for (let i = 0; i < slotCount; i++) paddedSlots.push(rawEqSlots[i] || null);

    let equipOffContrib = 0;
    const passive = parseSkillFeatures(ch.feat.parsedSkills.filter((a) => a.isPassive));
    let equipPassiveDmgPct = 0;
    let equipWeaponDmg = 0;
    let equipBurstDmg = 0;
    let equipCap = 0;
    let equipWeaponCapUp = 0;
    let equipBurstCapUp = 0;
    const opening = ch.feat.parsedSkills.filter((a) => a.openingCharge > 0);

    for (let i = 0; i < paddedSlots.length; i++) {
      const e = paddedSlots[i];
      if (!e) continue;
      equipPowerSum += e.stats.total;
      const eOff = domDmg === 1 ? e.stats.atk : e.stats.matk;
      equipOffContrib += Math.round(eOff * (e.sameWeapon ? 1.2 : 1.0));
      if (!e.isAttrLockedSkill || e.attr === ch.attr) {
        const pf = parseSkillFeatures(e.passiveWeaponSkills || []);
        equipPassiveDmgPct += pf.selfDmgUp + (domDmg === 1 ? pf.selfAtkUp : pf.selfMatkUp);
        equipWeaponDmg += pf.selfWeaponDmgUp;
        equipBurstDmg += pf.selfBurstDmgUp;
        equipCap += pf.dmgCapUp;
        equipWeaponCapUp += pf.weaponDmgCapUp + pf.dmgCapUp;
        equipBurstCapUp += pf.burstDmgCapUp + pf.dmgCapUp;
        opening.push(...pf.parsedSkills.filter((a) => a.openingCharge > 0));
      }
      deckEquipments.push({
        characterId: ch.characterId,
        characterCd: ch.characterCd || '',
        equipmentId: e.equipmentId,
        equipmentCd: e.equipmentCd || '',
        position: i + 1,
        name: e.name,
        zhName: e.zhName || '',
        iconPath: e.iconPath || '',
        attr: e.attr || 0,
        atk: e.stats.atk,
        matk: e.stats.matk,
        spd: e.stats.spd,
        sameWeapon: Boolean(e.sameWeapon),
        utilityBadge: e.utilityBadge || '',
      });
    }

    const baseOffStat = domDmg === 1 ? ch.stats.atk : ch.stats.matk;
    const effectiveOffStat = Math.max(100, Math.round(baseOffStat + equipOffContrib + summonOffContrib));
    teamEffectiveOffSum += effectiveOffStat;
    const turnInfo = equipResult.turnOrder.find((t) => t.characterId === ch.characterId);
    const availableActions = buildAvailableActions(ch, paddedSlots);
    if (!ch.feat.parsedSkills.some((a) => a.isBurst)) {
      unverifiedItems.push('「' + (ch.zhName || ch.name) + '」未读取到神绊技能，暂按 360% 单段估算');
    }

    if (ch.eventBonusNote) {
      unverifiedItems.push(`活动加成待核实：「${ch.zhName || ch.name}」${ch.eventBonusNote}`);
    }
    if (opts.mode === 'potential' && !ch.hasRealMaxStats) {
      unverifiedItems.push(`「${ch.zhName || ch.name}」缺少满练度模型，暂按当前面板估算`);
    } else if (opts.mode === 'potential') {
      const lv = num(ch.level, 1);
      const maxLv = Math.max(num(ch.maxLevel, 80), 40);
      if (lv < maxLv * 0.85) {
        const curOff = domDmg === 1 ? num(ch.rawStats.atk) : num(ch.rawStats.matk);
        const gainPct = curOff > 0 ? Math.round(((baseOffStat - curOff) / curOff) * 100) : 0;
        upgradeHints.push(`「${ch.zhName || ch.name}」Lv.${lv}/${maxLv}，拉满自身有效攻/魔预计 +${gainPct}%`);
      }
    }

    return {
      characterId: ch.characterId,
      characterCd: ch.characterCd || '',
      position: ch.position,
      locked: Boolean(ch.locked),
      name: ch.name,
      zhName: ch.zhName || '',
      iconPath: ch.iconPath || '',
      attr: ch.attr,
      attrName: ATTR_NAMES[ch.attr] || '无',
      rarity: ch.rarity,
      level: ch.level,
      maxLevel: ch.maxLevel,
      hasRealMaxStats: ch.hasRealMaxStats,
      weaponTypes: ch.weaponTypes,
      actOrderGroup: ch.actOrderGroup,
      damageKind: ch.damageKind,
      damageKindLabel: ch.damageKind === 1 ? '物理' : '魔法',
      badge: ch.gen.badge,
      tags: ch.feat.tags.slice(0, 4),
      skills: (ch.skills || []).map((s) => ({ kind: s.kind, name: s.name, description: s.description, ct: s.ct || 0 })),
      ringSlots: Array.isArray(ch.ringSlots) ? ch.ringSlots : [],
      eventDropRate: ch.eventDropRate,
      eventTeamDmgUp: num(ch.eventTeamDmgUp),
      eventSelfDmgUp: num(ch.eventSelfDmgUp),
      totalPower: ch.stats.total,
      baseOffStat: Math.round(baseOffStat),
      equipOffStat: Math.round(equipOffContrib),
      summonOffStat: Math.round(summonOffContrib),
      effectiveOffStat,
      combatProfile: {
        singleDmgMax: ch.feat.singleDmgMax,
        singlePerHitPct: ch.feat.singlePerHitPct,
        singleHitCount: ch.feat.singleHitCount,
        aoeDmgMax: ch.feat.aoeDmgMax,
        multiHit: ch.feat.multiHit,
        chase: ch.feat.chase,
        ignoreDef: passive.ignoreDef,
        dmgCapUp: passive.dmgCapUp + equipCap + summonCapUp,
        weaponDmgCapUp: passive.dmgCapUp + passive.weaponDmgCapUp + equipWeaponCapUp + summonCapUp + summonWeaponCap,
        burstDmgCapUp: passive.dmgCapUp + passive.burstDmgCapUp + equipBurstCapUp + summonCapUp + summonBurstCap,
        selfBuffPct: (domDmg === 1 ? passive.selfAtkUp : passive.selfMatkUp) + passive.selfDmgUp + equipPassiveDmgPct,
        selfBurstDmgUp: passive.selfBurstDmgUp + equipBurstDmg,
        selfWeaponDmgUp: passive.selfWeaponDmgUp + equipWeaponDmg,
        openingCharge: opening.reduce((sum, a) => sum + num(a.selfCharge), 0),
        partyOpeningCharge: opening.reduce((sum, a) => sum + num(a.partyCharge), 0),
        teamCharge: ch.feat.charge,
        needsActiveFirstDebuff: ch.needsActiveFirstDebuff,
        needsActiveFirstBuff: ch.needsActiveFirstBuff,
        hasPassiveBuff: ch.feat.passiveTeamBuff > 0,
        eventSelfDmgUp: num(ch.eventSelfDmgUp),
      },
      availableActions,
      baseSpd: turnInfo ? turnInfo.baseSpd : ch.stats.spd,
      equipSpd: turnInfo ? turnInfo.equipSpd : 0,
      summonSpd: turnInfo ? turnInfo.summonSpd : 0,
      finalSpd: turnInfo ? turnInfo.finalSpd : ch.stats.spd,
      speedSource: turnInfo ? turnInfo.speedSource : 'estimated',
      equipCount: paddedSlots.filter(Boolean).length,
      equips: paddedSlots.map((e, i) => (
        e
          ? {
              equipmentId: e.equipmentId,
              equipmentCd: e.equipmentCd || '',
              position: i + 1,
              name: e.name,
              zhName: e.zhName || '',
              iconPath: e.iconPath || '',
              attr: e.attr || 0,
              attrName: ATTR_NAMES[e.attr] || '无',
              atk: e.stats.atk,
              matk: e.stats.matk,
              spd: e.stats.spd,
              sameWeapon: Boolean(e.sameWeapon),
              utilityBadge: e.utilityBadge || '',
              skills: (e.skills || []).map((s) => ({ kind: s.kind, name: s.name, description: s.description, ct: s.ct || 0 })),
            }
          : null
      )),
    };
  });

  const estTotalPower = Math.round(ev.totalPower + summonPowerSum + equipPowerSum);
  const dmgLabel = ev.dominantDamageKind === 1 ? '物理' : '魔法';
  const attrLabel = ev.dominantAttr ? `${ATTR_NAMES[ev.dominantAttr]}属性` : '混色';
  const offColorSummons = assignedSummons.filter((s) => ev.dominantAttr && s.attr !== ev.dominantAttr).length;

  const reasons = [
    `${attrLabel}${dmgLabel}组合（属性纯度 ${Math.round(ev.attrPurityRatio * 100)}%），常驻/角色乘区 ×${ev.totalMultiplier}，全队有效${dmgLabel === '物理' ? '物攻' : '魔攻'} ${teamEffectiveOffSum.toLocaleString()}`,
  ];
  if (ev.covered.length > 0) reasons.push(`常驻及角色乘区覆盖：${ev.covered.join(' + ')}`);
  if (ev.missing.length > 0) reasons.push(`缺失乘区：${ev.missing.join('、')}`);
  if (offColorSummons > 0) {
    reasons.push(`神器构成：同色 ${sameAttrSummonCount} 件 + 跨属性副神器 ${offColorSummons} 件（已扣除跨属性同色白值加成）`);
  }
  if (ev.eventDropRateSum > 0) {
    reasons.push(`活动掉落/积分加成合计 +${ev.eventDropRateSum}%（独立展示，不计入战斗输出指数）`);
  }

  const hardWarnings = [
    ...(ev.hardWarnings || []),
    ...(equipResult.hardWarnings || []),
    ...(Array.isArray(extraOpts.extraHardWarnings) ? extraOpts.extraHardWarnings : []),
  ];
  if (positionedChars.length && positionedChars.length < 5) hardWarnings.push(`当前阵容还有 ${5 - positionedChars.length} 个魂友空位`);
  if (opts.strictSameAttrSummons && assignedSummons.length < 5 && positionedChars.length) {
    hardWarnings.push(`当前阵容还有 ${5 - assignedSummons.length} 个神器空位，自动分配只使用同色神器`);
  }
  const planObj = {
    planId,
    label,
    scene: opts.scene,
    buildStyle: opts.buildStyle || 'hybrid',
    mode: opts.mode,
    score: ev.score,
    estTotalPower,
    teamEffectiveOffSum,
    totalMultiplier: ev.totalMultiplier,
    dominantAttr: ev.dominantAttr,
    dominantAttrName: ATTR_NAMES[ev.dominantAttr] || '混色',
    dominantDamageKind: ev.dominantDamageKind,
    dominantDamageLabel: dmgLabel,
    covered: ev.covered,
    missing: ev.missing,
    breakdown: ev.breakdown,
    eventDropRateSum: ev.eventDropRateSum,
    eventTeamDmgUp: ev.eventTeamDmgUp,
    hardWarnings,
    unverifiedItems,
    reasons,
    upgradeHints,
    speedWarnings: equipResult.speedWarnings,
    turnOrder: equipResult.turnOrder,
    characters: charSummaries,
    summons: assignedSummons.map((s) => ({
      summonId: s.summonId,
      summonCd: s.summonCd || '',
      position: s.position,
      slotRole: s.slotRole,
      name: s.name,
      zhName: s.zhName || '',
      iconPath: s.iconPath || '',
      attr: s.attr,
      attrName: ATTR_NAMES[s.attr] || '无',
      sameAttr: Boolean(!ev.dominantAttr || s.attr === ev.dominantAttr),
      badge: s.gen ? s.gen.badge : '',
      skills: (s.skills || []).map((sk) => ({ kind: sk.kind, name: sk.name, description: sk.description, ct: sk.ct || 0 })),
      ringSlots: Array.isArray(s.ringSlots) ? s.ringSlots : [],
      atk: s.stats ? s.stats.atk : 0,
      matk: s.stats ? s.stats.matk : 0,
      spd: s.stats ? s.stats.spd : 0,
      totalPower: s.stats ? s.stats.total : 0,
    })),
    equipments: deckEquipments,
    writePayload: {
      characters: charSummaries.map((c) => ({ characterCd: c.characterCd, characterId: c.characterId, position: c.position })),
      summons: assignedSummons.map((s) => ({ summonCd: s.summonCd || '', summonId: s.summonId, position: s.position })),
      equipments: deckEquipments.map((e) => ({
        characterCd: e.characterCd,
        characterId: e.characterId,
        equipmentCd: e.equipmentCd,
        equipmentId: e.equipmentId,
        position: e.position,
      })),
    },
  };

  if (extraOpts.bossConfig) {
    planObj.simulation = simulateBossBattle(planObj, extraOpts.bossConfig);
  }
  return planObj;
}

/**
 * 逐回合排轴与 Boss 模拟引擎：
 * - 支持自动预览（按流派 weapon/burst/hybrid）与手动排轴（turnPlan 指定每回合每人技能/武器）；
 * - 严格按每段倍率 × 段数结算，并计算单段上限（未触顶时破限收益严格为 0）；
 * - 主动武器只在被释放的那一回合起才施加 Buff/破防，绝不提前生效；
 * - 神绊专属增伤只作用于神绊动作，武器流增伤/上限只作用于武器动作；
 * - 活动全队增伤作用于受益攻击，活动掉落加成绝不计入伤害；
 * - 手动排轴遇到冷却未完或能量不足时给出明确冲突原因，绝不偷偷替换动作。
 */
function simulateBossBattle(plan, boss = {}) {
  if (!plan || !Array.isArray(plan.characters) || plan.characters.length === 0) {
    return {
      bossName: '木桩 Boss', bossAttr: 0, bossAttrName: '无',
      totalEstDamage: 0, firstTurnDamage: 0, avgTurnDamage: 0, peakTurnDamage: 0, peakTurn: 0,
      targetHp: 0, killTurn: null, overkillDamage: 0,
      burstCount: 0, totalHitCount: 0,
      turnsCount: 0, counterLabel: '无阵容', risks: [], turns: [], conflicts: [], defaultTurnPlan: {},
    };
  }

  const bossAttr = clamp(num(boss.attr, 0), 0, 6);
  const enemyCount = Math.trunc(clamp(num(boss.enemyCount, 1), 1, 5));
  const bossName = String(boss.name || (bossAttr ? `${ATTR_NAMES[bossAttr]}属性目标` : '无属性木桩'));
  const defLevel = boss.defLevel || 'normal';
  const defMitigation = defLevel === 'extreme' ? 0.62 : (defLevel === 'high' ? 0.78 : 1.0);
  const turnsCount = Math.trunc(clamp(num(boss.turns, 5), 1, 10));
  const targetHp = Math.max(0, num(boss.targetHp, 0));
  const aoePressure = boss.aoePressure || 'mid';
  const buildStyle = boss.buildStyle || plan.buildStyle || 'hybrid';
  const turnPlan = (boss.turnPlan && typeof boss.turnPlan === 'object') ? boss.turnPlan : {};
  const domDmg = num(plan.dominantDamageKind, 1);

  // 合理定标单段伤害上限基准（常规主动/武器技 120,000，神绊必杀 320,000；若显式传入 boss.perHitCap 则按传入值）
  const explicitCap = num(boss.perHitCap, 0);
  const defaultSkillCap = explicitCap > 0 ? explicitCap : 120000;
  const defaultBurstCap = explicitCap > 0 ? explicitCap : 320000;

  const order = Array.isArray(plan.turnOrder) && plan.turnOrder.length > 0
    ? plan.turnOrder
    : plan.characters.map((c) => ({
        characterId: c.characterId,
        name: c.name,
        zhName: c.zhName || '',
        actOrderGroup: num(c.actOrderGroup, 4),
        finalSpd: num(c.finalSpd, 200),
      }));
  const charMap = new Map(plan.characters.map((c) => [c.characterId, c]));

  let advantageCount = 0;
  let disadvantageCount = 0;
  for (const c of plan.characters) {
    const f = getAttrCounterFactor(c.attr, bossAttr);
    if (f > 1.05) advantageCount++;
    else if (f < 0.95) disadvantageCount++;
  }
  const counterLabel = bossAttr
    ? (advantageCount >= 3 ? `克制优势（${advantageCount}/${plan.characters.length} 人 1.5×）`
      : disadvantageCount >= 2 ? `被克风险（${disadvantageCount} 人 0.75×）`
      : '属性中立')
    : '无属性木桩';

  const summonFallbackOff = Array.isArray(plan.summons)
    ? plan.summons.reduce((acc, s, idx) => acc + (domDmg === 1 ? num(s.atk) : num(s.matk)) * (isMainSummon(s, idx) ? 0.28 : 0.14), 0)
    : 0;

  const getCharEffectiveOff = (c) => {
    if (num(c.effectiveOffStat) > 0) return num(c.effectiveOffStat);
    const baseOff = domDmg === 1 ? num(c.baseOffStat || c.atk) : num(c.baseOffStat || c.matk);
    const eqOff = Array.isArray(c.equips)
      ? c.equips.filter(Boolean).reduce((acc, e) => acc + (domDmg === 1 ? num(e.atk) : num(e.matk)), 0)
      : num(c.equipOffStat);
    const sumOff = num(c.summonOffStat) || summonFallbackOff;
    if (baseOff + eqOff + sumOff > 0) return Math.round(baseOff + eqOff + sumOff);
    return Math.round(Math.max(num(c.totalPower, 3000) * 0.35 + eqOff + sumOff, 500));
  };

  // 初始化角色能量、技能冷却表
  const gaugeByChar = new Map();
  const cooldownsByChar = new Map(); // charId -> Map<actionId, remainTurns>
  const teamOpeningCharge = plan.characters.reduce((acc, c) => acc + num(c.combatProfile && c.combatProfile.partyOpeningCharge), 0);
  for (const c of plan.characters) {
    const selfOpen = num(c.combatProfile && c.combatProfile.openingCharge, 0);
    gaugeByChar.set(c.characterId, clamp(Math.round(selfOpen + teamOpeningCharge), 0, 100));
    cooldownsByChar.set(c.characterId, new Map());
  }

  // 实时战场状态（开场仅加载被动/光环与活动全队增伤；主动技能与主动武器技必须等释放后才叠加！）
  const activeBuffs = []; // { type, value, remain, source }
  const activeDebuffs = []; // { type, value, remain, source }

  const pushEffect = (list, type, value, remain, source) => {
    if (value <= 0 || remain <= 0) return;
    list.push({ type, value, remain, source });
  };

  // 开场装载被动光环与活动全队战斗增伤（绝不装载掉落加成！）
  for (const c of plan.characters) {
    if (num(c.eventTeamDmgUp) > 0) {
      pushEffect(activeBuffs, 'eventTeamDmg', num(c.eventTeamDmgUp), 99, `${c.zhName || c.name}·活动全队增伤`);
    }
    const pf = parseSkillFeatures((c.skills || []).filter((s) => /被动|被動|パッシブ|passive/i.test(String(s.kind || '')) || /バトル開始時|戦闘開始時|开场|開場/.test(String(s.description || ''))));
    const atkVal = domDmg === 1 ? pf.teamAtkUp : pf.teamMatkUp;
    if (atkVal > 0) pushEffect(activeBuffs, 'atkUp', atkVal, 99, `${c.zhName || c.name}·被动`);
    if (pf.teamElemDmgUp + pf.teamAllDmgUp > 0) pushEffect(activeBuffs, 'dmgUp', pf.teamElemDmgUp + pf.teamAllDmgUp, 99, `${c.zhName || c.name}·被动`);
    if (pf.teamBurstDmgUp > 0) pushEffect(activeBuffs, 'burstDmgUp', pf.teamBurstDmgUp, 99, `${c.zhName || c.name}·被动`);
    if (pf.teamWeaponDmgUp > 0) pushEffect(activeBuffs, 'weaponDmgUp', pf.teamWeaponDmgUp, 99, `${c.zhName || c.name}·被动`);
    if (pf.teamCritDmgUp > 0) pushEffect(activeBuffs, 'critDmg', pf.teamCritDmgUp, 99, `${c.zhName || c.name}·被动`);
  }
  // 主神器开场被动
  const ms = Array.isArray(plan.summons) && plan.summons.find(isMainSummon);
  if (ms) {
    const sf = summonPassives(ms);
    const sAtk = domDmg === 1 ? sf.teamAtkUp : sf.teamMatkUp;
    if (sAtk > 0) pushEffect(activeBuffs, 'atkUp', sAtk, 99, `主神器·${ms.zhName || ms.name}`);
    if (sf.teamElemDmgUp + sf.teamAllDmgUp > 0) pushEffect(activeBuffs, 'dmgUp', sf.teamElemDmgUp + sf.teamAllDmgUp, 99, `主神器·${ms.zhName || ms.name}`);
    if (sf.elemResDown > 0) pushEffect(activeDebuffs, 'resDown', sf.elemResDown, 99, `主神器场地`);
  }

  const getActiveSum = (list, type) => stackDiminishing(list.filter((e) => e.type === type && e.remain > 0).map((e) => e.value));

  // 自动预览选技规则（按流派与冷却/能量）
  const pickAutoAction = (c, actions, curGauge, cdMap) => {
    const usable = actions.filter((a) => {
      if (a.requiresGauge > 0 && curGauge < a.requiresGauge) return false;
      if ((cdMap.get(a.id) || 0) > 0) return false;
      return true;
    });
    if (usable.length === 0) return actions[actions.length - 1]; // fallback normal

    // 若当前尚未上破防或增伤，先放带破防/全队增伤的可用主动技
    const curDefDown = getActiveSum(activeDebuffs, 'defDown') + getActiveSum(activeDebuffs, 'resDown');
    const curAtkUp = getActiveSum(activeBuffs, 'atkUp') + getActiveSum(activeBuffs, 'dmgUp');

    if (curDefDown <= 0) {
      const debuffAct = usable.find((a) => a.parsed && ((domDmg === 1 ? a.parsed.defDown : a.parsed.mdefDown) > 0 || a.parsed.elemResDown > 0 || a.parsed.vulnUp > 0));
      if (debuffAct) return debuffAct;
    }
    if (curAtkUp <= 0) {
      const buffAct = usable.find((a) => a.parsed && ((domDmg === 1 ? a.parsed.teamAtkUp : a.parsed.teamMatkUp) > 0 || a.parsed.teamAllDmgUp > 0 || a.parsed.teamElemDmgUp > 0 || (buildStyle === 'burst' && a.parsed.teamBurstDmgUp > 0)));
      if (buffAct) return buffAct;
    }

    // 流派偏好
    const burstAct = usable.find((a) => a.isBurst);
    const weaponActs = usable.filter((a) => a.isWeaponAction).sort((a, b) => (b.perHitPct * b.hitCount) - (a.perHitPct * a.hitCount));
    const skillActs = usable.filter((a) => !a.isBurst && !a.isWeaponAction && a.id !== 'normal' && a.isDamage)
      .sort((a, b) => (b.perHitPct * b.hitCount) - (a.perHitPct * a.hitCount));

    if (buildStyle === 'burst') {
      if (burstAct) return burstAct;
      const chargeAct = usable.find((a) => a.parsed && a.parsed.charge > 0);
      if (chargeAct) return chargeAct;
      if (skillActs[0]) return skillActs[0];
      if (weaponActs[0]) return weaponActs[0];
    } else if (buildStyle === 'weapon') {
      if (weaponActs[0]) return weaponActs[0];
      if (skillActs[0]) return skillActs[0];
      if (burstAct) return burstAct;
    } else {
      // hybrid: 满能放神绊，未满按最高期望伤害在技能/武器中择优
      if (burstAct) return burstAct;
      const dmgCands = [...skillActs, ...weaponActs].sort((a, b) => (b.perHitPct * b.hitCount) - (a.perHitPct * a.hitCount));
      if (dmgCands[0]) return dmgCands[0];
    }

    return usable.find((a) => a.id === 'normal') || usable[0];
  };

  const turns = [];
  const defaultTurnPlan = {};
  let totalEstDamage = 0;
  let firstTurnDamage = 0;
  let peakTurnDamage = 0;
  let peakTurn = 0;
  let killTurn = null;
  let overkillDamage = 0;
  let burstCount = 0;
  let totalHitCount = 0;
  const conflicts = [];

  for (let t = 1; t <= turnsCount; t++) {
    defaultTurnPlan[t] = {};
    for (const [key, actionId] of Object.entries(turnPlan[t] || {})) {
      if (actionId && !charMap.has(Number(key))) {
        conflicts.push({ turn: t, characterId: Number(key), actionId, reason: '指定魂友未上阵' });
      }
    }
    const turnActions = [];
    let turnDmg = 0;
    let burstInTurn = 0;

    for (const actor of order) {
      const c = charMap.get(actor.characterId);
      if (!c) continue;
      const cp = c.combatProfile || {};
      const actions = Array.isArray(c.availableActions) && c.availableActions.length > 0
        ? c.availableActions
        : buildAvailableActions({ ...c, feat: c.feat || parseSkillFeatures(c.skills) }, c.equips || []);
      const cdMap = cooldownsByChar.get(c.characterId) || new Map();
      const gaugeBefore = gaugeByChar.get(c.characterId) || 0;

      // 读取玩家手动排轴指定，若未指定则自动预览
      const manualActId = turnPlan[t] && turnPlan[t][c.characterId];
      let chosen = manualActId ? actions.find((a) => a.id === manualActId) : null;
      let conflictReason = '';

      const auto = pickAutoAction(c, actions, gaugeBefore, cdMap);
      if (manualActId && !chosen) {
        conflictReason = '当前技能或武器槽不可用，请重新选择';
        chosen = { id: String(manualActId), label: String(manualActId), source: '失效指令' };
      } else if (chosen) {
        // 严格校验能量与冷却，冲突时绝不偷偷替换成其他有利技能！
        if (chosen.requiresGauge > 0 && gaugeBefore < chosen.requiresGauge) {
          conflictReason = `能量不足（当前 ${gaugeBefore}/${chosen.requiresGauge}，差 ${chosen.requiresGauge - gaugeBefore}）`;
        } else if ((cdMap.get(chosen.id) || 0) > 0) {
          conflictReason = `技能冷却中（剩余 ${cdMap.get(chosen.id)} 回合）`;
        }
      } else {
        chosen = auto;
      }

      if (conflictReason) conflicts.push({ turn: t, characterId: c.characterId, actionId: chosen.id, reason: conflictReason });
      defaultTurnPlan[t][c.characterId] = auto.id;

      let estActDmg = 0;
      let actualHits = 0;
      let capLimited = false;
      let gaugeAfter = gaugeBefore;
      const p = chosen.parsed || {};
      const activeBuffNames = [];

      if (!conflictReason) {
        // 1) 结算实时乘区（仅取当前已生效的 Buff/Debuff，绝不追溯后手！）
        const effAtkUp = getActiveSum(activeBuffs, 'atkUp');
        const effDmgUp = getActiveSum(activeBuffs, 'dmgUp');
        const effBurstUp = getActiveSum(activeBuffs, 'burstDmgUp') + getActiveSum(activeBuffs, 'burst:' + c.characterId);
        const selfUp = getActiveSum(activeBuffs, 'self:' + c.characterId);
        const effWeaponUp = getActiveSum(activeBuffs, 'weaponDmgUp') + getActiveSum(activeBuffs, 'weapon:' + c.characterId);
        const effCritDmg = getActiveSum(activeBuffs, 'critDmg');
        const effEventTeam = getActiveSum(activeBuffs, 'eventTeamDmg');
        const effDefDown = getActiveSum(activeDebuffs, 'defDown');
        const effResDown = getActiveSum(activeDebuffs, 'resDown');
        const effVuln = getActiveSum(activeDebuffs, 'vuln');

        if (selfUp > 0) activeBuffNames.push('自身+' + selfUp + '%');
        if (effAtkUp > 0) activeBuffNames.push(`攻+${Math.round(effAtkUp)}%`);
        if (effDmgUp > 0) activeBuffNames.push(`增伤+${Math.round(effDmgUp)}%`);
        if (chosen.isBurst && effBurstUp > 0) activeBuffNames.push(`神绊+${Math.round(effBurstUp)}%`);
        if (chosen.isWeaponAction && effWeaponUp > 0) activeBuffNames.push(`武器+${Math.round(effWeaponUp)}%`);
        if (effVuln > 0) activeBuffNames.push(`易伤+${Math.round(effVuln)}%`);
        if (effCritDmg > 0) activeBuffNames.push(`暴伤+${Math.round(effCritDmg)}%`);
        if (effDefDown > 0) activeBuffNames.push(`降防${Math.round(effDefDown)}%`);
        if (effResDown > 0) activeBuffNames.push(`降耐${Math.round(effResDown)}%`);
        if (effEventTeam > 0) activeBuffNames.push(`活动全队+${Math.round(effEventTeam)}%`);

        // 2) 若本次动作造成伤害，按「每段倍率 × 段数 + 单段上限」精确结算！
        if (chosen.isDamage && chosen.perHitPct > 0) {
          const counterF = getAttrCounterFactor(c.attr, bossAttr);
          const effectiveOff = getCharEffectiveOff(c);

          const mAtk = 1 + (effAtkUp / 100) * 0.85;
          const mGenDmg = 1 + (effDmgUp / 100) * 0.9;
          // 神绊专属增伤只作用于神绊；武器增伤只作用于武器技！
          const mSpec = chosen.isBurst
            ? (1 + ((effBurstUp + num(cp.selfBurstDmgUp)) / 100))
            : (chosen.isWeaponAction ? (1 + ((effWeaponUp + num(cp.selfWeaponDmgUp)) / 100)) : 1.0);
          const mCrit = 1 + (effCritDmg / 100) * 0.45;
          const mDebuff = 1 + (effDefDown / 100) * 1.05 + (effResDown / 100) * 1.15 + (effVuln / 100) * 1.0;
          const mEvent = (1 + effEventTeam / 100) * (1 + num(cp.eventSelfDmgUp) / 100);
          const mSelf = 1 + (num(cp.selfBuffPct) + selfUp) * 0.008 + (cp.ignoreDef || p.ignoreDef ? 0.1 : 0);

          const perHitBeforeCap = effectiveOff * (chosen.perHitPct / 100) * 1.45 * mAtk * mGenDmg * mSpec * mCrit * mDebuff * mEvent * mSelf * counterF * defMitigation;

          // 单段伤害上限：未触顶时破限收益严格为 0！
          const capBase = chosen.isBurst ? defaultBurstCap : defaultSkillCap;
          const capUpPct = chosen.isBurst
            ? num(cp.burstDmgCapUp)
            : (chosen.isWeaponAction ? num(cp.weaponDmgCapUp) : num(cp.dmgCapUp));
          const actionCap = num(p.dmgCapUp) + (chosen.isBurst ? num(p.burstDmgCapUp) : chosen.isWeaponAction ? num(p.weaponDmgCapUp) : 0);
          const effectivePerHitCap = capBase * (1 + (capUpPct + actionCap) / 100);
          if (perHitBeforeCap > effectivePerHitCap) capLimited = true;
          const perHitFinal = Math.min(perHitBeforeCap, effectivePerHitCap);

          const hits = Math.max(1, num(chosen.hitCount, 1));
          const targetMult = p.isAoeEnemy ? enemyCount : 1;
          estActDmg = Math.round(perHitFinal * hits * targetMult);
          actualHits = hits * targetMult;
          totalHitCount += actualHits;
        }

        // 3) 施放本次动作附带的团队 Buff / 破防 / 充能（仅从此行动之后开始生效，不追溯已行动队友！）
        const dur = Math.max(1, num(p.duration, 3));
        const selfAtk = domDmg === 1 ? num(p.selfAtkUp) : num(p.selfMatkUp);
        pushEffect(activeBuffs, 'self:' + c.characterId, selfAtk + num(p.selfDmgUp), dur, chosen.label);
        pushEffect(activeBuffs, 'weapon:' + c.characterId, num(p.selfWeaponDmgUp), dur, chosen.label);
        pushEffect(activeBuffs, 'burst:' + c.characterId, num(p.selfBurstDmgUp), dur, chosen.label);
        const aAtk = domDmg === 1 ? num(p.teamAtkUp) : num(p.teamMatkUp);
        if (aAtk > 0) pushEffect(activeBuffs, 'atkUp', aAtk, dur, chosen.label);
        if (num(p.teamElemDmgUp) + num(p.teamAllDmgUp) > 0) pushEffect(activeBuffs, 'dmgUp', num(p.teamElemDmgUp) + num(p.teamAllDmgUp), dur, chosen.label);
        if (num(p.teamBurstDmgUp) > 0) pushEffect(activeBuffs, 'burstDmgUp', num(p.teamBurstDmgUp), dur, chosen.label);
        if (num(p.teamWeaponDmgUp) > 0) pushEffect(activeBuffs, 'weaponDmgUp', num(p.teamWeaponDmgUp), dur, chosen.label);
        if (num(p.teamCritDmgUp) > 0) pushEffect(activeBuffs, 'critDmg', num(p.teamCritDmgUp), dur, chosen.label);
        const aDef = domDmg === 1 ? num(p.defDown) : num(p.mdefDown);
        if (aDef > 0) pushEffect(activeDebuffs, 'defDown', aDef, dur, chosen.label);
        if (num(p.elemResDown) > 0) pushEffect(activeDebuffs, 'resDown', num(p.elemResDown), dur, chosen.label);
        if (num(p.vulnUp) > 0) pushEffect(activeDebuffs, 'vuln', num(p.vulnUp), dur, chosen.label);

        // 神绊先消耗能量，再按目标结算技能充能。普通行动回能沿用估算值。
        if (chosen.isBurst) {
          gaugeAfter = 0;
          burstCount++;
          burstInTurn++;
        } else {
          const gain = chosen.id === 'normal' ? 35 : (chosen.isWeaponAction ? 40 : 45);
          gaugeAfter = gaugeBefore + gain;
        }
        if (p.partyCharge > 0) {
          for (const [cid, g] of gaugeByChar.entries()) {
            if (cid !== c.characterId) gaugeByChar.set(cid, Math.min(100, g + p.partyCharge));
          }
        }
        gaugeAfter = Math.min(100, gaugeAfter + num(p.selfCharge) + num(p.partyCharge));
        gaugeByChar.set(c.characterId, gaugeAfter);

        if (chosen.ct > 0) {
          cdMap.set(chosen.id, chosen.ct);
        }
      }

      turnDmg += estActDmg;
      turnActions.push({
        characterId: c.characterId,
        name: c.zhName || c.name,
        spd: actor.finalSpd,
        actionId: chosen.id,
        actionLabel: chosen.label,
        source: chosen.source,
        gaugeBefore,
        gaugeAfter,
        cdAfter: cdMap.get(chosen.id) || 0,
        hitCount: actualHits,
        activeBuffsSummary: activeBuffNames.join(' · ') || '无常驻/前置增益',
        estDmg: estActDmg,
        capLimited,
        conflictReason,
      });
    }

    // 回合末递减所有 Buff/Debuff 持续时间与角色冷却
    for (const b of activeBuffs) { if (b.remain > 0 && b.remain < 90) b.remain--; }
    for (const d of activeDebuffs) { if (d.remain > 0 && d.remain < 90) d.remain--; }
    for (const cdMap of cooldownsByChar.values()) {
      for (const [aid, r] of cdMap.entries()) {
        if (r > 1) cdMap.set(aid, r - 1);
        else cdMap.delete(aid);
      }
    }

    if (t === 1) firstTurnDamage = turnDmg;
    if (turnDmg > peakTurnDamage) {
      peakTurnDamage = turnDmg;
      peakTurn = t;
    }
    totalEstDamage += turnDmg;
    if (targetHp > 0 && killTurn === null && totalEstDamage >= targetHp) {
      killTurn = t;
      overkillDamage = totalEstDamage - targetHp;
    }
    turns.push({
      turn: t,
      isBurstTurn: burstInTurn > 0,
      turnDamage: turnDmg,
      cumulativeDamage: totalEstDamage,
      actions: turnActions,
    });
  }

  const risks = [];
  if (conflicts.length) risks.push('手动排轴存在不可执行的指令，请查看冲突格');
  if (Array.isArray(plan.speedWarnings) && plan.speedWarnings.length > 0) risks.push(...plan.speedWarnings);
  if (defLevel !== 'normal' && !(plan.covered || []).some((x) => /降物防|降魔防|降耐/.test(x))) {
    risks.push('高防目标下队伍缺少降防/降耐，建议调整角色或配备主动破防武器');
  }
  if (aoePressure === 'high' && !(plan.covered || []).some((x) => /群奶|护盾/.test(x))) {
    risks.push('高压 AOE 目标下缺少群奶或护盾，持久战存在减员风险');
  }
  if (disadvantageCount >= 2) risks.push(`队内有 ${disadvantageCount} 名魂友被目标属性克制 (0.75×)`);
  if (Array.isArray(plan.hardWarnings) && plan.hardWarnings.length > 0) risks.push(...plan.hardWarnings);

  return {
    bossName,
    bossAttr,
    bossAttrName: ATTR_NAMES[bossAttr] || '无',
    enemyCount,
    defLevel,
    aoePressure,
    buildStyle,
    turnsCount,
    counterLabel,
    firstTurnDamage,
    totalEstDamage,
    avgTurnDamage: Math.round(totalEstDamage / turnsCount),
    peakTurnDamage,
    peakTurn,
    targetHp,
    killTurn,
    overkillDamage,
    burstCount,
    totalHitCount,
    risks,
    conflicts,
    turns,
    defaultTurnPlan,
  };
}

/**
 * 局部搜索，只试排自动格。每次按完整回合数回放，后续手动格发生冲突时丢弃该候选。
 * 返回稀疏计划，保留未涉及的自动格和当前回合范围之外的手动指令。
 */
function optimizeTurnPlan(plan, boss = {}) {
  if (!plan?.characters?.length || plan.characters.length > 5) throw new Error('排轴需要 1 至 5 名魂友');
  const locked = boss.turnPlan || {};
  const before = simulateBossBattle(plan, boss);
  let simulation = before;
  let turnPlan = Object.fromEntries(Object.entries(locked).map(([t, row]) => [t, { ...row }]));
  let trials = 0;
  const changes = [];
  if (!before.conflicts.length) {
    const actors = new Map(plan.characters.map((c) => [c.characterId, c]));
    const cells = before.turns.flatMap((t) => t.actions.map((a) => ({ turn: t.turn, id: a.characterId })));
    // 第二遍逆序回看，允许前后手的选择互相影响。限定试算次数，避免长轴阻塞。
    for (const { turn, id } of [...cells, ...cells.slice().reverse()]) {
      if (locked[turn]?.[id] || trials >= 500) continue;
      const actions = actors.get(id).availableActions || [];
      const current = simulation.turns[turn - 1].actions.find((a) => a.characterId === id);
      const row = { ...turnPlan[turn] };
      for (const action of actions) {
        if (trials >= 500) break;
        if (action.id === current.actionId || action.requiresGauge > current.gaugeBefore) continue;
        const trial = { ...turnPlan, [turn]: { ...row, [id]: action.id } };
        const result = simulateBossBattle(plan, { ...boss, turnPlan: trial });
        trials++;
        if (result.conflicts.length || result.totalEstDamage <= simulation.totalEstDamage) continue;
        simulation = result;
        turnPlan = trial;
      }
    }
    for (const t of simulation.turns) {
      t.actions.forEach((a, i) => {
        const old = before.turns[t.turn - 1].actions[i];
        if (old.actionId === a.actionId) return;
        changes.push({ turn: t.turn, characterId: a.characterId, name: a.name,
          from: old.actionLabel, to: a.actionLabel, automatic: !turnPlan[t.turn]?.[a.characterId] });
      });
    }
  }
  return { turnPlan, simulation, changes, trials, gain: simulation.totalEstDamage - before.totalEstDamage };
}

/**
 * 沙盒实时评估（支持空队、1~5人自定义、独立换人保留其余4人装备、草稿换装后自动失效原队实测速度）。
 */
function evaluateCustomDeck(roster, customSelection = {}, options = {}) {
  const safeRoster = roster || {};
  const opts = {
    scene: SCENE_CONFIGS[options.scene] ? options.scene : 'raid',
    buildStyle: BUILD_STYLES[options.buildStyle] ? options.buildStyle : 'hybrid',
    targetAttr: clamp(num(options.targetAttr, 0), 0, 6),
    damageType: clamp(num(options.damageType, 0), 0, 2),
    mode: options.mode === 'potential' ? 'potential' : 'live',
    preferNewLimited: options.preferNewLimited !== false,
    strictSameAttrSummons: Boolean(options.strictSameAttrSummons),
    tierOverrides: options.tierOverrides || {},
    equipSlotCount: clamp(num(safeRoster.equipSlotCount || options.equipSlotCount, 3), 1, 5),
  };

  const rawChars = Array.isArray(safeRoster.characters) ? safeRoster.characters : [];
  const rawSummons = Array.isArray(safeRoster.summons) ? safeRoster.summons : [];
  const rawEquips = Array.isArray(safeRoster.equipments) ? safeRoster.equipments : [];

  const metaOf = (list, idField) => {
    let minTs = Infinity; let maxTs = 0; let minId = Infinity; let maxId = 0;
    for (const u of list) {
      const ts = num(u.fromTs, 0);
      const id = num(u[idField], 0);
      if (ts > 0) { minTs = Math.min(minTs, ts); maxTs = Math.max(maxTs, ts); }
      if (id > 0) { minId = Math.min(minId, id); maxId = Math.max(maxId, id); }
    }
    return { minTs: Number.isFinite(minTs) ? minTs : 0, maxTs, minId: Number.isFinite(minId) ? minId : 0, maxId };
  };

  const charMeta = metaOf(rawChars, 'characterId');
  const summonMeta = metaOf(rawSummons, 'summonId');
  const profiledChars = rawChars.map((c) => profileCharacter(c, charMeta, opts));
  const charById = new Map(profiledChars.map((c) => [c.characterId, c]));

  // 允许空槽（characterIds 里可以含 0/null，保留真实站位 1~5！）
  const charIds = Array.isArray(customSelection.characterIds) ? customSelection.characterIds : [];
  const positionedChars = [];
  for (let i = 0; i < Math.min(5, charIds.length); i++) {
    const cid = num(charIds[i], 0);
    if (!cid) continue;
    const ch = charById.get(cid);
    if (ch && !positionedChars.some((p) => p.characterId === ch.characterId)) {
      positionedChars.push({ ...ch, position: i + 1, locked: false });
    }
  }

  // 如果评估的是原队，不要把新队的强制属性/物魔强加给原队！
  const evalCtx = customSelection.isOriginalDeck
    ? { ...opts, targetAttr: 0, damageType: 0 }
    : opts;

  const initEval = evaluateTeam(positionedChars, evalCtx);
  let assignedSummons = [];
  const customSummonIds = Array.isArray(customSelection.summonIds) ? customSelection.summonIds.map(Number) : [];
  if (customSummonIds.some((x) => x > 0)) {
    const sById = new Map(rawSummons.map((s) => [num(s.summonId), s]));
    const seenSummonIds = new Set();
    for (let i = 0; i < Math.min(5, customSummonIds.length); i++) {
      const sid = num(customSummonIds[i], 0);
      if (!sid || seenSummonIds.has(sid)) continue;
      const s = sById.get(sid);
      if (!s) continue;
      seenSummonIds.add(sid);
      const hasRealMax = Boolean(s.hasMaxStats !== false && s.maxStats && num(s.maxStats.total) > 0);
      const st = (opts.mode === 'potential' && hasRealMax) ? s.maxStats : (s.stats || {});
      const feat = summonPassives(s);
      const gen = computeGenerationMultiplier(s, summonMeta, opts);
      assignedSummons.push({
        ...s,
        feat,
        stats: { hp: num(st.hp), atk: num(st.atk), matk: num(st.matk), def: num(st.def), mdef: num(st.mdef), spd: num(st.spd), mind: num(st.mind), total: num(st.total) },
        gen,
        position: i + 1,
        slotRole: i === 0 ? '主神器' : '副神器',
      });
    }
  } else if (!customSelection.preserveManualEquips && positionedChars.length > 0) {
    assignedSummons = assignSummons(positionedChars, initEval, rawSummons, summonMeta, evalCtx);
  }

  const customHardWarnings = [];
  if (positionedChars.length > 0 && !positionedChars.some((c) => c.position === 1)) {
    customHardWarnings.push('1号位魂友为空（后续站位已填入角色），请确认队长/1号位配置');
  }
  if (assignedSummons.length > 0 && !assignedSummons.some((s) => s.position === 1)) {
    customHardWarnings.push('1号位主神器为空（后续副神器位已填入），主神器加护与技能将不生效');
  }

  return materializePlan(
    customSelection.planId || 'custom',
    customSelection.label || '沙盒草稿',
    positionedChars,
    assignedSummons,
    rawEquips,
    profiledChars,
    evalCtx,
    {
      customEquipsByCharId: customSelection.equipmentsByCharId || null,
      preserveManualEquips: Boolean(customSelection.preserveManualEquips),
      // 仅当未修改原队时才使用游戏内实测速度；草稿一旦换装/换人必须丢弃旧实测速度！
      verifiedSpdByCharId: customSelection.isOriginalDeck ? (customSelection.verifiedSpdByCharId || null) : null,
      bossConfig: options.bossConfig ? { ...options.bossConfig, buildStyle: opts.buildStyle } : null,
      extraHardWarnings: customHardWarnings,
    }
  );
}

/**
 * 严格分离「换队收益」与「培养潜力」双口径对比：
 * - 换队收益 = 新队当前练度指数 ÷ 原队当前练度指数 − 1
 * - 培养潜力 = 同一新队满练假设指数 ÷ 该新队当前练度指数 − 1
 */
function compareDraftMetrics(roster, draftSelection, baselineSelection, options = {}) {
  const bossConfig = options.bossConfig || { attr: 0, defLevel: 'normal', aoePressure: 'mid', turns: 5 };
  const liveDraft = evaluateCustomDeck(roster, draftSelection, { ...options, mode: 'live', bossConfig });
  const potDraft = evaluateCustomDeck(roster, draftSelection, { ...options, mode: 'potential', bossConfig });

  let liveBase = null;
  if (baselineSelection && Array.isArray(baselineSelection.characterIds) && baselineSelection.characterIds.some((x) => num(x) > 0)) {
    const baseBoss = { ...bossConfig, turnPlan: baselineSelection.turnPlan || {} };
    liveBase = evaluateCustomDeck(roster, { ...baselineSelection, isOriginalDeck: true }, { ...options, mode: 'live', bossConfig: baseBoss });
  }

  const liveDraftDmg = liveDraft.simulation ? liveDraft.simulation.totalEstDamage : 0;
  const potDraftDmg = potDraft.simulation ? potDraft.simulation.totalEstDamage : 0;
  const liveBaseDmg = liveBase && liveBase.simulation ? liveBase.simulation.totalEstDamage : 0;

  const valid = (p) => p && p.simulation && !p.simulation.conflicts.length;
  const swapGainPct = (valid(liveBase) && valid(liveDraft) && liveBaseDmg > 0 && liveDraftDmg > 0)
    ? Number((((liveDraftDmg - liveBaseDmg) / liveBaseDmg) * 100).toFixed(1))
    : null;
  const growthGainPct = (valid(liveDraft) && valid(potDraft) && liveDraftDmg > 0 && potDraftDmg > 0)
    ? Number((((potDraftDmg - liveDraftDmg) / liveDraftDmg) * 100).toFixed(1))
    : null;

  return {
    liveDraftDmg,
    potDraftDmg,
    liveBaseDmg,
    swapGainPct,
    growthGainPct,
    liveDraft,
    potDraft,
    liveBase,
  };
}

/**
 * 最小调速预览方案生成器（只预览不修改草稿，绝不拆已锁定装备）：
 * 针对草稿里落后于快攻手的主动破防/增伤角色，给出 1~3 个具体换武器方案并显示攻/破限得失。
 */
function suggestSpeedFixes(roster, plan, lockedEquipCds = []) {
  if (!plan || !Array.isArray(plan.turnOrder) || plan.turnOrder.length < 2) return [];
  const lockedSet = new Set((lockedEquipCds || []).map(String));
  const rawEquips = Array.isArray(roster && roster.equipments) ? roster.equipments : [];
  const domDmg = num(plan.dominantDamageKind, 1);

  const firstDpsIdx = plan.turnOrder.findIndex((t) => t.actOrderGroup === 4);
  if (firstDpsIdx < 0) return [];
  const fastDps = plan.turnOrder[firstDpsIdx];
  const behindSup = plan.turnOrder.slice(firstDpsIdx + 1).find((t) => t.actOrderGroup <= 2);
  if (!behindSup) return [];

  const needGap = fastDps.finalSpd - behindSup.finalSpd + 1;
  const supChar = plan.characters.find((c) => c.characterId === behindSup.characterId);
  const dpsChar = plan.characters.find((c) => c.characterId === fastDps.characterId);
  if (!supChar || !dpsChar) return [];

  const usedCds = new Set();
  for (const ch of plan.characters) {
    for (const eq of ch.equips || []) {
      if (eq && eq.equipmentCd) usedCds.add(String(eq.equipmentCd));
    }
  }
  const freeEquips = rawEquips
    .filter((e) => e && e.equipmentCd && !usedCds.has(String(e.equipmentCd)))
    .map((e) => parseEquipEntry(e, domDmg));

  const suggestions = [];

  // 方案 1：给落后的主动破防/增伤角色换一把仓库内最高速未占用武器
  const supEqs = (supChar.equips || []).map((e, idx) => ({ eq: e, idx })).filter((x) => !x.eq || !lockedSet.has(String(x.eq.equipmentCd)));
  if (supEqs.length > 0 && freeEquips.length > 0) {
    supEqs.sort((a, b) => (a.eq ? a.eq.spd : -1) - (b.eq ? b.eq.spd : -1));
    const slotTarget = supEqs[0];
    const oldSpd = slotTarget.eq ? slotTarget.eq.spd : 0;
    const oldOff = slotTarget.eq ? (domDmg === 1 ? slotTarget.eq.atk : slotTarget.eq.matk) : 0;
    const bestSpdEq = freeEquips.slice().sort((a, b) => b.stats.spd - a.stats.spd)[0];
    if (bestSpdEq && bestSpdEq.stats.spd > oldSpd) {
      const gain = bestSpdEq.stats.spd - oldSpd;
      const offDiff = (domDmg === 1 ? bestSpdEq.stats.atk : bestSpdEq.stats.matk) - oldOff;
      suggestions.push({
        id: 'boost_sup',
        title: `给「${supChar.zhName || supChar.name}」槽${slotTarget.idx + 1} 换高速武器「${bestSpdEq.zhName || bestSpdEq.name}」`,
        spdGain: gain,
        stillNeed: Math.max(0, needGap - gain),
        offDiff,
        action: { charId: supChar.characterId, slotIdx: slotTarget.idx, newEquipmentCd: bestSpdEq.equipmentCd },
      });
    }
  }

  // 方案 2：给最快的输出角色换一把低速高攻武器
  const dpsEqs = (dpsChar.equips || []).map((e, idx) => ({ eq: e, idx })).filter((x) => x.eq && !lockedSet.has(String(x.eq.equipmentCd)));
  if (dpsEqs.length > 0 && freeEquips.length > 0) {
    dpsEqs.sort((a, b) => b.eq.spd - a.eq.spd);
    const slotTarget = dpsEqs[0];
    const oldSpd = slotTarget.eq.spd;
    const oldOff = domDmg === 1 ? slotTarget.eq.atk : slotTarget.eq.matk;
    const lowerSpdCands = freeEquips
      .filter((e) => e.stats.spd < oldSpd)
      .sort((a, b) => (domDmg === 1 ? b.stats.atk - a.stats.atk : b.stats.matk - a.stats.matk));
    if (lowerSpdCands.length > 0) {
      const cand = lowerSpdCands[0];
      const gain = oldSpd - cand.stats.spd;
      const offDiff = (domDmg === 1 ? cand.stats.atk : cand.stats.matk) - oldOff;
      suggestions.push({
        id: 'slow_dps',
        title: `给「${dpsChar.zhName || dpsChar.name}」槽${slotTarget.idx + 1} 换低速武器「${cand.zhName || cand.name}」`,
        spdGain: gain,
        stillNeed: Math.max(0, needGap - gain),
        offDiff,
        action: { charId: dpsChar.characterId, slotIdx: slotTarget.idx, newEquipmentCd: cand.equipmentCd },
      });
    }
  }

  return suggestions;
}

/**
 * 新手参考配队入口（降级为次级辅助，统一标注「仅供参考」；无“推荐最优/世代偏老”等主观结论）。
 */
function countMembersMatchingWeaponTypes(members, allowedTypes) {
  const allowed = new Set((Array.isArray(allowedTypes) ? allowedTypes : [allowedTypes]).map(Number).filter((x) => x > 0));
  if (allowed.size === 0 || !Array.isArray(members)) return 0;
  let count = 0;
  for (const m of members) {
    if (!m) continue;
    const types = Array.isArray(m.weaponTypes) && m.weaponTypes.length > 0
      ? m.weaponTypes
      : (num(m.weaponType) > 0 ? [num(m.weaponType)] : []);
    // 按人数去重：同一名角色同时拥有两个目标专长时只计 1 人
    if (types.some((t) => allowed.has(Number(t)))) count++;
  }
  return count;
}

function summarizeWeaponSpecialties(members) {
  const counts = {};
  for (const m of members || []) {
    if (!m) continue;
    const types = Array.isArray(m.weaponTypes) && m.weaponTypes.length > 0
      ? m.weaponTypes
      : (num(m.weaponType) > 0 ? [num(m.weaponType)] : []);
    const uniqueTypes = new Set(types.map(Number).filter((x) => x > 0));
    for (const wt of uniqueTypes) counts[wt] = (counts[wt] || 0) + 1;
  }
  return counts;
}

function searchTopCharacterTeams(profiledChars, lockedByPos, excludedSet, context) {
  const maxMembers = 5;
  const lockedIds = new Set();
  const lockedList = [];
  for (const [, ch] of lockedByPos.entries()) {
    if (ch) { lockedIds.add(ch.characterId); lockedList.push(ch); }
  }

  let pool = profiledChars.filter((c) => !lockedIds.has(c.characterId) && !excludedSet.has(c.characterId));
  if (context.strictAttr) pool = pool.filter((c) => c.attr === context.strictAttr);
  if (context.strictDamage) pool = pool.filter((c) => c.damageKind === context.strictDamage);
  if (context.targetAttr >= 1 && context.targetAttr <= 6) {
    const sameAttr = pool.filter((c) => c.attr === context.targetAttr);
    if (sameAttr.length + lockedList.length >= maxMembers) pool = sameAttr;
    else {
      const others = pool.filter((c) => c.attr !== context.targetAttr)
        .sort((a, b) => Math.max(b.buffScore, b.debuffScore, b.sustainScore, b.singleDpsRaw) - Math.max(a.buffScore, a.debuffScore, a.sustainScore, a.singleDpsRaw))
        .slice(0, 8);
      pool = [...sameAttr, ...others];
    }
  }
  if (context.damageType === 1 || context.damageType === 2) {
    const pureMatch = pool.filter((c) => c.damageKind === context.damageType);
    const flexSustain = pool.filter((c) => c.damageKind !== context.damageType && c.actOrderGroup === 3);
    const strictPool = context.scene === 'endurance' ? [...pureMatch, ...flexSustain] : pureMatch;
    if (strictPool.length + lockedList.length >= maxMembers) pool = strictPool;
    else if (pureMatch.length + flexSustain.length + lockedList.length >= maxMembers) pool = [...pureMatch, ...flexSustain];
  }

  const bucketSet = new Map();
  const addBucket = (arr, limit) => { for (const c of arr.slice(0, limit)) bucketSet.set(c.characterId, c); };
  addBucket(pool.slice().sort((a, b) => b.singleDpsRaw - a.singleDpsRaw), 8);
  addBucket(pool.slice().sort((a, b) => b.aoeDpsRaw - a.aoeDpsRaw), 6);
  addBucket(pool.slice().sort((a, b) => b.debuffScore - a.debuffScore), 6);
  addBucket(pool.slice().sort((a, b) => b.buffScore - a.buffScore), 6);
  addBucket(pool.slice().sort((a, b) => b.sustainScore - a.sustainScore), 5);
  if (context.scene === 'event') {
    addBucket(pool.filter((c) => c.isEventBoost || num(c.eventTeamDmgUp) > 0).sort((a, b) => (num(b.eventTeamDmgUp) * 10 + num(b.eventDropRate)) - (num(a.eventTeamDmgUp) * 10 + num(a.eventDropRate))), 10);
  }
  const candidates = [...bucketSet.values()];
  const slotsNeeded = Math.max(0, maxMembers - lockedList.length);
  if (slotsNeeded === 0 || candidates.length === 0) {
    const team = lockedList.slice(0, maxMembers);
    return [{ members: team, evalResult: evaluateTeam(team, context) }];
  }

  // 小池精确全枚举：当 C(n, k) <= 60（例如 7 选 5 = 21 队、8 选 5 = 56 队）时直接枚举全部组合，避免启发式漏解
  const combCount = (n, k) => {
    if (k < 0 || k > n) return 0;
    const kk = Math.min(k, n - k);
    let res = 1;
    for (let i = 1; i <= kk; i++) {
      res = (res * (n - kk + i)) / i;
      if (res > 100) return res;
    }
    return Math.round(res);
  };
  if (candidates.length >= slotsNeeded && combCount(candidates.length, slotsNeeded) <= 60) {
    const allCombos = [];
    const pick = [];
    const dfs = (start) => {
      if (pick.length === slotsNeeded) {
        const members = [...lockedList, ...pick];
        allCombos.push({ members, evalResult: evaluateTeam(members, context) });
        return;
      }
      for (let i = start; i <= candidates.length - (slotsNeeded - pick.length); i++) {
        pick.push(candidates[i]);
        dfs(i + 1);
        pick.pop();
      }
    };
    dfs(0);
    allCombos.sort((a, b) => b.evalResult.score - a.evalResult.score);
    return allCombos;
  }

  const BEAM_WIDTH = 24;
  let beam = [{ members: lockedList.slice(), ids: new Set(lockedIds), score: 0 }];
  for (let step = 0; step < slotsNeeded; step++) {
    const nextStates = [];
    const seenKeys = new Set();
    for (const st of beam) {
      for (const c of candidates) {
        if (st.ids.has(c.characterId)) continue;
        const nextMembers = [...st.members, c];
        const key = nextMembers.map((m) => m.characterId).sort((a, b) => a - b).join(',');
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        const ev = evaluateTeam(nextMembers, context);
        nextStates.push({ members: nextMembers, ids: new Set([...st.ids, c.characterId]), score: ev.score, evalResult: ev });
      }
    }
    if (nextStates.length === 0) break;
    nextStates.sort((a, b) => b.score - a.score);
    beam = nextStates.slice(0, BEAM_WIDTH);
  }

  const refined = [];
  const seenFinal = new Set();
  for (const st of beam.slice(0, 8)) {
    let bestMembers = st.members.slice();
    let bestEval = st.evalResult || evaluateTeam(bestMembers, context);
    for (let i = 0; i < bestMembers.length; i++) {
      if (lockedIds.has(bestMembers[i].characterId)) continue;
      for (const cand of candidates) {
        if (bestMembers.some((m) => m.characterId === cand.characterId)) continue;
        const trial = bestMembers.slice();
        trial[i] = cand;
        const trialEval = evaluateTeam(trial, context);
        if (trialEval.score > bestEval.score) { bestMembers = trial; bestEval = trialEval; }
      }
    }
    const key = bestMembers.map((m) => m.characterId).sort((a, b) => a - b).join(',');
    if (!seenFinal.has(key)) { seenFinal.add(key); refined.push({ members: bestMembers, evalResult: bestEval }); }
  }
  for (const st of beam) {
    const key = st.members.map((m) => m.characterId).sort((a, b) => a - b).join(',');
    if (!seenFinal.has(key)) { seenFinal.add(key); refined.push({ members: st.members, evalResult: st.evalResult || evaluateTeam(st.members, context) }); }
  }
  refined.sort((a, b) => b.evalResult.score - a.evalResult.score);
  return refined;
}

function assignCharacterPositions(members, lockedByPos) {
  const positioned = new Array(5).fill(null);
  const placedIds = new Set();
  for (const [pos, ch] of lockedByPos.entries()) {
    if (pos >= 1 && pos <= 5 && ch && members.some((m) => m.characterId === ch.characterId)) {
      positioned[pos - 1] = ch;
      placedIds.add(ch.characterId);
    }
  }
  const remaining = members.filter((m) => !placedIds.has(m.characterId));
  remaining.sort((a, b) => {
    const aLead = (a.feat.hasTeamAura ? 2 : 0) + (a.actOrderGroup === 4 ? 1 : 0);
    const bLead = (b.feat.hasTeamAura ? 2 : 0) + (b.actOrderGroup === 4 ? 1 : 0);
    if (bLead !== aLead) return bLead - aLead;
    return a.actOrderGroup - b.actOrderGroup || b.singleDpsRaw - a.singleDpsRaw;
  });
  let idx = 0;
  for (let i = 0; i < 5 && idx < remaining.length; i++) {
    if (!positioned[i]) positioned[i] = remaining[idx++];
  }
  return positioned.map((ch, i) => (ch ? { ...ch, position: i + 1, locked: lockedByPos.has(i + 1) } : null)).filter(Boolean);
}

function recommendSmartDecks(roster, options = {}) {
  const safeRoster = roster || {};
  const sceneKey = SCENE_CONFIGS[options.scene] ? options.scene : 'raid';
  const opts = {
    scene: sceneKey,
    buildStyle: BUILD_STYLES[options.buildStyle] ? options.buildStyle : 'hybrid',
    targetAttr: clamp(num(options.targetAttr, 0), 0, 6),
    damageType: clamp(num(options.damageType, 0), 0, 2),
    mode: options.mode === 'potential' ? 'potential' : 'live',
    lockedCharPositions: Array.isArray(options.lockedCharPositions) ? options.lockedCharPositions.map(Number).filter((p) => p >= 1 && p <= 5) : [],
    lockedCharIds: Array.isArray(options.lockedCharIds) ? options.lockedCharIds.map(Number).filter((id) => id > 0) : [],
    excludedCharIds: Array.isArray(options.excludedCharIds) ? options.excludedCharIds.map(Number).filter((id) => id > 0) : [],
    preferNewLimited: options.preferNewLimited !== false,
    strictSameAttrSummons: Boolean(options.strictSameAttrSummons),
    tierOverrides: options.tierOverrides || {},
    equipSlotCount: clamp(num(safeRoster.equipSlotCount || options.equipSlotCount, 3), 1, 5),
  };
  const byKillTurn = options.rankBy === 'killTurn';
  const byOutput = options.rankBy === 'output' || byKillTurn;
  const bossConfig = (options.bossConfig || byOutput)
    ? { turns: SCENE_CONFIGS[sceneKey].defaultTurns, ...options.bossConfig, buildStyle: opts.buildStyle }
    : null;
  opts.equipmentCache = new Map();
  opts.summonCache = new Map();
  if (options.strictTeam) {
    opts.strictAttr = opts.targetAttr;
    opts.strictDamage = opts.damageType;
  }

  const rawChars = Array.isArray(safeRoster.characters) ? safeRoster.characters : [];
  const rawSummons = Array.isArray(safeRoster.summons) ? safeRoster.summons : [];
  const rawEquips = Array.isArray(safeRoster.equipments) ? safeRoster.equipments : [];
  if (rawChars.length === 0) throw new Error('未读取到任何持有魂友数据，请回到主页刷新后再试');

  const metaOf = (list, idField) => {
    let minTs = Infinity; let maxTs = 0; let minId = Infinity; let maxId = 0;
    for (const u of list) {
      const ts = num(u.fromTs, 0); const id = num(u[idField], 0);
      if (ts > 0) { minTs = Math.min(minTs, ts); maxTs = Math.max(maxTs, ts); }
      if (id > 0) { minId = Math.min(minId, id); maxId = Math.max(maxId, id); }
    }
    return { minTs: Number.isFinite(minTs) ? minTs : 0, maxTs, minId: Number.isFinite(minId) ? minId : 0, maxId };
  };
  const charMeta = metaOf(rawChars, 'characterId');
  const summonMeta = metaOf(rawSummons, 'summonId');
  const profiledChars = rawChars.map((c) => profileCharacter(c, charMeta, opts));
  const charById = new Map(profiledChars.map((c) => [c.characterId, c]));

  const lockedByPos = new Map();
  const curChars = (safeRoster.currentDeck && Array.isArray(safeRoster.currentDeck.characters)) ? safeRoster.currentDeck.characters : [];
  for (const pos of opts.lockedCharPositions) {
    const found = curChars.find((c) => num(c.position) === pos);
    if (found && charById.has(num(found.characterId || found.id))) lockedByPos.set(pos, charById.get(num(found.characterId || found.id)));
  }
  // 有明确排轴的角色必须参与候选，避免脚本中的指定行动被遗漏。
  for (const [turn, row] of Object.entries(bossConfig?.turnPlan || {})) {
    if (+turn < 1 || +turn > bossConfig.turns) continue;
    for (const [id, action] of Object.entries(row || {})) {
      if (action && !opts.lockedCharIds.includes(+id)) opts.lockedCharIds.push(+id);
    }
  }
  for (const cid of opts.lockedCharIds) {
    if (!charById.has(cid) || [...lockedByPos.values()].some((c) => c.characterId === cid)) continue;
    for (let pos = 1; pos <= 5; pos++) {
      if (!lockedByPos.has(pos)) { lockedByPos.set(pos, charById.get(cid)); break; }
    }
  }
  const excludedSet = new Set(opts.excludedCharIds);
  if (options.strictTeam || bossConfig?.turnPlan && Object.keys(bossConfig.turnPlan).length) {
    for (const pos of opts.lockedCharPositions) {
      if (!lockedByPos.has(pos)) throw new Error(`原队第 ${pos} 位没有可锁定的魂友`);
    }
    for (const id of opts.lockedCharIds) {
      if (![...lockedByPos.values()].some((c) => c.characterId === id)) throw new Error(`无法锁定魂友 #${id}，请检查持有情况和空位`);
    }
    for (const [pos, c] of lockedByPos) {
      if (excludedSet.has(c.characterId) || (opts.strictAttr && c.attr !== opts.strictAttr) ||
          (opts.strictDamage && c.damageKind !== opts.strictDamage)) {
        throw new Error(`原队第 ${pos} 位「${c.zhName || c.name}」与参考限制冲突，请调整锁位或筛选条件`);
      }
    }
  }
  for (const ch of lockedByPos.values()) excludedSet.delete(ch.characterId);

  const buildAndScore = (planId, label, members, subCtx) => {
    const positioned = assignCharacterPositions(members, lockedByPos);
    // 在自动筛选稀缺属性时可能产生混队。以实际编成重算，避免给同一队套上不同属性/物魔面板。
    const actual = { ...subCtx, targetAttr: 0, damageType: 0 };
    const ev0 = evaluateTeam(positioned, actual);
    const summons = assignSummons(positioned, ev0, rawSummons, summonMeta, actual);
    const plan = materializePlan(planId, label, positioned, summons, rawEquips, profiledChars, actual, { bossConfig });
    if (byOutput) return { plan, finalRankScore: plan.simulation.totalEstDamage };
    const simBoost = plan.simulation && bossConfig && num(bossConfig.attr) > 0
      ? (1 + (plan.simulation.totalEstDamage / Math.max(plan.teamEffectiveOffSum * 10, 1000)) * 0.14)
      : 1.0;
    return { plan, finalRankScore: plan.score * simBoost };
  };

  const attrList = opts.targetAttr >= 1 && opts.targetAttr <= 6 ? [opts.targetAttr] : [1, 2, 3, 4, 5, 6];
  const dmgList = opts.damageType === 1 || opts.damageType === 2 ? [opts.damageType] : [1, 2];
  const dmgTag = (d) => (d === 1 ? '物理' : '魔法');

  const compareEvaluated = (a, b) => {
    if (byKillTurn) {
      const aKill = a.plan.simulation && a.plan.simulation.killTurn !== null ? a.plan.simulation.killTurn : Infinity;
      const bKill = b.plan.simulation && b.plan.simulation.killTurn !== null ? b.plan.simulation.killTurn : Infinity;
      if (aKill !== bKill) return aKill - bKill;
      const aOver = (a.plan.simulation && a.plan.simulation.overkillDamage) || 0;
      const bOver = (b.plan.simulation && b.plan.simulation.overkillDamage) || 0;
      if (bOver !== aOver) return bOver - aOver;
      const aPeak = (a.plan.simulation && a.plan.simulation.peakTurnDamage) || 0;
      const bPeak = (b.plan.simulation && b.plan.simulation.peakTurnDamage) || 0;
      if (bPeak !== aPeak) return bPeak - aPeak;
    }
    return b.finalRankScore - a.finalRankScore || b.plan.score - a.plan.score;
  };

  const singleArchetype = attrList.length * dmgList.length === 1;
  const evalLimit = num(options.candidateLimit, 0) > 0
    ? Math.trunc(clamp(num(options.candidateLimit), 1, 60))
    : (byOutput ? (singleArchetype ? 60 : 8) : (singleArchetype ? 12 : 5));

  const archetypeWinners = [];
  const outputCandidates = [];
  for (const attr of attrList) {
    for (const dmg of dmgList) {
      const subCtx = { ...opts, targetAttr: attr, damageType: dmg };
      const ranked = searchTopCharacterTeams(profiledChars, lockedByPos, excludedSet, subCtx);
      if (!ranked.length || !ranked[0].members.length) continue;
      const topEvaluated = ranked
        .slice(0, evalLimit)
        .map((r, idx) => buildAndScore(`ref_${attr}_${dmg}_${idx}`, `${ATTR_NAMES[attr]}${dmgTag(dmg)}`, r.members, subCtx))
        .sort(compareEvaluated);
      if (byOutput) outputCandidates.push(...topEvaluated.filter((x) => !x.plan.simulation.conflicts.length));
      archetypeWinners.push({ attr, dmg, context: subCtx, best: topEvaluated[0], second: topEvaluated[1] || null });
    }
  }
  archetypeWinners.sort((a, b) => compareEvaluated(a.best, b.best));

  const finalPlans = [];
  const usedSignatures = new Set();
  const pushUniquePlan = (plan, planId, label) => {
    if (!plan) return;
    const sig = plan.characters.map((c) => c.characterId).sort((a, b) => a - b).join(',');
    if (usedSignatures.has(sig)) return;
    usedSignatures.add(sig);
    finalPlans.push({ ...plan, planId, label });
  };

  if (byOutput) {
    outputCandidates.sort(compareEvaluated);
    for (const { plan } of outputCandidates) {
      const idx = finalPlans.length;
      const killTag = byKillTurn && plan.simulation.killTurn ? ` · ${plan.simulation.killTurn}T 击杀` : '';
      const label = `参考 ${'ABC'[idx]} · ${plan.simulation.turnsCount}T 指数 ${plan.simulation.totalEstDamage.toLocaleString()}${killTag}（仅供参考）`;
      pushUniquePlan(plan, `ref_${idx + 1}`, label);
      if (finalPlans.length === 3) break;
    }
  } else if (archetypeWinners.length > 0) {
    const top1 = archetypeWinners[0];
    pushUniquePlan(top1.best.plan, 'ref_1', `参考方案 A · ${ATTR_NAMES[top1.attr]}${dmgTag(top1.dmg)}（仅供参考）`);
    if (opts.targetAttr === 0 || opts.damageType === 0) {
      let idx = 2;
      for (const w of archetypeWinners.slice(1)) {
        if (finalPlans.length >= 3) break;
        const letter = idx === 2 ? 'B' : 'C';
        pushUniquePlan(w.best.plan, `ref_${idx}`, `参考方案 ${letter} · ${ATTR_NAMES[w.attr]}${dmgTag(w.dmg)}（仅供参考）`);
        idx++;
      }
    } else {
      if (top1.second) pushUniquePlan(top1.second.plan, 'ref_2', `参考方案 B · ${ATTR_NAMES[top1.attr]}${dmgTag(top1.dmg)}变阵（仅供参考）`);
      if (opts.scene !== 'endurance') {
        const safeCtx = { ...top1.context, scene: 'endurance' };
        const safeRanked = searchTopCharacterTeams(profiledChars, lockedByPos, excludedSet, safeCtx);
        if (safeRanked.length > 0) {
          const safeBuilt = buildAndScore('ref_3', `参考方案 C · ${ATTR_NAMES[top1.attr]}${dmgTag(top1.dmg)}续航（仅供参考）`, safeRanked[0].members, safeCtx);
          pushUniquePlan(safeBuilt.plan, 'ref_3', `参考方案 C · ${ATTR_NAMES[top1.attr]}${dmgTag(top1.dmg)}续航（仅供参考）`);
        }
      }
    }
  }

  if (!finalPlans.length) throw new Error('没有符合限制且排轴可执行的候选队伍，请检查筛选条件和手动指令');
  return {
    rankBy: byKillTurn ? 'killTurn' : (byOutput ? 'output' : 'scene'),
    scene: opts.scene,
    sceneLabel: SCENE_CONFIGS[opts.scene].label,
    buildStyle: opts.buildStyle,
    mode: opts.mode,
    disclaimer: '模拟与参考阵容仅供参考。部分技能条件、自动释放顺序与伤害上限可能随区服/版本变化。',
    plans: finalPlans,
  };
}

module.exports = {
  SCENE_CONFIGS,
  BUILD_STYLES,
  parseSingleSkill,
  parseSkillFeatures,
  countMembersMatchingWeaponTypes,
  summarizeWeaponSpecialties,
  computeGenerationMultiplier,
  profileCharacter,
  evaluateTeam,
  recommendSmartDecks,
  evaluateCustomDeck,
  simulateBossBattle,
  optimizeTurnPlan,
  compareDraftMetrics,
  suggestSpeedFixes,
};
