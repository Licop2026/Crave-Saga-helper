'use strict';

/**
 * Injected into the Main World of `gg-client-w.crave-saga.net/client/.../index_dmm.html`.
 * Interacts directly with Cocos Creator 2.4 (`window.cc` and `window.__require`)
 * so zero screen coordinates or manual calibration are ever needed.
 *
 * v2.5.0:
 * - Privacy-safe snapshot (never exposes user displayId / userCd / unitCd)
 * - Daily automation: Free Gem Shop, Gold Shop, Guild Cheer, Daily Training, Harvest, Expedition, Missions, Presents, Free Gacha (`runFreeGacha`), Battle Pass (`runBattlePass`), Event Box Gacha (`runEventBoxGacha`)
 * - New Ring Forging, Unowned Tavern Story Mining, Smart Deck Builder, Runtime Cocos i18n Hook
 */
(() => {
  if (window.__CS_HELPER__ && window.__CS_HELPER__.version === '3.0.0-tw.14.quest6') {
    return true;
  }

  const SCENE_LABELS = {
    TITLE: '标题画面',
    BOOT: '启动加载',
    HOME: '主页',
    SHOP: '商店',
    EXCHANGE: '交换所',
    GUILD: '公会',
    QUEST_TOP: '出击主页',
    QUEST: '关卡选择',
    BATTLE: '战斗中',
    RAID: '团体战 RAID',
    EVENT: '活动主页',
    MISSION: '任务',
    PRESENT: '礼物箱',
    DECK: '编队',
    UNIT: '养成',
    GACHA: '扭蛋',
    EPISODE: '剧情图鉴',
    FRIEND: '好友',
    INVENTORY: '仓库',
    HARVEST: '欧特房间',
  };

  const ATTR_NAMES = {
    0: '无',
    1: '火',
    2: '水',
    3: '风',
    4: '土',
    5: '光',
    6: '暗',
  };

  const HARVEST_SEED_STORAGE_KEY = 'cs_helper_last_harvest_seeds_v1';

  function req(modName) {
    if (typeof window.__require !== 'function') return null;
    try {
      return window.__require(modName);
    } catch {
      return null;
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`${label} 超时 (${Math.round(ms / 1000)}s)`));
      }, ms);
      promise.then(
        (val) => {
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  function callCb(fn, ctx, ...args) {
    return new Promise((resolve, reject) => {
      try {
        fn.call(ctx, ...args, (...cbArgs) => {
          resolve(cbArgs.length <= 1 ? cbArgs[0] : cbArgs);
        });
      } catch (err) {
        reject(err);
      }
    });
  }

  async function requiredSync(promise, ms, label) {
    const reply = await withTimeout(promise, ms, label);
    if (!isServiceReplyOk(reply) || (reply.errStatus != null && Number(reply.errStatus) !== 0)) {
      throw new Error(label + '未收到有效回执');
    }
    return reply;
  }

  async function requiredReadSyncRetry(makePromise, ms, label, maxAttempts = 2) {
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (stopRequested || (operation && operation.epoch !== stopEpoch)) throw new Error('已停止');
      try {
        return await requiredSync(makePromise(), ms, label);
      } catch (err) {
        lastErr = err;
        if (attempt >= maxAttempts || stopRequested || (operation && operation.epoch !== stopEpoch)) break;
        const issue = connectionIssue(getCore());
        if (issue) break;
        await sleep(900 * attempt);
        if (stopRequested || (operation && operation.epoch !== stopEpoch)) throw new Error('已停止');
        const issueAfter = connectionIssue(getCore());
        if (issueAfter) throw new Error(issueAfter.reason);
      }
    }
    throw lastErr || new Error(label + '失败');
  }

  // Serialize helper operations within the frame. Keep a timed-out write locked
  // until its real callback returns, even after the outer action has ended.
  let operation = null;
  let pendingWrite = null;
  function exclusiveAction(fn) {
    return async (...args) => {
      if (operation || pendingWrite) throw new Error('上一项操作尚未完成，请等待回执或重新加载游戏后核对');
      const core = getCore();
      operation = {
        epoch: stopEpoch, dao: core.dao, fingerprint: computeAccountFingerprint(core.basic),
        rejected: false,
      };
      try {
        return await fn(...args);
      } finally {
        operation = null;
      }
    };
  }

  function assertSubmissionReady(kind) {
    if (pendingWrite || operation?.rejected) throw new Error('上一项操作尚未确认，已阻止后续提交');
    if (stopRequested || (operation && operation.epoch !== stopEpoch)) throw new Error('已停止，不再提交');
    const live = getCore();
    if (!live.ready || !live.basic || !getCurrentPlace(live).inGame ||
        (operation?.dao && live.dao !== operation.dao) ||
        (operation?.fingerprint && computeAccountFingerprint(live.basic) !== operation.fingerprint)) {
      throw new Error('提交前账号或场景已变化，已阻止请求');
    }
    const issue = connectionIssue(live);
    if (issue) throw new Error(issue.reason);
    if (live.sceneMgr?.isDuringTransition?.() || isClientLoading()) throw new Error('游戏仍在加载或切换场景，未提交请求');
    const battleRoot = (live.SceneConst && live.SceneConst.ROOT_NAME && live.SceneConst.ROOT_NAME.BATTLE) || 'BATTLE';
    const placeKey = getCurrentPlace(live).key;
    const rootName = live.sceneMgr && live.sceneMgr._currentRootName;
    const battling =
      placeKey === battleRoot ||
      placeKey === 'BATTLE' ||
      rootName === battleRoot ||
      rootName === 'BATTLE' ||
      (kind === 'normal' && isBattleSceneActive());
    const isResume = kind === 'resume' || kind === 'resume_quest';
    if (kind === 'battle') {
      if (!battling || raidSessionReleased(live)) throw new Error('战斗已结束，取消战斗操作');
    } else if (battling || (isResume ? raidSessionReleased(live) : !raidSessionReleased(live))) {
      throw new Error(
        `战斗会话与操作不符，已阻止请求 [kind=${kind} place=${placeKey || '?'} root=${rootName || '?'} released=${raidSessionReleased(live) ? 1 : 0}]`
      );
    }
  }

  function isErrorObj(val) {
    return val instanceof Error || Object.prototype.toString.call(val) === '[object Error]';
  }

  function submitNative(dispatch, kind = 'normal') {
    assertSubmissionReady(kind);
    const owner = operation;
    const token = {};
    pendingWrite = token;
    return new Promise(dispatch).then(reply => {
      // Some native success callbacks have no arguments. Each caller verifies
      // its own payload. An explicit rejection cancels dependent mutations.
      const isJoinErrStatusOnly =
        kind === 'join' &&
        reply &&
        typeof reply === 'object' &&
        !Array.isArray(reply) &&
        !isErrorObj(reply) &&
        reply.errStatus != null &&
        Number(reply.errStatus) !== 0 &&
        reply.ok !== false &&
        reply.success !== false &&
        reply.result !== false &&
        !reply.error &&
        !reply.err &&
        !(reply.errorCode != null && String(reply.errorCode).trim() !== '' && Number(reply.errorCode) !== 0);
      if (
        owner &&
        (reply === false ||
          reply === null ||
          isErrorObj(reply) ||
          (!isJoinErrStatusOnly &&
            ((reply?.errStatus != null && Number(reply.errStatus) !== 0 && kind !== 'join') ||
              (reply && !isServiceReplyOk(reply)))))
      ) {
        owner.rejected = true;
      }
      return reply;
    }, err => {
      if (owner) owner.rejected = true;
      throw err;
    }).finally(() => {
      if (pendingWrite === token) pendingWrite = null;
    });
  }

  function writeCb(fn, ctx, ...args) {
    return submitNative(resolve => fn.call(ctx, ...args, (...values) =>
      resolve(values.length <= 1 ? values[0] : values)));
  }

  // Adapts to JP vs TW Cocos service arity differences (e.g., startBattle 6 vs 5 params, bulkSkipBattle 5 vs 3 params)
  function callCbCompat(fn, ctx, args) {
    const arity = typeof fn === 'function' ? fn.length : 0;
    const adapted = arity > 0 && args.length >= arity ? args.slice(0, arity - 1) : args;
    return (fn === ctx.getOrder ? callCb : writeCb)(fn, ctx, ...adapted);
  }

  function isServiceReplyOk(reply) {
    if (isErrorObj(reply) || !reply || reply === false) return false;
    if (Array.isArray(reply)) {
      if (reply.length === 0) return false;
      if (reply[0] === false || isErrorObj(reply[0]) || (typeof reply[0] === 'number' && reply[0] !== 0)) return false;
      if (typeof reply[0] === 'number' && reply[0] === 0) {
        return reply.length > 1 ? (reply[1] == null ? false : isServiceReplyOk(reply[1])) : true;
      }
      if (reply[0] && typeof reply[0] === 'object') {
        return isServiceReplyOk(reply[0]);
      }
      if (reply[0] == null) return false;
      return true;
    }
    if (typeof reply === 'object') {
      if (reply.ok === false || reply.success === false || reply.result === false) return false;
      if (reply.error || reply.err) return false;
      if (reply.errStatus != null && Number(reply.errStatus) !== 0) return false;
      if (reply.errorCode != null && String(reply.errorCode).trim() !== '' && Number(reply.errorCode) !== 0) return false;
    }
    return true;
  }

  function isExplicitServiceRejection(reply) {
    if (reply === false || isErrorObj(reply)) return true;
    if (Array.isArray(reply)) {
      return reply.length > 0 && (
        (typeof reply[0] === 'number' && reply[0] !== 0) ||
        reply[0] === false ||
        isErrorObj(reply[0]) ||
        isExplicitServiceRejection(reply[0]) ||
        (typeof reply[0] === 'number' && reply[0] === 0 && reply.length > 1 && isExplicitServiceRejection(reply[1]))
      );
    }
    if (reply && typeof reply === 'object') {
      if (reply.ok === false || reply.success === false || reply.result === false) return true;
      if (reply.error || reply.err) return true;
      if (reply.errStatus != null && Number(reply.errStatus) !== 0) return true;
      if (reply.errorCode != null && String(reply.errorCode).trim() !== '' && Number(reply.errorCode) !== 0) return true;
    }
    return false;
  }

  function getWeaponBagStatus(core) {
    const basic = core && core.basic;
    const dao = core && core.dao;
    const rawMax = Number(safeCall(basic, 'getEquipmentMaxCount', 0));
    const maxCount = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 0;
    const ownedCount = Array.isArray(dao && dao.UserEquipments) ? dao.UserEquipments.length : null;
    const known = maxCount > 0 && ownedCount !== null;
    const full = known && ownedCount >= maxCount;
    return { ownedCount, maxCount, full, known, owned: ownedCount, max: maxCount };
  }

  function loadRememberedHarvestSeeds(accountKey) {
    try {
      const key = String(accountKey || '').trim();
      if (!key) return {};
      return JSON.parse(localStorage.getItem(`${HARVEST_SEED_STORAGE_KEY}:${key}`) || '{}') || {};
    } catch {
      return {};
    }
  }

  function saveRememberedHarvestSeeds(map, accountKey) {
    try {
      const key = String(accountKey || '').trim();
      if (!key) return;
      localStorage.setItem(`${HARVEST_SEED_STORAGE_KEY}:${key}`, JSON.stringify(map || {}));
    } catch {}
  }

  function getCore() {
    const cc = window.cc;
    if (!cc || !cc.director || typeof window.__require !== 'function') {
      return { ready: false, reason: 'engine_loading' };
    }
    const Singleton = req('Singleton');
    const SingletonConst = req('SingletonConst');
    const SceneConst = req('SceneConst');
    const GameConst = req('GameConst');
    const UserUtils = req('UserUtils');
    const ItemUtils = req('ItemUtils');
    if (!Singleton || !SingletonConst || !SceneConst || !GameConst || !UserUtils) {
      return { ready: false, reason: 'modules_loading' };
    }
    const scene = cc.director.getScene();
    const sceneName = scene ? scene.name : '';
    const dao = Singleton[SingletonConst.DAO];
    const sceneMgr = Singleton[SingletonConst.SCENE_MANAGER];
    const basic = dao && dao.UserBasicData ? UserUtils.getUserBasicData() : null;
    return {
      ready: true,
      cc,
      Singleton,
      SingletonConst,
      SceneConst,
      GameConst,
      UserUtils,
      ItemUtils,
      scene,
      sceneName,
      dao,
      sceneMgr,
      basic,
    };
  }

  function getCurrentPlace(core) {
    if (!core.ready) return { key: 'LOADING', label: '客户端加载中…', inGame: false };
    const sName = String(core.sceneName || '');
    if (/title/i.test(sName)) {
      return { key: 'TITLE', label: SCENE_LABELS.TITLE, inGame: false, onTitle: true };
    }
    if (/boot/i.test(sName)) {
      return { key: 'BOOT', label: SCENE_LABELS.BOOT, inGame: false };
    }
    const trans = core.sceneMgr && typeof core.sceneMgr.getTransitionData === 'function'
      ? core.sceneMgr.getTransitionData()
      : null;
    const rootName = (trans && trans.rootName) || (core.sceneMgr && core.sceneMgr._currentRootName) || '';
    if (rootName) {
      return {
        key: rootName,
        windowNo: trans ? trans.windowNo : 0,
        label: SCENE_LABELS[rootName] || rootName,
        inGame: true,
      };
    }
    return {
      key: sName || 'UNKNOWN',
      label: sName ? `场景 ${sName}` : '等待进入主页',
      inGame: Boolean(core.basic && sName === 'Game'),
    };
  }

  function getCompClassName(comp) {
    if (!comp) return '';
    try {
      if (window.cc && window.cc.js && typeof window.cc.js.getClassName === 'function') {
        const n = window.cc.js.getClassName(comp);
        if (n) return n;
      }
    } catch {}
    if (comp.__classname__) return comp.__classname__;
    if (comp.constructor && comp.constructor.__classname__) return comp.constructor.__classname__;
    if (typeof comp.name === 'string') {
      const m = comp.name.match(/<([^>]+)>/);
      if (m) return m[1];
    }
    return '';
  }

  function walkSceneComponents(rootNode, predicate) {
    const found = [];
    const walk = (node, isRoot) => {
      if (!node || node.isValid === false) return;
      if (!isRoot && node.active === false) return;
      const comps = node._components || [];
      for (const comp of comps) {
        if (!comp || comp.isValid === false) continue;
        const cname = getCompClassName(comp);
        if (predicate(cname, comp, node)) {
          found.push({ name: cname, comp, node });
        }
      }
      const children = node.children || [];
      for (const child of children) walk(child, false);
    };
    walk(rootNode, true);
    return found;
  }

  function countOpenPopups(core) {
    if (!core.ready || !core.scene) return [];
    return walkSceneComponents(core.scene, (cname) => Boolean(cname && /Popup|NewsView|BattleEndResult/i.test(cname)));
  }

  const FATAL_POPUP_TEXT_RE = /データの?不整合|タイトル(?:画面)?[へに](?:戻ります|遷移します)|データ更新|データの更新|新しいデータ|バージョンが古|アップデート|日付が変更|日付が更新|日付が変わりました|他の端末でログイン|別端末でログイン|重複ログイン|緊急メンテナンス|メンテナンスを実施|メンテナンスを行って|メンテナンス中|セッションが切れ|セッションエラー|セッションが無効|セッションタイムアウト|再ログイン|認証失敗|認証エラー|不正なデータ|不正な操作|データが無効|数据不一致|數據不一致|資料不一致|将跳转至标题画面|將跳轉至標題畫面|跳轉至標題|跳转至标题|返回标题|返回標題|回到標題|回到标题|日期已變更|日期已更新|日期已变更|已換日|重複登入|多重登入|重复登录|其他設備登入|其他设备登录|其他裝置登入|伺服器維護|服务器维护|定期維護|维护中|維護中|資料更新|數據更新|發現新版本|版本已更新|登录已失效|登入已失效|登录失效|登入失效|重新登录|重新登入|认证失败|認證失敗|驗證失敗|验证失败|會話過期|連線逾時|資料無效|资料无效/i;

  function normalizeUiText(raw) {
    return String(raw || '')
      .replace(/<[^>]*>/g, '')
      .normalize('NFKC')
      .replace(/\s+/g, '');
  }

  function collectNodeText(n) {
    let text = '';
    const walk = (cur) => {
      if (!cur || cur.isValid === false || cur.active === false || cur.activeInHierarchy === false) return;
      for (const c of cur._components || []) {
        if (!c || c.enabled === false || c.isValid === false) continue;
        if (typeof c.string === 'string') text += c.string;
      }
      for (const child of cur.children || []) walk(child);
    };
    walk(n);
    return normalizeUiText(text);
  }

  const DEFAULT_ERROR_HANDLING_TYPE = {
    NON: 0, POPUP: 1, TITLE: 2, RETRY: 3, MAINTENANCE: 4,
    AUTO_CLOSE_POPUP: 5, RETRY_OR_RELOAD_USER_DATA: 6, RELOAD: 7,
    DISABLE: 9, STORE: 10, GOTOPFPAGE: 100, BLOCK: 101,
  };

  function getErrorHandlingTypeConst() {
    const raw = req('ErrorHandlingType');
    const unwrapped = (raw && (raw.ErrorHandlingType || raw.default)) || raw;
    if (unwrapped && typeof unwrapped === 'object') {
      return { ...DEFAULT_ERROR_HANDLING_TYPE, ...unwrapped };
    }
    return DEFAULT_ERROR_HANDLING_TYPE;
  }

  function getErrorPopupHandlingType(comp) {
    try {
      const em = comp && comp._errorInfo && comp._errorInfo.errorModel;
      if (em && typeof em.getHandlingType === 'function') {
        const val = Number(em.getHandlingType());
        if (Number.isFinite(val)) return val;
      }
    } catch {}
    return null;
  }

  const MAINTENANCE_TEXT_RE = /维护中|維護中|系统维护|系統維護|メンテナンス中|緊急メンテナンス|メンテナンスを実施|メンテナンスを行って|伺服器維護|服务器维护|定期維護/i;
  const AUTH_RELOAD_TEXT_RE = /认证失败|認證失敗|認証失敗|認証エラー|驗證失敗|验证失败|會話過期|セッションが切れ|セッションエラー|セッションが無効|セッションタイムアウト|登录已失效|登入已失效|登录失效|登入失效|再ログイン|重新登录|重新登入/i;

  // Only inspect fatal dialogs. Clicking them may destroy the frame before the host receives the result.
  function detectFatalTitlePopup(core) {
    if (!core?.ready || !core.scene) return null;
    // Some builds use a full-screen error layer instead of a Popup component.
    const layers = walkSceneComponents(core.scene, (name, c, node) =>
      /Error|Dialog|MessageBox|Alert|System|Modal|Overlay/i.test(name) &&
      !/Popup|NewsView|BattleEndResult/i.test(name) &&
      c.enabled !== false && c.isValid !== false && node.activeInHierarchy !== false);
    for (const { node } of layers) {
      const labels = walkSceneComponents(node, (_, c, n) =>
        c.enabled !== false && c.isValid !== false && n.activeInHierarchy !== false && typeof c.string === 'string');
      const text = normalizeUiText(labels.map(x => x.comp.string).join(''));
      if (MAINTENANCE_TEXT_RE.test(text)) {
        return { kind: 'maintenance', text: '游戏正在维护中，请稍后手动确认' };
      }
      if (FATAL_POPUP_TEXT_RE.test(text)) {
        if (AUTH_RELOAD_TEXT_RE.test(text)) {
          return { kind: 'auth_reload', text: '游戏提示认证失败或需重新加载页面，已安全中止，请手动重开或重新登录' };
        }
        if (/資料無效|资料无效|データが無効/i.test(text)) {
          return { kind: 'desync', text: '游戏提示资料无效或数据不一致，需返回标题。已停止，请手动重新进入并核对战况' };
        }
        return { kind: 'desync', text: '游戏提示数据不一致或需返回标题。已停止，请手动重新进入并核对战况' };
      }
    }
    const EHT = getErrorHandlingTypeConst();
    for (const { name, node, comp } of countOpenPopups(core)) {
      if (node && (node.active === false || node.activeInHierarchy === false)) continue;
      if (comp && comp.enabled === false) continue;
      const text = collectNodeText(node);
      if (MAINTENANCE_TEXT_RE.test(text)) {
        return { kind: 'maintenance', text: '游戏正在维护中，请稍后手动确认' };
      }
      if (/ErrorPopup/i.test(name)) {
        const hType = getErrorPopupHandlingType(comp);
        if (hType !== null) {
          if (hType === EHT.RELOAD || AUTH_RELOAD_TEXT_RE.test(text)) {
            return { kind: 'auth_reload', text: '游戏提示认证失败或需重新加载页面，已安全中止，请手动重开或重新登录' };
          }
          if (hType === EHT.MAINTENANCE) {
            return { kind: 'maintenance', text: '游戏正在维护中，已安全中止后续操作' };
          }
          if (hType === EHT.STORE || hType === EHT.GOTOPFPAGE) {
            return { kind: 'update', text: '游戏提示需要更新客户端或跳转平台页，已安全中止' };
          }
          if (hType === EHT.TITLE || hType === EHT.BLOCK || hType === EHT.DISABLE) {
            return { kind: 'title', text: '游戏提示数据不一致或连接阻断需返回标题，请手动核实' };
          }
          if (hType === EHT.RETRY_OR_RELOAD_USER_DATA) {
            return { kind: 'resync', text: '游戏提示状态需重新同步，已安全中止，请手动核实' };
          }
          // Pure ErrorHandlingType.RETRY (3) is handled separately during active battle polling
          if (hType === EHT.RETRY && !FATAL_POPUP_TEXT_RE.test(text)) {
            continue;
          }
        }
      }
      if (FATAL_POPUP_TEXT_RE.test(text)) {
        if (AUTH_RELOAD_TEXT_RE.test(text)) {
          return { kind: 'auth_reload', text: '游戏提示认证失败或登录已失效，已安全中止，请手动重开或重新登录' };
        }
        if (/資料無效|资料无效|データが無効/i.test(text)) {
          return { kind: 'desync', text: '游戏提示资料无效或数据不一致，已安全中止，请核对关卡与战况' };
        }
        return { kind: 'title', text: '游戏提示数据不一致或需要返回标题，请手动核实' };
      }
    }
    return null;
  }

  const networkOverlayText = /发生(?:了)?网络错误|發生(?:了)?網(?:路|絡)錯誤|網路發生錯誤|网络发生错误|ネットワークエラーが発生|通信エラーが発生|请检查您的网络环境|請檢查您的網路環境|通信環境をご確認|通信エラー|ネットワークエラー|連線錯誤|連線失敗|伺服器錯誤|サーバーエラー|タイムアウト/;
  function hasNetworkOverlay(core) {
    if (!core?.scene) return false;
    return walkSceneComponents(core.scene, (_, c, node) =>
      c?.enabled !== false && c?.isValid !== false && node.activeInHierarchy !== false && typeof c?.string === 'string' &&
      networkOverlayText.test(normalizeUiText(c.string))).length > 0;
  }

  // Read only active dialogs. A retry marker never overrides a terminal message.
  function connectionIssue(core, allowRetry = false) {
    const fatal = detectFatalTitlePopup(core);
    if (fatal) return { status: 'blocked', reason: fatal.text };
    if (getCurrentPlace(core).onTitle) return { status: 'title', reason: '游戏已返回标题画面' };
    const retry = getErrorHandlingTypeConst().RETRY;
    let retryAvailable = false;
    const disconnectTextRe = /連線已中斷|连接已中断|连线已中断|接続が切断|通信が切断|接続が切れ|連線環境不佳|系统错误|系統錯誤|システムエラー/;
    const netErrorTextRe = /網路發生錯誤|网络发生错误|通信エラー|ネットワークエラー|連線錯誤|連線失敗|伺服器錯誤|サーバーエラー|タイムアウト/;
    for (const {name, comp, node} of countOpenPopups(core)) {
      if (node.active === false || node.activeInHierarchy === false || comp.enabled === false) continue;
      const text = collectNodeText(node);
      if (disconnectTextRe.test(text)) {
        return {status:'disconnected',reason:'连接中断或系统错误'};
      }
      if (/ErrorPopup/i.test(name)) {
        if (/資料無效|资料无效|データが無効/.test(text)) {
          return {status:'blocked', reason:'游戏提示资料无效，已停止提交，请核对关卡与战况'};
        }
        if (allowRetry && getErrorPopupHandlingType(comp) === Number(retry) && typeof comp._onTapButtonEvent === 'function') {
          retryAvailable = true;
          continue;
        }
        return {status:'disconnected',reason:'错误弹窗无法安全重试'};
      }
      if (netErrorTextRe.test(text)) {
        return {status:'disconnected',reason:'网络错误，未找到可核实的重试按钮'};
      }
    }
    if (core?.ready && core.scene) {
      const nonPopupLayers = walkSceneComponents(core.scene, (name, comp, node) =>
        Boolean(
          name &&
          /Error|Dialog|MessageBox|Alert|Modal/i.test(name) &&
          !/Popup|NewsView|BattleEndResult/i.test(name) &&
          !raidRewardPopup.test(name) &&
          comp.enabled !== false &&
          comp.isValid !== false &&
          node.active !== false &&
          node.activeInHierarchy !== false
        )
      );
      for (const { name, node } of nonPopupLayers) {
        const text = collectNodeText(node);
        if (/資料無效|资料无效|データが無効/.test(text)) {
          return { status: 'blocked', reason: '游戏提示资料无效，已停止提交，请核对关卡与战况' };
        }
        if (disconnectTextRe.test(text) || netErrorTextRe.test(text)) {
          return { status: 'disconnected', reason: '连接中断或网络错误' };
        }
        if (/Error/i.test(name)) {
          return { status: 'disconnected', reason: '检测到错误提示层，无法安全重试' };
        }
      }
    }
    if (!retryAvailable && hasNetworkOverlay(core)) {
      return {status:'disconnected', reason:'游戏显示网络错误，请只刷新当前账号的游戏窗口，回到主页后核对进度'};
    }
    return null;
  }

  function roomKey(cd) {
    return cd && ['string','number'].includes(typeof cd) ? sha256Hex('raid-room:' + cd) : '';
  }

  const BLOCKING_RECOVERY_POPUP_RE = /ErrorPopup|ConfirmPopup|BattleEndResult/i;
  const DANGEROUS_LOGIN_POPUP_NAME_RE = /Error|Confirm|BattleEndResult|Shop|Purchase|Buy|Payment|Gacha|Auth|Login(?:Account|Form|Input)|Delete|Retire|Continue|Resume/i;
  const DANGEROUS_LOGIN_POPUP_TEXT_RE = /购买|購買|購入|课金|課金|支付|消費|消耗|消费|删除|刪除|削除|撤退|放弃|放棄|リタイア|引き継ぎ|引继|引繼|账号|帳號|アカウント|登录已失效|登入已失效|重新登录|重新登入|再ログイン|中断.*战|中断.*戦|中斷.*戰|中斷的戰鬥|继续.*战|繼續.*戰|バトル.*再開|再開しますか|神绊石|神絆石|原神石|ジェム|ダイヤ|有償|無償|有偿|无偿|石を消費|石を使用|スタミナ|回復|回复|恢復|日付|日期|メンテナンス|维护|維護|エラー|错误|錯誤|通信|無效|無効|重複登入|重复登录|他の端末/i;
  const SAFE_HOME_INFO_POPUP_RE = /NewsView|NewsPopup|NoticePopup|HomeNotice|HomeBanner|BannerPopup|CampaignPopup|EventNotice|EventBanner|PickupPopup|RecommendPopup|InformationPopup|InfoPopup|AnnouncementPopup|LoginNotice|TopicPopup|GuidePopup|TutorialPopup|LikeCountNoticePopup|ReceiveItemListPopup|RandomReceiveListPopup|ReceiveListPopup|AchieveUserListPopup|UserLevelUpPopup|ReleaseNewStoryPopup|ReleaseNewUnitPopup|ReleaseNewAreaPopup|BattleFirstClearRewardPopup|FirstClearRewardPopup|BattleFriendRequestPopup|FriendRequestPopup/i;
  const SAFE_GENERIC_TEXT_POPUP_RE = /SimpleTextPopup|SimpleFullWidthTextPopup|MessagePopup/i;

  function getActivePopups(core) {
    if (!core || !core.ready || !core.scene) return [];
    const popups = countOpenPopups(core);
    const extraViews = walkSceneComponents(
      core.scene,
      (cname) => Boolean(cname && /(?:News|Notice|Announcement|Information|HomeBanner|CampaignBanner|EventBanner|LoginNotice)View$/i.test(cname))
    );
    const seen = new Set();
    const result = [];
    for (const item of [...popups, ...extraViews]) {
      if (!item || !item.comp || item.comp.enabled === false || item.comp.isValid === false) continue;
      if (item.node && (item.node.isValid === false || item.node.active === false || item.node.activeInHierarchy === false)) continue;
      if (seen.has(item.comp)) continue;
      seen.add(item.comp);
      result.push(item);
    }
    return result;
  }

  function isSafeDismissibleHomePopup(item, includeBulkConfirm = false) {
    if (!item || !item.name || !item.comp) return false;
    if (includeBulkConfirm && /DailyBulkSkipBattleEndResult/i.test(item.name)) {
      const text = item.node ? collectNodeText(item.node) : '';
      return !FATAL_POPUP_TEXT_RE.test(text);
    }
    if (BLOCKING_RECOVERY_POPUP_RE.test(item.name) || DANGEROUS_LOGIN_POPUP_NAME_RE.test(item.name)) return false;
    const text = item.node ? collectNodeText(item.node) : '';
    if (FATAL_POPUP_TEXT_RE.test(text)) return false;
    if (SAFE_HOME_INFO_POPUP_RE.test(item.name)) return true;
    if (SAFE_GENERIC_TEXT_POPUP_RE.test(item.name)) {
      return !DANGEROUS_LOGIN_POPUP_TEXT_RE.test(text);
    }
    return false;
  }

  function closePopupComponent(item) {
    const { comp, node, name } = item || {};
    if (!comp) return false;
    try {
      if (typeof comp._onTapCloseButton === 'function') {
        comp._onTapCloseButton();
        return true;
      }
      if (typeof comp.close === 'function') {
        comp.close();
        return true;
      }
      const cancelTextRe = /^(?:关闭|關閉|閉じる|キャンセル|取消|いいえ|✕|×|X|CLOSE)$/i;
      const okTextRe = /^(?:确认|確認|OK)$/i;
      const popupName = String(name || getCompClassName(comp) || '');
      const isConfirmOrFriendOrGeneric =
        /Confirm|FriendRequest/i.test(popupName) || SAFE_GENERIC_TEXT_POPUP_RE.test(popupName);
      const isStrictlySafeInfo =
        !isConfirmOrFriendOrGeneric && SAFE_HOME_INFO_POPUP_RE.test(popupName);
      let commonBtns = [];
      if (node && typeof node.getComponentsInChildren === 'function') {
        commonBtns = (node.getComponentsInChildren('CommonButton') || []).filter(
          (b) => b && b.node && b.node.activeInHierarchy !== false && b.interactable !== false && typeof b._tapEventFunc === 'function'
        );
        const cancelPicked = commonBtns.find((b) => cancelTextRe.test(collectNodeText(b.node).trim()));
        if (cancelPicked) {
          cancelPicked._tapEventFunc();
          return true;
        }
        if (isStrictlySafeInfo && commonBtns.length === 1) {
          const btnText = collectNodeText(commonBtns[0].node).trim();
          if (okTextRe.test(btnText)) {
            commonBtns[0]._tapEventFunc();
            return true;
          }
        }
      }
      if (
        isStrictlySafeInfo &&
        commonBtns.length <= 1 &&
        comp.okButton &&
        comp.okButton.node &&
        comp.okButton.node.activeInHierarchy !== false &&
        (!comp.cancelButton || !comp.cancelButton.node || comp.cancelButton.node.activeInHierarchy === false)
      ) {
        comp.okButton.node.emit('touchend');
        return true;
      }
    } catch {}
    return false;
  }

  function recoveryProbeWithoutTap(core) {
    const place = getCurrentPlace(core);
    const battleRoot = (core.SceneConst && core.SceneConst.ROOT_NAME && core.SceneConst.ROOT_NAME.BATTLE) || 'BATTLE';
    const rootName = core.sceneMgr && core.sceneMgr._currentRootName;
    return core.ready && core.scene && place.inGame &&
      place.key !== battleRoot && place.key !== 'BATTLE' &&
      rootName !== battleRoot && rootName !== 'BATTLE' &&
      !core.sceneMgr?.isDuringTransition?.() && !isClientLoading() && !connectionIssue(core) &&
      !findActiveLoginBonusNode(core.scene) &&
      getActivePopups(core).length === 0;
  }

  let lastTitleTap = 0;
  let lastStartupNoticeTap = 0;
  let lastLoginBonusSkipAt = 0;
  let lastHomePopupDismissAt = 0;
  let homeRecoverySettleCount = 0;
  let unknownRecoveryPopupProbes = 0;

  function tryDismissSafeHomeLoginPopup(core) {
    if (!core || !core.ready || !core.scene || connectionIssue(core)) return false;
    const safePopups = getActivePopups(core).filter((item) => isSafeDismissibleHomePopup(item, false));
    if (safePopups.length === 0) return false;
    if (Date.now() - lastHomePopupDismissAt < 1200) return true;
    const target = safePopups[safePopups.length - 1];
    lastHomePopupDismissAt = Date.now();
    closePopupComponent(target);
    const ButtonUtils = req('ButtonUtils');
    if (ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
      try { ButtonUtils.enableAllButtons(); } catch {}
    }
    return true;
  }

  function isStartupNoticeText(text) {
    if (!text || FATAL_POPUP_TEXT_RE.test(text)) return false;
    if (/维护|維護|メンテナンス|错误|錯誤|エラー|登录|登入|ログイン|账号|帳號|アカウント|引继|引繼|引き継ぎ|不一致|不整合/i.test(text)) {
      return false;
    }
    let hits = 0;
    if (/播放音乐|播放音樂|音声が再生|音声が出|音が出/i.test(text)) hits++;
    if (/Wi-?Fi环境|Wi-?Fi環境/i.test(text)) hits++;
    if (/年满18|年滿18|18周岁|18周歲|18歳以上/i.test(text)) hits++;
    return hits >= 2;
  }

  function tryDismissStartupNoticePopup(core) {
    if (!core || !core.ready || !core.scene) return false;
    const issue = connectionIssue(core);
    if (issue && issue.status !== 'title') return false;
    const candidates = walkSceneComponents(
      core.scene,
      (cname, c, n) => Boolean(cname && /Popup|Dialog|Notice|Caution|Attention|Modal/i.test(cname) && c.enabled !== false && n.activeInHierarchy !== false)
    );
    let target = null;
    for (const item of candidates) {
      if (isStartupNoticeText(collectNodeText(item.node))) {
        target = item;
        break;
      }
    }
    if (!target) return false;
    if (Date.now() - lastStartupNoticeTap < 2000) return true;
    lastStartupNoticeTap = Date.now();

    const { node, comp } = target;
    const okTextRe = /^(?:确认|確認|OK|はい|关闭|關閉|閉じる)$/i;
    try {
      const commonBtns = node && typeof node.getComponentsInChildren === 'function'
        ? (node.getComponentsInChildren('CommonButton') || []).filter(
            (b) => b && b.node && b.node.activeInHierarchy !== false && b.interactable !== false && typeof b._tapEventFunc === 'function'
          )
        : [];
      const pickedCommon = commonBtns.find((b) => okTextRe.test(collectNodeText(b.node).trim())) || commonBtns[0];
      if (pickedCommon) {
        pickedCommon._tapEventFunc();
        return true;
      }

      const ccBtns = [];
      const stack = [node];
      let visited = 0;
      while (stack.length > 0 && visited < 400) {
        const cur = stack.pop();
        if (!cur || cur.active === false || cur.activeInHierarchy === false) continue;
        visited++;
        const btn = (cur._components || []).find(
          (c) => c && c.enabled !== false && c.interactable !== false && (c.__classname__ === 'cc.Button' || (c.constructor && c.constructor.name === 'cc.Button'))
        );
        if (btn) ccBtns.push({ btn, btnNode: cur });
        const children = cur.children || cur._children || [];
        for (let i = children.length - 1; i >= 0; i--) {
          if (children[i]) stack.push(children[i]);
        }
      }
      const pickedCc = ccBtns.find(({ btnNode }) => okTextRe.test(collectNodeText(btnNode).trim())) || ccBtns[0];
      if (pickedCc) {
        const { btn, btnNode } = pickedCc;
        if (window.cc && window.cc.Component && window.cc.Component.EventHandler && Array.isArray(btn.clickEvents) && btn.clickEvents.length > 0) {
          window.cc.Component.EventHandler.emitEvents(btn.clickEvents, { target: btnNode, currentTarget: btnNode });
        } else if (typeof btnNode.emit === 'function') {
          btnNode.emit('click', btn);
          btnNode.emit('touchend');
        }
        return true;
      }

      if (comp && typeof comp._onTapButtonEvent === 'function') {
        comp._onTapButtonEvent();
      } else if (comp && typeof comp._onTapOkButton === 'function') {
        comp._onTapOkButton();
      } else if (comp && typeof comp._onTapCloseButton === 'function') {
        comp._onTapCloseButton();
      } else if (comp && comp._events && comp._events.CLOSE && typeof comp.requestEvent === 'function') {
        comp.requestEvent('CLOSE');
        if (typeof comp.close === 'function') comp.close();
      } else if (comp && typeof comp.close === 'function') {
        comp.close();
      }
    } catch {}
    return true;
  }

  function findActiveLoginBonusNode(scene) {
    if (!scene) return null;
    const stack = [scene];
    let visited = 0;
    while (stack.length > 0 && visited < 4000) {
      const node = stack.pop();
      if (!node || node.active === false || node.activeInHierarchy === false) continue;
      visited++;
      if (/^LoginBonus/i.test(String(node.name || ''))) return node;
      const comps = node._components || [];
      for (const c of comps) {
        const cname = String((c && (c.__classname__ || c.name || (c.constructor && c.constructor.name))) || '');
        if (/LoginBonus/i.test(cname) && c.enabled !== false) return node;
      }
      const children = node.children || node._children || [];
      for (let i = children.length - 1; i >= 0; i--) {
        if (children[i]) stack.push(children[i]);
      }
    }
    return null;
  }

  function tryDismissLoginBonusSkip(core) {
    if (!core || !core.ready || !core.scene || connectionIssue(core)) return false;
    const lbNode = findActiveLoginBonusNode(core.scene);
    if (!lbNode) return false;
    if (Date.now() - lastLoginBonusSkipAt < 2500) return true; // Present, waiting cooldown

    // Look for known LoginBonus skip button node or enabled SKIP cc.Button inside LoginBonus subtree
    const stack = [lbNode];
    let skipBtnNode = null;
    let skipBtnComp = null;
    let visited = 0;
    while (stack.length > 0 && visited < 800) {
      const n = stack.pop();
      if (!n || n.active === false || n.activeInHierarchy === false) continue;
      visited++;
      const nName = String(n.name || '');
      const comps = n._components || [];
      const btn = comps.find((c) => c && c.enabled !== false && (c.__classname__ === 'cc.Button' || (c.constructor && c.constructor.name === 'cc.Button')));
      if (btn && btn.interactable !== false) {
        if (/DmmSkipButton|SkipButton/i.test(nName)) {
          skipBtnNode = n;
          skipBtnComp = btn;
          break;
        }
        const txt = collectNodeText(n).trim();
        if (/^SKIP$/i.test(txt)) {
          skipBtnNode = n;
          skipBtnComp = btn;
        }
      }
      const children = n.children || n._children || [];
      for (let i = children.length - 1; i >= 0; i--) {
        if (children[i]) stack.push(children[i]);
      }
    }

    if (skipBtnComp && skipBtnNode) {
      lastLoginBonusSkipAt = Date.now();
      try {
        if (window.cc && window.cc.Component && window.cc.Component.EventHandler && Array.isArray(skipBtnComp.clickEvents) && skipBtnComp.clickEvents.length > 0) {
          window.cc.Component.EventHandler.emitEvents(skipBtnComp.clickEvents, { target: skipBtnNode, currentTarget: skipBtnNode });
        } else if (typeof skipBtnNode.emit === 'function') {
          skipBtnNode.emit('click', skipBtnComp);
          skipBtnNode.emit('touchend');
        }
      } catch {}
      return true;
    }

    // Fallback: component-level skip handler on LoginBonus itself
    const lbComps = lbNode._components || [];
    for (const c of lbComps) {
      if (!c || c.enabled === false) continue;
      for (const fn of ['_onTapSkipButton', 'onTapSkipButton', 'onClickSkip', 'skip']) {
        if (typeof c[fn] === 'function') {
          lastLoginBonusSkipAt = Date.now();
          try { c[fn](); } catch {}
          return true;
        }
      }
    }
    return true; // LoginBonus still active
  }

  function recoveryProbe(expectedAccount) {
    const core = getCore();
    if (stopRequested) return {status:'blocked',reason:'用户已停止'};
    if (!core.ready || !core.scene || core.sceneMgr?.isDuringTransition?.()) {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes = 0;
      return {status:'loading'};
    }
    const issue = connectionIssue(core);
    if (issue?.status === 'blocked') {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes = 0;
      return issue;
    }
    const fp = computeAccountFingerprint(core.basic);
    if (!expectedAccount || (fp && fp !== expectedAccount)) {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes = 0;
      return {status:'blocked',reason:'重连后账号不一致，已停止'};
    }
    const place = getCurrentPlace(core);
    if (!place.inGame && tryDismissStartupNoticePopup(core)) {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes = 0;
      return {status:'loading'};
    }
    if (issue?.status === 'title') {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes = 0;
      // Only TAP START. Never confirm an unknown dialog or a login prompt.
      if (!countOpenPopups(core).length && Date.now()-lastTitleTap >= 2500) {
        const anim = walkSceneComponents(core.scene, n=>/TitleAnimation$/.test(n))[0]?.comp;
        if (anim?._isLoaded && !anim._isTaped && typeof anim._onTapScreen === 'function') {
          lastTitleTap = Date.now();
          anim._onTapScreen();
        }
      }
      return {status:'loading'};
    }
    if (issue || !core.basic || !place.inGame || !fp || isClientLoading()) {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes = 0;
      return {status:'loading'};
    }
    if (tryDismissLoginBonusSkip(core)) {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes = 0;
      return {status:'loading'};
    }
    if (tryDismissSafeHomeLoginPopup(core)) {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes = 0;
      return {status:'loading'};
    }
    const activePopups = getActivePopups(core);
    if (activePopups.some((p) => BLOCKING_RECOVERY_POPUP_RE.test(p.name))) {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes = 0;
      return {status:'blocked',reason:'请先核对游戏内确认或结算弹窗'};
    }
    if (activePopups.length > 0) {
      homeRecoverySettleCount = 0;
      unknownRecoveryPopupProbes += 1;
      if (unknownRecoveryPopupProbes <= 5) {
        return {status:'loading'};
      }
      return {status:'blocked',reason:'游戏内存在未关闭的提示弹窗，请手动关闭后核对战况'};
    }
    unknownRecoveryPopupProbes = 0;
    if (!recoveryProbeWithoutTap(core)) {
      homeRecoverySettleCount = 0;
      return {status:'blocked',reason:'请先核对游戏内确认或结算弹窗'};
    }
    homeRecoverySettleCount += 1;
    if (homeRecoverySettleCount < 2) {
      return {status:'loading'};
    }
    return {status:'ready'};
  }

  // Recovery deliberately has no path to joinBattle, appearBattle, use or receiveResult.
  async function reconcileRaid(expectedAccount, prior, expiresAt) {
    const epoch = stopEpoch;
    const core = getCore();
    const blocked = reason => ({status:'blocked',reason});
    const valid = () => {
      const live = getCore();
      return epoch === stopEpoch && !stopRequested && Date.now() < expiresAt &&
        live.dao === core.dao && live.sceneMgr === core.sceneMgr &&
        computeAccountFingerprint(live.basic) === expectedAccount &&
        recoveryProbeWithoutTap(live);
    };
    if (!expectedAccount || !valid()) return blocked('重连身份或画面无法核实');
    const {GameConst,Singleton,SingletonConst,SceneConst} = core;
    if (!prior) return raidSessionReleased(core) ? {status:'ready'} : blocked('发现其他未结战斗，停止扫描');
    if (!prior.room || !prior.stage) return blocked('缺少原房间信息，禁止重新入场');
    const service = Singleton[prior.event ? SingletonConst.SERVICE_EVENT_RAID : SingletonConst.SERVICE_RAID];
    if (!service) return blocked('无法读取原 RAID 服务');
    if (service.getUserData) {
      await withTimeout(callCb(service.getUserData,service),12000,'核实 RAID 记录');
      const loadEnd = Math.min(expiresAt, Date.now() + 3000);
      while (!stopRequested && isClientLoading() && Date.now() < loadEnd) {
        await sleep(200);
      }
    }
    if (!valid()) return blocked('核对战况时账号或画面变化');
    const session = core.dao.BattleSession;
    if (raidSessionReleased(core)) {
      const list = await withTimeout(callCb(service.getList,service),15000,'核实原房间战历');
      if (valid() && raidSessionReleased(core) && list?.unreceivedResultList?.some(item=>roomKey(item.raidCd)===prior.room)) {
        return {status:'ended'};
      }
      return blocked('未确认原房间战果，禁止重复入场');
    }
    const type = prior.event ? GameConst.BATTLE_TYPE.EVENT_RAID : GameConst.BATTLE_TYPE.RAID;
    const cd = session?.getRaidCd?.();
    if (type == null || session?.canResume?.() !== true || session.getBattleType?.() !== type || roomKey(cd)!==prior.room) {
      return blocked('战斗类型或房间已更换，已停止');
    }
    const result = await withTimeout(submitNative(resolve => service.resumeBattle(cd,
      (err,stage,users,logs)=>resolve({err,stage,users,logs})), 'resume'),15000,'恢复原 RAID');
    const active = core.dao.BattleSession;
    if (!valid() || result.err ||
        (!raidSessionReleased(core) && (active?.getBattleType?.() !== type || roomKey(active?.getRaidCd?.()) !== prior.room)) ||
        String(result.stage?.stageId)!==String(prior.stage) ||
        (result.stage?.battleType != null && result.stage.battleType !== type) ||
        (result.stage?.raidCd && roomKey(result.stage.raidCd)!==prior.room)) {
      return blocked('原 RAID 恢复回执未通过核验');
    }
    const ButtonUtils = req('ButtonUtils');
    const LoadingUtils = req('LoadingUtils');
    if (ButtonUtils && ButtonUtils.enableAllButtons) ButtonUtils.enableAllButtons();
    if (LoadingUtils && LoadingUtils.forceActiveLoading && GameConst?.LOADING_TYPE) {
      LoadingUtils.forceActiveLoading(GameConst.LOADING_TYPE.SIMPLE, false);
    }
    core.sceneMgr.transition(SceneConst.ROOT_NAME.BATTLE,SceneConst.WINDOW_NO.TOP,false,
      getFullAutoBattleParams({stageModel:result.stage,joinedUsers:result.users||[],actionLogs:result.logs||[],
        autoRescueType:prior.autoRescue ? GameConst.AUTO_RESCUE_TYPE.ON : GameConst.AUTO_RESCUE_TYPE.OFF}),undefined,true);
    return {status:'resumed'};
  }

  // Quest/event battle recovery: strictly resume an existing BattleSession for the exact same stageId.
  // Never calls startBattle and never spends extra AP.
  async function reconcileQuestBattle(expectedAccount, prior, expiresAt) {
    const epoch = stopEpoch;
    const core = getCore();
    const blocked = reason => ({ status: 'blocked', reason });
    const valid = () => {
      const live = getCore();
      return epoch === stopEpoch && !stopRequested && Date.now() < expiresAt &&
        live.dao === core.dao && live.sceneMgr === core.sceneMgr &&
        computeAccountFingerprint(live.basic) === expectedAccount &&
        recoveryProbeWithoutTap(live);
    };
    if (!expectedAccount || !valid()) return blocked('重连身份或画面无法核实');
    if (!prior || !prior.stage) return blocked('缺少原关卡信息，禁止自动恢复');
    const { GameConst, Singleton, SingletonConst, SceneConst } = core;
    const session = core.dao && core.dao.BattleSession;
    if (!session || !hasResumableBattleSession(core) || session.canResume?.() !== true) {
      return blocked('原战斗会话已结束或不可恢复，请核对关卡进度，勿重复出击');
    }
    const bt = session.getBattleType?.() ?? session.battleType;
    const sessionStage = session.stageId ?? safeCall(session, 'getStageId', null);
    if (bt == null || bt === GameConst.BATTLE_TYPE.RAID || bt === GameConst.BATTLE_TYPE.EVENT_RAID ||
        (sessionStage != null && String(sessionStage) !== String(prior.stage))) {
      return blocked('当前战斗会话与原关卡不一致，已安全停止');
    }
    const isEventType =
      bt === GameConst.BATTLE_TYPE.EVENT_QUEST ||
      bt === GameConst.BATTLE_TYPE.EVENT_SCORE_ATTACK ||
      bt === GameConst.BATTLE_TYPE.EVENT_SIN_SCORE_ATTACK_V2 ||
      bt === GameConst.BATTLE_TYPE.EVENT_GROWTH_QUEST ||
      bt === GameConst.BATTLE_TYPE.EVENT_EXPLORE_QUEST ||
      bt === GameConst.BATTLE_TYPE.EVENT_EXPLORE_QUEST_CHALLENGE ||
      Boolean(prior.isEvent);
    const service = Singleton[isEventType ? SingletonConst.SERVICE_EVENT_QUEST : SingletonConst.SERVICE_QUEST];
    if (!service || typeof service.resumeBattle !== 'function') {
      return blocked('无法读取关卡恢复服务');
    }
    const dataKey = isEventType ? SingletonConst.EVENT_QUEST_DATA : SingletonConst.QUEST_DATA;
    const modelProp = isEventType ? 'eventQuestModel' : 'questModel';
    if (dataKey && (!Singleton[dataKey] || !Singleton[dataKey][modelProp]) && typeof service.getQuestData === 'function') {
      const qm = await withTimeout(callCb(service.getQuestData, service), 15000, '同步关卡数据以恢复原战斗');
      const loadEnd = Math.min(expiresAt, Date.now() + 3000);
      while (!stopRequested && (isClientLoading() || core.sceneMgr?.isDuringTransition?.()) && Date.now() < loadEnd) {
        await sleep(200);
      }
      if (!valid()) return blocked('恢复原战斗期间账号或画面已变化');
      if (qm) {
        if (!Singleton[dataKey]) Singleton[dataKey] = {};
        Singleton[dataKey][modelProp] = qm;
      }
    }
    const liveSession = core.dao && core.dao.BattleSession;
    if (!liveSession || !hasResumableBattleSession(core) || liveSession.canResume?.() !== true) {
      return blocked('原战斗会话已结束或不可恢复，请核对关卡进度，勿重复出击');
    }
    const liveBt = liveSession.getBattleType?.() ?? liveSession.battleType;
    const liveStage = liveSession.stageId ?? safeCall(liveSession, 'getStageId', null);
    if (liveBt == null || liveBt === GameConst.BATTLE_TYPE.RAID || liveBt === GameConst.BATTLE_TYPE.EVENT_RAID ||
        (liveStage != null && String(liveStage) !== String(prior.stage))) {
      return blocked('当前战斗会话与原关卡不一致，已安全停止');
    }
    const resumeReply = await withTimeout(
      submitNative((resolve, reject) => {
        try {
          service.resumeBattle((...args) => {
            if (args.length === 1) return resolve({ stageModel: args[0] });
            if (args.length >= 2) {
              const errStatus = args[0];
              const model = args[1];
              if (errStatus != null && Number(errStatus) !== 0) {
                return resolve({ errStatus, stageModel: null });
              }
              return resolve({ errStatus: 0, stageModel: model });
            }
            return resolve({ stageModel: null });
          });
        } catch (err) {
          reject(err);
        }
      }, 'resume'),
      15000,
      '恢复原关卡战斗'
    );
    const stageModel = resumeReply && resumeReply.stageModel;
    if (!valid() || !resumeReply || (resumeReply.errStatus != null && Number(resumeReply.errStatus) !== 0) || !stageModel) {
      return blocked('原关卡战斗恢复失败，请手动刷新核对');
    }
    if (questBattleReplyProblem(stageModel, prior.stage, GameConst.BATTLE_TYPE)) {
      return blocked('恢复返回的关卡回执校验失败，已安全停止');
    }
    const resumedStageId = stageModel.stageId ?? safeCall(stageModel, 'getStageId', null);
    if (resumedStageId == null || String(resumedStageId) !== String(prior.stage)) {
      return blocked('恢复返回的关卡与原关卡不匹配，已安全停止');
    }
    if (prior.questPollId != null) {
      const exit = questExitFor(prior.questPollId, prior.stage);
      exit.epoch = epoch;
      exit.fp = expectedAccount;
    }
    markCurrentSceneResultsStale(core);
    const ButtonUtils = req('ButtonUtils');
    const LoadingUtils = req('LoadingUtils');
    if (ButtonUtils && ButtonUtils.enableAllButtons) ButtonUtils.enableAllButtons();
    if (LoadingUtils && LoadingUtils.forceActiveLoading && GameConst?.LOADING_TYPE) {
      LoadingUtils.forceActiveLoading(GameConst.LOADING_TYPE.SIMPLE, false);
    }
    core.sceneMgr.transition(
      SceneConst.ROOT_NAME.BATTLE,
      SceneConst.WINDOW_NO.TOP,
      false,
      getFullAutoBattleParams({ stageModel }),
      undefined,
      true
    );
    return { status: 'resumed' };
  }

  let battleNetRetryState = { key: null, count: 0, lastAt: 0 };
  function tryHandleBattleNetworkRetryPopup(core, pollKey) {
    if (!core?.ready || !core.scene || stopRequested) return null;
    const EHT = getErrorHandlingTypeConst();
    const retryCode = Number.isFinite(Number(EHT.RETRY)) ? Number(EHT.RETRY) : 3;
    const popups = countOpenPopups(core).filter(({ name, node, comp }) => {
      if (!/ErrorPopup/i.test(name)) return false;
      if (node && (node.active === false || node.activeInHierarchy === false)) return false;
      if (comp && comp.enabled === false) return false;
      return getErrorPopupHandlingType(comp) === retryCode;
    });
    if (popups.length === 0) return null;

    const { node, comp } = popups[0];
    const text = collectNodeText(node);
    if (FATAL_POPUP_TEXT_RE.test(text)) return null;

    const key = String(pollKey ?? 'battle');
    if (battleNetRetryState.key !== key) {
      battleNetRetryState = { key, count: 0, lastAt: 0 };
    }
    const maxRetries = 3;
    const now = Date.now();
    if (battleNetRetryState.lastAt && now - battleNetRetryState.lastAt < 3000) {
      return { state: 'retrying_network', waiting: true, retryCount: battleNetRetryState.count, maxRetries };
    }
    if (battleNetRetryState.count >= maxRetries) {
      return {
        state: 'desync_title',
        recoverable: true,
        reason: `战斗中网络波动自动重试已达上限（${maxRetries}次），已安全中止挂机，请检查网络或代理`,
      };
    }
    if (typeof comp._onTapButtonEvent === 'function') {
      battleNetRetryState.count += 1;
      battleNetRetryState.lastAt = now;
      try {
        comp._onTapButtonEvent();
      } catch {
        return { state: 'desync_title', recoverable: true, reason: '尝试点击网络重试弹窗失败，已安全中止挂机' };
      }
      return { state: 'retrying_network', retryCount: battleNetRetryState.count, maxRetries };
    }
    return null;
  }

  function assertRaidPage(core = getCore()) {
    const issue = connectionIssue(core);
    if (issue && issue.status !== 'title') throw new Error(issue.reason);
    if (!core.ready || !getCurrentPlace(core).inGame) {
      throw new Error('RAID 游戏画面已离开或未就绪，请手动进入游戏核实');
    }
  }

  function closeSafePopups(includeBulkConfirm = false) {
    const core = getCore();
    if (!core.ready || !core.scene || connectionIssue(core)) return 0;
    const ButtonUtils = req('ButtonUtils');
    const popups = getActivePopups(core);
    let closed = 0;
    for (const item of popups) {
      if (isSafeDismissibleHomePopup(item, includeBulkConfirm)) {
        if (closePopupComponent(item)) closed++;
      }
    }
    if (tryDismissLoginBonusSkip(core)) {
      closed++;
    }
    if (closed > 0 && ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
      try { ButtonUtils.enableAllButtons(); } catch {}
    }
    return closed;
  }

  async function settleHomePopups(maxWaitMs = 5000, includeBulkConfirm = false) {
    const deadline = Date.now() + Math.max(500, Number(maxWaitMs) || 5000);
    let closedAny = false;
    let recheckedClean = false;
    while (!stopRequested && Date.now() < deadline) {
      const core = getCore();
      if (!core.ready || !core.scene) break;
      const issue = connectionIssue(core);
      if (issue) throw new Error(issue.reason);
      if (core.sceneMgr?.isDuringTransition?.() || isClientLoading()) {
        recheckedClean = false;
        await sleep(280);
        continue;
      }
      const hadLoginBonus = Boolean(findActiveLoginBonusNode(core.scene));
      const safeCount = getActivePopups(core).filter((item) => isSafeDismissibleHomePopup(item, includeBulkConfirm)).length;
      if (hadLoginBonus || safeCount > 0) {
        closedAny = true;
        recheckedClean = false;
        closeSafePopups(includeBulkConfirm);
        await sleep(450);
        continue;
      }
      if (closedAny && !recheckedClean) {
        recheckedClean = true;
        await sleep(450);
        continue;
      }
      break;
    }
    return closedAny;
  }

  function refreshGlobalHeader() {
    const core = getCore();
    if (!core.ready) return;
    const { Singleton, SingletonConst } = core;
    try {
      if (Singleton[SingletonConst.EVENT_USER_UPDATE] && typeof Singleton[SingletonConst.EVENT_USER_UPDATE].rise === 'function') {
        Singleton[SingletonConst.EVENT_USER_UPDATE].rise();
      }
      if (Singleton[SingletonConst.EVENT_BADGE_UPDATE] && typeof Singleton[SingletonConst.EVENT_BADGE_UPDATE].rise === 'function') {
        Singleton[SingletonConst.EVENT_BADGE_UPDATE].rise();
      }
    } catch {}
  }

  function isRegularRaidReleased(core) {
    const FunctionLockUtils = req('FunctionLockUtils');
    const SystemLockUtils = req('SystemLockUtils');
    const { GameConst } = core;
    if (FunctionLockUtils && FunctionLockUtils.isLocked(GameConst.FUNCTION_ID.RAID)) return false;
    if (SystemLockUtils && SystemLockUtils.isLocked(GameConst.SYSTEM_LOCK_TYPE.RAID)) return false;
    return true;
  }

  function matchesRaidEvent(stage, event) {
    const id = Number(safeCall(stage, 'getEventId', 0));
    const world = Number(safeCall(stage, 'getWorldId', 0));
    return id > 0 ? id === Number(event.getEventId()) :
      world > 0 && world === Number(safeCall(event, 'getWorldId', 0));
  }

  function eventRaidStages(core, events) {
    const utils = req('EventRaidUtils');
    const loaded = safeCall(utils, 'getRaidStageMasters', []);
    const stages = loaded?.length ? loaded : core.dao.EventRaidStageMasters || [];
    return stages.filter(stage => {
      if (!events.some(event => matchesRaidEvent(stage, event))) return false;
      try {
        return !utils?.isOpenArea || (stage.getAreaId && utils.isOpenArea(stage.getAreaId()));
      } catch { return false; }
    });
  }

  function eventRaidLevels(core, events) {
    const levels = eventRaidStages(core, events).map(stage => Number(safeCall(stage, 'getDifficulty', 0)));
    return [...new Set(levels.filter(d => Number.isSafeInteger(d) && d > 0))].sort((a, b) => a - b);
  }

  function getActiveRaidEvents(core) {
    const EventMasterUtils = req('EventMasterUtils');
    if (!EventMasterUtils || typeof EventMasterUtils.getMainMasterAvailable !== 'function') return [];
    const { GameConst } = core;
    return (EventMasterUtils.getMainMasterAvailable() || []).filter((e) => {
      const et = e.getEventType();
      return (
        et === GameConst.EVENT_TYPE.RAID ||
        et === GameConst.EVENT_TYPE.RAID_BOX ||
        et === GameConst.EVENT_TYPE.NO_EXPEDITION_EVENT_RAID
      );
    });
  }

  /**
   * Finds all 0-cost, 0-SKU free items in active shops (e.g. Daily Free 50 Gems pack!)
   */
  function findClaimableFreeShopItems(core) {
    const ShopUtils = req('ShopUtils');
    const ShopSceneConst = req('ShopSceneConst');
    if (!ShopUtils || !ShopSceneConst || !core.dao || !core.dao.ShopDetailMasters || !core.dao.UserShopHistories) {
      return [];
    }

    const shopIds = new Set();
    const hasActiveMainMasters = typeof ShopUtils.getActiveMainMasters === 'function';
    if (hasActiveMainMasters) {
      try {
        for (const m of ShopUtils.getActiveMainMasters() || []) {
          const sid = m && typeof m.getShopId === 'function' ? m.getShopId() : null;
          if (sid != null && sid !== ShopSceneConst.SHOP_ID?.GOLD && sid !== ShopSceneConst.SHOP_ID?.VESTORIA_PASS) {
            shopIds.add(sid);
          }
        }
      } catch {}
    } else {
      for (const sid of Object.values(ShopSceneConst.SHOP_ID || {})) {
        if (sid !== ShopSceneConst.SHOP_ID.GOLD && sid !== ShopSceneConst.SHOP_ID.VESTORIA_PASS) {
          shopIds.add(sid);
        }
      }
    }

    const claimable = [];
    const seenListIds = new Set();

    for (const shopId of shopIds) {
      let details = [];
      try {
        details = ShopUtils.getActiveDetailMasters(shopId) || [];
      } catch {
        continue;
      }
      const parseStrictZeroableInt = (v) => {
        if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? v : NaN;
        if (typeof v === 'string') {
          const t = v.trim();
          if (!t || !/^\d+$/.test(t)) return NaN;
          const n = Number(t);
          return Number.isSafeInteger(n) ? n : NaN;
        }
        return NaN;
      };
      for (const d of details) {
        if (!d || typeof d.getListId !== 'function') continue;
        const listId = d.getListId();
        if (seenListIds.has(listId)) continue;
        // STRICT FREE-ITEM GUARD: missing getter or unknown cost/sku/price must never pass as free
        if (typeof d.getSkuId !== 'function' || typeof d.getCostCount !== 'function') continue;
        const skuId = parseStrictZeroableInt(d.getSkuId());
        const costCount = parseStrictZeroableInt(d.getCostCount());
        if (!Number.isFinite(skuId) || !Number.isFinite(costCount) || skuId !== 0 || costCount !== 0) continue;
        if (typeof d.getPrice === 'function') {
          const price = parseStrictZeroableInt(d.getPrice());
          if (!Number.isFinite(price) || price !== 0) continue;
        }
        if (typeof d.getCostItemType === 'function') {
          const costType = parseStrictZeroableInt(d.getCostItemType());
          const PAID_GEM = core.GameConst?.ITEM_TYPE?.PAID_GEM;
          const BALANCE_GEM = core.GameConst?.ITEM_TYPE?.BALANCE_GEM;
          if (!Number.isFinite(costType)) continue;
          if ((PAID_GEM != null && costType === PAID_GEM) || (BALANCE_GEM != null && costType === BALANCE_GEM)) continue;
        }
        if (ShopUtils.isOrderPack && ShopUtils.isOrderPack(shopId, listId)) continue;

        const remain = parseStrictZeroableInt(ShopUtils.getRemainCount(d));
        if (!Number.isFinite(remain) || remain <= 0) continue;

        seenListIds.add(listId);
        let freeGems = 0;
        try {
          const sep = ShopUtils.getSeparatedItemSet(d);
          const allItems = [...(sep.mainItems || []), ...(sep.bonusItems || [])];
          for (const it of allItems) {
            if (it.itemType === core.GameConst.ITEM_TYPE.FREE_GEM) {
              freeGems += (it.count || 0) * remain;
            }
          }
        } catch {
          if (d.getItemType() === core.GameConst.ITEM_TYPE.FREE_GEM) {
            freeGems += (d.getCount() || 0) * remain;
          }
        }

        claimable.push({
          shopId: d.getShopId(),
          listId,
          remain,
          freeGems,
          name: (typeof d.getName === 'function' && d.getName()) || '無料アイテム',
          master: d,
        });
      }
    }

    return claimable;
  }

  /**
   * Shared Potion Recovery Helpers (strictly recovery items only — NEVER spends Gems!)
   */
  let stopRequested = false;
  let stopEpoch = 0;

  function requestStop() {
    stopEpoch++;
    if (questExit) questExit.launch = null;
    stopRequested = true;
    return true;
  }

  function clearStop() {
    stopRequested = false;
    return true;
  }

  function toDateSortValue(val) {
    if (val === null || val === undefined || val === '') return null;
    if (val instanceof Date) {
      const t = val.getTime();
      return Number.isFinite(t) ? t : null;
    }
    if (typeof val === 'number') return Number.isFinite(val) ? val : null;
    const s = String(val).trim();
    if (!s) return null;
    const compact = s.match(/^(19\d{2}|20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:(\d{2})(\d{2})(\d{2}))?$/);
    if (compact) {
      const dt = new Date(
        Number(compact[1]),
        Number(compact[2]) - 1,
        Number(compact[3]),
        Number(compact[4] || 0),
        Number(compact[5] || 0),
        Number(compact[6] || 0)
      );
      return Number.isFinite(dt.getTime()) ? dt.getTime() : s;
    }
    const ms = Date.parse(s.replace(/\//g, '-'));
    return Number.isFinite(ms) ? ms : s;
  }

  function compareDateValues(a, b) {
    const va = toDateSortValue(a);
    const vb = toDateSortValue(b);
    if (va === null && vb === null) return 0;
    if (va === null) return 1;
    if (vb === null) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return va - vb;
    return String(va).localeCompare(String(vb));
  }

  async function recoverApIfNeeded(minApNeeded, maxPotionsAllowed = 5, onSpent = null, limitedOnly = false) {
    const core = getCore();
    if (!core.ready || !core.basic) return { used: 0, ap: 0, items: [] };
    const { Singleton, SingletonConst, GameConst, ItemUtils, UserUtils } = core;
    const ItemMasterUtils = req('ItemMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const itemService = Singleton[SingletonConst.SERVICE_ITEM];

    const maxAllowed = Math.max(0, Math.floor(Number(maxPotionsAllowed) || 0));
    let curAp = UserUtils.getUserBasicData().getCurrentStamina();
    if (stopRequested || curAp >= minApNeeded || maxAllowed <= 0 || !itemService || !ItemMasterUtils || !DateTimeUtils) {
      return { used: 0, ap: curAp, items: [] };
    }

    const now = DateTimeUtils.getCurrentDate();
    const isLimitedPotion = (m) => {
      const toD = m && typeof m.getToDate === 'function' ? m.getToDate() : null;
      return Boolean(toD && GameConst.MAX_TO_DATE != null && compareDateValues(toD, GameConst.MAX_TO_DATE) < 0);
    };
    const candidates = (ItemMasterUtils.getItemsByType(GameConst.ITEM_TYPE.AP_RECOVERY) || [])
      .filter((m) => {
        if (!m) return false;
        const mType = typeof m.getItemType === 'function' ? Number(m.getItemType()) : null;
        if (mType != null && mType !== Number(GameConst.ITEM_TYPE.AP_RECOVERY)) return false;
        const mid = Number(typeof m.getItemId === 'function' ? m.getItemId() : 0);
        if (!Number.isSafeInteger(mid) || mid <= 0) return false;
        return DateTimeUtils.isDateInRange(now, m.getFromDate(), m.getToDate()) && (!limitedOnly || isLimitedPotion(m));
      })
      .slice()
      .sort((a, b) => {
        const aLim = isLimitedPotion(a) ? 0 : 1;
        const bLim = isLimitedPotion(b) ? 0 : 1;
        if (aLim !== bLim) return aLim - bLim;
        if (aLim === 0) {
          const cmp = compareDateValues(a.getToDate?.(), b.getToDate?.());
          if (cmp !== 0) return cmp;
        }
        return Number(b.getItemId()) - Number(a.getItemId());
      });

    let usedTotal = 0;
    const usedLabels = [];
    let unconfirmed = false;
    let submittedUnknown = false;
    let unconfirmedCount = 0;

    for (const master of candidates) {
      if (stopRequested || curAp >= minApNeeded || usedTotal >= maxAllowed || unconfirmed) break;
      const itemId = Number(master.getItemId());
      let usedHere = 0;

      try {
        while (!stopRequested && curAp < minApNeeded && usedTotal < maxAllowed && curAp < GameConst.MAX_AP - 80) {
          const beforeOwned = ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.AP_RECOVERY, itemId) || 0;
          if (beforeOwned <= 0) break;
          const beforeAp = curAp;
          const blocked = getBlockedBattleStateReason();
          if (blocked) throw new Error(blocked);
          const useRes = await withTimeout(writeCb(itemService.use, itemService, itemId, 1, 0), 12000, '使用体力回复药');
          if (isErrorObj(useRes)) throw useRes;
          let afterOwned = ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.AP_RECOVERY, itemId) || 0;
          let afterAp = UserUtils.getUserBasicData().getCurrentStamina();
          if (afterOwned >= beforeOwned && isExplicitServiceRejection(useRes)) {
            break;
          }
          if (afterAp <= beforeAp) {
            for (let waitIdx = 0; waitIdx < 3 && !stopRequested; waitIdx++) {
              await sleep(120);
              afterOwned = ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.AP_RECOVERY, itemId) || 0;
              afterAp = UserUtils.getUserBasicData().getCurrentStamina();
              if (afterAp > beforeAp) break;
            }
            if (afterOwned >= beforeOwned && afterAp <= beforeAp) {
              unconfirmed = true;
              submittedUnknown = true;
              unconfirmedCount += 1;
              break;
            }
          }
          const confirmedUsed = afterOwned < beforeOwned ? Math.max(1, beforeOwned - afterOwned) : 1;
          usedTotal += confirmedUsed;
          usedHere += confirmedUsed;
          curAp = afterAp;
          if (typeof onSpent === 'function') {
            onSpent(confirmedUsed, `${master.getName()}×${confirmedUsed}`);
          }
          if (afterAp <= beforeAp) {
            // Inventory decreased while AP sync is delayed: stop instead of drinking extra bottles
            unconfirmed = true;
            break;
          }
        }
      } catch (err) {
        if (usedHere > 0) {
          usedLabels.push(`${master.getName()}×${usedHere}`);
        }
        if (operation) operation.rejected = true;
        if (usedTotal > 0) refreshGlobalHeader();
        if (err && typeof err === 'object') {
          err.potionsUsed = usedTotal;
          err.potionItems = usedLabels;
        }
        throw err;
      }
      if (usedHere > 0) {
        usedLabels.push(`${master.getName()}×${usedHere}`);
      }
    }

    if ((unconfirmed || submittedUnknown) && operation) {
      operation.rejected = true;
    }
    if (usedTotal > 0) refreshGlobalHeader();
    return { used: usedTotal, ap: curAp, items: usedLabels, unconfirmed, submittedUnknown, unconfirmedCount };
  }

  async function recoverBpIfNeeded(minBpNeeded, maxPotionsAllowed = 5, onSpent = null, limitedOnly = false) {
    const core = getCore();
    if (!core.ready || !core.basic) return { used: 0, bp: 0, items: [] };
    const { Singleton, SingletonConst, GameConst, ItemUtils, UserUtils } = core;
    const ItemMasterUtils = req('ItemMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const itemService = Singleton[SingletonConst.SERVICE_ITEM];

    const maxAllowed = Math.max(0, Math.floor(Number(maxPotionsAllowed) || 0));
    let curBp = UserUtils.getUserBasicData().getCurrentBattlePoint();
    if (stopRequested || curBp >= minBpNeeded || maxAllowed <= 0 || !itemService || !ItemMasterUtils || !DateTimeUtils) {
      return { used: 0, bp: curBp, items: [] };
    }

    const now = DateTimeUtils.getCurrentDate();
    const isLimitedPotion = (m) => {
      const toD = m && typeof m.getToDate === 'function' ? m.getToDate() : null;
      return Boolean(toD && GameConst.MAX_TO_DATE != null && compareDateValues(toD, GameConst.MAX_TO_DATE) < 0);
    };
    const candidates = (ItemMasterUtils.getItemsByType(GameConst.ITEM_TYPE.BP_RECOVERY) || [])
      .filter((m) => {
        if (!m) return false;
        const mType = typeof m.getItemType === 'function' ? Number(m.getItemType()) : null;
        if (mType != null && mType !== Number(GameConst.ITEM_TYPE.BP_RECOVERY)) return false;
        const mid = Number(typeof m.getItemId === 'function' ? m.getItemId() : 0);
        if (!Number.isSafeInteger(mid) || mid <= 0) return false;
        return DateTimeUtils.isDateInRange(now, m.getFromDate(), m.getToDate()) && (!limitedOnly || isLimitedPotion(m));
      })
      .slice()
      .sort((a, b) => {
        const aLim = isLimitedPotion(a) ? 0 : 1;
        const bLim = isLimitedPotion(b) ? 0 : 1;
        if (aLim !== bLim) return aLim - bLim;
        if (aLim === 0) {
          const cmp = compareDateValues(a.getToDate?.(), b.getToDate?.());
          if (cmp !== 0) return cmp;
        }
        const ai = typeof a.getIndex === 'function' ? a.getIndex() : 0;
        const bi = typeof b.getIndex === 'function' ? b.getIndex() : 0;
        return bi - ai;
      });

    let usedTotal = 0;
    const usedLabels = [];
    let unconfirmed = false;
    let submittedUnknown = false;
    let unconfirmedCount = 0;

    for (const master of candidates) {
      if (stopRequested || curBp >= minBpNeeded || usedTotal >= maxAllowed || unconfirmed) break;
      const itemId = Number(master.getItemId());
      let usedHere = 0;

      const readPerBottleRecovery = (m) => {
        for (const fn of ['getRecoveryValue', 'getEffectValue', 'getAddValue', 'getValue']) {
          if (m && typeof m[fn] === 'function') {
            const v = Number(m[fn]());
            if (Number.isFinite(v) && v > 0) return v;
          }
        }
        return null;
      };
      const perBottleBp = readPerBottleRecovery(master);
      let pendingBatch = 1;
      try {
        while (!stopRequested && curBp < minBpNeeded && usedTotal < maxAllowed && curBp < GameConst.MAX_BP - 5) {
          const beforeOwned = ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.BP_RECOVERY, itemId) || 0;
          if (beforeOwned <= 0) break;
          const need = Math.max(1, Math.ceil(minBpNeeded - curBp));
          const bottlesNeeded = perBottleBp != null
            ? Math.max(1, Math.floor(need / perBottleBp) || 1)
            : 1;
          const batch = Math.floor(Math.min(beforeOwned, maxAllowed - usedTotal, bottlesNeeded));
          if (batch <= 0) break;
          pendingBatch = batch;
          const beforeBp = curBp;
          const blocked = getBlockedBattleStateReason();
          if (blocked) throw new Error(blocked);
          const useRes = await withTimeout(writeCb(itemService.use, itemService, itemId, batch, 0), 12000, '使用救援BP回复药');
          if (isErrorObj(useRes)) throw useRes;
          let afterOwned = ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.BP_RECOVERY, itemId) || 0;
          let afterBp = UserUtils.getUserBasicData().getCurrentBattlePoint();
          if (afterOwned >= beforeOwned && isExplicitServiceRejection(useRes)) {
            break;
          }
          if (afterBp <= beforeBp) {
            for (let waitIdx = 0; waitIdx < 3 && !stopRequested; waitIdx++) {
              await sleep(120);
              afterOwned = ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.BP_RECOVERY, itemId) || 0;
              afterBp = UserUtils.getUserBasicData().getCurrentBattlePoint();
              if (afterBp > beforeBp) break;
            }
            if (afterOwned >= beforeOwned && afterBp <= beforeBp) {
              unconfirmed = true;
              submittedUnknown = true;
              unconfirmedCount += batch;
              break;
            }
          }
          const confirmedUsed = afterOwned < beforeOwned ? Math.max(1, beforeOwned - afterOwned) : batch;
          usedTotal += confirmedUsed;
          usedHere += confirmedUsed;
          curBp = afterBp;
          if (typeof onSpent === 'function') {
            onSpent(confirmedUsed, `${master.getName()}×${confirmedUsed}`);
          }
          if (afterBp <= beforeBp) {
            unconfirmed = true;
            break;
          }
        }
      } catch (err) {
        if (usedHere > 0) {
          usedLabels.push(`${master.getName()}×${usedHere}`);
        }
        if (operation) operation.rejected = true;
        if (usedTotal > 0) refreshGlobalHeader();
        if (err && typeof err === 'object') {
          err.potionsUsed = usedTotal;
          err.potionItems = usedLabels;
        }
        throw err;
      }
      if (usedHere > 0) {
        usedLabels.push(`${master.getName()}×${usedHere}`);
      }
    }

    if ((unconfirmed || submittedUnknown) && operation) {
      operation.rejected = true;
    }
    if (usedTotal > 0) refreshGlobalHeader();
    return { used: usedTotal, bp: curBp, items: usedLabels, unconfirmed, submittedUnknown, unconfirmedCount };
  }

  /**
   * Unread Story Unlock Verification Helper
   */
  function buildUnitStoryConditionIndex(core) {
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const SummonMasterUtils = req('SummonMasterUtils');
    const SkinMasterUtils = req('SkinMasterUtils');
    const StoryUtils = req('StoryUtils');
    const map = new Map();

    try {
      if (CharacterUtils && CharacterMasterUtils && core.dao.UserCharacters) {
        for (const uc of core.dao.UserCharacters) {
          const charId = uc.getCharacterId();
          const level = uc.getLevel();
          const cm = CharacterMasterUtils.getMainMaster(charId);
          if (!cm) continue;
          const contents = CharacterMasterUtils.getContentsMastersForNewGet(cm.getContentsGroupId()) || [];
          for (const c of contents) {
            const sid = c.getContentsId();
            const reqLv = typeof c.getConditionLevel === 'function' ? c.getConditionLevel() : 0;
            const reqPrev = typeof c.getConditionContentsId === 'function' ? c.getConditionContentsId() : 0;
            const lvOk = !(reqLv > 0) || level >= reqLv;
            const prevStory = reqPrev ? (StoryUtils && StoryUtils.getStory(reqPrev)) : null;
            const prevOk = !reqPrev || Boolean(prevStory && prevStory.getIsRead());
            const prevEntry = map.get(sid);
            map.set(sid, {
              unitKind: 'character',
              unitName: cm.getName(),
              unlocked: Boolean((prevEntry && prevEntry.unlocked) || (lvOk && prevOk)),
            });
          }
        }
      }
    } catch {}

    try {
      if (SummonUtils && SummonMasterUtils && core.dao.UserSummons) {
        for (const us of core.dao.UserSummons) {
          const sumId = us.getSummonId();
          const level = us.getLevel();
          const sm = SummonMasterUtils.getMainMaster(sumId);
          if (!sm) continue;
          const contents = SummonMasterUtils.getContentsMastersForNewGet(sm.getContentsGroupId()) || [];
          for (const c of contents) {
            const sid = c.getContentsId();
            const reqLv = typeof c.getConditionLevel === 'function' ? c.getConditionLevel() : 0;
            const reqPrev = typeof c.getConditionContentsId === 'function' ? c.getConditionContentsId() : 0;
            const lvOk = !(reqLv > 0) || level >= reqLv;
            const prevStory = reqPrev ? (StoryUtils && StoryUtils.getStory(reqPrev)) : null;
            const prevOk = !reqPrev || Boolean(prevStory && prevStory.getIsRead());
            const prevEntry = map.get(sid);
            map.set(sid, {
              unitKind: 'summon',
              unitName: sm.getName(),
              unlocked: Boolean((prevEntry && prevEntry.unlocked) || (lvOk && prevOk)),
            });
          }
        }
      }
    } catch {}

    try {
      if (SkinMasterUtils && core.dao.UserSkins) {
        for (const usk of core.dao.UserSkins) {
          const skinId = typeof usk.getSkinId === 'function' ? usk.getSkinId() : 0;
          if (!skinId) continue;
          const skm = SkinMasterUtils.getSkinMainMastersBySkinId(skinId);
          const contents = SkinMasterUtils.getSkinContentsMastersBySkinId(skinId) || [];
          for (const c of contents) {
            const sid = c.getContentsId();
            const reqPrev = typeof c.getConditionContentsId === 'function' ? c.getConditionContentsId() : 0;
            const prevStory = reqPrev ? (StoryUtils && StoryUtils.getStory(reqPrev)) : null;
            const prevOk = !reqPrev || Boolean(prevStory && prevStory.getIsRead());
            map.set(sid, {
              unitKind: 'skin',
              unitName: skm && typeof skm.getName === 'function' ? skm.getName() : `皮肤`,
              unlocked: prevOk,
            });
          }
        }
      }
    } catch {}

    return map;
  }

  function collectUnreadStoriesInMemory(core, filterCategories = null) {
    const StoryUtils = req('StoryUtils');
    const StoryMasterUtils = req('StoryMasterUtils');
    if (!StoryUtils || !StoryMasterUtils || !core.dao || !core.dao.UserStories) {
      return { total: 0, estimatedGems: 0, skippedAdult: 0, counts: {}, list: [] };
    }

    const { GameConst, Singleton, SingletonConst } = core;
    const SCAT = GameConst.STORY_CATEGORY;
    const env = Singleton[SingletonConst.ENVIRONMENT];
    const isAdultEnv = Boolean(env && typeof env.isAdult === 'function' && env.isAdult());
    const unitCondMap = buildUnitStoryConditionIndex(core);

    const released = StoryUtils.getUserReleaseStoriesFilterDateInRange() || [];
    const counts = {
      character: 0,
      summon: 0,
      main: 0,
      side: 0,
      event: 0,
      other: 0,
    };
    let skippedAdult = 0;
    let estimatedGems = 0;
    const list = [];

    const sorted = released
      .filter((u) => u && !u.getIsRead())
      .slice()
      .sort((a, b) => a.getStoryId() - b.getStoryId());

    const seenStoryIds = new Set();

    for (const us of sorted) {
      const storyId = us.getStoryId();
      if (seenStoryIds.has(storyId)) continue;
      seenStoryIds.add(storyId);
      const cat = us.getCategory();
      const mm = StoryMasterUtils.getMainMaster(storyId);
      if (!mm) continue;

      const isAdultStory = mm.getContentType() === GameConst.STORY_CONTENT_TYPE.ADULT;
      if (isAdultStory && !isAdultEnv) {
        skippedAdult++;
        continue;
      }

      let bucket = 'other';
      let unitLabel = '';
      if (cat === SCAT.UNIT || cat === SCAT.SKIN) {
        const info = unitCondMap.get(storyId);
        if (info) {
          if (!info.unlocked) continue;
          bucket = info.unitKind === 'summon' ? 'summon' : 'character';
          unitLabel = info.unitName || '';
        } else {
          bucket = 'character';
        }
      } else if (cat === SCAT.MAIN_QUEST) {
        bucket = 'main';
      } else if (cat === SCAT.SIDE_STORY) {
        bucket = 'side';
      } else if (cat === SCAT.EVENT_QUEST || cat === SCAT.RAID) {
        bucket = 'event';
      } else {
        continue;
      }

      counts[bucket] = (counts[bucket] || 0) + 1;
      if (filterCategories && Array.isArray(filterCategories) && !filterCategories.includes(bucket)) {
        continue;
      }

      let gemReward = 0;
      try {
        const rm = mm.getRewardId() ? StoryMasterUtils.getRewardMaster(mm.getRewardId()) : null;
        if (rm && rm.getItemType() === GameConst.ITEM_TYPE.FREE_GEM) {
          gemReward = rm.getCount() || 0;
        }
      } catch {}
      estimatedGems += gemReward;

      const title = [unitLabel, mm.getTitle && mm.getTitle(), mm.getName && mm.getName()]
        .filter((s) => s && String(s).trim())
        .join(' · ');

      list.push({
        storyId,
        bucket,
        title: title || '未读剧情',
        gemReward,
        isAdultStory,
        isSample: false,
      });
    }

    // Also scan unowned Characters & Summons' Episode 1 (酒馆/相遇剧情, readStory with isSample=true)
    try {
      const CharacterMasterUtils = req('CharacterMasterUtils');
      const SummonMasterUtils = req('SummonMasterUtils');
      const DateTimeUtils = req('DateTimeUtils');
      const now = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
        ? DateTimeUtils.getCurrentDate()
        : null;
      const inRange = (fromDate, toDate) => {
        if (!DateTimeUtils || !now || typeof DateTimeUtils.isDateInRange !== 'function') return false;
        try {
          return Boolean(DateTimeUtils.isDateInRange(now, fromDate, toDate));
        } catch {
          return false;
        }
      };

      const ownedCharIds = new Set(
        ((core.dao && core.dao.UserCharacters) || []).map((uc) => uc.getCharacterId())
      );
      const ownedSummonIds = new Set(
        ((core.dao && core.dao.UserSummons) || []).map((us) => us.getSummonId())
      );

      const scanUnownedUnitGroup = (masters, ownedSet, masterUtils, bucket) => {
        if (!Array.isArray(masters) || !masterUtils) return;
        for (const m of masters) {
          if (!m) continue;
          const uid = bucket === 'summon'
            ? (m.getSummonId && m.getSummonId())
            : (m.getCharacterId && m.getCharacterId());
          if (!uid || ownedSet.has(uid)) continue;
          if (
            typeof m.getReleaseStartDate === 'function' &&
            typeof m.getReleaseEndDate === 'function' &&
            !inRange(m.getReleaseStartDate(), m.getReleaseEndDate())
          ) {
            continue;
          }
          const groupId = m.getContentsGroupId && m.getContentsGroupId();
          if (!groupId) continue;
          const contents = masterUtils.getContentsMastersForNewGet(groupId) || [];
          const first = contents[0];
          if (!first) continue;
          const cType = typeof first.getContentType === 'function' ? first.getContentType() : 0;
          if (
            GameConst.CONTENT_TYPE &&
            cType !== GameConst.CONTENT_TYPE.SCENARIO &&
            cType !== GameConst.CONTENT_TYPE.ADULT_SCENARIO
          ) {
            continue;
          }
          const storyId = first.getContentsId && first.getContentsId();
          if (!storyId || seenStoryIds.has(storyId)) continue;

          const existingUserStory = StoryUtils.getUserStory(storyId);
          if (existingUserStory && existingUserStory.getIsRead()) continue;

          // Match EpisodeUnitStoryDetailLayer._checkLevelCondition (virtual unowned unit is Lv.1)
          const reqLv = typeof first.getConditionLevel === 'function' ? Number(first.getConditionLevel() || 0) : 0;
          if (reqLv > 1) continue;
          const reqPrev = typeof first.getConditionContentsId === 'function' ? Number(first.getConditionContentsId() || 0) : 0;
          if (reqPrev) {
            const prevSt = StoryUtils.getStory(reqPrev);
            if (!prevSt || !prevSt.getIsRead()) continue;
          }

          const mm = StoryMasterUtils.getMainMaster(storyId);
          if (!mm) continue;
          if (
            typeof mm.getFromDate === 'function' &&
            typeof mm.getToDate === 'function' &&
            !inRange(mm.getFromDate(), mm.getToDate())
          ) {
            continue;
          }

          const isAdultStory = mm.getContentType() === GameConst.STORY_CONTENT_TYPE.ADULT;
          if (isAdultStory && !isAdultEnv) {
            skippedAdult++;
            continue;
          }

          seenStoryIds.add(storyId);
          counts[bucket] = (counts[bucket] || 0) + 1;
          if (filterCategories && Array.isArray(filterCategories) && !filterCategories.includes(bucket)) {
            continue;
          }

          let gemReward = 0;
          try {
            const rm = mm.getRewardId() ? StoryMasterUtils.getRewardMaster(mm.getRewardId()) : null;
            if (rm && rm.getItemType() === GameConst.ITEM_TYPE.FREE_GEM) {
              gemReward = rm.getCount() || 0;
            }
          } catch {}
          estimatedGems += gemReward;

          const unitName = (m.getName && m.getName()) || '';
          const title = [unitName ? `${unitName}（未拥有·酒馆）` : '未拥有·酒馆', mm.getName && mm.getName()]
            .filter((s) => s && String(s).trim())
            .join(' · ');

          list.push({
            storyId,
            bucket,
            title: title || '未拥有角色酒馆剧情',
            gemReward,
            isAdultStory,
            isSample: true,
          });
        }
      };

      scanUnownedUnitGroup(core.dao.CharacterMainMasters, ownedCharIds, CharacterMasterUtils, 'character');
      scanUnownedUnitGroup(core.dao.SummonMainMasters, ownedSummonIds, SummonMasterUtils, 'summon');
    } catch {}

    // Also scan unlocked past/archive Event stories (往期活动剧情, EpisodeEventStoryPopup)
    // Mirrors EpisodeQuestStoryItem._isLockContent & _isNewContent:
    // stories in open EVENT_QUEST groups that are not yet in UserStories (or whose toDate <= now)
    // are unlocked when readType is NONE, DATE_IN_RANGE with toDate <= now, USER_ITEM owned, or released.
    try {
      const DateTimeUtils = req('DateTimeUtils');
      const FunctionLockUtils = req('FunctionLockUtils');
      const ItemUtils = req('ItemUtils');
      const eventFuncId = GameConst.FUNCTION_ID && GameConst.FUNCTION_ID.EVENT;
      const eventLocked = Boolean(
        eventFuncId &&
        FunctionLockUtils &&
        typeof FunctionLockUtils.isLocked === 'function' &&
        FunctionLockUtils.isLocked(eventFuncId)
      );
      const RTYPE = GameConst.STORY_READ_TYPE || { NONE: 0, USER_DATA: 1, DATE_IN_RANGE: 2, PLAY_STAGE: 3, USER_ITEM: 4 };
      if (!eventLocked && SCAT && SCAT.EVENT_QUEST && typeof StoryMasterUtils.getOpenGroupMasters === 'function') {
        const now = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
          ? DateTimeUtils.getCurrentDate()
          : null;
        const hasStarted = (fromDate) => {
          if (!DateTimeUtils || !now || typeof DateTimeUtils.isDateInRange !== 'function') return false;
          try {
            return Boolean(DateTimeUtils.isDateInRange(now, fromDate));
          } catch {
            return false;
          }
        };
        const userItemIds = new Set(
          ((ItemUtils && typeof ItemUtils.getUserItems === 'function' ? ItemUtils.getUserItems() : []) || [])
            .filter((it) => it && (typeof it.getCount !== 'function' || Number(it.getCount()) > 0))
            .map((it) => (typeof it.getItemId === 'function' ? it.getItemId() : null))
            .filter((id) => id != null)
        );
        const eqModel = Singleton[SingletonConst.EVENT_QUEST_DATA] && Singleton[SingletonConst.EVENT_QUEST_DATA].eventQuestModel;
        const groups = StoryMasterUtils.getOpenGroupMasters(SCAT.EVENT_QUEST) || [];

        for (const group of groups) {
          if (!group || typeof group.getGroupId !== 'function') continue;
          const groupId = group.getGroupId();
          const groupLabel = (typeof group.getName === 'function' && group.getName()) ||
            (typeof group.getFilePath === 'function' && group.getFilePath()) ||
            '往期活动';
          const stories = (typeof StoryMasterUtils.getMainMastersByGroupId === 'function'
            ? StoryMasterUtils.getMainMastersByGroupId(groupId)
            : []) || [];

          for (const mm of stories) {
            if (!mm || typeof mm.getStoryId !== 'function') continue;
            const storyId = mm.getStoryId();
            if (!storyId || seenStoryIds.has(storyId)) continue;
            if (!hasStarted(typeof mm.getFromDate === 'function' ? mm.getFromDate() : null)) continue;

            const existing = StoryUtils.getUserStory(storyId);
            if (existing && existing.getIsRead()) continue;

            const readType = typeof mm.getReadType === 'function' ? mm.getReadType() : RTYPE.USER_DATA;
            const toDate = typeof mm.getToDate === 'function' ? mm.getToDate() : null;
            const releasedByUser = Boolean(
              existing && (!eqModel || typeof eqModel.isReleasedStory !== 'function' || eqModel.isReleasedStory(storyId))
            );
            const unlockedByArchive =
              releasedByUser ||
              readType === RTYPE.NONE ||
              (readType === RTYPE.DATE_IN_RANGE && Boolean(now) && Boolean(toDate) && toDate <= now) ||
              (readType === RTYPE.USER_ITEM && typeof mm.getReleasedItemId === 'function' && userItemIds.has(mm.getReleasedItemId()));

            if (!unlockedByArchive) continue;

            const isAdultStory = mm.getContentType() === GameConst.STORY_CONTENT_TYPE.ADULT;
            if (isAdultStory && !isAdultEnv) {
              skippedAdult++;
              continue;
            }

            seenStoryIds.add(storyId);
            counts.event = (counts.event || 0) + 1;
            if (filterCategories && Array.isArray(filterCategories) && !filterCategories.includes('event')) {
              continue;
            }

            let gemReward = 0;
            try {
              const rm = mm.getRewardId() ? StoryMasterUtils.getRewardMaster(mm.getRewardId()) : null;
              if (rm && rm.getItemType() === GameConst.ITEM_TYPE.FREE_GEM) {
                gemReward = rm.getCount() || 0;
              }
            } catch {}
            estimatedGems += gemReward;

            const title = [groupLabel, mm.getTitle && mm.getTitle(), mm.getName && mm.getName()]
              .filter((s) => s && String(s).trim())
              .join(' · ');

            list.push({
              storyId,
              bucket: 'event',
              title: title || '往期活动剧情',
              gemReward,
              isAdultStory,
              isSample: false,
            });
          }
        }
      }
    } catch {}

    return {
      total: list.length,
      allUnlockedUnread: Object.values(counts).reduce((a, b) => a + b, 0),
      estimatedGems,
      skippedAdult,
      counts,
      list,
    };
  }

  function detectCapabilities(core) {
    const c = core || getCore();
    if (!c || !c.ready) return null;
    const { Singleton, SingletonConst, GameConst, dao } = c;
    const hasSvc = (key) => Boolean(Singleton && SingletonConst && SingletonConst[key] && Singleton[SingletonConst[key]]);
    const hasMod = (name) => Boolean(req(name));
    const hasDao = (key) => Boolean(dao && Object.prototype.hasOwnProperty.call(dao, key));

    const cap = (supported, reason) => (supported ? { supported: true, reason: '' } : { supported: false, reason });

    const vipOk = hasSvc('SERVICE_VIP') && hasMod('VIPMasterUtils');
    const quizOk = hasMod('QuizMasterUtils') && (hasSvc('SERVICE_QUIZ') || hasDao('QuizMainMasters') || hasDao('UserQuizzes'));
    const growthOk = hasMod('EvolveQuestMasterUtils') && GameConst.WORLD_ID?.EVOLVE_QUEST != null && hasSvc('SERVICE_QUEST');
    const bpOk = hasSvc('SERVICE_BATTLE_PASS') || hasDao('UserBattlePasses');
    const harvestOk = hasSvc('SERVICE_HARVEST') && hasMod('HarvestMasterUtils');
    const expeditionOk = hasMod('ExpeditionUtils') && (hasSvc('SERVICE_EXPEDITION') || hasDao('UserExpeditions'));
    const boxGachaOk = hasSvc('SERVICE_EVENT_GACHA') && hasMod('EventGachaMasterUtils') && hasMod('EventBoxGachaViewModel');
    const equipSaleOk = hasSvc('SERVICE_EQUIPMENT') && hasMod('EquipmentUtils');
    const shopOk = hasMod('ShopUtils') && hasMod('ShopSceneConst');
    const guildOk = hasSvc('SERVICE_GUILD') || hasMod('GuildUtils');
    const questOk = hasMod('QuestMasterUtils') && hasMod('QuestUtils');
    const missionOk = hasMod('MissionUtils');
    const presentOk = hasSvc('SERVICE_PRESENT') || hasMod('BadgeUtils');
    const gachaOk = hasSvc('SERVICE_GACHA') || hasMod('GachaMasterUtils');
    const ringOk =
      hasMod('RingMasterUtils') &&
      hasMod('RingUtils') &&
      Boolean(GameConst && GameConst.ITEM_TYPE && (GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY || GameConst.ITEM_TYPE.RING_ABILITY));
    const scoreAttackOk = hasMod('SoloScoreAttackMasterUtils') || hasMod('GuildScoreAttackMasterUtils');

    return {
      // Daily tasks
      freeGemShop: cap(shopOk, '当前版本缺少商店模块'),
      vipReward: cap(vipOk, '台服当前版本暂未实装 VIP 系统'),
      dailyQuiz: cap(quizOk, '台服当前版本暂未实装每日答题'),
      freeGacha: cap(gachaOk, '当前版本缺少扭蛋模块'),
      goldShop: cap(shopOk, '当前版本缺少金币商店模块'),
      guildCheer: cap(guildOk, '当前版本缺少公会模块'),
      dailyTraining: cap(questOk, '当前版本缺少日常关卡模块'),
      growthQuest: cap(growthOk, '当前客户端的仗魂锻霸模块尚未就绪'),
      eventDailyQuests: cap(hasSvc('SERVICE_EVENT_QUEST') && hasMod('EventQuestUtils') && hasMod('DateTimeUtils'), '当前版本缺少活动关卡模块'),
      harvest: cap(harvestOk, '台服当前版本暂未实装欧特房间'),
      expedition: cap(expeditionOk, '台服当前版本暂未实装远征系统'),
      missions: cap(missionOk, '当前版本缺少任务模块'),
      battlePass: cap(bpOk, '台服当前版本暂未实装通行证'),
      eventBoxGacha: cap(boxGachaOk, '当前版本缺少活动箱子池模块'),
      equipSale: cap(equipSaleOk, '当前版本缺少武器仓库模块'),
      presents: cap(presentOk, '当前版本缺少礼物箱模块'),
      // Major tabs / modules
      ringForge: cap(ringOk, '台服当前版本暂未实装戒指词条洗练系统'),
      scoreAttack: cap(scoreAttackOk, '台服当前版本暂未实装武斗会/积分战系统'),
    };
  }

  function runDiagnosticsProbe() {
    const core = getCore();
    const AssetLoaderCls = req('AssetLoader');
    const assetLoader =
      (core.Singleton && core.SingletonConst && core.Singleton[core.SingletonConst.ASSET_LOADER]) ||
      (AssetLoaderCls && AssetLoaderCls.instance) ||
      null;
    const hostUrl =
      (assetLoader && typeof assetLoader.getHostUrl === 'function' && assetLoader.getHostUrl()) ||
      (assetLoader && assetLoader._hostUrl) ||
      (assetLoader && assetLoader._loader && assetLoader._loader._hostUrl) ||
      '';

    const capabilities = detectCapabilities(core) || {};
    const unsupported = Object.entries(capabilities)
      .filter(([, v]) => v && v.supported === false)
      .map(([k, v]) => ({ key: k, reason: v.reason }));
    const supported = Object.entries(capabilities)
      .filter(([, v]) => v && v.supported === true)
      .map(([k]) => k);

    return {
      probedAt: new Date().toISOString(),
      bridgeVersion: '3.0.0-tw.14.quest6',
      ready: Boolean(core && core.ready),
      loggedIn: Boolean(core && core.basic),
      frameOrigin: window.location ? window.location.origin : '',
      framePath: window.location ? window.location.pathname : '',
      assetHostUrl: hostUrl || '',
      cocosVersion: window.cc && window.cc.ENGINE_VERSION ? String(window.cc.ENGINE_VERSION) : '',
      sceneName: (core && core.sceneName) || '',
      supportedCount: supported.length,
      unsupportedCount: unsupported.length,
      supported,
      unsupported,
      capabilities,
      sceneConstKeys: core && core.SceneConst ? Object.keys(core.SceneConst).slice(0, 80) : [],
      singletonServiceKeys:
        core && core.SingletonConst
          ? Object.keys(core.SingletonConst).filter((k) => /^SERVICE_/i.test(k)).sort()
          : [],
      daoKeys: core && core.dao ? Object.keys(core.dao).sort() : [],
      questBattleApi: (() => {
        try {
          const s = core && core.Singleton;
          const sc = core && core.SingletonConst;
          const q = s && sc && s[sc.SERVICE_QUEST];
          const eq = s && sc && s[sc.SERVICE_EVENT_QUEST];
          const gc = core && core.GameConst;
          const bc = req('BattleConst');
          const walkProtoMethod = (obj, methodName) => {
            const seen = [];
            let cur = obj;
            for (let depth = 0; depth < 7 && cur; depth++) {
              if (Object.prototype.hasOwnProperty.call(cur, methodName) && typeof cur[methodName] === 'function') {
                const src = String(cur[methodName]).slice(0, 700);
                if (!seen.includes(src)) seen.push(src);
              }
              cur = Object.getPrototypeOf(cur);
            }
            return seen;
          };
          const inspectMod = (modName, re) => {
            const mod = req(modName);
            const proto = mod && (mod.prototype || mod);
            if (!proto) return null;
            const out = {};
            let cur = proto;
            for (let depth = 0; depth < 4 && cur && cur !== Object.prototype; depth++) {
              for (const k of Object.getOwnPropertyNames(cur)) {
                if (out[k] || !re.test(k)) continue;
                if (typeof cur[k] === 'function') {
                  out[k] = String(cur[k]).slice(0, 700);
                }
              }
              cur = Object.getPrototypeOf(cur);
            }
            return Object.keys(out).length ? out : null;
          };
          const stageSample = (core && core.dao && (
            (core.dao.QuestStageMasters && core.dao.QuestStageMasters[0]) ||
            (core.dao.EventQuestStageMasters && core.dao.EventQuestStageMasters[0])
          )) || null;
          const stageMethods = stageSample
            ? Object.getOwnPropertyNames(Object.getPrototypeOf(stageSample)).filter((k) => /boost|multi|stamina|count|limit/i.test(k))
            : [];
          return {
            maxApBoostCount: gc ? gc.MAX_AP_BOOST_COUNT : null,
            questBoostType: gc ? gc.QUEST_BOOST_TYPE : null,
            questBoostTargetType: bc ? bc.QuestBoostTargetType : null,
            questStartBattleChain: q ? walkProtoMethod(q, 'startBattle') : [],
            eventQuestStartBattleChain: eq ? walkProtoMethod(eq, 'startBattle') : [],
            questBoostCounter: inspectMod('QuestBoostCounter', /boost|ap|stamina|calc|limit|count|mult/i),
            questStageConfirmPopup: inspectMod('QuestStageConfirmPopup', /sortie|start|battle|boost/i),
            questSortieDeckSelectWindow: inspectMod('QuestSortieDeckSelectWindow', /sortie|start|battle|boost/i),
            baseQuestService: inspectMod('BaseQuestService', /startBattle/i),
            stageMasterBoostMethods: stageMethods,
          };
        } catch (err) {
          return { error: err && err.message ? err.message : String(err) };
        }
      })(),
    };
  }

  function getSnapshot() {
    const core = getCore();
    if (!core.ready) {
      return { ready: false, reason: core.reason, place: { key: 'LOADING', label: '等待游戏引擎就绪…', inGame: false } };
    }
    const place = getCurrentPlace(core);
    const { basic, GameConst, ItemUtils, dao } = core;
    if (!basic) {
      return { ready: true, loggedIn: false, place };
    }

    let maxAp = 0;
    let maxBp = 5;
    try {
      const CampaignUtils = req('CampaignUtils');
      const apBreak = CampaignUtils && typeof CampaignUtils.getAPLimitBreak === 'function' ? CampaignUtils.getAPLimitBreak() : 0;
      const rpBreak = CampaignUtils && typeof CampaignUtils.getRPLimitBreak === 'function' ? CampaignUtils.getRPLimitBreak() : 0;
      if (basic.mainMaster) {
        maxAp = basic.mainMaster.getMaxStamina() + apBreak;
        maxBp = basic.mainMaster.getMaxBattlePoint() + rpBreak;
      }
    } catch {}

    let gold = 0;
    let skipTickets = 0;
    let apPotions = 0;
    let bpPotions = 0;
    try {
      const ItemMasterUtils = req('ItemMasterUtils');
      const DateTimeUtils = req('DateTimeUtils');
      if (ItemUtils) {
        const goldItem = ItemUtils.getUserItemByTypeAndId(GameConst.ITEM_TYPE.GOLD, GameConst.ITEM_ID.GOLD);
        gold = goldItem ? goldItem.getCount() : 0;
        const skipItem = ItemUtils.getUserItemByTypeAndId(GameConst.ITEM_TYPE.SKIP, GameConst.ITEM_ID.QUEST_SKIP);
        skipTickets = skipItem ? skipItem.getCount() : 0;
        if (ItemMasterUtils && DateTimeUtils) {
          const now = DateTimeUtils.getCurrentDate();
          for (const m of ItemMasterUtils.getItemsByType(GameConst.ITEM_TYPE.AP_RECOVERY) || []) {
            if (DateTimeUtils.isDateInRange(now, m.getFromDate(), m.getToDate())) {
              apPotions += ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.AP_RECOVERY, m.getItemId()) || 0;
            }
          }
          for (const m of ItemMasterUtils.getItemsByType(GameConst.ITEM_TYPE.BP_RECOVERY) || []) {
            if (DateTimeUtils.isDateInRange(now, m.getFromDate(), m.getToDate())) {
              bpPotions += ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.BP_RECOVERY, m.getItemId()) || 0;
            }
          }
        }
      }
    } catch {}

    const badges = {
      freeShopItems: 0,
      freeShopGems: 0,
      vipAvailable: false,
      dailyQuizAvailable: false,
      goldShopItems: 0,
      goldShopCost: 0,
      receivableMissions: 0,
      receivableExpedition: false,
      presentCount: 0,
      dailyAreasRemain: 0,
      growthQuestRemain: null,
      growthQuestLimit: null,
      joinedGuild: false,
      harvestActionable: false,
      unreadStories: 0,
      unreadStoryGems: 0,
      unreadStoryCounts: {},
      activeEvents: [],
    };

    try {
      const freeList = findClaimableFreeShopItems(core);
      badges.freeShopItems = freeList.length;
      badges.freeShopGems = freeList.reduce((acc, x) => acc + (x.freeGems || 0), 0);
    } catch {}

    try {
      const VIPMasterUtils = req('VIPMasterUtils');
      const userVip = core.UserUtils && core.UserUtils.getUserVIPInfo && core.UserUtils.getUserVIPInfo();
      if (VIPMasterUtils && userVip && VIPMasterUtils.isOpen && VIPMasterUtils.isOpen()) {
        let canClaimVip = Boolean(typeof userVip.isAvailable === 'function' && userVip.isAvailable());
        if (!canClaimVip && typeof VIPMasterUtils.getUserMonthlyVIPId === 'function') {
          try {
            const monthlyId = VIPMasterUtils.getUserMonthlyVIPId();
            if (monthlyId) {
              const notRec = VIPMasterUtils.getMonthlyNotReceivedReward(
                monthlyId,
                userVip.getMonthlyReceivedRewardIdList(monthlyId),
                userVip.getMyMonthlyEarnedPaidGem(monthlyId)
              );
              if (Array.isArray(notRec) && notRec.length > 0) canClaimVip = true;
            }
          } catch {}
        }
        badges.vipAvailable = canClaimVip;
      }
    } catch {}

    try {
      const QuizMasterUtils = req('QuizMasterUtils');
      const DateTimeUtils = req('DateTimeUtils');
      if (QuizMasterUtils && DateTimeUtils && dao.QuizMainMasters && dao.UserQuizzes) {
        const mainMaster = QuizMasterUtils.getMainMaster && QuizMasterUtils.getMainMaster();
        if (mainMaster) {
          const todayStr = DateTimeUtils.getCurrentDate().substring(0, 8);
          const recDate = dao.UserQuizzes.getReceiveDate ? String(dao.UserQuizzes.getReceiveDate() || '') : '';
          badges.dailyQuizAvailable = !recDate || recDate.substring(0, 8) < todayStr;
        }
      }
    } catch {}

    try {
      const ShopUtils = req('ShopUtils');
      const ShopSceneConst = req('ShopSceneConst');
      if (ShopUtils && ShopSceneConst && dao.ShopDetailMasters && dao.UserShopHistories) {
        const info = ShopUtils.getSelectItemInfoByShopId(ShopSceneConst.SHOP_ID.GOLD);
        badges.goldShopItems = info && info.listInfo ? info.listInfo.reduce((acc, x) => acc + x.count, 0) : 0;
        badges.goldShopCost = info ? info.totalCostItemCount : 0;
      }
    } catch {}

    try {
      const MissionUtils = req('MissionUtils');
      if (MissionUtils && dao.UserMissions) {
        badges.eventMissions = 0;
        for (const [category,,event] of missionCategories(GameConst.MISSION_CATEGORY, basic.getIsJoinedGuild())) {
          const count = MissionUtils.getUserMissionsByCategory(category)
            .filter(m => missionReady(m) && missionGroupOpen(MissionUtils, m.getMissionGroupId())).length;
          badges.receivableMissions += count;
          if (event) badges.eventMissions += count;
        }
      }
    } catch {}

    try {
      const ExpeditionUtils = req('ExpeditionUtils');
      if (ExpeditionUtils) {
        badges.receivableExpedition = Boolean(ExpeditionUtils.hasReceivableExpedition());
      }
    } catch {}

    try {
      const BadgeUtils = req('BadgeUtils');
      if (BadgeUtils) {
        if (typeof BadgeUtils.getPresentBadgeCount === 'function') {
          badges.presentCount = BadgeUtils.getPresentBadgeCount() || 0;
        }
        if (typeof BadgeUtils.isShowOrtohNurtureBadge === 'function' && dao.UserHarvests && dao.HarvestMainMasters) {
          badges.harvestActionable = Boolean(BadgeUtils.isShowOrtohNurtureBadge());
        }
      }
    } catch {}

    try {
      const QuestMasterUtils = req('QuestMasterUtils');
      const QuestUtils = req('QuestUtils');
      if (QuestMasterUtils && QuestUtils && dao.QuestAreaMasters) {
        const areas = QuestMasterUtils.getAreaMastersByCategory(GameConst.AREA_CATEGORY.DAILY) || [];
        let rem = 0;
        for (const a of areas) {
          rem += QuestUtils.getAreaRemainCount(a.getAreaId()) || 0;
        }
        badges.dailyAreasRemain = rem;
      }
    } catch {}

    const challenge = evolveChallenge(core);
    if (challenge) {
      badges.growthQuestRemain = challenge.remaining;
      badges.growthQuestLimit = challenge.limit;
    }

    try {
      badges.joinedGuild = Boolean(basic.getIsJoinedGuild());
    } catch {}

    try {
      const storyInfo = collectUnreadStoriesInMemory(core, null);
      badges.unreadStories = storyInfo.total;
      badges.unreadStoryGems = storyInfo.estimatedGems;
      badges.unreadStoryCounts = storyInfo.counts;
      badges.skippedAdultStories = storyInfo.skippedAdult;
    } catch {}

    try {
      const EventMasterUtils = req('EventMasterUtils');
      const EventGachaMasterUtils = req('EventGachaMasterUtils');
      const EventQuestUtils = req('EventQuestUtils');
      if (EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function' && dao.EventMainMasters) {
        const evs = EventMasterUtils.getMainMasterAvailable() || [];
        const userEvQuests = (EventQuestUtils && typeof EventQuestUtils.getUserQuests === 'function' && EventQuestUtils.getUserQuests()) || [];
        const clearedEvSet = new Set();
        for (const uq of userEvQuests) {
          const sid = safeCall(uq, 'getStageId', 0);
          if (sid && Number(safeCall(uq, 'getClearCount', 0)) > 0) clearedEvSet.add(sid);
        }
        const eqModel = core.Singleton && core.Singleton[core.SingletonConst.EVENT_QUEST_DATA] && core.Singleton[core.SingletonConst.EVENT_QUEST_DATA].eventQuestModel;
        const knownEvStages = Array.isArray(eqModel && eqModel.stages)
          ? eqModel.stages
          : Array.isArray(dao.EventQuestStageMasters)
            ? dao.EventQuestStageMasters
            : [];

        const mappedEvents = evs.slice(0, 8).map((e, idx) => {
          const eid = e.getEventId();
          const wid = safeCall(e, 'getWorldId', 0);
          const et = e.getEventType();
          const isRaidEvent =
            et === GameConst.EVENT_TYPE.RAID ||
            et === GameConst.EVENT_TYPE.RAID_BOX ||
            et === GameConst.EVENT_TYPE.NO_EXPEDITION_EVENT_RAID;
          const isScoreAttack = isScoreAttackEventType(GameConst, et);
          let gachaMaster = null;
          try {
            gachaMaster =
              (EventGachaMasterUtils && EventGachaMasterUtils.getMainMaster && EventGachaMasterUtils.getMainMaster(eid)) ||
              (EventGachaMasterUtils && EventGachaMasterUtils.getEventGachaMainMaster && EventGachaMasterUtils.getEventGachaMainMaster(eid)) ||
              null;
          } catch {}
          const isBoxEvent = Boolean(gachaMaster || et === GameConst.EVENT_TYPE.RAID_BOX);
          let boxCoins = null;
          let boxCostPerOnce = 0;
          try {
            if (gachaMaster && ItemUtils) {
              const cType = Number(safeCall(gachaMaster, 'getCostItemType', 0));
              const cId = Number(safeCall(gachaMaster, 'getCostItemId', 0));
              const cOnce = Number(safeCall(gachaMaster, 'getCostCountPerOnce', 0));
              if (
                cType > 0 &&
                cOnce > 0 &&
                cType !== GameConst.ITEM_TYPE.BALANCE_GEM &&
                cType !== GameConst.ITEM_TYPE.FREE_GEM &&
                cType !== GameConst.ITEM_TYPE.PAID_GEM
              ) {
                boxCostPerOnce = cOnce;
                const rawCoins = ItemUtils.getItemCountByTypeAndId(cType, cId);
                if (Number.isFinite(Number(rawCoins)) && Number(rawCoins) >= 0) {
                  boxCoins = Math.floor(Number(rawCoins));
                }
              }
            }
          } catch {}

          let dailyRemain = null;
          let dailyStageCount = 0;
          try {
            if (!isScoreAttack && wid && knownEvStages.length > 0 && EventQuestUtils && typeof EventQuestUtils.getStageRemainCount === 'function') {
              let remSum = 0;
              let stCnt = 0;
              const shared = evs.some(other => other.getEventId() !== eid && safeCall(other, 'getWorldId', 0) === wid);
              const counted = new Set();
              for (const st of knownEvStages) {
                const owner = safeCall(st, 'getEventId', null);
                if (owner == null ? shared : Number(owner) !== Number(eid)) continue;
                if (safeCall(st, 'getWorldId', wid) !== wid) continue;
                if (!(Number(safeCall(st, 'getMaxBattleCount', 0)) > 0)) continue;
                const sid = safeCall(st, 'getStageId', 0);
                if (!sid || !clearedEvSet.has(sid) || counted.has(sid)) continue;
                counted.add(sid);
                stCnt++;
                const rem = Number(EventQuestUtils.getStageRemainCount(sid));
                if (Number.isFinite(rem) && rem > 0) remSum += Math.floor(rem);
              }
              if (stCnt > 0) {
                dailyStageCount = stCnt;
                dailyRemain = remSum;
              }
            }
          } catch {}

          return {
            eventId: eid,
            worldId: wid,
            eventType: et,
            name: e.getName(),
            toDate: String(safeCall(e, 'getToDate', '') || safeCall(e, 'getEndDate', '') || ''),
            isRaidEvent,
            raidLevels: isRaidEvent ? eventRaidLevels(core, [e]).map(value => ({
              value, label: GameConst.RAID_DIFFICULTY_LABEL?.[value] || '',
            })) : [],
            isBoxEvent,
            isScoreAttack,
            boxCoins,
            boxCostPerOnce,
            dailyRemain,
            dailyStageCount,
            _order: idx,
          };
        });

        mappedEvents.sort((a, b) => {
          const aHasDaily = Number((a.dailyRemain || 0) > 0);
          const bHasDaily = Number((b.dailyRemain || 0) > 0);
          if (aHasDaily !== bHasDaily) return bHasDaily - aHasDaily;
          const aClearedOut = Number(a.dailyStageCount > 0 && a.dailyRemain === 0);
          const bClearedOut = Number(b.dailyStageCount > 0 && b.dailyRemain === 0);
          if (aClearedOut !== bClearedOut) return aClearedOut - bClearedOut;
          if (a.toDate && b.toDate && a.toDate !== b.toDate) return a.toDate.localeCompare(b.toDate);
          return a._order - b._order;
        });
        for (const item of mappedEvents) delete item._order;
        badges.activeEvents = mappedEvents;
      }
    } catch {}

    const decks = [];
    try {
      if (dao.UserDecks) {
        const activeDeckId = basic.getDailyBulkSkipDeckId() || basic.getMainDeckId();
        const deckIconResolver = createAssetIconResolver(core);
        for (const d of dao.UserDecks) {
          if (typeof d.getDeckId === 'function' && Math.floor(d.getDeckId() / 1000) === GameConst.DECK_TYPE.QUEST) {
            const did = d.getDeckId();
            const grp =
              typeof d.getGroup === 'function' && Number(d.getGroup()) > 0
                ? Number(d.getGroup())
                : Math.floor(((did % 1000) - 1) / 10) + 1;
            decks.push({
              id: did,
              group: grp,
              name: typeof d.getDeckName === 'function' ? d.getDeckName() : `编队 ${did}`,
              isDefault: did === activeDeckId,
              ...questDeckState(core, did, deckIconResolver),
            });
          }
        }
        decks.sort((a, b) => a.id - b.id);
      }
    } catch {}

    const capabilities = detectCapabilities(core);

    let ap = null;
    let bp = null;
    let staminaReady = true;
    try {
      ap = basic.getCurrentStamina();
    } catch {
      staminaReady = false;
    }
    try {
      bp = basic.getCurrentBattlePoint();
    } catch {
      staminaReady = false;
    }
    if (!staminaReady) {
      return {
        ready: false,
        loggedIn: true,
        place: { key: 'LOADING', label: '游戏主表数据加载中，请稍候刷新…', inGame: false },
        capabilities,
        player: null,
        badges: null,
        decks: [],
      };
    }

    // Privacy-safe player snapshot: NEVER includes raw displayId or userCd!
    // Only emits a local one-way SHA-256 anonymous fingerprint for account isolation.
    const accountFingerprint = computeAccountFingerprint(basic);
    return {
      ready: true,
      loggedIn: true,
      place,
      capabilities,
      player: {
        name: basic.getUserName(),
        level: basic.getLevel(),
        accountFingerprint,
        ap,
        maxAp,
        bp,
        maxBp,
        gold,
        freeGem: basic.getFreeGem(),
        paidGem: basic.getPaidGem(),
        totalGem: basic.getFreeGem() + basic.getPaidGem(),
        skipTickets,
        apPotions,
        bpPotions,
        mainDeckId: basic.getMainDeckId(),
        dailySkipDeckId: basic.getDailyBulkSkipDeckId() || basic.getMainDeckId(),
      },
      badges,
      decks: decks.slice(0, 200),
    };
  }

  function sha256Hex(input) {
    const bytes = [];
    const str = String(input || '');
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) bytes.push(code);
      else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    const bitLen = bytes.length * 8;
    bytes.push(0x80);
    while ((bytes.length % 64) !== 56) bytes.push(0);
    for (let i = 7; i >= 0; i--) bytes.push((bitLen / Math.pow(2, i * 8)) & 0xff);
    const w = new Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let off = 0; off < bytes.length; off += 64) {
      for (let i = 0; i < 16; i++) {
        w[i] = ((bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = (rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
        const s1 = (rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let [a, b, c, d, e, f, g, h] = H;
      for (let i = 0; i < 64; i++) {
        const S1 = (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) >>> 0;
        const ch = ((e & f) ^ ((~e) & g)) >>> 0;
        const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 = (rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) >>> 0;
        const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map((x) => x.toString(16).padStart(8, '0')).join('');
  }

  function computeAccountFingerprint(basic) {
    try {
      if (!basic) return '';
      const raw = typeof basic.getUserCd === 'function' ? String(basic.getUserCd() || '').trim() : '';
      if (!raw) return '';
      return 'afp_' + sha256Hex('cs-dual-helper-account-v1:' + raw).slice(0, 24);
    } catch {
      return '';
    }
  }

  function getAccountIdentity() {
    const core = getCore();
    if (!core.ready || !core.basic) {
      const issue = core.ready && connectionIssue(core);
      return {ready:false, name:'', accountFingerprint:'', connection:issue?.status || 'loading'};
    }
    return {
      ready: true,
      name: typeof core.basic.getUserName === 'function' ? String(core.basic.getUserName() || '').trim() : '',
      accountFingerprint: computeAccountFingerprint(core.basic),
    };
  }

  async function ensureInGame({ requireInGame = false } = {}) {
    let core = getCore();
    if (requireInGame) assertRaidPage(core);
    if (!core.ready) {
      throw new Error('游戏引擎尚未加载完成，请等待游戏画面出现。');
    }
    const issueNow = connectionIssue(core);
    if (issueNow && issueNow.status !== 'title') {
      throw new Error(issueNow.reason);
    }
    let place = getCurrentPlace(core);
    const battleRoot = (core.SceneConst && core.SceneConst.ROOT_NAME && core.SceneConst.ROOT_NAME.BATTLE) || 'BATTLE';
    const isInBattle = (c, p) =>
      p.key === battleRoot ||
      p.key === 'BATTLE' ||
      (c.sceneMgr && (c.sceneMgr._currentRootName === battleRoot || c.sceneMgr._currentRootName === 'BATTLE'));
    const backfillOperationIdentity = (live) => {
      if (operation && live && live.basic) {
        if (!operation.fingerprint) operation.fingerprint = computeAccountFingerprint(live.basic);
        if (!operation.dao && live.dao) operation.dao = live.dao;
      }
    };
    if (place.inGame) {
      if (issueNow) throw new Error(issueNow.reason);
      if (!isInBattle(core, place)) {
        await settleHomePopups(4000, false);
      }
      const liveAfter = getCore();
      const postIssue = connectionIssue(liveAfter);
      if (postIssue) throw new Error(postIssue.reason);
      backfillOperationIdentity(liveAfter);
      return { entered: false, place: getCurrentPlace(liveAfter) };
    }

    if (place.onTitle) {
      const findComp = (node, className) => {
        if (!node || node.isValid === false) return null;
        const c = node.getComponent && node.getComponent(className);
        if (c && c.isValid !== false) return c;
        for (const ch of node.children || []) {
          const r = findComp(ch, className);
          if (r) return r;
        }
        return null;
      };

      for (let attempt = 0; attempt < 25; attempt++) {
        if (stopRequested) {
          throw new Error('已按请求停止进入游戏');
        }
        core = getCore();
        const loopIssue = connectionIssue(core);
        if (loopIssue && loopIssue.status !== 'title') {
          throw new Error(loopIssue.reason);
        }
        place = getCurrentPlace(core);
        if (place.inGame) break;

        if (tryDismissStartupNoticePopup(core)) {
          await sleep(700);
          continue;
        }
        const openPopups = getActivePopups(core);
        if (openPopups.length > 0) {
          const names = openPopups.map((p) => p.name || 'Popup').slice(0, 3).join('、');
          throw new Error(`标题画面存在弹窗（${names}），为防误触已中止自动进入，请手动确认`);
        }

        const titleAnim = findComp(core.scene, 'TitleAnimation');
        const titleRoot = findComp(core.scene, 'TitleRoot');
        if (titleAnim && titleAnim._isLoaded && !titleAnim._isTaped) {
          if (typeof titleAnim._onTapScreen === 'function') {
            titleAnim._onTapScreen();
          } else if (titleRoot && typeof titleRoot._onTapStart === 'function') {
            titleRoot._onTapStart();
          }
        }
        await sleep(700);
      }
    }

    if (stopRequested) {
      throw new Error('已按请求停止进入游戏');
    }
    core = getCore();
    const afterIssue = connectionIssue(core);
    if (afterIssue && afterIssue.status !== 'title') {
      throw new Error(afterIssue.reason);
    }
    place = getCurrentPlace(core);
    if (!place.inGame) {
      throw new Error('当前不在游戏主场景，请先完成登录或进入游戏主页。');
    }
    await sleep(600);
    const liveCore = getCore();
    const livePlace = getCurrentPlace(liveCore);
    if (!isInBattle(liveCore, livePlace)) {
      await settleHomePopups(6000, false);
    }
    const finalCore = getCore();
    const finalIssue = connectionIssue(finalCore);
    if (finalIssue) throw new Error(finalIssue.reason);
    backfillOperationIdentity(finalCore);
    return { entered: true, place: getCurrentPlace(finalCore) };
  }

  async function waitNotTransitioning(maxWaitMs = 12000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      if (stopRequested || (operation && operation.epoch !== stopEpoch)) {
        throw new Error('已按请求停止等待场景切换');
      }
      const core = getCore();
      const issue = connectionIssue(core);
      if (issue) {
        throw new Error(issue.reason);
      }
      const place = getCurrentPlace(core);
      if (!core.ready || !place.inGame) {
        throw new Error('游戏已离开主场景，已中止等待场景切换');
      }
      if (core.sceneMgr && !(typeof core.sceneMgr.isDuringTransition === 'function' && core.sceneMgr.isDuringTransition()) && !isClientLoading()) {
        return true;
      }
      await sleep(220);
    }
    if (stopRequested || (operation && operation.epoch !== stopEpoch)) {
      throw new Error('已按请求停止等待场景切换');
    }
    const finalCore = getCore();
    const finalIssue = connectionIssue(finalCore);
    if (finalIssue) {
      throw new Error(finalIssue.reason);
    }
    const finalPlace = getCurrentPlace(finalCore);
    if (!finalCore.ready || !finalPlace.inGame) {
      throw new Error('游戏已离开主场景，已中止等待场景切换');
    }
    if (finalCore.sceneMgr && !(typeof finalCore.sceneMgr.isDuringTransition === 'function' && finalCore.sceneMgr.isDuringTransition()) && !isClientLoading()) {
      return true;
    }
    throw new Error('等待游戏场景切换超时，已中止后续操作以防状态冲突');
  }

  async function safeSceneTransition(rootName, windowNo, isStack = true, parameter = undefined) {
    await waitNotTransitioning();
    const core = getCore();
    const place = getCurrentPlace(core);
    if (!core.ready || !place.inGame) throw new Error('当前不在游戏主场景，无法切换画面');
    const issue = connectionIssue(core);
    if (issue) throw new Error(issue.reason);
    if (isClientLoading()) throw new Error('游戏仍在加载中，无法切换画面');
    const { sceneMgr, SceneConst } = core;
    if (!sceneMgr) throw new Error('SceneManager 未初始化');
    const battleRoot = (SceneConst && SceneConst.ROOT_NAME && SceneConst.ROOT_NAME.BATTLE) || 'BATTLE';
    if (
      place.key === battleRoot ||
      place.key === 'BATTLE' ||
      sceneMgr._currentRootName === battleRoot ||
      sceneMgr._currentRootName === 'BATTLE'
    ) {
      throw new Error('当前正在战斗场景中，无法直接跳转页面');
    }
    const hasScopedParam = Boolean(
      parameter &&
      typeof parameter === 'object' &&
      (parameter.eventId != null || parameter.shopId != null || parameter.areaCategory != null)
    );
    if (!hasScopedParam && typeof sceneMgr.isSameCurrentWindow === 'function' && sceneMgr.isSameCurrentWindow(rootName, windowNo)) {
      return;
    }
    const ButtonUtils = req('ButtonUtils');
    if (ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
      try { ButtonUtils.enableAllButtons(); } catch {}
    }
    const pending = sceneMgr.transition(rootName, windowNo, isStack, parameter);
    if (pending && typeof pending.catch === 'function') {
      pending.catch(() => {});
    }
    await sleep(480);
    await waitNotTransitioning();
  }

  async function navigateTo(target, navOpts = {}) {
    await ensureInGame();
    await waitNotTransitioning();
    const core = getCore();
    const issue = connectionIssue(core);
    if (issue) throw new Error(issue.reason);
    if (isClientLoading()) throw new Error('游戏仍在加载中，无法直接跳转页面');
    const place = getCurrentPlace(core);
    const { sceneMgr, SceneConst, Singleton, SingletonConst } = core;
    const ShopSceneConst = req('ShopSceneConst');
    const EventMasterUtils = req('EventMasterUtils');
    const R = SceneConst.ROOT_NAME;
    const W = SceneConst.WINDOW_NO;
    if (!sceneMgr) throw new Error('SceneManager 未初始化');
    if (place.key === R.BATTLE || place.key === 'BATTLE' || sceneMgr._currentRootName === R.BATTLE || sceneMgr._currentRootName === 'BATTLE') {
      throw new Error('当前正在战斗场景中，无法直接跳转页面');
    }
    if (!raidSessionReleased(core)) {
      throw new Error('检测到未结束的战斗会话，请先处理完当前战斗后再跳转');
    }

    closeSafePopups(false);
    switch (target) {
      case 'HOME':
        await safeSceneTransition(R.HOME, W.TOP, true);
        break;
      case 'SHOP':
        await safeSceneTransition(R.SHOP, W.TOP, true);
        break;
      case 'GOLD_SHOP':
        await safeSceneTransition(R.SHOP, W.SHOP.PLATINUM_COINS, true, {
          shopId: ShopSceneConst ? ShopSceneConst.SHOP_ID.GOLD : 700001,
        });
        break;
      case 'GUILD':
        await safeSceneTransition(R.GUILD, W.TOP, true, {});
        break;
      case 'QUEST_TOP':
        await safeSceneTransition(R.QUEST_TOP, W.TOP, true);
        break;
      case 'DAILY_QUEST':
        await safeSceneTransition(R.QUEST, W.QUEST.SP_AREA_SELECT, true, { areaCategory: 11 });
        break;
      case 'RAID': {
        // Smart RAID teleport: if an Event RAID is open, jump to Event RAID Rescue; otherwise Regular RAID Rescue!
        const activeRaidEvents = getActiveRaidEvents(core);
        if (activeRaidEvents.length > 0) {
          await safeSceneTransition(R.EVENT, W.EVENT.RAID_RESCUE, true, {
            eventId: activeRaidEvents[0].getEventId(),
          });
        } else {
          if (!isRegularRaidReleased(core)) {
            throw new Error('当前账号等级或主线进度尚未解锁常驻 RAID');
          }
          const raidService = Singleton[SingletonConst.SERVICE_RAID];
          if (raidService && typeof raidService.getUserData === 'function') {
            await requiredSync(callCb(raidService.getUserData, raidService), 10000, '同步常驻 RAID 数据');
          }
          await safeSceneTransition(R.RAID, W.RAID.RAID_RESCUE, true);
        }
        break;
      }
      case 'HARVEST':
        await safeSceneTransition(R.HARVEST, W.TOP, true, {});
        break;
      case 'EPISODE':
        await safeSceneTransition(R.EPISODE, W.EPISODE.STORY_LIST, true);
        break;
      case 'EVENT': {
        const reqEventId = Number(navOpts && navOpts.eventId) || 0;
        const avail = EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function'
          ? EventMasterUtils.getMainMasterAvailable() || []
          : [];
        const matched = reqEventId > 0 ? avail.find((e) => e && e.getEventId && e.getEventId() === reqEventId) : null;
        if (navOpts && navOpts.eventHubOnly && reqEventId > 0 && !matched) {
          throw new Error('所选活动未开放或已结束，已取消跳转');
        }
        const latest =
          matched ||
          avail[0] ||
          (EventMasterUtils && typeof EventMasterUtils.getLatestMainMaster === 'function'
            ? EventMasterUtils.getLatestMainMaster()
            : null);
        if (latest) {
          await safeSceneTransition(R.EVENT, W.TOP, true, { eventId: latest.getEventId() });
        } else if (navOpts && navOpts.eventHubOnly) {
          throw new Error('当前没有正在开放的活动大厅');
        } else {
          await safeSceneTransition(R.QUEST_TOP, W.TOP, true);
        }
        break;
      }
      case 'MISSION':
        await safeSceneTransition(R.MISSION, W.TOP, true);
        break;
      case 'PRESENT':
        await safeSceneTransition(R.PRESENT, W.TOP, true);
        break;
      default:
        throw new Error(`未知跳转目标: ${target}`);
    }
    return { ok: true, place: getCurrentPlace(getCore()) };
  }

  /**
   * Task 0 (New v2.1): Shop Daily Free 50 Gems & Free Packs Claim (`runFreeGemShop`)
   */
  async function runFreeGemShop(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止领取商店免费礼包' };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止领取商店免费礼包' };
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const shopService = Singleton[SingletonConst.SERVICE_SHOP];
    const DateTimeUtils = req('DateTimeUtils');
    if (!shopService) {
      throw new Error('商店服务模块未就绪');
    }
    const startDay = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
      ? formatDayKey(DateTimeUtils.getCurrentDate())
      : '';

    await requiredSync(callCb(shopService.getUserData, shopService), 15000, '同步商店免费礼包状态');
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止领取商店免费礼包' };
    const freeItems = findClaimableFreeShopItems(getCore());

    if (freeItems.length === 0) {
      return { status: 'skipped', summary: '今日商店免费神绊石已领取完毕' };
    }

    let claimedPacks = 0;
    let totalGems = 0;
    const names = [];

    for (let idx = 0; idx < freeItems.length; idx++) {
      const item = freeItems[idx];
      if (stopRequested) {
        refreshGlobalHeader();
        return {
          status: 'stopped',
          claimedPacks,
          summary: claimedPacks > 0 ? `已按请求停止，本次已领取 ${claimedPacks} 份商店免费礼包` : '已按请求停止领取商店免费礼包',
          details: names.join('、'),
        };
      }
      if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
        const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
        if (curDay && curDay !== startDay) {
          refreshGlobalHeader();
          return {
            status: 'stopped',
            claimedPacks,
            summary: claimedPacks > 0 ? `检测到跨日已停止，本次已领取 ${claimedPacks} 份商店免费礼包` : '检测到跨日，已停止领取商店免费礼包',
            details: names.join('、'),
          };
        }
      }
      if (idx > 0) {
        await requiredSync(callCb(shopService.getUserData, shopService), 12000, '刷新商店免费礼包状态');
        if (stopRequested) {
          refreshGlobalHeader();
          return {
            status: 'stopped',
            claimedPacks,
            summary: `已按请求停止，本次已领取 ${claimedPacks} 份商店免费礼包`,
            details: names.join('、'),
          };
        }
      }
      if (!findClaimableFreeShopItems(getCore()).some(x => x.shopId === item.shopId &&
          x.listId === item.listId && x.remain === item.remain)) continue;
      checkWriteContext(options);
      const paidGem = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0);
      const freeGemBefore = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0);
      // ShopExtensionService.prototype.purchase(shopId, listId, count, receipt, skuId=0, clientGem, isPass=false, cb)
      const res = await withTimeout(
        submitNative((resolve, reject) => {
          try {
            shopService.purchase(item.shopId, item.listId, item.remain, '', 0, paidGem, false, (r) => resolve(r));
          } catch (err) {
            reject(err);
          }
        }),
        15000,
        `领取商店免费礼包「${item.name}」`
      );

      const paidGemAfter = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0);
      const freeGemAfter = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0);
      if (paidGemAfter < paidGem || freeGemAfter < freeGemBefore) {
        throw new Error(`安全熔断：领取免费礼包「${item.name}」后检测到神绊石余额减少，已立即停止后续领取`);
      }

      if (isServiceReplyOk(res) && !res.errStatus && (res.items || res.receiveItems || res.user)) {
        claimedPacks++;
        totalGems += item.freeGems || 0;
        names.push(item.freeGems > 0 ? `${item.name}(+${item.freeGems}石)` : item.name);
      } else {
        refreshGlobalHeader();
        return {
          status: 'unconfirmed',
          claimedPacks,
          summary: claimedPacks > 0
            ? `已领取 ${claimedPacks} 份商店免费礼包，后续「${item.name}」回执未确认，已停止后续领取`
            : '免费礼包回执未确认，已停止后续领取',
          details: names.join('、') || undefined,
        };
      }
      await sleep(260);
    }

    await requiredSync(callCb(shopService.getUserData, shopService), 10000, '刷新商店记录');
    refreshGlobalHeader();

    if (claimedPacks === 0) {
      return { status: 'skipped', summary: '暂无可领取的商店免费礼包' };
    }

    const gemText = totalGems > 0 ? `，入账 ${totalGems} 免费神绊石` : '';
    return {
      status: 'done',
      claimedPacks,
      summary: `已领取 ${claimedPacks} 份商店免费礼包${gemText}`,
      details: names.join('、'),
    };
  }

  /**
   * Task 1: Gold Shop Bulk Purchase (SHOP_ID.GOLD = 700001)
   */
  async function runGoldShop(options = {}) {
    if (options.goldBudgetExhausted) return { status: 'skipped', summary: '本次运行金币预算已用完', goldSpent: 0 };
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止金币商店购买' };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止金币商店购买' };
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, ItemUtils, UserUtils } = core;
    const ShopSceneConst = req('ShopSceneConst');
    const ShopUtils = req('ShopUtils');
    const ShopMasterUtils = req('ShopMasterUtils');
    const ItemMasterUtils = req('ItemMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const shopService = Singleton[SingletonConst.SERVICE_SHOP];
    if (!shopService || !ShopUtils || !ShopSceneConst) {
      throw new Error('商店服务模块未就绪');
    }
    const startDay = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
      ? formatDayKey(DateTimeUtils.getCurrentDate())
      : '';

    await requiredSync(callCb(shopService.getUserData, shopService), 15000, '同步商店数据');
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止金币商店购买' };
    if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
      const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
      if (curDay && curDay !== startDay) {
        return { status: 'stopped', summary: '检测到跨日，已停止金币商店购买' };
      }
    }
    const goldShopId = ShopSceneConst.SHOP_ID.GOLD;
    const detailMasters = ShopUtils.getActiveDetailMasters(goldShopId) || [];
    const goldItem = ItemUtils.getUserItemByTypeAndId(GameConst.ITEM_TYPE.GOLD, GameConst.ITEM_ID.GOLD);
    let availableGold = goldItem ? Number(goldItem.getCount()) : 0;
    if (!Number.isFinite(availableGold) || availableGold < 0) availableGold = 0;
    const goldBefore = availableGold;
    const runMaxGold = Math.floor(Number(options.runMaxGold) || 0);
    let remainingGoldBudget = runMaxGold > 0 ? Math.min(availableGold, runMaxGold) : availableGold;
    let currentAp = UserUtils.getUserBasicData().getCurrentStamina();

    const parseStrictNonNegInt = (v) => {
      if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? v : NaN;
      if (typeof v === 'string') {
        const t = v.trim();
        if (!t || !/^\d+$/.test(t)) return NaN;
        const n = Number(t);
        return Number.isSafeInteger(n) ? n : NaN;
      }
      return NaN;
    };

    const seenListIds = new Set();
    const targetListIds = [];
    const itemNames = [];
    let totalCost = 0;
    let skippedByBudget = false;
    let skippedUnknownCost = 0;

    for (const master of detailMasters) {
      if (!master || typeof master.getListId !== 'function') continue;
      const listId = parseStrictNonNegInt(master.getListId());
      if (!Number.isFinite(listId) || listId <= 0 || seenListIds.has(listId)) continue;
      seenListIds.add(listId);
      // STRICT CURRENCY & PRICE GUARD: require verifiable GOLD currency, 0 SKU, positive integer cost & remain
      if (
        typeof master.getCostCount !== 'function' ||
        typeof master.getSkuId !== 'function' ||
        typeof master.getCostItemType !== 'function' ||
        typeof master.getCostItemId !== 'function'
      ) {
        skippedUnknownCost++;
        continue;
      }
      const skuId = parseStrictNonNegInt(master.getSkuId());
      if (!Number.isFinite(skuId) || skuId !== 0) {
        skippedUnknownCost++;
        continue;
      }
      if (typeof master.getPrice === 'function') {
        const price = parseStrictNonNegInt(master.getPrice());
        if (!Number.isFinite(price) || price !== 0) {
          skippedUnknownCost++;
          continue;
        }
      }
      const costType = parseStrictNonNegInt(master.getCostItemType());
      if (!Number.isFinite(costType) || costType !== Number(GameConst.ITEM_TYPE.GOLD)) {
        skippedUnknownCost++;
        continue;
      }
      const costItemId = parseStrictNonNegInt(master.getCostItemId());
      if (!Number.isFinite(costItemId) || costItemId !== Number(GameConst.ITEM_ID.GOLD)) {
        skippedUnknownCost++;
        continue;
      }
      const remain = parseStrictNonNegInt(ShopUtils.getRemainCount(master));
      if (!Number.isFinite(remain) || remain <= 0) continue;
      const unitCost = parseStrictNonNegInt(master.getCostCount());
      if (!Number.isFinite(unitCost) || unitCost <= 0) {
        skippedUnknownCost++;
        continue;
      }

      const itemType = typeof master.getItemType === 'function' ? parseStrictNonNegInt(master.getItemType()) : NaN;
      const itemId = typeof master.getItemId === 'function' ? parseStrictNonNegInt(master.getItemId()) : NaN;
      const isDirectAp =
        (GameConst.ITEM_TYPE?.STAMINA != null && itemType === Number(GameConst.ITEM_TYPE.STAMINA)) ||
        (GameConst.ITEM_ID?.AP_DIRECT_ADD != null && itemId === Number(GameConst.ITEM_ID.AP_DIRECT_ADD));
      if (!options.allowApOverflow && isDirectAp) {
        const addAp = (typeof master.getCount === 'function' ? Number(master.getCount()) : 0) * remain;
        if (!Number.isFinite(currentAp) || !Number.isFinite(addAp) || currentAp + addAp > GameConst.MAX_AP) {
          continue;
        }
        currentAp += addAp;
      }

      // purchaseBulk buys full remaining stock for each listId; skip if budget/gold cannot cover full remain
      const fullLineCost = remain * unitCost;
      if (fullLineCost > remainingGoldBudget) {
        if (runMaxGold > 0 && fullLineCost <= availableGold) skippedByBudget = true;
        continue;
      }

      remainingGoldBudget -= fullLineCost;
      availableGold -= fullLineCost;
      totalCost += fullLineCost;
      targetListIds.push(listId);

      let itemName = '商店道具';
      try {
        if (ItemMasterUtils && typeof ItemMasterUtils.getMainMaster === 'function') {
          const im = ItemMasterUtils.getMainMaster(master.getItemId());
          if (im && typeof im.getName === 'function' && im.getName()) itemName = im.getName();
        } else if (ShopMasterUtils) {
          const dm = ShopMasterUtils.getDetailMaster(listId);
          if (dm && typeof dm.getName === 'function' && dm.getName()) itemName = dm.getName();
        }
      } catch {}
      const perCount = typeof master.getCount === 'function' ? (Number(master.getCount()) || 1) : 1;
      itemNames.push(`${itemName}×${remain * perCount}`);
    }

    if (targetListIds.length === 0) {
      if (skippedByBudget) {
        return { status: 'skipped', summary: `剩余商品超出单次金币预算上限（${runMaxGold.toLocaleString()}），已跳过` };
      }
      if (skippedUnknownCost > 0) {
        return { status: 'skipped', summary: `已拦截 ${skippedUnknownCost} 项非金币或费用未知商品，无安全可购项` };
      }
      const checkInfo = ShopUtils.getSelectItemInfoByShopId(goldShopId);
      if (checkInfo && !checkInfo.isCostItemEnough) {
        return { status: 'skipped', summary: '金币不足，跳过剩余金币商店商品' };
      }
      return { status: 'skipped', summary: '今日金币商店已全部买完' };
    }

    if (stopRequested) return { status: 'stopped', summary: '已按请求停止金币商店购买' };
    if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
      const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
      if (curDay && curDay !== startDay) {
        return { status: 'stopped', summary: '检测到跨日，已停止提交金币商店购买' };
      }
    }
    checkWriteContext(options);
    const paidGem = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0);
    const freeGemBefore = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0);
    const res = await withTimeout(
      writeCb(shopService.purchaseBulk, shopService, goldShopId, targetListIds.join(','), paidGem),
      15000,
      '金币商店批量购买'
    );
    const paidGemAfter = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0);
    const freeGemAfter = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0);
    if (paidGemAfter < paidGem || freeGemAfter < freeGemBefore) {
      throw new Error('安全熔断：金币商店购买后检测到神绊石余额减少，请立即核对商店与余额');
    }
    if (!isServiceReplyOk(res) || res.errStatus || !res.items) {
      throw new Error('金币商店购买响应异常，在途结果未知');
    }
    try {
      await requiredSync(callCb(shopService.getUserData, shopService), 10000, '刷新商店记录');
      refreshGlobalHeader();
    } catch (err) {
      throw new Error('金币商店已收到购买回执，刷新失败，在途结果未知：' + (err?.message || err));
    }
    const goldAfterItem = ItemUtils.getUserItemByTypeAndId(GameConst.ITEM_TYPE.GOLD, GameConst.ITEM_ID.GOLD);
    const goldAfter = goldAfterItem ? Number(goldAfterItem.getCount()) : NaN;
    const observedDelta = Number.isFinite(goldAfter) && goldBefore >= goldAfter ? goldBefore - goldAfter : totalCost;
    const goldSpent = observedDelta > 0 ? observedDelta : totalCost;
    return {
      status: 'done',
      goldSpent,
      summary: `已购买 ${targetListIds.length} 种商品（消耗 ${goldSpent.toLocaleString()} 金币）`,
      details: itemNames.slice(0, 8).join('、') + (itemNames.length > 8 ? ` 等 ${itemNames.length} 项` : ''),
    };
  }

  /**
   * Task 2: Guild Cheer All (with AP overflow protection, stop guard & reply check)
   */
  async function runGuildCheer(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已停止，未发送公会应援' };
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils } = core;
    const GuildMasterUtils = req('GuildMasterUtils');
    const guildService = Singleton[SingletonConst.SERVICE_GUILD];
    const likeService = Singleton[SingletonConst.SERVICE_LIKE];

    if (!guildService || !likeService) {
      return { status: 'skipped', summary: '公会应援服务未就绪' };
    }
    if (!UserUtils.getUserBasicData().getIsJoinedGuild()) {
      return { status: 'skipped', summary: '当前账号未加入公会，已跳过公会应援' };
    }
    if (stopRequested) return { status: 'stopped', summary: '已停止，未发送公会应援' };

    const enterRes = await withTimeout(callCb(guildService.enter, guildService), 15000, '同步公会状态');
    if (!isServiceReplyOk(enterRes) || enterRes.errStatus) {
      return { status: 'unconfirmed', summary: '公会状态同步未确认，已停止，请在游戏内核对' };
    }
    if (stopRequested) return { status: 'stopped', summary: '已停止，未发送公会应援' };

    const memberRes = await withTimeout(callCb(guildService.getMemberList, guildService), 15000, '获取公会成员列表');
    if (!isServiceReplyOk(memberRes) || memberRes.errStatus || !Array.isArray(memberRes.list)) {
      return { status: 'unconfirmed', summary: '公会成员列表读取异常，已停止，请在游戏内核对' };
    }
    const members = memberRes.list;
    const myCd = String(safeCall(UserUtils.getUserBasicData(), 'getUserCd', '') || '').trim();
    if (!myCd) {
      return { status: 'unconfirmed', summary: '无法确认当前角色编号，已停止公会应援' };
    }

    const seenCds = new Set();
    const targetCds = [];
    for (const m of members) {
      const mcd = m && typeof m.getUserCd === 'function' ? m.getUserCd() : '';
      if (mcd && mcd !== myCd && !seenCds.has(mcd) && typeof m.isSendLike === 'function' && !m.isSendLike()) {
        seenCds.add(mcd);
        targetCds.push(mcd);
      }
    }

    if (targetCds.length === 0) {
      return { status: 'skipped', summary: `今日公会全员已应援完毕（共 ${members.length} 名成员）` };
    }

    const likeMaster = GuildMasterUtils && typeof GuildMasterUtils.getLikeMaster === 'function'
      ? GuildMasterUtils.getLikeMaster()
      : null;
    const rawSenderAp = likeMaster && typeof likeMaster.getSenderAP === 'function'
      ? Number(likeMaster.getSenderAP())
      : NaN;
    const apPerMember = Number.isFinite(rawSenderAp) && rawSenderAp >= 0 ? rawSenderAp : NaN;
    const maxAp = Number((GameConst && GameConst.MAX_AP) || 999);
    const curAp = safeCall(UserUtils.getUserBasicData(), 'getCurrentStamina', null);

    let sendCds = targetCds;
    let skippedForAp = 0;
    if (!options.allowApOverflow) {
      if (!Number.isFinite(apPerMember)) {
        return { status: 'unconfirmed', summary: '无法确认公会应援体力恢复量，已暂缓应援以防溢出' };
      }
      if (apPerMember > 0) {
        if (!Number.isSafeInteger(curAp)) {
          return { status: 'unconfirmed', summary: '当前 AP 未知，已暂缓公会应援以防体力溢出' };
        }
        const maxSafeCount = Math.floor(Math.max(0, maxAp - curAp) / apPerMember);
        if (maxSafeCount <= 0) {
          return {
            status: 'partial',
            summary: `当前 AP (${curAp}/${maxAp}) 已接近上限，已保留 ${targetCds.length} 名公会成员应援以防溢出`,
          };
        }
        if (maxSafeCount < targetCds.length) {
          sendCds = targetCds.slice(0, maxSafeCount);
          skippedForAp = targetCds.length - sendCds.length;
        }
      }
    }

    if (stopRequested) return { status: 'stopped', summary: '已停止，未发送公会应援' };
    checkWriteContext(options);
    const sendRes = await withTimeout(
      writeCb(likeService.send, likeService, GameConst.LIKE_CATEGORY.GUILD, sendCds),
      15000,
      '发送公会应援'
    );
    refreshGlobalHeader();
    if (!isServiceReplyOk(sendRes) || sendRes.errStatus) {
      return { status: 'unconfirmed', summary: '公会应援回执未确认，已停止，请在游戏内核对' };
    }

    const apGain = (Number.isFinite(apPerMember) ? apPerMember : 0) * sendCds.length;
    const note = skippedForAp > 0 ? `（为防 AP 溢出保留其余 ${skippedForAp} 名）` : '';
    return {
      status: skippedForAp > 0 ? 'partial' : 'done',
      summary: `已应援 ${sendCds.length} 名公会成员，恢复 ${apGain} AP${note}`,
    };
  }

  function formatDayKey(dateVal) {
    if (dateVal === null || dateVal === undefined || dateVal === '') return '';
    if (typeof dateVal === 'string') {
      const s = dateVal.trim();
      const compact = s.match(/^(19\d{2}|20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?:\d{6})?$/);
      if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
      const slash = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})$/);
      if (slash) return `${slash[1]}-${slash[2].padStart(2, '0')}-${slash[3].padStart(2, '0')}`;
    }
    const d = dateVal instanceof Date ? dateVal : new Date(dateVal);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function isUsableSweepDeck(core, deckId, explicit = false) {
    if (!deckId) return false;
    const DeckUtils = req('DeckUtils');
    if (!DeckUtils || typeof DeckUtils.getDeck !== 'function') return true;
    const deck = DeckUtils.getDeck(deckId);
    if (!deck) return false;
    const st = questDeckState(core, deckId);
    if (st.hasCharacters) return true;
    const chars = typeof deck.getCharacters === 'function' ? deck.getCharacters() : null;
    // Fallback for lightweight mocks lacking DECK_TYPE.QUEST / getDeckId / getSummons
    if ((!core.GameConst?.DECK_TYPE?.QUEST || typeof deck.getDeckId !== 'function' || typeof deck.getSummons !== 'function') &&
        Array.isArray(chars) && chars.filter(Boolean).length > 0) {
      return true;
    }
    if (!core.GameConst?.DECK_TYPE?.QUEST && typeof deck.getCharacters !== 'function') {
      if (typeof deck.getDeckId === 'function') return Number(deck.getDeckId()) === Number(deckId);
      if (!explicit) return true;
    }
    if (explicit) return false;
    // Compatibility fallback for stubbed mock decks (chars=[] with non-zero totalStatus on mainDeckId)
    const totalStatus = typeof deck.getTotalStatus === 'function' ? Number(deck.getTotalStatus()) : 0;
    return Boolean(
      Array.isArray(chars) &&
      chars.length === 0 &&
      Number.isFinite(totalStatus) &&
      totalStatus > 0 &&
      core.basic &&
      deckId === core.basic.getMainDeckId?.()
    );
  }

  /**
   * Task 3: Daily SP Training Quests Bulk Skip
   */
  async function runDailyTraining(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已停止日常训练本扫荡', ticketsSpent: 0, apPotionsUsed: 0 };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '已停止日常训练本扫荡', ticketsSpent: 0, apPotionsUsed: 0 };
    const preBlock = getBlockedBattleStateReason();
    if (preBlock) return { status: 'skipped', summary: preBlock, ticketsSpent: 0, apPotionsUsed: 0 };
    closeSafePopups(false);
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils } = core;
    const QuestMasterUtils = req('QuestMasterUtils');
    const QuestUtils = req('QuestUtils');
    const CampaignUtils = req('CampaignUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const questService = Singleton[SingletonConst.SERVICE_QUEST];

    if (!questService || !QuestMasterUtils || !QuestUtils) {
      throw new Error('关卡服务模块未就绪');
    }

    const { readAP, readTickets } = sweepReaders(core);
    const startDay = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
      ? formatDayKey(DateTimeUtils.getCurrentDate())
      : '';

    const questModel = await requiredSync(callCb(questService.getQuestData, questService), 15000, '同步日常关卡数据');
    if (stopRequested) return { status: 'stopped', summary: '已停止日常训练本扫荡', ticketsSpent: 0, apPotionsUsed: 0 };
    if (Singleton[SingletonConst.QUEST_DATA]) {
      Singleton[SingletonConst.QUEST_DATA].questModel = questModel;
    } else {
      Singleton[SingletonConst.QUEST_DATA] = { questModel };
    }
    const userSyncRes = await requiredSync(callCb(questService.getUserData, questService), 15000, '同步关卡次数记录');
    if (!isServiceReplyOk(userSyncRes) || userSyncRes.errStatus) {
      return { status: 'unconfirmed', summary: '同步关卡次数记录回执异常，已停止', ticketsSpent: 0, apPotionsUsed: 0 };
    }
    if (stopRequested) return { status: 'stopped', summary: '已停止日常训练本扫荡', ticketsSpent: 0, apPotionsUsed: 0 };

    const basic = UserUtils.getUserBasicData();
    const explicitDeck = Number(options.deckId) > 0;
    let deckId = Number(options.deckId) || basic.getDailyBulkSkipDeckId() || basic.getMainDeckId();
    if (!isUsableSweepDeck(getCore(), deckId, explicitDeck)) {
      if (explicitDeck) {
        return { status: 'skipped', summary: '所选日常扫荡编队无可用角色，请重新选择', ticketsSpent: 0, apPotionsUsed: 0 };
      }
      deckId = basic.getMainDeckId();
      if (!isUsableSweepDeck(getCore(), deckId, false)) {
        return { status: 'skipped', summary: '没有可用的日常扫荡编队', ticketsSpent: 0, apPotionsUsed: 0 };
      }
    }

    const scope = options.trainingScope || 'all';
    const onlyZeroAp = Boolean(options.onlyZeroAp);
    const allowSkipTickets = Boolean(options.allowSkipTickets);
    const maxPerArea = Math.max(1, Math.min(20, Number(options.trainingLimit) || 10));
    const apReserve = Math.max(0, Number(options.apReserve) || 0);
    const runMaxSkipTickets = Math.max(0, Math.floor(Number(options.runMaxSkipTickets) || 0));
    let ticketBudget = options.skipTicketBudgetExhausted ? 0 : readTickets();
    if (ticketBudget !== null && runMaxSkipTickets > 0) {
      ticketBudget = Math.min(ticketBudget, runMaxSkipTickets);
    }

    let areas = (QuestMasterUtils.getAreaMastersByCategory(GameConst.AREA_CATEGORY.DAILY) || [])
      .slice()
      .sort((a, b) => a.getOrder() - b.getOrder());

    if (scope === 'gold') {
      areas = areas.filter((a) => /ゴールド|gold/i.test(a.getName()));
    }

    const userQuests = QuestUtils.getUserQuests() || [];
    const candidatePlans = [];
    const unskippable = [];

    for (const area of areas) {
      if (stopRequested) return { status: 'stopped', summary: '已停止日常训练本扫荡', ticketsSpent: 0, apPotionsUsed: 0 };
      if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
        const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
        if (curDay && curDay !== startDay) {
          return { status: 'stopped', summary: '检测到跨日，已停止日常训练本扫荡', ticketsSpent: 0, apPotionsUsed: 0 };
        }
      }
      if (DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function' && typeof DateTimeUtils.isDateInRange === 'function') {
        try {
          if (area.getFromDate && area.getToDate && area.getFromDate() && area.getToDate() &&
              !DateTimeUtils.isDateInRange(DateTimeUtils.getCurrentDate(), area.getFromDate(), area.getToDate())) {
            continue;
          }
        } catch {}
      }
      const areaId = area.getAreaId();
      const areaName = area.getName();
      const areaRemain = Number(QuestUtils.getAreaRemainCount(areaId) || 0);
      if (areaRemain <= 0) continue;

      const stages = (QuestMasterUtils.getStageMastersByAreaId(areaId) || [])
        .slice()
        .sort((a, b) => b.getStageId() - a.getStageId());

      let chosenStage = null;
      let chosenUserQuest = null;
      let chosenUnitAp = 0;

      for (const st of stages) {
        if (stopRequested) return { status: 'stopped', summary: '已停止日常训练本扫荡', ticketsSpent: 0, apPotionsUsed: 0 };
        const uq = userQuests.find((q) => q.getStageId() === st.getStageId());
        if (!uq || uq.getClearCount() <= 0) continue;
        const rate = CampaignUtils
          ? CampaignUtils.getMaxRateByStageAndCampaignType(st, questModel, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
          : 1;
        const apCost = Math.ceil(st.getStamina() * (rate !== undefined ? rate : 1));
        if (onlyZeroAp && apCost > 0) continue;

        const stageModel = await withTimeout(
          callCb(questService.getStageData, questService, st.getStageId()),
          12000,
          `读取关卡 ${areaName}`
        );
        if (stopRequested) return { status: 'stopped', summary: '已停止日常训练本扫荡', ticketsSpent: 0, apPotionsUsed: 0 };
        if (!validStageDetail(stageModel, st.getStageId())) continue;
        const ticketCost = stageModel.getSkipTicketCount?.();
        if (!Number.isSafeInteger(ticketCost) || ticketCost < 0 ||
            !Number.isSafeInteger(apCost) || apCost < 0) continue;
        if (ticketCost > 0 && !allowSkipTickets) continue;

        const unlockOk = typeof stageModel.isUnlockSkip !== 'function' || stageModel.isUnlockSkip();
        const canSkipFlag = typeof stageModel.isCanSkip !== 'function' || stageModel.isCanSkip();
        const passCond = typeof stageModel.isPassSkipCondition !== 'function' || stageModel.isPassSkipCondition(uq);
        const canSkip = unlockOk && canSkipFlag && passCond;
        if (!canSkip) continue;

        chosenStage = st;
        chosenUserQuest = uq;
        chosenUnitAp = apCost;
        const maxSkip =
          stageModel && typeof stageModel.getSkipRemainPlayCount === 'function'
            ? stageModel.getSkipRemainPlayCount(chosenUserQuest)
            : areaRemain;
        let desiredCount = Math.min(maxPerArea, maxSkip !== undefined ? maxSkip : areaRemain, areaRemain);
        if (ticketCost > 0) {
          const liveTickets = readTickets();
          if (liveTickets === null || ticketBudget === null) {
            chosenStage = null;
            unskippable.push(`${areaName}(无法确认扫荡券库存)`);
            break;
          }
          const maxByTickets = Math.floor(Math.min(ticketBudget, liveTickets) / ticketCost);
          desiredCount = Math.min(desiredCount, maxByTickets);
          if (desiredCount <= 0) {
            chosenStage = null;
            unskippable.push(`${areaName}(扫荡券不足或已达单轮上限)`);
            break;
          }
        }
        if (desiredCount > 0) {
          candidatePlans.push({
            stageModel, chosenUserQuest, area,
            areaName,
            stageId: st.getStageId(),
            unitAp: chosenUnitAp,
            unitTicket: ticketCost,
            desiredCount,
            maxSkipCount: maxSkip !== undefined ? maxSkip : areaRemain,
          });
        }
        break;
      }

      if (!chosenStage && !unskippable.some((u) => u.startsWith(areaName + '('))) {
        unskippable.push(onlyZeroAp ? `${areaName}(非0AP活动期)` : `${areaName}(无已满3星可扫荡难度)`);
      }
    }

    if (candidatePlans.length === 0) {
      if (unskippable.length > 0) {
        return {
          status: 'skipped',
          ticketsSpent: 0,
          apPotionsUsed: 0,
          summary: onlyZeroAp
            ? '当前非 0 AP 减半期（可在策略中取消勾选「仅扫荡 0 AP」正常刷日常）'
            : `无可扫荡的日常训练本：${unskippable.join('；')}`,
        };
      }
      return { status: 'skipped', ticketsSpent: 0, apPotionsUsed: 0, summary: '今日日常训练本次数已全部扫荡完毕' };
    }

    let remTicketsForAp = ticketBudget;
    const fullApNeeded = candidatePlans.reduce((sum, p) => {
      let runs = p.desiredCount;
      if (p.unitTicket > 0) {
        if (remTicketsForAp === null) return sum;
        runs = Math.min(runs, Math.floor(remTicketsForAp / p.unitTicket));
        remTicketsForAp = Math.max(0, remTicketsForAp - runs * p.unitTicket);
      }
      return sum + p.unitAp * runs;
    }, 0);
    let potionSummary = '';
    let apPotionsUsed = 0;
    if (fullApNeeded > 0 && Boolean(options.dailyUseApPotion)) {
      const maxDailyPotions = Math.max(0, Math.floor(Number(options.maxApPotions ?? 5) || 0));
      let rec = null;
      try {
        rec = await recoverApIfNeeded(fullApNeeded + apReserve, maxDailyPotions, (cnt, label) => {
          apPotionsUsed += cnt;
          if (label) potionSummary = potionSummary ? `${potionSummary.slice(0, -1)}、${label}）` : `（自动使用 ${label}）`;
        }, Boolean(options.dailyApLimitedOnly));
      } catch (err) {
        const usedOnErr = Number(err && err.potionsUsed);
        if (Number.isFinite(usedOnErr) && usedOnErr > apPotionsUsed) apPotionsUsed = usedOnErr;
        return {
          status: 'unconfirmed',
          ticketsSpent: 0,
          apPotionsUsed,
          submittedUnknown: true,
          summary: `日常训练本补药异常（${(err && err.message) || err}），已停止并锁定配额待核对`,
        };
      }
      if (rec && rec.used > 0) {
        apPotionsUsed = rec.used;
        potionSummary = `（自动使用 ${rec.items.join('、')}）`;
      }
      if (rec && (rec.unconfirmed || rec.submittedUnknown)) {
        return {
          status: 'unconfirmed',
          ticketsSpent: 0,
          apPotionsUsed,
          submittedUnknown: true,
          summary: '日常训练本补药后库存/AP尚未同步，已停止并锁定配额待核对',
        };
      }
    }

    const curAp = readAP();
    if (curAp === null) {
      return { status: 'unconfirmed', ticketsSpent: 0, apPotionsUsed, summary: '当前 AP 未知，已停止日常训练本扫荡' };
    }
    let availAp = Math.max(0, curAp - apReserve);
    const configs = [];
    const areaNotes = [];
    let totalSpentAp = 0;
    let totalTicketsPlanned = 0;

    for (const plan of candidatePlans) {
      let count = plan.desiredCount;
      if (plan.unitAp > 0) {
        count = Math.min(count, Math.floor(availAp / plan.unitAp));
      }
      if (plan.unitTicket > 0) {
        const liveTickets = readTickets();
        if (liveTickets === null || ticketBudget === null) {
          unskippable.push(`${plan.areaName}(无法确认扫荡券库存)`);
          continue;
        }
        ticketBudget = Math.min(ticketBudget, liveTickets);
        count = Math.min(count, Math.floor(ticketBudget / plan.unitTicket));
        if (count <= 0) {
          unskippable.push(`${plan.areaName}(扫荡券不足或已达单轮上限)`);
          continue;
        }
      }
      if (count <= 0) {
        unskippable.push(`${plan.areaName}(体力不足，需${plan.unitAp}AP)`);
        continue;
      }
      const cost = count * plan.unitAp;
      const ticketNeed = count * plan.unitTicket;
      availAp -= cost;
      totalSpentAp += cost;
      if (ticketNeed > 0) {
        ticketBudget -= ticketNeed;
        totalTicketsPlanned += ticketNeed;
      }
      configs.push({
        areaName: plan.areaName,
        stageId: plan.stageId,
        skipCount: count,
        unitAp: plan.unitAp,
        unitTicket: plan.unitTicket,
        maxSkipCount: plan.maxSkipCount,
      });
      areaNotes.push(`${plan.areaName}×${count}`);
    }

    if (configs.length === 0) {
      return {
        status: 'skipped',
        ticketsSpent: 0,
        apPotionsUsed,
        summary: unskippable.length
          ? `未执行日常训练本扫荡：${unskippable.join('、')}`
          : `当前体力不足以扫荡日常本（预留 ${apReserve} AP 后不足单次消耗）`,
      };
    }

    if (stopRequested) return { status: 'stopped', summary: '已停止日常训练本扫荡', ticketsSpent: 0, apPotionsUsed };
    if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
      const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
      if (curDay && curDay !== startDay) {
        return { status: 'stopped', summary: '检测到跨日，已停止提交日常训练本扫荡', ticketsSpent: 0, apPotionsUsed };
      }
    }

    let ticketsSpent = 0;
    let spentApConfirmed = 0;
    const confirmedNotes = [];
    function trainingReady(batch) {
      const needAP = batch.reduce((n,c) => n + c.unitAp * c.skipCount, 0);
      const needTickets = batch.reduce((n,c) => n + c.unitTicket * c.skipCount, 0);
      if ((needAP && !(readAP() >= needAP + apReserve)) || (needTickets && !(readTickets() >= needTickets))) return false;
      if (!isUsableSweepDeck(getCore(), deckId, explicitDeck)) return false;
      return batch.every(c => {
        const plan = candidatePlans.find(p => p.stageId === c.stageId);
        if (!plan || !Number.isSafeInteger(c.skipCount) || c.skipCount <= 0) return false;
        const {stageModel, chosenUserQuest, area} = plan;
        return QuestUtils.getAreaRemainCount(area.getAreaId()) >= c.skipCount &&
          stageModel.getSkipTicketCount() === c.unitTicket &&
          (!stageModel.getSkipRemainPlayCount || stageModel.getSkipRemainPlayCount(chosenUserQuest) >= c.skipCount) &&
          (!stageModel.isPassSkipCondition || stageModel.isPassSkipCondition(chosenUserQuest));
      });
    }
    if (typeof questService.bulkSkipBattle === 'function') {
      const block = getBlockedBattleStateReason();
      if (block) return { status: 'stopped', summary: block, apPotionsUsed, ticketsSpent: 0 };
      if (!trainingReady(configs)) return {status:'stopped', summary:'日常训练条件已变化，取消批量扫荡',ticketsSpent,apPotionsUsed};
      checkWriteContext(options);
      let bulkRes;
      try {
        bulkRes = await withTimeout(
          callCbCompat(
            questService.bulkSkipBattle,
            questService,
            [deckId, configs.map(({ stageId, skipCount, maxSkipCount }) => ({ stageId, skipCount, maxSkipCount })), [], null]
          ),
          20000,
          '一键扫荡日常训练本'
        );
      } catch (bulkErr) {
        // NEVER fall back to skipBattle after bulkSkipBattle timeout/network ambiguity to prevent double-sweep!
        return {
          status: 'unconfirmed',
          ticketsSpent: 0,
          apPotionsUsed,
          submittedUnknown: true,
          summary: `一键扫荡日常训练本结果未确认（${bulkErr && bulkErr.message ? bulkErr.message : '请求异常'}），已停止重试以免重复扣费，请在游戏内核对`,
        };
      }
      if (!isServiceReplyOk(bulkRes) || bulkRes.errStatus) {
        return {
          status: 'unconfirmed',
          ticketsSpent: 0,
          apPotionsUsed,
          submittedUnknown: true,
          summary: '日常训练本一键扫荡回执为空，已停止，请在游戏内核对余额与次数',
        };
      }
      ticketsSpent = totalTicketsPlanned;
      spentApConfirmed = totalSpentAp;
      confirmedNotes.push(...areaNotes);
    } else if (typeof questService.skipBattle === 'function') {
      for (const cfg of configs) {
        if (stopRequested) {
          return {
            status: 'stopped',
            ticketsSpent,
            apPotionsUsed,
            summary: confirmedNotes.length
              ? `日常训练本扫荡已停止，已完成 ${confirmedNotes.join('、')}（消耗 ${spentApConfirmed} AP）${potionSummary}`
              : '日常训练本扫荡已停止',
          };
        }
        if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
          const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
          if (curDay && curDay !== startDay) {
            return {
              status: 'stopped',
              ticketsSpent,
              apPotionsUsed,
              summary: confirmedNotes.length
                ? `检测到跨日已停止，此前已完成 ${confirmedNotes.join('、')}（消耗 ${spentApConfirmed} AP）`
                : '检测到跨日，已停止日常训练本扫荡',
            };
          }
        }
        const liveBlock = getBlockedBattleStateReason();
        if (liveBlock || !trainingReady([cfg])) {
          return {
            status: 'stopped',
            summary: liveBlock || '训练次数或资源已变化，已停止扫荡',
            ticketsSpent,
            apPotionsUsed,
          };
        }
        checkWriteContext(options);
        let skipRes;
        try {
          skipRes = await withTimeout(
            callCbCompat(questService.skipBattle, questService, [cfg.stageId, deckId, cfg.skipCount]),
            15000,
            `扫荡日常训练本 #${cfg.stageId}`
          );
        } catch (skipErr) {
          return {
            status: 'unconfirmed',
            ticketsSpent,
            apPotionsUsed,
            submittedUnknown: true,
            summary: `日常训练本「${cfg.areaName}」扫荡结果未确认（${skipErr && skipErr.message ? skipErr.message : '请求异常'}），已停止${confirmedNotes.length ? `（此前已完成 ${confirmedNotes.join('、')}）` : ''}，请在游戏内核对`,
          };
        }
        if (!isServiceReplyOk(skipRes) || skipRes.errStatus) {
          return {
            status: 'unconfirmed',
            ticketsSpent,
            apPotionsUsed,
            submittedUnknown: true,
            summary: `日常训练本「${cfg.areaName}」扫荡回执为空，已停止${confirmedNotes.length ? `（此前已完成 ${confirmedNotes.join('、')}）` : ''}，请在游戏内核对`,
          };
        }
        ticketsSpent += cfg.skipCount * cfg.unitTicket;
        spentApConfirmed += cfg.skipCount * cfg.unitAp;
        confirmedNotes.push(`${cfg.areaName}×${cfg.skipCount}`);
        await sleepJitter(240, options.humanizedDelay !== false, 500, 1100);
      }
    } else {
      throw new Error('当前客户端不支持日常关卡扫荡接口');
    }

    try {
      const postUserSync = await requiredSync(callCb(questService.getUserData, questService), 10000, '刷新日常关卡次数');
      if (!isServiceReplyOk(postUserSync) || postUserSync.errStatus) {
        refreshGlobalHeader();
        return {
          status: 'unconfirmed',
          ticketsSpent,
          apPotionsUsed,
          summary: `已扫荡 ${confirmedNotes.join('、')}，但刷新日常关卡次数未确认，请在游戏内核对`,
        };
      }
    } catch {
      refreshGlobalHeader();
      return {
        status: 'unconfirmed',
        ticketsSpent,
        apPotionsUsed,
        summary: `已扫荡 ${confirmedNotes.join('、')}，但刷新日常关卡次数超时，请在游戏内核对`,
      };
    }
    refreshGlobalHeader();

    const ticketText = ticketsSpent > 0 ? `、用券 ${ticketsSpent} 张` : '';
    const extraWarn = unskippable.length ? `；跳过：${unskippable.join('、')}` : '';
    return {
      status: 'done',
      ticketsSpent,
      apPotionsUsed,
      summary: `已扫荡 ${confirmedNotes.join('、')}（消耗 ${spentApConfirmed} AP${ticketText}）${potionSummary}`,
      details: extraWarn ? extraWarn.slice(1) : undefined,
    };
  }

  /**
   * Task 4: Ortoh Room / Harvest Free Care, Max-Level Receive & Auto-Replant
   * Safety: account-scoped seed memory, reply/state confirmation before replant, AP/bag/stop guards.
   */
  async function runHarvest(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已停止，未操作欧特房间' };
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils, ItemUtils } = core;
    const FunctionLockUtils = req('FunctionLockUtils');
    const harvestFuncId = GameConst && GameConst.FUNCTION_ID && GameConst.FUNCTION_ID.HARVEST;
    if (harvestFuncId && FunctionLockUtils && typeof FunctionLockUtils.isLocked === 'function' && FunctionLockUtils.isLocked(harvestFuncId)) {
      return { status: 'skipped', summary: '欧特房间尚未解锁，已跳过' };
    }
    const HarvestMasterUtils = req('HarvestMasterUtils');
    const ItemMasterUtils = req('ItemMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const CampaignUtils = req('CampaignUtils');
    const harvestService = Singleton[SingletonConst.SERVICE_HARVEST];

    if (!harvestService || !HarvestMasterUtils || !DateTimeUtils) {
      return { status: 'skipped', summary: '欧特房间模块尚未开放' };
    }

    const initSyncRes = await withTimeout(callCb(harvestService.getUserData, harvestService), 15000, '同步欧特房间数据');
    if (!isServiceReplyOk(initSyncRes) || initSyncRes.errStatus) {
      return { status: 'unconfirmed', summary: '欧特房间数据同步未确认，已停止，请在游戏内核对' };
    }
    const mainMaster = HarvestMasterUtils.getMainMaster();
    if (!mainMaster) {
      return { status: 'skipped', summary: '未读取到欧特房间配置数据' };
    }

    const accountKey = computeAccountFingerprint(core.basic);
    const maxSlot = mainMaster.getHarvestMaxSlot();
    const resetTime = mainMaster.getResetTime();
    const rememberedSeeds = loadRememberedHarvestSeeds(accountKey);
    const autoReceive = options.harvestAutoReceive !== false;
    const autoReplant = options.harvestAutoReplant !== false;
    const maxAp = Number((GameConst && GameConst.MAX_AP) || 999);

    const actions = [];
    const notes = [];
    const unconfirmedNotes = [];
    let stoppedMidway = false;

    const isGemType = (itemType, itemId) => {
      const gemTypes = [GameConst.ITEM_TYPE?.BALANCE_GEM, GameConst.ITEM_TYPE?.FREE_GEM, GameConst.ITEM_TYPE?.PAID_GEM]
        .filter((v) => v != null)
        .map(Number);
      const gemIds = [GameConst.ITEM_ID?.FREE_GEM, GameConst.ITEM_ID?.PAID_GEM]
        .filter((v) => v != null)
        .map(Number);
      return (itemType != null && gemTypes.includes(Number(itemType))) || (itemId != null && gemIds.includes(Number(itemId)));
    };

    const isSlotLocked = (slotId) => {
      const sm = HarvestMasterUtils.getSlotMaster(slotId);
      if (!sm) return true;
      switch (sm.getSlotFunction()) {
        case 1:
          return true;
        case 2:
          return sm.getFunctionParam1() > UserUtils.getUserBasicData().getLevel();
        case 3: {
          if (!ItemMasterUtils || !ItemUtils) return true;
          const im = ItemMasterUtils.getMainMaster(sm.getFunctionParam1());
          if (!im) return true;
          const cnt = ItemUtils.getItemCountByTypeAndId(im.getItemType(), im.getItemId()) || 0;
          return sm.getFunctionParam2() > cnt;
        }
        default:
          return false;
      }
    };

    const canSafelyReceiveReward = () => {
      const curCore = getCore();
      const bag = getWeaponBagStatus(curCore);
      if (!bag.known) return { ok: false, reason: '武器仓库容量未知，已暂缓收获' };
      if (bag.full) return { ok: false, reason: `武器仓库已满(${bag.ownedCount}/${bag.maxCount})，已暂缓收获` };
      if (!options.allowApOverflow) {
        const curAp = safeCall(UserUtils.getUserBasicData(), 'getCurrentStamina', null);
        if (!Number.isSafeInteger(curAp)) {
          return { ok: false, reason: '当前 AP 未知，已暂缓收获以防溢出' };
        }
        if (curAp >= maxAp) {
          return { ok: false, reason: `AP 已达上限(${curAp}/${maxAp})，已暂缓收获` };
        }
      }
      return { ok: true, reason: '' };
    };

    for (let slotId = 1; slotId <= maxSlot; slotId++) {
      if (stopRequested) {
        stoppedMidway = true;
        break;
      }
      if (isSlotLocked(slotId)) continue;

      let now = DateTimeUtils.getCurrentDate();
      let uh = (getCore().dao.UserHarvests || []).find((x) => x.getSlotId() === slotId);
      if (uh && uh.getItemId()) {
        rememberedSeeds[String(slotId)] = uh.getItemId();
        saveRememberedHarvestSeeds(rememberedSeeds, accountKey);
      }

      const canReceiveOrPlantToday =
        !uh ||
        !uh.getReceiveDate() ||
        DateTimeUtils.getCheckDate(uh.getReceiveDate(), resetTime) < DateTimeUtils.getCheckDate(now, resetTime);

      if ((!uh || !uh.getItemId()) && canReceiveOrPlantToday && autoReplant) {
        const lastHarvestItemId = Number(rememberedSeeds[String(slotId)] || 0);
        if (lastHarvestItemId > 0) {
          const seedMaster = HarvestMasterUtils.getItemMaster(lastHarvestItemId);
          if (seedMaster && ItemUtils) {
            const sType = Number(safeCall(seedMaster, 'getItemType', NaN));
            const sId = Number(safeCall(seedMaster, 'getItemId', NaN));
            const sUse = Number(safeCall(seedMaster, 'getUseCount', NaN));
            const owned = Number.isFinite(sType) && Number.isFinite(sId)
              ? (ItemUtils.getItemCountByTypeAndId(sType, sId) || 0)
              : 0;
            if (!isGemType(sType, sId) && Number.isSafeInteger(sUse) && sUse > 0 && owned >= sUse) {
              if (stopRequested) { stoppedMidway = true; break; }
              checkWriteContext(options);
              const plantRes = await withTimeout(writeCb(harvestService.useItem, harvestService, slotId, lastHarvestItemId), 12000, `槽位${slotId}续种`);
              if (!isServiceReplyOk(plantRes) || plantRes.errStatus) {
                unconfirmedNotes.push(`槽${slotId}续种回执未确认，已停止后续操作`);
                break;
              }
              const syncAfterPlant = await withTimeout(callCb(harvestService.getUserData, harvestService), 10000, '刷新槽位状态');
              uh = (getCore().dao.UserHarvests || []).find((x) => x.getSlotId() === slotId);
              if (!isServiceReplyOk(syncAfterPlant) || syncAfterPlant.errStatus || !uh || uh.getItemId() !== lastHarvestItemId) {
                unconfirmedNotes.push(`槽${slotId}续种状态未确认，已停止后续操作，请在游戏内核对`);
                break;
              }
              actions.push(`槽${slotId}已自动续种`);
            }
          }
        }
      }

      if (!uh || !uh.getItemId()) {
        if (canReceiveOrPlantToday) {
          notes.push(`槽${slotId}空置(请先手动选一次种子)`);
        } else {
          notes.push(`槽${slotId}今日已收获`);
        }
        continue;
      }

      const itemMaster = HarvestMasterUtils.getItemMaster(uh.getItemId());
      if (!itemMaster) continue;
      const isMaxLevel = uh.getLevel() >= itemMaster.getHarvestItemLevelMax();

      if (isMaxLevel) {
        if (autoReceive && canReceiveOrPlantToday) {
          const guard = canSafelyReceiveReward();
          if (!guard.ok) {
            notes.push(`槽${slotId}${guard.reason}`);
            continue;
          }
          if (stopRequested) { stoppedMidway = true; break; }
          checkWriteContext(options);
          rememberedSeeds[String(slotId)] = uh.getItemId();
          saveRememberedHarvestSeeds(rememberedSeeds, accountKey);
          const recvRes = await withTimeout(writeCb(harvestService.receive, harvestService, slotId), 15000, `收获欧特槽位${slotId}`);
          if (!isServiceReplyOk(recvRes) || recvRes.errStatus) {
            unconfirmedNotes.push(`槽${slotId}收获回执未确认，已停止后续操作，请在游戏内核对`);
            break;
          }
          const syncAfterRecv = await withTimeout(callCb(harvestService.getUserData, harvestService), 10000, '刷新欧特收获');
          const afterUh = (getCore().dao.UserHarvests || []).find((x) => x.getSlotId() === slotId);
          const recvConfirmed =
            isServiceReplyOk(syncAfterRecv) &&
            !syncAfterRecv.errStatus &&
            (!afterUh ||
              !afterUh.getItemId() ||
              (afterUh.getReceiveDate() && DateTimeUtils.getCheckDate(afterUh.getReceiveDate(), resetTime) >= DateTimeUtils.getCheckDate(now, resetTime)));
          if (!recvConfirmed) {
            unconfirmedNotes.push(`槽${slotId}收获结果未确认，已停止后续操作，请在游戏内核对`);
            break;
          }
          actions.push(`槽${slotId}满级已收获`);
        } else {
          notes.push(`槽${slotId}已满级`);
        }
        continue;
      }

      now = DateTimeUtils.getCurrentDate();
      const campaignBonus =
        CampaignUtils && typeof CampaignUtils.getLimitBreakOrutoPresent === 'function'
          ? Number(CampaignUtils.getLimitBreakOrutoPresent() || 0)
          : 0;
      const giftLimit = Math.max(1, Number(mainMaster.getGiftCount() || 1) + Math.max(0, campaignBonus));
      const readTodayCareUsed = (entry, curTime) => {
        if (!entry) return giftLimit;
        const hd = entry.getHarvestDate();
        if (!hd || DateTimeUtils.getCheckDate(hd, resetTime) < DateTimeUtils.getCheckDate(curTime, resetTime)) {
          return 0;
        }
        return Math.max(0, Number(entry.getTodayCount() || 0));
      };
      const careMaster = HarvestMasterUtils.getCareMaster(itemMaster.getNormalCareItemId());
      const maxLevel = itemMaster.getHarvestItemLevelMax();

      let curUh = uh;
      let caredTimes = 0;
      let careUnconfirmed = false;
      const maxCareAttempts = Math.max(1, Math.min(10, giftLimit));

      let careValid = false;
      let careItemId = 0;
      let careUseCount = 0;
      if (careMaster) {
        careItemId = Number(safeCall(careMaster, 'getItemId', 0));
        careUseCount = Number(safeCall(careMaster, 'getUseCount', NaN));
        const rawCareType = typeof careMaster.getItemType === 'function' ? Number(careMaster.getItemType()) : null;
        const careMain = careItemId > 0 && ItemMasterUtils && typeof ItemMasterUtils.getMainMaster === 'function'
          ? ItemMasterUtils.getMainMaster(careItemId)
          : null;
        const careType = careMain && typeof careMain.getItemType === 'function' ? Number(careMain.getItemType()) : rawCareType;
        if (
          !isGemType(careType, careItemId) &&
          Number.isSafeInteger(careItemId) &&
          careItemId > 0 &&
          Number.isSafeInteger(careUseCount) &&
          careUseCount >= 0
        ) {
          if (careUseCount === 0) {
            careValid = true;
          } else if (ItemUtils && typeof ItemUtils.getItemCountByTypeAndId === 'function' && careType != null && Number.isFinite(careType)) {
            const ownedCare = Number(ItemUtils.getItemCountByTypeAndId(careType, careItemId));
            careValid = Number.isFinite(ownedCare) && ownedCare >= careUseCount;
          }
        }
      }

      if (careMaster && careValid) {
        for (let attempt = 0; attempt < maxCareAttempts; attempt++) {
          now = DateTimeUtils.getCurrentDate();
          if (!curUh || !curUh.getItemId()) break;
          if (curUh.getLevel() >= maxLevel) break;
          const beforeUsed = readTodayCareUsed(curUh, now);
          if (beforeUsed >= giftLimit) break;
          if (careUseCount > 0 && ItemUtils) {
            const rawCareType = typeof careMaster.getItemType === 'function' ? Number(careMaster.getItemType()) : null;
            const careMain = ItemMasterUtils && typeof ItemMasterUtils.getMainMaster === 'function'
              ? ItemMasterUtils.getMainMaster(careItemId)
              : null;
            const careType = careMain && typeof careMain.getItemType === 'function' ? Number(careMain.getItemType()) : rawCareType;
            const ownedNow = careType != null ? Number(ItemUtils.getItemCountByTypeAndId(careType, careItemId)) : NaN;
            if (!Number.isFinite(ownedNow) || ownedNow < careUseCount) break;
          }

          if (stopRequested) {
            stoppedMidway = true;
            break;
          }
          checkWriteContext(options);
          const beforeLevel = curUh.getLevel();
          const beforeExp = typeof curUh.getExp === 'function' ? Number(curUh.getExp() || 0) : null;
          const careRes = await withTimeout(
            writeCb(harvestService.increaseIntimacy, harvestService, slotId, careItemId, careUseCount),
            15000,
            `抚摸欧特槽位${slotId}`
          );
          if (!isServiceReplyOk(careRes) || careRes.errStatus) {
            unconfirmedNotes.push(`槽${slotId}抚摸回执未确认，已停止后续操作`);
            careUnconfirmed = true;
            break;
          }
          const syncAfterCare = await withTimeout(callCb(harvestService.getUserData, harvestService), 10000, '刷新好感度');
          if (!isServiceReplyOk(syncAfterCare) || syncAfterCare.errStatus) {
            unconfirmedNotes.push(`槽${slotId}抚摸后状态未同步，已停止后续操作`);
            careUnconfirmed = true;
            break;
          }
          const updated = (getCore().dao.UserHarvests || []).find((x) => x.getSlotId() === slotId);
          now = DateTimeUtils.getCurrentDate();
          const afterUsed = updated ? readTodayCareUsed(updated, now) : beforeUsed;
          const afterExp = updated && typeof updated.getExp === 'function' ? Number(updated.getExp() || 0) : null;
          const progressed = Boolean(
            updated && (
              afterUsed > beforeUsed ||
              updated.getLevel() > beforeLevel ||
              (beforeExp !== null && afterExp !== null && afterExp > beforeExp)
            )
          );
          if (!progressed) {
            unconfirmedNotes.push(`槽${slotId}抚摸后状态未见推进，已停止后续操作`);
            careUnconfirmed = true;
            break;
          }
          curUh = updated;
          caredTimes++;
          if (updated.getLevel() >= maxLevel || afterUsed >= giftLimit) {
            break;
          }
          await sleep(300);
        }
      }

      if (stoppedMidway || careUnconfirmed) break;

      if (caredTimes > 0) {
        const lvStr = curUh ? `Lv.${curUh.getLevel()}/${maxLevel}` : '';
        actions.push(`槽${slotId}免费抚摸${caredTimes > 1 ? `×${caredTimes}` : ''}(${lvStr})`);

        if (
          curUh &&
          autoReceive &&
          curUh.getLevel() >= maxLevel &&
          (!curUh.getReceiveDate() ||
            DateTimeUtils.getCheckDate(curUh.getReceiveDate(), resetTime) < DateTimeUtils.getCheckDate(now, resetTime))
        ) {
          const guard = canSafelyReceiveReward();
          if (!guard.ok) {
            notes.push(`槽${slotId}${guard.reason}`);
            continue;
          }
          if (stopRequested) { stoppedMidway = true; break; }
          checkWriteContext(options);
          const recvRes2 = await withTimeout(writeCb(harvestService.receive, harvestService, slotId), 15000, `收获满级槽位${slotId}`);
          if (!isServiceReplyOk(recvRes2) || recvRes2.errStatus) {
            unconfirmedNotes.push(`槽${slotId}升满收获回执未确认，已停止后续操作，请在游戏内核对`);
            break;
          }
          const syncAfterRecv2 = await withTimeout(callCb(harvestService.getUserData, harvestService), 10000, '刷新收获状态');
          const afterUh2 = (getCore().dao.UserHarvests || []).find((x) => x.getSlotId() === slotId);
          const recv2Confirmed =
            isServiceReplyOk(syncAfterRecv2) &&
            !syncAfterRecv2.errStatus &&
            (!afterUh2 ||
              !afterUh2.getItemId() ||
              (afterUh2.getReceiveDate() && DateTimeUtils.getCheckDate(afterUh2.getReceiveDate(), resetTime) >= DateTimeUtils.getCheckDate(now, resetTime)));
          if (!recv2Confirmed) {
            unconfirmedNotes.push(`槽${slotId}升满收获结果未确认，已停止后续操作，请在游戏内核对`);
            break;
          }
          actions.push(`槽${slotId}升满并直接收获`);
        }
      } else {
        notes.push(`槽${slotId}今日已抚摸(Lv.${uh.getLevel()}/${maxLevel})`);
      }
    }

    refreshGlobalHeader();
    if (stoppedMidway) {
      return {
        status: 'stopped',
        summary: actions.length > 0 ? `已停止，已完成：${actions.join('；')}` : '已停止，未操作欧特房间',
        details: [...unconfirmedNotes, ...notes].join('、') || undefined,
      };
    }
    if (unconfirmedNotes.length > 0) {
      return {
        status: 'unconfirmed',
        summary: [...actions, ...unconfirmedNotes].join('；'),
        details: notes.length > 0 ? notes.join('、') : undefined,
      };
    }
    if (actions.length === 0) {
      return {
        status: notes.some((n) => /暂缓/.test(n)) ? 'partial' : 'skipped',
        summary: notes.length > 0 ? `欧特房间无需操作：${notes.join('、')}` : '欧特房间今日已完成',
      };
    }
    return {
      status: notes.some((n) => /暂缓/.test(n)) ? 'partial' : 'done',
      summary: actions.join('；'),
      details: notes.length > 0 ? notes.join('、') : undefined,
    };
  }

  /**
   * Task 5: Expedition Collect & Re-dispatch (confirms harvest before re-dispatch)
   */
  async function runExpedition(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已停止，未操作远征' };
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils } = core;
    const FunctionLockUtils = req('FunctionLockUtils');
    const expFuncId = GameConst && GameConst.FUNCTION_ID && GameConst.FUNCTION_ID.EXPEDITION;
    if (expFuncId && FunctionLockUtils && typeof FunctionLockUtils.isLocked === 'function' && FunctionLockUtils.isLocked(expFuncId)) {
      return { status: 'skipped', summary: '远征系统尚未解锁，已跳过' };
    }
    const ExpeditionUtils = req('ExpeditionUtils');
    const expService = Singleton[SingletonConst.SERVICE_EXPEDITION];
    if (!expService || !ExpeditionUtils) {
      return { status: 'skipped', summary: '远征模块未开放' };
    }

    const syncRes = await withTimeout(callCb(expService.getUserData, expService), 15000, '同步远征数据');
    if (!isServiceReplyOk(syncRes) || syncRes.errStatus) {
      return { status: 'unconfirmed', summary: '远征数据同步未确认，已停止，请在游戏内核对' };
    }
    const summaryParts = [];
    const unconfirmedParts = [];
    const heldParts = [];
    let stoppedMidway = false;
    const maxAp = Number((GameConst && GameConst.MAX_AP) || 999);

    for (const [isEvent, label, methodName] of [
      [false, '常规远征', 'getUserExpeditions'],
      [true, '活动远征', 'getUserEventExpeditions'],
    ]) {
      if (stopRequested) {
        stoppedMidway = true;
        break;
      }
      const list = (typeof ExpeditionUtils[methodName] === 'function' ? ExpeditionUtils[methodName]() : []) || [];
      const receivable = list.filter((item) => typeof item.canReceive === 'function' && item.canReceive());
      if (receivable.length === 0) continue;

      if (!options.allowApOverflow) {
        const curAp = safeCall(UserUtils.getUserBasicData(), 'getCurrentStamina', null);
        if (!Number.isSafeInteger(curAp)) {
          heldParts.push(`${label}因当前 AP 未知暂缓收获`);
          continue;
        }
        if (curAp >= maxAp) {
          heldParts.push(`${label}因 AP 已达上限(${curAp}/${maxAp})暂缓收获`);
          continue;
        }
      }
      const bagCore = getCore();
      const bag = getWeaponBagStatus(bagCore);
      const hasRealEquipList = Array.isArray(bagCore.dao?.UserEquipments) &&
        (bagCore.dao.UserEquipments.length === 0 || 0 in bagCore.dao.UserEquipments);
      if (bag.full && hasRealEquipList) {
        heldParts.push(`${label}因武器仓库已满(${bag.ownedCount}/${bag.maxCount})暂缓收获`);
        continue;
      }

      if (stopRequested) {
        stoppedMidway = true;
        break;
      }
      checkWriteContext(options);
      const res = await withTimeout(writeCb(expService.receiveAll, expService, isEvent), 15000, `领取${label}`);
      if (!isServiceReplyOk(res) || res.errStatus) {
        unconfirmedParts.push(`${label}收获回执未确认，已停止重派，请在游戏内核对`);
        break;
      }

      // Confirm harvest state with server before attempting any re-dispatch
      const verifySync = await withTimeout(callCb(expService.getUserData, expService), 12000, `核实${label}收获状态`);
      if (!isServiceReplyOk(verifySync) || verifySync.errStatus) {
        unconfirmedParts.push(`${label}收获后未能同步状态，未继续重派，请在游戏内核对`);
        break;
      }
      const afterList = typeof ExpeditionUtils[methodName] === 'function' ? ExpeditionUtils[methodName]() : null;
      if (!Array.isArray(afterList) || afterList.some(item => typeof item?.canReceive !== 'function')) {
        unconfirmedParts.push(label + '队伍状态缺失，未继续重派');
        break;
      }
      const stillReceivable = afterList.filter((item) => typeof item.canReceive === 'function' && item.canReceive());
      if (stillReceivable.length > 0) {
        unconfirmedParts.push(`${label}仍有 ${stillReceivable.length} 队未确认收获，已中止重派`);
        break;
      }

      const slotIds = res && res.slotIds;
      const hasSlots = Boolean(slotIds && (Array.isArray(slotIds) ? slotIds.length > 0 : String(slotIds).length > 0));
      if (hasSlots) {
        if (isEvent) {
          const EventMasterUtils = req('EventMasterUtils');
          if (EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function') {
            const availEvs = EventMasterUtils.getMainMasterAvailable() || [];
            const hasOpenExpEvent = availEvs.some(
              (ev) => GameConst.EVENT_TYPE?.NO_EXPEDITION_EVENT_RAID == null || safeCall(ev, 'getEventType', null) !== GameConst.EVENT_TYPE.NO_EXPEDITION_EVENT_RAID
            );
            if (!hasOpenExpEvent) {
              summaryParts.push(`${label}已确认收取 ${receivable.length} 队（活动远征已结束，未重派）`);
              continue;
            }
          }
        }
        if (stopRequested) {
          summaryParts.push(`${label}已确认收取 ${receivable.length} 队（因停止指令未重派）`);
          stoppedMidway = true;
          break;
        }
        checkWriteContext(options);
        const startRes = await withTimeout(writeCb(expService.startAll, expService, slotIds, isEvent), 15000, `重新派遣${label}`);
        if (!isServiceReplyOk(startRes) || startRes.errStatus) {
          unconfirmedParts.push(`${label}已确认收获 ${receivable.length} 队，但重派回执未确认`);
          break;
        }
        summaryParts.push(`${label}确认收取并重派 ${receivable.length} 队`);
      } else {
        summaryParts.push(`${label}已确认收取 ${receivable.length} 队`);
      }
    }

    refreshGlobalHeader();
    if (stoppedMidway) {
      return {
        status: 'stopped',
        summary: [...summaryParts, ...unconfirmedParts, ...heldParts, '已停止后续远征操作'].filter(Boolean).join('；'),
      };
    }
    if (unconfirmedParts.length > 0) {
      return {
        status: 'unconfirmed',
        summary: [...summaryParts, ...unconfirmedParts, ...heldParts].filter(Boolean).join('；'),
      };
    }
    if (summaryParts.length === 0 && heldParts.length === 0) {
      return { status: 'skipped', summary: '暂无已完成的远征队伍' };
    }
    return {
      status: heldParts.length > 0 ? 'partial' : 'done',
      summary: [...summaryParts, ...heldParts].join('；'),
    };
  }

  function missionCategories(mc, includeGuild) {
    const categories = [
      [mc.DAILY,'每日'], [mc.WEEKLY,'每周'], [mc.NORMAL,'常设'], [mc.DECORATION,'勋章'],
      [mc.BEGINNER,'新手'], [mc.INTERMEDIATE,'中级'], [mc.ADVANCED,'上级'], [mc.EVENT,'活动',true],
    ];
    if (includeGuild) {
      const gc = req('GuildSceneConst')?.MISSION_CATEGORY || {};
      categories.push([gc.DAILY,'公会每日'], [gc.WEEKLY,'公会每周'], [gc.EVENT,'公会活动',true]);
    }
    return categories.filter(([category]) => category != null);
  }

  function missionGroupOpen(utils, group) {
    return Number.isSafeInteger(group) && group > 0 &&
      (!utils.isOpenGroup || utils.isOpenGroup(group)) &&
      (!utils.isReleaseGroup || utils.isReleaseGroup(group));
  }

  function missionReady(m) {
    return m.isReceivable() === true && !m.isReceived();
  }

  // Claim one native mission tab at a time. Never infer success from the request length.
  async function runMissions(options = {}) {
    await ensureInGame();
    const { Singleton, SingletonConst, GameConst, UserUtils } = getCore();
    const utils = req('MissionUtils');
    const service = Singleton[SingletonConst.SERVICE_MISSION];
    const guild = Singleton[SingletonConst.SERVICE_GUILD];
    if (!service || !utils) throw new Error('任务服务模块未就绪');
    let includeGuild = false;
    let excluded = 0;
    const held = new Set();
    const sent = new Set();
    const confirmed = new Set();
    let inFlightIds = [];
    const FATAL_MISSION_ERR_RE = /(维护|維護|メンテナンス|maintenance|HTTP\s*(?:401|403|503)|登录已过期|登入已過期|会话失效|セッション|session\s*expired|invalid\s*token|数据不一致|數據不一致|返回标题)/i;
    const finish = (status, reason, extra = {}) => {
      refreshGlobalHeader();
      return {
        status,
        summary: ['已核实领取 ' + confirmed.size + ' 项任务奖励', reason, ...held,
          excluded ? '已跳过 ' + excluded + ' 项活动奖励，勾选「含活动」可自动领取' : ''].filter(Boolean).join('；'),
        ...(inFlightIds.length ? { inFlightIds: inFlightIds.slice() } : {}),
        ...extra,
      };
    };
    const stopped = (note) => finish('stopped', note || '已停止，不再发送领取请求');
    const sync = async () => {
      const reply = await withTimeout(callCb(service.getUserData, service), 15000, '同步任务进度');
      if (!isServiceReplyOk(reply) || reply.errStatus || !Array.isArray(getCore().dao?.UserMissions)) throw new Error('任务状态未同步');
    };
    if (stopRequested) return stopped();
    if (UserUtils.getUserBasicData().getIsJoinedGuild() && guild) {
      try {
        const entry = await withTimeout(callCb(guild.enter, guild), 12000, '同步公会任务状态');
        if (isServiceReplyOk(entry) && !entry.errStatus) {
          includeGuild = true;
        } else held.add('公会未同步，已跳过');
      } catch { held.add('公会未同步，已跳过'); }
    }
    let projectedAp = 0;
    let lastObservedAp = null;
    const DateTimeUtils = req('DateTimeUtils');
    const startDay = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
      ? formatDayKey(DateTimeUtils.getCurrentDate())
      : '';
    const cd = m => String(m.getMissionCd() ?? '');
    const claimKeyOf = (id, tier, beforeReceived) => `${id}#${tier ?? ''}#${beforeReceived ?? ''}`;
    try {
      await sync();
      for (let pass = 0; pass < 10; pass++) {
        const beforePassConfirmed = confirmed.size;
        excluded = 0;
        for (const [category,label,event] of missionCategories(GameConst.MISSION_CATEGORY, includeGuild)) {
          if (stopRequested) return stopped();
          if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
            const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
            if (curDay && curDay !== startDay) return stopped('检测到跨日，已停止领取任务奖励');
          }
          const list = () => utils.getUserMissionsByCategory(category);
          const groups = new Set(list().filter(missionReady).map(m => m.getMissionGroupId()));
          for (const group of groups) {
            if (stopRequested) return stopped();
            if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
              const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
              if (curDay && curDay !== startDay) return stopped('检测到跨日，已停止领取任务奖励');
            }
            if (!Number.isSafeInteger(group) || group <= 0) { held.add('任务分组未知，已保留'); continue; }
            if (!missionGroupOpen(utils, group)) continue;
            const rows = list().filter(m => m.getMissionGroupId() === group);
            const pending = rows.filter(missionReady);
            if (!pending.length) continue;
            if (event && options.claimEventMissions !== true) {
              excluded += pending.length;
              continue;
            }
            // A sibling's condition count is not a count of completed missions.
            // For mixed groups verify progress from the actual mission model.
            const mixed = rows.some(m => !m.isReceived() && !missionReady(m));
            if (pending.some(m => {
              if (typeof m.isCompleted === 'function') return !m.isCompleted();
              if (!mixed) return false;
              const n = safeCall(m, 'getClearCount', null);
              const target = safeCall(m.detailMaster, 'getConditionCount', null);
              return !Number.isSafeInteger(n) || !Number.isSafeInteger(target) || n < target;
            })) {
              held.add(label + '组 ' + group + ' 存在未同步总进度任务，无法确认可领项进度');
              continue;
            }
            const curCore = getCore();
            const ap = safeCall(UserUtils.getUserBasicData(), 'getCurrentStamina', null);
            let nextAp = Number.isSafeInteger(ap)
              ? (lastObservedAp !== null && ap === lastObservedAp ? Math.max(projectedAp, ap) : ap)
              : projectedAp;
            const bagStatus = getWeaponBagStatus(curCore);
            let simulatedEquipOwned = bagStatus.known ? bagStatus.owned : null;
            const equipType = GameConst.ITEM_TYPE?.EQUIPMENT;
            const ids = new Set();
            const keyById = new Map();
            const beforeReceivedById = new Map();
            for (const m of pending) {
              const id = cd(m);
              const tier = safeCall(m, 'getIndex', null);
              const beforeReceived = safeCall(m, 'getReceiveCount', null);
              const key = claimKeyOf(id, tier, beforeReceived);
              if (!/^[a-zA-Z0-9_:-]+$/.test(id) || id === '0' || sent.has(key) || ids.has(id)) {
                return finish('unconfirmed','任务编号异常或重复，已停止');
              }
              const rewards = m.rewardMasters;
              if (!options.allowApOverflow) {
                if (!Array.isArray(rewards)) throw new Error('奖励未同步');
                const gain = rewards
                  .filter((r) => {
                    const rType = safeCall(r, 'getItemType', null);
                    const rId = safeCall(r, 'getItemId', null);
                    return (
                      (GameConst.ITEM_TYPE?.STAMINA != null && rType === GameConst.ITEM_TYPE.STAMINA) ||
                      (GameConst.ITEM_ID?.AP_DIRECT_ADD != null && rId === GameConst.ITEM_ID.AP_DIRECT_ADD)
                    );
                  })
                  .reduce((n, r) => n + Number(safeCall(r, 'getCount', 0)), 0);
                if (!Number.isSafeInteger(gain) || gain < 0) throw new Error('奖励数量异常');
                if (gain && (!Number.isSafeInteger(ap) || nextAp + gain > (GameConst.MAX_AP || 999))) {
                  held.add('保留可能超过 AP 上限的任务奖励');
                  continue;
                }
                nextAp += gain;
              }
              if (equipType != null && Array.isArray(rewards)) {
                const equipGain = rewards
                  .filter((r) => safeCall(r, 'getItemType', null) === equipType)
                  .reduce((n, r) => n + Math.max(1, Number(safeCall(r, 'getCount', 1)) || 1), 0);
                if (equipGain > 0) {
                  if (!bagStatus.known || simulatedEquipOwned === null || simulatedEquipOwned + equipGain > bagStatus.max) {
                    held.add('因武器背包容量保留含装备的任务奖励');
                    continue;
                  }
                  simulatedEquipOwned += equipGain;
                }
              }
              ids.add(id);
              keyById.set(id, key);
              beforeReceivedById.set(id, beforeReceived);
            }
            if (!ids.size) continue;
            if (stopRequested) return stopped();
            checkWriteContext(options);
            assertSubmissionReady('normal');
            const batchIds = [...ids];
            for (const id of batchIds) sent.add(keyById.get(id));
            inFlightIds = batchIds.slice();
            const reply = await withTimeout(writeCb(service.receive, service, batchIds.join(',')),15000,'领取任务奖励');
            if (!isServiceReplyOk(reply) || reply.errStatus) {
              return finish('unconfirmed', label + '领奖未确认（在途编号：' + batchIds.join(',') + '），已停止，请在游戏内核对');
            }
            await sync();
            const updated = getCore().dao.UserMissions;
            for (const m of updated) {
              const id = cd(m);
              if (m.getMissionGroupId() !== group || !ids.has(id)) continue;
              const beforeReceived = beforeReceivedById.get(id);
              const received = safeCall(m, 'getReceiveCount', null);
              const confirmedByCount =
                Number.isSafeInteger(received) &&
                (Number.isSafeInteger(beforeReceived) ? received > beforeReceived : received > 0);
              if (m.isReceived() || confirmedByCount) {
                confirmed.add(keyById.get(id));
              }
            }
            if (confirmed.size !== sent.size) {
              return finish('unconfirmed', label + '领取记录不完整（待核对编号：' + batchIds.join(',') + '），已停止，未自动重试');
            }
            inFlightIds = [];
            lastObservedAp = Number.isSafeInteger(ap) ? ap : lastObservedAp;
            projectedAp = nextAp;
            if (stopRequested) {
              return stopped('已停止，不再发送领取请求（停止前最后一批 ' + batchIds.join(',') + ' 已回读核实）');
            }
            await sleep(260);
          }
        }
        if (confirmed.size === beforePassConfirmed) break;
      }
    } catch (err) {
      const errMsg = String((err && err.message) || err || '').trim();
      const fatalPopup = detectFatalTitlePopup(getCore());
      const isFatal = Boolean(fatalPopup || FATAL_MISSION_ERR_RE.test(errMsg));
      const inFlightNote = inFlightIds.length ? '（在途编号：' + inFlightIds.join(',') + '，请单独核对）' : '';
      const reason = isFatal
        ? '任务领奖检测到维护或登录失效：' + (fatalPopup ? fatalPopup.text : errMsg) + inFlightNote
        : '任务数据或领奖回执未确认' + inFlightNote + '，已停止，请在游戏内核对';
      return finish('unconfirmed', reason, isFatal ? { fatal: true, fatalReason: fatalPopup ? fatalPopup.text : errMsg } : {});
    }
    if (stopRequested) return stopped();
    if (getCurrentPlace(getCore()).key === 'MISSION') {
      try { await navigateTo('MISSION'); } catch {}
    }
    return finish(held.size ? 'partial' : confirmed.size ? 'done' : 'skipped',
      !excluded && !held.size && !confirmed.size ? '当前没有可领取的任务奖励' : '');
  }

  /**
   * Task 7: Present Box Claim
   */
  async function runPresents(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '礼物箱领取已停止' };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '礼物箱领取已停止' };
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils } = core;
    const PresentSceneConst = req('PresentSceneConst');
    const DateTimeUtils = req('DateTimeUtils');
    const presentService = Singleton[SingletonConst.SERVICE_PRESENT];
    if (!presentService || !PresentSceneConst) {
      throw new Error('礼物箱服务未就绪');
    }

    const allCats = Object.values(PresentSceneConst.FILTER_CATEGORY).join(',');
    const listRes = await withTimeout(
      callCb(presentService.getList, presentService, '0', allCats, '1'),
      15000,
      '读取礼物箱列表'
    );
    if (!isServiceReplyOk(listRes) || listRes.errStatus) {
      return { status: 'unconfirmed', summary: '礼物箱列表回执异常，已停止领取' };
    }
    if (stopRequested) return { status: 'stopped', summary: '礼物箱领取已停止' };
    checkWriteContext(options);

    const rawPresents = (listRes && Array.isArray(listRes.presents) ? listRes.presents : []).slice();
    if (rawPresents.length === 0) {
      return { status: 'skipped', summary: '礼物箱为空' };
    }

    // Prioritize items with earlier expiration dates first so expiring rewards are never left behind
    const parseDateValMs = (raw) => {
      if (!raw) return Number.MAX_SAFE_INTEGER;
      const val = toDateSortValue(raw);
      return typeof val === 'number' && Number.isFinite(val) ? val : Number.MAX_SAFE_INTEGER;
    };
    const parseExpiryMs = (ud) => {
      const raw =
        safeCall(ud, 'getLimitDate', '') ||
        safeCall(ud, 'getExpireDate', '') ||
        safeCall(ud, 'getExpiredAt', '') ||
        safeCall(ud, 'getEndDate', '');
      return parseDateValMs(raw);
    };
    rawPresents.sort((a, b) => parseExpiryMs(a && a.userData) - parseExpiryMs(b && b.userData));
    const nowRaw = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function' ? DateTimeUtils.getCurrentDate() : Date.now();
    const nowMsVal = toDateSortValue(nowRaw);
    const nowMs = typeof nowMsVal === 'number' && Number.isFinite(nowMsVal) ? nowMsVal : Date.now();

    const apMax = Number((GameConst && GameConst.MAX_AP) || 999);
    const curAp = safeCall(UserUtils && UserUtils.getUserBasicData && UserUtils.getUserBasicData(), 'getCurrentStamina', null);
    let simulatedAp = curAp;
    const bagStatus = getWeaponBagStatus(core);
    let simulatedEquipOwned = bagStatus.known ? bagStatus.owned : null;
    const equipItemType = GameConst && GameConst.ITEM_TYPE ? GameConst.ITEM_TYPE.EQUIPMENT : null;
    const staminaItemId = GameConst && GameConst.ITEM_ID ? GameConst.ITEM_ID.AP_DIRECT_ADD : null;

    const seenCds = new Set();
    const targetCds = [];
    let skippedAp = 0;
    let skippedBag = 0;
    let skippedSpecial = 0;
    let skippedExpired = 0;
    let cappedByBatch = false;

    for (const p of rawPresents) {
      if (targetCds.length >= 50) {
        cappedByBatch = true;
        break;
      }
      const ud = p && p.userData;
      if (!ud) continue;
      const cd = String(safeCall(ud, 'getPresentCd', '') || '').trim();
      if (!cd || seenCds.has(cd)) continue;
      seenCds.add(cd);

      const expiryMs = parseExpiryMs(ud);
      if (expiryMs < nowMs) {
        skippedExpired++;
        continue;
      }

      const iType = safeCall(ud, 'getItemType', null);
      const iId = safeCall(ud, 'getItemId', null);
      const cnt = Number(safeCall(ud, 'getCount', 0));

      if (iType == null || !Number.isSafeInteger(Number(iType)) || Number(iType) <= 0) {
        skippedSpecial++;
        continue;
      }
      if (iType === GameConst.ITEM_TYPE.DUMMY || iType === GameConst.ITEM_TYPE.RANDOM_ITEM_BOX) {
        skippedSpecial++;
        continue;
      }

      // Check AP overflow (both STAMINA type and direct AP_DIRECT_ADD item)
      const isDirectAp =
        iType === GameConst.ITEM_TYPE.STAMINA ||
        (staminaItemId != null && iId === staminaItemId);
      if (isDirectAp) {
        if (options.skipPresentStamina !== false) {
          skippedAp++;
          continue;
        }
        if (simulatedAp === null || !Number.isFinite(cnt) || cnt < 0 || simulatedAp + cnt > apMax) {
          skippedAp++;
          continue;
        }
        simulatedAp += cnt;
      }

      // Check weapon/equipment bag capacity before claiming equipment presents
      if (equipItemType != null && iType === equipItemType) {
        if (!bagStatus.known || simulatedEquipOwned === null || simulatedEquipOwned + Math.max(1, cnt || 1) > bagStatus.max) {
          skippedBag++;
          continue;
        }
        simulatedEquipOwned += Math.max(1, cnt || 1);
      }

      targetCds.push(cd);
    }

    if (targetCds.length === 0) {
      const reasons = [];
      if (skippedAp > 0) reasons.push(`保留 ${skippedAp} 份体力`);
      if (skippedBag > 0) reasons.push(`因武器背包容量保留 ${skippedBag} 件装备`);
      if (skippedSpecial > 0) reasons.push(`跳过 ${skippedSpecial} 件自选/未知/随机箱`);
      if (skippedExpired > 0) reasons.push(`跳过 ${skippedExpired} 件已过期礼物`);
      return {
        status: 'skipped',
        summary: reasons.length > 0 ? `礼物箱已${reasons.join('、')}` : '礼物箱暂无可一键领取的普通道具',
      };
    }

    if (stopRequested) return { status: 'stopped', summary: '礼物箱领取已停止' };
    checkWriteContext(options);

    const receiveRes = await withTimeout(
      writeCb(presentService.receive, presentService, targetCds.join(',')),
      15000,
      '批量领取礼物箱'
    );
    if (!isServiceReplyOk(receiveRes) || receiveRes.errStatus) {
      return { status: 'unconfirmed', summary: '礼物箱领取回执异常，请进入游戏核对实际领取结果' };
    }

    // Re-read present list to confirm targeted presents were actually consumed (no silent miss)
    let remainingUnclaimed = 0;
    let verified = false;
    try {
      const verifyRes = await withTimeout(
        callCb(presentService.getList, presentService, '0', allCats, '1'),
        12000,
        '核对礼物箱剩余项'
      );
      if (isServiceReplyOk(verifyRes) && !verifyRes.errStatus && Array.isArray(verifyRes.presents)) {
        verified = true;
        const remainSet = new Set(
          verifyRes.presents
            .map((p) => String(safeCall(p && p.userData, 'getPresentCd', '') || '').trim())
            .filter(Boolean)
        );
        remainingUnclaimed = targetCds.filter((cd) => remainSet.has(cd)).length;
      }
    } catch {}

    refreshGlobalHeader();

    const notes = [];
    if (skippedAp > 0) notes.push(`保留 ${skippedAp} 份体力`);
    if (skippedBag > 0) notes.push(`因背包容量保留 ${skippedBag} 件装备`);
    if (cappedByBatch) notes.push('本批上限 50 件，如有剩余请再次运行');
    const noteText = notes.length > 0 ? `（${notes.join('，')}）` : '';

    if (!verified) {
      return {
        status: 'unconfirmed',
        claimedCount: 0,
        summary: `礼物箱已提交领取 ${targetCds.length} 件，但回读核对列表失败，请在游戏内核对${noteText}`,
      };
    }

    if (remainingUnclaimed > 0) {
      const claimedCount = targetCds.length - remainingUnclaimed;
      return {
        status: 'unconfirmed',
        claimedCount,
        remainingUnclaimed,
        summary: `礼物箱请求领取 ${targetCds.length} 件，核对后仍有 ${remainingUnclaimed} 件未消失${noteText}`,
      };
    }

    const status = (skippedBag > 0 || cappedByBatch) ? 'partial' : 'done';
    return {
      status,
      claimedCount: targetCds.length,
      summary: `已从礼物箱领取 ${targetCds.length} 件物品${noteText}`,
    };
  }

  /**
   * ============================================================================
   * MODULE 2: Unread Story Gem Mining
   * ============================================================================
   */
  async function scanUnreadStories(options = {}) {
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst } = core;
    const storyService = Singleton[SingletonConst.SERVICE_STORY];
    if (storyService && options.sync !== false) {
      await requiredSync(callCb(storyService.getUserData, storyService), 15000, '同步未读剧情记录');
    }
    const categories = Array.isArray(options.categories) ? options.categories : null;
    const result = collectUnreadStoriesInMemory(getCore(), categories);
    return {
      total: result.total,
      allUnlockedUnread: result.allUnlockedUnread,
      estimatedGems: result.estimatedGems,
      skippedAdult: result.skippedAdult,
      counts: result.counts,
      preview: result.list.slice(0, 10),
    };
  }

  async function mineNextStory(options = {}) {
    if (stopRequested) return { done: true, stopped: true, remaining: 0 };
    await ensureInGame();
    if (stopRequested) return { done: true, stopped: true, remaining: 0 };
    checkWriteContext(options);
    const core = getCore();
    const { Singleton, SingletonConst, GameConst } = core;
    const storyService = Singleton[SingletonConst.SERVICE_STORY];
    if (!storyService) throw new Error('剧情服务模块未就绪');

    if (options.syncFirst) {
      await requiredSync(callCb(storyService.getUserData, storyService), 15000, '同步剧情数据');
      if (stopRequested) return { done: true, stopped: true, remaining: 0 };
      checkWriteContext(options);
    }

    const categories = Array.isArray(options.categories) ? options.categories : null;
    const excludeSet = new Set(Array.isArray(options.excludeStoryIds) ? options.excludeStoryIds : []);
    const filterList = (list) => list.filter((it) => !excludeSet.has(it.storyId));

    const scan = collectUnreadStoriesInMemory(getCore(), categories);
    let pending = filterList(scan.list);
    if (pending.length === 0) {
      await requiredSync(callCb(storyService.getUserData, storyService), 12000, '二次核验新解锁剧情');
      if (stopRequested) return { done: true, stopped: true, remaining: 0 };
      checkWriteContext(options);
      const rescan = collectUnreadStoriesInMemory(getCore(), categories);
      pending = filterList(rescan.list);
      if (pending.length === 0) {
        return { done: true, remaining: 0, skippedAdult: rescan.skippedAdult };
      }
      return mineSpecificStoryItem(storyService, GameConst, pending[0], pending.length - 1, options);
    }

    return mineSpecificStoryItem(storyService, GameConst, pending[0], pending.length - 1, options);
  }

  async function mineSpecificStoryItem(storyService, GameConst, target, remainingAfter, options = {}) {
    if (stopRequested) return { done: true, stopped: true, remaining: remainingAfter + 1 };
    checkWriteContext(options);
    const res = await withTimeout(
      submitNative((resolve, reject) => {
        try {
          storyService.readStory(target.storyId, (data) => resolve(data), false, Boolean(target.isSample));
        } catch (err) {
          reject(err);
        }
      }),
      15000,
      `领取剧情「${target.title}」`
    );

    if (!isServiceReplyOk(res) || res.errStatus) {
      throw new Error('剧情领取响应为空或失败');
    }

    let gemsEarned = 0;
    const rewardTexts = [];
    for (const r of res.receiveRewards || []) {
      const iType = typeof r.getItemType === 'function' ? r.getItemType() : r.itemType;
      const cnt = typeof r.getCount === 'function' ? r.getCount() : (r.count || 0);
      if (iType === GameConst.ITEM_TYPE.FREE_GEM) {
        gemsEarned += cnt;
      }
      rewardTexts.push(iType === GameConst.ITEM_TYPE.FREE_GEM ? `神绊石×${cnt}` : `道具×${cnt}`);
    }

    refreshGlobalHeader();
    return {
      done: false,
      storyId: target.storyId,
      bucket: target.bucket,
      title: target.title,
      gemsEarned,
      rewardSummary: rewardTexts.join('、') || '已标记已读',
      remaining: remainingAfter,
    };
  }

  /**
   * ============================================================================
   * SHARED BATTLE HELPERS
   * ============================================================================
   */
  function detectDeckMainAttr(core, deckId) {
    try {
      const DeckUtils = req('DeckUtils');
      const dm = deckId && DeckUtils && typeof DeckUtils.getDeck === 'function' ? DeckUtils.getDeck(deckId) : null;
      if (!dm) return 0;
      const counts = new Map();
      const chars = (typeof dm.getCharacters === 'function' ? dm.getCharacters() : []).filter(Boolean);
      for (const c of chars) {
        const attr = c.mainMaster && typeof c.mainMaster.getAttribute === 'function' ? Number(c.mainMaster.getAttribute() || 0) : 0;
        if (attr >= 1 && attr <= 6) counts.set(attr, (counts.get(attr) || 0) + 1);
      }
      let bestAttr = 0;
      let bestCnt = 0;
      for (const [attr, cnt] of counts.entries()) {
        if (cnt > bestCnt) {
          bestCnt = cnt;
          bestAttr = attr;
        }
      }
      if (bestAttr > 0) return bestAttr;
      const summons = (typeof dm.getSummons === 'function' ? dm.getSummons() : []).filter(Boolean);
      if (summons.length > 0) {
        const sAttr = summons[0].mainMaster && typeof summons[0].mainMaster.getAttribute === 'function'
          ? Number(summons[0].mainMaster.getAttribute() || 0)
          : 0;
        if (sAttr >= 1 && sAttr <= 6) return sAttr;
      }
    } catch {}
    return 0;
  }

  function raidBindingKey(event, id) {
    return `raid:${event ? 'event' : 'regular'}:${id}`;
  }

  // Read only the client's loaded masters. Opening the picker never enters a room.
  function getRaidBossCatalog() {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('请先登录并进入游戏');
    const { dao, GameConst } = core;
    const date = req('DateTimeUtils');
    const now = safeCall(date, 'getCurrentDate', null);
    const icons = createAssetIconResolver(core);
    const EnemyMasterUtils = req('EnemyMasterUtils');
    const enemyMasterById = new Map();
    for (const em of dao.EnemyMainMasters || []) {
      const eid = Number(safeCall(em, 'getEnemyId', 0));
      if (eid) enemyMasterById.set(eid, em);
    }
    const summonIdByName = new Map();
    for (const sm of dao.SummonMainMasters || []) {
      const sid = Number(safeCall(sm, 'getSummonId', 0));
      const sname = String(safeCall(sm, 'getName', '') || '').trim();
      if (sid && sname && !summonIdByName.has(sname)) summonIdByName.set(sname, sid);
    }
    const charIdByName = new Map();
    for (const cm of dao.CharacterMainMasters || []) {
      const cid = Number(safeCall(cm, 'getCharacterId', 0));
      const cname = String(safeCall(cm, 'getName', '') || '').trim();
      if (cid && cname && !charIdByName.has(cname)) charIdByName.set(cname, cid);
    }
    const resolveEnemyResId = (eid) => {
      if (!eid) return 0;
      const em =
        (EnemyMasterUtils && typeof EnemyMasterUtils.getMainMaster === 'function' ? EnemyMasterUtils.getMainMaster(eid) : null) ||
        enemyMasterById.get(eid) ||
        null;
      if (!em) return 0;
      return Number(
        safeCall(em, 'getResourceId', 0) ||
          safeCall(em, 'getImageId', 0) ||
          safeCall(em, 'getIconId', 0) ||
          safeCall(em, 'getGraphicId', 0) ||
          safeCall(em, 'getAssetId', 0) ||
          (em._data && (em._data.resourceId || em._data.imageId || em._data.iconId || em._data.graphicId)) ||
          0
      );
    };
    const stripRaidBossBaseName = (rawTitle) =>
      String(rawTitle || '')
        .replace(/^(?:[\[【（(]?(?:復刻|复刻|極・|極|极・|极|真・|VS)[\]】）)]?\s*)+/i, '')
        .replace(/(?:降臨戦|降临战|降臨[!！]?|降临[!！]?|レイド|RAID)$/i, '')
        .trim();

    const groups = new Map();
    const seen = new Set();
    const labels = { 10: 'EASY', 20: 'NORMAL', 30: 'HARD', 40: 'EXTRA', 41: 'EX+', 50: 'HELL', 60: 'ULTRA' };
    const events = GameConst.EVENT_TYPE ? getActiveRaidEvents(core) : [];
    for (const event of [true, false]) {
      const utils = req(event ? 'EventRaidUtils' : 'RaidUtils');
      const prefix = event ? 'EventRaid' : 'Raid';
      const loaded = safeCall(utils, 'getRaidStageMasters', []);
      const stages = loaded?.length ? loaded : dao[prefix + 'StageMasters'] || [];
      const enemies = new Map();
      for (const row of dao[prefix + 'EnemyGroupMasters'] || []) {
        const groupId = Number(safeCall(row, 'getEnemyGroupId', 0));
        if (groupId && (!enemies.has(groupId) || safeCall(row, 'getIsBoss', false))) enemies.set(groupId, row);
      }
      const bosses = new Map();
      for (const wave of dao[prefix + 'WaveMasters'] || []) {
        const enemy = enemies.get(Number(safeCall(wave, 'getEnemyGroupId', 0)));
        const id = Number(safeCall(wave, 'getStageId', 0));
        if (enemy && (!bosses.has(id) || safeCall(enemy, 'getIsBoss', false))) bosses.set(id, enemy);
      }
      for (const st of stages) {
        const id = Number(safeCall(st, 'getStageId', 0));
        const key = raidBindingKey(event, id);
        if (!Number.isSafeInteger(id) || id <= 0 || seen.has(key)) continue;
        const world = Number(safeCall(st, 'getWorldId', 0));
        const eventId = Number(safeCall(st, 'getEventId', 0));
        const ev = event && events.find(e => eventId ? Number(e.getEventId()) === eventId : world && Number(e.getWorldId()) === world);
        if (event && !ev) continue;
        try {
          if (event && utils?.isOpenArea && st.getAreaId && !utils.isOpenArea(st.getAreaId())) continue;
          if (!event && now != null && date?.isDateInRange && st.getFromDate && st.getToDate &&
              !date.isDateInRange(now, st.getFromDate(), st.getToDate())) continue;
        } catch { continue; }
        const enemy = bosses.get(id);
        const enemyId = Number(safeCall(enemy, 'getEnemyId', 0) || safeCall(st, 'getBossEnemyId', 0));
        let attr = Number(safeCall(enemy, 'getAttribute', 0) || safeCall(st, 'getAttribute', 0));
        if (!attr && utils?.getAttributeByStageId) {
          try { attr = Number(utils.getAttributeByStageId(id)); } catch {}
        }
        const difficulty = Number(safeCall(st, 'getDifficulty', 0));
        const label = GameConst.RAID_DIFFICULTY_LABEL?.[difficulty] || labels[difficulty] || `关卡 #${id}`;
        const raw = String(safeCall(st, 'getName', '') || safeCall(ev, 'getName', '') || `Boss #${id}`);
        const name = raw.replace(/\s*[（(【\[\s·-]+(?:EASY|NORMAL|HARD|EXTRA|EX\+|HELL|ULTRA)[】）)\]]?$/i, '').trim() || raw;
        const groupKey = JSON.stringify([event ? ev.getEventId() : 'regular', world, name, attr]);
        if (!groups.has(groupKey)) groups.set(groupKey, {
          name, event, attr: ATTR_NAMES[attr] || '', iconUrl: '', stages: [],
        });
        const group = groups.get(groupKey);
        if (!group.iconUrl) {
          const resId = resolveEnemyResId(enemyId);
          const baseName = stripRaidBossBaseName(name);
          const matchedSummonId = summonIdByName.get(baseName) || summonIdByName.get(name) || 0;
          const matchedCharId = charIdByName.get(baseName) || charIdByName.get(name) || 0;
          group.iconUrl = icons.enemyIcon(enemyId, resId, matchedSummonId, matchedCharId);
        }
        group.stages.push({ key, id, difficulty, label });
        seen.add(key);
      }
    }
    for (const group of groups.values()) {
      group.stages.sort((a, b) => a.difficulty - b.difficulty || a.id - b.id);
      const repeated = new Set(group.stages.filter((s, i, all) => all.some(t => t !== s && t.label === s.label)).map(s => s.label));
      for (const st of group.stages) if (repeated.has(st.label)) st.label += ` #${st.id}`;
    }
    return [...groups.values()];
  }

  function pickDeckForBattle(core, stageModel, deckStrategy = 'counter', fixedDeckId = 0, isRaidHost = false, bossDecks = null, raid = null) {
    const { GameConst, basic, dao } = core;
    const DeckUtils = req('DeckUtils');
    const fallbackId =
      (stageModel && typeof stageModel.getLastPlayDeckId === 'function' && stageModel.getLastPlayDeckId(isRaidHost)) ||
      (stageModel && typeof stageModel.getPrevStageLastPlayDeckId === 'function' && stageModel.getPrevStageLastPlayDeckId()) ||
      safeCall(basic, 'getMainDeckId', 0);

    const isDeckValidForBattle = (id) => {
      const numId = Number(id);
      if (!Number.isSafeInteger(numId) || numId <= 0) return false;
      if (!DeckUtils || typeof DeckUtils.getDeck !== 'function') return true;
      if (questDeckState(core, numId).hasCharacters) return true;
      const d = DeckUtils.getDeck(numId);
      if (!d) return false;
      const questType = GameConst?.DECK_TYPE?.QUEST;
      if (questType != null) {
        if (Math.floor(numId / 1000) !== questType) return false;
        if (typeof d.getDeckId === 'function' && d.getDeckId() !== numId) return false;
        if (typeof d.getSummons !== 'function' && typeof d.getCharacters === 'function') {
          return (d.getCharacters() || []).filter(Boolean).length > 0;
        }
        return false;
      }
      if (typeof d.getCharacters === 'function') {
        return (d.getCharacters() || []).filter(Boolean).length > 0;
      }
      if (typeof d.getCharacterList === 'function') {
        return (d.getCharacterList() || []).filter(Boolean).length > 0;
      }
      return typeof d.getDeckId === 'function' ? Number(d.getDeckId()) === numId : false;
    };

    const ensureValid = (id) => {
      if (isDeckValidForBattle(id)) return Number(id);
      const mainId = safeCall(basic, 'getMainDeckId', 0);
      if (isDeckValidForBattle(mainId)) return Number(mainId);
      if ((!DeckUtils || typeof DeckUtils.getDeck !== 'function') && typeof basic?.getMainDeckId !== 'function') {
        return Number(id) || Number(mainId) || 1;
      }
      throw new Error('主力编队不可用或未配置上阵魂友，取消入场');
    };

    let enemyAttr = stageModel && typeof stageModel.getMaxEnemyAttribute === 'function'
      ? Number(stageModel.getMaxEnemyAttribute() || 0)
      : 0;
    if (!enemyAttr && stageModel && Array.isArray(stageModel.enemies) && stageModel.enemies.length > 0) {
      const lastEnemy = stageModel.enemies[stageModel.enemies.length - 1];
      if (lastEnemy && typeof lastEnemy.getAttribute === 'function') {
        enemyAttr = Number(lastEnemy.getAttribute() || 0);
      }
    }
    // In Crave Saga, GameConst.WEAKNESS_ATTRIBUTE[attacker] === target (e.g. Fire -> Wind, Earth -> Water).
    // Invert the map to find the attacker attribute that counters `enemyAttr`.
    let counterAttr = 0;
    const weakMap = GameConst.WEAKNESS_ATTRIBUTE;
    if (enemyAttr > 0 && weakMap && typeof weakMap === 'object') {
      for (const [attacker, target] of Object.entries(weakMap)) {
        if (Number(target) === enemyAttr && Number(attacker) > 0) {
          counterAttr = Number(attacker);
          break;
        }
      }
    }

    if (bossDecks && typeof bossDecks === 'object') {
      const stageIdKey = String(raid?.id || safeCall(stageModel, 'getStageId', '') || stageModel?.stageId || '');
      const scopedKey = raid && raidBindingKey(raid.event, stageIdKey);
      const stageName = String(safeCall(stageModel, 'getName', '') || safeCall(raid?.master, 'getName', '')).toLowerCase();
      const attrKey = enemyAttr ? `attr:${enemyAttr}` : '';
      let mappedDeckId = 0;
      let matchedKey = '';
      if (scopedKey && Number(bossDecks[scopedKey]) > 0) {
        mappedDeckId = Number(bossDecks[scopedKey]);
        matchedKey = scopedKey;
      } else if (stageIdKey && Number(bossDecks[stageIdKey]) > 0) {
        mappedDeckId = Number(bossDecks[stageIdKey]);
        matchedKey = stageIdKey;
      } else if (stageName) {
        for (const [k, v] of Object.entries(bossDecks)) {
          if (!k || /^(?:attr:|raid:|\d+$)/.test(k) || !(Number(v) > 0)) continue;
          if (stageName.includes(String(k).trim().toLowerCase())) {
            mappedDeckId = Number(v);
            matchedKey = k;
            break;
          }
        }
      }
      if (!mappedDeckId && attrKey && Number(bossDecks[attrKey]) > 0) {
        mappedDeckId = Number(bossDecks[attrKey]);
        matchedKey = attrKey;
      }
      if (mappedDeckId > 0) {
        if (!isDeckValidForBattle(mappedDeckId)) throw new Error('首领专属编队不可用，取消入场');
        return { deckId: mappedDeckId, deckAttr: detectDeckMainAttr(core, mappedDeckId), counterAttr, note: `Boss专属队(${matchedKey})` };
      }
    }

    if (deckStrategy === 'fixed') {
      const fixedId = Number(fixedDeckId);
      if (!Number.isSafeInteger(fixedId) || fixedId <= 0 || !isDeckValidForBattle(fixedId)) {
        throw new Error('指定编队不可用或未配置上阵魂友，取消入场');
      }
      return { deckId: fixedId, deckAttr: detectDeckMainAttr(core, fixedId), counterAttr, note: '指定编队' };
    }
    if (deckStrategy === 'last') {
      const chosenId = ensureValid(fallbackId);
      return { deckId: chosenId, deckAttr: detectDeckMainAttr(core, chosenId), counterAttr, note: '上次/主力编队' };
    }

    if (!counterAttr || !DeckUtils || !dao.UserDecks) {
      const chosenId = ensureValid(fallbackId);
      return { deckId: chosenId, deckAttr: detectDeckMainAttr(core, chosenId), counterAttr, note: '主力编队' };
    }

    let bestId = 0;
    let bestMatchCount = 0;
    let bestLevelSum = 0;

    for (const ud of dao.UserDecks) {
      if (typeof ud.getDeckId !== 'function') continue;
      const did = ud.getDeckId();
      if (Math.floor(did / 1000) !== GameConst.DECK_TYPE.QUEST) continue;
      const dm = DeckUtils.getDeck(did);
      if (!dm || typeof dm.getCharacters !== 'function') continue;
      const chars = (dm.getCharacters() || []).filter(Boolean);
      if (chars.length === 0) continue;

      let matchCount = 0;
      let lvSum = 0;
      for (const c of chars) {
        const attr = c.mainMaster && typeof c.mainMaster.getAttribute === 'function' ? c.mainMaster.getAttribute() : 0;
        const lv = c.userData && typeof c.userData.getLevel === 'function' ? c.userData.getLevel() : 1;
        lvSum += lv;
        if (attr === counterAttr) matchCount++;
      }

      if (matchCount >= 3 && (matchCount > bestMatchCount || (matchCount === bestMatchCount && lvSum > bestLevelSum))) {
        bestMatchCount = matchCount;
        bestLevelSum = lvSum;
        bestId = did;
      }
    }

    if (bestId) {
      const dm = DeckUtils.getDeck(bestId);
      const dName = (dm && typeof dm.getDeckName === 'function' && dm.getDeckName()) || `编队${bestId}`;
      return {
        deckId: bestId,
        counterAttr,
        enemyAttr,
        note: `克制${ATTR_NAMES[counterAttr] || ''}队「${dName}」`,
      };
    }

    return {
      deckId: ensureValid(fallbackId),
      counterAttr,
      enemyAttr,
      note: '上次/主力编队',
    };
  }

  function pickBestFriendSummon(friendsList, preferAttr = 0) {
    const FriendUtils = req('FriendUtils');
    const list = Array.isArray(friendsList) ? friendsList : [];
    if (list.length === 0) {
      return { friendUserCd: '', friendSummonCd: '', friendName: '无助战' };
    }
    const targetAttr = Number(preferAttr) >= 1 && Number(preferAttr) <= 6 ? Number(preferAttr) : 0;
    const sorted = FriendUtils && typeof FriendUtils.sortFriendModels === 'function'
      ? FriendUtils.sortFriendModels(list, targetAttr)
      : list;

    const isFriendModel = (fm) =>
      Boolean(
        fm &&
          (fm.isFriend === true ||
            (typeof fm.getIsFriend === 'function' && fm.getIsFriend()) ||
            (typeof fm.isFollow === 'function' && fm.isFollow()))
      );

    const makeResult = (fm, sum) => ({
      friendUserCd: fm.getUserCd(),
      friendSummonCd: sum.getSummonCd(),
      friendName: typeof fm.getUserName === 'function' ? fm.getUserName() : '好友助战',
    });

    if (targetAttr > 0) {
      // Pass 1: actual friends who have a summon matching targetAttr
      for (const fm of sorted) {
        if (!fm || typeof fm.getUserCd !== 'function' || !isFriendModel(fm)) continue;
        const sum = typeof fm.getSummon === 'function' ? fm.getSummon(targetAttr) : null;
        if (sum && typeof sum.getSummonCd === 'function') return makeResult(fm, sum);
      }
      // Pass 2: any candidate who has a summon matching targetAttr
      for (const fm of sorted) {
        if (!fm || typeof fm.getUserCd !== 'function') continue;
        const sum = typeof fm.getSummon === 'function' ? fm.getSummon(targetAttr) : null;
        if (sum && typeof sum.getSummonCd === 'function') return makeResult(fm, sum);
      }
    }

    // Pass 3: fallback to first available summon (prioritizing friends first)
    const orderedFallback = [...sorted.filter(isFriendModel), ...sorted.filter((fm) => !isFriendModel(fm))];
    for (const fm of orderedFallback) {
      if (!fm || typeof fm.getUserCd !== 'function') continue;
      let sum = typeof fm.getSummon === 'function' ? fm.getSummon(targetAttr) : null;
      if (!sum && typeof fm.getSummon === 'function') {
        for (const a of [1, 2, 3, 4, 5, 6, 0]) {
          sum = fm.getSummon(a);
          if (sum) break;
        }
      }
      if (sum && typeof sum.getSummonCd === 'function') return makeResult(fm, sum);
    }
    return { friendUserCd: '', friendSummonCd: '', friendName: '无助战' };
  }

  function getFullAutoBattleParams(extra = {}) {
    const BattleConst = req('BattleConst');
    const speeds = (BattleConst && BattleConst.BattleSpeedValues) || [1, 2, 3];
    return {
      autoPlayStatus: BattleConst && BattleConst.AutoBattleType ? BattleConst.AutoBattleType.ALL : 2,
      autoPlaySpeed: speeds[speeds.length - 1] || 3,
      autoSummonType: BattleConst && BattleConst.AutoSummonType ? BattleConst.AutoSummonType.ALWAYS : 1,
      autoBurstType: BattleConst && BattleConst.AutoBurstType ? BattleConst.AutoBurstType.FULL_BURST : 0,
      ...extra,
    };
  }

  function transitionAfterRaidBattle(core, stageId, isEventRaid) {
    const { sceneMgr, SceneConst } = core;
    const R = SceneConst.ROOT_NAME;
    const W = SceneConst.WINDOW_NO;
    if (!sceneMgr || sceneMgr.isDuringTransition()) return;

    if (isEventRaid) {
      const EventRaidUtils = req('EventRaidUtils');
      const EventMasterUtils = req('EventMasterUtils');
      let eventId = 0;
      try {
        const sm = stageId && EventRaidUtils ? EventRaidUtils.getRaidStageMaster(stageId) : null;
        const em = sm && EventMasterUtils ? EventMasterUtils.getMainMasterByWorldId(sm.getWorldId()) : null;
        if (em) eventId = em.getEventId();
      } catch {}
      if (!eventId) {
        const activeEvs = getActiveRaidEvents(core);
        if (activeEvs.length > 0) eventId = activeEvs[0].getEventId();
      }
      if (eventId) {
        sceneMgr.transition(R.EVENT, W.EVENT.RAID_RESCUE, false, { eventId });
        return;
      }
    }
    if (!isRegularRaidReleased(core)) {
      sceneMgr.transition(R.HOME, W.TOP, false, {});
      return;
    }
    sceneMgr.transition(R.RAID, W.RAID.RAID_RESCUE, false, {});
  }

  // This bridge lives in one game frame. A fresh poll id separates consecutive
  // battles, including consecutive attempts on the very same stage.
  let raidExit = null;
  const staleRaidResults = new WeakSet();
  const retiredBattleSystems = new WeakMap();
  function raidExitFor(id) {
    if (!raidExit || raidExit.id !== id) {
      raidExit = {
        id,
        outcome: null,
        leaving: false,
        resultComp: null,
        leaveAttempts: 0,
        lastLeaveAt: 0,
        pendingLobbyTransition: null,
        dismissed: new WeakMap(),
      };
    }
    return raidExit;
  }

  function hasResumableBattleSession(core) {
    if (!core || !core.dao || !core.dao.BattleSession) return false;
    const session = core.dao.BattleSession;
    return typeof session.canResume === 'function' ? session.canResume() === true : false;
  }

  function getBlockedBattleStateReason(core = getCore()) {
    if (!core?.ready || !core.basic || !getCurrentPlace(core).inGame) return '游戏画面或账号未就绪，已停止后续操作';
    const issue = connectionIssue(core);
    if (issue) return issue.reason;
    if (!raidSessionReleased(core)) {
      return '检测到游戏内存在未结束的战斗会话，请先在游戏内继续或结算后再执行（避免触发数据不一致）';
    }
    const battleRoot = (core.SceneConst && core.SceneConst.ROOT_NAME && core.SceneConst.ROOT_NAME.BATTLE) || 'BATTLE';
    const placeKey = getCurrentPlace(core).key;
    const rootName = core.sceneMgr && core.sceneMgr._currentRootName;
    if (placeKey === battleRoot || placeKey === 'BATTLE' || rootName === battleRoot || rootName === 'BATTLE') {
      return '当前仍处于战斗画面，请等待战斗结算完成后再继续';
    }
    if ((core.sceneMgr && typeof core.sceneMgr.isDuringTransition === 'function' && core.sceneMgr.isDuringTransition()) || isClientLoading()) {
      return '游戏场景仍在切换或加载中，已暂停后续操作以防状态冲突';
    }
    return '';
  }

  function raidSessionReleased(core) {
    if (!core.dao) return false;
    const session = core.dao.BattleSession;
    if (!session) return true;
    return typeof session.canResume === 'function' && session.canResume() === false;
  }

  function isClientLoading() {
    try {
      const LoadingUtils = req('LoadingUtils');
      if (!LoadingUtils) return false;
      if (typeof LoadingUtils.isLoading === 'function' && LoadingUtils.isLoading() === true) return true;
      if (typeof LoadingUtils._loadingCount === 'number' && LoadingUtils._loadingCount > 0) return true;
      if (typeof LoadingUtils.loadingCount === 'number' && LoadingUtils.loadingCount > 0) return true;
    } catch {}
    return false;
  }

  let lastRaidLobbyLandAt = 0;

  async function waitRaidLobbySettled() {
    if (lastRaidLobbyLandAt > 0) {
      const remain = 1500 - (Date.now() - lastRaidLobbyLandAt);
      lastRaidLobbyLandAt = 0;
      if (remain > 0 && !stopRequested) {
        await sleep(remain);
      }
    }
    const deadline = Date.now() + 5000;
    while (!stopRequested && isClientLoading() && Date.now() < deadline) {
      await sleep(250);
    }
  }

  const raidRewardPopup = /AchieveUserListPopup|BattleFirstClearRewardPopup|FirstClearRewardPopup|UserLevelUpPopup|ReleaseNewStoryPopup|ReleaseNewUnitPopup|ReleaseNewAreaPopup|BattleFriendRequestPopup|FriendRequestPopup|RandomReceiveListPopup|ReceiveItemListPopup|ReceiveListPopup/i;
  let questExit = null;
  let questPollSeq = 0;
  const staleQuestResults = new WeakSet();

  function questExitFor(pollId, expectedStageId = null) {
    const key = pollId != null ? String(pollId) : `stage:${expectedStageId ?? 'any'}`;
    if (!questExit || questExit.id !== key) {
      questExit = {
        id: key,
        expectedStageId,
        leaving: false,
        outcome: null,
        resultComp: null,
        dismissed: new WeakMap(),
      };
    }
    return questExit;
  }

  function findActiveQuestResults(core) {
    if (!core.scene) return [];
    return walkSceneComponents(
      core.scene,
      (cname, comp, node) =>
        node.activeInHierarchy !== false &&
        comp.enabled !== false &&
        !staleQuestResults.has(comp) &&
        /(?:BattleEndResult|^BattleResult|^QuestResult)$/i.test(cname) &&
        !/DailyBulkSkip|Item$/i.test(cname)
    );
  }

  function markCurrentSceneResultsStale(core) {
    if (!core || !core.scene) return;
    const existing = walkSceneComponents(
      core.scene,
      (cname, comp) => /(?:BattleEndResult|^BattleResult|^QuestResult)$/i.test(cname) && !/DailyBulkSkip|Item$/i.test(cname)
    );
    for (const item of existing) {
      if (item && item.comp) staleQuestResults.add(item.comp);
    }
  }

  function getActualSceneRootName(core, place) {
    const rawCurrent = core && core.sceneMgr && core.sceneMgr._currentRootName;
    if (rawCurrent) return String(rawCurrent);
    return (place && place.key) || '';
  }

  function hasQuestRewardPopup(core) {
    return !!core.scene && walkSceneComponents(core.scene, (name, comp, node) =>
      node.activeInHierarchy !== false && comp.enabled !== false && raidRewardPopup.test(name)).length > 0;
  }

  // Transition data can describe a future root before the new scene exists.
  function questSceneReady(core, place, requireHome = false) {
    if (!core.ready || !core.scene || !core.sceneMgr || !place.inGame ||
        core.sceneMgr.isDuringTransition() || isClientLoading() || !raidSessionReleased(core) || hasQuestRewardPopup(core)) return false;
    const current = core.sceneMgr._currentRootName;
    if (current === 'BATTLE' || place.key === 'BATTLE') return false;
    if (!requireHome) return true;
    const home = core.SceneConst.ROOT_NAME.HOME || 'HOME';
    return current === home && place.key === home;
  }

  async function pollQuestExit(core, place, options, exit) {
    const waiting = { state: 'settling', phase: '等待结算结果', progress: 1 };
    const actualRoot = getActualSceneRootName(core, place);
    const settlementPopups = core.scene
      ? walkSceneComponents(
          core.scene,
          (cname, comp, node) =>
            node.activeInHierarchy !== false &&
            comp.enabled !== false &&
            raidRewardPopup.test(cname)
        )
      : [];
    const results = findActiveQuestResults(core);

    if (!exit.outcome && !results.length && !settlementPopups.length) {
      return null;
    }

    waiting.progress = exit.outcome ? 3 : results.length ? 2 : 1;
    waiting.phase = exit.outcome ? (exit.returnFailed ? '已读到战果，等待游戏恢复返回画面' : '已读到战果，等待返回关卡页')
      : settlementPopups.length ? '等待奖励弹窗关闭'
      : !raidSessionReleased(core) ? '等待战斗会话结束' : '等待结算数据就绪';
    // Never touch popups, result buttons, or scene transitions while Cocos is mid-transition or loading
    if (stopRequested || !core.sceneMgr || core.sceneMgr.isDuringTransition() || isClientLoading()) {
      return waiting;
    }

    // Handle at most ONE undismissed top-level popup per poll; never overlap closing animation with scene transition
    if (settlementPopups.length > 0) {
      const now = Date.now();
      for (const p of settlementPopups) {
        const comp = p && p.comp;
        if (!comp) continue;
        const rec = exit.dismissed.get(comp);
        if (rec && (rec.count >= 3 || now - rec.lastAt < 4000)) continue;
        const closeFn =
          typeof comp._onTapCloseButton === 'function'
            ? comp._onTapCloseButton
            : typeof comp.close === 'function'
              ? comp.close
              : null;
        if (!closeFn) continue;
        exit.dismissed.set(comp, { count: (rec ? rec.count : 0) + 1, lastAt: now });
        try {
          await withTimeout(Promise.resolve(closeFn.call(comp)), 10000, '关闭结算弹窗');
        } catch {}
        break;
      }
      return waiting;
    }

    // Do not accept a leftover result component when we are already off BATTLE and never observed this battle's outcome
    if (actualRoot !== 'BATTLE' && !exit.outcome) {
      for (const r of results) {
        if (r && r.comp) staleQuestResults.add(r.comp);
      }
      return waiting;
    }

    // Wait until battle session is released before acting on result or confirming completion
    if (!raidSessionReleased(core)) {
      return waiting;
    }

    const resEntry = results[0] || null;
    const resComp = resEntry && resEntry.comp;
    if (resComp && !exit.outcome) {
      const expectedId = options.expectedStageId != null ? options.expectedStageId : exit.expectedStageId;
      const resultId = resComp._stageId ?? resComp.stageId ?? safeCall(resComp._stageModel, 'getStageId', null);
      if (options.verifyRepeatStage && expectedId != null && resultId == null) {
        return { state: 'unconfirmed_result', reason: '活动结算缺少关卡编号，已停止连战，请核对战果' };
      }
      if (expectedId != null && resultId != null && String(expectedId) !== String(resultId)) {
        return {
          state: 'desync_title',
          reason: `结算关卡(${resultId})与本场(${expectedId})不一致，已停止自动操作`,
          stageId: resultId,
        };
      }
      const bStatus = resComp._battleStatus;
      const codes = req('BattleEndResultConst')?.BATTLE_STATUS;
      if (bStatus === undefined || bStatus === null) {
        return {
          state: 'unconfirmed_result',
          reason: '战斗结算胜负状态缺失，未计入通关',
          stageId: resultId ?? expectedId ?? null,
        };
      }
      const winCode = codes && codes.WIN != null ? codes.WIN : 1;
      const loseCodes = codes
        ? [codes.LOSE, codes.LOSS, codes.DEFEAT, codes.TIME_OUT, codes.TIMEOUT].filter((v) => v != null)
        : [2];
      const state =
        bStatus === winCode
          ? 'win'
          : loseCodes.includes(bStatus)
            ? 'lose'
            : null;
      if (!state) {
        return waiting;
      }
      exit.outcome = { state, stageId: resultId ?? expectedId ?? null };
      exit.resultComp = resComp;
    }

    if (!exit.outcome) {
      return waiting;
    }

    // If we have already left BATTLE, verify scene settled, loading finished, session released, and result cleared
    if (actualRoot !== 'BATTLE') {
      if (results.length > 0 || !questSceneReady(core, place, options.exitRoot === 'HOME')) {
        return waiting;
      }
      const outcome = exit.outcome;
      if (exit.resultComp) staleQuestResults.add(exit.resultComp);
      questExit = null;
      refreshGlobalHeader();
      return outcome;
    }

    // Still on BATTLE: trigger AT MOST ONE exit transition per battle; never stack transition + next button
    if (exit.leaving) {
      return waiting;
    }
    exit.leaving = true;
    waiting.progress = 3;
    waiting.phase = '已读到战果，等待返回关卡页';

    const { sceneMgr, SceneConst } = core;
    const ButtonUtils = req('ButtonUtils');
    if (ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
      try { ButtonUtils.enableAllButtons(); } catch {}
    }
    const LoadingUtils = req('LoadingUtils');
    if (LoadingUtils && typeof LoadingUtils.forceActiveLoading === 'function' && core.GameConst?.LOADING_TYPE) {
      try { LoadingUtils.forceActiveLoading(core.GameConst.LOADING_TYPE.SIMPLE, false); } catch {}
    }

    let exitRootKey =
      options.exitRoot && SceneConst && SceneConst.ROOT_NAME && SceneConst.ROOT_NAME[options.exitRoot]
        ? SceneConst.ROOT_NAME[options.exitRoot]
        : SceneConst.ROOT_NAME.HOME || SceneConst.ROOT_NAME.QUEST_TOP;
    const eventRoot = (SceneConst && SceneConst.ROOT_NAME && SceneConst.ROOT_NAME.EVENT) || 'EVENT';
    const exitEventId = Number(options.eventId ?? options.pushEventId ?? 0);
    let transitionParam;
    if (exitRootKey === eventRoot || exitRootKey === 'EVENT') {
      if (exitEventId > 0) {
        transitionParam = { eventId: exitEventId };
      } else {
        exitRootKey = (SceneConst && SceneConst.ROOT_NAME && (SceneConst.ROOT_NAME.HOME || SceneConst.ROOT_NAME.QUEST_TOP)) || 'HOME';
      }
    }
    // Dispatch once. The host's settlement deadline also covers the return transition.
    // A native transition may have already started before throwing: never fall back to a second one.
    const resultComp = exit.resultComp;
    try {
      const pending = typeof resultComp?._transitionRoot === 'function'
        ? resultComp._transitionRoot(exitRootKey, SceneConst.WINDOW_NO.TOP, false, transitionParam)
        : sceneMgr.transition(exitRootKey, SceneConst.WINDOW_NO.TOP, false, transitionParam);
      pending?.catch?.(() => { exit.returnFailed = true; });
    } catch {
      exit.returnFailed = true;
    }
    const liveCore = getCore();
    const afterPlace = getCurrentPlace(liveCore);
    const afterIssue = connectionIssue(liveCore, true);
    if (afterPlace.key === 'TITLE' || afterIssue) {
      questExit = null;
      return {
        state: 'fatal_title',
        reason: (afterIssue && afterIssue.reason) || '结算退出时游戏返回标题画面，未计入通关',
      };
    }
    const homeKey = (SceneConst && SceneConst.ROOT_NAME && SceneConst.ROOT_NAME.HOME) || 'HOME';
    if (!questSceneReady(liveCore, afterPlace, exitRootKey === homeKey) ||
        findActiveQuestResults(liveCore).length > 0) {
      return waiting;
    }

    const outcome = exit.outcome;
    if (exit.resultComp) staleQuestResults.add(exit.resultComp);
    questExit = null;
    refreshGlobalHeader();
    return outcome;
  }

  async function pollRaidExit(core, place, options, exit) {
    const waiting = { state: 'settling' };
    const battleRoot = (core.SceneConst && core.SceneConst.ROOT_NAME && core.SceneConst.ROOT_NAME.BATTLE) || 'BATTLE';
    const actualRoot = getActualSceneRootName(core, place);
    const components = countOpenPopups(core).filter(({node,comp}) =>
      node.activeInHierarchy !== false && comp.enabled !== false && comp.isValid !== false);
    const results = components.filter(({name, comp}) =>
      /BattleEndResult$/i.test(name) && !/DailyBulkSkip/i.test(name) && !staleRaidResults.has(comp));
    const rewards = components.filter(({name}) => raidRewardPopup.test(name));
    if (!exit.outcome && !results.length && !rewards.length) return null;
    if (stopRequested || !core.sceneMgr || core.sceneMgr.isDuringTransition() || isClientLoading()) return waiting;
    if (actualRoot !== battleRoot && actualRoot !== 'BATTLE' && !exit.outcome) {
      for (const r of results) {
        if (r && r.comp) staleRaidResults.add(r.comp);
      }
      return waiting;
    }
    if (results.length > 1) return waiting;
    if (results.length && !/(?:RaidBattleEndResult|^BattleEndResult)$/i.test(results[0].name)) return waiting;
    const result = results[0]?.comp;
    if (result && !exit.leaving) {
      if (options.expectedStageId != null && result._stageId != null &&
          String(options.expectedStageId) !== String(result._stageId)) {
        throw new Error('RAID 结算关卡与本场不一致，请核实战斗记录');
      }
      const status = result._battleStatus;
      const rawBer = req('BattleEndResultConst');
      const codes = rawBer && (rawBer.BATTLE_STATUS || rawBer.default?.BATTLE_STATUS || (rawBer.WIN != null || rawBer.LOSE != null ? rawBer : null));
      if (status != null && codes) {
        const winCode = codes.WIN != null ? codes.WIN : 1;
        const loseCodes = [codes.LOSE, codes.LOSS, codes.DEFEAT, codes.TIME_OUT, codes.TIMEOUT].filter((v) => v != null);
        const effectiveLose = loseCodes.length ? loseCodes : [2];
        const state = status === winCode ? 'win' : effectiveLose.includes(status) ? 'lose' : null;
        if (state) {
          if (exit.outcome && exit.outcome.state !== state) throw new Error('RAID 战果发生变化，请核实结算');
          exit.outcome = { state, stageId: result._stageId ?? options.expectedStageId };
          exit.resultComp = result;
        }
      }
    }

    // Closing a reward may synchronously destroy the result component or open
    // another dialog. Never act on a previously captured node after closing it.
    if (rewards.length) {
      const now = Date.now();
      for (const {comp} of rewards) {
        const close = comp._onTapCloseButton || comp.close;
        if (typeof close !== 'function') continue;
        const rec = exit.dismissed.get(comp);
        if (rec && (rec.count >= 3 || now - rec.lastAt < 4000)) continue;
        exit.dismissed.set(comp, { count: (rec ? rec.count : 0) + 1, lastAt: now });
        await withTimeout(Promise.resolve(close.call(comp)), 10000, '关闭 RAID 奖励提示');
        break;
      }
      return waiting;
    }
    if (!exit.outcome) return waiting;

    if (place.key !== battleRoot && place.key !== 'BATTLE' && actualRoot !== battleRoot && actualRoot !== 'BATTLE') {
      const roots = core.SceneConst.ROOT_NAME;
      const homeRoot = roots.HOME || 'HOME';
      const lobbyPlace =
        place.key === roots.RAID ||
        (options.isEventRaid && place.key === roots.EVENT) ||
        (place.key === homeRoot && !result && raidSessionReleased(core));
      const lobbyRoot =
        actualRoot === roots.RAID ||
        (options.isEventRaid && actualRoot === roots.EVENT) ||
        (actualRoot === homeRoot && !result && raidSessionReleased(core));
      if (!lobbyPlace || !lobbyRoot || !raidSessionReleased(core) || result || isClientLoading()) return waiting;
      const outcome = exit.outcome;
      if (exit.resultComp) staleRaidResults.add(exit.resultComp);
      for (const r of results) {
        if (r && r.comp) staleRaidResults.add(r.comp);
      }
      raidExit = null;
      lastRaidLobbyLandAt = Date.now();
      refreshGlobalHeader();
      return outcome;
    }

    const ButtonUtils = req('ButtonUtils');
    if (exit.pendingLobbyTransition && !exit.leaving) {
      const pending = exit.pendingLobbyTransition;
      exit.pendingLobbyTransition = null;
      exit.leaving = true;
      exit.leaveAttempts = (exit.leaveAttempts || 0) + 1;
      exit.lastLeaveAt = Date.now();
      if (ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
        try { ButtonUtils.enableAllButtons(); } catch {}
      }
      transitionAfterRaidBattle(core, pending.stageId, pending.isEvent);
      return waiting;
    }

    if (exit.leaving) {
      if (
        (place.key === battleRoot || place.key === 'BATTLE' || actualRoot === battleRoot || actualRoot === 'BATTLE') &&
        !core.sceneMgr.isDuringTransition() &&
        !isClientLoading() &&
        Date.now() - (exit.lastLeaveAt || 0) >= 4000 &&
        (exit.leaveAttempts || 0) < 3
      ) {
        exit.leaving = false;
      } else {
        return waiting;
      }
    }
    if (!result) return waiting;
    // Use one game-owned exit action. Never invoke the callback, press a
    // button and force a scene transition together.
    const action = ['_onTapRaidButton','_onTapNextButton','_onTapNextButton1','_finishCallback']
      .find(key => typeof result[key] === 'function');
    if (action) {
      if (ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
        try { ButtonUtils.enableAllButtons(); } catch {}
      }
      exit.leaving = true;
      exit.leaveAttempts = (exit.leaveAttempts || 0) + 1;
      exit.lastLeaveAt = Date.now();
      await withTimeout(Promise.resolve(result[action]()), 15000, '退出 RAID 结算');
    } else if (raidSessionReleased(core)) {
      if (ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
        try { ButtonUtils.enableAllButtons(); } catch {}
      }
      exit.leaving = true;
      exit.leaveAttempts = (exit.leaveAttempts || 0) + 1;
      exit.lastLeaveAt = Date.now();
      transitionAfterRaidBattle(core, exit.outcome.stageId, options.isEventRaid);
    }
    return waiting;
  }

  async function suspendRaidOnce(exit, battleType, stageModel, isEvent, outcome) {
    const epoch = stopEpoch;
    if (stopRequested || exit.leaving) return { state: 'settling' };
    const live = getCore();
    assertRaidPage(live);
    const hasActiveBattleEndResult = (c) =>
      countOpenPopups(c).some(
        (x) =>
          x &&
          /BattleEndResult$/i.test(x.name) &&
          !/DailyBulkSkip/i.test(x.name) &&
          x.node?.activeInHierarchy !== false &&
          x.comp?.enabled !== false &&
          x.comp?.isValid !== false
      );
    const battleRoot = (live.SceneConst && live.SceneConst.ROOT_NAME && live.SceneConst.ROOT_NAME.BATTLE) || 'BATTLE';
    if (live.sceneMgr?.isDuringTransition?.() || (getCurrentPlace(live).key !== battleRoot && getCurrentPlace(live).key !== 'BATTLE') ||
        raidSessionReleased(live) || isClientLoading() || hasActiveBattleEndResult(live)) {
      return {state:'settling'};
    }
    const service = req('BattleServiceLogic');
    if (typeof service?.suspendRaidBattle !== 'function') throw new Error('无法确认 RAID 切后台功能');
    exit.leaving = true;
    exit.leaveAttempts = (exit.leaveAttempts || 0) + 1;
    exit.lastLeaveAt = Date.now();
    let response;
    try {
      response = await withTimeout(submitNative(resolve => service.suspendRaidBattle(battleType, resolve), 'battle'), 15000, 'RAID 切后台');
    } catch (err) {
      exit.leaving = false;
      throw err;
    }
    if (response === false || isExplicitServiceRejection(response) || (response && response.errStatus != null && Number(response.errStatus) !== 0)) {
      exit.leaving = false;
      throw new Error('RAID 切后台未成功');
    }
    if (stopRequested || epoch !== stopEpoch) {
      exit.leaving = false;
      return { state: 'settling' };
    }
    const current = getCore();
    assertRaidPage(current);
    // If the boss died while suspending and BattleEndResult appeared, let pollRaidExit handle it cleanly.
    if (hasActiveBattleEndResult(current)) {
      exit.leaving = false;
      return { state: 'settling' };
    }
    exit.outcome = outcome;
    const curBattleRoot = (current.SceneConst && current.SceneConst.ROOT_NAME && current.SceneConst.ROOT_NAME.BATTLE) || 'BATTLE';
    const curPlaceKey = getCurrentPlace(current).key;
    if (curPlaceKey === curBattleRoot || curPlaceKey === 'BATTLE') {
      if (!current.sceneMgr.isDuringTransition()) {
        transitionAfterRaidBattle(current, stageModel.stageId, isEvent);
      } else {
        exit.leaving = false;
        exit.pendingLobbyTransition = { stageId: stageModel.stageId, isEvent };
      }
    }
    return { state: 'settling' };
  }

  const battleDiagState = { scope: null, webglLost: false, hooked: false };
  function beginBattleDiag(key) {
    ensureBattleDiagHooks();
    battleDiagState.scope = { key, startedAt: Date.now(), lastErr: '', site: '', lastErrAt: 0 };
    return battleDiagState.scope;
  }

  function recordDiagError(prefix, err, scope = battleDiagState.scope) {
    if (!scope || scope !== battleDiagState.scope) return;
    try {
      // Never copy arbitrary page messages, URLs, query strings or native payloads into logs.
      const msg = String(err?.message || err || '');
      const property = msg.match(/Cannot read properties of (null|undefined) \(reading ['"]([a-zA-Z_$][\w$]{0,31})['"]\)/);
      const label = property ? property[0] : /^(?:TypeError|Error|ReferenceError|RangeError|SyntaxError)$/.test(err?.name)
        ? err.name : 'client_error';
      const sites = String(err?.stack || '').split('\n').slice(1, 6)
        .map(line => line.match(/:(\d{1,8}:\d{1,8})\)?\s*$/)?.[1]).filter(Boolean);
      scope.lastErr = prefix + ':' + label;
      scope.site = sites.slice(0, 3).join('>');
      scope.lastErrAt = Date.now();
    } catch {}
  }
  function ensureBattleDiagHooks() {
    if (battleDiagState.hooked) return;
    battleDiagState.hooked = true;
    try {
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('error', (ev) => recordDiagError('err', ev && (ev.error || ev.message)));
        window.addEventListener('unhandledrejection', (ev) => recordDiagError('rej', ev && ev.reason));
      }
      const canvas = typeof document !== 'undefined' && document.querySelector && document.querySelector('canvas');
      if (canvas && typeof canvas.addEventListener === 'function') {
        canvas.addEventListener('webglcontextlost', () => { battleDiagState.webglLost = true; });
        canvas.addEventListener('webglcontextrestored', () => { battleDiagState.webglLost = false; });
      }
    } catch {}
  }
  function collectBattleStallDiag(core, place, state, hasLoader, hasSys) {
    const scope = battleDiagState.scope;
    return {
      state,
      scene: (core && core.sceneName) || '',
      place: (place && place.key) || '',
      root: (core && core.sceneMgr && core.sceneMgr._currentRootName) || '',
      inTrans: Boolean(core && core.sceneMgr && core.sceneMgr.isDuringTransition && core.sceneMgr.isDuringTransition()),
      clientLoading: isClientLoading(),
      loader: hasLoader ? 1 : 0,
      bSys: hasSys ? 1 : 0,
      session: hasResumableBattleSession(core) ? 1 : 0,
      webglLost: battleDiagState.webglLost ? 1 : 0,
      lastErr: scope?.lastErr || '',
      site: scope?.site || '',
      errMs: scope?.lastErr ? scope.lastErrAt - scope.startedAt : null,
    };
  }

  function startQuestBattle(service, args) {
    // Preserve callback boundaries. A single array is not a successful multi-argument callback.
    return submitNative(resolve => service.startBattle(...args, (...values) => {
      if (values.length === 1) return resolve(values[0]);
      if (values[0] === 0 && (values.length === 2 ||
          (values.length === 4 && Array.isArray(values[2]) && Array.isArray(values[3])))) {
        return resolve(values[1]);
      }
      resolve(null);
    }));
  }

  function questBattleReplyProblem(model, stageId, types) {
    if (!model || typeof model !== 'object' || Array.isArray(model)) return '回执格式异常';
    if (!isServiceReplyOk(model) || (model.errStatus != null && Number(model.errStatus) !== 0)) return '服务返回错误';
    const ids = [model.stageId, safeCall(model, 'getStageId', null)].filter(id => id != null);
    if (!ids.length || ids.some(id => String(id) !== String(stageId))) return '关卡编号缺失或不一致';
    const type = model.battleType ?? safeCall(model, 'getBattleType', null);
    if (type != null && (type === types.RAID || type === types.EVENT_RAID)) return '战斗类型不符';
    if ('user' in model && model.user === null) return '回执的 user 为空';
    return '';
  }

  // A child may still be inactive while the client is constructing the battle.
  // Only use a singleton attached to this scene and matching this exact quest.
  function questLoaderProbe(core, expectedStageId) {
    const found = walkSceneComponents(core.scene, name => name === 'BattleLoader');
    const active = found.find(({node,comp}) => node.activeInHierarchy !== false && comp.enabled !== false && comp.isValid !== false);
    if (active) return { loader: active.comp, pending: true };
    if (found.length) return { loader: null, pending: true };
    const module = req('BattleLoader');
    if (!module?.getInstance) return { loader: null, pending: false };
    try {
      const instance = module.getInstance();
      if (!instance || instance.isValid === false || instance.node?.isValid === false) return { loader: null, pending: false };
      const pending = { loader: null, pending: true };
      if (instance.enabled === false || !instance.node || expectedStageId == null) return pending;
      let node = instance.node;
      while (node && node !== core.scene) {
        if (node.active === false || node.activeInHierarchy === false) return pending;
        node = node.parent;
      }
      if (!node) return pending;
      const model = instance.getStageModel?.();
      if (questBattleReplyProblem(model, expectedStageId, core.GameConst.BATTLE_TYPE)) return pending;
      return { loader: instance, pending: true };
    } catch { return { loader: null, pending: true }; }
  }

  function transitionQuestScene(core, params, force, scope) {
    const { SceneConst, sceneMgr } = core;
    const pending = sceneMgr.transition(SceneConst.ROOT_NAME.BATTLE, SceneConst.WINDOW_NO.TOP,
      false, getFullAutoBattleParams(params), undefined, force);
    if (pending && typeof pending.catch === 'function') {
      pending.catch(err => recordDiagError('trans', err, scope));
    }
  }

  // Recreate only the client scene. No service call, AP use, network retry or result acknowledgement.
  function tryRebuildQuestScene(core, options, exit, diag) {
    const launch = exit?.launch;
    if (!launch || launch.retried || exit.fighting || exit.outcome || exit.leaving || exit.id !== options.questPollId ||
        String(exit.expectedStageId) !== String(options.expectedStageId)) return false;
    const now = Date.now();
    const session = core.dao?.BattleSession;
    if (stopRequested || stopEpoch !== launch.epoch || !launch.fp || launch.fp !== computeAccountFingerprint(core.basic) ||
        launch.dao !== core.dao || launch.manager !== core.sceneMgr || !session || session !== launch.session ||
        !diag.session || diag.webglLost || now - launch.scope.startedAt > 120000 ||
        questBattleReplyProblem(launch.params.stageModel, exit.expectedStageId, core.GameConst.BATTLE_TYPE)) {
      exit.launch = null;
      return false;
    }
    const stage = session.stageId ?? safeCall(session, 'getStageId', null);
    const type = session.battleType ?? safeCall(session, 'getBattleType', null);
    if (String(stage) !== String(exit.expectedStageId) || type == null || type !== launch.type ||
        type === core.GameConst.BATTLE_TYPE.RAID || type === core.GameConst.BATTLE_TYPE.EVENT_RAID) {
      exit.launch = null;
      return false;
    }
    if (operation || pendingWrite || diag.inTrans || diag.clientLoading || diag.root !== 'BATTLE' ||
        countOpenPopups(core).some(({node,comp}) => node.activeInHierarchy !== false && comp.enabled !== false)) {
      launch.missingSince = null;
      return false;
    }
    launch.missingSince ??= now;
    if (now - launch.missingSince < 30000) return false;
    // Active-only scene traversal cannot rule out a partially constructed inactive loader.
    if (core.scene.getComponentsInChildren?.('BattleLoader')?.length) return false;
    launch.retried = true;
    try {
      transitionQuestScene(core, launch.params, true, launch.scope);
    } catch (err) {
      recordDiagError('rebuild', err, launch.scope);
      throw new Error('原战斗画面恢复失败，请刷新后继续或结算原战斗，勿重复出击');
    }
    return true;
  }

  async function pollActiveBattle(options = {}) {
    const diagKey = options.questPollId ?? (options.exitRoot === 'RAID' ? 'raid:' + options.raidPollId : 'other:' + options.expectedStageId);
    if (options.questPollId != null && (!questExit || questExit.id !== String(options.questPollId) ||
        String(questExit.expectedStageId) !== String(options.expectedStageId))) {
      return { state: 'desync_title', reason: '原战斗监控已失效，已停止操作' };
    }
    if (battleDiagState.scope?.key !== diagKey) beginBattleDiag(diagKey);
    const core = getCore();
    const place = getCurrentPlace(core);
    if (!core.ready || !core.scene || place.key === 'BOOT') {
      if (options.questPollId != null && questExit?.launch) questExit.launch.missingSince = null;
      const leavingQuest = options.exitRoot !== 'RAID' && questExit?.leaving &&
        options.questPollId != null && String(options.questPollId) === questExit.id;
      const st = leavingQuest ? 'settling' : 'loading';
      return { state: st, diag: collectBattleStallDiag(core, place, st, false, false),
        ...(leavingQuest ? { progress: 3, phase: '已读到战果，等待返回画面加载' } : {}) };
    }
    if (options.questPollId != null && (stopRequested || questExit.epoch !== stopEpoch ||
        (questExit.fp && questExit.fp !== computeAccountFingerprint(core.basic)))) {
      questExit.launch = null;
      return { state: 'desync_title', reason: '战斗期间任务已停止或原账号无法核实' };
    }
    if (options.exitRoot === 'RAID' && options.room && hasResumableBattleSession(core)) {
      const currentRoom = roomKey(core.dao.BattleSession.getRaidCd?.());
      if (currentRoom && currentRoom !== options.room) throw new Error('RAID 战斗房间已变化，停止监控');
    }
    // Before a quest has actually started, a retry prompt may replay the entry request.
    const issue = connectionIssue(core, options.questPollId == null || !!questExit?.fighting);
    if (issue) return {
      state: issue.status === 'disconnected' ? 'disconnected' : 'desync_title',
      recoverable: issue.status === 'title', reason: issue.reason,
    };
    const netRetry = tryHandleBattleNetworkRetryPopup(core, options.questPollId ?? options.raidPollId ?? options.expectedStageId ?? options.exitRoot);
    if (netRetry) {
      return netRetry;
    }
    const BattleConst = req('BattleConst');
    const BattleMenuAction = req('BattleMenuAction');
    const BattleServiceLogic = req('BattleServiceLogic');

    const raid = options.exitRoot === 'RAID' ? raidExitFor(options.raidPollId) : null;
    if (raid) {
      const outcome = await pollRaidExit(core, place, options, raid);
      if (outcome) return outcome;
    } else {
      const qExit = questExitFor(options.questPollId, options.expectedStageId ?? null);
      const outcome = await pollQuestExit(core, place, options, qExit);
      if (outcome) {
        qExit.launch = null;
        return outcome;
      }
      if (qExit.launch && place.key !== 'BATTLE') qExit.launch.missingSince = null;
    }

    if (place.key !== 'BATTLE') {
      if (!raidSessionReleased(core)) {
        return { state: 'transitioning', diag: collectBattleStallDiag(core, place, 'transitioning', false, false) };
      }
      return { state: 'not_in_battle', place: place.key };
    }

    const quest = options.exitRoot !== 'RAID' && options.questPollId != null ? questExit : null;
    const probe = quest ? questLoaderProbe(core, options.expectedStageId) : null;
    const loader = probe
      ? probe.loader
      : walkSceneComponents(
          core.scene,
          (name, comp, node) =>
            name === 'BattleLoader' && node.activeInHierarchy !== false && comp.enabled !== false && comp.isValid !== false
        )[0]?.comp;
    if (quest && probe.pending) quest.launch = null;
    // Some loaders become visible before their system or stage is readable.
    let bSys, fsm, stageModel, fsmState;
    try {
      bSys = loader?.getBattleSystem?.();
      fsm = bSys?.getBattleFsm?.();
      if (typeof fsm?.getCurrentState === 'function') {
        fsmState = fsm.getCurrentState();
        stageModel = loader.getStageModel?.();
      }
    } catch (err) {
      recordDiagError('loader', err);
      return { state: 'loading_battle', diag: collectBattleStallDiag(core, place, 'loading_battle', !!loader, !!bSys) };
    }
    if (typeof fsm?.getCurrentState !== 'function' || (quest && (fsmState == null || !stageModel))) {
      const diag = collectBattleStallDiag(core, place, 'loading_battle', Boolean(loader), Boolean(bSys));
      const sceneRetried = !!quest && tryRebuildQuestScene(core, options, quest, diag);
      if (quest?.launch?.retried) diag.rebuilt = 1;
      return { state: 'loading_battle', diag, sceneRetried };
    }
    const battleType = stageModel?.battleType ?? safeCall(stageModel, 'getBattleType', 0);
    if (quest) {
      const currentId = stageModel.stageId ?? safeCall(stageModel, 'getStageId', null);
      if ((currentId != null && String(currentId) !== String(options.expectedStageId)) ||
          battleType === core.GameConst.BATTLE_TYPE.RAID || battleType === core.GameConst.BATTLE_TYPE.EVENT_RAID) {
        return { state: 'desync_title', reason: '当前战斗与出击关卡不一致，已停止操作' };
      }
      quest.fighting = true;
    }
    const isEventRaidBattle = battleType === core.GameConst.BATTLE_TYPE.EVENT_RAID;
    const isRaid = battleType === core.GameConst.BATTLE_TYPE.RAID || isEventRaidBattle;

    const loseStateKey = BattleConst?.BattleFsm?.State?.lose ?? 'lose';
    if (fsmState !== loseStateKey && !(raid && raid.leaving)) {
      try {
        const BattleViewManager = req('BattleViewManager');
        const fullAuto = getFullAutoBattleParams();
        if (bSys.autoBattleStatus && bSys.autoBattleStatus.autoBattleType !== fullAuto.autoPlayStatus) {
          bSys.battleSystemEvents.autoBattleRequestEvent.rise(bSys, {
            autoBattleType: fullAuto.autoPlayStatus,
            autoSummonType: fullAuto.autoSummonType,
            autoBurstType: fullAuto.autoBurstType,
          });
        }
        if (BattleViewManager && BattleViewManager.events && BattleViewManager.events.battleSpeedEvent) {
          BattleViewManager.events.battleSpeedEvent.rise(undefined, fullAuto.autoPlaySpeed);
        }
      } catch {}
    }
    const continuePopups = raid ? [] : walkSceneComponents(core.scene, (cname, comp, node) =>
      /ContinueConfirmPopup/i.test(cname) && comp.enabled !== false && node.activeInHierarchy !== false);

    if (raid && !stageModel) return { state: 'loading_battle' };
    if (raid && (!isRaid || (typeof options.isEventRaid === 'boolean' && options.isEventRaid !== isEventRaidBattle))) {
      throw new Error('当前战斗类型与 RAID 不符');
    }
    if (raid && options.room && stageModel.raidCd && roomKey(stageModel.raidCd) !== options.room) {
      throw new Error('RAID 房间与目标不符');
    }
    if (raid && options.expectedStageId != null && stageModel?.stageId != null &&
        String(options.expectedStageId) !== String(stageModel.stageId)) {
      throw new Error('RAID 战斗关卡与目标不符');
    }
    if (fsmState === loseStateKey || (!raid && continuePopups.length > 0)) {
      if (raid) {
        // Wait for any in-flight turn-end sync / wipe animation to settle before sending rescue or suspending.
        if (isClientLoading()) return { state: 'settling' };
        if (
          raidSessionReleased(core) ||
          countOpenPopups(core).some(
            (x) =>
              x &&
              /BattleEndResult$/i.test(x.name) &&
              !/DailyBulkSkip/i.test(x.name) &&
              x.node?.activeInHierarchy !== false &&
              x.comp?.enabled !== false &&
              x.comp?.isValid !== false
          )
        ) {
          return { state: 'settling' };
        }
        const turnFsm = bSys.getTurnActionFsm && bSys.getTurnActionFsm();
        const tState = turnFsm && typeof turnFsm.getCurrentState === 'function' ? String(turnFsm.getCurrentState() || '') : '';
        const hasContinuePopup = walkSceneComponents(core.scene, (cname, c, n) =>
          /ContinueConfirmPopup/i.test(cname) && c.enabled !== false && n.activeInHierarchy !== false).length > 0;
        if (tState && !/^(commandSelect|idle|wait|end|lose|none|ready)$/i.test(tState) && !hasContinuePopup) {
          return { state: 'settling' };
        }
        let sentRescueNow = false;
        if (options.raidAutoRescue !== false && typeof BattleMenuAction?.sendRescue === 'function' && !raid.rescueSent) {
          raid.rescueSent = true;
          const scope = options.raidRescueScope || 'all';
          const DateTimeUtils = req('DateTimeUtils');
          const nowDate = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
            ? DateTimeUtils.getCurrentDate()
            : null;
          const saveData = bSys.battleLoader && typeof bSys.battleLoader.getSaveData === 'function'
            ? bSys.battleLoader.getSaveData()
            : null;
          const isReadyDate = (coolDate) => {
            if (!coolDate) return true;
            if (!nowDate) return false;
            return coolDate <= nowDate;
          };
          const joinedGuild = Boolean(
            core.basic && typeof core.basic.getIsJoinedGuild === 'function'
              ? core.basic.getIsJoinedGuild()
              : true
          );
          const canAll = scope === 'all' && isReadyDate(saveData && saveData.enableSendRescueToAllDate);
          const canFriend = (scope === 'all' || scope === 'friend') && isReadyDate(saveData && saveData.enableSendRescueToFriendDate);
          const canGuild = (scope === 'all' || scope === 'guild') && joinedGuild && isReadyDate(saveData && saveData.enableSendRescueToGuildDate);
          if (!raidSessionReleased(core) && (canAll || canFriend || canGuild)) {
            const rescueRes = await withTimeout(
              submitNative(resolve => BattleMenuAction.sendRescue(bSys, canAll, canFriend, canGuild, resolve), 'battle'),
              12000,
              'RAID 全灭求援'
            );
            assertRaidPage();
            if (isExplicitServiceRejection(rescueRes) || (rescueRes && rescueRes.errStatus != null && Number(rescueRes.errStatus) !== 0)) {
              raid.rescueSent = false;
            }
            sentRescueNow = true;
          }
        }
        if (sentRescueNow) {
          if (stopRequested) return { state: 'settling' };
          await sleep(300);
          if (stopRequested) return { state: 'settling' };
        }
        const postRescueCore = getCore();
        if (
          raidSessionReleased(postRescueCore) ||
          countOpenPopups(postRescueCore).some(
            (x) =>
              x &&
              /BattleEndResult$/i.test(x.name) &&
              !/DailyBulkSkip/i.test(x.name) &&
              x.node?.activeInHierarchy !== false &&
              x.comp?.enabled !== false &&
              x.comp?.isValid !== false
          )
        ) {
          return { state: 'settling' };
        }
        return suspendRaidOnce(raid, battleType, stageModel, isEventRaidBattle,
          { state: 'suspended_wipe', turn: bSys.totalTurnCount || 1 });
      }

      const questTurnFsm = bSys.getTurnActionFsm && bSys.getTurnActionFsm();
      const questTurnState = questTurnFsm && typeof questTurnFsm.getCurrentState === 'function'
        ? String(questTurnFsm.getCurrentState() || '')
        : '';
      const questTurnSettled =
        !questTurnState ||
        /^(commandSelect|idle|wait|end|lose|none|ready)$/i.test(questTurnState) ||
        continuePopups.length > 0;
      const retireRec = retiredBattleSystems.get(bSys) || { done: false, attempts: 0, lastAt: 0 };
      const nowMs = Date.now();
      if (
        BattleMenuAction &&
        typeof BattleMenuAction.retire === 'function' &&
        !retireRec.done &&
        retireRec.attempts < 3 &&
        (!retireRec.lastAt || nowMs - retireRec.lastAt >= 3000) &&
        !isClientLoading() &&
        !core.sceneMgr?.isDuringTransition?.() &&
        !pendingWrite &&
        questTurnSettled &&
        !raidSessionReleased(core)
      ) {
        retireRec.attempts += 1;
        retireRec.lastAt = nowMs;
        try {
          BattleMenuAction.retire(bSys);
          retireRec.done = true;
        } catch {}
        retiredBattleSystems.set(bSys, retireRec);
      }
      return { state: 'losing', turn: bSys.totalTurnCount || 1 };
    }

    const switchTurn = Number(options.raidSwitchTurn) || 0;
    if (raid && isRaid && switchTurn > 0 && (bSys.totalTurnCount || 1) > switchTurn && BattleServiceLogic) {
      const turnFsm = bSys.getTurnActionFsm && bSys.getTurnActionFsm();
      const tState = turnFsm && turnFsm.getCurrentState();
      const score = bSys.getScore && bSys.getScore();
      if (tState === 'commandSelect' && score && score.totalDamage > 0) {
        return suspendRaidOnce(raid, battleType, stageModel, isEventRaidBattle, {
          state: 'suspended_turn', turn: bSys.totalTurnCount, damage: score.totalDamage,
        });
      }
    }

    const winStateKey = BattleConst?.BattleFsm?.State?.win ?? 'win';
    if (!raid && (fsmState === winStateKey || /^(?:win|victory|result|end|finish)$/i.test(String(fsmState || '')))) {
      // Only pollQuestExit can confirm a result. Never click an unrelated OK/Next button.
      return { state: 'settling', fsmState, progress: 0, phase: '战斗结束，等待结算画面' };
    }

    let bossHpPct = null;
    try {
      const enemies = bSys.getCurrentWaveAliveEnemyUnits ? bSys.getCurrentWaveAliveEnemyUnits() : [];
      if (enemies.length > 0 && enemies[0].unitModel) {
        const cur = enemies[0].unitModel.currentHp;
        const max = enemies[0].unitModel.maxHp;
        if (max > 0) bossHpPct = Math.max(0, Math.min(100, Math.round((cur / max) * 100)));
      }
    } catch {}

    return {
      state: 'fighting',
      fsmState,
      turn: bSys.totalTurnCount || 1,
      wave: bSys.currentWaveCount || 1,
      bossHpPct,
    };
  }

  /**
   * ============================================================================
   * MODULE 3: Mainline & Event Quest Auto-Push
   * ============================================================================
   */
  async function readInlineQuestStory(storyService, GameConst, storyId) {
    const res = await withTimeout(
      submitNative((resolve, reject) => {
        try {
          storyService.readStory(storyId, (data) => resolve(data), false, false);
        } catch (err) {
          reject(err);
        }
      }),
      15000,
      '读取关卡剧情'
    );
    if (!isServiceReplyOk(res) || (res && res.errStatus != null && Number(res.errStatus) !== 0)) {
      throw new Error('关卡剧情读取回执异常，已停止以防漏领或重复请求');
    }
    let gems = 0;
    for (const r of (res && res.receiveRewards) || []) {
      const iType = typeof r.getItemType === 'function' ? r.getItemType() : r.itemType;
      const cnt = typeof r.getCount === 'function' ? r.getCount() : (r.count || 0);
      if (iType === GameConst.ITEM_TYPE.FREE_GEM) gems += cnt;
    }
    return gems;
  }

  async function pushNextQuestStep(options = {}, budgetState = {}) {
    if (stopRequested) {
      return { action: 'stopped', summary: '已按请求停止自动推图' };
    }
    checkWriteContext(options);
    const entryIssue = connectionIssue(getCore());
    if (entryIssue?.status === 'disconnected' || entryIssue?.status === 'title') {
      return { action: 'disconnected', summary: entryIssue.reason || '检测到游戏连接中断或已返回标题画面' };
    }
    if (entryIssue) throw new Error(entryIssue.reason);
    await ensureInGame();
    await waitNotTransitioning();
    if (stopRequested) {
      return { action: 'stopped', summary: '已按请求停止自动推图' };
    }
    checkWriteContext(options);
    closeSafePopups(true);

    const core = getCore();
    const preIssue = connectionIssue(core);
    if (preIssue) {
      return { action: 'disconnected', summary: preIssue.reason || '检测到游戏连接中断或已返回标题画面' };
    }
    const { Singleton, SingletonConst, SceneConst, GameConst, UserUtils } = core;
    const CampaignUtils = req('CampaignUtils');
    const StoryMasterUtils = req('StoryMasterUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const EventQuestUtils = req('EventQuestUtils');
    const GuestMasterUtils = req('GuestMasterUtils');
    const storyService = Singleton[SingletonConst.SERVICE_STORY];
    const envObj = Singleton[SingletonConst.ENVIRONMENT];
    const isAdultEnv = Boolean(envObj && typeof envObj.isAdult === 'function' && envObj.isAdult());
    const isBlockedAdultStory = (mm) =>
      Boolean(
        mm &&
        typeof mm.getContentType === 'function' &&
        GameConst.STORY_CONTENT_TYPE &&
        mm.getContentType() === GameConst.STORY_CONTENT_TYPE.ADULT &&
        !isAdultEnv
      );

    const targetMode = options.pushTarget || 'main_normal';
    const deckStrategy = options.pushDeckStrategy || 'counter';
    const fixedDeckId = Number(options.pushDeckId) || 0;
    if (options.eventHubOnly && deckStrategy === 'fixed' && !questDeckState(core, fixedDeckId).hasCharacters) {
      return { action: 'blocked', summary: '指定活动推图队已失效，已停止' };
    }
    const useApPotion = options.pushUseApPotion !== false;
    const maxApPotions = Math.max(0, Math.floor(Number(options.pushMaxApPotions ?? 5) || 0) - (Number(budgetState.apPotionsUsed) || 0));
    const apReserve = Math.max(0, Math.floor(Number(options.apReserve) || 0));
    const clearedSet = new Set(Array.isArray(budgetState.cleared) ? budgetState.cleared : []);
    const readStorySet = new Set(Array.isArray(budgetState.readStoryIds) ? budgetState.readStoryIds : []);

    const needsStory = !['weapon_first', 'weapon_repeat', 'repeat_stage', 'event_repeat', 'event_daily_battle', 'favorite_repeat'].includes(targetMode);
    if (needsStory && storyService && typeof storyService.getUserData === 'function') {
      try {
        await requiredReadSyncRetry(() => callCb(storyService.getUserData, storyService), 12000, '同步关卡剧情记录');
      } catch {
        return { action: 'blocked', summary: '同步关卡剧情记录失败，已停止以防漏读或重复领取' };
      }
      if (stopRequested) {
        return { action: 'stopped', summary: '已按请求停止自动推图' };
      }
    }

    if (targetMode === 'repeat_stage' || targetMode === 'event_repeat' || targetMode === 'event_daily_battle' || targetMode === 'weapon_repeat' || targetMode === 'favorite_repeat') {
      const blocked = (summary) => ({ action: 'blocked', summary });
      const desiredMult = Math.max(1, Math.min(6, Math.floor(Number(options.pushApBoostMult ?? 6) || 6)));
      const useRepeatPotion = options.pushUseApPotion === true;

      if (targetMode === 'weapon_repeat') {
        const service = Singleton[SingletonConst.SERVICE_QUEST];
        if (!service) return blocked('武器关卡服务未就绪');
        if (!Array.isArray(options.targets) || options.targets.length === 0) {
          return blocked('武器碎片连战未指定具体角色，已安全停止（请先在「专武 / 武器碎片」页勾选目标角色后再启动）');
        }
        const questModel = await syncWeaponProgress(core, service);
        if (stopRequested) return { action: 'stopped', summary: '已按请求停止连战' };

        const areas = discoverWeaponQuestAreas(core);
        const rows = weaponCatalog(core, areas);
        const uqByStage = new Map();
        for (const uq of core.dao.UserRegularQuests || []) {
          const sid = safeCall(uq, 'getStageId', 0);
          if (sid) uqByStage.set(sid, uq);
        }
        for (const row of rows) {
          if (!weaponSelected(row, options)) continue;
          const stages = weaponStages(core, row.areaId); // highest first
          for (const st of stages) {
            const sid = st.getStageId();
            const uq = uqByStage.get(sid);
            if (!uq || Number(safeCall(uq, 'getClearCount', 0)) <= 0) continue;
            if (!weaponPlayable(questModel, sid)) continue;
            const rem = weaponRemaining(core, questModel, st);
            if (rem === null || rem === 0) continue;
            const remainShards = Math.max(0, 100 - Number(row.count ?? 0));
            if (remainShards <= 0) continue;
            const clampedShardMult = remainShards <= 5 ? 1 : Math.min(desiredMult, remainShards - 5);
            const weaponBoostMult = rem > 0 ? Math.min(clampedShardMult, rem) : clampedShardMult;
            return launchQuestStageBattle({
              core,
              service,
              questModel,
              stageMaster: st,
              userQuestModel: uq,
              eventName: `武器 · ${row.name}`,
              apReserve,
              isEvent: false,
              deckStrategy,
              fixedDeckId,
              pushFriendAttr: options.pushFriendAttr,
              useApPotion: useRepeatPotion,
              apLimitedOnly: Boolean(options.pushApLimitedOnly),
              maxApPotions,
              apBoostMultiplier: weaponBoostMult,
              GuestMasterUtils,
              CampaignUtils,
              SceneConst,
              GameConst,
              UserUtils,
            });
          }
        }
        return { action: 'complete', summary: '所选角色没有可继续连战的已通关武器碎片关卡（已兑换、碎片已满、兑换/次数状态未知或今日次数已用完）' };
      }

      if (targetMode === 'event_repeat') {
        const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
        if (!eqService) return blocked('活动关卡服务未就绪');
        const targetEvId = Number(options.pushEventId || 0);
        const openEvents = (EventMasterUtils && EventMasterUtils.getMainMasterAvailable ? EventMasterUtils.getMainMasterAvailable() : []) || [];
        const pickedEvs = openEvents
          .filter((ev) => {
            const et = safeCall(ev, 'getEventType', null);
            return (
              !isScoreAttackEventType(GameConst, et) &&
              (GameConst.EVENT_TYPE?.GUILD_SOLO_TOWER == null || et !== GameConst.EVENT_TYPE.GUILD_SOLO_TOWER)
            );
          })
          .filter((ev) => !targetEvId || ev.getEventId() === targetEvId);
        if (!pickedEvs.length) return { action: 'complete', summary: '当前没有可连战的开放活动' };

        const eventQuestModel = await requiredSync(callCb(eqService.getQuestData, eqService), 15000, '同步活动关卡数据');
        if (stopRequested) return { action: 'stopped', summary: '已按请求停止连战' };
        if (SingletonConst.EVENT_QUEST_DATA) {
          Singleton[SingletonConst.EVENT_QUEST_DATA] = { eventQuestModel };
        }
        await requiredSync(callCb(eqService.getUserData, eqService), 12000, '同步活动关卡记录');
        if (stopRequested) return { action: 'stopped', summary: '已按请求停止连战' };

        const uqByStage = new Map();
        for (const uq of core.dao.UserEventQuests || []) {
          const sid = safeCall(uq, 'getStageId', 0);
          if (sid) uqByStage.set(sid, uq);
        }

        const AP_BOOST = (GameConst.QUEST_BOOST_TYPE && GameConst.QUEST_BOOST_TYPE.AP_BOOST) ?? 1;
        for (const ev of pickedEvs) {
          const evId = ev.getEventId();
          const evName = ev.getName ? ev.getName() : `活动 #${evId}`;
          const worldId = ev.getWorldId ? ev.getWorldId() : 0;
          const evStages = (eventQuestModel.stages || [])
            .filter((s) => {
              const sEvId = typeof s.getEventId === 'function' ? Number(s.getEventId() || 0) : 0;
              return sEvId > 0 ? sEvId === evId : s.getWorldId && s.getWorldId() === worldId;
            })
            .slice()
            .sort((a, b) => b.getStageId() - a.getStageId());

          const ordered = [
            ...evStages.filter((s) => safeCall(s, 'getClearBoostType', 0) === AP_BOOST || safeCall(s, 'getCompleteBoostType', 0) === AP_BOOST),
            ...evStages.filter((s) => safeCall(s, 'getClearBoostType', 0) !== AP_BOOST && safeCall(s, 'getCompleteBoostType', 0) !== AP_BOOST),
          ];
          for (const st of ordered) {
            const sid = st.getStageId();
            if (EventQuestUtils && typeof EventQuestUtils.isOpeningByStageId === 'function' && !EventQuestUtils.isOpeningByStageId(sid)) continue;
            const uq = uqByStage.get(sid);
            if (!uq || Number(safeCall(uq, 'getClearCount', 0)) <= 0) continue;
            if (!eventQuestModel.isPlayableStage || !eventQuestModel.isPlayableStage(sid)) continue;
            return launchQuestStageBattle({
              core,
              service: eqService,
              questModel: eventQuestModel,
              stageMaster: st,
              userQuestModel: uq,
              eventName: evName,
              apReserve,
              isEvent: true,
              deckStrategy,
              fixedDeckId,
              pushFriendAttr: options.pushFriendAttr,
              useApPotion: useRepeatPotion,
              apLimitedOnly: Boolean(options.pushApLimitedOnly),
              maxApPotions,
              apBoostMultiplier: desiredMult,
              GuestMasterUtils,
              CampaignUtils,
              SceneConst,
              GameConst,
              UserUtils,
            });
          }
        }
        return { action: 'complete', summary: '当前活动没有已通关且可继续挑战的关卡（或挑战次数已用完）' };
      }

      if (targetMode === 'event_daily_battle') {
        const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
        if (!eqService) return blocked('活动关卡服务未就绪');
        const targetEvId = Number(options.pushEventId || 0);
        const openEvents = (EventMasterUtils && EventMasterUtils.getMainMasterAvailable ? EventMasterUtils.getMainMasterAvailable() : []) || [];
        const pickedEvs = openEvents
          .filter((ev) => {
            const et = safeCall(ev, 'getEventType', null);
            return (
              !isScoreAttackEventType(GameConst, et) &&
              (GameConst.EVENT_TYPE?.GUILD_SOLO_TOWER == null || et !== GameConst.EVENT_TYPE.GUILD_SOLO_TOWER)
            );
          })
          .filter((ev) => !targetEvId || ev.getEventId() === targetEvId);
        if (!pickedEvs.length) return { action: 'complete', summary: '当前没有可挑战的开放活动' };

        const eventQuestModel = await requiredSync(callCb(eqService.getQuestData, eqService), 15000, '同步活动关卡数据');
        if (stopRequested) return { action: 'stopped', summary: '已按请求停止活动限次关直打' };
        if (SingletonConst.EVENT_QUEST_DATA) {
          Singleton[SingletonConst.EVENT_QUEST_DATA] = { eventQuestModel };
        }
        await requiredSync(callCb(eqService.getUserData, eqService), 12000, '同步活动关卡记录');
        if (stopRequested) return { action: 'stopped', summary: '已按请求停止活动限次关直打' };

        const uqByStage = new Map();
        for (const uq of core.dao.UserEventQuests || []) {
          const sid = safeCall(uq, 'getStageId', 0);
          if (sid) uqByStage.set(sid, uq);
        }
        const dates = req('DateTimeUtils');
        const nowDate = dates && typeof dates.getCurrentDate === 'function' ? dates.getCurrentDate() : null;
        for (const ev of pickedEvs) {
          const evId = ev.getEventId();
          const evName = ev.getName ? ev.getName() : `活动 #${evId}`;
          const worldId = ev.getWorldId ? ev.getWorldId() : 0;
          const evStages = (eventQuestModel.stages || [])
            .filter((s) => {
              const sEvId = typeof s.getEventId === 'function' ? Number(s.getEventId() || 0) : 0;
              return sEvId > 0 ? sEvId === evId : s.getWorldId && s.getWorldId() === worldId;
            })
            .slice()
            .sort((a, b) => a.getStageId() - b.getStageId());

          for (const st of evStages) {
            const sid = st.getStageId();
            if (!(Number(safeCall(st, 'getMaxBattleCount', 0)) > 0)) continue;
            if (!(Number(safeCall(st, 'getStamina', 0)) > 0)) continue;
            if (EventQuestUtils && typeof EventQuestUtils.isOpeningByStageId === 'function' && !EventQuestUtils.isOpeningByStageId(sid)) continue;
            if (nowDate && dates && typeof dates.isDateInRange === 'function') {
              if (st.getFromDate && st.getToDate && !dates.isDateInRange(nowDate, st.getFromDate(), st.getToDate())) continue;
              if (st.getReleaseStartDate && st.getReleaseEndDate && st.getReleaseStartDate() && st.getReleaseEndDate()
                  && !dates.isDateInRange(nowDate, st.getReleaseStartDate(), st.getReleaseEndDate())) continue;
            }
            const uq = uqByStage.get(sid);
            if (!uq || Number(safeCall(uq, 'getClearCount', 0)) <= 0) continue;
            if (EventQuestUtils && typeof EventQuestUtils.getStageRemainCount === 'function') {
              const rem = Number(EventQuestUtils.getStageRemainCount(sid));
              if (!Number.isFinite(rem) || rem <= 0) continue;
            }
            if (!eventQuestModel.isPlayableStage || !eventQuestModel.isPlayableStage(sid)) continue;
            return launchQuestStageBattle({
              core,
              service: eqService,
              questModel: eventQuestModel,
              stageMaster: st,
              userQuestModel: uq,
              eventName: evName,
              apReserve,
              isEvent: true,
              deckStrategy,
              fixedDeckId,
              pushFriendAttr: options.pushFriendAttr,
              useApPotion: useRepeatPotion,
              apLimitedOnly: Boolean(options.pushApLimitedOnly),
              maxApPotions,
              apBoostMultiplier: desiredMult,
              GuestMasterUtils,
              CampaignUtils,
              SceneConst,
              GameConst,
              UserUtils,
            });
          }
        }
        return { action: 'complete', summary: '当前活动需要体力的每日限次关卡已全部打完（0 扫荡券消耗）' };
      }

      // targetMode === 'repeat_stage' / 'favorite_repeat': user-specified cleared stage (event or regular)
      const reqStageId = Number(options.repeatStageId) || 0;
      const reqSource = options.repeatStageSource;
      if (reqSource !== 'event' && reqSource !== 'regular') {
        return blocked('未指定或无法识别连战关卡来源（必须为 event 或 regular），已停止');
      }
      if (!reqStageId) return blocked('请先点击「刷新关卡」并选择要连战的已通关关卡');

      const isEv = reqSource === 'event';
      const service = Singleton[isEv ? SingletonConst.SERVICE_EVENT_QUEST : SingletonConst.SERVICE_QUEST];
      if (!service) return blocked(isEv ? '活动关卡服务未就绪' : '关卡服务未就绪');
      const questModel = await requiredSync(callCb(service.getQuestData, service), 15000, '同步指定关卡数据');
      if (stopRequested) return { action: 'stopped', summary: '已按请求停止连战' };
      if (isEv) {
        if (SingletonConst.EVENT_QUEST_DATA) {
          Singleton[SingletonConst.EVENT_QUEST_DATA] = { eventQuestModel: questModel };
        }
      } else {
        (Singleton[SingletonConst.QUEST_DATA] ||= {}).questModel = questModel;
      }
      await requiredSync(callCb(service.getUserData, service), 12000, '同步指定关卡记录');
      if (stopRequested) return { action: 'stopped', summary: '已按请求停止连战' };

      const st = (questModel.stages || []).find((s) => s && s.getStageId && s.getStageId() === reqStageId);
      if (!st) return blocked(`未找到指定关卡 #${reqStageId}（活动可能已结束），请刷新关卡列表`);
      if (isEv && EventQuestUtils && typeof EventQuestUtils.isOpeningByStageId === 'function' && !EventQuestUtils.isOpeningByStageId(reqStageId)) {
        return blocked(`关卡「${st.getName ? st.getName() : reqStageId}」当前未开放`);
      }
      const userList = (isEv ? core.dao.UserEventQuests : core.dao.UserRegularQuests) || [];
      const uq = userList.find((q) => safeCall(q, 'getStageId', 0) === reqStageId) || null;
      if (!uq || Number(safeCall(uq, 'getClearCount', 0)) <= 0) {
        return blocked(`关卡「${st.getName ? st.getName() : reqStageId}」尚未通关，无法重复连战`);
      }
      if (questModel.isPlayableStage && !questModel.isPlayableStage(reqStageId)) {
        return { action: 'complete', summary: `关卡「${st.getName ? st.getName() : reqStageId}」今日挑战次数已用完，连战结束` };
      }
      return launchQuestStageBattle({
        core,
        service,
        questModel,
        stageMaster: st,
        userQuestModel: uq,
        eventName: isEv ? '活动' : '',
        apReserve,
        isEvent: isEv,
        deckStrategy,
        fixedDeckId,
        pushFriendAttr: options.pushFriendAttr,
        useApPotion: useRepeatPotion,
        apLimitedOnly: Boolean(options.pushApLimitedOnly),
        maxApPotions,
        apBoostMultiplier: desiredMult,
        GuestMasterUtils,
        CampaignUtils,
        SceneConst,
        GameConst,
        UserUtils,
      });
    }

    if (targetMode === 'weapon_first') {
      const service = Singleton[SingletonConst.SERVICE_QUEST];
      const blocked = summary => ({ action: 'blocked', summary });
      if (!service || !options.targets?.length) return blocked('请扫描并选择首通角色');
      const questModel = await syncWeaponProgress(core, service);
      if (stopRequested) return {action:'stopped'};
      if (!questModel?.isClearStage || !questModel.isPlayableStage) return blocked('首通记录未就绪');
      const areas = discoverWeaponQuestAreas(core);
      const eligible = weaponCatalog(core, areas).filter(row => weaponSelected(row, options, true));
      const { readAP, count } = sweepReaders(core);
      for (const row of eligible) {
        for (const st of weaponStages(core, row.areaId).reverse()) {
          const id = st.getStageId();
          if (clearedSet.has(id) || !weaponPlayable(questModel, id)) continue;
          // isClearStage returns undefined when the loaded quest list has no entry yet.
          const clear = questModel.isClearStage(id);
          const untouched = clear === undefined && Array.isArray(questModel.quests) &&
            !questModel.quests.some(q => q.getStageId() === id);
          if ((!untouched && clear !== false) || (st.getCostItemCount?.() || 0) > 0) continue;
          const remaining = weaponRemaining(core, questModel, st);
          if (remaining === null || remaining === 0) continue;
          if (count(safeCall(st, 'getStamina', null)) === null || readAP() === null) return blocked('无法核实首通体力');
          return launchQuestStageBattle({
            core, service, questModel, stageMaster:st, eventName:row.name, isEvent:false,
            deckStrategy, fixedDeckId, pushFriendAttr:options.pushFriendAttr, useApPotion,
            apLimitedOnly: Boolean(options.pushApLimitedOnly),
            maxApPotions, apReserve, GuestMasterUtils, CampaignUtils, SceneConst, GameConst, UserUtils,
          });
        }
      }
      return {action:'complete', summary:'所选角色暂无可挑战的未首通武器关'};
    }
    if (targetMode === 'main_normal' || targetMode === 'main_hard') {
      const questService = Singleton[SingletonConst.SERVICE_QUEST];
      if (!questService) throw new Error('主线关卡服务未就绪');

      const questModel = await requiredReadSyncRetry(() => callCb(questService.getQuestData, questService), 15000, '同步主线进度');
      if (stopRequested) {
        return { action: 'stopped', summary: '已按请求停止自动推图' };
      }
      Singleton[SingletonConst.QUEST_DATA] = { questModel };
      await requiredReadSyncRetry(() => callCb(questService.getUserData, questService), 12000, '同步主线通关次数');
      if (stopRequested) {
        return { action: 'stopped', summary: '已按请求停止自动推图' };
      }

      const diff = targetMode === 'main_hard' ? GameConst.DIFFICULTY.HARD : GameConst.DIFFICULTY.NORMAL;
      const worldId = GameConst.WORLD_ID.MAIN_QUEST;

      const allMainStages = (questModel.stages || [])
        .filter((s) => s.getWorldId() === worldId && s.getDifficulty() === diff && s.getEpisode() !== 999)
        .slice()
        .sort((a, b) => a.getStageId() - b.getStageId());

      for (const st of allMainStages) {
        if (stopRequested) {
          return { action: 'stopped', summary: '已按请求停止自动推图' };
        }
        const sid = st.getStageId();
        const qStories = (StoryMasterUtils ? StoryMasterUtils.getQuestMasters(sid) : []) || [];
        for (const qs of qStories) {
          if (stopRequested) {
            return { action: 'stopped', summary: '已按请求停止自动推图' };
          }
          const storyId = qs.getStoryId();
          if (readStorySet.has(storyId) || questModel.isReadStory(storyId)) continue;
          if (questModel.isReleasedStory(storyId)) {
            const mm = StoryMasterUtils.getMainMaster(storyId);
            if (isBlockedAdultStory(mm)) continue;
            const gems = await readInlineQuestStory(storyService, GameConst, storyId);
            refreshGlobalHeader();
            return {
              action: 'story',
              storyId,
              title: (mm && mm.getName()) || '主线剧情',
              gemsEarned: gems,
            };
          }
        }

        if (!clearedSet.has(sid) && !questModel.isClearStage(sid) && questModel.isPlayableStage(sid)) {
          const uq = (core.dao?.UserRegularQuests || []).find((q) => safeCall(q, 'getStageId', 0) === sid) || null;
          return launchQuestStageBattle({
            core,
            service: questService,
            questModel,
            stageMaster: st,
            userQuestModel: uq,
            apReserve,
            isEvent: false,
            deckStrategy,
            fixedDeckId,
            pushFriendAttr: options.pushFriendAttr,
            useApPotion,
            apLimitedOnly: Boolean(options.pushApLimitedOnly),
            maxApPotions,
            GuestMasterUtils,
            CampaignUtils,
            SceneConst,
            GameConst,
            UserUtils,
          });
        }
      }

      return {
        action: 'complete',
        summary: `当前已解锁的主线 (${targetMode === 'main_hard' ? 'HARD' : 'NORMAL'}) 关卡与剧情已全部通关！`,
      };
    }

    const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
    if (!eqService || !EventMasterUtils) throw new Error('活动关卡服务未就绪');

    const eventQuestModel = await requiredSync(callCb(eqService.getQuestData, eqService), 15000, '同步活动关卡进度');
    if (stopRequested) {
      return { action: 'stopped', summary: '已按请求停止自动推图' };
    }
    Singleton[SingletonConst.EVENT_QUEST_DATA] = { eventQuestModel };
    await requiredSync(callCb(eqService.getUserData, eqService), 12000, '同步活动通关记录');
    if (stopRequested) {
      return { action: 'stopped', summary: '已按请求停止自动推图' };
    }

    const availableEvents = (EventMasterUtils.getMainMasterAvailable() || []).filter((ev) => {
      const et = safeCall(ev, 'getEventType', null);
      return (
        !isScoreAttackEventType(GameConst, et) &&
        (GameConst.EVENT_TYPE?.GUILD_SOLO_TOWER == null || et !== GameConst.EVENT_TYPE.GUILD_SOLO_TOWER)
      );
    });

    if (availableEvents.length === 0) {
      if (options.eventHubOnly) {
        return { action: 'blocked', summary: '当前没有正在开放的常规/RAID活动关卡，已停止' };
      }
      return { action: 'complete', summary: '当前没有正在开放的常规/RAID活动关卡' };
    }

    const preferredEventId = Number(options.pushEventId) || 0;
    const targetEvents = preferredEventId
      ? availableEvents.filter((e) => e.getEventId() === preferredEventId)
      : availableEvents;
    if (preferredEventId > 0 && targetEvents.length === 0) {
      return { action: 'blocked', summary: '所选活动未开放或已结束，已停止活动推图' };
    }

    for (const ev of targetEvents) {
      const evId = ev.getEventId();
      const worldId = ev.getWorldId();
      const evName = ev.getName();
      const worldSharedWithOtherEvent =
        preferredEventId > 0 &&
        availableEvents.some((other) => other.getEventId() !== evId && other.getWorldId() === worldId);

      const evStories = (StoryMasterUtils ? StoryMasterUtils.getEventMasters(evId) : []) || [];
      for (const es of evStories) {
        if (stopRequested) return { action: 'stopped', summary: '已按请求停止自动推图' };
        const storyId = es.getStoryId();
        if (readStorySet.has(storyId) || eventQuestModel.isReadStory(storyId)) continue;
        const canRead = es.getStageId()
          ? eventQuestModel.isReleasedStory(storyId)
          : eventQuestModel.isPlayableStory(storyId);
        if (canRead) {
          const mm = StoryMasterUtils.getMainMaster(storyId);
          if (isBlockedAdultStory(mm)) continue;
          const gems = await readInlineQuestStory(storyService, GameConst, storyId);
          refreshGlobalHeader();
          return {
            action: 'story',
            storyId,
            title: `${evName} · ${(mm && mm.getName()) || '活动剧情'}`,
            gemsEarned: gems,
          };
        }
      }

      const evStages = (eventQuestModel.stages || [])
        .filter((s) => {
          const sEvId = typeof s.getEventId === 'function' ? Number(s.getEventId() || 0) : 0;
          if (sEvId > 0) {
            if (sEvId !== evId) return false;
            return s.getWorldId() === worldId;
          }
          if (worldSharedWithOtherEvent) return false;
          return s.getWorldId() === worldId;
        })
        .slice()
        .sort((a, b) => a.getStageId() - b.getStageId());

      for (const st of evStages) {
        if (stopRequested) return { action: 'stopped', summary: '已按请求停止自动推图' };
        const sid = st.getStageId();
        if (EventQuestUtils && typeof EventQuestUtils.isOpeningByStageId === 'function' && !EventQuestUtils.isOpeningByStageId(sid)) {
          continue;
        }

        const stStories = (StoryMasterUtils ? StoryMasterUtils.getEventQuestMasters(sid) : []) || [];
        for (const qs of stStories) {
          if (stopRequested) return { action: 'stopped', summary: '已按请求停止自动推图' };
          const storyId = qs.getStoryId();
          if (readStorySet.has(storyId) || eventQuestModel.isReadStory(storyId)) continue;
          if (eventQuestModel.isReleasedStory(storyId) || (qs.getPlayType() === GameConst.STORY_PLAY_TYPE.BATTLE_START && eventQuestModel.isPlayableStory(storyId))) {
            const mm = StoryMasterUtils.getMainMaster(storyId);
            if (isBlockedAdultStory(mm)) continue;
            const gems = await readInlineQuestStory(storyService, GameConst, storyId);
            refreshGlobalHeader();
            return {
              action: 'story',
              storyId,
              title: `${evName} · ${(mm && mm.getName()) || '活动剧情'}`,
              gemsEarned: gems,
            };
          }
        }

        if (!clearedSet.has(sid) && !eventQuestModel.isClearStage(sid) && eventQuestModel.isPlayableStage(sid)) {
          const uq = (core.dao?.UserEventQuests || []).find((q) => safeCall(q, 'getStageId', 0) === sid) || null;
          return launchQuestStageBattle({
            core,
            service: eqService,
            questModel: eventQuestModel,
            stageMaster: st,
            userQuestModel: uq,
            eventName: evName,
            apReserve,
            isEvent: true,
            deckStrategy,
            fixedDeckId,
            pushFriendAttr: options.pushFriendAttr,
            useApPotion,
            apLimitedOnly: Boolean(options.pushApLimitedOnly),
            maxApPotions,
            GuestMasterUtils,
            CampaignUtils,
            SceneConst,
            GameConst,
            UserUtils,
          });
        }
      }
    }

    return {
      action: 'complete',
      summary: '当前活动所有已开放未通关关卡与活动剧情均已推进完毕！',
    };
  }

  function computeQuestApBoostLaps({
    core,
    stageMaster,
    stageModel,
    questModel = null,
    userQuestModel,
    isEvent = false,
    unitAp,
    apReserve = 0,
    desiredMult = 1,
    currentStamina = 0,
    GameConst,
    CampaignUtils,
  }) {
    const reqMult = Math.max(1, Math.min(6, Math.floor(Number(desiredMult) || 1)));
    if (reqMult <= 1) {
      return { laps: 0, mult: 1, maxLaps: 0, totalAp: unitAp, downgraded: false };
    }
    const AP_BOOST = (GameConst.QUEST_BOOST_TYPE && GameConst.QUEST_BOOST_TYPE.AP_BOOST) ?? 1;
    const clearBoost = safeCall(stageMaster, 'getClearBoostType', 0);
    const compBoost = safeCall(stageMaster, 'getCompleteBoostType', 0);
    const isCompleteConfirmed = Boolean(
      (typeof stageModel?.isCanApBoost === 'function' && stageModel.isCanApBoost(userQuestModel) === true) ||
      (typeof userQuestModel?.isComplete === 'function' && userQuestModel.isComplete() === true) ||
      (typeof userQuestModel?.getIsComplete === 'function' && userQuestModel.getIsComplete() === true)
    );
    const canBoost = clearBoost === AP_BOOST || (compBoost === AP_BOOST && isCompleteConfirmed);
    const clearCount = userQuestModel ? Number(safeCall(userQuestModel, 'getClearCount', 0)) : 0;
    if (!canBoost || clearCount <= 0) {
      return { laps: 0, mult: 1, maxLaps: 0, totalAp: unitAp, downgraded: false };
    }

    const baseMax = Number(GameConst.MAX_AP_BOOST_COUNT ?? 3);
    const limitBreak = Number(safeCall(CampaignUtils, 'getAPBoostLimitBreak', 0)) || 0;
    let maxLaps = Math.max(0, baseMax + limitBreak);

    if (safeCall(stageModel, 'isApBoostLimit', false) && userQuestModel) {
      const stageMax = Number(safeCall(stageMaster, 'getMaxBoostCount', 0)) || 0;
      const todayUsed = Number(safeCall(userQuestModel, 'getTodayBoostCount', 0)) || 0;
      maxLaps = Math.min(maxLaps, Math.max(0, stageMax - todayUsed));
    }
    if (safeCall(stageModel, 'isBattleLimit', false)) {
      const remBattle = resolveStageBattleRemainCount(
        stageModel,
        questModel,
        stageMaster,
        userQuestModel,
        safeCall(stageMaster, 'getStageId', 0),
        isEvent
      );
      if (remBattle === null || !Number.isFinite(Number(remBattle))) {
        maxLaps = 0;
      } else {
        maxLaps = Math.max(0, Math.min(maxLaps, Number(remBattle) - 1));
      }
    }
    const QuestUtils = req('QuestUtils');
    if (safeCall(stageModel, 'isAreaLimit', false) && QuestUtils && typeof QuestUtils.getAreaRemainCount === 'function') {
      const diff =
        safeCall(stageMaster, 'getWorldId', 0) === (GameConst.WORLD_ID && GameConst.WORLD_ID.MAIN_QUEST)
          ? safeCall(stageMaster, 'getDifficulty', 0)
          : 0;
      const areaRem = QuestUtils.getAreaRemainCount(safeCall(stageMaster, 'getAreaId', 0), diff);
      if (Number.isFinite(Number(areaRem))) {
        maxLaps = Math.max(0, Math.min(maxLaps, Number(areaRem) - 1));
      }
    }
    if (typeof stageMaster.getCostItemCount === 'function' && stageMaster.getCostItemCount() > 0) {
      const unitCost = stageMaster.getCostItemCount();
      const owned = (core.ItemUtils && core.ItemUtils.getItemCountByTypeAndId(stageMaster.getCostItemType(), stageMaster.getCostItemId())) || 0;
      const maxByItem = Math.max(0, Math.floor(owned / unitCost) - 1);
      maxLaps = Math.min(maxLaps, maxByItem);
    }

    const targetLaps = Math.min(maxLaps, Math.max(0, reqMult - 1));
    const availAp = Math.max(0, Number(currentStamina || 0) - Math.max(0, Number(apReserve || 0)));
    let laps = targetLaps;
    if (unitAp > 0) {
      laps = 0;
      for (let l = targetLaps; l >= 0; l--) {
        if (unitAp * (l + 1) <= availAp) {
          laps = l;
          break;
        }
      }
    }
    return {
      laps,
      mult: laps + 1,
      maxLaps,
      targetLaps,
      totalAp: unitAp * (laps + 1),
      downgraded: laps < targetLaps,
    };
  }

  async function getRepeatableQuestStages() {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法读取可连战关卡');
    }
    const { Singleton, SingletonConst, GameConst } = core;
    const CampaignUtils = req('CampaignUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const EventQuestUtils = req('EventQuestUtils');
    const AP_BOOST = (GameConst.QUEST_BOOST_TYPE && GameConst.QUEST_BOOST_TYPE.AP_BOOST) ?? 1;
    const maxMultGlobal = 1 + Number(GameConst.MAX_AP_BOOST_COUNT ?? 3) + (Number(safeCall(CampaignUtils, 'getAPBoostLimitBreak', 0)) || 0);
    const out = [];

    // 1) Open event cleared stages
    try {
      const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
      const openEvents = (EventMasterUtils && EventMasterUtils.getMainMasterAvailable ? EventMasterUtils.getMainMasterAvailable() : []) || [];
      const normalEvents = openEvents.filter((ev) => !isScoreAttackEventType(GameConst, safeCall(ev, 'getEventType', 0)));
      if (eqService && normalEvents.length > 0) {
        const eqModel = await requiredSync(callCb(eqService.getQuestData, eqService), 12000, '同步活动关卡');
        await requiredSync(callCb(eqService.getUserData, eqService), 10000, '同步活动记录').catch(() => {});
        const uqMap = new Map();
        for (const uq of core.dao.UserEventQuests || []) {
          const sid = safeCall(uq, 'getStageId', 0);
          if (sid) uqMap.set(sid, uq);
        }
        for (const ev of normalEvents) {
          const evId = ev.getEventId();
          const evName = ev.getName ? ev.getName() : `活动 #${evId}`;
          const worldId = ev.getWorldId ? ev.getWorldId() : 0;
          const stages = (eqModel.stages || [])
            .filter((s) => {
              const sEvId = typeof s.getEventId === 'function' ? Number(s.getEventId() || 0) : 0;
              return sEvId > 0 ? sEvId === evId : s.getWorldId && s.getWorldId() === worldId;
            })
            .slice()
            .sort((a, b) => b.getStageId() - a.getStageId());
          for (const st of stages) {
            const sid = st.getStageId();
            if (EventQuestUtils && typeof EventQuestUtils.isOpeningByStageId === 'function' && !EventQuestUtils.isOpeningByStageId(sid)) continue;
            const uq = uqMap.get(sid);
            if (!uq || Number(safeCall(uq, 'getClearCount', 0)) <= 0) continue;
            if (eqModel.isPlayableStage && !eqModel.isPlayableStage(sid)) continue;
            const canBoost = safeCall(st, 'getClearBoostType', 0) === AP_BOOST || safeCall(st, 'getCompleteBoostType', 0) === AP_BOOST;
            out.push({
              stageId: sid,
              source: 'event',
              group: `活动 · ${evName}`,
              name: st.getName ? st.getName() : `关卡 #${sid}`,
              unitAp: Math.ceil(Number(safeCall(st, 'getStamina', 0)) || 0),
              canApBoost: canBoost,
              maxMult: canBoost ? maxMultGlobal : 1,
            });
          }
        }
      }
    } catch {}

    // 2) Weapon fragment & main quest cleared stages
    try {
      const qService = Singleton[SingletonConst.SERVICE_QUEST];
      if (qService) {
        const qModel = await requiredSync(callCb(qService.getQuestData, qService), 12000, '同步常驻关卡');
        await requiredSync(callCb(qService.getUserData, qService), 10000, '同步常驻记录').catch(() => {});
        const uqMap = new Map();
        for (const uq of core.dao.UserRegularQuests || []) {
          const sid = safeCall(uq, 'getStageId', 0);
          if (sid) uqMap.set(sid, uq);
        }
        const weaponAreas = discoverWeaponQuestAreas(core);
        const wRows = weaponCatalog(core, weaponAreas);
        const seenStage = new Set();
        for (const row of wRows) {
          if (row.unitId && row.owned !== true) continue;
          const stages = weaponStages(core, row.areaId);
          for (const st of stages) {
            const sid = st.getStageId();
            if (seenStage.has(sid)) continue;
            const uq = uqMap.get(sid);
            if (!uq || Number(safeCall(uq, 'getClearCount', 0)) <= 0) continue;
            if (!weaponPlayable(qModel, sid)) continue;
            const rem = weaponRemaining(core, qModel, st);
            if (rem === 0) continue;
            seenStage.add(sid);
            const rate = CampaignUtils
              ? CampaignUtils.getMaxRateByStageAndCampaignType(st, qModel, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
              : 1;
            const canBoost = safeCall(st, 'getClearBoostType', 0) === AP_BOOST || safeCall(st, 'getCompleteBoostType', 0) === AP_BOOST;
            out.push({
              stageId: sid,
              source: 'regular',
              group: '武器碎片关',
              name: `${row.name} · ${st.getName ? st.getName() : `#${sid}`} (片${row.count}/100)`,
              unitAp: Math.ceil((Number(safeCall(st, 'getStamina', 0)) || 0) * (rate !== undefined ? rate : 1)),
              canApBoost: canBoost,
              maxMult: canBoost ? maxMultGlobal : 1,
            });
            break;
          }
        }
        const mainBoostStages = (qModel.stages || [])
          .filter((st) => {
            if (!st || !st.getStageId) return false;
            const sid = st.getStageId();
            if (seenStage.has(sid)) return false;
            if (st.getWorldId && st.getWorldId() !== GameConst.WORLD_ID.MAIN_QUEST) return false;
            const uq = uqMap.get(sid);
            if (!uq || Number(safeCall(uq, 'getClearCount', 0)) <= 0) return false;
            if (qModel.isPlayableStage && !qModel.isPlayableStage(sid)) return false;
            return safeCall(st, 'getClearBoostType', 0) === AP_BOOST || safeCall(st, 'getCompleteBoostType', 0) === AP_BOOST;
          })
          .sort((a, b) => b.getStageId() - a.getStageId())
          .slice(0, 20);
        for (const st of mainBoostStages) {
          const sid = st.getStageId();
          const diffLabel = st.getDifficulty && st.getDifficulty() === GameConst.DIFFICULTY.HARD ? 'HARD' : 'NORMAL';
          const rate = CampaignUtils
            ? CampaignUtils.getMaxRateByStageAndCampaignType(st, qModel, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
            : 1;
          out.push({
            stageId: sid,
            source: 'regular',
            group: `主线 · ${diffLabel}`,
            name: st.getName ? st.getName() : `关卡 #${sid}`,
            unitAp: Math.ceil((Number(safeCall(st, 'getStamina', 0)) || 0) * (rate !== undefined ? rate : 1)),
            canApBoost: true,
            maxMult: maxMultGlobal,
          });
        }
      }
    } catch {}

    return { ok: true, maxMultGlobal, stages: out };
  }

  async function getFavoriteQuestStages(options = {}) {
    const strictSync = Boolean(options && options.strictSync);
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法读取收藏副本');
    }
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const CampaignUtils = req('CampaignUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const EventQuestUtils = req('EventQuestUtils');
    const EventRaidUtils = req('EventRaidUtils');
    const QuestUtils = req('QuestUtils');
    const AP_BOOST = (GameConst.QUEST_BOOST_TYPE && GameConst.QUEST_BOOST_TYPE.AP_BOOST) ?? 1;
    const maxMultGlobal =
      1 +
      Number(GameConst.MAX_AP_BOOST_COUNT ?? 3) +
      (Number(safeCall(CampaignUtils, 'getAPBoostLimitBreak', 0)) || 0);
    const out = [];
    const seen = new Set();

    const calcSkipInfo = (st, uq, questModel) => {
      const clearCount = Number(safeCall(uq, 'getClearCount', 0)) || 0;
      const unlockOk = typeof st.isUnlockSkip !== 'function' || Boolean(st.isUnlockSkip());
      const canSkipFlag = typeof st.isCanSkip !== 'function' || Boolean(st.isCanSkip());
      const passCond =
        typeof st.isPassSkipCondition === 'function'
          ? Boolean(st.isPassSkipCondition(uq))
          : clearCount > 0;
      let skipRemain = -1; // -1 = unlimited
      if (typeof st.getSkipRemainPlayCount === 'function') {
        const rem = Number(st.getSkipRemainPlayCount(uq));
        if (Number.isFinite(rem) && rem >= 0) skipRemain = rem;
      } else if (questModel && typeof questModel.getRemainPlayCount === 'function') {
        const rem = Number(questModel.getRemainPlayCount(st.getStageId()));
        if (Number.isFinite(rem) && rem >= 0) skipRemain = rem;
      }
      const canSkip = clearCount > 0 && unlockOk && canSkipFlag && passCond && skipRemain !== 0;
      const skipTicketCost = Math.max(
        0,
        Number(typeof st.getSkipTicketCount === 'function' ? st.getSkipTicketCount() : 1) || 0
      );
      return { cleared: clearCount > 0, canSkip, skipRemain, skipTicketCost };
    };

    const readCostItem = (st, isRaid = false) => {
      const count = Math.max(
        0,
        Number(
          isRaid
            ? safeCall(st, 'getAppearCostItemCount', 0)
            : safeCall(st, 'getCostItemCount', 0) || safeCall(st, 'getPlayCostItemCount', 0) || safeCall(st, 'getNeedItemCount', 0)
        ) || 0
      );
      if (count <= 0) {
        return { costItemCount: 0, costItemOwned: 0, costItemKey: '' };
      }
      const itemType =
        (isRaid
          ? safeCall(st, 'getAppearCostItemType', 0)
          : safeCall(st, 'getCostItemType', 0) || safeCall(st, 'getPlayCostItemType', 0) || safeCall(st, 'getNeedItemType', 0)) || 0;
      const itemId =
        (isRaid
          ? safeCall(st, 'getAppearCostItemId', 0)
          : safeCall(st, 'getCostItemId', 0) || safeCall(st, 'getPlayCostItemId', 0) || safeCall(st, 'getNeedItemId', 0)) || 0;
      const owned =
        ItemUtils && typeof ItemUtils.getItemCountByTypeAndId === 'function'
          ? Number(ItemUtils.getItemCountByTypeAndId(itemType, itemId)) || 0
          : 0;
      return {
        costItemCount: count,
        costItemOwned: owned,
        costItemKey: `${itemType}:${itemId}`,
      };
    };

    // 1) Favorite Event Quests
    try {
      const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
      const openEvents =
        (EventMasterUtils && EventMasterUtils.getMainMasterAvailable
          ? EventMasterUtils.getMainMasterAvailable()
          : []) || [];
      if (eqService && EventQuestUtils && typeof EventQuestUtils.getFavoriteStages === 'function') {
        const eqModel = strictSync
          ? await requiredSync(callCb(eqService.getQuestData, eqService), 12000, '同步活动关卡')
          : await requiredSync(callCb(eqService.getQuestData, eqService), 12000, '同步活动关卡').catch(() => null);
        if (strictSync) {
          await requiredSync(callCb(eqService.getUserData, eqService), 10000, '同步活动记录');
        } else {
          await requiredSync(callCb(eqService.getUserData, eqService), 10000, '同步活动记录').catch(() => {});
        }
        const uqMap = new Map();
        for (const uq of core.dao.UserEventQuests || []) {
          const sid = safeCall(uq, 'getStageId', 0);
          if (sid) uqMap.set(sid, uq);
        }
        const favs = (EventQuestUtils.getFavoriteStages() || []).filter(Boolean);
        for (const st of favs) {
          const sid = Number(safeCall(st, 'getStageId', 0));
          if (!sid || seen.has(`event:${sid}`)) continue;
          if (typeof EventQuestUtils.isOpeningByStageId === 'function' && !EventQuestUtils.isOpeningByStageId(sid)) {
            continue;
          }
          const sEvId = Number(safeCall(st, 'getEventId', 0)) || 0;
          const worldId = Number(safeCall(st, 'getWorldId', 0)) || 0;
          const ev = openEvents.find(
            (e) => (sEvId > 0 && Number(e.getEventId()) === sEvId) || (worldId > 0 && Number(e.getWorldId?.()) === worldId)
          );
          if (EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function' && !ev) {
            continue;
          }
          seen.add(`event:${sid}`);
          const evName = ev && ev.getName ? ev.getName() : '活动';
          const uq = uqMap.get(sid) || null;
          const playable = !eqModel || !eqModel.isPlayableStage || Boolean(eqModel.isPlayableStage(sid));
          const canBoost =
            safeCall(st, 'getClearBoostType', 0) === AP_BOOST ||
            safeCall(st, 'getCompleteBoostType', 0) === AP_BOOST;
          const skip = calcSkipInfo(st, uq, eqModel);
          const costInfo = readCostItem(st, false);
          const costOk = costInfo.costItemCount === 0 || costInfo.costItemOwned >= costInfo.costItemCount;
          out.push({
            stageId: sid,
            source: 'event',
            kindLabel: '活动关',
            eventId: ev ? Number(ev.getEventId()) : sEvId,
            group: `收藏 · 活动 (${evName})`,
            name: st.getName ? st.getName() : `活动关 #${sid}`,
            unitAp: Math.ceil(Number(safeCall(st, 'getStamina', 0)) || 0),
            canApBoost: canBoost,
            maxMult: canBoost ? maxMultGlobal : 1,
            playable: playable && costOk,
            cleared: skip.cleared,
            canSkip: skip.canSkip && playable && costOk,
            skipRemain: skip.skipRemain,
            skipTicketCost: skip.skipTicketCost,
            costItemCount: costInfo.costItemCount,
            costItemOwned: costInfo.costItemOwned,
            costItemKey: costInfo.costItemKey,
          });
        }
      }
    } catch (err) {
      if (strictSync) throw err;
    }

    // 2) Favorite Event RAID Self-Host Quests (e.g. Box/Infinite Pool Bosses)
    try {
      const erService = Singleton[SingletonConst.SERVICE_EVENT_RAID];
      if (EventRaidUtils && typeof EventRaidUtils.getFavoriteStages === 'function') {
        if (erService && typeof erService.getUserData === 'function') {
          if (strictSync) {
            await requiredSync(callCb(erService.getUserData, erService), 10000, '同步活动RAID记录');
          } else {
            await requiredSync(callCb(erService.getUserData, erService), 10000, '同步活动RAID记录').catch(() => {});
          }
        }
        const openEvents =
          (EventMasterUtils && EventMasterUtils.getMainMasterAvailable
            ? EventMasterUtils.getMainMasterAvailable()
            : []) || [];
        const diffLabels = { 10: 'EASY', 20: 'NORMAL', 30: 'HARD', 40: 'EXTRA', 41: 'EX+', 50: 'HELL', 60: 'ULTRA' };
        const favRaids = (EventRaidUtils.getFavoriteStages() || []).filter(Boolean);
        for (const sm of favRaids) {
          const sid = Number(safeCall(sm, 'getStageId', 0));
          if (!sid || seen.has(`event_raid:${sid}`)) continue;
          const areaId = Number(safeCall(sm, 'getAreaId', 0)) || 0;
          const worldId = Number(safeCall(sm, 'getWorldId', 0)) || 0;
          const sEvId = Number(safeCall(sm, 'getEventId', 0)) || 0;
          const ev = openEvents.find(
            (e) => (sEvId > 0 && Number(e.getEventId()) === sEvId) || (worldId > 0 && Number(e.getWorldId?.()) === worldId)
          );
          if (!ev) continue;
          if (typeof EventRaidUtils.isOpenArea === 'function' && areaId && !EventRaidUtils.isOpenArea(areaId)) {
            continue;
          }
          if (typeof EventRaidUtils.isAvailableSummonLevel === 'function' && !EventRaidUtils.isAvailableSummonLevel(sid)) {
            continue;
          }
          seen.add(`event_raid:${sid}`);
          const ur = typeof EventRaidUtils.getUserRaid === 'function' ? EventRaidUtils.getUserRaid(sid) : null;
          const evName = ev && ev.getName ? ev.getName() : '活动RAID';
          const diff = Number(safeCall(sm, 'getDifficulty', 0)) || 0;
          const diffTag = diffLabels[diff] || (diff ? `D${diff}` : '');
          const baseName = (typeof sm.getName === 'function' && sm.getName()) || `活动RAID #${sid}`;
          const apCost = Math.ceil(Number(safeCall(sm, 'getStamina', 0) || safeCall(sm, 'getAppearStamina', 0)) || 0);
          const costInfo = readCostItem(sm, true);
          const costItemCount = costInfo.costItemCount;
          const costItemOwned = costInfo.costItemOwned;
          const maxCount = Math.max(0, Number(safeCall(sm, 'getMaxBattleCount', 0)) || 0);
          const bonus =
            CampaignUtils && typeof CampaignUtils.getMaxValueByStageAndCampaignTypeForRaid === 'function'
              ? Number(CampaignUtils.getMaxValueByStageAndCampaignTypeForRaid(sm, GameConst.CAMPAIGN_TYPE.RAID_CHALLENGE_COUNTUP)) || 0
              : 0;
          const rawUrPlayed = ur && typeof ur.getTodayPlayCount === 'function' ? Number(ur.getTodayPlayCount()) : NaN;
          const rawUtilPlayed = typeof EventRaidUtils.getTodayPlayCount === 'function' ? Number(EventRaidUtils.getTodayPlayCount(sid)) : NaN;
          const played = Number.isSafeInteger(rawUrPlayed) && rawUrPlayed >= 0
            ? rawUrPlayed
            : (Number.isSafeInteger(rawUtilPlayed) && rawUtilPlayed >= 0 ? rawUtilPlayed : null);
          const skipRemain = maxCount > 0 ? (played !== null ? Math.max(0, maxCount + bonus - played) : 0) : -1;
          const clearCount = Number(safeCall(ur, 'getClearCount', 0)) || 0;
          const passSkipCond =
            typeof EventRaidUtils.isPassRaidSkipConditionType === 'function'
              ? Boolean(EventRaidUtils.isPassRaidSkipConditionType(sm, ur))
              : clearCount > 0;
          const skipTicketCost = Math.max(
            0,
            Number(typeof sm.getSkipTicketCount === 'function' ? sm.getSkipTicketCount() : 1) || 0
          );
          const playable = skipRemain !== 0 && (costItemCount === 0 || costItemOwned >= costItemCount);
          out.push({
            stageId: sid,
            areaId,
            source: 'event_raid',
            kindLabel: '活动RAID自开',
            eventId: Number(ev.getEventId()),
            group: `收藏 · 活动RAID自开 (${evName})`,
            name: diffTag ? `${baseName} [${diffTag}]` : baseName,
            unitAp: apCost,
            canApBoost: false,
            maxMult: 1,
            playable,
            cleared: clearCount > 0,
            canSkip: passSkipCond && playable,
            skipRemain,
            skipTicketCost,
            costItemCount,
            costItemOwned,
            costItemKey: costInfo.costItemKey,
          });
        }
      }
    } catch (err) {
      if (strictSync) throw err;
    }

    // 3) Favorite Regular Quests (Main / Side / Daily / Weapon Pieces)
    try {
      const qService = Singleton[SingletonConst.SERVICE_QUEST];
      if (qService && QuestUtils && typeof QuestUtils.getFavoriteStages === 'function') {
        const qModel = strictSync
          ? await requiredSync(callCb(qService.getQuestData, qService), 12000, '同步常驻关卡')
          : await requiredSync(callCb(qService.getQuestData, qService), 12000, '同步常驻关卡').catch(() => null);
        if (strictSync) {
          await requiredSync(callCb(qService.getUserData, qService), 10000, '同步常驻记录');
        } else {
          await requiredSync(callCb(qService.getUserData, qService), 10000, '同步常驻记录').catch(() => {});
        }
        const uqMap = new Map();
        for (const uq of core.dao.UserRegularQuests || []) {
          const sid = safeCall(uq, 'getStageId', 0);
          if (sid) uqMap.set(sid, uq);
        }
        const favs = (QuestUtils.getFavoriteStages() || []).filter(Boolean);
        for (const st of favs) {
          const sid = Number(safeCall(st, 'getStageId', 0));
          if (!sid || seen.has(`regular:${sid}`)) continue;
          seen.add(`regular:${sid}`);
          const uq = uqMap.get(sid) || null;
          const playable = !qModel || !qModel.isPlayableStage || Boolean(qModel.isPlayableStage(sid));
          const rate =
            CampaignUtils && qModel && typeof CampaignUtils.getMaxRateByStageAndCampaignType === 'function'
              ? CampaignUtils.getMaxRateByStageAndCampaignType(st, qModel, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
              : 1;
          const canBoost =
            safeCall(st, 'getClearBoostType', 0) === AP_BOOST ||
            safeCall(st, 'getCompleteBoostType', 0) === AP_BOOST;
          const skip = calcSkipInfo(st, uq, qModel);
          const costInfo = readCostItem(st, false);
          const costOk = costInfo.costItemCount === 0 || costInfo.costItemOwned >= costInfo.costItemCount;
          out.push({
            stageId: sid,
            source: 'regular',
            kindLabel: '常驻关',
            eventId: 0,
            group: '收藏 · 常驻副本',
            name: st.getName ? st.getName() : `常驻关 #${sid}`,
            unitAp: Math.ceil((Number(safeCall(st, 'getStamina', 0)) || 0) * (rate !== undefined ? rate : 1)),
            canApBoost: canBoost,
            maxMult: canBoost ? maxMultGlobal : 1,
            playable: playable && costOk,
            cleared: skip.cleared,
            canSkip: skip.canSkip && playable && costOk,
            skipRemain: skip.skipRemain,
            skipTicketCost: skip.skipTicketCost,
            costItemCount: costInfo.costItemCount,
            costItemOwned: costInfo.costItemOwned,
            costItemKey: costInfo.costItemKey,
          });
        }
      }
    } catch (err) {
      if (strictSync) throw err;
    }

    let skipTickets = 0;
    try {
      if (ItemUtils && GameConst.ITEM_TYPE && GameConst.ITEM_ID) {
        if (typeof ItemUtils.getUserItemByTypeAndId === 'function') {
          const skipItem = ItemUtils.getUserItemByTypeAndId(GameConst.ITEM_TYPE.SKIP, GameConst.ITEM_ID.QUEST_SKIP);
          if (skipItem && typeof skipItem.getCount === 'function') {
            skipTickets = Number(skipItem.getCount()) || 0;
          }
        }
        if (!skipTickets && typeof ItemUtils.getItemCountByTypeAndId === 'function') {
          skipTickets = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.SKIP, GameConst.ITEM_ID.QUEST_SKIP)) || 0;
        }
      }
      if (!skipTickets) {
        skipTickets = Number(safeCall(ItemUtils, 'getSkipTicketCount', 0) || safeCall(core.basic, 'getSkipTicketCount', 0)) || 0;
      }
    } catch {}
    const ap = Number(safeCall(core.basic, 'getCurrentStamina', NaN)) >= 0
      ? Number(safeCall(core.basic, 'getCurrentStamina', 0))
      : (Number(safeCall(core.basic, 'getStamina', 0)) || 0);
    const maxAp = Number(safeCall(core.basic, 'getMaxStamina', 0)) || 0;
    return { ok: true, stages: out, skipTickets, ap, maxAp };
  }

  async function skipFavoriteQuests(options = {}) {
    if (stopRequested) {
      return { ok: false, status: 'stopped', skippedTotal: 0, ticketsSpent: 0, apSpent: 0, details: [], skippedReasons: [], summary: '已按请求停止收藏扫荡' };
    }
    await ensureInGame();
    await waitNotTransitioning();
    const core = getCore();
    if (!core.ready || !core.basic) {
      return { ok: false, skippedTotal: 0, ticketsSpent: 0, apSpent: 0, summary: '游戏尚未进入主页，无法扫荡收藏副本' };
    }
    const entryBlock = getBlockedBattleStateReason(core);
    if (entryBlock) {
      return { ok: false, status: 'blocked', skippedTotal: 0, ticketsSpent: 0, apSpent: 0, details: [], skippedReasons: [entryBlock], summary: entryBlock };
    }
    checkWriteContext(options);

    const { Singleton, SingletonConst } = core;
    const DateTimeUtils = req('DateTimeUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const EventQuestUtils = req('EventQuestUtils');
    const EventRaidUtils = req('EventRaidUtils');
    const QuestUtils = req('QuestUtils');
    const startDay = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
      ? formatDayKey(DateTimeUtils.getCurrentDate())
      : '';

    const scope = options.scope === 'all' ? 'all' : 'selected';
    const targetStageId = Number(options.stageId) || 0;
    const targetSource = String(options.source || '');
    const maxCountPerStage = Math.max(1, Math.min(50, Math.floor(Number(options.maxCount) || 10)));
    const apReserve = Math.max(0, Math.floor(Number(options.apReserve) || 0));
    const ticketCap = Math.max(0, Math.floor(Number(options.runMaxSkipTickets) || 0));
    const deckId =
      Number(options.deckId) ||
      Number(safeCall(core.basic, 'getDailyBulkSkipDeckId', 0)) ||
      Number(safeCall(core.basic, 'getMainDeckId', 0)) ||
      0;
    if (!deckId || !questDeckState(core, deckId).hasCharacters) {
      return { ok: false, status: 'blocked', skippedTotal: 0, ticketsSpent: 0, apSpent: 0, summary: '未找到可用或已上阵魂友的编队，无法执行扫荡' };
    }

    const listRes = await getFavoriteQuestStages({ strictSync: true });
    const allFavs = Array.isArray(listRes.stages) ? listRes.stages : [];
    const targets =
      scope === 'selected'
        ? allFavs.filter((s) => s.stageId === targetStageId && (!targetSource || s.source === targetSource))
        : allFavs.filter((s) => s.canSkip);

    if (!targets.length) {
      return {
        ok: true,
        skippedTotal: 0,
        ticketsSpent: 0,
        apSpent: 0,
        details: [],
        summary:
          scope === 'selected'
            ? '当前选中的收藏副本未开放或暂不满足扫荡条件'
            : '当前没有可扫荡的已收藏副本',
      };
    }

    const { readAP, readTickets, count: countReader } = sweepReaders(core);
    let skippedTotal = 0;
    let ticketsSpent = 0;
    let apSpent = 0;
    const details = [];
    const skippedReasons = [];

    let abortedError = '';
    const remainCostItems = new Map();
    for (const item of targets) {
      if (stopRequested) break;
      await ensureInGame();
      await waitNotTransitioning();
      const liveCore = getCore();
      const loopBlock = getBlockedBattleStateReason(liveCore);
      if (loopBlock) {
        abortedError = loopBlock;
        skippedReasons.push(`${item.name}（${abortedError}）`);
        break;
      }
      checkWriteContext(options);

      if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
        const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
        if (curDay && curDay !== startDay) {
          abortedError = '检测到跨日，已停止收藏扫荡';
          skippedReasons.push(`${item.name}（${abortedError}）`);
          break;
        }
      }

      if (item.source === 'event' || item.source === 'event_raid') {
        if (EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function') {
          const openEvs = EventMasterUtils.getMainMasterAvailable() || [];
          if (item.eventId > 0 && !openEvs.some((e) => Number(safeCall(e, 'getEventId', 0)) === item.eventId)) {
            skippedReasons.push(`${item.name}（活动已结束）`);
            continue;
          }
        }
        if (item.source === 'event' && EventQuestUtils && typeof EventQuestUtils.isOpeningByStageId === 'function' &&
            !EventQuestUtils.isOpeningByStageId(item.stageId)) {
          skippedReasons.push(`${item.name}（关卡当前未开放）`);
          continue;
        }
        if (item.source === 'event_raid') {
          if (EventRaidUtils && typeof EventRaidUtils.isOpenArea === 'function' && item.areaId && !EventRaidUtils.isOpenArea(item.areaId)) {
            skippedReasons.push(`${item.name}（活动RAID区域未开放）`);
            continue;
          }
          if (EventRaidUtils && typeof EventRaidUtils.isAvailableSummonLevel === 'function' &&
              !EventRaidUtils.isAvailableSummonLevel(item.stageId)) {
            skippedReasons.push(`${item.name}（当前等级未解锁该RAID）`);
            continue;
          }
        }
      }

      if (!item.canSkip || item.skipRemain === 0) {
        skippedReasons.push(`${item.name}（${item.skipRemain === 0 ? '今日剩余次数为 0' : '暂不可扫荡'}）`);
        continue;
      }

      const svc =
        item.source === 'event'
          ? Singleton[SingletonConst.SERVICE_EVENT_QUEST]
          : item.source === 'event_raid'
            ? Singleton[SingletonConst.SERVICE_EVENT_RAID]
            : Singleton[SingletonConst.SERVICE_QUEST];
      if (!svc || typeof svc.skipBattle !== 'function' || typeof svc.getStageData !== 'function') {
        skippedReasons.push(`${item.name}（扫荡服务未就绪）`);
        continue;
      }

      if (item.source === 'event_raid' && typeof svc.getList === 'function') {
        const erList = await requiredSync(callCb(svc.getList, svc), 12000, '检查活动RAID未领取结算');
        if (Array.isArray(erList?.unreceivedResultList) && erList.unreceivedResultList.length > 0) {
          abortedError = '检测到有未领取的活动 RAID 讨伐报酬，请先领取后再扫荡';
          skippedReasons.push(`${item.name}（${abortedError}）`);
          break;
        }
      }

      const stageModel = await requiredSync(callCb(svc.getStageData, svc, item.stageId), 12000, `读取收藏副本 ${item.name} 详情`);
      if (stopRequested) break;
      if (!validStageDetail(stageModel, item.stageId)) {
        skippedReasons.push(`${item.name}（关卡详情不匹配）`);
        continue;
      }
      const liveUq =
        item.source === 'event'
          ? (liveCore.dao?.UserEventQuests || []).find((q) => safeCall(q, 'getStageId', 0) === item.stageId) || null
          : item.source === 'event_raid'
            ? (EventRaidUtils && typeof EventRaidUtils.getUserRaid === 'function' ? EventRaidUtils.getUserRaid(item.stageId) : null)
            : (liveCore.dao?.UserRegularQuests || []).find((q) => safeCall(q, 'getStageId', 0) === item.stageId) || null;
      if (!stageModel.isUnlockSkip?.() || !stageModel.isCanSkip?.() || !stageModel.isPassSkipCondition?.(liveUq)) {
        skippedReasons.push(`${item.name}（未满足扫荡条件）`);
        continue;
      }

      const liveUnitTickets = countReader(safeCall(stageModel, 'getSkipTicketCount', null));
      if (liveUnitTickets === null) {
        skippedReasons.push(`${item.name}（无法确认扫荡券消耗）`);
        continue;
      }

      const rawSkipRem = typeof stageModel.getSkipRemainPlayCount === 'function' ? stageModel.getSkipRemainPlayCount(liveUq) : undefined;
      const liveSkipRem = rawSkipRem === -1 ? -1 : countReader(rawSkipRem);
      if (typeof stageModel.getSkipRemainPlayCount === 'function' && rawSkipRem !== -1 && liveSkipRem === null) {
        skippedReasons.push(`${item.name}（无法确认剩余扫荡次数）`);
        continue;
      }
      let liveBattleRem = -1;
      if (item.source === 'event' && EventQuestUtils && typeof EventQuestUtils.getStageRemainCount === 'function') {
        const er = EventQuestUtils.getStageRemainCount(item.stageId);
        if (er !== undefined && er !== -1) {
          const parsed = countReader(er);
          if (parsed === null) {
            skippedReasons.push(`${item.name}（无法确认活动剩余次数）`);
            continue;
          }
          liveBattleRem = parsed;
        }
      } else if (item.source === 'regular' && QuestUtils && typeof QuestUtils.getBattleRemainCount === 'function') {
        const qr = QuestUtils.getBattleRemainCount(item.stageId);
        if (qr !== undefined && qr !== -1) {
          const parsed = countReader(qr);
          if (parsed === null) {
            skippedReasons.push(`${item.name}（无法确认关卡剩余次数）`);
            continue;
          }
          liveBattleRem = parsed;
        }
      }
      const effectiveRem =
        liveSkipRem != null && liveSkipRem >= 0 && liveBattleRem >= 0
          ? Math.min(liveSkipRem, liveBattleRem)
          : liveSkipRem != null && liveSkipRem >= 0
            ? liveSkipRem
            : liveBattleRem >= 0
              ? liveBattleRem
              : item.skipRemain;
      if (effectiveRem === 0) {
        skippedReasons.push(`${item.name}（今日剩余次数为 0）`);
        continue;
      }

      let count = effectiveRem > 0 ? Math.min(effectiveRem, maxCountPerStage) : maxCountPerStage;
      if (item.unitAp > 0) {
        const liveAp = readAP();
        if (liveAp === null) {
          abortedError = '当前 AP 未知，已停止收藏扫荡';
          skippedReasons.push(`${item.name}（${abortedError}）`);
          break;
        }
        const availAp = Math.max(0, liveAp - apReserve);
        count = Math.min(count, Math.floor(availAp / item.unitAp));
      }
      if (liveUnitTickets > 0) {
        if (options.skipTicketBudgetExhausted === true) {
          skippedReasons.push(`${item.name}（单轮扫荡券预算已耗尽）`);
          continue;
        }
        const liveTickets = readTickets();
        if (liveTickets === null) {
          skippedReasons.push(`${item.name}（无法确认扫荡券库存）`);
          continue;
        }
        const budgetLeft = ticketCap > 0 ? Math.max(0, ticketCap - ticketsSpent) : Infinity;
        const availTickets = Math.min(liveTickets, budgetLeft);
        count = Math.min(count, Math.floor(availTickets / liveUnitTickets));
      }
      const costKey = item.costItemCount > 0 ? (item.costItemKey || `${item.source}:${item.stageId}`) : '';
      if (item.costItemCount > 0) {
        const curCostOwned = remainCostItems.has(costKey) ? remainCostItems.get(costKey) : Number(item.costItemOwned) || 0;
        const byCost = Math.floor(curCostOwned / item.costItemCount);
        count = Math.min(count, byCost);
      }
      if (count <= 0) {
        skippedReasons.push(`${item.name}（AP/扫荡券/门票不足或触及预留线）`);
        continue;
      }
      if (!questDeckState(getCore(), deckId).hasCharacters) {
        abortedError = '扫荡编队状态异常或未上阵魂友，已停止收藏扫荡';
        skippedReasons.push(`${item.name}（${abortedError}）`);
        break;
      }

      let res = null;
      try {
        res = await withTimeout(
          callCbCompat(svc.skipBattle, svc, [item.stageId, deckId, count]),
          15000,
          `扫荡收藏副本 ${item.name}`
        );
      } catch (err) {
        const errMsg = (err && err.message) || String(err);
        if (operation) operation.rejected = true;
        refreshGlobalHeader();
        return {
          ok: false,
          status: 'unconfirmed',
          submittedUnknown: true,
          error: errMsg,
          skippedTotal,
          ticketsSpent,
          apSpent,
          details,
          skippedReasons: [...skippedReasons, `${item.name}（${errMsg}，在途结果未确认）`],
          summary: `扫荡收藏副本「${item.name}」异常或超时（${errMsg}），在途结果未确认，已停止以防重复提交`,
        };
      }
      const failed =
        !isServiceReplyOk(res) ||
        (res && res.errStatus != null && Number(res.errStatus) !== 0) ||
        res?.status === 'error' ||
        res?.status === 'fail' ||
        (Number.isFinite(Number(res?.code)) && Number(res.code) >= 400);
      if (failed) {
        if (operation) operation.rejected = true;
        const reason =
          (res && (res.error || res.err || res.message || (res.errorCode != null ? `错误码 ${res.errorCode}` : '') || (res.errStatus != null ? `错误状态 ${res.errStatus}` : ''))) ||
          '服务器返回失败或未确认';
        refreshGlobalHeader();
        return {
          ok: false,
          status: 'unconfirmed',
          submittedUnknown: true,
          error: String(reason),
          skippedTotal,
          ticketsSpent,
          apSpent,
          details,
          skippedReasons: [...skippedReasons, `${item.name}（${reason}，结果未确认）`],
          summary: `扫荡收藏副本「${item.name}」未确认（${reason}），已安全停止`,
        };
      }

      const usedAp = item.unitAp * count;
      const usedTickets = liveUnitTickets * count;
      if (item.costItemCount > 0 && costKey) {
        const prevCostOwned = remainCostItems.has(costKey) ? remainCostItems.get(costKey) : Number(item.costItemOwned) || 0;
        remainCostItems.set(costKey, Math.max(0, prevCostOwned - item.costItemCount * count));
      }
      skippedTotal += count;
      apSpent += usedAp;
      ticketsSpent += usedTickets;
      details.push({
        stageId: item.stageId,
        source: item.source,
        kindLabel: item.kindLabel,
        name: item.name,
        count,
        apSpent: usedAp,
        ticketsSpent: usedTickets,
      });

      if (typeof svc.getUserData === 'function') {
        await requiredSync(callCb(svc.getUserData, svc), 10000, '刷新扫荡记录').catch(() => {});
      }
    }

    const doneText = details.map((d) => `${d.name} ×${d.count}`).join('、');
    const summary =
      abortedError
        ? skippedTotal > 0
          ? `收藏扫荡中途停止（${abortedError}）：已成功扫荡 ${skippedTotal} 次（${doneText}），消耗 ${apSpent} AP / ${ticketsSpent} 扫荡券`
          : `收藏扫荡失败：${skippedReasons.slice(0, 3).join('；') || abortedError}`
        : skippedTotal > 0
          ? `收藏扫荡完成：共扫荡 ${skippedTotal} 次（${doneText}），消耗 ${apSpent} AP / ${ticketsSpent} 扫荡券`
          : `未执行收藏扫荡：${skippedReasons.slice(0, 3).join('；') || '无可扫荡项'}`;
    return {
      ok: !abortedError,
      error: abortedError || '',
      skippedTotal,
      ticketsSpent,
      apSpent,
      details,
      skippedReasons,
      summary,
    };
  }

  function resolveStageBattleRemainCount(stageModel, questModel, stageMaster, userQuestModel, stageId, isEvent = false) {
    const pickInt = (v) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      return Number.isSafeInteger(n) && n >= 0 ? n : null;
    };
    const fromBoost = pickInt(safeCall(stageModel, 'getBoostBattleRemainCount', null, userQuestModel));
    if (fromBoost !== null) return fromBoost;
    const fromQuest = stageId ? pickInt(safeCall(questModel, 'getStageRemainCount', null, stageId)) : null;
    if (fromQuest !== null) return fromQuest;
    if (stageId) {
      if (isEvent) {
        const EventQuestUtils = req('EventQuestUtils');
        const fromEventUtils = EventQuestUtils && typeof EventQuestUtils.getStageRemainCount === 'function'
          ? pickInt(EventQuestUtils.getStageRemainCount(stageId))
          : null;
        if (fromEventUtils !== null) return fromEventUtils;
      } else {
        const QuestUtils = req('QuestUtils');
        const fromQuestUtils = QuestUtils && typeof QuestUtils.getBattleRemainCount === 'function'
          ? pickInt(QuestUtils.getBattleRemainCount(stageId))
          : null;
        if (fromQuestUtils !== null) return fromQuestUtils;
      }
    }
    const maxBattle = pickInt(safeCall(stageMaster, 'getMaxBattleCount', null));
    if (maxBattle !== null && maxBattle > 0) {
      if (!userQuestModel) return null;
      const todayClear = pickInt(safeCall(userQuestModel, 'getTodayClearCount', null));
      if (todayClear !== null) return Math.max(0, maxBattle - todayClear);
      const todayBattle = pickInt(safeCall(userQuestModel, 'getTodayBattleCount', null));
      if (todayBattle !== null) return Math.max(0, maxBattle - todayBattle);
      const todayPlay = pickInt(safeCall(userQuestModel, 'getTodayPlayCount', null));
      if (todayPlay !== null) return Math.max(0, maxBattle - todayPlay);
    }
    return null;
  }

  async function launchQuestStageBattle({
    core,
    service,
    questModel,
    stageMaster,
    userQuestModel = null,
    eventName = '',
    apReserve = 0,
    isEvent,
    deckStrategy,
    fixedDeckId,
    pushFriendAttr = 0,
    useApPotion,
    apLimitedOnly = false,
    maxApPotions,
    apBoostMultiplier = 1,
    GuestMasterUtils,
    CampaignUtils,
    SceneConst,
    GameConst,
    UserUtils,
  }) {
    const stageId = stageMaster.getStageId();
    const stageName = [eventName, stageMaster.getName()].filter(Boolean).join(' · ');

    if (hasResumableBattleSession(core)) {
      return {
        action: 'blocked',
        summary: '检测到游戏内存在未结束的战斗会话，请先在游戏内继续或结算后再推进关卡（如当前画面黑屏，请先点顶栏「刷新」重进游戏再继续/结算）',
      };
    }
    await waitNotTransitioning();
    if (getCurrentPlace(getCore()).key === SceneConst.ROOT_NAME.BATTLE) {
      return {
        action: 'blocked',
        summary: '当前仍处于战斗画面，请等待战斗结算完成后再推进下一关',
      };
    }

    if (typeof stageMaster.getCostItemCount === 'function' && stageMaster.getCostItemCount() > 0) {
      const owned = core.ItemUtils.getItemCountByTypeAndId(stageMaster.getCostItemType(), stageMaster.getCostItemId()) || 0;
      if (owned < stageMaster.getCostItemCount()) {
        return {
          action: 'blocked',
          summary: `关卡「${stageName}」所需门票道具不足 (${owned}/${stageMaster.getCostItemCount()})，停止推图`,
        };
      }
    }

    const rate = !isEvent && CampaignUtils
      ? CampaignUtils.getMaxRateByStageAndCampaignType(stageMaster, questModel, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
      : 1;
    const apNeeded = Math.ceil(stageMaster.getStamina() * (rate !== undefined ? rate : 1));
    const required = apNeeded + apReserve;
    if (!Number.isSafeInteger(required) || required < 0) return {action:'blocked',summary:'关卡体力消耗异常'};
    let apPotionsUsed = 0;
    const potionItems = [];

    if (stopRequested) {
      return { action: 'stopped', apPotionsUsed, potionItems, summary: '已按请求停止自动推图' };
    }

    try {
      if (typeof service.startBattle !== 'function' || (service.startBattle.length > 0 && service.startBattle.length < 5)) {
        return { action: 'blocked', apPotionsUsed, potionItems, summary: '无法确认开战接口参数，未出击' };
      }
      const supportsLapsArg = service.startBattle.length !== 5;

      const stageModel = await requiredReadSyncRetry(() => callCb(service.getStageData, service, stageId), 15000, `读取关卡详情 ${stageName}`);
      if (stopRequested) {
        return { action: 'stopped', apPotionsUsed, potionItems, summary: '已按请求停止自动推图' };
      }
      if (!validStageDetail(stageModel, stageId) ||
          (stageMaster.getCostItemCount?.() > 0 && !(core.ItemUtils.getItemCountByTypeAndId(
            stageMaster.getCostItemType(), stageMaster.getCostItemId()) >= stageMaster.getCostItemCount()))) {
        return { action: 'blocked', apPotionsUsed, potionItems, summary: '关卡或门票状态异常，未发起战斗' };
      }
      if (safeCall(stageModel, 'isBattleLimit', false)) {
        const remBattle = resolveStageBattleRemainCount(stageModel, questModel, stageMaster, userQuestModel, stageId, isEvent);
        if (remBattle === null || !Number.isSafeInteger(Number(remBattle)) || Number(remBattle) <= 0) {
          return {
            action: 'blocked',
            apPotionsUsed,
            potionItems,
            summary: `关卡「${stageName}」今日挑战次数已用完或无法核实`,
          };
        }
      }

      let deckChoice;
      try {
        deckChoice = pickDeckForBattle(core, stageModel, deckStrategy, fixedDeckId, false);
      } catch (deckErr) {
        return { action: 'blocked', apPotionsUsed, potionItems, summary: (deckErr && deckErr.message) || '推图编队不可用，已停止' };
      }
      if (deckStrategy === 'fixed' && fixedDeckId && deckChoice.deckId !== fixedDeckId) {
        return { action: 'blocked', apPotionsUsed, potionItems, summary: '未能使用指定推图队，已停止' };
      }
      const friendPool =
        (stageModel && Array.isArray(stageModel.friends) && stageModel.friends.length > 0 && stageModel.friends) ||
        (questModel && Array.isArray(questModel.friends) && questModel.friends.length > 0 && questModel.friends) ||
        [];
      const friendAttr = Number(pushFriendAttr) || deckChoice.deckAttr || deckChoice.counterAttr || 0;
      const friendChoice = pickBestFriendSummon(friendPool, friendAttr);
      const guestId = GuestMasterUtils && typeof GuestMasterUtils.resolveGuestIdByStageModel === 'function'
        ? GuestMasterUtils.resolveGuestIdByStageModel(stageModel) || 0
        : 0;

      const bType = stageModel && stageModel.getBattleType ? stageModel.getBattleType() : GameConst.BATTLE_TYPE.QUEST;
      const isScoreAttack =
        bType === GameConst.BATTLE_TYPE.EVENT_SCORE_ATTACK ||
        bType === GameConst.BATTLE_TYPE.EVENT_SIN_SCORE_ATTACK_V2;

      if (!isScoreAttack) {
        closeSafePopups(true);
        const initLive = getCore();
        if (stopRequested || !questSceneReady(initLive, getCurrentPlace(initLive)) || findActiveQuestResults(initLive).length) {
          return {
            action: 'blocked',
            apPotionsUsed,
            potionItems,
            summary: `${isEvent ? '活动' : '关卡'}场景尚未就绪或上一场结算弹窗未关闭，已安全停止出击`,
          };
        }
      }

      if (UserUtils.getUserBasicData().getCurrentStamina() < required) {
        if (useApPotion && maxApPotions > 0 && !stopRequested) {
          const rec = await recoverApIfNeeded(required, maxApPotions, (cnt, label) => {
            apPotionsUsed += cnt;
            potionItems.push(label);
          }, Boolean(apLimitedOnly));
          if (rec && (rec.unconfirmed || rec.submittedUnknown)) {
            return {
              action: 'unconfirmed',
              apPotionsUsed,
              potionItems,
              submittedUnknown: true,
              summary: '自动推图补药后库存/AP尚未同步，已停止并锁定配额待核对',
            };
          }
        }
        if (stopRequested) {
          return { action: 'stopped', apPotionsUsed, potionItems, summary: '已按请求停止自动推图' };
        }
        if (UserUtils.getUserBasicData().getCurrentStamina() < required) {
          return {
            action: 'blocked',
            apPotionsUsed,
            potionItems,
            summary: `体力不足（关卡「${stageName}」需 ${apNeeded} AP${apReserve ? '，预留 ' + apReserve : ''}，当前 ${UserUtils.getUserBasicData().getCurrentStamina()} AP）`,
          };
        }
      }

      if (stopRequested) {
        return { action: 'stopped', apPotionsUsed, potionItems, summary: '已按请求停止自动推图' };
      }

      const preStartBlock = getBlockedBattleStateReason(getCore());
      if (preStartBlock) {
        return { action: 'blocked', apPotionsUsed, potionItems, summary: preStartBlock };
      }

      // Compute safe native AP-boost laps (auto-downgrades by current AP; never exceeds legal limit)
      let boostPlan = computeQuestApBoostLaps({
        core,
        stageMaster,
        stageModel,
        questModel,
        userQuestModel,
        isEvent,
        unitAp: apNeeded,
        apReserve,
        desiredMult: isScoreAttack || !supportsLapsArg ? 1 : apBoostMultiplier,
        currentStamina: UserUtils.getUserBasicData().getCurrentStamina(),
        GameConst,
        CampaignUtils,
      });

      if (!isScoreAttack && useApPotion && maxApPotions > apPotionsUsed && boostPlan.targetLaps > boostPlan.laps && !stopRequested) {
        const wantAp = apNeeded * (boostPlan.targetLaps + 1) + apReserve;
        const recBoost = await recoverApIfNeeded(wantAp, maxApPotions - apPotionsUsed, (cnt, label) => {
          apPotionsUsed += cnt;
          potionItems.push(label);
        }, Boolean(apLimitedOnly));
        if (recBoost && (recBoost.unconfirmed || recBoost.submittedUnknown)) {
          return {
            action: 'unconfirmed',
            apPotionsUsed,
            potionItems,
            submittedUnknown: true,
            summary: '自动推图补药后库存/AP尚未同步，已停止并锁定配额待核对',
          };
        }
        if (stopRequested) {
          return { action: 'stopped', apPotionsUsed, potionItems, summary: '已按请求停止自动推图' };
        }
        boostPlan = computeQuestApBoostLaps({
          core,
          stageMaster,
          stageModel,
          questModel,
          userQuestModel,
          isEvent,
          unitAp: apNeeded,
          apReserve,
          desiredMult: apBoostMultiplier,
          currentStamina: UserUtils.getUserBasicData().getCurrentStamina(),
          GameConst,
          CampaignUtils,
        });
      }

      const laps = supportsLapsArg ? boostPlan.laps : 0;
      const totalApNeeded = apNeeded * (laps + 1);
      if (UserUtils.getUserBasicData().getCurrentStamina() < totalApNeeded + apReserve) {
        return {
          action: 'blocked',
          apPotionsUsed,
          potionItems,
          summary: `体力不足（关卡「${stageName}」需 ${totalApNeeded} AP，当前 ${UserUtils.getUserBasicData().getCurrentStamina()} AP）`,
        };
      }
      if (stageMaster.getCostItemCount?.() > 0) {
        const ownedCost = core.ItemUtils.getItemCountByTypeAndId(stageMaster.getCostItemType(), stageMaster.getCostItemId()) || 0;
        if (ownedCost < stageMaster.getCostItemCount() * (laps + 1)) {
          return { action: 'blocked', apPotionsUsed, potionItems, summary: `门票不足，未发起战斗` };
        }
      }

      const effectiveMult = laps + 1;

      // The scene may have changed during the asynchronous stage/party/AP checks (e.g. first-clear / level-up popups).
      if (!isScoreAttack) {
        const settleDeadline = Date.now() + 3000;
        while (!stopRequested && Date.now() < settleDeadline) {
          closeSafePopups(true);
          const liveChk = getCore();
          if (questSceneReady(liveChk, getCurrentPlace(liveChk)) && !findActiveQuestResults(liveChk).length) {
            break;
          }
          await sleep(300);
        }
        const live = getCore();
        if (stopRequested || !questSceneReady(live, getCurrentPlace(live)) || findActiveQuestResults(live).length) {
          return { action: 'blocked', apPotionsUsed, potionItems, summary: `${isEvent ? '活动' : '关卡'}场景尚未就绪或上一场结算弹窗未关闭，已安全停止出击` };
        }
      }
      const liveBeforeSubmit = getCore();
      const remaining = safeCall(stageModel, 'isBattleLimit', false)
        ? resolveStageBattleRemainCount(stageModel, questModel, stageMaster, userQuestModel, stageId, isEvent) : laps + 1;
      if (!(Number(remaining) >= laps + 1) || liveBeforeSubmit.sceneMgr !== core.sceneMgr || liveBeforeSubmit.dao !== core.dao ||
          !(UserUtils.getUserBasicData().getCurrentStamina() >= totalApNeeded + apReserve) ||
          (stageMaster.getCostItemCount?.() > 0 && !(core.ItemUtils.getItemCountByTypeAndId(
            stageMaster.getCostItemType(), stageMaster.getCostItemId()) >= stageMaster.getCostItemCount() * (laps + 1)))) {
        return { action: 'blocked', apPotionsUsed, potionItems, summary: '出击前场景、次数、体力或门票发生变化，已停止' };
      }
      if (isEvent) {
        const EventQuestUtils = req('EventQuestUtils');
        if (EventQuestUtils && typeof EventQuestUtils.isOpeningByStageId === 'function' && EventQuestUtils.isOpeningByStageId(stageId) === false) {
          return { action: 'blocked', apPotionsUsed, potionItems, summary: `活动关卡「${stageName}」已关闭，已停止出击` };
        }
        const EventMasterUtils = req('EventMasterUtils');
        if (EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function') {
          const avail = EventMasterUtils.getMainMasterAvailable() || [];
          const sEvId = Number(safeCall(stageMaster, 'getEventId', 0)) || 0;
          const sWorldId = Number(safeCall(stageMaster, 'getWorldId', 0)) || 0;
          const stillOpen = sEvId > 0
            ? avail.some((ev) => Number(safeCall(ev, 'getEventId', 0)) === sEvId)
            : sWorldId > 0
              ? avail.some((ev) => typeof ev.getWorldId !== 'function' || Number(ev.getWorldId()) === sWorldId)
              : avail.length > 0;
          if (!stillOpen) {
            return { action: 'blocked', apPotionsUsed, potionItems, summary: `活动「${eventName || stageName}」已结束，已停止出击` };
          }
        }
      }
      const epoch = stopEpoch;
      const fp = computeAccountFingerprint(core.basic);
      const battlePollId = `q_${++questPollSeq}_${stageId}`;
      const scope = beginBattleDiag(battlePollId);
      const unconfirmed = reason => ({
        action: 'unconfirmed', stageId, stageName, apPotionsUsed, potionItems,
        summary: `关卡「${stageName}」${reason}，已停止连战，请核对 AP 并在游戏内继续或结算原战斗，勿重复出击`,
      });
      let battleStage;
      try {
        battleStage = await withTimeout(
          startQuestBattle(service, [
            stageId, deckChoice.deckId, isScoreAttack ? '' : friendChoice.friendUserCd,
            isScoreAttack ? '' : friendChoice.friendSummonCd, ...(supportsLapsArg ? [laps] : []),
          ]), 20000, `进入关卡 ${stageName}`
        );
      } catch (err) {
        recordDiagError('start', err, scope);
        return unconfirmed('开战请求未确认');
      }
      try {
        const problem = questBattleReplyProblem(battleStage, stageId, GameConst.BATTLE_TYPE);
        if (problem) return unconfirmed(problem);
      } catch {
        return unconfirmed('开战回执不可读');
      }
      if (stopRequested || epoch !== stopEpoch) {
        return { action: 'stopped', lateAccepted: true, stageId, stageName, apCost: totalApNeeded, apBoostMult: effectiveMult,
          apPotionsUsed, potionItems, summary: `关卡「${stageName}」开战已受理，已停止自动操作，请在游戏内接管或结算` };
      }
      try {
        await waitNotTransitioning();
        const live = getCore();
        if (stopRequested || epoch !== stopEpoch || !live.ready || !live.scene || !live.basic ||
            !getCurrentPlace(live).inGame || core.dao !== live.dao || core.sceneMgr !== live.sceneMgr ||
            fp !== computeAccountFingerprint(live.basic) || connectionIssue(live) ||
            findActiveQuestResults(live).length || hasQuestRewardPopup(live)) {
          return unconfirmed('开战后账号、画面或结算状态变化');
        }
        const session = live.dao.BattleSession;
        const sessionStage = session?.stageId ?? safeCall(session, 'getStageId', null);
        const sessionType = session?.battleType ?? safeCall(session, 'getBattleType', null);
        const type = battleStage.battleType ?? safeCall(battleStage, 'getBattleType', bType);
        const types = GameConst.BATTLE_TYPE;
        if (session && hasResumableBattleSession(live) && (
            (sessionStage != null && String(sessionStage) !== String(stageId)) ||
            (sessionType != null && (sessionType === types.RAID || sessionType === types.EVENT_RAID ||
              (battleStage.battleType != null && sessionType !== type))))) {
          return unconfirmed('开战后战斗会话与目标关卡不一致');
        }
        const params = { stageModel: battleStage, deckId: deckChoice.deckId, guestId };
        const exit = questExitFor(battlePollId, stageId);
        exit.fp = fp;
        exit.epoch = epoch;
        const alreadyEntered = live.sceneMgr._currentRootName === SceneConst.ROOT_NAME.BATTLE;
        if (alreadyEntered && (!hasResumableBattleSession(live) || String(sessionStage) !== String(stageId))) {
          return unconfirmed('无法核实当前战斗会话');
        }
        if (!alreadyEntered) {
          const ButtonUtils = req('ButtonUtils');
          try { ButtonUtils?.enableAllButtons?.(); } catch {}
          markCurrentSceneResultsStale(live);
          transitionQuestScene(live, params, false, scope);
          if (!isScoreAttack && fp && live.dao.BattleSession && !questLoaderProbe(live, stageId).pending) {
            exit.launch = { epoch, fp, params, type, scope, session: live.dao.BattleSession,
              dao: live.dao, manager: live.sceneMgr, missingSince: null, retried: false };
          }
        }
      } catch (err) {
        recordDiagError('transSync', err, scope);
        return unconfirmed('开战后无法确认场景切换');
      }

      return {
        action: 'battle_started',
        battlePollId,
        stageId,
        stageName,
        isEvent: Boolean(isEvent),
        apCost: totalApNeeded,
        apBoostLaps: laps,
        apBoostMult: effectiveMult,
        apPotionsUsed,
        potionItems,
        deckNote: deckChoice.note,
        friendName: friendChoice.friendName,
      };
    } catch (err) {
      const itemsNote = potionItems.length ? `（${potionItems.join('、')}）` : '';
      const spentNote = apPotionsUsed > 0 ? `；异常前已确认用药：AP×${apPotionsUsed}${itemsNote}` : '';
      throw new Error(`${(err && err.message) || err}${spentNote}`);
    }
  }

  /**
   * ============================================================================
   * MODULE 4: Regular & Event RAID Auto-Farm (Fixed v2.1)
   * ============================================================================
   */
  // Only one attempt per room in a game frame, including the final reward sweep.
  // A lost receipt is ambiguous: never replay the request against a stale list.
  const raidClaims = new WeakMap();
  function assertRaidLobbyReady() {
    const live = getCore();
    const fatal = detectFatalTitlePopup(live);
    if (fatal) throw new Error(fatal.text);
    const issue = connectionIssue(live);
    if (issue) throw new Error(issue.reason);
    const place = getCurrentPlace(live);
    const session = live.dao?.BattleSession;
    if (!live.ready || !live.basic || !place.inGame || place.key === 'BATTLE' ||
        live.sceneMgr?.isDuringTransition?.() || (session && session.canResume?.() !== false)) {
      throw new Error('RAID 场景或上一场战斗尚未释放，已暂停，请核对战况');
    }
  }

  function distinctResults(list) {
    const unique = new Map();
    for (const item of list || []) {
      const cd = item?.raidCd;
      if (!cd || !['number','string'].includes(typeof cd)) throw new Error('缺少 RAID 房间编号，停止领奖');
      unique.set(String(cd), item);
    }
    return [...unique.values()];
  }

  function scopedRaidResults(list, events, options) {
    if (!options.raidEventId) return distinctResults(list);
    const target = events.find(e => Number(e.getEventId()) === Number(options.raidEventId));
    if (!target) return [];
    const utils = req('EventRaidUtils');
    return distinctResults((list || []).filter(item => {
      if (Number(item?.eventId) > 0) return Number(item.eventId) === Number(options.raidEventId);
      const id = item?.stageId || item?.getStageId?.();
      return id && matchesRaidEvent(utils?.getRaidStageMaster?.(id), target);
    }));
  }

  async function receiveRaidOnce(service, item) {
    assertRaidLobbyReady();
    let seen = raidClaims.get(service);
    if (!seen) raidClaims.set(service, seen = new Set());
    const cd = String(item.raidCd);
    if (seen.has(cd)) throw new Error('RAID 结算列表仍包含已请求的房间，已拦截重复领奖，请核对战果');
    seen.add(cd);
    if (seen.size > 512) seen.delete(seen.values().next().value);
    const receipt = await withTimeout(writeCb(service.receiveResult, service, item.raidCd), 12000, '领取已结束的 RAID 报酬');
    const fatal = detectFatalTitlePopup(getCore());
    if (fatal) throw new Error(fatal.text);
    if (!isServiceReplyOk(receipt) || (receipt.errStatus != null && Number(receipt.errStatus) !== 0)) {
      throw new Error('未确认 RAID 领奖回执，已停止，不会重复领取');
    }
    return receipt;
  }

  async function raidNextStep(options = {}, budgetState = {}) {
    if (stopRequested) return { action: 'stopped' };
    const issue = connectionIssue(getCore());
    if (issue?.status === 'disconnected' || issue?.status === 'title') return {action:'disconnected',summary:issue.reason};
    if (issue) throw new Error(issue.reason);
    await ensureInGame({ requireInGame: true });
    await waitNotTransitioning();
    assertRaidPage();
    if (stopRequested) {
      return { action: 'stopped', summary: '已按请求停止 RAID 扫描' };
    }
    await settleHomePopups(5000, true);
    if (stopRequested) {
      return { action: 'stopped', summary: '已按请求停止 RAID 扫描' };
    }
    assertRaidPage();

    const core = getCore();
    const { Singleton, SingletonConst, SceneConst, GameConst, UserUtils, ItemUtils } = core;
    const RaidUtils = req('RaidUtils');
    const EventRaidUtils = req('EventRaidUtils');
    const CampaignUtils = req('CampaignUtils');
    const StoryMasterUtils = req('StoryMasterUtils');
    const StoryUtils = req('StoryUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const ButtonUtils = req('ButtonUtils');
    const LoadingUtils = req('LoadingUtils');

    const requestedCat = options.raidCategory || 'auto'; // 'auto' | 'event' | 'regular'
    const raidMode = options.raidMode || 'rescue'; // 'rescue' | 'host' | 'both'
    const targetRaidEventId = Number(options.raidEventId) || 0;
    const rawRaidEvents = getActiveRaidEvents(core);
    const activeRaidEvents =
      requestedCat === 'event' && targetRaidEventId > 0
        ? rawRaidEvents.filter((e) => e && typeof e.getEventId === 'function' && Number(e.getEventId()) === targetRaidEventId)
        : rawRaidEvents;

    let isEventRaid = false;
    let fallbackTip = '';
    if (requestedCat === 'auto') {
      isEventRaid = activeRaidEvents.length > 0;
    } else if (requestedCat === 'event') {
      if (activeRaidEvents.length > 0) {
        isEventRaid = true;
      } else {
        return {
          action: 'blocked',
          summary: targetRaidEventId > 0
            ? '所选活动 RAID 未开放或已结束，已安全停止（不切换常驻）。'
            : '当前无开放的活动 RAID，已安全停止（不自动切换常驻；如需常驻请改选「常驻」或「智能」）。',
        };
      }
    } else {
      isEventRaid = false;
    }

    const raidService = Singleton[isEventRaid ? SingletonConst.SERVICE_EVENT_RAID : SingletonConst.SERVICE_RAID];
    const rUtils = isEventRaid ? EventRaidUtils : RaidUtils;
    if (!raidService || !rUtils) {
      throw new Error(isEventRaid ? '活动 RAID 服务未就绪' : '常驻 RAID 服务未就绪');
    }

    if (!isEventRaid && !isRegularRaidReleased(core)) {
      return { action: 'blocked', summary: '当前账号等级或主线进度尚未解锁常驻 RAID 功能' };
    }

    // Wait for RaidRescueWindow.onLoad() after battle exit before calling getUserData/getList
    await waitRaidLobbySettled();
    if (stopRequested) {
      return { action: 'stopped', summary: '已按请求停止 RAID 同步' };
    }
    assertRaidPage();

    // Sync RAID user progress (UserRegularRaids / UserEventRaids)
    if (typeof raidService.getUserData === 'function') {
      try {
        await requiredSync(callCb(raidService.getUserData, raidService), 12000, '同步 RAID 挑战记录');
      } catch (err) {
        if (options.recoverRead && /同步 RAID 挑战记录.*超时|ERR_NETWORK|ECONNRESET/i.test(err.message) && !detectFatalTitlePopup(getCore())) {
          return {action:'disconnected',summary:'同步 RAID 挑战记录时网络无响应'};
        }
        throw err;
      }
      assertRaidPage();
      if (stopRequested) {
        return { action: 'stopped', summary: '已按请求停止 RAID 同步' };
      }
    }

    // 1) Resume active Raid BattleSession if one is suspended in DAO.BattleSession
    const syncFatal = detectFatalTitlePopup(getCore());
    if (syncFatal) throw new Error(syncFatal.text);
    if (getCurrentPlace(getCore()).key === 'BATTLE') throw new Error('仍处于战斗中，禁止重复恢复 RAID');
    const existingSession = core.dao.BattleSession;
    if (existingSession && typeof existingSession.canResume === 'function' && existingSession.canResume()) {
      if (options.eventHubOnly) return { action: 'blocked', summary: '仍有未结束的战斗，请先在游戏内完成结算再开始活动 RAID' };
      const sType = existingSession.getBattleType();
      if (sType === GameConst.BATTLE_TYPE.RAID || sType === GameConst.BATTLE_TYPE.EVENT_RAID) {
        if (requestedCat === 'event' && sType !== GameConst.BATTLE_TYPE.EVENT_RAID) {
          return { action: 'blocked', summary: '当前存在未结束的常驻 RAID 战斗会话，与所选活动 RAID 模式不符，请先在游戏内结算' };
        }
        if (requestedCat === 'regular' && sType !== GameConst.BATTLE_TYPE.RAID) {
          return { action: 'blocked', summary: '当前存在未结束的活动 RAID 战斗会话，与所选常驻 RAID 模式不符，请先在游戏内结算' };
        }
        if (sType === GameConst.BATTLE_TYPE.EVENT_RAID) {
          const matchingEvents = activeRaidEvents.filter((e) => !targetRaidEventId || (e && typeof e.getEventId === 'function' && Number(e.getEventId()) === targetRaidEventId));
          if (matchingEvents.length === 0) {
            return { action: 'blocked', summary: '未结束的活动 RAID 所属活动已结束或与目标活动不符，已安全停止' };
          }
        }
        const resumeSvc = Singleton[sType === GameConst.BATTLE_TYPE.EVENT_RAID ? SingletonConst.SERVICE_EVENT_RAID : SingletonConst.SERVICE_RAID];
        const resumeRaidCd = typeof existingSession.getRaidCd === 'function' ? existingSession.getRaidCd() : null;
        if (!resumeSvc || !resumeRaidCd) {
          return { action: 'blocked', summary: '当前 RAID 战斗会话缺少房间号或服务未就绪，已安全停止' };
        }
        await settleHomePopups(4000, true);
        if (stopRequested) {
          return { action: 'stopped', summary: '已按请求停止恢复 RAID 战斗' };
        }
        const preResumeCore = getCore();
        const preResumeFatal = detectFatalTitlePopup(preResumeCore);
        if (preResumeFatal) throw new Error(preResumeFatal.text);
        if (findActiveLoginBonusNode(preResumeCore.scene) || getActivePopups(preResumeCore).length > 0) {
          return {
            action: 'blocked',
            summary: '游戏内仍有未关闭的登录或提示弹窗，请先关闭后再继续 RAID（避免触发数据不一致）',
          };
        }
        const resumeFp = computeAccountFingerprint(core.basic);
        const resumeRes = await withTimeout(
          submitNative((resolve, reject) => {
            try {
              resumeSvc.resumeBattle(resumeRaidCd, (errStatus, stageModel, joinedUsers, actionLogs) => {
                resolve({ errStatus, stageModel, joinedUsers, actionLogs });
              });
            } catch (err) {
              reject(err);
            }
          }, 'resume'),
          15000,
          '恢复未结束的 RAID 战斗'
        );

        if (stopRequested) {
          return { action: 'stopped', summary: '已按请求停止恢复 RAID 战斗' };
        }

        const resumeFatal = detectFatalTitlePopup(getCore());
        if (resumeFatal) throw new Error(resumeFatal.text);
        const sessionStageId = existingSession.getStageId?.() ?? existingSession.stageId;
        if (!resumeRes.errStatus && isServiceReplyOk(resumeRes.stageModel) &&
            (sessionStageId == null || validStageDetail(resumeRes.stageModel, sessionStageId))) {
          await waitNotTransitioning();
          const live = getCore();
          if (stopRequested) {
            return { action: 'stopped', summary: '已按请求停止恢复 RAID 战斗' };
          }
          if (!live.ready || !live.basic || !getCurrentPlace(live).inGame || live.dao !== core.dao || live.sceneMgr !== core.sceneMgr ||
              resumeFp !== computeAccountFingerprint(live.basic) || connectionIssue(live)) {
            throw new Error('恢复 RAID 后账号或场景状态变化，已阻止切入战斗');
          }
          const alreadyEntered = live.sceneMgr._currentRootName === SceneConst.ROOT_NAME.BATTLE;
          if (!alreadyEntered) {
            if (ButtonUtils && ButtonUtils.enableAllButtons) ButtonUtils.enableAllButtons();
            if (LoadingUtils && LoadingUtils.forceActiveLoading) LoadingUtils.forceActiveLoading(GameConst.LOADING_TYPE.SIMPLE, false);
            const pendingTrans = live.sceneMgr.transition(
              SceneConst.ROOT_NAME.BATTLE,
              SceneConst.WINDOW_NO.TOP,
              false,
              getFullAutoBattleParams({
                stageModel: resumeRes.stageModel,
                joinedUsers: resumeRes.joinedUsers || [],
                actionLogs: resumeRes.actionLogs || [],
                autoRescueType: options.raidAutoRescue !== false ? GameConst.AUTO_RESCUE_TYPE.ON : GameConst.AUTO_RESCUE_TYPE.OFF,
              }),
              undefined,
              true
            );
            if (pendingTrans && typeof pendingTrans.catch === 'function') pendingTrans.catch(() => {});
          }
          return {
            action: 'battle_started',
            isEventRaid: sType === GameConst.BATTLE_TYPE.EVENT_RAID,
            stageName: '恢复进行中的 RAID 战斗',
            isResume: true,
            room: roomKey(resumeRaidCd),
            stageId: resumeRes.stageModel.stageId,
            fallbackTip,
          };
        }
        throw new Error('未能确认已有 RAID 战斗状态，已保留原战斗记录');
      }
      return {
        action: 'blocked',
        summary: '检测到游戏内存在未结束的非 RAID 战斗会话，请先在游戏内完成或退出该战斗后再刷 RAID（避免触发数据不一致）',
      };
    }

    // 2) Visually enter the RAID Rescue lobby if currently on HOME / other non-RAID screen so user sees the jump!
    await waitNotTransitioning();
    const curPlace = getCurrentPlace(getCore());
    const R = SceneConst.ROOT_NAME;
    const W = SceneConst.WINDOW_NO;
    if (curPlace.key === R.BATTLE) {
      return {
        action: 'blocked',
        summary: '当前仍停留在战斗画面，请等待战斗结算退出后再继续 RAID',
      };
    }
    // RaidRescueWindow.onLoad reads the filter immediately on transition.
    // Filter difficulties against this client's actually supported Raid difficulties (avoids TW "资料无效" on JP-only IDs like 41/60)
    const requestedDiffs = Array.isArray(options.raidDifficulties) && options.raidDifficulties.length > 0
      ? options.raidDifficulties.map(Number)
      : [10, 20, 30, 40, 41, 50, 60];
    const knownDiffSet = new Set();
    if (isEventRaid) {
      for (const d of eventRaidLevels(core, activeRaidEvents)) knownDiffSet.add(d);
      if (!knownDiffSet.size) return { action: 'blocked', summary: '当前活动暂无开放的 RAID 难度，请刷新活动列表' };
    } else {
      for (const sm of core.dao.RaidStageMasters || []) {
        const d = Number(safeCall(sm, 'getDifficulty', 0));
        if (d > 0) knownDiffSet.add(d);
      }
      for (const v of Object.values(GameConst.RAID_DIFFICULTY || {})) {
        if (Number(v) > 0) knownDiffSet.add(Number(v));
      }
    }
    const targetRaidStageId = Number(options.raidTargetStageId) || 0;
    const difficulties =
      knownDiffSet.size > 0
        ? requestedDiffs.filter((d) => knownDiffSet.has(d))
        : requestedDiffs;
    if (!(targetRaidStageId > 0) && knownDiffSet.size > 0 && difficulties.length === 0) {
      return {
        action: 'blocked',
        summary: '所选 RAID 难度在当前区服或活动下不可用，已安全停止（避免误打其他难度）',
      };
    }
    const effectiveDiffs = difficulties.length > 0 ? difficulties : (knownDiffSet.size > 0 ? [...knownDiffSet] : requestedDiffs);

    const rescueSource = options.eventHubOnly && raidMode === 'host' ? 'all' : options.raidRescueSource || 'all';
    const RT = GameConst.RESCUE_TYPE || {};
    const rawRescueTypes =
      rescueSource === 'guild'
        ? [RT.GUILD]
        : rescueSource === 'friend'
          ? [RT.FRIEND]
          : [RT.ALL, RT.FRIEND, RT.GUILD];
    const rescueTypes = rawRescueTypes.filter((v) => v !== undefined && v !== null);

    const filterKey = isEventRaid ? SingletonConst.EVENT_RAID_APPEAR_FILTER : SingletonConst.REGULAR_RAID_APPEAR_FILTER;
    const followGameBossFilter = options.raidFollowGameBossFilter !== false;
    const prevFilter = filterKey && Singleton[filterKey] && typeof Singleton[filterKey] === 'object' ? Singleton[filterKey] : {};
    let preservedEnemyIds =
      followGameBossFilter && Array.isArray(prevFilter.enemyIds) && prevFilter.enemyIds.length > 0
        ? prevFilter.enemyIds.slice()
        : [];
    if (options.eventHubOnly && raidMode !== 'host' && rescueSource !== 'all' && (!filterKey || !rescueTypes.length)) {
      return { action: 'blocked', summary: '当前游戏无法识别所选救援来源' };
    }
    if (preservedEnemyIds.length && typeof rUtils.getEnemyFiltersInOpen === 'function') {
      let available = new Set();
      try {
        const openFilters = rUtils.getEnemyFiltersInOpen() || [];
        available = new Set(
          openFilters
            .map((m) => Number(safeCall(m, 'getEnemyId', 0)))
            .filter((id) => Number.isFinite(id) && id > 0)
        );
      } catch {}
      if (isEventRaid) {
        // Event RAID has no multi-boss filter UI; if the game populated enemyIds when entering the lobby,
        // never deadlock on resume—only prune stale IDs when open filter IDs are actually known.
        if (available.size > 0) {
          preservedEnemyIds = preservedEnemyIds.filter((id) => available.has(Number(id)));
        }
      } else if (available.size > 0 && preservedEnemyIds.some((id) => !available.has(Number(id)))) {
        return { action: 'blocked', summary: '游戏中的 RAID 首领筛选已过期，请重新选择首领' };
      }
    }
    function applyRaidFilter() {
      if (!filterKey) return;
      Singleton[filterKey] = {
        ...prevFilter,
        difficulties: effectiveDiffs,
        rescueTypes,
        enemyIds: preservedEnemyIds,
        sortType: prevFilter.sortType != null ? prevFilter.sortType : 0,
        sortOrder: prevFilter.sortOrder != null ? prevFilter.sortOrder : 1,
      };
    }

    applyRaidFilter();
    let transitionedLobby = false;
    if (isEventRaid) {
      const evId = activeRaidEvents[0].getEventId();
      if (curPlace.key !== R.EVENT && curPlace.key !== R.BATTLE) {
        await safeSceneTransition(R.EVENT, W.EVENT.RAID_RESCUE, true, { eventId: evId });
        transitionedLobby = true;
      }
    } else if (curPlace.key !== R.RAID && curPlace.key !== R.BATTLE) {
      await safeSceneTransition(R.RAID, W.RAID.RAID_RESCUE, true);
      transitionedLobby = true;
    }
    if (transitionedLobby && !stopRequested) {
      // Wait for RaidRescueWindow.onLoad initial getList() to settle so our getList() does not collide
      await sleep(1000);
      await waitRaidLobbySettled();
      if (isClientLoading()) throw new Error('RAID 大厅仍在加载，已停止重复刷新');
    }
    if (stopRequested) {
      return { action: 'stopped', summary: '已按请求停止 RAID 扫描' };
    }

    assertRaidLobbyReady();
    if (transitionedLobby) applyRaidFilter();
    // This call is a list read. Never extend this retry path to a purchase, reward or entry.
    let listModel;
    try {
      assertRaidLobbyReady();
      listModel = await withTimeout(callCb(raidService.getList, raidService), 15000, '刷新 RAID 列表');
    } catch (err) {
      if (options.recoverRead && /刷新 RAID 列表.*超时|ERR_NETWORK|ECONNRESET/i.test(err.message) && !detectFatalTitlePopup(getCore())) {
        return {action:'disconnected',summary:'读取救援列表时网络无响应'};
      }
      throw err;
    }
    if (stopRequested) {
      return { action: 'stopped', summary: '已按请求停止 RAID 扫描' };
    }

    assertRaidLobbyReady();
    // 4) Auto-claim ALL unreceived Raid results first!
    assertRaidPage();
    if (!isServiceReplyOk(listModel) || listModel.errStatus) throw new Error('未收到有效 RAID 列表');
    const unreceived = scopedRaidResults(listModel.unreceivedResultList, activeRaidEvents, options);
    if (options.eventHubOnly && !unreceived.length && listModel.unreceivedResultList?.length) {
      return { action: 'blocked', summary: '有其他活动或归属不明的待领结算，请先在游戏内核对' };
    }
    if (unreceived.length > 0) {
      let claimed = 0;
      let mvpCount = 0;
      let semiMvpCount = 0;
      let rankedCount = 0;
      for (const item of unreceived) {
        if (stopRequested) {
          if (claimed > 0) refreshGlobalHeader();
          return {
            action: 'stopped',
            claimedCount: claimed,
            mvpCount,
            semiMvpCount,
            rankedCount,
            isEventRaid,
            fallbackTip,
            summary: claimed > 0 ? `已按请求停止，本次已领取 ${claimed} 场已结束的 RAID 讨伐奖励` : '已按请求停止领取 RAID 奖励',
          };
        }
        checkWriteContext(options);
        assertRaidPage();
        const recvRes = await receiveRaidOnce(raidService, item);
        assertRaidPage();
        claimed++;
        const rk = extractRaidRankFromPayload(recvRes, item);
        if (rk.ranked) rankedCount++;
        if (rk.isMvp) mvpCount++;
        else if (rk.isSemiMvp) semiMvpCount++;
        if (stopRequested) {
          refreshGlobalHeader();
          return {
            action: 'stopped',
            claimedCount: claimed,
            mvpCount,
            semiMvpCount,
            rankedCount,
            isEventRaid,
            fallbackTip,
            summary: `已按请求停止，本次已领取 ${claimed} 场已结束的 RAID 讨伐奖励`,
          };
        }
        await sleep(220);
      }
      refreshGlobalHeader();
      const mvpNote = mvpCount > 0 || semiMvpCount > 0 ? `（MVP ×${mvpCount} / 准MVP ×${semiMvpCount}）` : '';
      return {
        action: 'claimed_results',
        claimedCount: claimed,
        mvpCount,
        semiMvpCount,
        rankedCount,
        isEventRaid,
        fallbackTip,
        summary: `已自动领取 ${claimed} 场已结束的 RAID 讨伐奖励${mvpNote}`,
      };
    }

    let listReadAt = Date.now();
    const deckStrategy = options.raidDeckStrategy || 'last';
    const fixedDeckId = Number(options.raidDeckId) || 0;

    // 5) Host / Summon Raid (`appearBattle`) when mode is 'host' or 'both'
    const stepSpent = { apPotionsUsed: 0, bpPotionsUsed: 0, potionItems: [] };
    const withSpent = (payload) => ({
      ...payload,
      apPotionsUsed: stepSpent.apPotionsUsed,
      bpPotionsUsed: stepSpent.bpPotionsUsed,
      potionItems: stepSpent.potionItems,
    });
    try {
      if (raidMode === 'host' || raidMode === 'both') {
        const hostRes = await tryHostRaid({
          core,
          isEventRaid,
          activeRaidEvents,
          raidService,
          rUtils,
          difficulties,
          targetAttr: Number(options.raidHostAttr) || 0,
          deckStrategy,
          fixedDeckId,
          options,
          budgetState,
          hostSpent: stepSpent,
          CampaignUtils,
          StoryMasterUtils,
          StoryUtils,
          DateTimeUtils,
          ButtonUtils,
          LoadingUtils,
          SceneConst,
          GameConst,
          UserUtils,
          ItemUtils,
          fallbackTip,
        });
        if (hostRes) return withSpent(hostRes);
        if (operation?.rejected) return withSpent({action:'blocked',summary:'回复药使用未获确认，不再尝试入场'});
        if (stopRequested) {
          return withSpent({ action: 'stopped', summary: '已按请求停止 RAID 扫描' });
        }
        if (raidMode === 'host') {
          return withSpent({
            action: 'blocked',
            summary: '当前没有满足等级、门票与每日剩余次数的可自发 RAID 关卡',
          });
        }
      }

      // 6) Join Rescue Raid (`joinBattle`)
      const relayMode =
        options.raidRelayMode === 'prefer' || options.raidRelayMode === 'only'
          ? options.raidRelayMode
          : 'off';
      const relayMap = new Map();
      if (relayMode !== 'off' && Array.isArray(options.raidRelayTargets)) {
        for (const t of options.raidRelayTargets) {
          if (!t || typeof t.roomHash !== 'string' || !t.roomHash) continue;
          if (typeof t.isEventRaid === 'boolean' && t.isEventRaid !== isEventRaid) continue;
          relayMap.set(t.roomHash, {
            roomHash: t.roomHash,
            hostSlotId: Number(t.hostSlotId) || 0,
            stageId: Number(t.stageId) || 0,
            isEventRaid: Boolean(t.isEventRaid),
          });
        }
      }
      const matchRelayRoom = (item) => {
        if (!relayMap.size || !item || !item.raidCd) return null;
        const h = roomKey(item.raidCd);
        if (!h) return null;
        const hit = relayMap.get(h);
        if (!hit) return null;
        if (hit.stageId > 0 && Number(item.stageId) !== hit.stageId) return null;
        return hit;
      };

      const maxEntryCount = Math.max(0, Math.floor(Number(options.raidMaxEntryCount) || 0));
      const minBossHpPct = Math.max(0, Math.min(100, Number(options.raidMinBossHpPct) || 0));
      const eligibleRoom = item => {
        if (!item?.raidCd || !Number.isSafeInteger(item.stageId) || item.stageId <= 0 ||
            ![true, 1].includes(item.isEnableJoin) || item.isEntry) return false;
        const world = GameConst.RAID_WORLD_TYPE?.[isEventRaid ? 'EVENT' : 'NORMAL'];
        if (item.worldType != null && item.worldType !== world) return false;
        if (Number(item.getCurrentHp?.() ?? item.currentHp ?? NaN) <= 0) return false;
        const sm = rUtils.getRaidStageMaster(item.stageId);
        if (!sm || (isEventRaid && !activeRaidEvents.some(e => matchesRaidEvent(sm, e)))) return false;
        if (sm.getConditionReliefUserLevel && sm.getConditionReliefUserLevel() > UserUtils.getUserBasicData().getLevel()) {
          return false;
        }
        const relayHit = matchRelayRoom(item);
        if (relayHit) return true;
        if (relayMode === 'only') return false;
        if (targetRaidStageId > 0) {
          if (Number(item.stageId) !== targetRaidStageId) return false;
        } else if (difficulties.length > 0 && !difficulties.includes(Number(sm.getDifficulty()))) {
          return false;
        }
        if (Number(options.raidHostAttr) > 0 && !isEventRaid && RaidUtils.getAttributeByStageId) {
          if (RaidUtils.getAttributeByStageId(item.stageId) !== Number(options.raidHostAttr)) return false;
        }
        if (maxEntryCount > 0) {
          const entryCount =
            typeof item.getEntryCount === 'function'
              ? Number(item.getEntryCount())
              : Number(item.entryCount ?? item.memberCount ?? item.joinCount ?? NaN);
          if (Number.isFinite(entryCount) && entryCount >= maxEntryCount) {
            return false;
          }
        }
        if (minBossHpPct > 0) {
          const curHp =
            typeof item.getCurrentHp === 'function' ? Number(item.getCurrentHp()) : Number(item.currentHp ?? NaN);
          const maxHp =
            typeof item.getMaxHp === 'function'
              ? Number(item.getMaxHp())
              : Number(item.maxHp ?? (sm && typeof sm.getHp === 'function' ? sm.getHp() : NaN));
          if (Number.isFinite(curHp) && Number.isFinite(maxHp) && maxHp > 0) {
            const hpPct = (curHp / maxHp) * 100;
            if (hpPct < minBossHpPct) return false;
          }
        }
        return true;
      };
      const rescues = (listModel.rescueRaidDataList || []).filter(eligibleRoom);

      if (rescues.length === 0) {
        if (relayMode === 'only') {
          const hostSlots = [...new Set([...relayMap.values()].map((x) => x.hostSlotId).filter(Boolean))];
          return withSpent({
            action: 'waiting_rescue',
            isEventRaid,
            fallbackTip,
            relayWaitingActiveHost: relayMap.size > 0,
            summary:
              relayMap.size > 0
                ? `联动专蹲：正在等待本机号${hostSlots.join('/')}自发房间出现在救援列表（建议大小号互加好友或同公会并开启自动求援）…`
                : `联动专蹲：等待同服其他槽位自发${isEventRaid ? '活动' : '常驻'} RAID 中…`,
          });
        }
        const filterParts = [];
        if (maxEntryCount > 0) filterParts.push(`人数<${maxEntryCount}`);
        if (minBossHpPct > 0) filterParts.push(`血量≥${minBossHpPct}%`);
        const filterHint = filterParts.length ? `（${filterParts.join('、')}）` : '';
        return withSpent({
          action: 'waiting_rescue',
          isEventRaid,
          fallbackTip,
          relayWaitingActiveHost: relayMap.size > 0,
          summary: `当前${isEventRaid ? '活动' : '常驻'}救援列表暂无符合筛选${filterHint}的房间，自动蹲守刷新中…`,
        });
      }

      rescues.sort((a, b) => {
        const ra = matchRelayRoom(a) ? 1 : 0;
        const rb = matchRelayRoom(b) ? 1 : 0;
        if (rb !== ra) return rb - ra;
        const sa = rUtils.getRaidStageMaster(a.stageId);
        const sb = rUtils.getRaidStageMaster(b.stageId);
        const da = sa ? sa.getDifficulty() : 0;
        const db = sb ? sb.getDifficulty() : 0;
        if (db !== da) return db - da;
        return (b.currentHp || 0) - (a.currentHp || 0);
      });

      const useBpPotion = options.raidUseBpPotion !== false;
      let remainingBpPotions = Math.max(0, Math.floor(Number(options.raidMaxBpPotions ?? 5)) - (Number(budgetState.bpPotionsUsed) || 0));

      const attempted = new Set();
      for (let room of rescues.slice(0, 5)) {
        if (attempted.has(String(room.raidCd)) || !eligibleRoom(room)) continue;
        assertRaidLobbyReady();
        if (stopRequested) {
          return withSpent({ action: 'stopped', summary: '已按请求停止 RAID 救援' });
        }
        const sm = rUtils.getRaidStageMaster(room.stageId);
        if (!sm) continue;

        const stageDetail = await withTimeout(
          new Promise((resolve, reject) => {
            try {
              assertRaidLobbyReady();
              raidService.getStageData(room.stageId, (model) => resolve(model));
            } catch (err) {
              reject(err);
            }
          }),
          12000,
          '读取救援关卡信息'
        );

        if (stopRequested) {
          return withSpent({ action: 'stopped', summary: '已按请求停止 RAID 救援' });
        }

        if (!validStageDetail(stageDetail, room.stageId)) return withSpent({action:'blocked',summary:'救援关卡信息不匹配'});
        if (stageDetail.isUnreceivedResult) {
          return withSpent({ action: 'retry_claim', summary: '检测到新的未领取 RAID 结果，立即结算…' });
        }

        let deckChoice;
        try {
          deckChoice = pickDeckForBattle(core, stageDetail, deckStrategy, fixedDeckId, false, options.raidBossDecks,
            { id: room.stageId, event: isEventRaid, master: sm });
        } catch (deckErr) {
          return withSpent({ action: 'blocked', summary: (deckErr && deckErr.message) || '编队不可用，已停止' });
        }
        const friendAttr = Number(options.raidFriendAttr) || deckChoice.deckAttr || deckChoice.counterAttr || 0;
        const friendChoice = pickBestFriendSummon((stageDetail && stageDetail.friends) || [], friendAttr);
        const DeckUtilsJoin = req('DeckUtils');
        if ((Array.isArray(stageDetail?.friends) || (DeckUtilsJoin && typeof DeckUtilsJoin.getDeck === 'function')) &&
            (!friendChoice.friendUserCd || !friendChoice.friendSummonCd)) {
          return withSpent({ action: 'blocked', summary: '未获取到可用助战神器，无法进入 RAID' });
        }

        if (stopRequested) {
          return withSpent({ action: 'stopped', summary: '已按请求停止 RAID 救援' });
        }

        const isFriendRoom = Boolean(room.isFriendRescue || room.isFriend);
        const isGuildRoom = Boolean(room.isGuildRescue || room.isGuild);

        let bpEnough = rUtils.isAvailableJoinBattlePoint(room.stageId, isFriendRoom, isGuildRoom);

        if (!bpEnough) {
          const bpCost = Math.max(1, sm.getBattlePoint ? sm.getBattlePoint() : 1);
          if (useBpPotion && remainingBpPotions > 0 && !stopRequested) {
            const recBp = await recoverBpIfNeeded(bpCost, remainingBpPotions, (cnt, label) => {
              stepSpent.bpPotionsUsed += cnt;
              remainingBpPotions = Math.max(0, remainingBpPotions - cnt);
              stepSpent.potionItems.push(label);
            }, Boolean(options.raidBpLimitedOnly));
            if (recBp && (recBp.unconfirmed || recBp.submittedUnknown)) {
              return withSpent({
                action: 'unconfirmed',
                submittedUnknown: true,
                summary: 'RAID 救援补 RP 药后库存/RP尚未同步，已停止并锁定配额待核对',
              });
            }
            bpEnough = rUtils.isAvailableJoinBattlePoint(room.stageId, isFriendRoom, isGuildRoom);
          }
          if (stopRequested) {
            return withSpent({ action: 'stopped', summary: '已按请求停止 RAID 救援' });
          }
          if (!bpEnough) {
            return withSpent({
              action: 'blocked',
              summary: `救援 RP 不足（当前 ${UserUtils.getUserBasicData().getCurrentBattlePoint()} RP，已达用药上限或无回复药）`,
            });
          }
        }

        if (stopRequested) {
          return withSpent({ action: 'stopped', summary: '已按请求停止 RAID 救援' });
        }

        // Match the client's one-second refresh interval. Avoid reusing the
        // old rescueData object after waiting for potions or stage details.
        if (Date.now() - listReadAt >= 1000) {
          assertRaidLobbyReady();
          const latest = await withTimeout(callCb(raidService.getList, raidService), 15000, '复核救援列表');
          if (stopRequested) return withSpent({action:'stopped'});
          assertRaidLobbyReady();
          if (!isServiceReplyOk(latest) || latest.errStatus || !Array.isArray(latest.rescueRaidDataList)) {
            return withSpent({action:'blocked', summary:'救援列表未同步，已取消入场'});
          }
          if (latest.unreceivedResultList?.length) return withSpent({action:'retry_claim',summary:'先核对新战果'});
          listReadAt = Date.now();
          listModel = latest;
        }
        room = listModel.rescueRaidDataList.find(r => r?.raidCd === room.raidCd && r.stageId === room.stageId);
        if (!eligibleRoom(room)) continue;
        if (isEventRaid && !getActiveRaidEvents(getCore()).some(e =>
            (!targetRaidEventId || Number(e.getEventId()) === targetRaidEventId) && matchesRaidEvent(sm, e))) {
          return withSpent({action:'blocked',summary:'活动已变化，取消参战'});
        }
        if (!rUtils.isAvailableJoinBattlePoint(room.stageId, Boolean(room.isFriendRescue || room.isFriend),
            Boolean(room.isGuildRescue || room.isGuild))) continue;
        if (!friendChoice.friendUserCd || !friendChoice.friendSummonCd) {
          return withSpent({ action: 'blocked', summary: '未获取到可用助战神器，无法进入 RAID' });
        }
        attempted.add(String(room.raidCd));
        const joinBlock = getBlockedBattleStateReason();
        if (joinBlock) return withSpent({ action: 'blocked', summary: joinBlock });
        const joinFp = computeAccountFingerprint(core.basic);
        const joinRes = await withTimeout(
          submitNative((resolve, reject) => {
            try {
              assertRaidPage();
              assertRaidLobbyReady();
              raidService.joinBattle(
                room.raidCd,
                room.stageId,
                deckChoice.deckId,
                friendChoice.friendUserCd,
                friendChoice.friendSummonCd,
                room,
                (errStatus, battleStage, joinedUsers, actionLogs) => {
                  resolve({ errStatus, battleStage, joinedUsers, actionLogs });
                }
              );
            } catch (err) {
              reject(err);
            }
          }, 'join'),
          15000,
          '加入救援房间'
        );

        assertRaidPage();
        if (stopRequested) {
          return withSpent({
            action: 'stopped',
            lateAccepted: Boolean(joinRes && !joinRes.errStatus && joinRes.battleStage),
            summary: '停止期间收到 RAID 救援迟到回执，已阻止切入战斗，请在游戏内核对战况',
          });
        }
        if (joinRes.errStatus) {
          const messages = req('RaidSceneConst')?.ERROR_MESSAGE;
          const roomClosed = ['FINISHED','TIME_OVER','MAX_ENTRY','BROKE_UP']
            .some(key => messages?.['JOIN_BATTLE_' + key]?.STATUS === joinRes.errStatus);
          if (!roomClosed || joinRes.battleStage) throw new Error('救援入场状态未知，未尝试其他房间');
          closeSafePopups(false);
          continue;
        }
        if (!isServiceReplyOk(joinRes.battleStage) || !validStageDetail(joinRes.battleStage, room.stageId)) {
          throw new Error('未确认 RAID 救援入场结果');
        }

        await waitNotTransitioning();
        const liveJoin = getCore();
        if (stopRequested) {
          return withSpent({
            action: 'stopped',
            lateAccepted: true,
            summary: '停止期间已收到 RAID 救援入场回执，已阻止切入战斗，请在游戏内核对战况',
          });
        }
        if (!liveJoin.ready || !liveJoin.basic || !getCurrentPlace(liveJoin).inGame ||
            liveJoin.dao !== core.dao || liveJoin.sceneMgr !== core.sceneMgr ||
            joinFp !== computeAccountFingerprint(liveJoin.basic) || connectionIssue(liveJoin)) {
          throw new Error('救援入场后账号或场景状态变化，已阻止切入战斗');
        }
        const alreadyEntered = liveJoin.sceneMgr._currentRootName === SceneConst.ROOT_NAME.BATTLE;
        if (!alreadyEntered) {
          if (ButtonUtils && ButtonUtils.enableAllButtons) ButtonUtils.enableAllButtons();
          if (LoadingUtils && LoadingUtils.forceActiveLoading) LoadingUtils.forceActiveLoading(GameConst.LOADING_TYPE.SIMPLE, false);

          const pendingTrans = liveJoin.sceneMgr.transition(
            SceneConst.ROOT_NAME.BATTLE,
            SceneConst.WINDOW_NO.TOP,
            false,
            getFullAutoBattleParams({
              stageModel: joinRes.battleStage,
              joinedUsers: joinRes.joinedUsers || [],
              actionLogs: joinRes.actionLogs || [],
              autoRescueType: options.raidAutoRescue !== false ? GameConst.AUTO_RESCUE_TYPE.ON : GameConst.AUTO_RESCUE_TYPE.OFF,
            }),
            undefined,
            true
          );
          if (pendingTrans && typeof pendingTrans.catch === 'function') pendingTrans.catch(() => {});
        }

        const diffLabel = (GameConst.RAID_DIFFICULTY_LABEL && GameConst.RAID_DIFFICULTY_LABEL[sm.getDifficulty()]) || '';
        const stageTitle = `${sm.getName()}${diffLabel ? ` [${diffLabel}]` : ''}`;

        const relayHit = matchRelayRoom(room);
        return withSpent({
          action: 'battle_started',
          isHost: false,
          isEventRaid,
          fallbackTip,
          room: roomKey(room.raidCd),
          stageId: room.stageId,
          relayHit: Boolean(relayHit),
          relayHostSlotId: relayHit ? relayHit.hostSlotId : 0,
          stageName: relayHit
            ? `联动救援(号${relayHit.hostSlotId || '?'}) · ${stageTitle}`
            : `救援 · ${stageTitle}`,
          deckNote: deckChoice.note,
        });
      }

      return withSpent({
        action: 'waiting_rescue',
        isEventRaid,
        fallbackTip,
        summary: '候选救援房间刚满员或已击杀，继续刷新下一批…',
      });
    } catch (err) {
      const parts = [];
      if (stepSpent.apPotionsUsed > 0) parts.push(`AP×${stepSpent.apPotionsUsed}`);
      if (stepSpent.bpPotionsUsed > 0) parts.push(`RP×${stepSpent.bpPotionsUsed}`);
      const itemsNote = stepSpent.potionItems.length ? `（${stepSpent.potionItems.join('、')}）` : '';
      const spentNote = parts.length ? `；异常前已确认用药：${parts.join(' / ')}${itemsNote}` : '';
      throw new Error(`${(err && err.message) || err}${spentNote}`);
    }
  }

  function validStageDetail(model, stageId) {
    if (!model || !isServiceReplyOk(model) || model.errStatus) return false;
    const actual = model.getStageId?.() ?? model.stageId;
    return actual == null || Number(actual) === Number(stageId);
  }

  async function tryHostRaid({
    core,
    isEventRaid,
    activeRaidEvents,
    raidService,
    rUtils,
    difficulties,
    targetAttr,
    deckStrategy,
    fixedDeckId,
    options,
    budgetState,
    hostSpent,
    CampaignUtils,
    StoryMasterUtils,
    StoryUtils,
    DateTimeUtils,
    ButtonUtils,
    LoadingUtils,
    SceneConst,
    GameConst,
    UserUtils,
    ItemUtils,
    fallbackTip,
  }) {
    const now = DateTimeUtils ? DateTimeUtils.getCurrentDate() : '';
    let stageMasters = [];

    if (isEventRaid) {
      stageMasters = eventRaidStages(core, activeRaidEvents);
    } else {
      stageMasters = (core.dao.RaidStageMasters || []).filter((s) => {
        if (DateTimeUtils && !DateTimeUtils.isDateInRange(now, s.getFromDate(), s.getToDate())) return false;
        const ur = rUtils.getUserRaid && rUtils.getUserRaid(s.getStageId());
        if (ur && typeof ur.getIsUnreleased === 'function' && ur.getIsUnreleased()) return false;
        return Boolean(ur);
      });
    }

    const targetStageId = Number(options.raidTargetStageId) || 0;
    const candidates = stageMasters
      .filter((s) => {
        if (targetStageId > 0) {
          return Number(s.getStageId()) === targetStageId && rUtils.isAvailableSummonLevel(s.getStageId());
        }
        if (difficulties.length > 0 && !difficulties.includes(Number(s.getDifficulty()))) return false;
        if (!rUtils.isAvailableSummonLevel(s.getStageId())) return false;
        if (!isEventRaid && targetAttr > 0 && RaidUtilsAttrMatch(rUtils, s.getStageId(), targetAttr) === false) {
          return false;
        }
        return true;
      })
      .slice()
      .sort((a, b) => b.getDifficulty() - a.getDifficulty());

    const useApPotion = options.raidUseApPotion !== false;
    let remainingApPotions = Math.max(0, Math.floor(Number(options.raidMaxApPotions ?? 5)) - (Number(budgetState.apPotionsUsed) || 0));
    let totalApPotionsUsedThisStep = 0;
    const totalPotionItems = [];

    for (const sm of candidates) {
      if (stopRequested) return { action: 'stopped', summary: '已按请求停止 RAID 自发' };
      const stageId = sm.getStageId();

      const canSummon = () => {
        const current = getCore();
        if (!rUtils.isAvailableSummonLevel(stageId)) return false;
        if (isEventRaid) {
          const open = getActiveRaidEvents(current).filter(e =>
            activeRaidEvents.some(original => original.getEventId() === e.getEventId()));
          if (!eventRaidStages(current, open).some(stage => stage.getStageId() === stageId)) return false;
        } else if (DateTimeUtils && !DateTimeUtils.isDateInRange(DateTimeUtils.getCurrentDate(), sm.getFromDate(), sm.getToDate())) return false;
        const user = rUtils.getUserRaid(stageId);
        if (user?.getIsUnreleased?.() || (!isEventRaid && !user)) return false;
        const max = sm.getMaxBattleCount();
        if (!Number.isSafeInteger(max) || max < 0) return false;
        if (max > 0) {
          const bonus = CampaignUtils?.getMaxValueByStageAndCampaignTypeForRaid(sm, GameConst.CAMPAIGN_TYPE.RAID_CHALLENGE_COUNTUP) || 0;
          const played = user?.getTodayPlayCount?.() ?? rUtils.getTodayPlayCount?.(stageId);
          if (!Number.isSafeInteger(played) || played < 0 || !Number.isSafeInteger(bonus) || played >= max + bonus) return false;
        }
        const cost = sm.getAppearCostItemCount();
        return Number.isSafeInteger(cost) && (cost === 0 || (cost > 0 &&
          ItemUtils.getItemCountByTypeAndId(sm.getAppearCostItemType(), sm.getAppearCostItemId()) >= cost));
      };
      if (operation?.rejected) return {action:'blocked',summary:'回复药使用未获确认，不再尝试召唤'};
      if (!canSummon()) continue;

      const detailInfo = await withTimeout(
        new Promise((resolve, reject) => {
          try {
            assertRaidLobbyReady();
            raidService.getStageData(stageId, (model, isEnableAppear) => resolve({ model, isEnableAppear }));
          } catch (err) {
            reject(err);
          }
        }),
        12000,
        '检查自发条件'
      );

      assertRaidLobbyReady();
      const stageDetail = detailInfo && detailInfo.model;
      if (stopRequested) return { action: 'stopped', summary: '已按请求停止 RAID 自发' };
      if (!validStageDetail(stageDetail, stageId)) return {action:'blocked',summary:'自发关卡信息不匹配'};
      if (stageDetail.isUnreceivedResult) {
        return { action: 'retry_claim', summary: '检测到未领取的 RAID 结算，先执行领取…' };
      }
      const flags = [detailInfo.isEnableAppear, stageDetail.isEnableAppear].filter(v => v != null);
      if (!flags.length || !flags.every(v => v === true || v === 1) || !canSummon()) continue;

      let deckChoice;
      try {
        deckChoice = pickDeckForBattle(core, stageDetail, deckStrategy, fixedDeckId, true, options.raidBossDecks,
          { id: stageId, event: isEventRaid, master: sm });
      } catch (deckErr) {
        return {
          action: 'blocked',
          apPotionsUsed: totalApPotionsUsedThisStep,
          potionItems: totalPotionItems,
          summary: (deckErr && deckErr.message) || '编队不可用，已停止',
        };
      }
      const friendAttr = Number(options.raidFriendAttr) || deckChoice.deckAttr || deckChoice.counterAttr || 0;
      const friendChoice = pickBestFriendSummon(stageDetail.friends || [], friendAttr);
      const DeckUtilsHost = req('DeckUtils');
      if ((Array.isArray(stageDetail?.friends) || (DeckUtilsHost && typeof DeckUtilsHost.getDeck === 'function')) &&
          (!friendChoice.friendUserCd || !friendChoice.friendSummonCd)) {
        continue;
      }

      const apRate = CampaignUtils
        ? CampaignUtils.getMaxRateByStageAndCampaignTypeForRaid(sm, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
        : 1;
      const apCost = Math.ceil(sm.getStamina() * (apRate !== undefined ? apRate : 1));
      let apPotionsUsed = 0;
      let potionItems = [];

      const reserve = Math.max(0, Math.floor(Number(options.apReserve) || 0));
      if (!Number.isSafeInteger(apCost) || apCost < 0) continue;
      const requiredAp = apCost + reserve;
      if (options.eventHubOnly && !(UserUtils.getUserBasicData().getCurrentStamina() >= requiredAp)) continue;
      let didAsyncRecoverOrStory = false;
      if (UserUtils.getUserBasicData().getCurrentStamina() < requiredAp) {
        if (useApPotion && remainingApPotions > 0 && !stopRequested) {
          didAsyncRecoverOrStory = true;
          const rec = await recoverApIfNeeded(requiredAp, remainingApPotions, (cnt, label) => {
            totalApPotionsUsedThisStep += cnt;
            remainingApPotions = Math.max(0, remainingApPotions - cnt);
            totalPotionItems.push(label);
            if (hostSpent) {
              hostSpent.apPotionsUsed += cnt;
              hostSpent.potionItems.push(label);
            }
          }, Boolean(options.raidApLimitedOnly));
          apPotionsUsed = Number(rec && rec.used) || 0;
          potionItems = (rec && rec.items) || [];
          if (rec && (rec.unconfirmed || rec.submittedUnknown)) {
            return {
              action: 'unconfirmed',
              apPotionsUsed: totalApPotionsUsedThisStep,
              potionItems: totalPotionItems,
              submittedUnknown: true,
              summary: 'RAID 自发补 AP 药后库存/AP尚未同步，已停止并锁定配额待核对',
            };
          }
        }
        if (stopRequested) return { action: 'stopped', summary: '已按请求停止 RAID 自发' };
        if (UserUtils.getUserBasicData().getCurrentStamina() < requiredAp) continue;
      }

      if (StoryMasterUtils && StoryUtils && core.Singleton[core.SingletonConst.SERVICE_STORY]) {
        const raidStory = StoryMasterUtils.getRaidMaster(stageId, GameConst.STORY_PLAY_TYPE.BATTLE_START);
        if (raidStory) {
          const stObj = StoryUtils.getStory(raidStory.getStoryId());
          if (!stObj || !stObj.getIsRead()) {
            const envObj = core.Singleton[core.SingletonConst.ENVIRONMENT];
            const isAdultEnv = Boolean(envObj && typeof envObj.isAdult === 'function' && envObj.isAdult());
            const mm = StoryMasterUtils.getMainMaster?.(raidStory.getStoryId());
            const blockedAdult = Boolean(
              mm &&
              typeof mm.getContentType === 'function' &&
              GameConst.STORY_CONTENT_TYPE &&
              mm.getContentType() === GameConst.STORY_CONTENT_TYPE.ADULT &&
              !isAdultEnv
            );
            if (!blockedAdult) {
              didAsyncRecoverOrStory = true;
              await readInlineQuestStory(core.Singleton[core.SingletonConst.SERVICE_STORY], GameConst, raidStory.getStoryId());
            }
          }
        }
      }

      if (stopRequested) return { action: 'stopped', summary: '已按请求停止 RAID 自发' };
      if (didAsyncRecoverOrStory && typeof raidService.getList === 'function') {
        assertRaidLobbyReady();
        const recheckList = await withTimeout(callCb(raidService.getList, raidService), 15000, '复核 RAID 结算列表');
        if (stopRequested) return { action: 'stopped', summary: '已按请求停止 RAID 自发' };
        assertRaidLobbyReady();
        if (!isServiceReplyOk(recheckList) || recheckList.errStatus) {
          return { action: 'blocked', summary: '补药或剧情后 RAID 列表同步失败，已安全停止' };
        }
        const newUnreceived = scopedRaidResults(recheckList.unreceivedResultList, activeRaidEvents, options);
        if (newUnreceived.length > 0 || (options.eventHubOnly && recheckList.unreceivedResultList?.length)) {
          return { action: 'retry_claim', summary: '检测到新的未领取 RAID 结果，先执行结算…' };
        }
      }

      if (!canSummon() || !(UserUtils.getUserBasicData().getCurrentStamina() >= requiredAp) ||
          stageDetail.isUnreceivedResult || stageDetail.isEnableAppear === false || stageDetail.isEnableAppear === 0) {
        return {action:'blocked',summary:'自发次数、材料、体力或活动状态已变化，取消召唤'};
      }
      if (!friendChoice.friendUserCd || !friendChoice.friendSummonCd) continue;
      const hostBlock = getBlockedBattleStateReason();
      if (hostBlock) return { action: 'blocked', summary: hostBlock };
      const hostFp = computeAccountFingerprint(core.basic);
      const appearRes = await withTimeout(
        submitNative((resolve, reject) => {
          try {
            assertRaidPage();
            assertRaidLobbyReady();
            raidService.appearBattle(
              stageId,
              deckChoice.deckId,
              friendChoice.friendUserCd,
              friendChoice.friendSummonCd,
              (battleStage, joinedUsers, actionLogs) => resolve({ battleStage, joinedUsers, actionLogs })
            );
          } catch (err) {
            reject(err);
          }
        }),
        20000,
        '召唤自发 RAID'
      );

      assertRaidPage();
      if (stopRequested) {
        return {
          action: 'stopped',
          lateAccepted: Boolean(appearRes?.battleStage),
          summary: '停止期间收到 RAID 自发迟到回执，已阻止切入战斗，请在游戏内核对战况',
          apPotionsUsed: totalApPotionsUsedThisStep,
          potionItems: totalPotionItems,
        };
      }
      if (!isServiceReplyOk(appearRes?.battleStage) || !validStageDetail(appearRes.battleStage, stageId)) {
        throw new Error('未确认 RAID 自发召唤结果');
      }

      await waitNotTransitioning();
      const liveHost = getCore();
      if (stopRequested) {
        return {
          action: 'stopped',
          lateAccepted: true,
          summary: '停止期间收到 RAID 自发迟到回执，已阻止切入战斗，请在游戏内核对战况',
          apPotionsUsed: totalApPotionsUsedThisStep,
          potionItems: totalPotionItems,
        };
      }
      if (!liveHost.ready || !liveHost.basic || !getCurrentPlace(liveHost).inGame ||
          liveHost.dao !== core.dao || liveHost.sceneMgr !== core.sceneMgr ||
          hostFp !== computeAccountFingerprint(liveHost.basic) || connectionIssue(liveHost)) {
        throw new Error('自发召唤后账号或场景状态变化，已阻止切入战斗');
      }
      const alreadyEntered = liveHost.sceneMgr._currentRootName === SceneConst.ROOT_NAME.BATTLE;
      if (!alreadyEntered) {
        if (ButtonUtils && ButtonUtils.enableAllButtons) ButtonUtils.enableAllButtons();
        if (LoadingUtils && LoadingUtils.forceActiveLoading) LoadingUtils.forceActiveLoading(GameConst.LOADING_TYPE.SIMPLE, false);

        const pendingTrans = liveHost.sceneMgr.transition(
          SceneConst.ROOT_NAME.BATTLE,
          SceneConst.WINDOW_NO.TOP,
          false,
          getFullAutoBattleParams({
            stageModel: appearRes.battleStage,
            joinedUsers: appearRes.joinedUsers || [],
            actionLogs: appearRes.actionLogs || [],
            autoRescueType: options.raidAutoRescue !== false ? GameConst.AUTO_RESCUE_TYPE.ON : GameConst.AUTO_RESCUE_TYPE.OFF,
          }),
          undefined,
          true
        );
        if (pendingTrans && typeof pendingTrans.catch === 'function') pendingTrans.catch(() => {});
      }

      const diffLabel = (GameConst.RAID_DIFFICULTY_LABEL && GameConst.RAID_DIFFICULTY_LABEL[sm.getDifficulty()]) || '';

      return {
        action: 'battle_started',
        isHost: true,
        room: roomKey(appearRes.battleStage.raidCd || core.dao.BattleSession?.getRaidCd?.()),
        isEventRaid,
        fallbackTip,
        stageId,
        stageName: `自发 · ${sm.getName()}${diffLabel ? ` [${diffLabel}]` : ''}`,
        apCost,
        apPotionsUsed: totalApPotionsUsedThisStep,
        potionItems: totalPotionItems,
        deckNote: deckChoice.note,
      };
    }

    return null;
  }

  function extractRaidRankFromPayload(resPayload, roomItem) {
    let isMvp = false;
    let isSemiMvp = false;
    let ranked = false;
    const probe = (obj, depth = 0) => {
      if (!obj || typeof obj !== 'object' || depth > 3) return;
      if (Array.isArray(obj)) {
        for (const el of obj.slice(0, 8)) probe(el, depth + 1);
        return;
      }
      const readVal = (keys) => {
        for (const k of keys) {
          try {
            if (typeof obj[k] === 'function' && obj[k].length === 0) {
              const v = obj[k]();
              if (v !== undefined && v !== null) return v;
            } else if (obj[k] !== undefined && obj[k] !== null) {
              return obj[k];
            }
          } catch {}
        }
        if (obj._data && obj._data !== obj) {
          for (const k of keys) {
            if (obj._data[k] !== undefined && obj._data[k] !== null) return obj._data[k];
          }
        }
        return null;
      };
      const mvpVal = readVal(['isMvp', 'getIsMvp', 'mvp', 'mvpFlag', 'isFirst']);
      if (mvpVal === true || mvpVal === 1 || mvpVal === '1') { isMvp = true; ranked = true; }
      const semiVal = readVal(['isSemiMvp', 'isSubMvp', 'isSecondMvp', 'getIsSemiMvp', 'getIsSubMvp', 'semiMvp', 'subMvp', 'isSecond']);
      if (semiVal === true || semiVal === 1 || semiVal === '1') { isSemiMvp = true; ranked = true; }
      const rankVal = readVal(['damageRank', 'getDamageRank', 'mvpRank', 'getMvpRank', 'rank', 'getRank', 'ranking', 'getRanking']);
      const rankNum = Number(rankVal);
      if (Number.isSafeInteger(rankNum) && rankNum >= 1 && rankNum <= 100) {
        ranked = true;
        if (rankNum === 1) isMvp = true;
        else if (rankNum === 2) isSemiMvp = true;
      }
      for (const k of ['result', 'raidResult', 'battleResult', 'userResult', 'reward', 'data']) {
        if (obj[k] && typeof obj[k] === 'object') probe(obj[k], depth + 1);
      }
    };
    probe(resPayload, 0);
    probe(roomItem, 0);
    if (isMvp) isSemiMvp = false;
    return { isMvp, isSemiMvp, ranked };
  }

  async function claimRaidResultsOnly(options = {}) {
    if (stopRequested) return { action: 'stopped', claimedCount: 0 };
    checkWriteContext(options);
    const core = getCore();
    assertRaidPage(core);
    await waitNotTransitioning();
    if (stopRequested) return { action: 'stopped', claimedCount: 0 };
    checkWriteContext(options);
    if (!core.basic) throw new Error('无法核对 RAID 结算账号');
    const { Singleton, SingletonConst, GameConst } = core;
    const EventMasterUtils = req('EventMasterUtils');
    const activeRaidEvents = (EventMasterUtils && EventMasterUtils.getMainMasterAvailable
      ? EventMasterUtils.getMainMasterAvailable()
      : []
    ).filter((e) => {
      const et = e.getEventType();
      return (
        et === GameConst.EVENT_TYPE.RAID ||
        et === GameConst.EVENT_TYPE.RAID_BOX ||
        et === GameConst.EVENT_TYPE.NO_EXPEDITION_EVENT_RAID
      );
    });
    const reqRaidEventId = Number(options.raidEventId) || 0;
    if (reqRaidEventId > 0 && !activeRaidEvents.some(e => Number(e.getEventId()) === reqRaidEventId)) {
      return { action: 'none', claimedCount: 0 };
    }
    const wantCat = options.raidCategory || 'auto';
    const isEventRaid = wantCat === 'event' || (wantCat === 'auto' && activeRaidEvents.length > 0);
    const raidService = Singleton[isEventRaid ? SingletonConst.SERVICE_EVENT_RAID : SingletonConst.SERVICE_RAID];
    if (!raidService || typeof raidService.getList !== 'function') {
      throw new Error('无法检查 RAID 结算列表');
    }
    await waitRaidLobbySettled();
    if (stopRequested) return { action: 'stopped', claimedCount: 0 };
    assertRaidLobbyReady();
    const listModel = await withTimeout(callCb(raidService.getList, raidService), 15000, '检查待领取 RAID 结算');
    if (stopRequested) {
      return { action: 'stopped', claimedCount: 0 };
    }
    assertRaidPage();
    if (!isServiceReplyOk(listModel) || listModel.errStatus) throw new Error('未收到有效 RAID 列表');
    const unreceived = scopedRaidResults(listModel.unreceivedResultList, activeRaidEvents, options);
    if (unreceived.length === 0) {
      return { action: 'none', claimedCount: 0 };
    }
    let claimed = 0;
    let mvpCount = 0;
    let semiMvpCount = 0;
    let rankedCount = 0;
    for (const item of unreceived) {
      if (stopRequested) break;
      checkWriteContext(options);
      assertRaidPage();
      const recvRes = await receiveRaidOnce(raidService, item);
      assertRaidPage();
      claimed++;
      const rk = extractRaidRankFromPayload(recvRes, item);
      if (rk.ranked) rankedCount++;
      if (rk.isMvp) mvpCount++;
      else if (rk.isSemiMvp) semiMvpCount++;
      if (stopRequested) break;
      await sleep(220);
    }
    if (claimed > 0) refreshGlobalHeader();
    const mvpNote = mvpCount > 0 || semiMvpCount > 0 ? `（MVP ×${mvpCount} / 准MVP ×${semiMvpCount}）` : '';
    return {
      action: claimed > 0 ? 'claimed_results' : 'none',
      claimedCount: claimed,
      mvpCount,
      semiMvpCount,
      rankedCount,
      summary: claimed > 0 ? `已自动领取 ${claimed} 场已结束的 RAID 讨伐奖励${mvpNote}` : '',
    };
  }

  function RaidUtilsAttrMatch(rUtils, stageId, targetAttr) {
    try {
      return rUtils.getAttributeByStageId(stageId) === targetAttr;
    } catch {
      return false;
    }
  }

  // ==================== 8. NEW RING FORGING (DRAW & INSTALL) ====================
  const RING_GROUP_LABELS = {
    1: '攻击',
    2: '防御',
    3: '支援',
    4: '其他',
  };

  function resolveRingUnitType(GameConst, unitTypeKey) {
    return unitTypeKey === 'summon'
      ? GameConst.UNIT_TYPE.SUMMON
      : GameConst.UNIT_TYPE.CHARACTER;
  }

  async function ensureRingMasterData(core) {
    const dao = core.dao;
    const ringService = core.Singleton[core.SingletonConst.SERVICE_RING];
    if (!ringService) {
      throw new Error('当前客户端未加载 RingService 洗练模块');
    }
    const hasMain = Array.isArray(dao.RingMainMasters) && dao.RingMainMasters.length > 0;
    const hasEffects = Array.isArray(dao.RingEffectListMasters) && dao.RingEffectListMasters.length > 0;
    const hasInits = Array.isArray(dao.RingInitMasters) && dao.RingInitMasters.length > 0;
    if (!hasMain || !hasEffects || !hasInits) {
      await withTimeout(
        callCb(ringService.getMasterData, ringService),
        15000,
        '拉取洗练主数据'
      );
    }
    return ringService;
  }

  function buildRingEffectGroupMap(core, numUnitType) {
    const RingMasterUtils = req('RingMasterUtils');
    const map = {};
    if (!RingMasterUtils) return map;
    const mains = (RingMasterUtils.getMainMasters && RingMasterUtils.getMainMasters()) || [];
    const groups = (core.dao && core.dao.RingGroupMasters) || [];
    for (const main of mains) {
      const groupType = main.getRingGroupType();
      const groupId = main.getRingGroupId();
      const matchedGroups = groups.filter(
        (g) =>
          g.getRingGroupId() === groupId &&
          RingMasterUtils.isSlotRingTypeForUnitType(g.getSlotRingType(), numUnitType)
      );
      for (const gm of matchedGroups) {
        for (const r of [1, 2, 3, 4]) {
          const fnName = `getRarity${r}LineupId`;
          const lineupId = typeof gm[fnName] === 'function' ? gm[fnName]() : 0;
          if (!lineupId) continue;
          const lineups = RingMasterUtils.getLineupMasters(lineupId) || [];
          for (const lu of lineups) {
            map[lu.getRingEffectId()] = groupType;
          }
        }
      }
    }
    return map;
  }

  function formatRingEffectName(RingUtils, GameConst, effectMaster, fallbackId) {
    if (!effectMaster) return `词条 #${fallbackId || 0}`;
    const effectType = effectMaster.getRingEffectType();
    const baseText = RingUtils && RingUtils.getBaseStatusText ? RingUtils.getBaseStatusText(effectType) : '';
    if (baseText) {
      const text = effectMaster.getText ? effectMaster.getText() : '';
      return text && text !== baseText ? text : baseText;
    }
    if (effectType === GameConst.RING_EFFECT_TYPE.BRANCH_PASSIVE) {
      return (effectMaster.getText2 && effectMaster.getText2()) || (effectMaster.getText && effectMaster.getText()) || `词条 #${fallbackId}`;
    }
    return (effectMaster.getText && effectMaster.getText()) || `词条 #${fallbackId}`;
  }

  function getRingEffectMasterForUnit(core, RingMasterUtils, ringEffectId, validItemType) {
    if (validItemType && core.dao && Array.isArray(core.dao.RingEffectListMasters)) {
      const exact = core.dao.RingEffectListMasters.find(
        (m) => m.getRingEffectId() === ringEffectId && m.getRingItemType && m.getRingItemType() === validItemType
      );
      if (exact) return exact;
    }
    return RingMasterUtils ? RingMasterUtils.getRingEffectListMaster(ringEffectId) : null;
  }

  function isUnitSlotUnlocked(RingUtils, initMaster, ringSlot, slotNum) {
    if (ringSlot && RingUtils && typeof RingUtils.isSlotUnlocked === 'function') {
      if (RingUtils.isSlotUnlocked(ringSlot, slotNum)) return true;
    }
    if (initMaster && typeof initMaster.getSlotFunctionType === 'function') {
      return Number(initMaster.getSlotFunctionType(slotNum) || 0) === 0;
    }
    return false;
  }

  async function getRingOverview(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法读取洗练数据');
    }
    await ensureRingMasterData(core);

    const RingMasterUtils = req('RingMasterUtils');
    const RingUtils = req('RingUtils');
    const ItemMasterUtils = req('ItemMasterUtils');
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const { GameConst, ItemUtils } = core;

    const unitTypeKey = options.unitType === 'summon' ? 'summon' : 'character';
    const numUnitType = resolveRingUnitType(GameConst, unitTypeKey);
    const validAbilityItemType =
      unitTypeKey === 'summon'
        ? GameConst.ITEM_TYPE.SUMMON_RING_ABILITY
        : GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY;

    const groupMap = buildRingEffectGroupMap(core, numUnitType);

    // 1. Forging Books (strictly from RingMainMasters, never gems)
    const mainMasters = (RingMasterUtils && RingMasterUtils.getMainMasters ? RingMasterUtils.getMainMasters() : []).slice();
    const books = mainMasters
      .map((m) => {
        const itemType = m.getItemType();
        const itemId = m.getItemId();
        const groupType = m.getRingGroupType();
        const itemMaster = ItemMasterUtils ? ItemMasterUtils.getMainMaster(itemId) : null;
        const count = ItemUtils ? Number(ItemUtils.getItemCountByTypeAndId(itemType, itemId) || 0) : 0;
        return {
          itemType,
          itemId,
          ringGroupId: m.getRingGroupId(),
          groupType,
          groupLabel: RING_GROUP_LABELS[groupType] || '其他',
          rarity: itemMaster && itemMaster.getRarity ? Number(itemMaster.getRarity() || 0) : 0,
          index: itemMaster && itemMaster.getIndex ? Number(itemMaster.getIndex() || 0) : m.getRingGroupId(),
          name: (itemMaster && itemMaster.getName && itemMaster.getName()) || `洗练书 #${itemId}`,
          count,
        };
      })
      .sort((a, b) => a.groupType - b.groupType || a.rarity - b.rarity || a.index - b.index || a.itemId - b.itemId);

    const totalBooks = books.reduce((sum, b) => sum + b.count, 0);

    // 2. Owned Ring Ability Items in inventory for this unitType
    const abilityMap = new Map();
    const userItems = (core.dao && core.dao.UserItems) || [];
    for (const ui of userItems) {
      const count = Number(ui.getCount ? ui.getCount() : 0);
      if (count <= 0) continue;
      const itemType = ui.getItemType();
      const itemId = ui.getItemId();
      if (itemType !== validAbilityItemType && itemType !== GameConst.ITEM_TYPE.RING_ABILITY) {
        continue;
      }
      const effectId = RingUtils ? RingUtils.getRingEffectIdByAbilityItem(itemType, itemId) : 0;
      if (!effectId) continue;
      const effectMaster = getRingEffectMasterForUnit(core, RingMasterUtils, effectId, validAbilityItemType);
      const rank = effectMaster && effectMaster.getRingRank ? Number(effectMaster.getRingRank() || 0) : itemId % 10;
      const name = formatRingEffectName(RingUtils, GameConst, effectMaster, effectId);
      const groupType = groupMap[effectId] || 4;
      const existing = abilityMap.get(effectId);
      if (existing) {
        existing.count += count;
      } else {
        abilityMap.set(effectId, {
          itemType,
          itemId,
          ringEffectId: effectId,
          name,
          rank,
          groupType,
          groupLabel: RING_GROUP_LABELS[groupType] || '其他',
          count,
        });
      }
    }
    const ownedAbilities = [...abilityMap.values()].sort(
      (a, b) => b.rank - a.rank || b.count - a.count || a.ringEffectId - b.ringEffectId
    );
    const totalOwnedAbilities = ownedAbilities.reduce((sum, a) => sum + a.count, 0);

    // 3. Units list (PRIVACY SAFE: only unitId template ID, NEVER characterCd / summonCd)
    const rawUnits =
      unitTypeKey === 'summon'
        ? (SummonUtils && SummonUtils.getSummons ? SummonUtils.getSummons() : [])
        : (CharacterUtils && CharacterUtils.getCharacters ? CharacterUtils.getCharacters() : []);

    const ResourceConstants = req('ResourceConstants');
    let ringAssetHostUrl = '';
    let ringWebLoader = null;
    try {
      const loader = core.Singleton && core.Singleton[core.SingletonConst.ASSET_LOADER];
      ringAssetHostUrl =
        (loader && typeof loader.getHostUrl === 'function' && loader.getHostUrl()) ||
        (loader && loader._hostUrl) ||
        '';
      if (ringAssetHostUrl && !ringAssetHostUrl.endsWith('/')) ringAssetHostUrl += '/';
      ringWebLoader = (loader && loader._loader) || loader || null;
    } catch {}
    const rIconConst = (ResourceConstants && ResourceConstants.ICON) || {};
    const rIllustConst = (ResourceConstants && ResourceConstants.ILLUSTRATION) || {};
    const rCharPrefix = rIconConst.CHARACTER || 'image/character/icon/';
    const rSummonMain = rIllustConst.SUMMON_DECK_MAIN || 'image/summon/deck/main/';
    const rSummonProf = rIllustConst.SUMMON_PROFILE || 'image/summon/profile/';
    const rSummonIcon = rIconConst.SUMMON || 'image/summon/icon/';
    const resolveRingIconUrl = (...relCandidates) => {
      if (!ringAssetHostUrl) return '';
      for (const rel of relCandidates) {
        if (!rel) continue;
        const cleanRel = String(rel).replace(/^\/+/, '');
        try {
          if (
            ringWebLoader &&
            typeof ringWebLoader._convertToMD5Path === 'function' &&
            typeof ringWebLoader._makeRemoteUrl === 'function'
          ) {
            const fullKey = ringAssetHostUrl + cleanRel;
            const hasHit =
              ringWebLoader._manifest && typeof ringWebLoader._manifest.getManifestData === 'function'
                ? Boolean(ringWebLoader._manifest.getManifestData(fullKey) || ringWebLoader._manifest.getManifestData(cleanRel))
                : true;
            if (!hasHit && relCandidates.length > 1) continue;
            const md5Path = ringWebLoader._convertToMD5Path(fullKey);
            const finalUrl = ringWebLoader._makeRemoteUrl(md5Path);
            if (finalUrl && /^https?:\/\//i.test(finalUrl)) return finalUrl;
          }
        } catch {}
      }
      const first = relCandidates.find(Boolean);
      return first ? `${ringAssetHostUrl}${String(first).replace(/^\/+/, '')}` : '';
    };

    const units = rawUnits
      .map((u) => {
        const mm = u.mainMaster;
        const ud = u.userData;
        const unitId = unitTypeKey === 'summon' ? ud.getSummonId() : ud.getCharacterId();
        const initMaster = RingMasterUtils && mm.getRingInitId ? RingMasterUtils.getInitMaster(mm.getRingInitId()) : null;
        const slotMax = initMaster && initMaster.getSlotMax ? Number(initMaster.getSlotMax() || 0) : 0;
        const ringSlot = ud.getRingSlot ? ud.getRingSlot() : null;
        const ringAbility = ud.getRingAbility ? ud.getRingAbility() : null;
        const slots = [];
        for (let s = 1; s <= slotMax; s++) {
          const unlocked = isUnitSlotUnlocked(RingUtils, initMaster, ringSlot, s);
          const effectId = ringAbility && RingUtils ? Number(RingUtils.getRingAbilityId(ringAbility, s) || 0) : 0;
          const effectMaster = effectId ? getRingEffectMasterForUnit(core, RingMasterUtils, effectId, validAbilityItemType) : null;
          slots.push({
            slotNum: s,
            unlocked,
            effectId,
            effectName: effectId ? formatRingEffectName(RingUtils, GameConst, effectMaster, effectId) : '',
            effectRank: effectMaster && effectMaster.getRingRank ? Number(effectMaster.getRingRank() || 0) : 0,
          });
        }
        const attrCode = mm.getAttribute ? Number(mm.getAttribute() || 0) : 0;
        const iconUrl =
          unitTypeKey === 'summon'
            ? resolveRingIconUrl(`${rSummonMain}${unitId}.png`, `${rSummonProf}${unitId}.png`, `${rSummonIcon}${unitId}.png`)
            : resolveRingIconUrl(`${rCharPrefix}${unitId}.png`);
        return {
          unitId,
          name: (mm.getName && mm.getName()) || `${unitTypeKey === 'summon' ? '神器' : '魂友'} #${unitId}`,
          attr: ATTR_NAMES[attrCode] || '无',
          rarity: mm.getRarity ? Number(mm.getRarity() || 0) : 0,
          level: ud.getLevel ? Number(ud.getLevel() || 1) : 1,
          iconUrl,
          slots,
          unlockedCount: slots.filter((x) => x.unlocked).length,
        };
      })
      .filter((u) => u.slots.length > 0)
      .sort((a, b) => b.unlockedCount - a.unlockedCount || b.rarity - a.rarity || b.level - a.level || a.unitId - b.unitId);

    return {
      unitType: unitTypeKey,
      books,
      totalBooks,
      ownedAbilities,
      totalOwnedAbilities,
      units,
    };
  }

  function checkWriteContext(options) {
    if (stopRequested) throw new Error('已按请求停止，不再提交新的操作');
    if (!options.expectedAccountKey) return;
    const { ready, accountFingerprint } = getAccountIdentity();
    if (!ready || !accountFingerprint || !options.expectedAccountKey.endsWith(':' + accountFingerprint)) {
      throw new Error('当前角色身份无法确认或已变化，操作已中止');
    }
  }

  async function drawRingBatch(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法执行洗练抽取');
    }
    const ringService = await ensureRingMasterData(core);
    const RingMasterUtils = req('RingMasterUtils');
    const RingUtils = req('RingUtils');
    const ItemMasterUtils = req('ItemMasterUtils');
    const { GameConst, ItemUtils } = core;

    const unitTypeKey = options.unitType === 'summon' ? 'summon' : 'character';
    const numUnitType = resolveRingUnitType(GameConst, unitTypeKey);
    const validAbilityItemType =
      unitTypeKey === 'summon'
        ? GameConst.ITEM_TYPE.SUMMON_RING_ABILITY
        : GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY;

    const itemType = Number(options.itemType || 0);
    const itemId = Number(options.itemId || 0);

    // SAFETY CHECK: must be a registered forging book in RingMainMasters (NEVER gems)
    const bookMaster = RingMasterUtils.getMainMasterByItemTypeAndItemId(itemType, itemId);
    if (!bookMaster) {
      throw new Error('所选道具不是合法的洗练书，已中止以保障安全');
    }
    if (
      [GameConst.ITEM_TYPE.BALANCE_GEM, GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_TYPE.PAID_GEM].some(
        (t) => t !== undefined && Number(t) === itemType
      )
    ) {
      throw new Error('安全拦截：绝不消耗神绊石');
    }

    const owned = Number(ItemUtils.getItemCountByTypeAndId(itemType, itemId) || 0);
    if (options.expectedBookCount != null && owned !== options.expectedBookCount) {
      throw new Error('洗练书库存已变化，请刷新后重新确认');
    }
    if (owned <= 0) {
      return { done: true, reason: 'no_books', drawn: 0, remainingBooks: 0, items: [] };
    }

    const reqCount = Math.max(1, Math.min(999, Number(options.drawCount) || 10));
    const actualCount = Math.min(owned, reqCount);

    checkWriteContext(options);
    const res = await withTimeout(
      writeCb(ringService.lotteryMulti, ringService, itemType, itemId, numUnitType, actualCount),
      25000,
      '批量抽取洗练词条'
    );
    if (!isServiceReplyOk(res) || (res.errStatus != null && Number(res.errStatus) !== 0)) {
      throw new Error('洗练抽取回执异常，已停止，请在游戏内核对洗练书余额');
    }

    const summaryMap = new Map();
    let maxRank = 0;
    const rawList = Array.isArray(res.lotteryResults) ? res.lotteryResults : [];
    if (rawList.length > 0) {
      for (const entry of rawList) {
        const effectId = Number(entry.ringEffectId || 0);
        const effectMaster = getRingEffectMasterForUnit(core, RingMasterUtils, effectId, validAbilityItemType);
        const rank =
          effectMaster && effectMaster.getRingRank
            ? Number(effectMaster.getRingRank() || 0)
            : Number(entry.rarity || 0);
        if (rank > maxRank) maxRank = rank;
        const name = formatRingEffectName(RingUtils, GameConst, effectMaster, effectId);
        const prev = summaryMap.get(effectId);
        if (prev) prev.count += 1;
        else summaryMap.set(effectId, { ringEffectId: effectId, name, rank, count: 1 });
      }
    } else if (Array.isArray(res.gainItems)) {
      for (const gi of res.gainItems) {
        const effectId =
          Number(gi.ringEffectId || 0) ||
          (RingUtils ? RingUtils.getRingEffectIdByAbilityItem(gi.itemType, gi.itemId) : 0);
        const effectMaster = getRingEffectMasterForUnit(core, RingMasterUtils, effectId, validAbilityItemType);
        const rank =
          effectMaster && effectMaster.getRingRank
            ? Number(effectMaster.getRingRank() || 0)
            : Number(gi.itemId || 0) % 10;
        if (rank > maxRank) maxRank = rank;
        const name = formatRingEffectName(RingUtils, GameConst, effectMaster, effectId);
        const cnt = Number(gi.count || 1);
        const prev = summaryMap.get(effectId);
        if (prev) prev.count += cnt;
        else summaryMap.set(effectId, { ringEffectId: effectId, name, rank, count: cnt });
      }
    }

    const items = [...summaryMap.values()].sort((a, b) => b.rank - a.rank || b.count - a.count);
    const remainingBooks = Number(ItemUtils.getItemCountByTypeAndId(itemType, itemId) || 0);
    const deductedBooks = owned - remainingBooks;
    if (deductedBooks < 0 || (deductedBooks === 0 && items.length === 0)) {
      throw new Error('洗练抽取回执异常（洗练书库存未扣减），已停止，请在游戏内核对');
    }
    const unconfirmed = deductedBooks === 0 && actualCount > 0;
    const verifiedDrawn = deductedBooks > 0 ? deductedBooks : 0;
    const itemMaster = ItemMasterUtils ? ItemMasterUtils.getMainMaster(itemId) : null;
    const bookName = (itemMaster && itemMaster.getName && itemMaster.getName()) || `洗练书 #${itemId}`;

    refreshGlobalHeader();

    return {
      done: unconfirmed ? true : false,
      status: unconfirmed ? 'unconfirmed' : 'done',
      unconfirmed,
      bookName,
      drawn: verifiedDrawn,
      requestedCount: actualCount,
      deductedBooks,
      remainingBooks,
      maxRank,
      items,
    };
  }

  async function installRingAbility(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法安装词条');
    }
    const ringService = await ensureRingMasterData(core);
    const RingMasterUtils = req('RingMasterUtils');
    const RingUtils = req('RingUtils');
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const { GameConst, ItemUtils } = core;

    const unitTypeKey = options.unitType === 'summon' ? 'summon' : 'character';
    const numUnitType = resolveRingUnitType(GameConst, unitTypeKey);
    const validAbilityItemType =
      unitTypeKey === 'summon'
        ? GameConst.ITEM_TYPE.SUMMON_RING_ABILITY
        : GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY;

    const unitId = Number(options.unitId || 0);
    const slotNum = Number(options.slotNum || 0);
    const ringEffectId = Number(options.ringEffectId || 0);

    if (!unitId || !slotNum || !ringEffectId) {
      throw new Error('请先选择完整的目标单位、已解锁槽位与词条');
    }

    const unitModel =
      unitTypeKey === 'summon'
        ? SummonUtils && SummonUtils.getSummonBySummonId(unitId)
        : CharacterUtils && CharacterUtils.getCharacterByCharacterId(unitId);

    if (!unitModel || !unitModel.userData || !unitModel.mainMaster) {
      throw new Error('未找到指定的魂友/神器，请刷新洗练数据后重试');
    }

    const unitCd =
      unitTypeKey === 'summon'
        ? unitModel.userData.getSummonCd()
        : unitModel.userData.getCharacterCd();
    const unitName = unitModel.mainMaster.getName ? unitModel.mainMaster.getName() : `#${unitId}`;

    const initMaster = RingMasterUtils.getInitMaster(unitModel.mainMaster.getRingInitId());
    const slotMax = initMaster && initMaster.getSlotMax ? Number(initMaster.getSlotMax() || 0) : 0;
    if (slotNum < 1 || slotNum > slotMax) {
      throw new Error(`目标槽位 ${slotNum} 超出该单位槽位范围 (1~${slotMax})`);
    }

    // SAFETY CHECK: only allow already-unlocked slots (never auto-unlock!)
    const ringSlot = unitModel.userData.getRingSlot ? unitModel.userData.getRingSlot() : null;
    if (!isUnitSlotUnlocked(RingUtils, initMaster, ringSlot, slotNum)) {
      throw new Error(`「${unitName}」槽位 ${slotNum} 尚未解锁，助手绝不自动消耗素材解锁槽位`);
    }

    // Sync learned linkings for this unit
    await requiredSync(
      callCb(ringService.list, ringService, numUnitType, unitCd),
      15000,
      '同步单位已习得词条'
    );

    const effectMaster = getRingEffectMasterForUnit(core, RingMasterUtils, ringEffectId, validAbilityItemType);
    const effectName = formatRingEffectName(RingUtils, GameConst, effectMaster, ringEffectId);

    const learnedLinkings = RingUtils.getRingLinkingsByUnit(numUnitType, unitCd) || [];
    const slotOccupied = learnedLinkings.find((lk) => Number(lk.getSlotNum?.() || 0) === slotNum);
    const currentFromLinking = slotOccupied ? Number(slotOccupied.getRingEffectId?.() || 0) : 0;
    const currentFromUserData =
      unitModel.userData.getRingAbility && typeof RingUtils.getRingAbilityId === 'function'
        ? Number(RingUtils.getRingAbilityId(unitModel.userData.getRingAbility(), slotNum) || 0)
        : 0;
    const currentSlotEffectId = currentFromLinking || currentFromUserData;

    if (options.expectedSlotEffectId != null) {
      const expectedEid = Number(options.expectedSlotEffectId);
      if (!Number.isFinite(expectedEid) || currentSlotEffectId !== expectedEid) {
        throw new Error(`「${unitName}」槽位 ${slotNum} 当前词条已变化（预期 #${options.expectedSlotEffectId}，实际 #${currentSlotEffectId}），已停止安装`);
      }
    }
    if (options.allowOverwrite === false && currentSlotEffectId > 0 && currentSlotEffectId !== ringEffectId) {
      throw new Error(`「${unitName}」槽位 ${slotNum} 已有词条 (#${currentSlotEffectId}) 且禁止覆盖，已停止安装`);
    }

    const alreadyInSlot = learnedLinkings.some(
      (lk) => lk.getRingEffectId() === ringEffectId && Number(lk.getSlotNum() || 0) === slotNum
    );
    if (alreadyInSlot) {
      return {
        status: 'skipped',
        consumedItem: false,
        unitName,
        slotNum,
        effectName,
        summary: `「${unitName}」槽位 ${slotNum} 已装备「${effectName}」`,
      };
    }

    const verifyRingSlotEquipped = async (targetLinkingId = null) => {
      try {
        await requiredSync(callCb(ringService.list, ringService, numUnitType, unitCd), 12000, '核对已装配词条');
      } catch {
        return false;
      }
      const afterLinkings = RingUtils.getRingLinkingsByUnit(numUnitType, unitCd) || [];
      if (unitModel.userData.getRingAbility && typeof RingUtils.getRingAbilityId === 'function') {
        const afterAb = Number(RingUtils.getRingAbilityId(unitModel.userData.getRingAbility(), slotNum) || 0);
        if (afterAb !== ringEffectId) return false;
      }
      if (afterLinkings.length > 0) {
        const slotHit = afterLinkings.find((lk) => Number(lk.getSlotNum?.() || 0) === slotNum);
        if (!slotHit || Number(slotHit.getRingEffectId?.() || 0) !== ringEffectId) return false;
        if (targetLinkingId != null) {
          const idHit = afterLinkings.find((lk) => (typeof lk.getId === 'function' ? lk.getId() : lk._id) === targetLinkingId);
          if (idHit && Number(idHit.getSlotNum?.() || 0) !== slotNum) return false;
        }
      }
      return true;
    };

    // Prefer an already-learned unequipped linking (free switch, 0 item consumed)
    const unequipped = learnedLinkings.find(
      (lk) => lk.getRingEffectId() === ringEffectId && !Number(lk.getSlotNum() || 0)
    );
    if (unequipped) {
      checkWriteContext(options);
      const toggleRes = await withTimeout(
        writeCb(ringService.toggle, ringService, unequipped.getId(), slotNum),
        15000,
        '装配已习得词条'
      );
      if (!isServiceReplyOk(toggleRes) || (toggleRes && toggleRes.errStatus != null && Number(toggleRes.errStatus) !== 0)) {
        return {
          status: 'unconfirmed',
          consumedItem: false,
          unitName,
          slotNum,
          effectName,
          summary: `「${unitName}」槽位 ${slotNum} 切换词条「${effectName}」回执异常，请核对是否已装备`,
        };
      }
      const verified = await verifyRingSlotEquipped(unequipped.getId());
      refreshGlobalHeader();
      if (!verified) {
        return {
          status: 'unconfirmed',
          consumedItem: false,
          unitName,
          slotNum,
          effectName,
          summary: `「${unitName}」槽位 ${slotNum} 切换词条「${effectName}」后回读未确认，请核对`,
        };
      }
      return {
        status: 'done',
        consumedItem: false,
        unitName,
        slotNum,
        effectName,
        summary: `已为「${unitName}」槽位 ${slotNum} 免费切换装配已习得词条「${effectName}」`,
      };
    }

    // Need to consume 1 inventory ability item to learn, then equip
    const learnedSameCount = learnedLinkings.filter((lk) => lk.getRingEffectId() === ringEffectId).length;
    const maxMastery =
      effectMaster && effectMaster.getRingMasteryMax && effectMaster.getRingMasteryMax() > 0
        ? Number(effectMaster.getRingMasteryMax())
        : slotMax;
    if (learnedSameCount >= maxMastery) {
      throw new Error(`「${unitName}」对「${effectName}」的习得次数已达上限 (${learnedSameCount}/${maxMastery})`);
    }

    const isAllowedAbilityItemType = (t) =>
      Number.isSafeInteger(t) &&
      t > 0 &&
      (t === validAbilityItemType ||
        (GameConst.ITEM_TYPE?.RING_ABILITY != null && t === GameConst.ITEM_TYPE.RING_ABILITY));

    // Find owned ability item in inventory
    let abilityItemType = effectMaster && effectMaster.getRingItemType ? Number(effectMaster.getRingItemType()) : 0;
    let abilityItemId = effectMaster && effectMaster.getRingItemId ? Number(effectMaster.getRingItemId()) : 0;
    if (!isAllowedAbilityItemType(abilityItemType)) {
      abilityItemType = 0;
      abilityItemId = 0;
    }
    let ownedCount =
      abilityItemType && abilityItemId
        ? Number(ItemUtils.getItemCountByTypeAndId(abilityItemType, abilityItemId) || 0)
        : 0;

    if (ownedCount <= 0) {
      const fallbackItem = ((core.dao && core.dao.UserItems) || []).find((ui) => {
        if (!ui.getCount || ui.getCount() <= 0) return false;
        const t = Number(ui.getItemType());
        if (!isAllowedAbilityItemType(t)) return false;
        return RingUtils.getRingEffectIdByAbilityItem(t, ui.getItemId()) === ringEffectId;
      });
      if (fallbackItem) {
        abilityItemType = Number(fallbackItem.getItemType());
        abilityItemId = Number(fallbackItem.getItemId());
        ownedCount = Number(fallbackItem.getCount() || 0);
      }
    }

    if (ownedCount <= 0 || !isAllowedAbilityItemType(abilityItemType) || !abilityItemId) {
      throw new Error(`背包中没有可用的词条道具「${effectName}」`);
    }

    checkWriteContext(options);
    const linkRes = await withTimeout(
      writeCb(ringService.link, ringService, abilityItemType, abilityItemId, numUnitType, unitCd, unitId),
      15000,
      '习得洗练词条'
    );
    if (!isServiceReplyOk(linkRes) || (linkRes && linkRes.errStatus != null && Number(linkRes.errStatus) !== 0)) {
      throw new Error(`习得词条「${effectName}」回执异常，请核对词条背包后再试`);
    }
    const newLinking = linkRes && linkRes.newLinking;
    const newLinkingId = newLinking ? (typeof newLinking.getId === 'function' ? newLinking.getId() : newLinking._id) : null;
    if (!newLinkingId) {
      throw new Error(`习得词条「${effectName}」失败，请稍后重试`);
    }

    try {
      checkWriteContext(options);
      const toggleRes = await withTimeout(
        writeCb(ringService.toggle, ringService, newLinkingId, slotNum),
        15000,
        '装配新习得词条'
      );
      if (!isServiceReplyOk(toggleRes) || (toggleRes && toggleRes.errStatus != null && Number(toggleRes.errStatus) !== 0)) {
        refreshGlobalHeader();
        return {
          status: 'unconfirmed',
          consumedItem: true,
          unitName,
          slotNum,
          effectName,
          summary: `已消耗 1 个词条习得「${effectName}」，但装配到「${unitName}」槽位 ${slotNum} 回执异常，请勿重复学习，直接前往游戏内装配`,
        };
      }
      const verified = await verifyRingSlotEquipped(newLinkingId);
      refreshGlobalHeader();
      if (!verified) {
        return {
          status: 'unconfirmed',
          consumedItem: true,
          unitName,
          slotNum,
          effectName,
          summary: `已消耗 1 个词条习得「${effectName}」，但装配到「${unitName}」槽位 ${slotNum} 后回读未确认，请前往游戏内核对`,
        };
      }
    } catch (toggleErr) {
      refreshGlobalHeader();
      return {
        status: 'unconfirmed',
        consumedItem: true,
        unitName,
        slotNum,
        effectName,
        summary: `已消耗 1 个词条习得「${effectName}」，但装配到「${unitName}」槽位 ${slotNum} 失败（${(toggleErr && toggleErr.message) || toggleErr}），请勿重复学习，直接前往游戏内装配`,
      };
    }

    return {
      status: 'done',
      consumedItem: true,
      unitName,
      slotNum,
      effectName,
      summary: `已消耗 1 个词条为「${unitName}」槽位 ${slotNum} 习得并装备「${effectName}」`,
    };
  }

  // ==================== 9. SMART DECK BUILDER & PRESETS ====================
  function questDeckState(core, id, iconResolver = null) {
    try {
      if (Number.isSafeInteger(id) && Math.floor(id / 1000) === core.GameConst.DECK_TYPE.QUEST) {
        const deck = req('DeckUtils')?.getDeck(id);
        if (deck?.getDeckId() === id) {
          const chars = deck.getCharacters();
          const summons = deck.getSummons();
          if (Array.isArray(chars) && Array.isArray(summons)) {
            const validChars = chars.filter(Boolean);
            const members = validChars
              .map((c) => {
                const ud = c.userData;
                const mm = c.mainMaster;
                const characterId = Number(safeCall(ud, 'getCharacterId', 0)) || 0;
                const attrCode = Number(safeCall(mm, 'getAttribute', 0)) || 0;
                return {
                  position: Number(safeCall(c, 'getPosition', 0)) || 0,
                  characterId,
                  name: safeCall(mm, 'getName', '魂友') || '魂友',
                  attr: ATTR_NAMES[attrCode] || '无',
                  iconUrl: iconResolver && characterId > 0 ? iconResolver.charIcon(characterId) : '',
                };
              })
              .sort((a, b) => a.position - b.position);
            return {
              hasCharacters: validChars.length > 0,
              charCount: validChars.length,
              empty: !chars.length && !summons.length &&
                id !== core.basic.getMainDeckId() && id !== core.basic.getDailyBulkSkipDeckId(),
              members,
            };
          }
        }
      }
    } catch {}
    return { hasCharacters: false, charCount: 0, empty: false, members: [] };
  }

  function getDeckServiceOrThrow(core) {
    const deckService = core.Singleton[core.SingletonConst.SERVICE_DECK];
    if (!deckService) {
      throw new Error('当前客户端未加载 DeckService 编队模块');
    }
    return deckService;
  }

  function createAssetIconResolver(core) {
    const ResourceConstants = req('ResourceConstants');
    let hostUrl = '';
    let webLoader = null;
    try {
      const loader = core && core.Singleton && core.Singleton[core.SingletonConst.ASSET_LOADER];
      hostUrl =
        (loader && typeof loader.getHostUrl === 'function' && loader.getHostUrl()) ||
        (loader && loader._hostUrl) ||
        '';
      if (hostUrl && !hostUrl.endsWith('/')) hostUrl += '/';
      webLoader = (loader && loader._loader) || loader || null;
    } catch {}
    const iconConst = (ResourceConstants && ResourceConstants.ICON) || {};
    const charPrefix = iconConst.CHARACTER || 'image/character/icon/';
    const resolveUrl = (...relCandidates) => {
      if (!hostUrl) return '';
      for (const rel of relCandidates) {
        if (!rel) continue;
        const cleanRel = String(rel).replace(/^\/+/, '');
        try {
          if (
            webLoader &&
            typeof webLoader._convertToMD5Path === 'function' &&
            typeof webLoader._makeRemoteUrl === 'function'
          ) {
            const fullKey = hostUrl + cleanRel;
            const hasHit =
              webLoader._manifest && typeof webLoader._manifest.getManifestData === 'function'
                ? Boolean(webLoader._manifest.getManifestData(fullKey) || webLoader._manifest.getManifestData(cleanRel))
                : true;
            if (!hasHit && relCandidates.length > 1) continue;
            const md5Path = webLoader._convertToMD5Path(fullKey);
            const finalUrl = webLoader._makeRemoteUrl(md5Path);
            if (finalUrl && /^https?:\/\//i.test(finalUrl)) return finalUrl;
          }
        } catch {}
      }
      const first = relCandidates.find(Boolean);
      return first ? `${hostUrl}${String(first).replace(/^\/+/, '')}` : '';
    };
    return {
      enemyIcon: (id, resourceId = 0, summonId = 0, charId = 0) => {
        const cands = [];
        const pushUnique = (p) => { if (p && !cands.includes(p)) cands.push(p); };
        const hasManifest = Boolean(webLoader && webLoader._manifest && typeof webLoader._manifest.getManifestData === 'function');
        const enemyStandPrefix = (ResourceConstants && ResourceConstants.ILLUSTRATION && ResourceConstants.ILLUSTRATION.ENEMY) || 'image/enemy/stand/';
        const summonIconPrefix = iconConst.SUMMON || 'image/summon/icon/';
        if (iconConst.ENEMY) {
          if (resourceId > 0) pushUnique(`${iconConst.ENEMY}${resourceId}.png`);
          if (id > 0) pushUnique(`${iconConst.ENEMY}${id}.png`);
        } else if (hasManifest) {
          if (resourceId > 0) {
            pushUnique(`image/enemy/icon/${resourceId}.png`);
            pushUnique(`image/enemy/face/${resourceId}.png`);
          }
          if (id > 0) {
            pushUnique(`image/enemy/icon/${id}.png`);
            pushUnique(`image/enemy/face/${id}.png`);
          }
        }
        if (summonId > 0) pushUnique(`${summonIconPrefix}${summonId}.png`);
        if (charId > 0) pushUnique(`${charPrefix}${charId}.png`);
        if (resourceId > 0) pushUnique(`${enemyStandPrefix}${resourceId}.png`);
        if (id > 0) pushUnique(`${enemyStandPrefix}${id}.png`);
        return resolveUrl(...cands);
      },
      charIcon: (charId) => (charId ? resolveUrl(`${charPrefix}${charId}.png`) : ''),
    };
  }

  function summarizeDeckModel(dm, activeDeckId, iconResolver = null) {
    if (!dm) return null;
    const resolver = iconResolver || createAssetIconResolver(getCore());
    const deckId = dm.getDeckId();
    const chars = (dm.getCharacters ? dm.getCharacters() : []).map((c) => {
      const mm = c.mainMaster;
      const ud = c.userData;
      const attrCode = mm && mm.getAttribute ? Number(mm.getAttribute() || 0) : 0;
      const equips = dm.getEquipments ? dm.getEquipments(ud.getCharacterCd()) || [] : [];
      const characterId = ud && ud.getCharacterId ? ud.getCharacterId() : 0;
      return {
        position: c.getPosition ? Number(c.getPosition()) : 0,
        characterId,
        name: (mm && mm.getName && mm.getName()) || '魂友',
        attr: ATTR_NAMES[attrCode] || '无',
        attrCode,
        level: ud && ud.getLevel ? Number(ud.getLevel() || 1) : 1,
        equipCount: equips.length,
        iconUrl: resolver ? resolver.charIcon(characterId) : '',
      };
    });
    const summons = (dm.getSummons ? dm.getSummons() : []).map((s) => {
      const mm = s.mainMaster;
      const ud = s.userData;
      const attrCode = mm && mm.getAttribute ? Number(mm.getAttribute() || 0) : 0;
      return {
        position: s.getPosition ? Number(s.getPosition()) : 0,
        summonId: ud && ud.getSummonId ? ud.getSummonId() : 0,
        name: (mm && mm.getName && mm.getName()) || '神器',
        attr: ATTR_NAMES[attrCode] || '无',
        attrCode,
        level: ud && ud.getLevel ? Number(ud.getLevel() || 1) : 1,
      };
    });
    let totalStatus = 0;
    try {
      totalStatus = dm.getTotalStatus ? Number(dm.getTotalStatus() || 0) : 0;
    } catch {}
    const grp =
      typeof dm.getGroup === 'function' && Number(dm.getGroup()) > 0
        ? Number(dm.getGroup())
        : Math.floor(((deckId % 1000) - 1) / 10) + 1;
    return {
      deckId,
      group: grp,
      name: (dm.getDeckName && dm.getDeckName()) || `编队 ${deckId}`,
      isDefault: deckId === activeDeckId,
      totalStatus,
      characters: chars,
      summons,
    };
  }

  async function getDeckOverview() {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法读取编队数据');
    }
    const DeckUtils = req('DeckUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const EventBoostGroupMasterUtils = req('EventBoostGroupMasterUtils');
    const { GameConst, basic } = core;

    const activeDeckId = (basic.getDailyBulkSkipDeckId && basic.getDailyBulkSkipDeckId()) || basic.getMainDeckId();
    const rawDecks = (DeckUtils && DeckUtils.getDecks ? DeckUtils.getDecks() : []).filter(
      (d) => d && d.getType && d.getType() === GameConst.DECK_TYPE.QUEST
    );
    const decks = rawDecks.map((d) => summarizeDeckModel(d, activeDeckId)).filter(Boolean);

    const activeEvents = [];
    try {
      if (EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function') {
        const evs = EventMasterUtils.getMainMasterAvailable() || [];
        for (const ev of evs) {
          const eventId = ev.getEventId();
          let boostUnitCount = 0;
          try {
            const fm = EventMasterUtils.getFeatureMaster && EventMasterUtils.getFeatureMaster(eventId);
            const bgId = fm && fm.getBoostGroupId && fm.getBoostGroupId();
            if (bgId && EventBoostGroupMasterUtils) {
              const groups = EventBoostGroupMasterUtils.getEventBoostGroupMasters(bgId) || [];
              const uniq = new Set();
              for (const g of groups) {
                const ugs = EventBoostGroupMasterUtils.getEventBoostUnitGroupMasters(g.getBoostUnitGroupId()) || [];
                for (const u of ugs) uniq.add(`${u.getTargetType()}:${u.getTargetId()}`);
              }
              boostUnitCount = uniq.size;
            }
          } catch {}
          activeEvents.push({
            eventId,
            name: ev.getName ? ev.getName() : `活动 #${eventId}`,
            boostUnitCount,
          });
        }
      }
    } catch {}

    return { decks, activeEvents };
  }

  function reclaimIdleMemory(options = {}) {
    try {
      const cc = window.cc;
      if (!cc) return { ok: false, reason: 'no_cc' };
      const core = getCore();
      if (!core || !core.ready) {
        return { ok: false, skipped: true, reason: 'not_ready' };
      }
      const place = getCurrentPlace(core);
      if (!place || !place.inGame || place.key === 'BOOT' || place.key === 'TITLE' || place.key === 'LOADING') {
        return { ok: false, skipped: true, reason: 'not_in_game' };
      }
      const battleRoot = core.SceneConst && core.SceneConst.ROOT_NAME ? core.SceneConst.ROOT_NAME.BATTLE : 'BATTLE';
      const actualRoot = core.sceneMgr && core.sceneMgr._currentRootName;
      const inBattle =
        place.key === 'BATTLE' ||
        actualRoot === battleRoot ||
        actualRoot === 'BATTLE' ||
        isBattleSceneActive();
      const transitioning = Boolean(core.sceneMgr && core.sceneMgr.isDuringTransition && core.sceneMgr.isDuringTransition());
      const resumableBattle = Boolean(
        core.dao && core.dao.BattleSession && typeof core.dao.BattleSession.canResume === 'function' && core.dao.BattleSession.canResume()
      );
      if (inBattle || transitioning || isClientLoading() || resumableBattle) {
        return { ok: false, skipped: true, reason: 'busy_or_battle' };
      }
      if (options.uncacheAudio && cc.audioEngine && typeof cc.audioEngine.uncacheAll === 'function') {
        try { cc.audioEngine.uncacheAll(); } catch {}
      }
      // Do NOT call cc.assetManager.releaseUnusedAssets() or ResourceUtils.autoReleaseResourceCache()
      // while standing on HOME/lobby: both destroy mounted HUD/Header/Footer/Spine textures in Cocos 2.4.
      if (cc.sys && typeof cc.sys.garbageCollect === 'function') {
        try { cc.sys.garbageCollect(); } catch {}
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  let lastPowerSaverState = null;
  let lastPowerSaverCc = null;

  function setPowerSaver(enabled) {
    try {
      const on = Boolean(enabled);
      const fps = on ? 15 : 60;
      const cc = window.cc;
      const canSetFps = Boolean(cc && cc.game && typeof cc.game.setFrameRate === 'function');
      const canSetRetina = Boolean(cc && cc.view && typeof cc.view.enableRetina === 'function');
      if (!canSetFps && !canSetRetina) {
        return { ok: false, reason: 'cc_not_ready' };
      }
      if (lastPowerSaverState === on && lastPowerSaverCc === cc) {
        return { ok: true, fps, unchanged: true };
      }
      if (canSetFps) {
        cc.game.setFrameRate(fps);
      }
      if (canSetRetina) {
        try { cc.view.enableRetina(!on); } catch {}
      }
      lastPowerSaverState = on;
      lastPowerSaverCc = cc;
      return { ok: true, fps };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  function isBattleSceneActive() {
    try {
      const core = getCore();
      if (!core || !core.ready) return false;
      const rootName = core.sceneMgr && core.sceneMgr._currentRootName;
      if (core.SceneConst && core.SceneConst.ROOT_NAME && rootName === core.SceneConst.ROOT_NAME.BATTLE) {
        return true;
      }
      const BattleLoader = req('BattleLoader');
      const loader = BattleLoader && BattleLoader.getInstance ? BattleLoader.getInstance() : null;
      const bSys = loader && typeof loader.getBattleSystem === 'function' ? loader.getBattleSystem() : null;
      if (bSys && bSys.getBattleFsm && bSys.getBattleFsm()) return true;
    } catch {}
    return false;
  }

  // ==================== PARTY STATUS MONITOR (SPEED TUNING) ====================
  function normalizeCritPercent(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return null;
    if (n === 0) return 0;
    if (n > 0 && n < 1) return Math.round(n * 1000) / 10; // 小数 0.15 -> 15%
    if (n > 250) return Math.round((n / 100) * 10) / 10; // 万分比 1500 -> 15%
    return Math.round(n * 10) / 10;
  }

  function extractCritRateFromText(text, requireTeam = false) {
    if (!text) return 0;
    const str = String(text);
    const clauses = str.split(/[。、\n，,]/).map((s) => s.trim()).filter(Boolean);
    const isWholeTeam = /味方全体|味方全體|我方全体|我方全體|全队|全隊|味方全員|全体の味方|属性の味方|屬性的我方|己方全体|己方全體/i.test(str);
    let best = 0;
    for (const cl of clauses) {
      // 严防把「クリティカルダメージ / 暴击伤害 / 爆伤」误算成暴击率！
      if (/クリティカル(?:ダメージ|威力)|暴[击擊]伤[害]|暴[击擊]傷[害]|爆[伤傷]/i.test(cl) &&
          !/クリティカル(?:発生)?率|暴[击擊]率|会心率|會心率|CRT率/i.test(cl)) {
        continue;
      }
      if (!/(?:クリティカル(?:発生)?率|暴[击擊]率|会心率|會心率|(?<![A-Z])CRT(?:率)?(?![A-Z]))/i.test(cl)) {
        continue;
      }
      if (/DOWN|ダウン|低下|下降|降低|減少|减少/i.test(cl) && !/UP|アップ|上昇|提升|増加|增加|\+/i.test(cl)) {
        continue;
      }
      const clTeam = isWholeTeam || /味方全体|味方全體|我方全体|我方全體|全队|全隊|味方全員|属性の味方|屬性的我方/i.test(cl);
      if (requireTeam && !clTeam) continue;
      if (!requireTeam && clTeam) continue;
      const m = cl.match(/(?:クリティカル(?:発生)?率|暴[击擊]率|会心率|會心率|(?<![A-Z])CRT(?:率)?(?![A-Z]))[^。、\d]{0,12}(\d{1,3}(?:\.\d+)?)\s*[%％]?/i) ||
        cl.match(/(\d{1,3}(?:\.\d+)?)\s*[%％]\s*(?:UP|アップ|上昇|提升|增加)?/i);
      if (m && m[1]) {
        const val = Number(m[1]);
        if (Number.isFinite(val) && val > 0 && val <= 150) {
          best = Math.max(best, val);
        }
      }
    }
    return best;
  }

  function readModelCritPercent(obj, methods) {
    if (!obj) return null;
    for (const fn of methods) {
      if (typeof obj[fn] === 'function') {
        try {
          const val = normalizeCritPercent(obj[fn]());
          if (val !== null) return val;
        } catch {}
      }
    }
    return null;
  }

  function readUnitStatBundle(model) {
    if (!model) return { hp: 0, atk: 0, matk: 0, def: 0, mdef: 0, spd: 0, mind: 0, crit: 0 };
    const crit = readModelCritPercent(model, ['getCriticalRate', 'getCritical', 'getCrit']) ?? 0;
    return {
      hp: Math.round(Number(safeCall(model, 'getHp', 0)) || 0),
      atk: Math.round(Number(safeCall(model, 'getAtkPhysics', 0)) || 0),
      matk: Math.round(Number(safeCall(model, 'getAtkMagic', 0)) || 0),
      def: Math.round(Number(safeCall(model, 'getDefPhysics', 0)) || 0),
      mdef: Math.round(Number(safeCall(model, 'getDefMagic', 0)) || 0),
      spd: Math.round(Number(safeCall(model, 'getSpd', 0)) || 0),
      mind: Math.round(Number(safeCall(model, 'getMind', 0)) || 0),
      crit,
    };
  }

  function addStatBundles(a, b) {
    return {
      hp: (a.hp || 0) + (b.hp || 0),
      atk: (a.atk || 0) + (b.atk || 0),
      matk: (a.matk || 0) + (b.matk || 0),
      def: (a.def || 0) + (b.def || 0),
      mdef: (a.mdef || 0) + (b.mdef || 0),
      spd: (a.spd || 0) + (b.spd || 0),
      mind: (a.mind || 0) + (b.mind || 0),
      crit: Math.round(((a.crit || 0) + (b.crit || 0)) * 10) / 10,
    };
  }

  function withPassiveTurnContext(core, fn) {
    let root = null;
    let patched = false;
    let hadOwn = false;
    let prevVal;
    try {
      const sm = core && core.Singleton && core.SingletonConst && core.Singleton[core.SingletonConst.SCENE_MANAGER];
      root = sm && typeof sm.getCurrentRoot === 'function' ? sm.getCurrentRoot() : null;
      if (root && !root.battleLoader) {
        hadOwn = Object.prototype.hasOwnProperty.call(root, 'battleLoader');
        prevVal = root.battleLoader;
        root.battleLoader = { getBattleSystem: () => ({ totalTurnCount: 1 }) };
        patched = true;
      }
    } catch {}
    try {
      return fn();
    } finally {
      if (patched && root) {
        try {
          if (hadOwn) root.battleLoader = prevVal;
          else delete root.battleLoader;
        } catch {}
      }
    }
  }

  function readDeckCharacterStats(c, core) {
    if (!c) return { hp: 0, atk: 0, matk: 0, def: 0, mdef: 0, spd: 0, mind: 0, crit: 0 };
    return withPassiveTurnContext(core, () => {
      const pick = (...methods) => {
        for (const fn of methods) {
          if (typeof c[fn] === 'function') {
            try {
              const v = Number(c[fn]());
              if (Number.isFinite(v) && v >= 0) return Math.round(v);
            } catch {}
          }
        }
        return 0;
      };
      const crit = readModelCritPercent(c, [
        'getCriticalRateWithPassive', 'getCriticalWithPassive', 'getCritWithPassive',
        'getCriticalRateWithEquipAndRingAbility', 'getCriticalWithEquipAndRingAbility',
        'getCriticalRateWithEquip', 'getCriticalWithEquip',
        'getCriticalRate', 'getCritical', 'getCrit',
      ]) ?? 0;
      return {
        hp: pick('getHpWithPassive', 'getHpWithEquipAndRingAbility', 'getHpWithEquip', 'getHp'),
        atk: pick('getAtkPhysicsWithPassive', 'getAtkPhysicsWithEquipAndRingAbility', 'getAtkPhysicsWithEquip', 'getAtkPhysics'),
        matk: pick('getAtkMagicWithPassive', 'getAtkMagicWithEquipAndRingAbility', 'getAtkMagicWithEquip', 'getAtkMagic'),
        def: pick('getDefPhysicsWithPassive', 'getDefPhysicsWithEquipAndRingAbility', 'getDefPhysicsWithEquip', 'getDefPhysics'),
        mdef: pick('getDefMagicWithPassive', 'getDefMagicWithEquipAndRingAbility', 'getDefMagicWithEquip', 'getDefMagic'),
        spd: pick('getSpdWithPassive', 'getSpdWithEquipAndRingAbility', 'getSpdWithEquip', 'getSpd'),
        mind: pick('getMindWithPassive', 'getMindWithEquipAndRingAbility', 'getMindWithEquip', 'getMind'),
        crit,
      };
    });
  }

  function tryReadBattlePartyUnits(core, iconResolver) {
    try {
      const BattleLoader = req('BattleLoader');
      const loader = BattleLoader && BattleLoader.getInstance ? BattleLoader.getInstance() : null;
      const bSys = loader && typeof loader.getBattleSystem === 'function' ? loader.getBattleSystem() : null;
      if (!bSys || !bSys.getBattleFsm || !bSys.getBattleFsm()) return null;

      let rawUnits = null;
      for (const fn of ['getPlayerUnits', 'getAllyUnits', 'getPartyUnits', 'getAlivePlayerUnits']) {
        if (typeof bSys[fn] === 'function') {
          const res = bSys[fn]();
          if (Array.isArray(res) && res.length > 0) {
            rawUnits = res;
            break;
          }
        }
      }
      if (!rawUnits) {
        const cand = bSys.playerUnits || bSys._playerUnits || bSys.allyUnits || bSys._allyUnits;
        if (Array.isArray(cand) && cand.length > 0) rawUnits = cand;
      }
      if (!rawUnits || !rawUnits.length) return null;

      const CharacterMasterUtils = req('CharacterMasterUtils');
      const members = [];
      rawUnits.forEach((u, idx) => {
        if (!u) return;
        const st = u.unitModel || u.status || u._status || u.unitStatus || u;
        const hp = Math.round(Number(
          safeCall(u, 'getMaxHp', 0) || safeCall(st, 'getMaxHp', 0) || safeCall(u, 'getHp', 0) || safeCall(st, 'getHp', 0) ||
          st.maxHp || st.hp || 0
        ));
        const atk = Math.round(Number(
          safeCall(u, 'getAtkPhysics', 0) || safeCall(st, 'getAtkPhysics', 0) || safeCall(u, 'getAtk', 0) ||
          st.atkPhysics || st.atk || 0
        ));
        const matk = Math.round(Number(
          safeCall(u, 'getAtkMagic', 0) || safeCall(st, 'getAtkMagic', 0) || safeCall(u, 'getMatk', 0) ||
          st.atkMagic || st.matk || 0
        ));
        const def = Math.round(Number(
          safeCall(u, 'getDefPhysics', 0) || safeCall(st, 'getDefPhysics', 0) || safeCall(u, 'getDef', 0) ||
          st.defPhysics || st.def || 0
        ));
        const mdef = Math.round(Number(
          safeCall(u, 'getDefMagic', 0) || safeCall(st, 'getDefMagic', 0) || safeCall(u, 'getMdef', 0) ||
          st.defMagic || st.mdef || 0
        ));
        const spd = Math.round(Number(
          safeCall(u, 'getSpd', 0) || safeCall(st, 'getSpd', 0) || safeCall(u, 'getSpeed', 0) ||
          st.spd || st.speed || 0
        ));
        const mind = Math.round(Number(
          safeCall(u, 'getMind', 0) || safeCall(st, 'getMind', 0) || st.mind || 0
        ));
        const rawBattleCrit =
          readModelCritPercent(u, ['getCriticalRate', 'getCritical', 'getCrit']) ??
          readModelCritPercent(st, ['getCriticalRate', 'getCritical', 'getCrit']) ??
          normalizeCritPercent(st.criticalRate ?? st.critical ?? st.crit ?? u.criticalRate ?? u.critical ?? null);
        const crit = rawBattleCrit !== null ? rawBattleCrit : 0;
        if (hp <= 0 && atk <= 0 && matk <= 0 && spd <= 0) return;

        const charId = Number(
          safeCall(u, 'getCharacterId', 0) ||
          safeCall(u.unitModel && u.unitModel.userData, 'getCharacterId', 0) ||
          safeCall(u.characterModel && u.characterModel.userData, 'getCharacterId', 0) ||
          u.characterId || u._characterId || 0
        );
        const mm = charId > 0 && CharacterMasterUtils && CharacterMasterUtils.getMainMaster
          ? CharacterMasterUtils.getMainMaster(charId)
          : (u.mainMaster || (u.unitModel && u.unitModel.mainMaster) || null);
        const attrCode = Number(safeCall(mm, 'getAttribute', 0) || safeCall(u, 'getAttribute', 0) || 0);
        const name = safeCall(mm, 'getName', '') || safeCall(u, 'getName', '') || `成员 ${idx + 1}`;
        const position = Number(safeCall(u, 'getPosition', 0) || u.position || (idx + 1));
        members.push({
          position,
          characterId: charId,
          name,
          attr: ATTR_NAMES[attrCode] || '无',
          attrCode,
          level: Number(safeCall(u, 'getLevel', 0) || safeCall(u.unitModel && u.unitModel.userData, 'getLevel', 0) || 0),
          equipCount: 0,
          iconUrl: iconResolver && charId > 0 ? iconResolver.charIcon(charId) : '',
          stats: { hp, atk, matk, def, mdef, spd, mind, crit },
          critDetail: {
            total: crit,
            source: 'battle',
            tooltip: `战斗中实时暴击率：${crit}%`,
          },
        });
      });
      if (!members.length) return null;
      members.sort((a, b) => a.position - b.position);
      return members;
    } catch {
      return null;
    }
  }

  function getPartyStatus(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      return { ok: false, error: '游戏尚未进入主页，无法读取队伍属性' };
    }
    const DeckUtils = req('DeckUtils');
    const iconResolver = createAssetIconResolver(core);
    const mainDeckId = Number(safeCall(core.basic, 'getMainDeckId', 0)) || 0;
    const requestedDeckId = Number(options.deckId) || 0;

    // Collect available quest decks for quick switching
    const availableDecks = [];
    try {
      const rawDecks = (DeckUtils && DeckUtils.getDecks ? DeckUtils.getDecks() : []).filter(
        (d) => d && d.getType && d.getType() === core.GameConst.DECK_TYPE.QUEST
      );
      for (const d of rawDecks) {
        const did = d.getDeckId();
        const grp =
          typeof d.getGroup === 'function' && Number(d.getGroup()) > 0
            ? Number(d.getGroup())
            : Math.floor(((did % 1000) - 1) / 10) + 1;
        availableDecks.push({
          id: did,
          group: grp,
          name: safeCall(d, 'getDeckName', `编队 ${did}`) || `编队 ${did}`,
          isDefault: did === mainDeckId,
        });
      }
    } catch {}

    const tryReadCurrentDeckSceneDeckId = () => {
      try {
        if (typeof cc === 'undefined' || !cc.director || typeof cc.director.getScene !== 'function') return 0;
        const validIds = new Set(availableDecks.map((d) => Number(d.id)));
        if (!validIds.size) return 0;
        const scene = cc.director.getScene();
        if (!scene) return 0;
        const queue = [scene];
        let visited = 0;
        const pickValid = (v) => {
          const n = Number(v);
          return Number.isSafeInteger(n) && validIds.has(n) ? n : 0;
        };
        while (queue.length > 0 && visited < 400) {
          const node = queue.shift();
          visited++;
          if (!node || !node.activeInHierarchy) continue;
          const comps = node._components || [];
          for (const comp of comps) {
            if (!comp) continue;
            const cName = String((comp.constructor && comp.constructor.name) || comp.__classname__ || '');
            if (!/Deck|Party|Formation/i.test(cName)) continue;
            const direct =
              pickValid(comp.currentDeckId) ||
              pickValid(comp.selectedDeckId) ||
              pickValid(comp._currentDeckId) ||
              pickValid(comp._selectedDeckId) ||
              pickValid(comp.deckId) ||
              pickValid(comp._deckId) ||
              pickValid(safeCall(comp, 'getCurrentDeckId', 0)) ||
              pickValid(safeCall(comp, 'getDeckId', 0)) ||
              pickValid(safeCall(comp.currentDeck || comp._currentDeck || comp.deckModel || comp._deckModel || comp.deck, 'getDeckId', 0));
            if (direct > 0) return direct;
          }
          if (Array.isArray(node.children)) {
            for (const ch of node.children) {
              if (ch && ch.activeInHierarchy) queue.push(ch);
            }
          }
        }
      } catch {}
      return 0;
    };

    let source = 'deck';
    let sourceLabel = '编队面板';
    const activeSceneDeckId = !requestedDeckId ? tryReadCurrentDeckSceneDeckId() : 0;
    let deckId = requestedDeckId || activeSceneDeckId || mainDeckId;
    let deckName = '';
    let members = null;

    // If auto mode (no specific deck requested) and in battle, prefer live battle unit stats
    if (!requestedDeckId && isBattleSceneActive()) {
      const liveMembers = tryReadBattlePartyUnits(core, iconResolver);
      if (liveMembers && liveMembers.length > 0) {
        members = liveMembers;
        source = 'battle';
        sourceLabel = '战斗中实时';
        deckName = '当前战斗队伍';
      }
    }

    if (!members) {
      let dm = deckId && DeckUtils && DeckUtils.getDeck ? DeckUtils.getDeck(deckId) : null;
      if (!dm && availableDecks.length > 0 && DeckUtils && DeckUtils.getDeck) {
        deckId = availableDecks[0].id;
        dm = DeckUtils.getDeck(deckId);
      }
      if (!dm) {
        return { ok: false, error: '未找到可读取的编队数据', availableDecks };
      }
      deckName = safeCall(dm, 'getDeckName', `编队 ${deckId}`) || `编队 ${deckId}`;
      const grp =
        typeof dm.getGroup === 'function' && Number(dm.getGroup()) > 0
          ? Number(dm.getGroup())
          : Math.floor(((deckId % 1000) - 1) / 10) + 1;
      sourceLabel = `G${grp} · #${deckId} · ${deckName}`;

      const rawChars = (typeof dm.getCharacters === 'function' ? dm.getCharacters() : []).filter(Boolean);
      const rawSummons = (typeof dm.getSummons === 'function' ? dm.getSummons() : []).filter(Boolean);
      const AbilityMasterUtils = req('AbilityMasterUtils');
      const RingMasterUtils = req('RingMasterUtils');
      const RingUtils = req('RingUtils');

      const fmtPassiveText = (pm) => {
        if (!pm) return '';
        let desc = String(safeCall(pm, 'getDescription', '') || safeCall(pm.effectMaster, 'getDescription', '') || safeCall(pm.mainMaster, 'getDescription', '') || '');
        if (desc.includes('{') && AbilityMasterUtils && typeof AbilityMasterUtils.getTextFormatValueMap === 'function' && pm.effectMaster) {
          try {
            const map = AbilityMasterUtils.getTextFormatValueMap(desc, pm.effectMaster, 1);
            if (map && typeof map === 'object') {
              for (const [k, v] of Object.entries(map)) {
                if (v !== undefined && v !== null) desc = desc.split(`{${k}}`).join(String(v));
              }
            }
          } catch {}
        }
        return desc;
      };

      const extractAttrScopedTeamCrit = (txt) => {
        const val = extractCritRateFromText(txt, true);
        if (val <= 0) return { val: 0, attrMask: 0 };
        // 若文本明确限定了单一属性（如「光属性の味方」「火屬性我方」），仅对该属性生效；否则全属性生效 (attrMask=0)
        const attrChecks = [
          [1, /火(?:属性|屬性)/],
          [2, /水(?:属性|屬性)/],
          [3, /[風风](?:属性|屬性)/],
          [4, /土(?:属性|屬性)/],
          [5, /光(?:属性|屬性)/],
          [6, /[闇暗](?:属性|屬性)/],
        ];
        const hits = attrChecks.filter(([, re]) => re.test(txt)).map(([code]) => code);
        return { val, attrMask: hits.length === 1 ? hits[0] : 0 };
      };

      const readUnitPassiveCrit = (unitModel) => {
        let selfCrit = 0;
        const teamEntries = [];
        try {
          for (const pm of (unitModel && unitModel.passiveModels) || []) {
            const txt = fmtPassiveText(pm);
            if (!txt) continue;
            selfCrit += extractCritRateFromText(txt, false);
            const tEntry = extractAttrScopedTeamCrit(txt);
            if (tEntry.val > 0) teamEntries.push(tEntry);
          }
        } catch {}
        return { selfCrit: Math.round(selfCrit * 10) / 10, teamEntries };
      };

      const readEquipPassiveCrit = (eq) => {
        let total = 0;
        try {
          const am = eq && eq.abilityModel;
          if (am) {
            const txt = fmtPassiveText(am);
            if (txt && !/敵単体|敵全体|敌单体|敌全体/.test(txt)) {
              total += extractCritRateFromText(txt, false);
            }
          }
        } catch {}
        return Math.round(total * 10) / 10;
      };

      const readCharRingCrit = (mm, ud) => {
        let total = 0;
        try {
          if (!RingMasterUtils || !RingUtils || !mm || !ud || typeof mm.getRingInitId !== 'function') return 0;
          const initMaster = RingMasterUtils.getInitMaster(mm.getRingInitId());
          const slotMax = initMaster && initMaster.getSlotMax ? Number(initMaster.getSlotMax() || 0) : 0;
          const ringSlot = ud.getRingSlot ? ud.getRingSlot() : null;
          const ringAbility = ud.getRingAbility ? ud.getRingAbility() : null;
          const validType = core.GameConst && core.GameConst.ITEM_TYPE && core.GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY;
          for (let s = 1; s <= slotMax; s++) {
            if (!isUnitSlotUnlocked(RingUtils, initMaster, ringSlot, s)) continue;
            const eid = ringAbility ? Number(RingUtils.getRingAbilityId(ringAbility, s) || 0) : 0;
            if (!eid) continue;
            const em = getRingEffectMasterForUnit(core, RingMasterUtils, eid, validType);
            const eName = formatRingEffectName(RingUtils, core.GameConst, em, eid);
            total += extractCritRateFromText(eName, false);
          }
        } catch {}
        return Math.round(total * 10) / 10;
      };

      // 预扫全队魂友光环 & 主副神器被动暴击率（按属性精准匹配，不把光属性暴击光环加给暗属性队友）
      const teamAuraEntries = [];
      const charPassiveByIdx = rawChars.map((c) => {
        const res = readUnitPassiveCrit(c);
        teamAuraEntries.push(...res.teamEntries);
        return res;
      });
      const summonAuraEntries = [];
      rawSummons.forEach((s, sIdx) => {
        const sr = readUnitPassiveCrit(s);
        summonAuraEntries.push(...sr.teamEntries);
        if (sIdx === 0 && sr.selfCrit > 0) {
          const sAttr = Number(safeCall(s && s.mainMaster, 'getAttribute', 0)) || 0;
          summonAuraEntries.push({ val: sr.selfCrit, attrMask: sAttr });
        }
      });
      const sumEntriesForAttr = (entries, attrCode) =>
        Math.round(entries.filter((e) => !e.attrMask || e.attrMask === attrCode).reduce((a, b) => a + b.val, 0) * 10) / 10;

      members = rawChars
        .map((c, idx) => {
          const ud = c.userData;
          const mm = c.mainMaster;
          const characterId = Number(safeCall(ud, 'getCharacterId', 0)) || 0;
          const cd = safeCall(ud, 'getCharacterCd', null);
          const attrCode = Number(safeCall(mm, 'getAttribute', 0)) || 0;
          const equips = (cd && typeof dm.getEquipments === 'function' ? dm.getEquipments(cd) : []) || [];
          let modelEquipCount = equips.length;
          try {
            if (Array.isArray(c.equipments) && c.equipments.length > modelEquipCount) {
              modelEquipCount = c.equipments.length;
            }
          } catch {}
          const base = readUnitStatBundle(c);
          let equipSum = { hp: 0, atk: 0, matk: 0, def: 0, mdef: 0, spd: 0, mind: 0, crit: 0 };
          let equipPassiveCrit = 0;
          for (const eq of equips) {
            if (!eq) continue;
            equipSum = addStatBundles(equipSum, readUnitStatBundle(eq));
            equipPassiveCrit += readEquipPassiveCrit(eq);
          }
          equipPassiveCrit = Math.round(equipPassiveCrit * 10) / 10;
          const deckTeamAuraCrit = sumEntriesForAttr(teamAuraEntries, attrCode);
          const summonAuraCrit = sumEntriesForAttr(summonAuraEntries, attrCode);

          // 读取天生暴击率（主表 + 模型）与官方含被动暴击率，并补齐游戏面板不显示的自身/全队/神器/洗练/武器被动暴击率
          const innateCrit =
            readModelCritPercent(c, ['getCriticalRate', 'getCritical', 'getCrit']) ??
            readModelCritPercent(mm, ['getCriticalRate', 'getCritical', 'getCrit']) ??
            normalizeCritPercent(mm && mm._data ? (mm._data.criticalRate ?? mm._data.critical ?? mm._data.crit) : null) ??
            0;
          const officialPassiveCrit = withPassiveTurnContext(core, () => readModelCritPercent(c, [
            'getCriticalRateWithPassive', 'getCriticalWithPassive', 'getCritWithPassive',
          ]));
          const officialEquipRingCrit = readModelCritPercent(c, [
            'getCriticalRateWithEquipAndRingAbility', 'getCriticalWithEquipAndRingAbility',
            'getCriticalRateWithEquip', 'getCriticalWithEquip',
          ]);

          const selfPassiveCrit = (charPassiveByIdx[idx] && charPassiveByIdx[idx].selfCrit) || 0;
          const ringCrit = readCharRingCrit(mm, ud);
          const equipCrit = Math.round(((equipSum.crit || 0) + equipPassiveCrit) * 10) / 10;

          let finalCrit = 0;
          let critSource = 'computed';
          const parts = [];
          if (officialPassiveCrit !== null && officialPassiveCrit > innateCrit + equipCrit + 0.1) {
            // 官方 WithPassive 已含被动与词条，仅做展示拆解；若明显低于含光环推算值则标明差异
            const passiveDiff = Math.round((officialPassiveCrit - innateCrit - equipCrit) * 10) / 10;
            finalCrit = officialPassiveCrit;
            critSource = 'official_passive';
            parts.push(`天生 ${innateCrit}%`);
            if (equipCrit > 0) parts.push(`武器 +${equipCrit}%`);
            if (passiveDiff > 0) parts.push(`官方含被动/词条 +${passiveDiff}%`);
          } else {
            const basePlusEquip = officialEquipRingCrit !== null ? officialEquipRingCrit : Math.round((innateCrit + equipCrit) * 10) / 10;
            const ringDiff = officialEquipRingCrit !== null
              ? Math.max(0, Math.round((officialEquipRingCrit - innateCrit - equipCrit) * 10) / 10)
              : ringCrit;
            finalCrit = Math.round((basePlusEquip + (officialEquipRingCrit !== null ? 0 : ringCrit) + selfPassiveCrit + deckTeamAuraCrit + summonAuraCrit) * 10) / 10;
            parts.push(`天生 ${innateCrit}%`);
            if (equipCrit > 0) parts.push(`武器 +${equipCrit}%`);
            if (ringDiff > 0) parts.push(`洗练 +${ringDiff}%`);
            if (selfPassiveCrit > 0) parts.push(`自身被动 +${selfPassiveCrit}%`);
            if (deckTeamAuraCrit > 0) parts.push(`全队被动 +${deckTeamAuraCrit}%`);
            if (summonAuraCrit > 0) parts.push(`神器被动 +${summonAuraCrit}%`);
          }

          const hasOfficialPassiveApi =
            typeof c.getSpdWithPassive === 'function' ||
            typeof c.getHpWithPassive === 'function' ||
            typeof c.getAtkPhysicsWithPassive === 'function';
          const stats = hasOfficialPassiveApi
            ? { ...readDeckCharacterStats(c, core), crit: finalCrit }
            : { ...addStatBundles(base, equipSum), crit: finalCrit };
          return {
            position: Number(safeCall(c, 'getPosition', 0)) || 0,
            characterId,
            name: safeCall(mm, 'getName', '魂友') || '魂友',
            attr: ATTR_NAMES[attrCode] || '无',
            attrCode,
            level: Number(safeCall(ud, 'getLevel', 1)) || 1,
            equipCount: modelEquipCount,
            iconUrl: iconResolver && characterId > 0 ? iconResolver.charIcon(characterId) : '',
            stats,
            critDetail: {
              total: finalCrit,
              innate: innateCrit,
              equip: equipCrit,
              ring: ringCrit,
              selfPassive: selfPassiveCrit,
              teamAura: deckTeamAuraCrit,
              summonAura: summonAuraCrit,
              source: critSource,
              tooltip: `暴击率 ${finalCrit}%（${parts.join(' + ') || '仅基础值'}）`,
            },
            breakdown: { base, equip: equipSum },
          };
        })
        .sort((a, b) => a.position - b.position);
    }

    // Rank members by SPD descending (tie-break by position ascending) for speed tuning
    const speedOrder = members
      .slice()
      .sort((a, b) => (b.stats.spd || 0) - (a.stats.spd || 0) || a.position - b.position);
    speedOrder.forEach((m, idx) => {
      m.speedRank = idx + 1;
    });

    return {
      ok: true,
      source,
      sourceLabel,
      deckId,
      deckName,
      updatedAt: Date.now(),
      members,
      speedOrder: speedOrder.map((m) => ({
        rank: m.speedRank,
        position: m.position,
        name: m.name,
        spd: m.stats.spd,
        attr: m.attr,
      })),
      availableDecks,
    };
  }

  function verifyExpectedAccountFingerprint(expectedAccountFingerprint, actionLabel = '操作', requireFingerprint = false) {
    const expected = String(expectedAccountFingerprint || '').trim();
    const mustRequire = typeof requireFingerprint === 'object' ? Boolean(requireFingerprint?.requireFingerprint) : Boolean(requireFingerprint);
    if (!expected) {
      if (mustRequire) {
        throw new Error(`无法确认预期账号指纹，已阻止${actionLabel}`);
      }
      return;
    }
    const { ready, accountFingerprint } = getAccountIdentity();
    if (!ready || !accountFingerprint || accountFingerprint !== expected) {
      throw new Error(`账号已切换或未就绪，已阻止${actionLabel}以防跨号误操作`);
    }
  }

  function resolveFortifyMaterialSummaries(core, rawItems) {
    const ItemMasterUtils = req('ItemMasterUtils');
    const dao = core && core.dao;
    const list = [];
    for (const entry of rawItems || []) {
      if (!entry) continue;
      const count = Number(entry.count || 0);
      if (count <= 0) continue;
      const itemId = Number(entry.itemId || entry.id || (entry.master && safeCall(entry.master, 'getItemId', 0)) || 0);
      const itemType = Number(entry.itemType || (entry.master && safeCall(entry.master, 'getItemType', 0)) || 0);
      let name = entry.name || (entry.master && safeCall(entry.master, 'getName', '')) || '';
      if (!name && itemId && ItemMasterUtils && typeof ItemMasterUtils.getMainMaster === 'function') {
        const m = ItemMasterUtils.getMainMaster(itemId);
        name = safeCall(m, 'getName', '');
      }
      if (!name && itemId && dao && Array.isArray(dao.ItemMainMasters)) {
        const m = dao.ItemMainMasters.find((x) => safeCall(x, 'getItemId', 0) === itemId);
        name = safeCall(m, 'getName', '');
      }
      list.push({ itemId, itemType, name: name || `强化素材 #${itemId || '?'}`, count });
    }
    return list;
  }

  async function previewWikiUpgrade(kind, unitId, options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    verifyExpectedAccountFingerprint(options.expectedAccountFingerprint, '升级预览');
    const { GameConst, ItemUtils } = core;
    const numId = Number(unitId || 0);
    if (!numId) throw new Error('无效单位 ID');
    const accountFingerprint = computeAccountFingerprint(core.basic);

    if (kind === 'summon') {
      const SummonUtils = req('SummonUtils');
      const SummonMasterUtils = req('SummonMasterUtils');
      const live = SummonUtils && SummonUtils.getSummonBySummonId ? SummonUtils.getSummonBySummonId(numId) : null;
      if (!live || !live.userData || !live.mainMaster) throw new Error('未持有该神器');
      const name = live.mainMaster.getName();
      const curLv = Number(live.userData.getLevel());
      const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
      if (curLv >= maxLv) {
        return { canExecute: false, kind: 'summon', unitId: numId, name, curLv, maxLv, materials: [], accountFingerprint, reason: `神器「${name}」已满级 Lv.${curLv}` };
      }
      let items = [];
      if (typeof SummonUtils.getSummonAutoFortifyItems === 'function') {
        items = (SummonUtils.getSummonAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
      } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && SummonMasterUtils && SummonMasterUtils.getLevelMaster) {
        const lvM = SummonMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
        const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
        if (needExp > 0) {
          items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.SUMMON_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
        }
      }
      const materials = resolveFortifyMaterialSummaries(core, items);
      return {
        canExecute: items.length > 0,
        kind: 'summon',
        unitId: numId,
        name,
        curLv,
        maxLv,
        materials,
        accountFingerprint,
        reason: items.length > 0 ? '' : `神器强化素材不足，无法升级「${name}」`,
      };
    }

    const CharacterUtils = req('CharacterUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const live = CharacterUtils && CharacterUtils.getCharacterByCharacterId ? CharacterUtils.getCharacterByCharacterId(numId) : null;
    if (!live || !live.userData || !live.mainMaster) throw new Error('未持有该魂友');
    const name = live.mainMaster.getName();
    const curLv = Number(live.userData.getLevel());
    const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
    if (curLv >= maxLv) {
      return { canExecute: false, kind: 'character', unitId: numId, name, curLv, maxLv, materials: [], accountFingerprint, reason: `魂友「${name}」已满级 Lv.${curLv}` };
    }
    let items = [];
    if (typeof CharacterUtils.getCharacterAutoFortifyItems === 'function') {
      items = (CharacterUtils.getCharacterAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
    } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && CharacterMasterUtils && CharacterMasterUtils.getLevelMaster) {
      const lvM = CharacterMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
      const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
      if (needExp > 0) {
        items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.CHARACTER_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
      }
    }
    const materials = resolveFortifyMaterialSummaries(core, items);
    return {
      canExecute: items.length > 0,
      kind: 'character',
      unitId: numId,
      name,
      curLv,
      maxLv,
      materials,
      accountFingerprint,
      reason: items.length > 0 ? '' : `魂友经验素材不足，无法升级「${name}」`,
    };
  }

  async function previewWikiBreakthrough(kind, unitId, options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    verifyExpectedAccountFingerprint(options.expectedAccountFingerprint, '突破预览');
    const { dao, GameConst, ItemUtils } = core;
    const numId = Number(unitId || 0);
    if (!numId) throw new Error('无效单位 ID');
    const accountFingerprint = computeAccountFingerprint(core.basic);
    const gold = ItemUtils
      ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.GOLD, GameConst.ITEM_ID.GOLD) || 0)
      : 0;

    const isSummon = kind === 'summon';
    const Utils = req(isSummon ? 'SummonUtils' : 'CharacterUtils');
    const MasterUtils = req(isSummon ? 'SummonMasterUtils' : 'CharacterMasterUtils');
    const live = isSummon
      ? (Utils && Utils.getSummonBySummonId ? Utils.getSummonBySummonId(numId) : null)
      : (Utils && Utils.getCharacterByCharacterId ? Utils.getCharacterByCharacterId(numId) : null);
    if (!live || !live.userData || !live.mainMaster) throw new Error(isSummon ? '未持有该神器' : '未持有该魂友');
    const name = live.mainMaster.getName();
    const curEx = Number(safeCall(live.userData, 'getExceedLimit', 0));
    const rawMaxEx = MasterUtils && typeof MasterUtils.getMaxExceedLimit === 'function' ? MasterUtils.getMaxExceedLimit(numId) : null;
    const maxEx = rawMaxEx != null && Number.isFinite(Number(rawMaxEx)) ? Number(rawMaxEx) : 4;
    if (curEx >= maxEx) {
      return { canExecute: false, kind: isSummon ? 'summon' : 'character', unitId: numId, name, curEx, nextEx: curEx, maxEx, needPiece: 0, ownedPiece: 0, price: 0, gold, accountFingerprint, reason: `「${name}」已满破` };
    }
    const exType = safeCall(live.mainMaster, 'getExceedLimitType', 0);
    const masters = isSummon ? (dao.SummonExceedLimitMasters || []) : (dao.CharacterExceedLimitMasters || []);
    const nextM = masters.find(
      (e) => safeCall(e, 'getExceedLimitType', 0) === exType && Number(safeCall(e, 'getExceedLimit', 0)) === curEx + 1
    );
    if (!nextM) throw new Error('未找到突破配置');
    const needPiece = Number(safeCall(nextM, 'getExceedLimitPiece', 0));
    const rawPrice = typeof nextM.getExceedLimitPrice === 'function' ? nextM.getExceedLimitPrice() : null;
    const price = rawPrice === null || rawPrice === undefined || rawPrice === '' ? NaN : Number(rawPrice);
    if (!Number.isFinite(price) || price < 0) {
      throw new Error(`「${name}」突破所需金币配置无效`);
    }
    const expectedUnitType = isSummon ? GameConst.UNIT_TYPE.SUMMON : GameConst.UNIT_TYPE.CHARACTER;
    const pieceObj = (dao.UserPieces || []).find(
      (p) => safeCall(p, 'getPieceId', 0) === numId && Number(safeCall(p, 'getUnitType', 0)) === expectedUnitType
    );
    const ownedPiece = pieceObj ? Number(safeCall(pieceObj, 'getCount', 0)) : 0;
    let reason = '';
    if (needPiece <= 0 || ownedPiece < needPiece) reason = `「${name}」专属碎片不足（${ownedPiece}/${needPiece}）`;
    else if (gold < price) reason = `金币不足（持有 ${gold.toLocaleString()}，需要 ${price.toLocaleString()}）`;

    return {
      canExecute: !reason,
      kind: isSummon ? 'summon' : 'character',
      unitId: numId,
      name,
      curEx,
      nextEx: curEx + 1,
      maxEx,
      needPiece,
      ownedPiece,
      price,
      gold,
      accountFingerprint,
      reason,
    };
  }

  async function upgradeSingleUnit(kind, unitId, options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    verifyExpectedAccountFingerprint(options.expectedAccountFingerprint, '单位升级', Boolean(options.requireFingerprint));
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const numId = Number(unitId || 0);
    if (!numId) throw new Error('无效单位 ID');

    if (kind === 'summon') {
      const SummonUtils = req('SummonUtils');
      const SummonMasterUtils = req('SummonMasterUtils');
      const svc = Singleton && Singleton[SingletonConst.SERVICE_SUMMON];
      const live = SummonUtils && SummonUtils.getSummonBySummonId ? SummonUtils.getSummonBySummonId(numId) : null;
      if (!live || !live.userData || !live.mainMaster || !svc) throw new Error('未持有该神器或服务未就绪');
      const name = live.mainMaster.getName();
      const curLv = Number(live.userData.getLevel());
      const beforeExp = Number(safeCall(live.userData, 'getExp', 0)) || 0;
      if (options.expectedLevel != null) {
        const expLv = Number(options.expectedLevel);
        if (!Number.isFinite(expLv) || curLv !== expLv) {
          throw new Error(`神器「${name}」等级已变化（预期 Lv.${options.expectedLevel}，实际 Lv.${curLv}），已停止升级`);
        }
      }
      const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
      if (curLv >= maxLv) return { status: 'skipped', summary: `神器「${name}」已满级 Lv.${curLv}` };
      let items = [];
      if (typeof SummonUtils.getSummonAutoFortifyItems === 'function') {
        items = (SummonUtils.getSummonAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
      } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && SummonMasterUtils && SummonMasterUtils.getLevelMaster) {
        const lvM = SummonMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
        const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
        if (needExp > 0) {
          items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.SUMMON_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
        }
      }
      if (items.length === 0) return { status: 'skipped', summary: `神器强化素材不足，无法升级「${name}」` };
      const reply = await withTimeout(writeCb(svc.fortifyByItem, svc, live.userData.getSummonCd(), items), 15000, '升级神器');
      if (!isServiceReplyOk(reply) || (reply.errStatus != null && Number(reply.errStatus) !== 0)) {
        return { status: 'unconfirmed', upgraded: 0, summary: `神器「${name}」升级回执异常，请刷新确认` };
      }
      const after = SummonUtils.getSummonBySummonId(numId);
      const newLv = after && after.userData ? Number(after.userData.getLevel()) : curLv;
      const afterExp = after && after.userData ? (Number(safeCall(after.userData, 'getExp', beforeExp)) || 0) : beforeExp;
      refreshGlobalHeader();
      if (newLv <= curLv && afterExp <= beforeExp) {
        return { status: 'unconfirmed', upgraded: 0, summary: `神器「${name}」等级与经验均未见变化（仍为 Lv.${curLv}），请刷新核对` };
      }
      return {
        status: 'done',
        upgraded: 1,
        beforeLevel: curLv,
        afterLevel: newLv,
        beforeExp,
        afterExp,
        materials: resolveFortifyMaterialSummaries(core, items),
        summary: newLv > curLv
          ? `神器「${name}」已从 Lv.${curLv} 升级至 Lv.${newLv}`
          : `神器「${name}」经验已提升（Lv.${curLv}，+${afterExp - beforeExp} EXP）`,
      };
    }

    const CharacterUtils = req('CharacterUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const svc = Singleton && Singleton[SingletonConst.SERVICE_CHARACTER];
    const live = CharacterUtils && CharacterUtils.getCharacterByCharacterId ? CharacterUtils.getCharacterByCharacterId(numId) : null;
    if (!live || !live.userData || !live.mainMaster || !svc) throw new Error('未持有该魂友或服务未就绪');
    const name = live.mainMaster.getName();
    const curLv = Number(live.userData.getLevel());
    const beforeExp = Number(safeCall(live.userData, 'getExp', 0)) || 0;
    if (options.expectedLevel != null) {
      const expLv = Number(options.expectedLevel);
      if (!Number.isFinite(expLv) || curLv !== expLv) {
        throw new Error(`魂友「${name}」等级已变化（预期 Lv.${options.expectedLevel}，实际 Lv.${curLv}），已停止升级`);
      }
    }
    const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
    if (curLv >= maxLv) return { status: 'skipped', summary: `魂友「${name}」已满级 Lv.${curLv}` };
    let items = [];
    if (typeof CharacterUtils.getCharacterAutoFortifyItems === 'function') {
      items = (CharacterUtils.getCharacterAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
    } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && CharacterMasterUtils && CharacterMasterUtils.getLevelMaster) {
      const lvM = CharacterMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
      const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
      if (needExp > 0) {
        items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.CHARACTER_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
      }
    }
    if (items.length === 0) return { status: 'skipped', summary: `魂友经验素材不足，无法升级「${name}」` };
    const reply = await withTimeout(writeCb(svc.fortifyByItem, svc, live.userData.getCharacterCd(), items), 15000, '升级魂友');
    if (!isServiceReplyOk(reply) || (reply.errStatus != null && Number(reply.errStatus) !== 0)) {
      return { status: 'unconfirmed', upgraded: 0, summary: `魂友「${name}」升级回执异常，请刷新确认` };
    }
    const after = CharacterUtils.getCharacterByCharacterId(numId);
    const newLv = after && after.userData ? Number(after.userData.getLevel()) : curLv;
    const afterExp = after && after.userData ? (Number(safeCall(after.userData, 'getExp', beforeExp)) || 0) : beforeExp;
    refreshGlobalHeader();
    if (newLv <= curLv && afterExp <= beforeExp) {
      return { status: 'unconfirmed', upgraded: 0, summary: `魂友「${name}」等级与经验均未见变化（仍为 Lv.${curLv}），请刷新核对` };
    }
    return {
      status: 'done',
      upgraded: 1,
      beforeLevel: curLv,
      afterLevel: newLv,
      beforeExp,
      afterExp,
      materials: resolveFortifyMaterialSummaries(core, items),
      summary: newLv > curLv
        ? `魂友「${name}」已从 Lv.${curLv} 升级至 Lv.${newLv}`
        : `魂友「${name}」经验已提升（Lv.${curLv}，+${afterExp - beforeExp} EXP）`,
    };
  }

  async function exceedLimitByPiece(kind, unitId, options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    verifyExpectedAccountFingerprint(options.expectedAccountFingerprint, '专属碎片突破', Boolean(options.requireFingerprint));
    const { dao, Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const numId = Number(unitId || 0);
    if (!numId) throw new Error('无效单位 ID');

    const gold = ItemUtils
      ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.GOLD, GameConst.ITEM_ID.GOLD) || 0)
      : 0;

    if (kind === 'summon') {
      const SummonUtils = req('SummonUtils');
      const SummonMasterUtils = req('SummonMasterUtils');
      const svc = Singleton && Singleton[SingletonConst.SERVICE_SUMMON];
      const live = SummonUtils && SummonUtils.getSummonBySummonId ? SummonUtils.getSummonBySummonId(numId) : null;
      if (!live || !live.userData || !live.mainMaster || !svc) throw new Error('未持有该神器');
      const name = live.mainMaster.getName();
      const curEx = Number(safeCall(live.userData, 'getExceedLimit', 0));
      if (options.expectedCurEx != null) {
        const expEx = Number(options.expectedCurEx);
        if (!Number.isFinite(expEx) || curEx !== expEx) {
          throw new Error(`神器「${name}」突破状态已变化（预期 ${options.expectedCurEx} 突，实际 ${curEx} 突），已停止突破`);
        }
      }
      const rawMaxEx = SummonMasterUtils && typeof SummonMasterUtils.getMaxExceedLimit === 'function' ? SummonMasterUtils.getMaxExceedLimit(numId) : null;
      const maxEx = rawMaxEx != null && Number.isFinite(Number(rawMaxEx)) ? Number(rawMaxEx) : 4;
      if (curEx >= maxEx) return { status: 'skipped', summary: `神器「${name}」已满破` };

      const exType = safeCall(live.mainMaster, 'getExceedLimitType', 0);
      const nextM = (dao.SummonExceedLimitMasters || []).find(
        (e) => safeCall(e, 'getExceedLimitType', 0) === exType && Number(safeCall(e, 'getExceedLimit', 0)) === curEx + 1
      );
      if (!nextM) throw new Error('未找到突破配置');
      const needPiece = Number(safeCall(nextM, 'getExceedLimitPiece', 0));
      const rawPrice = typeof nextM.getExceedLimitPrice === 'function' ? nextM.getExceedLimitPrice() : null;
      const price = rawPrice === null || rawPrice === undefined || rawPrice === '' ? NaN : Number(rawPrice);
      if (!Number.isFinite(price) || price < 0) {
        throw new Error(`神器「${name}」突破所需金币配置无效，已停止突破`);
      }
      const pieceObj = (dao.UserPieces || []).find(
        (p) => safeCall(p, 'getPieceId', 0) === numId && Number(safeCall(p, 'getUnitType', 0)) === GameConst.UNIT_TYPE.SUMMON
      );
      const ownedPiece = pieceObj ? Number(safeCall(pieceObj, 'getCount', 0)) : 0;
      if (needPiece <= 0 || ownedPiece < needPiece) {
        return { status: 'skipped', summary: `「${name}」专属碎片不足（${ownedPiece}/${needPiece}）` };
      }
      if (gold < price) {
        return { status: 'skipped', summary: `金币不足，无法突破「${name}」` };
      }
      // STRICT SAFETY: 2nd arg isExceedLimitByItem = false -> ONLY consumes unit-specific pieces, NEVER universal stones!
      const reply = await withTimeout(writeCb(svc.exceedLimitByItem, svc, live.userData.getSummonCd(), false, curEx + 1), 15000, '神器专属碎片突破');
      if (!isServiceReplyOk(reply) || (reply.errStatus != null && Number(reply.errStatus) !== 0)) {
        return { status: 'unconfirmed', broken: 0, summary: `神器「${name}」突破回执异常，请刷新确认` };
      }
      const after = SummonUtils.getSummonBySummonId(numId);
      const afterEx = after && after.userData ? Number(safeCall(after.userData, 'getExceedLimit', curEx)) : curEx;
      refreshGlobalHeader();
      if (afterEx <= curEx) {
        return { status: 'unconfirmed', broken: 0, summary: `神器「${name}」突破次数未见变化（仍为 ${curEx} 突），请刷新核对` };
      }
      return {
        status: 'done',
        broken: 1,
        beforeEx: curEx,
        afterEx,
        needPiece,
        price,
        summary: `神器「${name}」已使用专属碎片突破至 ${afterEx} 突！`,
      };
    }

    const CharacterUtils = req('CharacterUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const svc = Singleton && Singleton[SingletonConst.SERVICE_CHARACTER];
    const live = CharacterUtils && CharacterUtils.getCharacterByCharacterId ? CharacterUtils.getCharacterByCharacterId(numId) : null;
    if (!live || !live.userData || !live.mainMaster || !svc) throw new Error('未持有该魂友');
    const name = live.mainMaster.getName();
    const curEx = Number(safeCall(live.userData, 'getExceedLimit', 0));
    if (options.expectedCurEx != null) {
      const expEx = Number(options.expectedCurEx);
      if (!Number.isFinite(expEx) || curEx !== expEx) {
        throw new Error(`魂友「${name}」突破状态已变化（预期 ${options.expectedCurEx} 突，实际 ${curEx} 突），已停止突破`);
      }
    }
    const rawMaxEx = CharacterMasterUtils && typeof CharacterMasterUtils.getMaxExceedLimit === 'function' ? CharacterMasterUtils.getMaxExceedLimit(numId) : null;
    const maxEx = rawMaxEx != null && Number.isFinite(Number(rawMaxEx)) ? Number(rawMaxEx) : 4;
    if (curEx >= maxEx) return { status: 'skipped', summary: `魂友「${name}」已满破` };

    const exType = safeCall(live.mainMaster, 'getExceedLimitType', 0);
    const nextM = (dao.CharacterExceedLimitMasters || []).find(
      (e) => safeCall(e, 'getExceedLimitType', 0) === exType && Number(safeCall(e, 'getExceedLimit', 0)) === curEx + 1
    );
    if (!nextM) throw new Error('未找到突破配置');
    const needPiece = Number(safeCall(nextM, 'getExceedLimitPiece', 0));
    const rawPrice = typeof nextM.getExceedLimitPrice === 'function' ? nextM.getExceedLimitPrice() : null;
    const price = rawPrice === null || rawPrice === undefined || rawPrice === '' ? NaN : Number(rawPrice);
    if (!Number.isFinite(price) || price < 0) {
      throw new Error(`魂友「${name}」突破所需金币配置无效，已停止突破`);
    }
    const pieceObj = (dao.UserPieces || []).find(
      (p) => safeCall(p, 'getPieceId', 0) === numId && Number(safeCall(p, 'getUnitType', 0)) === GameConst.UNIT_TYPE.CHARACTER
    );
    const ownedPiece = pieceObj ? Number(safeCall(pieceObj, 'getCount', 0)) : 0;
    if (needPiece <= 0 || ownedPiece < needPiece) {
      return { status: 'skipped', summary: `「${name}」专属碎片不足（${ownedPiece}/${needPiece}）` };
    }
    if (gold < price) {
      return { status: 'skipped', summary: `金币不足，无法突破「${name}」` };
    }
    // STRICT SAFETY: 2nd arg isExceedLimitByItem = false -> ONLY consumes unit-specific pieces, NEVER universal stones!
    const reply = await withTimeout(writeCb(svc.exceedLimitByItem, svc, live.userData.getCharacterCd(), false, curEx + 1), 15000, '魂友专属碎片突破');
    if (!isServiceReplyOk(reply) || (reply.errStatus != null && Number(reply.errStatus) !== 0)) {
      return { status: 'unconfirmed', broken: 0, summary: `魂友「${name}」突破回执异常，请刷新确认` };
    }
    const after = CharacterUtils.getCharacterByCharacterId(numId);
    const afterEx = after && after.userData ? Number(safeCall(after.userData, 'getExceedLimit', curEx)) : curEx;
    refreshGlobalHeader();
    if (afterEx <= curEx) {
      return { status: 'unconfirmed', broken: 0, summary: `魂友「${name}」突破次数未见变化（仍为 ${curEx} 突），请刷新核对` };
    }
    return {
      status: 'done',
      broken: 1,
      beforeEx: curEx,
      afterEx,
      needPiece,
      price,
      summary: `魂友「${name}」已使用专属碎片突破至 ${afterEx} 突！`,
    };
  }

  async function previewDeckUpgradeAndForge(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法预览编队养成消耗');
    }
    const { GameConst, ItemUtils } = core;
    const DeckUtils = req('DeckUtils');
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const EquipmentUtils = req('EquipmentUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const SummonMasterUtils = req('SummonMasterUtils');
    const EquipmentMasterUtils = req('EquipmentMasterUtils');

    const deckId = Number(options.deckId || 0);
    if (!deckId || !DeckUtils || !DeckUtils.getDeck(deckId)) {
      throw new Error('请选择有效的目标编队');
    }
    const dm = DeckUtils.getDeck(deckId);
    const deckName = (dm.getDeckName && dm.getDeckName()) || `编队 ${deckId}`;
    const chars = dm.getCharacters ? dm.getCharacters() : [];
    const summons = dm.getSummons ? dm.getSummons() : [];
    const equipMap = new Map();
    for (const c of chars) {
      const cd = c && c.userData && c.userData.getCharacterCd ? c.userData.getCharacterCd() : '';
      if (!cd) continue;
      for (const eq of (dm.getEquipments ? dm.getEquipments(cd) : []) || []) {
        const ecd = eq && eq.userData && eq.userData.getEquipmentCd ? eq.userData.getEquipmentCd() : '';
        if (ecd && !equipMap.has(ecd)) equipMap.set(ecd, eq);
      }
    }
    const equips = [...equipMap.values()];

    const doChars = options.upgradeChars !== false;
    const doAbilities = options.upgradeCharAbilities !== false;
    const doSummons = options.upgradeSummons !== false;
    const doEquips = options.upgradeEquips !== false;
    const doRings = Boolean(options.autoInstallRings);

    const aggMap = new Map();
    const addMats = (rawItems) => {
      const resolved = resolveFortifyMaterialSummaries(core, rawItems || []);
      for (const m of resolved) {
        const key = `${m.itemType}:${m.itemId}`;
        const prev = aggMap.get(key) || { ...m, count: 0 };
        prev.count += Number(m.count || 0);
        aggMap.set(key, prev);
      }
    };

    const targets = { chars: [], abilities: [], summons: [], equips: [], ringUnits: 0 };

    if (doChars) {
      for (const c of chars) {
        const cd = c?.userData?.getCharacterCd ? c.userData.getCharacterCd() : '';
        const live = (cd && CharacterUtils?.getCharacter ? CharacterUtils.getCharacter(cd) : c) || c;
        if (!live?.userData || !live?.mainMaster) continue;
        const curLv = Number(live.userData.getLevel());
        const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
        if (curLv >= maxLv) continue;
        let items = [];
        if (CharacterUtils && typeof CharacterUtils.getCharacterAutoFortifyItems === 'function') {
          items = (CharacterUtils.getCharacterAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
        } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && CharacterMasterUtils) {
          const lvM = CharacterMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
          const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
          if (needExp > 0) {
            items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.CHARACTER_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
          }
        }
        if (items.length > 0) {
          targets.chars.push(`${live.mainMaster.getName()}(Lv.${curLv}→≤${maxLv})`);
          addMats(items);
        }
      }
    }

    if (doAbilities) {
      for (const c of chars) {
        const cd = c?.userData?.getCharacterCd ? c.userData.getCharacterCd() : '';
        const live = (cd && CharacterUtils?.getCharacter ? CharacterUtils.getCharacter(cd) : c) || c;
        if (!live?.userData || !live?.mainMaster) continue;
        const curAbLv = Number(safeCall(live.userData, 'getAbilityLevel', 1));
        const maxAbLv = Number(safeCall(live, 'getMaxAbilityLevel', curAbLv));
        if (curAbLv >= maxAbLv) continue;
        let items = [];
        if (CharacterUtils && typeof CharacterUtils.getCharacterAutoAbilityFortifyItems === 'function') {
          items = (CharacterUtils.getCharacterAutoAbilityFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
        }
        if (items.length > 0) {
          targets.abilities.push(`${live.mainMaster.getName()}(能力Lv.${curAbLv}→≤${maxAbLv})`);
          addMats(items);
        }
      }
    }

    if (doSummons) {
      for (const s of summons) {
        const cd = s?.userData?.getSummonCd ? s.userData.getSummonCd() : '';
        const live = (cd && SummonUtils?.getSummon ? SummonUtils.getSummon(cd) : s) || s;
        if (!live?.userData || !live?.mainMaster) continue;
        const curLv = Number(live.userData.getLevel());
        const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
        if (curLv >= maxLv) continue;
        let items = [];
        if (SummonUtils && typeof SummonUtils.getSummonAutoFortifyItems === 'function') {
          items = (SummonUtils.getSummonAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
        } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && SummonMasterUtils && SummonMasterUtils.getLevelMaster) {
          const lvM = SummonMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
          const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
          if (needExp > 0) {
            items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.SUMMON_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
          }
        }
        if (items.length > 0) {
          targets.summons.push(`${live.mainMaster.getName()}(Lv.${curLv}→≤${maxLv})`);
          addMats(items);
        }
      }
    }

    if (doEquips) {
      for (const eq of equips) {
        const cd = eq?.userData?.getEquipmentCd ? eq.userData.getEquipmentCd() : '';
        const live = (cd && EquipmentUtils?.getEquipment ? EquipmentUtils.getEquipment(cd) : eq) || eq;
        if (!live?.userData || !live?.mainMaster) continue;
        const curLv = Number(live.userData.getLevel());
        const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
        if (curLv >= maxLv) continue;
        let items = [];
        if (EquipmentUtils && typeof EquipmentUtils.getEquipmentAutoFortifyItems === 'function') {
          items = (EquipmentUtils.getEquipmentAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
        } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && EquipmentMasterUtils && EquipmentMasterUtils.getLevelMaster) {
          const lvM = EquipmentMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
          const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
          if (needExp > 0) {
            items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.EQUIPMENT_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
          }
        }
        if (items.length > 0) {
          const eqName = safeCall(live.mainMaster, 'getName', `武器#${safeCall(live.userData, 'getEquipmentId', '')}`);
          targets.equips.push(`${eqName}(Lv.${curLv}→≤${maxLv})`);
          addMats(items);
        }
      }
    }

    if (doRings) {
      targets.ringUnits = chars.length + summons.length;
    }

    const materials = [...aggMap.values()].map((m) => {
      if (ItemUtils && typeof ItemUtils.getItemCountByTypeAndId === 'function' && m.itemType > 0 && m.itemId > 0) {
        const owned = Number(ItemUtils.getItemCountByTypeAndId(m.itemType, m.itemId));
        if (Number.isFinite(owned) && owned > 0) {
          return { ...m, count: Math.min(m.count, owned) };
        }
      }
      return m;
    });
    const materialLines = [];
    if (options.autoOrganizeFirst) {
      materialLines.push('⚠️ 将先执行【服务端自动配队】替换当前编队阵容，以下升级预测基于当前阵容估算');
    }
    if (targets.chars.length) materialLines.push(`魂友升级 (${targets.chars.length})：${targets.chars.slice(0, 6).join('、')}`);
    if (targets.abilities.length) materialLines.push(`魂友能力 (${targets.abilities.length})：${targets.abilities.slice(0, 6).join('、')}`);
    if (targets.summons.length) materialLines.push(`神器升级 (${targets.summons.length})：${targets.summons.slice(0, 6).join('、')}`);
    if (targets.equips.length) materialLines.push(`武器升级 (${targets.equips.length})：${targets.equips.slice(0, 6).join('、')}${targets.equips.length > 6 ? ' 等' : ''}`);
    if (materials.length) {
      materialLines.push(`预计消耗材料：${materials.slice(0, 10).map((m) => `${m.name}×${m.count}`).join('、')}${materials.length > 10 ? ` 等 ${materials.length} 种` : ''}`);
    } else if (!doRings && !options.autoOrganizeFirst) {
      materialLines.push('当前编队无待升级项目或强化素材不足');
    }
    if (doRings) {
      materialLines.push(`洗练装配：检查编队内 ${targets.ringUnits} 名单位的已解锁空槽位，仅使用背包已有词条（不开槽、不消耗神绊石）`);
    }

    return {
      deckId,
      deckName,
      autoOrganizeFirst: Boolean(options.autoOrganizeFirst),
      targets,
      materials,
      materialLines,
      hasWork: Boolean(
        options.autoOrganizeFirst ||
        doRings ||
        targets.chars.length ||
        targets.abilities.length ||
        targets.summons.length ||
        targets.equips.length
      ),
    };
  }

  async function upgradeAndForgeDeck(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法升级或洗练编队');
    }
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const DeckUtils = req('DeckUtils');
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const EquipmentUtils = req('EquipmentUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const SummonMasterUtils = req('SummonMasterUtils');
    const EquipmentMasterUtils = req('EquipmentMasterUtils');

    const deckId = Number(options.deckId || 0);
    if (!deckId || !DeckUtils || !DeckUtils.getDeck(deckId)) {
      throw new Error('请选择有效的目标编队');
    }

    const details = [];
    const modified = [];
    const failed = [];
    let unconfirmed = false;
    let abortedReason = '';

    const throwWithModified = (err) => {
      const msg = err && err.message ? err.message : String(err);
      if (modified.length > 0) {
        refreshGlobalHeader();
        const wrapped = new Error(`${msg}；此前已修改项目：${modified.join('、')}`);
        wrapped.modified = [...modified];
        wrapped.failed = [...failed];
        throw wrapped;
      }
      throw err;
    };

    if (options.autoOrganizeFirst) {
      const orgRes = await autoOrganizeDeck({
        expectedAccountKey: options.expectedAccountKey,
        deckId,
        attributes: options.attributes || [],
        policies: options.policies || [],
        unitTypes: options.unitTypes || [1, 2, 3],
        excludeCharacterPositions: options.excludeCharacterPositions || [],
        excludeSummonPositions: options.excludeSummonPositions || [],
      });
      if (orgRes && orgRes.summary) {
        details.push(orgRes.summary);
        modified.push(`编队 #${deckId} 自动配队`);
      }
      await sleep(250);
    }

    const dm = DeckUtils.getDeck(deckId);
    if (!dm) throwWithModified(new Error('未找到目标编队数据'));

    const chars = dm.getCharacters ? dm.getCharacters() : [];
    const summons = dm.getSummons ? dm.getSummons() : [];
    const equipMap = new Map();
    for (const c of chars) {
      const cd = c && c.userData && c.userData.getCharacterCd ? c.userData.getCharacterCd() : '';
      if (!cd) continue;
      for (const eq of (dm.getEquipments ? dm.getEquipments(cd) : []) || []) {
        const ecd = eq && eq.userData && eq.userData.getEquipmentCd ? eq.userData.getEquipmentCd() : '';
        if (ecd && !equipMap.has(ecd)) equipMap.set(ecd, eq);
      }
    }
    const equips = [...equipMap.values()];

    const stats = {
      charsUpgraded: 0,
      abilitiesUpgraded: 0,
      summonsUpgraded: 0,
      equipsUpgraded: 0,
      ringsInstalled: 0,
      ringsConsumedItems: 0,
    };
    const isUnconfirmedOrFatalErr = (err) => {
      const msg = String((err && err.message) || err || '');
      const live = getCore();
      return Boolean(
        operation?.rejected ||
        /超时|timeout|未确认|在途|回执|尚未确认|已阻止|数据不一致|维护|标题|断线|连接|网络/i.test(msg) ||
        detectFatalTitlePopup(live) ||
        connectionIssue(live) ||
        getBlockedBattleStateReason(live)
      );
    };

    const doChars = options.upgradeChars !== false;
    const doAbilities = options.upgradeCharAbilities !== false;
    const doSummons = options.upgradeSummons !== false;
    const doEquips = options.upgradeEquips !== false;
    const doRings = Boolean(options.autoInstallRings);

    // 1) Upgrade Characters (fortifyByItem only — NEVER spends gems or break stones)
    const charService = Singleton && Singleton[SingletonConst.SERVICE_CHARACTER];
    if (doChars && !unconfirmed && charService && typeof charService.fortifyByItem === 'function') {
      for (const c of chars) {
        if (stopRequested || unconfirmed) break;
        try {
          checkWriteContext(options);
        } catch (ctxErr) {
          throwWithModified(ctxErr);
        }
        let unitLabel = '魂友';
        try {
          const cd = c.userData.getCharacterCd();
          const live = CharacterUtils && CharacterUtils.getCharacter ? CharacterUtils.getCharacter(cd) : c;
          if (!live || !live.userData || !live.mainMaster) continue;
          unitLabel = `魂友「${live.mainMaster.getName()}」`;
          const curLv = Number(live.userData.getLevel());
          const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
          if (curLv >= maxLv) continue;
          let items = [];
          if (CharacterUtils && typeof CharacterUtils.getCharacterAutoFortifyItems === 'function') {
            items = (CharacterUtils.getCharacterAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
          } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && CharacterMasterUtils) {
            const lvM = CharacterMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
            const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
            if (needExp > 0) {
              items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.CHARACTER_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
            }
          }
          if (items.length === 0) continue;
          const reply = await withTimeout(writeCb(charService.fortifyByItem, charService, cd, items), 15000, '升级魂友等级');
          if (!isServiceReplyOk(reply)) {
            unconfirmed = true;
            abortedReason = `${unitLabel}升级回执异常`;
            failed.push(`${unitLabel}升级：回执异常`);
            break;
          }
          const after = CharacterUtils && CharacterUtils.getCharacter ? CharacterUtils.getCharacter(cd) : null;
          const newLv = after && after.userData ? Number(after.userData.getLevel()) : curLv;
          if (newLv > curLv) {
            stats.charsUpgraded++;
            const entry = `${unitLabel} Lv.${curLv}→Lv.${newLv}`;
            details.push(entry);
            modified.push(entry);
          } else {
            unconfirmed = true;
            abortedReason = `${unitLabel}等级未见变化`;
            failed.push(`${unitLabel}升级：等级未见变化`);
            break;
          }
          await sleep(180);
        } catch (err) {
          failed.push(`${unitLabel}升级：${err && err.message ? err.message : String(err)}`);
          if (isUnconfirmedOrFatalErr(err)) {
            unconfirmed = true;
            abortedReason = `${unitLabel}升级未确认或环境异常`;
            break;
          }
        }
      }
    }

    // 2) Upgrade Character Abilities (abilityUp only)
    if (doAbilities && !unconfirmed && charService && typeof charService.abilityUp === 'function') {
      for (const c of chars) {
        if (stopRequested || unconfirmed) break;
        try {
          checkWriteContext(options);
        } catch (ctxErr) {
          throwWithModified(ctxErr);
        }
        let unitLabel = '魂友';
        try {
          const cd = c.userData.getCharacterCd();
          const live = CharacterUtils && CharacterUtils.getCharacter ? CharacterUtils.getCharacter(cd) : c;
          if (!live || !live.userData || !live.mainMaster) continue;
          unitLabel = `魂友「${live.mainMaster.getName()}」`;
          const curAbLv = Number(safeCall(live.userData, 'getAbilityLevel', 1));
          const maxAbLv = Number(safeCall(live, 'getMaxAbilityLevel', curAbLv));
          if (curAbLv >= maxAbLv) continue;
          let items = [];
          if (CharacterUtils && typeof CharacterUtils.getCharacterAutoAbilityFortifyItems === 'function') {
            items = (CharacterUtils.getCharacterAutoAbilityFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
          }
          if (items.length === 0) continue;
          const reply = await withTimeout(writeCb(charService.abilityUp, charService, cd, items), 15000, '升级魂友能力');
          if (!isServiceReplyOk(reply)) {
            unconfirmed = true;
            abortedReason = `${unitLabel}能力升级回执异常`;
            failed.push(`${unitLabel}能力：回执异常`);
            break;
          }
          const after = CharacterUtils && CharacterUtils.getCharacter ? CharacterUtils.getCharacter(cd) : null;
          const newAbLv = after && after.userData ? Number(safeCall(after.userData, 'getAbilityLevel', curAbLv)) : curAbLv;
          if (newAbLv > curAbLv) {
            stats.abilitiesUpgraded++;
            const entry = `${unitLabel}能力 Lv.${curAbLv}→Lv.${newAbLv}`;
            details.push(entry);
            modified.push(entry);
          } else {
            unconfirmed = true;
            abortedReason = `${unitLabel}能力等级未见变化`;
            failed.push(`${unitLabel}能力：等级未见变化`);
            break;
          }
          await sleep(180);
        } catch (err) {
          failed.push(`${unitLabel}能力：${err && err.message ? err.message : String(err)}`);
          if (isUnconfirmedOrFatalErr(err)) {
            unconfirmed = true;
            abortedReason = `${unitLabel}能力升级未确认或环境异常`;
            break;
          }
        }
      }
    }

    // 3) Upgrade Summons (fortifyByItem only — NEVER feeds summon copies!)
    const summonService = Singleton && Singleton[SingletonConst.SERVICE_SUMMON];
    if (doSummons && !unconfirmed && summonService && typeof summonService.fortifyByItem === 'function') {
      for (const s of summons) {
        if (stopRequested || unconfirmed) break;
        try {
          checkWriteContext(options);
        } catch (ctxErr) {
          throwWithModified(ctxErr);
        }
        let unitLabel = '神器';
        try {
          const cd = s.userData.getSummonCd();
          const live = SummonUtils && SummonUtils.getSummon ? SummonUtils.getSummon(cd) : s;
          if (!live || !live.userData || !live.mainMaster) continue;
          unitLabel = `神器「${live.mainMaster.getName()}」`;
          const curLv = Number(live.userData.getLevel());
          const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
          if (curLv >= maxLv) continue;
          let items = [];
          if (SummonUtils && typeof SummonUtils.getSummonAutoFortifyItems === 'function') {
            items = (SummonUtils.getSummonAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
          } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && SummonMasterUtils && SummonMasterUtils.getLevelMaster) {
            const lvM = SummonMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
            const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
            if (needExp > 0) {
              items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.SUMMON_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
            }
          }
          if (items.length === 0) continue;
          const reply = await withTimeout(writeCb(summonService.fortifyByItem, summonService, cd, items), 15000, '升级神器等级');
          if (!isServiceReplyOk(reply)) {
            unconfirmed = true;
            abortedReason = `${unitLabel}升级回执异常`;
            failed.push(`${unitLabel}升级：回执异常`);
            break;
          }
          const after = SummonUtils && SummonUtils.getSummon ? SummonUtils.getSummon(cd) : null;
          const newLv = after && after.userData ? Number(after.userData.getLevel()) : curLv;
          if (newLv > curLv) {
            stats.summonsUpgraded++;
            const entry = `${unitLabel} Lv.${curLv}→Lv.${newLv}`;
            details.push(entry);
            modified.push(entry);
          } else {
            unconfirmed = true;
            abortedReason = `${unitLabel}等级未见变化`;
            failed.push(`${unitLabel}升级：等级未见变化`);
            break;
          }
          await sleep(180);
        } catch (err) {
          failed.push(`${unitLabel}升级：${err && err.message ? err.message : String(err)}`);
          if (isUnconfirmedOrFatalErr(err)) {
            unconfirmed = true;
            abortedReason = `${unitLabel}升级未确认或环境异常`;
            break;
          }
        }
      }
    }

    // 4) Upgrade Equipments (fortifyByItem only — NEVER feeds weapon copies!)
    const equipService = Singleton && Singleton[SingletonConst.SERVICE_EQUIPMENT];
    if (doEquips && !unconfirmed && equipService && typeof equipService.fortifyByItem === 'function') {
      for (const eq of equips) {
        if (stopRequested || unconfirmed) break;
        try {
          checkWriteContext(options);
        } catch (ctxErr) {
          throwWithModified(ctxErr);
        }
        let unitLabel = '武器';
        try {
          const cd = eq.userData.getEquipmentCd();
          const live = EquipmentUtils && EquipmentUtils.getEquipment ? EquipmentUtils.getEquipment(cd) : eq;
          if (!live || !live.userData || !live.mainMaster) continue;
          const eqName = safeCall(live.mainMaster, 'getName', `武器#${safeCall(live.userData, 'getEquipmentId', '')}`);
          unitLabel = `武器「${eqName}」`;
          const curLv = Number(live.userData.getLevel());
          const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
          if (curLv >= maxLv) continue;
          let items = [];
          if (EquipmentUtils && typeof EquipmentUtils.getEquipmentAutoFortifyItems === 'function') {
            items = (EquipmentUtils.getEquipmentAutoFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
          } else if (ItemUtils && typeof ItemUtils.getAutoFortifyItems === 'function' && EquipmentMasterUtils && EquipmentMasterUtils.getLevelMaster) {
            const lvM = EquipmentMasterUtils.getLevelMaster(live.mainMaster.getExpType(), maxLv);
            const needExp = lvM ? lvM.getTotalExp() - live.userData.getExp() : 0;
            if (needExp > 0) {
              items = (ItemUtils.getAutoFortifyItems(ItemUtils.getItemsByType(GameConst.ITEM_TYPE.EQUIPMENT_FORTIFY_MATERIAL), needExp) || []).filter((x) => x && Number(x.count) > 0);
            }
          }
          if (items.length === 0) continue;
          const reply = await withTimeout(writeCb(equipService.fortifyByItem, equipService, cd, items), 15000, '升级武器等级');
          if (!isServiceReplyOk(reply)) {
            unconfirmed = true;
            abortedReason = `${unitLabel}升级回执异常`;
            failed.push(`${unitLabel}升级：回执异常`);
            break;
          }
          const after = EquipmentUtils && EquipmentUtils.getEquipment ? EquipmentUtils.getEquipment(cd) : null;
          const newLv = after && after.userData ? Number(after.userData.getLevel()) : curLv;
          if (newLv > curLv) {
            stats.equipsUpgraded++;
            modified.push(`${unitLabel} Lv.${curLv}→Lv.${newLv}`);
          } else {
            unconfirmed = true;
            abortedReason = `${unitLabel}等级未见变化`;
            failed.push(`${unitLabel}升级：等级未见变化`);
            break;
          }
          await sleep(120);
        } catch (err) {
          failed.push(`${unitLabel}升级：${err && err.message ? err.message : String(err)}`);
          if (isUnconfirmedOrFatalErr(err)) {
            unconfirmed = true;
            abortedReason = `${unitLabel}升级未确认或环境异常`;
            break;
          }
        }
      }
      if (stats.equipsUpgraded > 0) {
        details.push(`编队武器升级 ×${stats.equipsUpgraded} 把`);
      }
    }

    // 5) Auto-Install Best Backpack Ring Abilities into EMPTY UNLOCKED slots (NEVER unlocks slots or spends gems!)
    if (doRings && !stopRequested && !unconfirmed) {
      try {
        const ringService = await ensureRingMasterData(core);
        const RingMasterUtils = req('RingMasterUtils');
        const RingUtils = req('RingUtils');

        const autoFillUnitRings = async (unitTypeKey, unitModel) => {
          if (stopRequested || unconfirmed || !unitModel || !unitModel.userData || !unitModel.mainMaster) return;
          const numUnitType = resolveRingUnitType(GameConst, unitTypeKey);
          const validAbilityItemType =
            unitTypeKey === 'summon'
              ? GameConst.ITEM_TYPE.SUMMON_RING_ABILITY
              : GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY;
          const unitId = unitTypeKey === 'summon' ? unitModel.userData.getSummonId() : unitModel.userData.getCharacterId();
          const unitCd = unitTypeKey === 'summon' ? unitModel.userData.getSummonCd() : unitModel.userData.getCharacterCd();
          const unitName = unitModel.mainMaster.getName ? unitModel.mainMaster.getName() : `#${unitId}`;
          const statusType = Number(safeCall(unitModel.mainMaster, 'getStatusType', 0));

          const initMaster = RingMasterUtils.getInitMaster(unitModel.mainMaster.getRingInitId());
          const slotMax = initMaster && initMaster.getSlotMax ? Number(initMaster.getSlotMax() || 0) : 0;
          if (slotMax <= 0) return;

          const ringSlot = unitModel.userData.getRingSlot ? unitModel.userData.getRingSlot() : null;
          const unlockedSlots = [];
          for (let sn = 1; sn <= slotMax; sn++) {
            if (isUnitSlotUnlocked(RingUtils, initMaster, ringSlot, sn)) unlockedSlots.push(sn);
          }
          if (unlockedSlots.length === 0) return;

          await requiredSync(callCb(ringService.list, ringService, numUnitType, unitCd), 15000, '检查洗练槽位');
          const linkings = RingUtils.getRingLinkingsByUnit(numUnitType, unitCd) || [];
          const occupiedSlots = new Set(linkings.map((lk) => Number(lk.getSlotNum() || 0)).filter((x) => x > 0));
          const equippedEffectIds = new Set(linkings.filter((lk) => Number(lk.getSlotNum() || 0) > 0).map((lk) => Number(lk.getRingEffectId() || 0)));

          const emptySlots = unlockedSlots.filter((sn) => !occupiedSlots.has(sn));
          if (emptySlots.length === 0) return;

          const scoreEffect = (rank, name) => {
            let sc = rank * 100;
            const n = String(name || '');
            if (statusType === 1 && /ATK|物理|CRT|ダメージ|与ダメ/.test(n) && !/MATK/.test(n)) sc += 30;
            else if (statusType === 2 && /MATK|魔法|CRT|ダメージ|与ダメ/.test(n)) sc += 30;
            else if (statusType === 4 && /MIND|回復|HP|SPD/.test(n)) sc += 30;
            else if (/ATK|MATK|CRT|HP|SPD|ゲージ/.test(n)) sc += 15;
            return sc;
          };

          const failedEffectIds = new Set();
          for (const slotNum of emptySlots) {
            if (stopRequested || unconfirmed) return;
            const liveLinkings = RingUtils.getRingLinkingsByUnit(numUnitType, unitCd) || linkings;
            const unequippedLearned = [];
            const seenEids = new Set();
            for (const lk of liveLinkings) {
              if (!lk || Number(lk.getSlotNum?.() || 0) > 0) continue;
              const eid = Number(lk.getRingEffectId?.() || 0);
              if (!eid || equippedEffectIds.has(eid) || failedEffectIds.has(eid) || seenEids.has(eid)) continue;
              seenEids.add(eid);
              const em = getRingEffectMasterForUnit(core, RingMasterUtils, eid, validAbilityItemType);
              const rank = em && typeof em.getRingRank === 'function' ? Number(em.getRingRank() || 0) : 0;
              const eName = formatRingEffectName(RingUtils, GameConst, em, eid);
              unequippedLearned.push({ eid, rank, eName, isLearned: true, score: scoreEffect(rank, eName) + 10000 });
            }

            // Re-read current inventory each slot using exact RingUtils ID mapping & getRingRank
            const userItems = (core.dao && Array.isArray(core.dao.UserItems) && core.dao.UserItems.length > 0)
              ? core.dao.UserItems
              : [
                  ...((ItemUtils && ItemUtils.getItemsByType ? ItemUtils.getItemsByType(validAbilityItemType) : []) || []),
                  ...(GameConst.ITEM_TYPE && GameConst.ITEM_TYPE.RING_ABILITY !== undefined && GameConst.ITEM_TYPE.RING_ABILITY !== validAbilityItemType && ItemUtils && ItemUtils.getItemsByType
                    ? (ItemUtils.getItemsByType(GameConst.ITEM_TYPE.RING_ABILITY) || [])
                    : []),
                ];
            const candidates = [...unequippedLearned];
            for (const item of userItems) {
              const cnt = Number(
                typeof item.getCount === 'function'
                  ? item.getCount()
                  : safeCall(item.userData, 'getCount', 0)
              );
              if (cnt <= 0) continue;
              const itemType = Number(
                typeof item.getItemType === 'function'
                  ? item.getItemType()
                  : safeCall(item.userData, 'getItemType', safeCall(item.mainMaster, 'getItemType', validAbilityItemType))
              );
              if (
                itemType !== validAbilityItemType &&
                !(GameConst.ITEM_TYPE && GameConst.ITEM_TYPE.RING_ABILITY != null && itemType === GameConst.ITEM_TYPE.RING_ABILITY)
              ) {
                continue;
              }
              const itemId = Number(
                typeof item.getItemId === 'function'
                  ? item.getItemId()
                  : safeCall(item.mainMaster, 'getItemId', safeCall(item.userData, 'getItemId', 0))
              );
              if (!itemId) continue;
              const eid = Number(
                RingUtils && typeof RingUtils.getRingEffectIdByAbilityItem === 'function'
                  ? RingUtils.getRingEffectIdByAbilityItem(itemType, itemId)
                  : 0
              );
              if (!eid || equippedEffectIds.has(eid) || failedEffectIds.has(eid) || seenEids.has(eid)) continue;
              seenEids.add(eid);
              const em = getRingEffectMasterForUnit(core, RingMasterUtils, eid, validAbilityItemType);
              const rank =
                em && typeof em.getRingRank === 'function'
                  ? Number(em.getRingRank() || 0)
                  : Number(safeCall(em, 'getRank', itemId % 10));
              const eName = formatRingEffectName(RingUtils, GameConst, em, eid);
              candidates.push({ eid, rank, eName, isLearned: false, score: scoreEffect(rank, eName) });
            }
            candidates.sort((a, b) => b.score - a.score || b.rank - a.rank);
            if (candidates.length === 0) break;
            const best = candidates[0];
            try {
              const ins = await installRingAbility({
                expectedAccountKey: options.expectedAccountKey,
                unitType: unitTypeKey,
                unitId,
                slotNum,
                ringEffectId: best.eid,
              });
              if (ins && ins.status === 'unconfirmed') {
                unconfirmed = true;
                abortedReason = ins.summary || `洗练「${unitName}」槽${slotNum}未确认`;
                failed.push(`洗练「${unitName}」槽${slotNum}：${abortedReason}`);
                if (ins.consumedItem) {
                  stats.ringsConsumedItems++;
                  const learnedEntry = `洗练「${unitName}」已消耗道具习得「${best.eName}」（待装备）`;
                  details.push(learnedEntry);
                  modified.push(learnedEntry);
                }
                return;
              }
              if (ins && ins.status !== 'skipped') {
                equippedEffectIds.add(best.eid);
                stats.ringsInstalled++;
                if (ins.consumedItem) stats.ringsConsumedItems++;
                const entry = `洗练「${unitName}」槽${slotNum}→${best.eName}${ins.consumedItem ? '（消耗1道具）' : '（已习得）'}`;
                details.push(entry);
                modified.push(entry);
              }
              await sleep(180);
            } catch (err) {
              if (stopRequested) return;
              try {
                checkWriteContext(options);
              } catch (ctxErr) {
                throwWithModified(ctxErr);
              }
              failedEffectIds.add(best.eid);
              failed.push(`洗练「${unitName}」槽${slotNum}：${err && err.message ? err.message : String(err)}`);
              if (isUnconfirmedOrFatalErr(err)) {
                unconfirmed = true;
                abortedReason = `洗练「${unitName}」槽${slotNum}未确认或环境异常`;
                return;
              }
            }
          }
        };

        for (const c of chars) {
          if (stopRequested || unconfirmed) break;
          await autoFillUnitRings('character', c);
        }
        for (const s of summons) {
          if (stopRequested || unconfirmed) break;
          await autoFillUnitRings('summon', s);
        }
      } catch (err) {
        if (err && Array.isArray(err.modified)) throw err;
        if (!stopRequested) {
          try {
            checkWriteContext(options);
          } catch (ctxErr) {
            throwWithModified(ctxErr);
          }
          failed.push(`洗练流程：${err && err.message ? err.message : String(err)}`);
          if (isUnconfirmedOrFatalErr(err)) {
            unconfirmed = true;
            abortedReason = `洗练流程异常：${(err && err.message) || err}`;
          }
        }
      }
    }

    refreshGlobalHeader();
    const updated = DeckUtils.getDeck(deckId);
    const activeDeckId = core.basic.getMainDeckId();
    const summaryObj = summarizeDeckModel(updated, activeDeckId);

    const parts = [];
    if (options.autoOrganizeFirst) parts.push('已完成配队');
    if (stats.charsUpgraded > 0) parts.push(`魂友升级×${stats.charsUpgraded}`);
    if (stats.abilitiesUpgraded > 0) parts.push(`能力升级×${stats.abilitiesUpgraded}`);
    if (stats.summonsUpgraded > 0) parts.push(`神器升级×${stats.summonsUpgraded}`);
    if (stats.equipsUpgraded > 0) parts.push(`武器升级×${stats.equipsUpgraded}`);
    if (stats.ringsInstalled > 0) parts.push(`安装洗练×${stats.ringsInstalled}`);

    const deckTitle = summaryObj ? summaryObj.name : deckId;
    const modText = modified.length > 0 ? `已修改项目：${modified.join('、')}` : '未修改任何项目';
    const failText = failed.length > 0 ? `失败项目：${failed.join('；')}` : '';

    let status = 'done';
    let summary = '';
    if (stopRequested) {
      status = 'stopped';
      summary = `编队「${deckTitle}」养成已停止。${modText}`;
    } else if (unconfirmed) {
      status = 'unconfirmed';
      summary = `编队「${deckTitle}」养成中断（${abortedReason || '回执未确认'}）。${modText}${failText ? `；${failText}` : ''}`;
    } else if (failed.length > 0) {
      status = 'partial';
      summary = `编队「${deckTitle}」部分项目失败。${modText}；${failText}`;
    } else if (parts.length > 0) {
      summary = `编队「${deckTitle}」养成完成：${parts.join('、')}（最新总战力 ${summaryObj ? summaryObj.totalStatus.toLocaleString() : '--'}）`;
    } else {
      summary = `编队「${deckTitle}」当前全员均已满级/无空洗练槽位或强化素材不足`;
    }

    return {
      status,
      deck: summaryObj,
      stats,
      details,
      modified,
      failed,
      summary,
    };
  }

  function assertQuestDeck(core, DeckUtils, deckId) {
    const id = Number(deckId);
    if (!Number.isSafeInteger(id) || id <= 0 || !DeckUtils || typeof DeckUtils.getDeck !== 'function') {
      throw new Error('请选择有效的目标编队');
    }
    const dm = DeckUtils.getDeck(id);
    if (!dm) {
      throw new Error('请选择有效的目标编队');
    }
    const questType = core?.GameConst?.DECK_TYPE?.QUEST;
    if (questType != null) {
      if (typeof dm.getType === 'function') {
        if (Number(dm.getType()) !== questType) {
          throw new Error('仅支持对冒险编队（QUEST）执行此操作');
        }
      } else if (Math.floor(id / 1000) !== questType) {
        throw new Error('仅支持对冒险编队（QUEST）执行此操作');
      }
    }
    return dm;
  }

  async function autoOrganizeDeck(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法自动配队');
    }
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const deckId = Number(options.deckId || 0);
    assertQuestDeck(core, DeckUtils, deckId);

    const cleanIntArr = (arr, min, max = Infinity) => {
      if (!Array.isArray(arr)) return [];
      const out = [];
      const seen = new Set();
      for (const raw of arr) {
        const n = Number(raw);
        if (!Number.isSafeInteger(n) || n < min || n > max || seen.has(n)) continue;
        seen.add(n);
        out.push(n);
      }
      return out;
    };
    const rawUnitTypes = cleanIntArr(options.unitTypes, 1, 3);
    const unitTypes = rawUnitTypes.length > 0 ? rawUnitTypes : [1, 2, 3];
    const attributes = cleanIntArr(options.attributes, 1, 6);
    const policies = cleanIntArr(options.policies, 1);
    const weaponTypes = cleanIntArr(options.weaponTypes, 1);
    const excludeCharPos = cleanIntArr(options.excludeCharacterPositions, 1, 5);
    const excludeSummonPos = cleanIntArr(options.excludeSummonPositions, 1, 5);

    checkWriteContext(options);
    const orgReply = await withTimeout(
      writeCb(
        deckService.organizeUnits,
        deckService,
        deckId,
        unitTypes,
        attributes,
        policies,
        weaponTypes,
        excludeCharPos,
        excludeSummonPos
      ),
      20000,
      '服务端智能配队'
    );
    if (!isServiceReplyOk(orgReply) || (orgReply && orgReply.errStatus != null && Number(orgReply.errStatus) !== 0)) {
      throw new Error('服务端智能配队返回异常，请在游戏内确认编队状态');
    }

    refreshGlobalHeader();
    const updated = DeckUtils.getDeck(deckId);
    const activeDeckId = core.basic.getMainDeckId();
    const summaryObj = summarizeDeckModel(updated, activeDeckId);
    const attrLabel = attributes.length > 0 ? attributes.map((a) => ATTR_NAMES[a] || a).join('/') : '不限属性';
    const policyNames = { 1: '物理优先', 2: '魔法优先', 3: '辅助优先', 4: '回复优先' };
    const policyLabel = policies.length > 0 ? ` · ${policies.map((p) => policyNames[p] || p).join('/')}` : '';
    return {
      status: 'done',
      deck: summaryObj,
      summary: `已为「${summaryObj ? summaryObj.name : deckId}」完成智能配队（${attrLabel}${policyLabel}，总战力 ${summaryObj ? summaryObj.totalStatus.toLocaleString() : '--'}）`,
    };
  }

  async function organizeDeckEquipmentsOnly(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法配装武器');
    }
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const deckId = Number(options.deckId || 0);
    const dm = assertQuestDeck(core, DeckUtils, deckId);
    const chars = (dm.getCharacters ? dm.getCharacters() : []).filter(Boolean);
    if (chars.length === 0) {
      throw new Error('当前编队没有上阵魂友，无法配装武器');
    }

    const policies = [];
    const seenPol = new Set();
    if (Array.isArray(options.policies)) {
      for (const raw of options.policies) {
        const n = Number(raw);
        if (Number.isSafeInteger(n) && n >= 1 && !seenPol.has(n)) {
          seenPol.add(n);
          policies.push(n);
        }
      }
    }
    checkWriteContext(options);
    if (typeof deckService.organizeUnits === 'function') {
      const orgReply = await withTimeout(
        writeCb(deckService.organizeUnits, deckService, deckId, [3], [], policies, [], [], []),
        20000,
        '自动装配编队武器'
      );
      if (!isServiceReplyOk(orgReply) || (orgReply && orgReply.errStatus != null && Number(orgReply.errStatus) !== 0)) {
        throw new Error('服务端自动配装武器返回异常，请在游戏内确认编队状态');
      }
    } else if (typeof deckService.organizeEquipments === 'function') {
      for (const c of chars) {
        const cd = c.userData && c.userData.getCharacterCd ? c.userData.getCharacterCd() : '';
        if (!cd) continue;
        checkWriteContext(options);
        const eqReply = await withTimeout(
          writeCb(deckService.organizeEquipments, deckService, deckId, cd),
          15000,
          '自动装配角色武器'
        );
        if (!isServiceReplyOk(eqReply) || (eqReply && eqReply.errStatus != null && Number(eqReply.errStatus) !== 0)) {
          throw new Error('自动装配角色武器返回异常，已中止剩余装配');
        }
      }
    } else {
      throw new Error('当前客户端未开放自动配装武器接口');
    }

    refreshGlobalHeader();
    const updated = DeckUtils.getDeck(deckId);
    const summaryObj = summarizeDeckModel(updated, core.basic.getMainDeckId());
    return {
      status: 'done',
      deck: summaryObj,
      summary: `已为「${summaryObj ? summaryObj.name : deckId}」队内 ${chars.length} 名魂友自动配齐最优武器（总战力 ${summaryObj ? summaryObj.totalStatus.toLocaleString() : '--'}）`,
    };
  }

  async function autoOrganizeSixAttrDecks(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法生成六属性队');
    }
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const ids = getSixAttrTargetDeckIds(options);
    for (const id of ids) assertQuestDeck(core, DeckUtils, id);
    const backups = options.expectedDecks;
    if (backups && (!Array.isArray(backups) || backups.length !== 6 ||
        backups.some((snap, i) => snap.deckId !== ids[i]))) {
      throw new Error('六属性目标队伍已变更，请刷新后重试');
    }
    const verifyTarget = async i => {
      if (!backups) return;
      const live = await exportDeckPreset({ deckId: ids[i] });
      const saved = backups[i];
      if (JSON.stringify([live.characters, live.summons]) !== JSON.stringify([saved.characters, saved.summons])) {
        throw new Error(`编队 #${ids[i]} 已发生变化，停止继续覆盖，请刷新后重试`);
      }
    };
    for (const i of ids.keys()) {
      checkWriteContext(options);
      await verifyTarget(i);
    }

    const autoRename = options.autoRename !== false;
    const policies = [];
    const seenPol = new Set();
    if (Array.isArray(options.policies)) {
      for (const raw of options.policies) {
        const n = Number(raw);
        if (Number.isSafeInteger(n) && n >= 1 && !seenPol.has(n)) {
          seenPol.add(n);
          policies.push(n);
        }
      }
    }
    const policyTag = policies.includes(1) && !policies.includes(2) ? '物理' : policies.includes(2) && !policies.includes(1) ? '魔法' : '';
    const results = [];
    try {
      for (let i = 0; i < 6; i++) {
        const attr = i + 1; // 1:火 2:水 3:风 4:土 5:光 6:暗
        if (stopRequested) break;
        if (i > 0) {
          const currentIds = getSixAttrTargetDeckIds(options);
          if (currentIds.some((id, j) => id !== ids[j])) throw new Error('编队顺序已变化，已停止生成');
          await verifyTarget(i);
        }
        if (stopRequested) break;
        const deckId = ids[i];
        checkWriteContext(options);
        const orgReply = await withTimeout(
          writeCb(deckService.organizeUnits, deckService, deckId, [1, 2, 3], [attr], policies, [], [], []),
          20000,
          `生成${ATTR_NAMES[attr]}属性${policyTag}队`
        );
        if (!isServiceReplyOk(orgReply) || (orgReply && orgReply.errStatus != null && Number(orgReply.errStatus) !== 0)) {
          throw new Error(`生成${ATTR_NAMES[attr]}属性队回执异常，已停止继续生成`);
        }
        const preRenameUpdated = DeckUtils.getDeck(deckId);
        const rec = {
          deckId,
          attr: ATTR_NAMES[attr],
          name: (preRenameUpdated && preRenameUpdated.getDeckName && preRenameUpdated.getDeckName()) || `${ATTR_NAMES[attr]}队`,
          totalStatus: preRenameUpdated && preRenameUpdated.getTotalStatus ? Number(preRenameUpdated.getTotalStatus() || 0) : 0,
        };
        results.push(rec);
        if (autoRename && !stopRequested) {
          const nextName = `${ATTR_NAMES[attr]}属性${policyTag || '自动'}队`;
          checkWriteContext(options);
          const renameReply = await withTimeout(
            writeCb(deckService.setName, deckService, deckId, nextName),
            12000,
            '重命名属性编队'
          );
          if (!isServiceReplyOk(renameReply) || (renameReply && renameReply.errStatus != null && Number(renameReply.errStatus) !== 0)) {
            throw new Error(`重命名${ATTR_NAMES[attr]}属性队返回异常，已停止继续生成`);
          }
          const updated = DeckUtils.getDeck(deckId);
          rec.name = (updated && updated.getDeckName && updated.getDeckName()) || nextName;
          rec.totalStatus = updated && updated.getTotalStatus ? Number(updated.getTotalStatus() || 0) : rec.totalStatus;
        }
      }
    } catch (err) {
      if (results.length > 0) {
        refreshGlobalHeader();
        const doneList = results.map((r) => `${r.name}(#${r.deckId})`).join('、');
        const wrapped = new Error(`${err && err.message ? err.message : String(err)}；此前已修改编队：${doneList}`);
        wrapped.modified = results.map((r) => `${r.name}(#${r.deckId})`);
        throw wrapped;
      }
      throw err;
    }

    refreshGlobalHeader();
    const detail = results.map((r) => `${r.attr}:${r.totalStatus.toLocaleString()}`).join(' · ');
    return {
      status: stopRequested ? 'stopped' : 'done',
      results,
      modified: results.map((r) => `${r.name}(#${r.deckId})`),
      summary: stopRequested ? `已停止生成六属性队，已完成 ${results.length}/6 队（${results.map((r) => r.name).join('、') || '无'}）` : `已一键生成 6 支纯色最优编队（${detail}）`,
    };
  }

  function getSixAttrTargetDeckIds(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法读取六属性目标编队');
    }
    const DeckUtils = req('DeckUtils');
    const { GameConst } = core;
    const allDecks = (DeckUtils && DeckUtils.getDecks ? DeckUtils.getDecks() : []).filter(
      (d) => d && d.getType && d.getType() === GameConst.DECK_TYPE.QUEST
    );
    const startDeckId = Number(options.startDeckId);
    const startIdx = allDecks.findIndex(d => Number(d.getDeckId()) === startDeckId);
    if (!Number.isSafeInteger(startDeckId) || startDeckId <= 0 || startIdx < 0) {
      throw new Error('所选起始编队不存在，请刷新后重新选择');
    }
    const targetDecks = allDecks.slice(startIdx, startIdx + 6);
    if (targetDecks.length < 6) {
      throw new Error(`从所选编队起剩余编队槽不足 6 个（当前仅余 ${targetDecks.length} 个），请选择靠前的起始编队`);
    }
    const ids = targetDecks.map(d => Number(d.getDeckId()));
    if (new Set(ids).size !== 6 || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) {
      throw new Error('六属性目标编队编号异常，已停止');
    }
    return ids;
  }

  async function buildEventBoostDeck(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法组建活动加成队');
    }
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const EventBoostGroupMasterUtils = req('EventBoostGroupMasterUtils');
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const { GameConst } = core;

    const deckId = Number(options.deckId || 0);
    const prevDeck = assertQuestDeck(core, DeckUtils, deckId);

    const availEvents = (EventMasterUtils && EventMasterUtils.getMainMasterAvailable ? EventMasterUtils.getMainMasterAvailable() : []) || [];
    const reqEventId = Number(options.eventId || 0);
    const ev = reqEventId
      ? availEvents.find((e) => e.getEventId() === reqEventId)
      : availEvents[0];
    if (!ev) {
      throw new Error('当前没有开放中的活动');
    }
    const eventId = ev.getEventId();
    const eventName = ev.getName ? ev.getName() : `活动 #${eventId}`;

    const boostCharIds = new Set();
    const boostSummonIds = new Set();
    const fm = EventMasterUtils.getFeatureMaster && EventMasterUtils.getFeatureMaster(eventId);
    const bgId = fm && fm.getBoostGroupId && fm.getBoostGroupId();
    if (bgId && EventBoostGroupMasterUtils) {
      const groups = EventBoostGroupMasterUtils.getEventBoostGroupMasters(bgId) || [];
      for (const g of groups) {
        const ugs = EventBoostGroupMasterUtils.getEventBoostUnitGroupMasters(g.getBoostUnitGroupId()) || [];
        for (const u of ugs) {
          const tType = u.getTargetType();
          const tId = u.getTargetId();
          if (tType === GameConst.UNIT_TYPE.CHARACTER) boostCharIds.add(tId);
          else if (tType === GameConst.UNIT_TYPE.SUMMON) boostSummonIds.add(tId);
        }
      }
    }

    const allChars = (CharacterUtils && CharacterUtils.getCharacters ? CharacterUtils.getCharacters() : [])
      .filter((c) => c && c.userData && c.mainMaster);
    const allSummons = (SummonUtils && SummonUtils.getSummons ? SummonUtils.getSummons() : [])
      .filter((s) => s && s.userData && s.mainMaster);

    // Compare each rank separately so level/status cannot outweigh a boost or a rarity tier.
    const rankUnits = (boost, id) => (a, b) =>
      Number(boost.has(id(b))) - Number(boost.has(id(a))) ||
      Number(safeCall(b.mainMaster, 'getRarity', 0)) - Number(safeCall(a.mainMaster, 'getRarity', 0)) ||
      Number(safeCall(b.userData, 'getLevel', 0)) - Number(safeCall(a.userData, 'getLevel', 0)) ||
      Number(safeCall(b, 'getTotalStatus', 0)) - Number(safeCall(a, 'getTotalStatus', 0));

    const maxCharSlots = GameConst.ORGANIZE_CHARACTER_MAX_COUNT || 5;
    const prevChars = prevDeck && typeof prevDeck.getCharacters === 'function' ? (prevDeck.getCharacters() || []) : [];
    const beforeNames = prevChars.filter(Boolean).map((c) => (c.mainMaster && c.mainMaster.getName ? c.mainMaster.getName() : '魂友'));

    const lockedSet = new Set(
      Array.isArray(options.lockedSlots)
        ? options.lockedSlots.map((n) => Math.floor(Number(n))).filter((n) => n >= 1 && n <= maxCharSlots)
        : []
    );
    const lockedByPos = new Map();
    const usedCharCds = new Set();
    for (const c of prevChars) {
      if (!c || !lockedSet.size) continue;
      const pos = Number(c.getPosition?.());
      if (!Number.isInteger(pos) || pos < 1 || pos > maxCharSlots) {
        throw new Error('无法读取原编队站位，已停止以保护锁定角色');
      }
      if (!lockedSet.has(pos)) continue;
      const cd = c.userData?.getCharacterCd?.();
      if (!cd || lockedByPos.has(pos) || usedCharCds.has(cd)) {
        throw new Error('锁定站位数据异常，请刷新编队后再试');
      }
      lockedByPos.set(pos, c);
      usedCharCds.add(cd);
    }

    const sortedCandidates = allChars
      .filter((c) => !usedCharCds.has(c.userData.getCharacterCd()))
      .sort(rankUnits(boostCharIds, unit => unit.userData.getCharacterId()));

    const pickedChars = [];
    const deckCharacters = [];
    let candIdx = 0;
    for (let pos = 1; pos <= maxCharSlots; pos++) {
      const c = lockedSet.has(pos) ? lockedByPos.get(pos) : sortedCandidates[candIdx++];
      if (!c) continue; // Keep holes at locked empty positions.
      pickedChars.push(c);
      deckCharacters.push({ characterCd: c.userData.getCharacterCd(), position: pos });
    }
    if (!deckCharacters.length) throw new Error('没有可用的上阵魂友，已停止组队');
    if (!deckCharacters.some((c) => c.position === 1) && deckCharacters.some((c) => c.position >= 2)) {
      throw new Error('不能将编队 1 号位留空而仅在 2~5 号位上阵魂友，请调整锁定槽位');
    }

    const lockedEquipments = [];
    const usedLockedEqCds = new Set();
    if (typeof prevDeck.getEquipments === 'function') {
      for (const lc of lockedByPos.values()) {
        const lcd = lc.userData?.getCharacterCd?.();
        if (!lcd) continue;
        const eqs = (prevDeck.getEquipments(lcd) || []).filter(Boolean);
        for (const eq of eqs) {
          const ecd = eq.userData?.getEquipmentCd?.();
          const epos = Number(eq.getPosition?.() || 0);
          if (!ecd || !Number.isInteger(epos) || epos < 1 || usedLockedEqCds.has(ecd)) continue;
          usedLockedEqCds.add(ecd);
          lockedEquipments.push({ characterCd: lcd, equipmentCd: ecd, position: epos });
        }
      }
    }

    const pickedSummons = allSummons
      .slice()
      .sort(rankUnits(boostSummonIds, unit => unit.userData.getSummonId()))
      .slice(0, GameConst.ORGANIZE_SUMMON_MAX_COUNT || 5);

    const matchedCharCount = pickedChars.filter((c) => boostCharIds.has(c.userData.getCharacterId())).length;
    const matchedSummonCount = pickedSummons.filter((s) => boostSummonIds.has(s.userData.getSummonId())).length;
    const afterNames = pickedChars.map((c) => (c.mainMaster && c.mainMaster.getName ? c.mainMaster.getName() : '魂友'));

    const deckSummons = pickedSummons.map((s, idx) => ({
      summonCd: s.userData.getSummonCd(),
      position: idx + 1,
    }));

    for (const [rows, key] of [[deckCharacters, 'characterCd'], [deckSummons, 'summonCd']]) {
      if (rows.some((row) => !row[key]) || new Set(rows.map((row) => String(row[key]))).size !== rows.length) {
        throw new Error('编队成员信息不完整或重复，已停止');
      }
    }
    if ((options.emptyOnly === true || options.verifyWrite === true || EventBoostGroupMasterUtils) && !matchedCharCount && !matchedSummonCount) {
      throw new Error('未找到持有的活动加成角色或神器，已保留原编队');
    }

    const sweep = options.emptyOnly === true;
    const verify = sweep || options.verifyWrite === true;
    if (verify) {
      if (!options.expectedAccountKey || !reqEventId || (sweep && !questDeckState(core, deckId).empty)) {
        throw new Error(sweep ? '账号、活动或空槽无法确认，已取消组队' : '账号或活动无法确认，已取消组队');
      }
      const blocked = getBlockedBattleStateReason(core) || connectionIssue(core)?.reason;
      if (blocked || isClientLoading()) throw new Error(blocked || '请等待游戏加载完成');
    }
    checkWriteContext(options);
    const receipt = await withTimeout(
      writeCb(deckService.setUnits, deckService, deckId, deckCharacters, deckSummons, lockedEquipments),
      20000,
      '写入活动加成编队'
    );
    const verifyBoostDeckWritten = () => {
      const live = DeckUtils.getDeck(deckId);
      const same = (units, rows, key, getter) =>
        Array.isArray(units) &&
        units.length === rows.length &&
        rows.every((row) => units.some((u) => u?.getPosition?.() === row.position && u.userData?.[getter]?.() === row[key]));
      const charsOk = same(live?.getCharacters?.(), deckCharacters, 'characterCd', 'getCharacterCd');
      const summonsOk = typeof live?.getSummons === 'function'
        ? same(live.getSummons(), deckSummons, 'summonCd', 'getSummonCd')
        : true;
      return Boolean(
        isServiceReplyOk(receipt) &&
        !(receipt && receipt.errStatus != null && Number(receipt.errStatus) !== 0) &&
        charsOk &&
        summonsOk
      );
    };

    if (verify) {
      checkWriteContext(options);
      if (!verifyBoostDeckWritten()) {
        return { status: 'unconfirmed', summary: '未确认加成队写入结果，请在游戏内核对，不会重复提交' };
      }
      return { status: 'done', deckId, summary: '已生成扫荡队 #' + deckId + '，加成角色 ' + matchedCharCount + ' 名、神器 ' + matchedSummonCount + ' 件' };
    }

    if (!isServiceReplyOk(receipt) || (receipt && receipt.errStatus != null && Number(receipt.errStatus) !== 0)) {
      throw new Error('写入活动加成编队返回异常，已中止自动配装武器');
    }

    // Auto-equip optimal weapons for non-locked characters
    if (deckCharacters.length > 0) {
      checkWriteContext(options);
      if (typeof deckService.organizeUnits === 'function') {
        const excludeLockedPos = lockedByPos.size > 0 ? [...lockedByPos.keys()] : [];
        const orgEqReply = await withTimeout(
          writeCb(deckService.organizeUnits, deckService, deckId, [3], [], [], [], excludeLockedPos, []),
          20000,
          '为活动队自动配装武器'
        );
        if (!isServiceReplyOk(orgEqReply) || (orgEqReply && orgEqReply.errStatus != null && Number(orgEqReply.errStatus) !== 0)) {
          throw new Error('为活动队自动配装武器返回异常');
        }
      } else if (typeof deckService.organizeEquipments === 'function') {
        const lockedCharCds = new Set([...lockedByPos.values()].map((lc) => String(lc.userData?.getCharacterCd?.() || '')));
        for (const c of deckCharacters) {
          if (lockedCharCds.has(String(c.characterCd))) continue;
          checkWriteContext(options);
          const orgEqReply = await withTimeout(
            writeCb(deckService.organizeEquipments, deckService, deckId, c.characterCd),
            15000,
            '为活动队角色自动配装武器'
          );
          if (!isServiceReplyOk(orgEqReply) || (orgEqReply && orgEqReply.errStatus != null && Number(orgEqReply.errStatus) !== 0)) {
            throw new Error('为活动队角色自动配装武器返回异常');
          }
        }
      }
    }

    refreshGlobalHeader();
    const postVerified = verifyBoostDeckWritten();
    const updated = DeckUtils.getDeck(deckId);
    const summaryObj = summarizeDeckModel(updated, core.basic.getMainDeckId());
    const lockedNote = lockedByPos.size > 0 ? `，保留锁定 ${lockedByPos.size} 槽` : '';
    return {
      status: postVerified ? 'done' : 'unconfirmed',
      verified: postVerified,
      deck: summaryObj,
      diff: {
        beforeChars: beforeNames,
        afterChars: afterNames,
        keptLocked: lockedByPos.size,
        matchedCharCount,
        matchedSummonCount,
      },
      summary: postVerified
        ? `已针对「${eventName}」生成活动编队（含加成魂友 ${matchedCharCount} 名、加成神器 ${matchedSummonCount} 个${lockedNote}，已自动配满武器）`
        : `活动编队写入后回读校验未完全匹配，请在游戏内核对「${eventName}」编队状态`,
    };
  }

  async function copyDeck(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const sourceDeckId = Number(options.sourceDeckId || 0);
    const targetDeckId = Number(options.targetDeckId || 0);
    if (!sourceDeckId || !targetDeckId || sourceDeckId === targetDeckId) {
      throw new Error('请选择不同的源编队与目标编队');
    }
    const src = assertQuestDeck(core, DeckUtils, sourceDeckId);
    const dst = assertQuestDeck(core, DeckUtils, targetDeckId);

    const params = typeof DeckUtils.getDeckCopyParameter === 'function' ? DeckUtils.getDeckCopyParameter(src) : null;
    if (!params || !Array.isArray(params.deckCharacters) || !Array.isArray(params.deckSummons) || !Array.isArray(params.deckEquipments)) {
      throw new Error('无法读取源编队复制参数，已中止复制');
    }
    checkWriteContext(options);
    const reply = await withTimeout(
      writeCb(deckService.setUnits, deckService, targetDeckId, params.deckCharacters, params.deckSummons, params.deckEquipments),
      20000,
      '复制编队'
    );
    if (!isServiceReplyOk(reply) || (reply && reply.errStatus != null && Number(reply.errStatus) !== 0)) {
      throw new Error('复制编队返回异常，请在游戏内确认目标编队状态');
    }
    refreshGlobalHeader();
    return {
      status: 'done',
      summary: `已将「${src.getDeckName()}」完整复制到「${dst.getDeckName()}」`,
    };
  }

  async function renameDeck(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const deckId = Number(options.deckId || 0);
    assertQuestDeck(core, DeckUtils, deckId);
    const name = String(options.name || '').trim().slice(0, 12);
    if (!name) throw new Error('请输入有效的编队名称（最多 12 字）');
    checkWriteContext(options);
    const reply = await withTimeout(writeCb(deckService.setName, deckService, deckId, name), 12000, '修改编队名称');
    if (!isServiceReplyOk(reply) || (reply && reply.errStatus != null && Number(reply.errStatus) !== 0)) {
      throw new Error('修改编队名称返回异常，请在游戏内确认');
    }
    refreshGlobalHeader();
    return { status: 'done', summary: `编队已重命名为「${name}」` };
  }

  async function clearDeck(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const deckId = Number(options.deckId || 0);
    assertQuestDeck(core, DeckUtils, deckId);
    const releaseMap = core.GameConst?.DECK_RELEASE_TYPE || {};
    const releaseType = options.releaseType == null ? Number(releaseMap.DECK) : Number(options.releaseType);
    const allowedReleaseTypes = Object.values(releaseMap).map(Number).filter((n) => Number.isSafeInteger(n));
    if (!Number.isSafeInteger(releaseType) || (allowedReleaseTypes.length > 0 ? !allowedReleaseTypes.includes(releaseType) : releaseType <= 0)) {
      throw new Error('无效的编队清空类型，已中止操作');
    }
    const isFullClear = releaseMap.EQUIPPED == null || releaseType !== Number(releaseMap.EQUIPPED);
    const mainDeckId = Number(safeCall(core.basic, 'getMainDeckId', 0));
    const dailyDeckId = Number(safeCall(core.basic, 'getDailyBulkSkipDeckId', 0));
    if (isFullClear && (deckId === mainDeckId || deckId === dailyDeckId)) {
      throw new Error('禁止一键清空当前主力队或日常扫荡队，请先切换主力/扫荡队后再清空');
    }
    checkWriteContext(options);
    const reply = await withTimeout(writeCb(deckService.release, deckService, deckId, releaseType), 15000, '清空编队');
    if (!isServiceReplyOk(reply) || (reply && reply.errStatus != null && Number(reply.errStatus) !== 0)) {
      throw new Error('清空编队返回异常，请在游戏内确认编队状态');
    }
    refreshGlobalHeader();
    const modeLabel = releaseType === releaseMap.EQUIPPED ? '已清空队内所有武器' : '已清空整个编队';
    return { status: 'done', summary: modeLabel };
  }

  async function exportDeckPreset(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const DeckUtils = req('DeckUtils');
    const deckId = Number(options.deckId || 0);
    const dm = deckId && DeckUtils ? DeckUtils.getDeck(deckId) : null;
    if (!dm) throw new Error('未找到指定编队');

    // PRIVACY SAFE: only template IDs (characterId / summonId / equipmentId), NEVER any Cd!
    const chars = (dm.getCharacters ? dm.getCharacters() : []).map((c) => {
      const mm = c.mainMaster;
      const ud = c.userData;
      const charId = ud.getCharacterId();
      const equips = (dm.getEquipments ? dm.getEquipments(ud.getCharacterCd()) : []).map((eq) => ({
        equipmentId: eq.userData && eq.userData.getEquipmentId ? eq.userData.getEquipmentId() : 0,
        position: eq.getPosition ? Number(eq.getPosition()) : 0,
      })).filter((e) => e.equipmentId > 0 && e.position > 0);
      return {
        characterId: charId,
        position: c.getPosition ? Number(c.getPosition()) : 0,
        name: (mm && mm.getName && mm.getName()) || '魂友',
        equipments: equips,
      };
    });

    const summons = (dm.getSummons ? dm.getSummons() : []).map((s) => ({
      summonId: s.userData.getSummonId(),
      position: s.getPosition ? Number(s.getPosition()) : 0,
      name: (s.mainMaster && s.mainMaster.getName && s.mainMaster.getName()) || '神器',
    }));

    return {
      name: String(options.presetName || (dm.getDeckName && dm.getDeckName()) || '未命名预设').trim().slice(0, 20),
      characters: chars,
      summons,
    };
  }

  function inspectDeckPresetDiff(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const EquipmentUtils = req('EquipmentUtils');
    const preset = options.preset;
    if (!preset || typeof preset !== 'object') throw new Error('无效的编队快照数据');
    const allEquips = (EquipmentUtils && EquipmentUtils.getEquipments ? EquipmentUtils.getEquipments() : [])
      .filter((e) => e && e.userData && e.userData.getEquipmentCd);
    const usedEquipCds = new Set();
    const missingChars = [];
    const missingSummons = [];
    const missingEquips = [];
    let duplicateEquipChoices = 0;
    for (const pc of preset.characters || []) {
      const uc = CharacterUtils && CharacterUtils.getUserCharacterByCharacterId(pc.characterId);
      if (!uc) {
        missingChars.push(pc.name || `魂友#${pc.characterId}`);
        continue;
      }
      for (const pe of pc.equipments || []) {
        const cands = allEquips.filter((e) => e.userData.getEquipmentId() === pe.equipmentId && !usedEquipCds.has(e.userData.getEquipmentCd()));
        if (cands.length === 0) {
          missingEquips.push(`武器#${pe.equipmentId}`);
        } else {
          if (cands.length > 1) duplicateEquipChoices++;
          usedEquipCds.add(cands[0].userData.getEquipmentCd());
        }
      }
    }
    for (const ps of preset.summons || []) {
      const us = SummonUtils && SummonUtils.getUserSummonBySummonId(ps.summonId);
      if (!us) missingSummons.push(ps.name || `神器#${ps.summonId}`);
    }
    const hasMissing = missingChars.length > 0 || missingSummons.length > 0 || missingEquips.length > 0;
    return { hasMissing, missingChars, missingSummons, missingEquips, duplicateEquipChoices };
  }

  async function applyDeckPreset(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const EquipmentUtils = req('EquipmentUtils');

    const deckId = Number(options.deckId || 0);
    const preset = options.preset;
    const strictSnapshot = Boolean(options.strictSnapshot);
    assertQuestDeck(core, DeckUtils, deckId);
    if (!preset || typeof preset !== 'object') {
      throw new Error('请选择有效的目标编队与预设');
    }

    const maxCharSlots = Number(core.GameConst?.ORGANIZE_CHARACTER_MAX_COUNT || 5);
    const maxSummonSlots = Number(core.GameConst?.ORGANIZE_SUMMON_MAX_COUNT || 5);
    const maxEquipSlots = Number(core.GameConst?.ORGANIZE_EQUIPMENT_MAX_COUNT || 3);

    const deckCharacters = [];
    const deckSummons = [];
    const deckEquipments = [];
    const usedEquipCds = new Set();
    const seenCharIds = new Set();
    const seenCharCds = new Set();
    const seenCharPos = new Set();
    const seenSummonIds = new Set();
    const seenSummonCds = new Set();
    const seenSummonPos = new Set();
    const seenEquipSlots = new Set();
    const missingUnits = [];
    const missingEquips = [];

    const allEquips = (EquipmentUtils && EquipmentUtils.getEquipments ? EquipmentUtils.getEquipments() : [])
      .filter((e) => e && e.userData && e.userData.getEquipmentCd);

    const pickEquipmentCd = (equipmentId) => {
      const candidates = allEquips
        .filter((e) => e.userData.getEquipmentId() === equipmentId && !usedEquipCds.has(e.userData.getEquipmentCd()))
        .sort((a, b) => {
          const lvDiff = (b.userData.getLevel ? b.userData.getLevel() : 0) - (a.userData.getLevel ? a.userData.getLevel() : 0);
          if (lvDiff !== 0) return lvDiff;
          return (b.userData.getExceedLimit ? b.userData.getExceedLimit() : 0) - (a.userData.getExceedLimit ? a.userData.getExceedLimit() : 0);
        });
      if (candidates.length === 0) return '';
      const cd = String(candidates[0].userData.getEquipmentCd() || '');
      if (cd) usedEquipCds.add(cd);
      return cd;
    };

    for (const pc of preset.characters || []) {
      const charId = Number(pc?.characterId);
      const pos = Number(pc?.position);
      if (!Number.isSafeInteger(charId) || charId <= 0 || !Number.isSafeInteger(pos) || pos < 1 || pos > maxCharSlots ||
          seenCharIds.has(charId) || seenCharPos.has(pos)) {
        throw new Error('编队预设包含重复或非法的魂友与站位配置，已中止应用');
      }
      seenCharIds.add(charId);
      seenCharPos.add(pos);

      const uc = CharacterUtils && CharacterUtils.getUserCharacterByCharacterId(charId);
      if (!uc) {
        missingUnits.push(pc.name || `魂友#${charId}`);
        continue;
      }
      const charCd = String(uc.getCharacterCd?.() || '');
      if (!charCd || seenCharCds.has(charCd)) {
        throw new Error('编队预设魂友编号重复或异常，已中止应用');
      }
      seenCharCds.add(charCd);
      deckCharacters.push({ characterCd: charCd, position: pos });
      for (const pe of pc.equipments || []) {
        const eqPos = Number(pe?.position);
        const eqId = Number(pe?.equipmentId);
        if (!Number.isSafeInteger(eqId) || eqId <= 0 || !Number.isSafeInteger(eqPos) || eqPos < 1 || eqPos > maxEquipSlots ||
            seenEquipSlots.has(`${charCd}:${eqPos}`)) {
          throw new Error('编队预设包含重复或非法的武器槽位配置，已中止应用');
        }
        seenEquipSlots.add(`${charCd}:${eqPos}`);
        const eqCd = pickEquipmentCd(eqId);
        if (eqCd) {
          deckEquipments.push({ characterCd: charCd, equipmentCd: eqCd, position: eqPos });
        } else {
          missingEquips.push(`武器#${eqId}`);
        }
      }
    }

    for (const ps of preset.summons || []) {
      const sumId = Number(ps?.summonId);
      const pos = Number(ps?.position);
      if (!Number.isSafeInteger(sumId) || sumId <= 0 || !Number.isSafeInteger(pos) || pos < 1 || pos > maxSummonSlots ||
          seenSummonIds.has(sumId) || seenSummonPos.has(pos)) {
        throw new Error('编队预设包含重复或非法的神器与站位配置，已中止应用');
      }
      seenSummonIds.add(sumId);
      seenSummonPos.add(pos);

      const us = SummonUtils && SummonUtils.getUserSummonBySummonId(sumId);
      if (!us) {
        missingUnits.push(ps.name || `神器#${sumId}`);
        continue;
      }
      const sumCd = String(us.getSummonCd?.() || '');
      if (!sumCd || seenSummonCds.has(sumCd)) {
        throw new Error('编队预设神器编号重复或异常，已中止应用');
      }
      seenSummonCds.add(sumCd);
      deckSummons.push({ summonCd: sumCd, position: pos });
    }

    if (strictSnapshot && (missingUnits.length > 0 || missingEquips.length > 0)) {
      const parts = [];
      if (missingUnits.length > 0) parts.push(`缺少单位：${missingUnits.slice(0, 4).join('、')}`);
      if (missingEquips.length > 0) parts.push(`缺少武器 ${missingEquips.length} 件`);
      throw new Error(`快照存在差异（${parts.join('；')}），为防静默覆盖已中止还原`);
    }

    if (!strictSnapshot && deckCharacters.length === 0 && deckSummons.length === 0) {
      throw new Error('当前账号未持有该预设中的任何魂友或神器');
    }

    checkWriteContext(options);
    const reply = await withTimeout(
      writeCb(deckService.setUnits, deckService, deckId, deckCharacters, deckSummons, deckEquipments),
      20000,
      strictSnapshot ? '还原编队快照' : '套用编队预设'
    );
    if (!isServiceReplyOk(reply) || (reply && reply.errStatus != null && Number(reply.errStatus) !== 0)) {
      throw new Error(`${strictSnapshot ? '还原编队快照' : '套用编队预设'}返回异常，请在游戏内确认编队状态`);
    }
    refreshGlobalHeader();

    let verified = false;
    const verifyIssues = [];
    try {
      const updated = DeckUtils.getDeck(deckId);
      const liveChars = (updated && updated.getCharacters ? updated.getCharacters() : []).filter(Boolean);
      const liveSummons = (updated && updated.getSummons ? updated.getSummons() : []).filter(Boolean);
      const charOk = liveChars.length === deckCharacters.length && deckCharacters.every((row) =>
        liveChars.some((u) => Number(safeCall(u, 'getPosition', 0)) === row.position && String(safeCall(u && u.userData, 'getCharacterCd', '')) === row.characterCd)
      );
      const summonOk = liveSummons.length === deckSummons.length && deckSummons.every((row) =>
        liveSummons.some((u) => Number(safeCall(u, 'getPosition', 0)) === row.position && String(safeCall(u && u.userData, 'getSummonCd', '')) === row.summonCd)
      );
      let equipOk = true;
      if (updated && typeof updated.getEquipments === 'function') {
        const expectedByChar = new Map();
        for (const row of deckCharacters) expectedByChar.set(row.characterCd, []);
        for (const row of deckEquipments) expectedByChar.get(row.characterCd)?.push(row);
        for (const [charCd, expectedRows] of expectedByChar.entries()) {
          const curEqs = (updated.getEquipments(charCd) || []).filter(Boolean);
          if (curEqs.length !== expectedRows.length) {
            equipOk = false;
            break;
          }
          for (const row of expectedRows) {
            const hit = curEqs.some((eq) =>
              Number(safeCall(eq, 'getPosition', 0)) === row.position &&
              String(safeCall(eq && eq.userData, 'getEquipmentCd', '')) === row.equipmentCd
            );
            if (!hit) { equipOk = false; break; }
          }
          if (!equipOk) break;
        }
      } else if (deckEquipments.length > 0) {
        equipOk = false;
      }
      if (!charOk) verifyIssues.push('魂友站位不一致');
      if (!summonOk) verifyIssues.push('神器站位不一致');
      if (!equipOk) verifyIssues.push('武器槽位不一致');
      verified = charOk && summonOk && equipOk;
    } catch {
      verifyIssues.push('回读校验失败');
    }

    const missHint = missingUnits.length > 0 ? `（跳过未持有：${missingUnits.slice(0, 3).join('、')}${missingUnits.length > 3 ? '…' : ''}）` : '';
    return {
      status: verified ? 'done' : 'unconfirmed',
      verified,
      verifyIssues,
      summary: verified
        ? `已将${strictSnapshot ? '快照' : '预设'}「${preset.name}」应用到编队（上阵魂友 ${deckCharacters.length}、神器 ${deckSummons.length}、武器 ${deckEquipments.length}）${missHint}`
        : `写入完成但回读发现差异（${verifyIssues.join('；')}），请在游戏内核对编队`,
    };
  }

  /**
   * 采集当前账号的完整阵容素材包（魂友 + 神器 + 武器 + 技能数值描述 + 实装/限定信号 + 编队列表），
   * 供主进程本地智能配队工作台（smart-deck-engine.js）进行多方案推荐、沙盒模拟与 Boss 排轴。
   */
  async function collectSmartDeckRoster(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法读取阵容数据');
    }
    const dao = core.dao || {};
    const DeckUtils = req('DeckUtils');
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const EquipmentUtils = req('EquipmentUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const SummonMasterUtils = req('SummonMasterUtils');
    const EquipmentMasterUtils = req('EquipmentMasterUtils');
    const AbilityMasterUtils = req('AbilityMasterUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const RingMasterUtils = req('RingMasterUtils');
    const RingUtils = req('RingUtils');
    const GameConst = req('GameConst') || {};
    try { await ensureRingMasterData(core); } catch {}
    const readUnitRingSlots = (mm, ud, isSummon) => {
      try {
        if (!RingMasterUtils || !RingUtils || !mm || !ud || typeof mm.getRingInitId !== 'function') return [];
        const initMaster = RingMasterUtils.getInitMaster(mm.getRingInitId());
        const slotMax = initMaster && initMaster.getSlotMax ? Number(initMaster.getSlotMax() || 0) : 0;
        if (slotMax <= 0) return [];
        const ringSlot = ud.getRingSlot ? ud.getRingSlot() : null;
        const ringAbility = ud.getRingAbility ? ud.getRingAbility() : null;
        const validAbilityItemType = isSummon
          ? (GameConst.ITEM_TYPE && GameConst.ITEM_TYPE.SUMMON_RING_ABILITY)
          : (GameConst.ITEM_TYPE && GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY);
        const out = [];
        for (let s = 1; s <= slotMax; s++) {
          const unlocked = isUnitSlotUnlocked(RingUtils, initMaster, ringSlot, s);
          const effectId = ringAbility ? Number(RingUtils.getRingAbilityId(ringAbility, s) || 0) : 0;
          const effectMaster = effectId ? getRingEffectMasterForUnit(core, RingMasterUtils, effectId, validAbilityItemType) : null;
          out.push({
            slotNum: s,
            unlocked,
            effectId,
            effectName: effectId ? formatRingEffectName(RingUtils, GameConst, effectMaster, effectId) : '',
            effectRank: effectMaster && effectMaster.getRingRank ? Number(effectMaster.getRingRank() || 0) : 0,
          });
        }
        return out;
      } catch {
        return [];
      }
    };
    const Singleton = req('Singleton') || {};
    const SingletonConst = req('SingletonConst') || {};
    const ResourceConstants = req('ResourceConstants') || {};

    // 资源头像 URL 解析器（与百科完全一致）
    let assetHostUrl = '';
    let webLoader = null;
    try {
      const loader = Singleton[SingletonConst.ASSET_LOADER] || Singleton.assetLoader || Singleton['AssetLoader'];
      if (loader && typeof loader.getHostUrl === 'function') assetHostUrl = String(loader.getHostUrl() || '');
      else if (loader && loader._hostUrl) assetHostUrl = String(loader._hostUrl);
      if (assetHostUrl && !assetHostUrl.endsWith('/')) assetHostUrl += '/';
      webLoader = (loader && loader._loader) || loader || null;
    } catch {}
    const ICON_CONST = (ResourceConstants && ResourceConstants.ICON) || {};
    const charIconPrefix = ICON_CONST.CHARACTER || 'image/character/icon/';
    const summonIconPrefix = ICON_CONST.SUMMON || 'image/summon/icon/';
    const equipIconPrefix = ICON_CONST.EQUIPMENT || 'image/equipment/icon/';
    const resolveIconUrl = (relPath) => {
      if (!assetHostUrl || !relPath) return '';
      const cleanRel = String(relPath).replace(/^\/+/, '');
      try {
        if (webLoader && typeof webLoader._convertToMD5Path === 'function' && typeof webLoader._makeRemoteUrl === 'function') {
          const md5Path = webLoader._convertToMD5Path(assetHostUrl + cleanRel);
          const finalUrl = webLoader._makeRemoteUrl(md5Path);
          if (finalUrl && /^https?:\/\//i.test(finalUrl)) return finalUrl;
        }
      } catch {}
      return assetHostUrl + cleanRel;
    };

    // 构建技能文本索引与格式化函数
    const abilityMainById = new Map();
    for (const a of dao.AbilityMainMasters || []) {
      const id = safeCall(a, 'getAbilityId', 0);
      if (id) abilityMainById.set(id, a);
    }
    const abilityTopEffById = new Map();
    for (const e of dao.AbilityEffectMasters || []) {
      const id = safeCall(e, 'getAbilityId', 0);
      if (!id) continue;
      const prev = abilityTopEffById.get(id);
      if (!prev || Number(safeCall(e, 'getLevel', 0)) > Number(safeCall(prev, 'getLevel', 0))) {
        abilityTopEffById.set(id, e);
      }
    }
    const skillMainById = new Map();
    for (const s of dao.SkillMainMasters || []) {
      const id = safeCall(s, 'getSkillId', 0);
      if (id) skillMainById.set(id, s);
    }
    const skillTopEffById = new Map();
    for (const e of dao.SkillEffectMasters || []) {
      const id = safeCall(e, 'getSkillId', 0);
      if (!id) continue;
      const prev = skillTopEffById.get(id);
      if (!prev || Number(safeCall(e, 'getLevel', 0)) > Number(safeCall(prev, 'getLevel', 0))) {
        skillTopEffById.set(id, e);
      }
    }
    const fieldTopById = new Map();
    for (const f of dao.SummonFieldEffectMasters || []) {
      const id = safeCall(f, 'getFieldEffectId', 0);
      if (!id) continue;
      const prev = fieldTopById.get(id);
      if (!prev || Number(safeCall(f, 'getLevel', 0)) > Number(safeCall(prev, 'getLevel', 0))) {
        fieldTopById.set(id, f);
      }
    }
    const eqAbGroupById = new Map();
    for (const g of dao.EquipmentAbilityGroupMasters || []) {
      const gid = safeCall(g, 'getAbilityGroupId', 0);
      if (!gid) continue;
      if (!eqAbGroupById.has(gid)) eqAbGroupById.set(gid, []);
      eqAbGroupById.get(gid).push(g);
    }

    const fmtDesc = (rawDesc, effMaster, attackRange = 1) => {
      if (!rawDesc) return '';
      let text = String(rawDesc);
      if (text.includes('{') && AbilityMasterUtils && typeof AbilityMasterUtils.getTextFormatValueMap === 'function' && effMaster) {
        try {
          const map = AbilityMasterUtils.getTextFormatValueMap(text, effMaster, attackRange || 1);
          if (map && typeof map === 'object') {
            for (const [k, v] of Object.entries(map)) {
              if (v !== undefined && v !== null) text = text.split(`{${k}}`).join(String(v));
            }
          }
        } catch {}
      }
      return text.replace(/\{[a-zA-Z0-9_.]+\}/g, '').trim();
    };

    const resolveAbilityOrSkill = (idNum, attackRange = 1) => {
      const id = Number(idNum || 0);
      if (!id) return null;
      const am = abilityMainById.get(id);
      if (am) {
        const eff = abilityTopEffById.get(id);
        const raw = (eff && (safeCall(eff, 'getDescription', '') || safeCall(eff, 'getText', ''))) || safeCall(am, 'getDescription', '') || '';
        const ct = Number(safeCall(am, 'getCoolTime', 0) || safeCall(eff, 'getCoolTime', 0) || safeCall(am, 'getRecastTurn', 0) || 0);
        return { name: safeCall(am, 'getName', `能力#${id}`), description: fmtDesc(raw, eff, attackRange), ct };
      }
      const sm = skillMainById.get(id);
      if (sm) {
        const eff = skillTopEffById.get(id);
        const raw = (eff && (safeCall(eff, 'getDescription', '') || safeCall(eff, 'getText', ''))) || safeCall(sm, 'getDescription', '') || '';
        const ct = Number(safeCall(sm, 'getCoolTime', 0) || safeCall(eff, 'getCoolTime', 0) || 0);
        return { name: safeCall(sm, 'getName', `技能#${id}`), description: fmtDesc(raw, eff, attackRange), ct };
      }
      return null;
    };

    const parseFromTs = (mm) => {
      for (const fn of ['getFromDate', 'getReleaseDate', 'getStartDate', 'getOpenDate', 'getReleaseStartDate', 'getPublishDate', 'getStartAt']) {
        const val = safeCall(mm, fn, null);
        if (!val) continue;
        const ms = typeof val === 'number' ? (val > 1e12 ? val : val * 1000) : Date.parse(String(val).replace(/\//g, '-'));
        if (Number.isFinite(ms) && ms > 946684800000) return ms;
      }
      return 0;
    };

    // 仅识别明确的活动免费赠送角色（注意：不把卡池天井/硬币交换所里的限定 SSR 当活动赠送！）
    const eventFreeCharIds = new Set();
    const eventFreeSummonIds = new Set();
    const IT = GameConst.ITEM_TYPE || {};
    try {
      const eventExchangeIds = new Set();
      for (const ex of dao.ExchangeMainMasters || []) {
        const exId = Number(safeCall(ex, 'getExchangeId', 0));
        const eid = Number(safeCall(ex, 'getEventId', 0) || (ex && ex._data && ex._data.eventId) || 0);
        const exName = String(safeCall(ex, 'getName', '') || '');
        if (exId && eid > 0 && !/天井|ガチャ|コイン|メダル|召喚|召唤|轉蛋|转蛋/i.test(exName)) {
          eventExchangeIds.add(exId);
        }
      }
      for (const d of dao.ExchangeDetailMasters || []) {
        const exId = Number(safeCall(d, 'getExchangeId', 0));
        if (!eventExchangeIds.has(exId)) continue;
        const t = Number(safeCall(d, 'getItemType', 0));
        const iid = Number(safeCall(d, 'getItemId', 0));
        if (!iid) continue;
        if (IT.CHARACTER && t === IT.CHARACTER) eventFreeCharIds.add(iid);
        if (IT.SUMMON && t === IT.SUMMON) eventFreeSummonIds.add(iid);
      }
    } catch {}

    // 当前开放活动列表与对应活动加成（普通木桩 eventId=0 绝不自动套用首个开放活动；未核实数值绝不默认硬填 20%！）
    const openEvents = [];
    const boostCharInfo = new Map();
    const boostSummonInfo = new Map();
    let selectedEventId = 0;
    try {
      const openEvs = (EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function' ? EventMasterUtils.getMainMasterAvailable() : []) || [];
      for (const ev of openEvs) {
        const eid = Number(safeCall(ev, 'getEventId', 0));
        if (!eid) continue;
        const ename = String(safeCall(ev, 'getName', '') || safeCall(ev, 'getTitle', '') || `活动 #${eid}`).trim();
        if (!openEvents.some((x) => x.eventId === eid)) {
          openEvents.push({ eventId: eid, name: ename });
        }
      }
      const reqEvId = Number(options.eventId || 0);
      if (reqEvId > 0 && openEvents.some((x) => x.eventId === reqEvId)) {
        selectedEventId = reqEvId;
      }
      if (selectedEventId > 0) {
        const parseBonusRow = (row) => {
          const rawDrop = Number(safeCall(row, 'getDropBonusRate', 0) || safeCall(row, 'getItemBonusRate', 0) || safeCall(row, 'getBonusRate', 0) || safeCall(row, 'getBoostRate', 0) || 0);
          const rawAtk = Number(safeCall(row, 'getAttackBonusRate', 0) || safeCall(row, 'getDamageBonusRate', 0) || safeCall(row, 'getStatusBonusRate', 0) || 0);
          const desc = String(safeCall(row, 'getDescription', '') || safeCall(row, 'getText', '') || '').trim();
          const isTeamDmg = /味方全体|味方全體|我方全体|全队|全隊/.test(desc) && /ダメージ|傷害|伤害|攻撃|攻擊/.test(desc);
          return {
            dropRate: rawDrop > 0 ? rawDrop : null,
            teamDmgUp: isTeamDmg && rawAtk > 0 ? rawAtk : 0,
            selfDmgUp: !isTeamDmg && rawAtk > 0 ? rawAtk : 0,
            note: desc || (rawDrop <= 0 && rawAtk <= 0 ? '活动加成数值待核实' : ''),
          };
        };
        for (const row of dao.EventBonusMasters || dao.EventBoostMasters || []) {
          if (Number(safeCall(row, 'getEventId', 0)) !== selectedEventId) continue;
          const cid = Number(safeCall(row, 'getCharacterId', 0));
          const sid = Number(safeCall(row, 'getSummonId', 0));
          const info = parseBonusRow(row);
          if (cid > 0) boostCharInfo.set(cid, info);
          if (sid > 0) boostSummonInfo.set(sid, info);
        }
        const EventBoostGroupMasterUtils = req('EventBoostGroupMasterUtils');
        const fm = EventMasterUtils && EventMasterUtils.getFeatureMaster ? EventMasterUtils.getFeatureMaster(selectedEventId) : null;
        const bgId = fm && fm.getBoostGroupId ? fm.getBoostGroupId() : 0;
        if (bgId && EventBoostGroupMasterUtils) {
          const groups = EventBoostGroupMasterUtils.getEventBoostGroupMasters?.(bgId) || [];
          for (const g of groups) {
            const gDrop = Number(safeCall(g, 'getBoostValue', 0) || safeCall(g, 'getDropBonusRate', 0) || safeCall(g, 'getBoostRate', 0) || 0);
            const ugs = EventBoostGroupMasterUtils.getEventBoostUnitGroupMasters?.(g.getBoostUnitGroupId?.()) || [];
            for (const u of ugs) {
              const tType = Number(safeCall(u, 'getTargetType', 0));
              const tId = Number(safeCall(u, 'getTargetId', 0));
              if (!tId) continue;
              const uDrop = Number(safeCall(u, 'getBoostValue', 0) || safeCall(u, 'getDropBonusRate', 0) || safeCall(u, 'getBoostRate', 0) || gDrop || 0);
              const targetMap = tType === GameConst.UNIT_TYPE?.CHARACTER ? boostCharInfo : tType === GameConst.UNIT_TYPE?.SUMMON ? boostSummonInfo : null;
              if (!targetMap) continue;
              const existing = targetMap.get(tId);
              if (!existing) {
                targetMap.set(tId, {
                  dropRate: uDrop > 0 ? uDrop : null,
                  teamDmgUp: 0,
                  selfDmgUp: 0,
                  note: uDrop > 0 ? '' : '活动加成数值待核实',
                });
              } else if (existing.dropRate == null && uDrop > 0) {
                existing.dropRate = uDrop;
              }
            }
          }
        }
      }
    } catch {}

    // 推断限定层级（结合名称前缀、活动免费标记与卡池关键词）
    const limitedGachaWindows = [];
    try {
      for (const g of dao.GachaMainMasters || []) {
        const gname = String(safeCall(g, 'getName', '') || safeCall(g, 'getTitle', '') || '');
        const fromTs = parseFromTs(g);
        if (!fromTs || !gname) continue;
        if (/フェス|fes|周年|アニバ|anniversary|ハーフアニバ|神絆祭/i.test(gname)) {
          limitedGachaWindows.push({ fromTs, tier: 'fes' });
        } else if (/水着|泳裝|泳装|正月|新春|バレンタイン|情人|ホワイトデー|クリスマス|聖誕|圣诞|ハロウィン|萬聖|万圣|花嫁|ウェディング|浴衣|季節|季节/i.test(gname)) {
          limitedGachaWindows.push({ fromTs, tier: 'seasonal' });
        } else if (/限定|リミテッド|limited|ピックアップ限定/i.test(gname)) {
          limitedGachaWindows.push({ fromTs, tier: 'limited' });
        }
      }
    } catch {}

    const inferLimitedTier = (kind, id, name, fromTs) => {
      const nm = String(name || '');
      if (kind === 'character' && eventFreeCharIds.has(id)) return 'event';
      if (kind === 'summon' && eventFreeSummonIds.has(id)) return 'event';
      if (/周年|アニバ|フェス|Fes|神絆祭/i.test(nm)) return 'fes';
      if (/水着|泳裝|泳装|正月|新春|情人|バレンタイン|聖誕|圣诞|クリスマス|萬聖|万圣|ハロウィン|花嫁|浴衣|温泉|溫泉|アイドル|偶像|執事|執事/i.test(nm)) return 'seasonal';
      if (fromTs > 0 && limitedGachaWindows.length > 0) {
        for (const w of limitedGachaWindows) {
          if (Math.abs(fromTs - w.fromTs) <= 3 * 86400 * 1000) return w.tier;
        }
      }
      return 'permanent';
    };

    const readStatsObj = (m, usePassive = true) => {
      if (!m) return { hp: 0, atk: 0, matk: 0, def: 0, mdef: 0, spd: 0, mind: 0, total: 0 };
      const st = usePassive ? readDeckCharacterStats(m, core) : {
        hp: Number(safeCall(m, 'getHp', 0)),
        atk: Number(safeCall(m, 'getAtkPhysics', 0)),
        matk: Number(safeCall(m, 'getAtkMagic', 0)),
        def: Number(safeCall(m, 'getDefPhysics', 0)),
        mdef: Number(safeCall(m, 'getDefMagic', 0)),
        spd: Number(safeCall(m, 'getSpd', 0)),
        mind: Number(safeCall(m, 'getMind', 0)),
      };
      const total = Number(safeCall(m, 'getTotalStatus', 0)) || (st.hp + st.atk + st.matk + st.def + st.mdef + st.spd + st.mind);
      return { ...st, total: Math.round(total) };
    };

    // 1) 采集所有持有魂友
    const rawUserChars = (CharacterUtils && typeof CharacterUtils.getCharacters === 'function' ? CharacterUtils.getCharacters() : []) || [];
    const characters = [];
    for (const c of rawUserChars) {
      if (!c || !c.userData || !c.mainMaster) continue;
      const ud = c.userData;
      const mm = c.mainMaster;
      const cid = Number(safeCall(ud, 'getCharacterId', 0));
      const ccd = String(safeCall(ud, 'getCharacterCd', '') || '');
      if (!cid || !ccd) continue;

      const name = String(safeCall(mm, 'getName', `魂友#${cid}`));
      const attr = Number(safeCall(mm, 'getAttribute', 0));
      const rarity = Number(safeCall(mm, 'getRarity', 0));
      const statusType = Number(safeCall(mm, 'getStatusType', 0));
      const wt1 = Number(safeCall(mm, 'getWeaponType1', 0) || safeCall(mm, 'getWeaponType', 0));
      const wt2 = Number(safeCall(mm, 'getWeaponType2', 0));
      const weaponTypes = [wt1, wt2].filter((x, idx, arr) => x > 0 && arr.indexOf(x) === idx);
      const weaponType = weaponTypes[0] || 0;
      const attackRange = Number(safeCall(mm, 'getNature', 1) || 1);
      const level = Number(safeCall(ud, 'getLevel', 1));
      const exceedLimit = Number(safeCall(ud, 'getExceedLimit', 0));
      const awakeLevel = Number(
        safeCall(ud, 'getAwakeCount', 0) ||
        safeCall(ud, 'getAwakeLevel', 0) ||
        safeCall(ud, 'getAwakenCount', 0) ||
        safeCall(ud, 'getRank', 0) ||
        0
      );
      const maxExceedLimit = CharacterMasterUtils && CharacterMasterUtils.getMaxExceedLimit ? Number(CharacterMasterUtils.getMaxExceedLimit(cid) || 4) : 4;
      const maxLevel = Number(safeCall(c, 'getMaxLevel', 0) || (rarity >= 4 ? 80 : 60));
      const fromTs = parseFromTs(mm);
      const limitedTier = inferLimitedTier('character', cid, name, fromTs);

      const stats = readStatsObj(c, true);
      let maxStats = null;
      let hasMaxStats = false;
      try {
        if (CharacterUtils && typeof CharacterUtils.getMaxStatusCharacterModel === 'function') {
          const maxM = CharacterUtils.getMaxStatusCharacterModel(cid);
          if (maxM) {
            maxStats = readStatsObj(maxM, false);
            hasMaxStats = true;
          }
        }
      } catch {}

      const skills = [];
      const pushSk = (kindLabel, obj, skillLevel = 0) => {
        if (!obj || (!obj.name && !obj.description)) return;
        const lv = Number(skillLevel || obj.skillLevel || 0);
        const existing = skills.find((s) => s.name === obj.name && s.description === obj.description);
        if (existing) {
          if (lv > Number(existing.skillLevel || 0)) existing.skillLevel = lv;
          return;
        }
        skills.push({ kind: kindLabel, name: obj.name || '', description: obj.description || '', ct: Number(obj.ct || 0), skillLevel: lv });
      };

      // 神绊必杀
      for (const fn of ['getBurstAbilityId', 'getBurstSkillId', 'getCraveAbilityId', 'getBraveAbilityId', 'getSpecialAbilityId']) {
        pushSk('神绊技能', resolveAbilityOrSkill(safeCall(mm, fn, 0), attackRange));
      }
      // 主动技
      for (const fn of ['getAbility1Id', 'getAbility2Id', 'getAbility3Id', 'getSkill1Id', 'getSkill2Id', 'getSkill3Id']) {
        pushSk('主动技', resolveAbilityOrSkill(safeCall(mm, fn, 0), attackRange));
      }
      const sgId = Number(safeCall(mm, 'getSkillGroupId', 0));
      if (sgId) {
        for (const sg of (dao.CharacterSkillGroupMasters || []).filter((x) => Number(safeCall(x, 'getSkillGroupId', 0)) === sgId)) {
          pushSk('主动技', resolveAbilityOrSkill(safeCall(sg, 'getSkillId', 0) || safeCall(sg, 'getAbilityId', 0), attackRange));
        }
      }
      // 运行时模型上的主动/被动技能（顺带采集实际技能等级）
      try {
        for (const prop of ['abilityModels', 'activeAbilityModels', 'skillModels']) {
          if (Array.isArray(c[prop])) {
            for (const am of c[prop]) {
              const aid = Number(safeCall(am, 'getAbilityId', 0) || safeCall(am && am.mainMaster, 'getAbilityId', 0) || safeCall(am, 'getSkillId', 0) || 0);
              const slv = Number(
                safeCall(am, 'getLevel', 0) ||
                safeCall(am, 'getSkillLevel', 0) ||
                safeCall(am, 'getAbilityLevel', 0) ||
                safeCall(am && am.userData, 'getLevel', 0) ||
                0
              );
              if (aid) pushSk('主动技', resolveAbilityOrSkill(aid, attackRange), slv);
            }
          }
        }
        if (Array.isArray(c.passiveModels)) {
          for (const pm of c.passiveModels) {
            const pname = safeCall(pm, 'getName', '') || (pm.mainMaster && safeCall(pm.mainMaster, 'getName', ''));
            const pdesc = safeCall(pm, 'getDescription', '') || (pm.effectMaster && safeCall(pm.effectMaster, 'getDescription', ''));
            const plv = Number(safeCall(pm, 'getLevel', 0) || safeCall(pm && pm.userData, 'getLevel', 0) || 0);
            if (pname || pdesc) pushSk('被动', { name: pname, description: fmtDesc(pdesc, pm.effectMaster, attackRange), ct: 0 }, plv);
          }
        }
      } catch {}

      characters.push({
        characterId: cid,
        characterCd: ccd,
        name,
        iconPath: resolveIconUrl(`${charIconPrefix}${cid}.png`),
        attr,
        rarity,
        statusType,
        weaponType,
        weaponTypes,
        level,
        maxLevel,
        exceedLimit,
        maxExceedLimit,
        awakeLevel,
        fromTs,
        isLimited: limitedTier === 'fes' || limitedTier === 'seasonal' || limitedTier === 'limited',
        limitedTier,
        isEventBoost: boostCharInfo.has(cid),
        eventDropRate: boostCharInfo.has(cid) ? boostCharInfo.get(cid).dropRate : null,
        eventTeamDmgUp: boostCharInfo.has(cid) ? boostCharInfo.get(cid).teamDmgUp : 0,
        eventSelfDmgUp: boostCharInfo.has(cid) ? boostCharInfo.get(cid).selfDmgUp : 0,
        eventBonusNote: boostCharInfo.has(cid) ? boostCharInfo.get(cid).note : '',
        stats,
        maxStats,
        hasMaxStats,
        skills,
        ringSlots: readUnitRingSlots(mm, ud, false),
      });
    }

    // 2) 采集所有持有神器
    const rawUserSummons = (SummonUtils && typeof SummonUtils.getSummons === 'function' ? SummonUtils.getSummons() : []) || [];
    const summons = [];
    for (const s of rawUserSummons) {
      if (!s || !s.userData || !s.mainMaster) continue;
      const ud = s.userData;
      const mm = s.mainMaster;
      const sid = Number(safeCall(ud, 'getSummonId', 0));
      const scd = String(safeCall(ud, 'getSummonCd', '') || '');
      if (!sid || !scd) continue;

      const name = String(safeCall(mm, 'getName', `神器#${sid}`));
      const attr = Number(safeCall(mm, 'getAttribute', 0));
      const rarity = Number(safeCall(mm, 'getRarity', 0));
      const level = Number(safeCall(ud, 'getLevel', 1));
      const exceedLimit = Number(safeCall(ud, 'getExceedLimit', 0));
      const fromTs = parseFromTs(mm);
      const limitedTier = inferLimitedTier('summon', sid, name, fromTs);

      const stats = readStatsObj(s, false);
      let maxStats = null;
      let hasMaxStats = false;
      try {
        if (SummonUtils && typeof SummonUtils.getMaxStatusSummonModel === 'function') {
          const maxM = SummonUtils.getMaxStatusSummonModel(sid);
          if (maxM) {
            maxStats = readStatsObj(maxM, false);
            hasMaxStats = true;
          }
        }
      } catch {}

      const skills = [];
      const mainSk = resolveAbilityOrSkill(safeCall(mm, 'getSkillId', 0), 1);
      if (mainSk) skills.push({ kind: '召唤技', ...mainSk });
      try {
        for (const pm of s.passiveModels || []) {
          const pname = safeCall(pm, 'getName', '') || (pm.mainMaster && safeCall(pm.mainMaster, 'getName', ''));
          const pdesc = safeCall(pm, 'getDescription', '') || (pm.effectMaster && safeCall(pm.effectMaster, 'getDescription', ''));
          if (pname || pdesc) skills.push({ kind: '被动', name: pname, description: fmtDesc(pdesc, pm.effectMaster, 1), ct: 0 });
        }
      } catch {}
      const fieldId = Number(safeCall(mm, 'getFieldEffectId', 0));
      if (fieldId) {
        const fm = fieldTopById.get(fieldId);
        const feSkill = fm ? resolveAbilityOrSkill(safeCall(fm, 'getSkillId', 0), 1) : null;
        if (feSkill) skills.push({ kind: '场地效果', ...feSkill });
      }

      summons.push({
        summonId: sid,
        summonCd: scd,
        name,
        iconPath: resolveIconUrl(`${summonIconPrefix}${sid}.png`),
        attr,
        rarity,
        level,
        maxLevel: rarity >= 4 ? 80 : 60,
        exceedLimit,
        fromTs,
        isLimited: limitedTier === 'fes' || limitedTier === 'seasonal' || limitedTier === 'limited',
        limitedTier,
        isEventBoost: boostSummonInfo.has(sid),
        eventDropRate: boostSummonInfo.has(sid) ? boostSummonInfo.get(sid).dropRate : null,
        eventTeamDmgUp: boostSummonInfo.has(sid) ? boostSummonInfo.get(sid).teamDmgUp : 0,
        eventSelfDmgUp: boostSummonInfo.has(sid) ? boostSummonInfo.get(sid).selfDmgUp : 0,
        eventBonusNote: boostSummonInfo.has(sid) ? boostSummonInfo.get(sid).note : '',
        stats,
        maxStats,
        hasMaxStats,
        skills,
        ringSlots: readUnitRingSlots(mm, ud, true),
      });
    }

    // 3) 采集所有持有武器（过滤明显无用低级重复以控包体积，保留全部 SSR/SR 及高练度武器，最多 400 件）
    const rawUserEquips = (EquipmentUtils && typeof EquipmentUtils.getEquipments === 'function' ? EquipmentUtils.getEquipments() : []) || [];
    const equipments = [];
    for (const eq of rawUserEquips) {
      if (!eq || !eq.userData || !eq.mainMaster) continue;
      const ud = eq.userData;
      const mm = eq.mainMaster;
      const eid = Number(safeCall(ud, 'getEquipmentId', 0));
      const ecd = String(safeCall(ud, 'getEquipmentCd', '') || '');
      if (!eid || !ecd) continue;

      const rarity = Number(safeCall(mm, 'getRarity', 0));
      const level = Number(safeCall(ud, 'getLevel', 1));
      const evolutionCount = Number(safeCall(ud, 'getEvolutionCount', 0) || safeCall(ud, 'getExceedLimit', 0) || 0);
      const stats = readStatsObj(eq, false);

      const skills = [];
      const pushEqSk = (defaultKind, obj) => {
        if (!obj || (!obj.name && !obj.description)) return;
        const ct = Number(obj.ct || 0);
        const desc = String(obj.description || '');
        const isPassiveDesc = /バトル開始時|戦闘開始時|常時|装備時|装备时|パッシブ/.test(desc) && ct <= 0;
        const isActiveDesc = ct > 0 || /敵単体|敵全体|敌单体|敌全体|ダメージを与え|造成.{0,6}伤害|ターン|回合/.test(desc);
        const resolvedKind = defaultKind === '武器被动'
          ? '武器被动'
          : (isPassiveDesc ? '武器被动' : (isActiveDesc || defaultKind === '武器主动技' ? '武器主动技' : '武器被动'));
        if (!skills.some((s) => s.name === obj.name && s.description === obj.description)) {
          skills.push({ kind: resolvedKind, name: obj.name || '', description: desc, ct });
        }
      };
      const abGroupId = Number(safeCall(mm, 'getAbilityGroupId', 0));
      if (abGroupId && eqAbGroupById.has(abGroupId)) {
        const entries = eqAbGroupById.get(abGroupId)
          .filter((g) => Number(safeCall(g, 'getEvolutionCount', 0)) <= evolutionCount)
          .sort((a, b) => Number(safeCall(b, 'getEvolutionCount', 0)) - Number(safeCall(a, 'getEvolutionCount', 0)));
        const pickEntry = entries[0] || eqAbGroupById.get(abGroupId)[0];
        if (pickEntry) {
          pushEqSk('武器主动技', resolveAbilityOrSkill(safeCall(pickEntry, 'getAbilityId', 0), 1));
        }
      }
      // 补全武器直接挂载的主动技与被动（清晰区分主动技 vs 携带被动）
      try {
        for (const [mProp, kindLbl] of [['skillModel', '武器主动技'], ['abilityModel', '武器主动技']]) {
          const m = eq[mProp];
          if (m && m.mainMaster) {
            const aid = Number(safeCall(m.mainMaster, 'getAbilityId', 0) || safeCall(m.mainMaster, 'getSkillId', 0));
            if (aid) pushEqSk(kindLbl, resolveAbilityOrSkill(aid, 1));
          }
        }
      } catch {}
      for (const [fn, kindLbl] of [['getSkillId', '武器主动技'], ['getAbility1Id', '武器主动技'], ['getAbility2Id', '武器被动'], ['getPassiveId', '武器被动']]) {
        const aid = Number(safeCall(mm, fn, 0));
        if (aid) pushEqSk(kindLbl, resolveAbilityOrSkill(aid, 1));
      }

      const iconName = String(safeCall(mm, 'getIconName', '') || eid);
      const eqIconFile = /\.(png|jpg|jpeg|webp)(\?.*)?$/i.test(iconName) ? iconName : `${iconName}.png`;
      equipments.push({
        equipmentId: eid,
        equipmentCd: ecd,
        name: String(safeCall(mm, 'getName', `武器#${eid}`)),
        iconPath: resolveIconUrl(`${equipIconPrefix}${eqIconFile}`),
        attr: Number(safeCall(mm, 'getAttribute', 0)),
        weaponType: Number(safeCall(mm, 'getWeaponType', 0)),
        rarity,
        level,
        evolutionCount,
        stats,
        skills,
      });
    }
    equipments.sort((a, b) => b.rarity - a.rarity || b.stats.total - a.stats.total);

    // 4) 当前编队列表与目标编队详情（附带真实已装武器 CD 与游戏内真实含装备速度，用于精准沙盒导入与面板校准）
    const activeDeckId = Number(core.basic.getMainDeckId() || 0);
    const reqDeckId = Number(options.deckId || activeDeckId || 0);
    const allDecks = (DeckUtils && typeof DeckUtils.getDecks === 'function' ? DeckUtils.getDecks() : [])
      .filter((d) => d && typeof d.getDeckId === 'function' && Math.floor(d.getDeckId() / 1000) === (GameConst.DECK_TYPE ? GameConst.DECK_TYPE.QUEST : 1))
      .map((d) => {
        const sum = summarizeDeckModel(d, activeDeckId);
        if (!sum) return null;
        const equipmentsByCharId = {};
        const verifiedSpdByCharId = {};
        try {
          for (const ch of (d.getCharacters ? d.getCharacters() : []) || []) {
            if (!ch || !ch.userData) continue;
            const cid = Number(safeCall(ch.userData, 'getCharacterId', 0));
            const ccd = String(safeCall(ch.userData, 'getCharacterCd', '') || '');
            if (!cid || !ccd) continue;
            const eqs = (d.getEquipments ? d.getEquipments(ccd) : []) || [];
            equipmentsByCharId[cid] = eqs
              .slice()
              .sort((a, b) => Number(safeCall(a, 'getPosition', 0)) - Number(safeCall(b, 'getPosition', 0)))
              .map((eq) => String(safeCall(eq && eq.userData, 'getEquipmentCd', '') || ''))
              .filter(Boolean);
            const liveSt = readDeckCharacterStats(ch, core);
            if (liveSt && liveSt.spd > 0) verifiedSpdByCharId[cid] = liveSt.spd;
          }
        } catch {}
        return { ...sum, equipmentsByCharId, verifiedSpdByCharId };
      })
      .filter(Boolean);
    const currentDeck = allDecks.find((d) => d && d.deckId === reqDeckId) || allDecks[0] || null;
    const equippedCds = new Set();
    for (const d of allDecks) {
      for (const list of Object.values(d.equipmentsByCharId || {})) {
        for (const cd of list || []) equippedCds.add(String(cd));
      }
    }
    // 优先保留已装备、带主动/被动技能、高稀有度或已培养的武器，避免低面板辅助武器被截断丢弃
    equipments.sort((a, b) => {
      const aEq = equippedCds.has(String(a.equipmentCd)) ? 1 : 0;
      const bEq = equippedCds.has(String(b.equipmentCd)) ? 1 : 0;
      if (bEq !== aEq) return bEq - aEq;
      const aSk = a.skills && a.skills.length > 0 ? 1 : 0;
      const bSk = b.skills && b.skills.length > 0 ? 1 : 0;
      if (bSk !== aSk) return bSk - aSk;
      return b.rarity - a.rarity || b.evolutionCount - a.evolutionCount || b.level - a.level || b.stats.total - a.stats.total;
    });
    const MAX_EQUIPMENTS = 2000;
    const finalEquipments = equipments.length > MAX_EQUIPMENTS ? equipments.slice(0, MAX_EQUIPMENTS) : equipments;

    return {
      accountIdentity: getAccountIdentity(),
      assetHostUrl,
      openEvents,
      selectedEventId,
      equipSlotCount: Number(GameConst.ORGANIZE_EQUIPMENT_MAX_COUNT || 3),
      decks: allDecks,
      currentDeck,
      characters,
      summons,
      equipments: finalEquipments,
      totalEquipmentCount: equipments.length,
      equipmentsTruncated: finalEquipments.length < equipments.length,
    };
  }

  /**
   * 一次性原子写入智能配队方案（魂友 + 神器 + 武器）到指定编队槽位。
   */
  async function applySmartDeckPlan(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页，无法写入编队');
    checkWriteContext(options);
    verifyExpectedAccountFingerprint(options.expectedAccountFingerprint, '应用智能配队方案', Boolean(options.requireFingerprint));
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const EquipmentUtils = req('EquipmentUtils');

    const deckId = Number(options.deckId || 0);
    assertQuestDeck(core, DeckUtils, deckId);

    const maxCharSlots = Number(core.GameConst?.ORGANIZE_CHARACTER_MAX_COUNT || 5);
    const maxSummonSlots = Number(core.GameConst?.ORGANIZE_SUMMON_MAX_COUNT || 5);
    const maxEquipSlots = Number(core.GameConst?.ORGANIZE_EQUIPMENT_MAX_COUNT || 3);

    const charList = CharacterUtils && typeof CharacterUtils.getCharacters === 'function' ? CharacterUtils.getCharacters() : null;
    const ownedCharCds = Array.isArray(charList)
      ? new Set(charList.map((c) => String(safeCall(c?.userData, 'getCharacterCd', '') || '')).filter(Boolean))
      : null;
    const summonList = SummonUtils && typeof SummonUtils.getSummons === 'function' ? SummonUtils.getSummons() : null;
    const ownedSummonCds = Array.isArray(summonList)
      ? new Set(summonList.map((s) => String(safeCall(s?.userData, 'getSummonCd', '') || '')).filter(Boolean))
      : null;
    const equipList = EquipmentUtils && typeof EquipmentUtils.getEquipments === 'function' ? EquipmentUtils.getEquipments() : null;
    const ownedEqCds = Array.isArray(equipList)
      ? new Set(equipList.map((e) => String(safeCall(e?.userData, 'getEquipmentCd', '') || '')).filter(Boolean))
      : null;

    const deckCharacters = [];
    const seenCharCd = new Set();
    const seenCharPos = new Set();
    for (const c of Array.isArray(options.characters) ? options.characters : []) {
      let cd = String(c?.characterCd || '').trim();
      let fromLookup = false;
      if (!cd && c?.characterId && CharacterUtils && typeof CharacterUtils.getUserCharacterByCharacterId === 'function') {
        const uc = CharacterUtils.getUserCharacterByCharacterId(Number(c.characterId));
        if (uc && typeof uc.getCharacterCd === 'function') {
          cd = String(uc.getCharacterCd() || '').trim();
          if (cd) fromLookup = true;
        }
      }
      const isOwned = ownedCharCds
        ? ownedCharCds.has(cd)
        : (fromLookup || Boolean(CharacterUtils && typeof CharacterUtils.getCharacter === 'function' && CharacterUtils.getCharacter(cd)));
      if (!cd || !isOwned) {
        throw new Error('智能配队包含未持有或无效的魂友，已中止写入');
      }
      const pos = Number(c?.position);
      if (!Number.isSafeInteger(pos) || pos < 1 || pos > maxCharSlots || seenCharPos.has(pos) || seenCharCd.has(cd)) {
        throw new Error('智能配队魂友站位非法或重复，已中止写入');
      }
      seenCharCd.add(cd);
      seenCharPos.add(pos);
      deckCharacters.push({ characterCd: cd, position: pos });
    }

    if (deckCharacters.length === 0 || !deckCharacters.some((c) => c.position === 1)) {
      throw new Error('智能配队方案必须包含 1 号位上阵魂友，已取消写入');
    }

    const deckSummons = [];
    const seenSumCd = new Set();
    const seenSumPos = new Set();
    for (const s of Array.isArray(options.summons) ? options.summons : []) {
      let cd = String(s?.summonCd || '').trim();
      let fromLookup = false;
      if (!cd && s?.summonId && SummonUtils && typeof SummonUtils.getUserSummonBySummonId === 'function') {
        const us = SummonUtils.getUserSummonBySummonId(Number(s.summonId));
        if (us && typeof us.getSummonCd === 'function') {
          cd = String(us.getSummonCd() || '').trim();
          if (cd) fromLookup = true;
        }
      }
      const isOwned = ownedSummonCds
        ? ownedSummonCds.has(cd)
        : (fromLookup || Boolean(SummonUtils && typeof SummonUtils.getSummon === 'function' && SummonUtils.getSummon(cd)));
      if (!cd || !isOwned) {
        throw new Error('智能配队包含未持有或无效的神器，已中止写入');
      }
      const pos = Number(s?.position);
      if (!Number.isSafeInteger(pos) || pos < 1 || pos > maxSummonSlots || seenSumPos.has(pos) || seenSumCd.has(cd)) {
        throw new Error('智能配队神器站位非法或重复，已中止写入');
      }
      seenSumCd.add(cd);
      seenSumPos.add(pos);
      deckSummons.push({ summonCd: cd, position: pos });
    }

    const deckEquipments = [];
    const seenEqCd = new Set();
    const seenCharEqSlot = new Set();
    for (const e of Array.isArray(options.equipments) ? options.equipments : []) {
      const charCd = String(e?.characterCd || '').trim();
      const eqCd = String(e?.equipmentCd || '').trim();
      const pos = Number(e?.position);
      if (!charCd || !eqCd || !seenCharCd.has(charCd)) {
        throw new Error('智能配队包含无效或未上阵角色的武器配置，已中止写入');
      }
      if (!ownedEqCds || !ownedEqCds.has(eqCd)) {
        throw new Error('智能配队包含未持有的武器，已中止写入');
      }
      if (!Number.isSafeInteger(pos) || pos < 1 || pos > maxEquipSlots || seenEqCd.has(eqCd) || seenCharEqSlot.has(`${charCd}:${pos}`)) {
        throw new Error('智能配队武器槽位非法或重复，已中止写入');
      }
      seenEqCd.add(eqCd);
      seenCharEqSlot.add(`${charCd}:${pos}`);
      deckEquipments.push({ characterCd: charCd, equipmentCd: eqCd, position: pos });
    }

    checkWriteContext(options);
    verifyExpectedAccountFingerprint(options.expectedAccountFingerprint, '应用智能配队方案', Boolean(options.requireFingerprint));
    const reply = await withTimeout(
      writeCb(deckService.setUnits, deckService, deckId, deckCharacters, deckSummons, deckEquipments),
      20000,
      '应用智能配队方案'
    );
    if (!isServiceReplyOk(reply) || (reply && reply.errStatus != null && Number(reply.errStatus) !== 0)) {
      throw new Error('写入智能配队方案返回异常，请在游戏内核对编队状态');
    }

    refreshGlobalHeader();
    const updated = DeckUtils.getDeck(deckId);
    const summaryObj = summarizeDeckModel(updated, core.basic.getMainDeckId());

    // 写入后逐槽回读核对（魂友 CD / 神器 CD / 武器 CD），核实失败明确提示，绝不静默误报
    let verified = false;
    let verifyIssues = [];
    try {
      const liveChars = (updated && updated.getCharacters ? updated.getCharacters() : []).filter(Boolean);
      const liveSummons = (updated && updated.getSummons ? updated.getSummons() : []).filter(Boolean);
      const charOk = liveChars.length === deckCharacters.length && deckCharacters.every((row) =>
        liveChars.some((u) => Number(safeCall(u, 'getPosition', 0)) === row.position && String(safeCall(u && u.userData, 'getCharacterCd', '')) === row.characterCd)
      );
      const summonOk = liveSummons.length === deckSummons.length && deckSummons.every((row) =>
        liveSummons.some((u) => Number(safeCall(u, 'getPosition', 0)) === row.position && String(safeCall(u && u.userData, 'getSummonCd', '')) === row.summonCd)
      );
      let equipOk = true;
      if (updated && typeof updated.getEquipments === 'function') {
        const expectedByChar = new Map();
        for (const row of deckCharacters) expectedByChar.set(row.characterCd, []);
        for (const row of deckEquipments) expectedByChar.get(row.characterCd)?.push(row);
        for (const [charCd, expectedRows] of expectedByChar.entries()) {
          const curEqs = (updated.getEquipments(charCd) || []).filter(Boolean);
          if (curEqs.length !== expectedRows.length) {
            equipOk = false;
            break;
          }
          for (const row of expectedRows) {
            const hit = curEqs.some((eq) =>
              Number(safeCall(eq, 'getPosition', 0)) === row.position &&
              String(safeCall(eq && eq.userData, 'getEquipmentCd', '')) === row.equipmentCd
            );
            if (!hit) { equipOk = false; break; }
          }
          if (!equipOk) break;
        }
      } else if (deckEquipments.length > 0) {
        equipOk = false;
      }
      if (!charOk) verifyIssues.push('魂友站位与预期不一致');
      if (!summonOk) verifyIssues.push('神器站位与预期不一致');
      if (!equipOk) verifyIssues.push('部分武器槽与预期不一致');
      verified = charOk && summonOk && equipOk;
    } catch {
      verifyIssues.push('回读校验时未能读取最新编队对象');
    }

    return {
      status: verified ? 'done' : 'unconfirmed',
      verified,
      verifyIssues,
      deck: summaryObj,
      summary: verified
        ? `已写入并回读核对通过：「${summaryObj ? summaryObj.name : deckId}」（魂友 ${deckCharacters.length}、神器 ${deckSummons.length}、武器 ${deckEquipments.length}，总战力 ${summaryObj ? summaryObj.totalStatus.toLocaleString() : '--'}）`
        : `写入完成但回读发现差异（${verifyIssues.join('；')}），请在游戏内核对编队或用快照恢复`,
    };
  }

  // ==================== 10. RUNTIME COCOS I18N LOCALIZATION HOOK ====================
  const CN_FONT_FAMILY = 'PingFang SC, Microsoft YaHei, Hiragino Sans GB, Noto Sans CJK SC, sans-serif';
  const MAX_SINGLE_TRANSLATE_LEN = 2400;
  const MAX_TRANSLATE_RETRIES = 3;
  const i18nState = window.__CS_I18N_STATE__ || {
    hooked: false,
    enabled: false,
    autoTranslate: true,
    exactDict: {},
    regexRules: [],
    cache: {},
    translatedOutputs: new Set(),
    pendingQueue: [],
    pendingSet: new Set(),
    retryAfter: new Map(),
    failCount: new Map(),
    origLabelDesc: null,
    origRichDesc: null,
  };
  if (!i18nState.translatedOutputs) {
    i18nState.translatedOutputs = new Set();
  }
  if (!i18nState.retryAfter) {
    i18nState.retryAfter = new Map();
  }
  if (!i18nState.failCount) {
    i18nState.failCount = new Map();
  }
  window.__CS_I18N_STATE__ = i18nState;

  function hasJapaneseKana(str) {
    return /[\u3040-\u309F\u30A0-\u30FF]/.test(str);
  }

  function hasCjkChar(str) {
    return /[\u4E00-\u9FFF\u3040-\u30FF]/.test(str);
  }

  function hasEnoughCjk(str) {
    const m = str.match(/[\u4E00-\u9FFF]/g);
    return Boolean(m && m.length >= 2);
  }

  function containsAccountPrivateText(text) {
    if (!text) return false;
    const s = String(text);
    // Block emails, JWT/bearer tokens, or URL query auth params
    if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(s)) return true;
    if (/(?:bearer\s+[A-Za-z0-9._-]+|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|(?:token|session|auth|password|secret)\s*[=:])/i.test(s)) return true;
    try {
      const core = getCore();
      const basic = core && core.basic;
      if (basic) {
        const secrets = [
          safeCall(basic, 'getName', ''),
          safeCall(basic, 'getUserCd', ''),
          safeCall(basic, 'getDisplayId', ''),
          safeCall(basic, 'getUserId', ''),
          safeCall(basic, 'getGuildName', ''),
        ];
        for (const raw of secrets) {
          const v = String(raw || '').trim();
          if (v.length >= 2 && s.indexOf(v) !== -1) return true;
        }
      }
    } catch {}
    return false;
  }

  function shouldQueueForTranslation(str) {
    if (!i18nState.autoTranslate) return false;
    const trimmed = str.trim();
    if (trimmed.length < 2 || trimmed.length > MAX_SINGLE_TRANSLATE_LEN) return false;
    // Never send Cocos RichText / HTML markup tags to external translation APIs (prevents tag corruption like <img src="visible_all">)
    if (/<\/?[a-zA-Z][^>]*>/.test(trimmed)) return false;
    // Privacy guard: never send account names, user IDs, guild names, emails, or tokens to external translation APIs
    if (containsAccountPrivateText(trimmed)) return false;
    // Allow Japanese kana OR 2+ CJK kanji (so pure-kanji JP buttons/terms like 出撃確認/獲得報酬 also get translated!)
    if (!hasJapaneseKana(trimmed) && !hasEnoughCjk(trimmed)) return false;
    if (/^[0-9.,:/%\-+\s]+$/.test(trimmed)) return false;
    if (i18nState.exactDict[trimmed] || i18nState.cache[trimmed]) return false;
    // Never re-queue text that is already a translated Chinese output
    if (i18nState.translatedOutputs.has(trimmed)) return false;
    if (i18nState.pendingSet.has(trimmed)) return false;
    if ((i18nState.failCount.get(trimmed) || 0) >= MAX_TRANSLATE_RETRIES) return false;
    const retryAt = i18nState.retryAfter.get(trimmed);
    if (retryAt && Date.now() < retryAt) return false;
    return true;
  }

  function translatePlainText(raw) {
    if (typeof raw !== 'string' || !raw) return raw;
    // If a string contains Cocos RichText markup tags (e.g. <img src="visible_all">全員), always preserve tags via translateRichText
    if (raw.indexOf('<') !== -1 && /<\/?[a-zA-Z][^>]*>/.test(raw)) {
      return translateRichText(raw);
    }
    const trimmed = raw.trim();
    if (!trimmed) return raw;

    const lead = raw.slice(0, raw.indexOf(trimmed));
    const trail = raw.slice(raw.indexOf(trimmed) + trimmed.length);

    if (i18nState.exactDict[trimmed]) {
      const zh = i18nState.exactDict[trimmed];
      i18nState.translatedOutputs.add(zh);
      return lead + zh + trail;
    }
    if (i18nState.cache[trimmed]) {
      const zh = i18nState.cache[trimmed];
      i18nState.translatedOutputs.add(zh);
      return lead + zh + trail;
    }

    for (const rule of i18nState.regexRules) {
      if (rule.re.test(trimmed)) {
        const replaced = trimmed.replace(rule.re, rule.rep);
        if (replaced !== trimmed) {
          i18nState.translatedOutputs.add(replaced);
          return lead + replaced + trail;
        }
      }
    }

    // Fallback for ultra-long announcements (> MAX_SINGLE_TRANSLATE_LEN): split by blank lines or newlines so each paragraph translates cleanly
    if (trimmed.length > MAX_SINGLE_TRANSLATE_LEN && trimmed.indexOf('\n') !== -1) {
      const sep = trimmed.indexOf('\n\n') !== -1 ? '\n\n' : '\n';
      const segs = trimmed.split(sep);
      if (segs.length > 1) {
        let anyChanged = false;
        const outSegs = segs.map((seg) => {
          const tr = translatePlainText(seg);
          if (tr !== seg) anyChanged = true;
          return tr;
        });
        if (anyChanged) {
          const joined = outSegs.join(sep);
          i18nState.translatedOutputs.add(joined);
          return lead + joined + trail;
        }
        return raw;
      }
    }

    if (shouldQueueForTranslation(trimmed)) {
      i18nState.pendingSet.add(trimmed);
      if (i18nState.pendingQueue.length < 600) {
        i18nState.pendingQueue.push(trimmed);
      }
    }
    return raw;
  }

  function translateRichText(raw) {
    if (typeof raw !== 'string' || !raw) return raw;
    if (raw.indexOf('<') === -1) return translatePlainText(raw);
    const parts = raw.split(/(<[^>]+>)/g);
    let changed = false;
    const out = parts.map((seg) => {
      if (!seg || seg.startsWith('<')) return seg;
      const tr = translatePlainText(seg);
      if (tr !== seg) changed = true;
      return tr;
    });
    return changed ? out.join('') : raw;
  }

  function applyCnFontIfNeeded(comp, translatedStr) {
    const cc = window.cc;
    if (!cc || !comp || !translatedStr || !hasCjkChar(translatedStr)) return;
    try {
      // Never override BitmapFont (used for damage numbers / numeric counters)
      if (comp.font && cc.BitmapFont && comp.font instanceof cc.BitmapFont) return;
      if (!comp._csFontPatched) {
        comp._csOrigFont = comp.font;
        comp._csOrigFontFamily = comp.fontFamily;
        comp._csOrigUseSysFont = comp.useSystemFont;
        comp._csOrigEnableBold = comp.enableBold;
        comp._csFontPatched = true;
      }
      if (!comp.useSystemFont) {
        comp.useSystemFont = true;
        comp.font = null;
      }
      if (comp.fontFamily !== CN_FONT_FAMILY) {
        comp.fontFamily = CN_FONT_FAMILY;
      }
      // Match the original bold Japanese game UI weight instead of hairline-thin system sans-serif
      if (typeof comp.enableBold === 'boolean' && !comp.enableBold) {
        comp.enableBold = true;
      }
    } catch {}
  }

  function restoreOrigFontIfPatched(comp) {
    if (!comp || !comp._csFontPatched) return;
    try {
      comp.useSystemFont = Boolean(comp._csOrigUseSysFont);
      comp.font = comp._csOrigFont || null;
      if (comp._csOrigFontFamily !== undefined) {
        comp.fontFamily = comp._csOrigFontFamily;
      }
      if (comp._csOrigEnableBold !== undefined && typeof comp.enableBold === 'boolean') {
        comp.enableBold = Boolean(comp._csOrigEnableBold);
      }
      comp._csFontPatched = false;
    } catch {}
  }

  function installI18nHooks() {
    const cc = window.cc;
    if (!cc || i18nState.hooked) return i18nState.hooked;

    const patchProto = (proto, isRich, descKey) => {
      if (!proto) return;
      const desc = Object.getOwnPropertyDescriptor(proto, 'string');
      if (!desc || typeof desc.set !== 'function' || typeof desc.get !== 'function') return;
      i18nState[descKey] = desc;
      Object.defineProperty(proto, 'string', {
        configurable: true,
        enumerable: desc.enumerable,
        get: function () {
          return desc.get.call(this);
        },
        set: function (val) {
          if (this._csI18nInternal) {
            return desc.set.call(this, val);
          }
          const strVal = val === null || val === undefined ? '' : String(val);
          this._csOrigStr = strVal;
          if (!i18nState.enabled) {
            restoreOrigFontIfPatched(this);
            return desc.set.call(this, strVal);
          }
          const translated = isRich ? translateRichText(strVal) : translatePlainText(strVal);
          if (translated !== strVal) {
            applyCnFontIfNeeded(this, translated);
          }
          return desc.set.call(this, translated);
        },
      });

      // Also hook onEnable so newly instantiated Prefabs / Popups / Scenes (whose _string is deserialized without calling setter) get translated immediately!
      const origOnEnable = proto.onEnable;
      proto.onEnable = function (...args) {
        const res = typeof origOnEnable === 'function' ? origOnEnable.apply(this, args) : undefined;
        try {
          if (i18nState.enabled) {
            const cur = desc.get.call(this);
            if (typeof cur === 'string' && cur) {
              if (this._csOrigStr === undefined) {
                this._csOrigStr = cur;
              }
              const orig = this._csOrigStr;
              const next = isRich ? translateRichText(orig) : translatePlainText(orig);
              if (next !== orig) {
                applyCnFontIfNeeded(this, next);
              }
              if (cur !== next) {
                this._csI18nInternal = true;
                try {
                  desc.set.call(this, next);
                } finally {
                  this._csI18nInternal = false;
                }
              }
            }
          }
        } catch {}
        return res;
      };
    };

    if (cc.Label && cc.Label.prototype) {
      patchProto(cc.Label.prototype, false, 'origLabelDesc');
    }
    if (cc.RichText && cc.RichText.prototype) {
      patchProto(cc.RichText.prototype, true, 'origRichDesc');
    }

    // Hook ADV Story dialogue & speaker nameplates (AdvSubRootBase) for real-time story localization + pre-translation!
    try {
      const AdvSubRootBase = req('AdvSubRootBase');
      const advProto = AdvSubRootBase && AdvSubRootBase.prototype;
      if (advProto && !advProto._csAdvI18nHooked) {
        advProto._csAdvI18nHooked = true;

        const prequeueStoryCommands = (rootInst) => {
          if (!i18nState.enabled || !i18nState.autoTranslate || !rootInst || rootInst._csPrequeuedAdv) return;
          rootInst._csPrequeuedAdv = true;
          try {
            const cmds = rootInst._commands || rootInst._commandList || [];
            if (!Array.isArray(cmds) || cmds.length === 0) return;
            let queued = 0;
            for (const cmd of cmds) {
              if (!cmd || !Array.isArray(cmd._arguments)) continue;
              for (const arg of cmd._arguments) {
                if (typeof arg === 'string' && arg.length >= 2 && arg.length <= MAX_SINGLE_TRANSLATE_LEN) {
                  const cleaned = arg.replace(/<[^>]+>/g, '').trim();
                  if (cleaned && shouldQueueForTranslation(cleaned)) {
                    i18nState.pendingSet.add(cleaned);
                    if (i18nState.pendingQueue.length < 600) {
                      i18nState.pendingQueue.push(cleaned);
                      queued++;
                    }
                  }
                }
              }
              if (queued >= 60) break;
            }
          } catch {}
        };

        if (typeof advProto.setName === 'function') {
          const origSetName = advProto.setName;
          advProto.setName = function (name, ...rest) {
            let finalName = name;
            try {
              if (i18nState.enabled && typeof name === 'string' && name.trim()) {
                const core = getCore();
                const playerName = core.basic && core.basic.getUserName ? core.basic.getUserName() : '';
                if (playerName && name.trim() === playerName) {
                  finalName = '导师';
                } else {
                  finalName = translatePlainText(name);
                }
              }
            } catch {}
            return origSetName.call(this, finalName, ...rest);
          };
        }

        if (typeof advProto.setMessage === 'function') {
          const origSetMessage = advProto.setMessage;
          advProto.setMessage = function (voice, msg, dispLen, ...rest) {
            prequeueStoryCommands(this);
            let finalMsg = msg;
            try {
              if (i18nState.enabled && typeof msg === 'string' && msg.trim()) {
                // Mask player's own name before queuing/translating so account nickname is never sent to external translators
                const coreNow = getCore();
                const playerName = coreNow && coreNow.basic ? String(safeCall(coreNow.basic, 'getName', '') || '').trim() : '';
                if (playerName && playerName.length >= 2 && msg.indexOf(playerName) !== -1) {
                  const placeholder = '__CS_PLAYER__';
                  const masked = msg.split(playerName).join(placeholder);
                  const translated = masked.indexOf('<') !== -1 ? translateRichText(masked) : translatePlainText(masked);
                  finalMsg = translated.split(placeholder).join(playerName);
                } else {
                  finalMsg = msg.indexOf('<') !== -1 ? translateRichText(msg) : translatePlainText(msg);
                }
              }
            } catch {}
            return origSetMessage.call(this, voice, finalMsg, dispLen, ...rest);
          };
        }
      }
    } catch {}

    i18nState.hooked = Boolean(i18nState.origLabelDesc || i18nState.origRichDesc);
    return i18nState.hooked;
  }

  function refreshAllSceneTexts(onlyMatchingMap = null) {
    const cc = window.cc;
    if (!cc || !cc.director) return 0;
    const scene = cc.director.getScene();
    if (!scene) return 0;
    let updated = 0;

    const visit = (node) => {
      if (!node || !node.isValid) return;
      const comps = node._components || [];
      for (const comp of comps) {
        if (!comp) continue;
        const isLabel = cc.Label && comp instanceof cc.Label;
        const isRich = !isLabel && cc.RichText && comp instanceof cc.RichText;
        if (!isLabel && !isRich) continue;

        const desc = isRich ? i18nState.origRichDesc : i18nState.origLabelDesc;
        if (!desc) continue;

        const current = desc.get.call(comp);
        if (comp._csOrigStr === undefined) {
          comp._csOrigStr = typeof current === 'string' ? current : '';
        }
        const orig = comp._csOrigStr;

        if (!i18nState.enabled) {
          restoreOrigFontIfPatched(comp);
          if (current !== orig) {
            comp._csI18nInternal = true;
            try {
              desc.set.call(comp, orig);
              updated++;
            } finally {
              comp._csI18nInternal = false;
            }
          }
          continue;
        }

        if (onlyMatchingMap) {
          // Fast-path: only touch components whose original text matches one of the newly translated keys
          const trimmed = orig.trim();
          let hit = Boolean(onlyMatchingMap[trimmed]);
          if (!hit && ((isRich && orig.indexOf('<') !== -1) || trimmed.length > MAX_SINGLE_TRANSLATE_LEN)) {
            hit = Object.keys(onlyMatchingMap).some((k) => orig.indexOf(k) !== -1);
          }
          if (!hit) continue;
        }

        const next = isRich ? translateRichText(orig) : translatePlainText(orig);
        if (next !== orig) {
          applyCnFontIfNeeded(comp, next);
        }
        if (current !== next) {
          comp._csI18nInternal = true;
          try {
            desc.set.call(comp, next);
            updated++;
          } finally {
            comp._csI18nInternal = false;
          }
        }
      }
      const children = node.children || [];
      for (const ch of children) visit(ch);
    };

    visit(scene);
    return updated;
  }

  function configureI18n(payload = {}) {
    installI18nHooks();
    if (typeof payload.enabled === 'boolean') {
      i18nState.enabled = payload.enabled;
    }
    if (typeof payload.autoTranslate === 'boolean') {
      i18nState.autoTranslate = payload.autoTranslate;
    }
    if (payload.exactDict && typeof payload.exactDict === 'object') {
      i18nState.exactDict = payload.exactDict;
    }
    if (Array.isArray(payload.regexRules)) {
      i18nState.regexRules = payload.regexRules
        .map(([src, flags, rep]) => {
          try {
            return { re: new RegExp(src, flags || ''), rep };
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    }
    if (payload.cache && typeof payload.cache === 'object') {
      Object.assign(i18nState.cache, payload.cache);
    }
    if (payload.resetPending) {
      i18nState.pendingQueue = [];
      i18nState.pendingSet.clear();
      i18nState.retryAfter.clear();
      i18nState.failCount.clear();
    }
    const updated = refreshAllSceneTexts();
    return {
      hooked: i18nState.hooked,
      enabled: i18nState.enabled,
      updated,
      pendingCount: i18nState.pendingQueue.length,
    };
  }

  function drainPendingTranslations(maxCount = 35) {
    if (!i18nState.enabled) return [];
    // Incrementally sweep current scene so any dynamically mounted / already-active UI nodes are never missed
    refreshAllSceneTexts();
    if (!i18nState.autoTranslate || i18nState.pendingQueue.length === 0) {
      return [];
    }
    const n = Math.max(1, Math.min(50, Number(maxCount) || 35));
    return i18nState.pendingQueue.splice(0, n);
  }

  function applyTranslations(entries = {}) {
    if (!entries || typeof entries !== 'object') return 0;
    const keys = Object.keys(entries);
    if (keys.length === 0) return 0;
    for (const k of keys) {
      if (typeof entries[k] === 'string' && entries[k].trim()) {
        const zh = entries[k].trim();
        i18nState.cache[k] = zh;
        i18nState.translatedOutputs.add(zh);
        i18nState.retryAfter.delete(k);
        i18nState.failCount.delete(k);
      }
    }
    if (!i18nState.enabled) return 0;
    return refreshAllSceneTexts(entries);
  }

  function releaseFailedTranslations(keys = [], cooldownMs = 20000) {
    if (!Array.isArray(keys) || keys.length === 0) return 0;
    const until = Date.now() + Math.max(5000, Number(cooldownMs) || 20000);
    let released = 0;
    for (const k of keys) {
      if (typeof k !== 'string' || !k) continue;
      if (i18nState.cache[k] || i18nState.exactDict[k]) continue;
      i18nState.pendingSet.delete(k);
      const count = (i18nState.failCount.get(k) || 0) + 1;
      i18nState.failCount.set(k, count);
      i18nState.retryAfter.set(k, until);
      released++;
    }
    return released;
  }

  function sleepJitter(baseMs, humanized = true, minHumanMs = 700, maxHumanMs = 1600) {
    if (!humanized) return sleep(baseMs);
    const r = (Math.random() + Math.random()) / 2;
    const ms = Math.round(minHumanMs + r * (maxHumanMs - minHumanMs));
    return sleep(ms);
  }

  // ==================== 11. DAILY QOL: FREE GACHA, BATTLE PASS, EVENT BOX GACHA ====================
  async function runFreeGacha(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止免费抽卡' };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止免费抽卡' };
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const gachaService = Singleton[SingletonConst.SERVICE_GACHA];
    if (!gachaService) return { status: 'skipped', summary: '卡池服务未就绪' };
    const hasGemTypes = GameConst?.ITEM_TYPE?.PAID_GEM != null || GameConst?.ITEM_TYPE?.FREE_GEM != null;
    if (hasGemTypes && (!ItemUtils || typeof ItemUtils.getItemCountByTypeAndId !== 'function')) {
      return { status: 'unconfirmed', summary: '物品余额服务未就绪，已安全中止免费抽卡' };
    }

    const fetchGachaList = async () => {
      const listRes = await withTimeout(callCb(gachaService.getList, gachaService), 15000, '获取卡池列表');
      if (!isServiceReplyOk(listRes) || listRes.errStatus) {
        throw new Error('获取卡池列表回执异常');
      }
      return (listRes && listRes.gachaList) || [];
    };

    let gachaList = await fetchGachaList();
    if (gachaList.length === 0) {
      return { status: 'skipped', summary: '当前没有开放的卡池' };
    }

    const parseStrictZeroableInt = (v) => {
      if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? v : NaN;
      if (typeof v === 'string') {
        const t = v.trim();
        if (!t || !/^\d+$/.test(t)) return NaN;
        const n = Number(t);
        return Number.isSafeInteger(n) ? n : NaN;
      }
      return NaN;
    };

    let totalPools = 0;
    let totalDraws = 0;
    const details = [];
    const pulledKeys = new Set();

    for (let round = 0; round < 40; round++) {
      let pulledInPass = false;
      for (const g of gachaList) {
        if (stopRequested) {
          refreshGlobalHeader();
          return {
            status: 'stopped',
            summary: totalPools > 0 ? `已按请求停止，本次已免费抽取 ${totalPools} 个卡池` : '已按请求停止免费抽卡',
            details: details.slice(0, 6).join('、'),
          };
        }
        if (!g || typeof g.getButtons !== 'function') continue;
        if (typeof g.isSelectPick === 'function' && g.isSelectPick()) continue;
        const gachaId = g.getGachaId();
        const gachaName = (g.getGachaName && g.getGachaName()) || `卡池 #${gachaId}`;
        const buttons = g.getButtons() || [];

        for (const btn of buttons) {
          if (stopRequested) {
            refreshGlobalHeader();
            return {
              status: 'stopped',
              summary: totalPools > 0 ? `已按请求停止，本次已免费抽取 ${totalPools} 个卡池` : '已按请求停止免费抽卡',
              details: details.slice(0, 6).join('、'),
            };
          }
          if (!btn) continue;
          // STRICT GEM & PAYMENT SAFETY CHECK: require explicit verifiable numeric 0 costCount and 0 skuId!
          if (typeof btn.getCostCount !== 'function' || typeof btn.getSkuId !== 'function') continue;
          const costCount = parseStrictZeroableInt(btn.getCostCount());
          const skuId = parseStrictZeroableInt(btn.getSkuId());
          if (!Number.isFinite(costCount) || !Number.isFinite(skuId) || costCount !== 0 || skuId !== 0) continue;
          if (typeof btn.getPrice === 'function') {
            const price = parseStrictZeroableInt(btn.getPrice());
            if (!Number.isFinite(price) || price !== 0) continue;
          }
          if (typeof btn.isAvailable === 'function' && !btn.isAvailable()) continue;
          if (typeof btn.isPlayable === 'function' && !btn.isPlayable()) continue;
          if (typeof btn.getIsPlayed === 'function' && btn.getIsPlayed()) continue;
          if (typeof btn.getRemainCount === 'function') {
            const rem = parseStrictZeroableInt(btn.getRemainCount());
            if (!Number.isFinite(rem) || rem <= 0) continue;
          }
          if (typeof btn.getCostItemType === 'function') {
            const cType = parseStrictZeroableInt(btn.getCostItemType());
            const PAID_GEM = GameConst?.ITEM_TYPE?.PAID_GEM;
            const BALANCE_GEM = GameConst?.ITEM_TYPE?.BALANCE_GEM;
            if (!Number.isFinite(cType)) continue;
            if ((PAID_GEM != null && cType === PAID_GEM) || (BALANCE_GEM != null && cType === BALANCE_GEM)) continue;
          }

          const buttonId = btn.getButtonId();
          const btnKey = `${gachaId}:${buttonId}`;
          if (pulledKeys.has(btnKey)) continue;

          checkWriteContext(options);
          const drawCount = Number(btn.getDrawCount ? btn.getDrawCount() : 1) || 1;
          const canCheckPaid = Boolean(
            ItemUtils && typeof ItemUtils.getItemCountByTypeAndId === 'function' &&
            GameConst?.ITEM_TYPE?.PAID_GEM != null && GameConst?.ITEM_ID?.PAID_GEM != null
          );
          const canCheckFree = Boolean(
            ItemUtils && typeof ItemUtils.getItemCountByTypeAndId === 'function' &&
            GameConst?.ITEM_TYPE?.FREE_GEM != null && GameConst?.ITEM_ID?.FREE_GEM != null
          );
          const paidBefore = canCheckPaid
            ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0)
            : 0;
          const freeBefore = canCheckFree
            ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0)
            : 0;

          try {
            const playRes = await withTimeout(
              writeCb(gachaService.play, gachaService, gachaId, buttonId, 1, 0, paidBefore),
              20000,
              `免费抽取「${gachaName}」`
            );
            // Safety audit: verify gems never decreased
            const paidAfter = canCheckPaid
              ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0)
              : 0;
            const freeAfter = canCheckFree
              ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0)
              : 0;
            if ((canCheckPaid && paidAfter < paidBefore) || (canCheckFree && freeAfter < freeBefore)) {
              throw new Error('安全熔断：检测到神绊石变动，已立即停止后续卡池抽取');
            }
            if (isServiceReplyOk(playRes) && !playRes.errStatus) {
              pulledKeys.add(btnKey);
              totalPools++;
              totalDraws += drawCount;
              details.push(`${gachaName}(${drawCount}连)`);
              pulledInPass = true;
              await sleepJitter(320, options.humanizedDelay !== false, 700, 1500);
              gachaList = await fetchGachaList();
              break;
            }
            pulledKeys.add(btnKey);
          } catch (err) {
            const msg = String(err && err.message ? err.message : err);
            if (/超时|timeout/i.test(msg)) {
              throw new Error(`免费抽取「${gachaName}」响应超时，在途结果未知，已停止后续抽卡以防重复提交`);
            }
            if (
              stopRequested ||
              operation?.rejected ||
              detectFatalTitlePopup(getCore()) ||
              connectionIssue(getCore()) ||
              /安全熔断|已停止|已按请求停止|尚未确认|已阻止|身份|账号|场景|战斗|仍在加载|无法核实|维护|数据不一致|认证|登录|标题|网络|连接/i.test(msg)
            ) {
              throw err;
            }
            // Ignore benign already-drawn / expired free buttons and continue scanning others
            pulledKeys.add(btnKey);
          }
        }
        if (pulledInPass) break;
      }
      if (!pulledInPass) break;
    }

    refreshGlobalHeader();
    if (totalPools === 0) {
      return { status: 'skipped', summary: '今日没有可抽的 0 消耗免费卡池' };
    }
    return {
      status: 'done',
      summary: `已免费抽取 ${totalPools} 个卡池（共 ${totalDraws} 抽，0 神绊石消耗）`,
      details: details.slice(0, 6).join('、'),
    };
  }

  async function runBattlePass(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '通行证领取已停止' };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '通行证领取已停止' };
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, GameConst, dao, UserUtils } = core;
    const bpService = Singleton[SingletonConst.SERVICE_BATTLE_PASS];
    if (!bpService) return { status: 'skipped', summary: '通行证服务未就绪' };

    if (typeof bpService.getUserData === 'function') {
      try {
        const syncRes = await withTimeout(callCb(bpService.getUserData, bpService), 12000, '同步通行证状态');
        if (!isServiceReplyOk(syncRes) || syncRes.errStatus) {
          return { status: 'unconfirmed', summary: '通行证状态同步回执异常，已停止领取' };
        }
      } catch (e) {
        return { status: 'unconfirmed', summary: `通行证状态同步失败：${e && e.message ? e.message : '未知错误'}` };
      }
    }
    if (stopRequested) return { status: 'stopped', summary: '通行证领取已停止' };

    const passes = (getCore().dao && getCore().dao.UserBattlePasses) || dao?.UserBattlePasses || [];
    if (passes.length === 0) {
      return { status: 'skipped', summary: '当前没有进行中的通行证' };
    }

    const apMax = Number((GameConst && GameConst.MAX_AP) || 999);
    let claimedPasses = 0;
    let totalItems = 0;
    let totalGems = 0;
    const held = [];
    const failed = [];

    for (const bp of passes) {
      if (stopRequested) {
        refreshGlobalHeader();
        return {
          status: 'stopped',
          summary: claimedPasses > 0
            ? `已停止（停止前已领取 ${claimedPasses} 个通行证共 ${totalItems} 项奖励）`
            : '通行证领取已停止',
        };
      }
      if (!bp || typeof bp.getPassId !== 'function') continue;
      const passId = bp.getPassId();
      const lv = Number(bp.getLevel ? bp.getLevel() : 0);
      const recv = Number(bp.getReceivedLevel ? bp.getReceivedLevel() : 0);
      const hasSpecial = Boolean(bp.isPurchasedSpecial?.() || bp.isSpecial?.());
      const hasPremium = Boolean(bp.isPurchasedPremium?.() || bp.isPremium?.());
      const specRecv = hasSpecial && typeof bp.getSpecialReceivedLevel === 'function' ? Number(bp.getSpecialReceivedLevel()) : lv;
      const premRecv = hasPremium && typeof bp.getPremiumReceivedLevel === 'function' ? Number(bp.getPremiumReceivedLevel()) : lv;
      const nativeReceivable = typeof bp.isReceivable === 'function' ? Boolean(bp.isReceivable()) : null;
      const hasReward = nativeReceivable !== null
        ? nativeReceivable
        : (lv > 0 && (lv > recv || (hasSpecial && lv > specRecv) || (hasPremium && lv > premRecv)));
      if (!hasReward) continue;

      const liveCore = getCore();
      const curAp = safeCall(liveCore.UserUtils && liveCore.UserUtils.getUserBasicData && liveCore.UserUtils.getUserBasicData(), 'getCurrentStamina', null);
      const bagStatus = getWeaponBagStatus(liveCore);
      // Safety precheck: if AP is unknown/full (without allowApOverflow) or weapon bag is unknown/full, hold claim
      if (!options.allowApOverflow && (curAp === null || curAp >= apMax)) {
        held.push(curAp === null ? `通行证#${passId}（当前体力未知）` : `通行证#${passId}（当前体力 ${curAp}/${apMax} 已满）`);
        continue;
      }
      if (!bagStatus.known || bagStatus.full) {
        held.push(!bagStatus.known ? `通行证#${passId}（武器背包容量未知）` : `通行证#${passId}（武器背包已满 ${bagStatus.owned}/${bagStatus.max}）`);
        continue;
      }

      checkWriteContext(options);
      try {
        const res = await withTimeout(writeCb(bpService.receive, bpService, passId), 15000, '领取通行证奖励');
        if (!isServiceReplyOk(res) || res.errStatus) {
          failed.push(`通行证#${passId} 回执异常`);
          break;
        }
        const rewards = res && Array.isArray(res.receiveRewards) ? res.receiveRewards : [];
        if (rewards.length > 0) {
          claimedPasses++;
          for (const r of rewards) {
            totalItems++;
            const iType = typeof r.getItemType === 'function' ? r.getItemType() : r.itemType;
            const cnt = typeof r.getCount === 'function' ? r.getCount() : (r.count || 0);
            if (iType === GameConst.ITEM_TYPE.FREE_GEM) totalGems += cnt;
          }
        } else {
          // Verify whether received levels actually advanced
          const latest = ((getCore().dao && getCore().dao.UserBattlePasses) || []).find((x) => x && typeof x.getPassId === 'function' && x.getPassId() === passId);
          const afterRecv = latest && latest.getReceivedLevel ? Number(latest.getReceivedLevel()) : recv;
          const afterSpec = latest && hasSpecial && typeof latest.getSpecialReceivedLevel === 'function' ? Number(latest.getSpecialReceivedLevel()) : specRecv;
          const afterPrem = latest && hasPremium && typeof latest.getPremiumReceivedLevel === 'function' ? Number(latest.getPremiumReceivedLevel()) : premRecv;
          if (afterRecv <= recv && afterSpec <= specRecv && afterPrem <= premRecv) {
            failed.push(`通行证#${passId} 未返回奖励且等级未更新`);
            break;
          }
          claimedPasses++;
        }
      } catch (e) {
        if (stopRequested) {
          refreshGlobalHeader();
          return {
            status: 'stopped',
            summary: claimedPasses > 0
              ? `已停止（停止前已领取 ${claimedPasses} 个通行证共 ${totalItems} 项奖励）`
              : '通行证领取已停止',
          };
        }
        failed.push(`通行证#${passId} 领取异常：${e && e.message ? e.message : '未知错误'}`);
        break;
      }
    }

    refreshGlobalHeader();
    if (stopRequested && failed.length === 0) {
      return {
        status: 'stopped',
        summary: claimedPasses > 0
          ? `已停止（停止前已领取 ${claimedPasses} 个通行证共 ${totalItems} 项奖励）`
          : '通行证领取已停止',
      };
    }
    const gemHint = totalGems > 0 ? `（含神绊石×${totalGems}）` : '';
    if (failed.length > 0) {
      const donePart = claimedPasses > 0 ? `已领取 ${claimedPasses} 个通行证共 ${totalItems} 项奖励${gemHint}；` : '';
      return {
        status: 'unconfirmed',
        summary: `${donePart}部分通行证领取未确认：${failed.join('；')}`,
        failed,
        held,
      };
    }
    if (held.length > 0) {
      const donePart = claimedPasses > 0 ? `已领取 ${claimedPasses} 个通行证共 ${totalItems} 项奖励${gemHint}；` : '';
      return {
        status: claimedPasses > 0 ? 'partial' : 'skipped',
        summary: `${donePart}已保留：${held.join('；')}`,
        held,
      };
    }
    if (claimedPasses === 0 && totalItems === 0) {
      return { status: 'skipped', summary: '当前通行证暂无可领取的等级奖励' };
    }
    return {
      status: 'done',
      summary: `已领取 ${claimedPasses} 个通行证共 ${totalItems} 项奖励${gemHint}`,
    };
  }

  // Follow the client's saved choice only within its configured repeat lineup.
  // An index by itself is not a reward identity across different pools.
  function savedBoxTarget(utils, master, model, session, id, box, saveFlag) {
    if (session.isSaveTarget !== (saveFlag ?? 1) && session.isSaveTarget !== true) return null;
    const index = session.targetIndex;
    if (!Number.isSafeInteger(index) || index <= 0) return null;
    const lineup = master.getResetLineupId?.();
    if (!Number.isSafeInteger(lineup) || lineup <= 0 ||
        utils.getEventGachaBoxMainMaster?.(id, box)?.getLineupId() !== lineup) return null;
    const order = model.getNonSelectResetTargetOrder?.();
    if (!Number.isSafeInteger(order) || order < 0) return null;
    const choices = utils.getEventGachaBoxSelectResetTargetMasters?.(id, box, order);
    if (!Array.isArray(choices) ||
        choices.filter(choice => choice.getIndex() === index).length !== 1) return null;
    return { order, index };
  }

  async function runEventBoxGacha(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已停止活动箱子抽取' };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '已停止活动箱子抽取' };
    checkWriteContext(options);
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const eventGachaService = Singleton[SingletonConst.SERVICE_EVENT_GACHA];
    const EventMasterUtils = req('EventMasterUtils');
    const EventGachaMasterUtils = req('EventGachaMasterUtils');
    const BoxModel = req('EventBoxGachaViewModel');
    const skip = summary => ({ status: 'skipped', summary });
    if (!eventGachaService || !EventMasterUtils || !EventGachaMasterUtils || typeof BoxModel !== 'function') {
      return skip('活动箱子模块尚未就绪，请进入活动箱子页面后再试');
    }
    const positive = n => Number.isSafeInteger(n) && n > 0;
    const target = Number(options.eventId ?? 0);
    const cap = Number(options.maxDraws ?? 0);
    if ((!positive(target) && target !== 0) || (!positive(cap) && cap !== 0)) {
      return skip('活动或抽取上限无效，请重新选择');
    }
    const maxDraws = cap || Infinity;
    const strategy = options.boxStrategy;
    const reserve = options.boxReserve ?? 0;
    if (!Number.isSafeInteger(reserve) || reserve < 0 || (strategy !== undefined &&
        (!['first','all','current','reset'].includes(strategy) || !positive(target) || !positive(cap)))) {
      return skip('抽箱策略、活动或预留箱币设置无效');
    }
    // The daily pipeline has no strategy and keeps its previous reset behavior.
    const allowReset = strategy === undefined ? options.allowBoxReset !== false
      : strategy === 'reset' && options.allowBoxReset === true;
    const precise = strategy === 'first' || strategy === 'all';
    const prizeType = precise ? (req('EventSceneConst')?.BOX_GACHA_LINEUP_TYPE?.RESET_TARGET ?? 1) : null;
    function readPrizes(rows) {
      // MAIN_LINEUP is a featured item, not a reset target.
      if (!Array.isArray(rows) || rows.some(row => !Number.isSafeInteger(row?.lineupType) ||
          !Number.isSafeInteger(row.remainCount) || row.remainCount < 0)) return null;
      const prizes = rows.filter(row => row.lineupType === prizeType);
      if (!prizes.length || prizes.some(p => p.boxCount != null &&
          (!positive(p.boxCount) || p.remainCount > p.boxCount))) return null;
      if (strategy === 'first' && prizes.some(p => p.boxCount == null && p.remainCount > 0)) return null;
      return {
        left: prizes.reduce((n,p) => n + p.remainCount, 0),
        hit: prizes.some(p => p.remainCount === 0 || (p.boxCount != null && p.remainCount < p.boxCount)),
      };
    }
    const readGemsSafe = () => {
      if (!ItemUtils || typeof ItemUtils.getItemCountByTypeAndId !== 'function') return null;
      const ft = GameConst.ITEM_TYPE?.FREE_GEM, fi = GameConst.ITEM_ID?.FREE_GEM;
      const pt = GameConst.ITEM_TYPE?.PAID_GEM, pi = GameConst.ITEM_ID?.PAID_GEM;
      return {
        free: ft != null && fi != null ? Number(ItemUtils.getItemCountByTypeAndId(ft, fi) || 0) : null,
        paid: pt != null && pi != null ? Number(ItemUtils.getItemCountByTypeAndId(pt, pi) || 0) : null,
      };
    };
    const seen = new Set();
    const balances = new Map();
    const parts = [];
    let draws = 0, resets = 0;
    function finish(reason = '', status = 'done') {
      if (!draws && !resets && status === 'done') return skip(reason || (seen.size ? '活动箱子币不足或没有可抽取的奖励' : '当前没有匹配的活动箱子池'));
      refreshGlobalHeader();
      if (!reason && draws >= maxDraws) reason = '已达本次抽数上限';
      const progress = '活动箱子共抽 ' + draws + ' 次，重置 ' + resets + ' 箱';
      return { status, summary: reason ? progress + '。' + reason : progress,
        details: parts.map(p => p.name + '：抽 ' + p.draws + ' 次 / 消耗 ' + p.spent + ' 枚箱币 / 重置 ' + p.resets + ' 箱').join('；') };
    }

    const events = EventMasterUtils.getMainMasterAvailable?.() || [];
    for (const ev of events) {
      if (stopRequested || draws >= maxDraws) break;
      const id = Number(ev.getEventId());
      if (!positive(id) || (target && id !== target) || seen.has(id)) continue;
      const master = EventGachaMasterUtils.getEventGachaMainMaster?.(id) || EventGachaMasterUtils.getMainMaster?.(id);
      if (!master) continue;
      const type = Number(master.getCostItemType?.());
      const item = Number(master.getCostItemId?.());
      const unit = Number(master.getCostCountPerOnce?.());
      const types = GameConst.ITEM_TYPE;
      if (![type, item, unit].every(positive) ||
          [types.BALANCE_GEM, types.FREE_GEM, types.PAID_GEM].some(t => Number(t) === type)) continue;
      seen.add(id);
      const name = ev.getName?.() || '活动 #' + id;
      const part = { name, draws: 0, resets: 0, spent: 0 };
      const halt = (msg, status = draws || resets ? 'partial' : 'skipped') => finish(name + '：' + msg, status);
      const unconfirmed = msg => halt(msg, 'unconfirmed');
      const key = type + ':' + item;
      const request = (fn, ...args) => withTimeout((fn === eventGachaService.getData ? callCb : writeCb)(fn, eventGachaService, id, ...args), 20000, '活动箱子');
      let data;
      try {
        data = await request(eventGachaService.getData);
      } catch {
        return halt('读取箱池失败，请重新打开活动箱子页面后重试');
      }
      if (!isServiceReplyOk(data) || data.errStatus) {
        return halt('读取箱池回执异常，请重新打开活动箱子页面后重试');
      }
      let selectedBox = 0;
      for (let step = 0; ; step++) {
        if (step >= 120) return halt('已达本轮 120 次操作上限，请核对剩余库存');
        if (stopRequested || draws >= maxDraws) break;
        const availNow = EventMasterUtils.getMainMasterAvailable?.() || [];
        if (!availNow.some((e) => Number(e.getEventId()) === id)) {
          return halt('活动已关闭，已停止抽取', draws || resets ? 'stopped' : 'skipped');
        }
        const session = data?.eventBoxGachaSession;
        const rows = data?.currentBoxLineups;
        if (!session || Number(session.eventId) !== id || !positive(Number(session.currentBoxNo))) {
          return halt('活动或箱号未同步，已停止，请重新进入活动');
        }
        if (!Array.isArray(rows) || !rows.length ||
            rows.some(row => !Number.isSafeInteger(row?.remainCount) || row.remainCount < 0)) {
          return halt('箱内库存未同步，已停止，请刷新后再试');
        }
        const box = Number(session.currentBoxNo);
        const left = rows.reduce((sum, row) => sum + row.remainCount, 0);
        if (!Number.isSafeInteger(left)) return halt('箱内库存异常，已停止');

        // Both clients calculate the request from the current box session. In
        // multi-box mode playCount counts boxes, while the user limit counts draws.
        let model, reset, multi, count, cost, owned, before;
        let needSelectChoice = null;
        try {
          model = new BoxModel(data);
          if (precise && model.isMultiBoxSetting() !== false) {
            return halt('逐次核对大奖需要单抽，请先在游戏内关闭跨箱连抽');
          }
          if (!model.isFixedResetTarget()) {
            if (selectedBox === box) return unconfirmed('本箱大奖选择未确认，已停止，请在游戏内核对');
            const choice = savedBoxTarget(EventGachaMasterUtils, master, model, session, id, box,
              GameConst.BOX_GACHA_RESET_TARGET?.SAVE);
            if (!choice || typeof eventGachaService.selectResetTarget !== 'function') {
              return halt('本箱无法沿用已保存的大奖。请在游戏内选择大奖并开启保存选项，再继续抽取', 'needs_selection');
            }
            const coins = ItemUtils.getItemCountByTypeAndId(type, item);
            if (!Number.isSafeInteger(coins) || coins < 0) return halt('活动币库存未知，已停止');
            if (Math.min(coins, balances.get(key) ?? coins) - reserve < unit) {
              if (reserve) return finish('预留箱币后不足一抽，未选择大奖');
              break;
            }
            needSelectChoice = choice;
          } else {
            if (precise) {
              before = readPrizes(rows);
              if (!before) return halt('无法识别本箱大奖，已停止，请核对奖池');
              if (before.left === 0) return finish('本箱大奖已全部抽完，不换箱');
              if (strategy === 'first' && before.hit) return finish('本箱已抽到过大奖，不再消耗箱币');
            }
            reset = allowReset && model.isResettable() === true;
            if (!reset && !left) {
              if (!allowReset) return finish('当前箱已抽空，未开启自动重置');
              break;
            }
            if (!reset || strategy !== undefined || reserve) {
              const balance = ItemUtils.getItemCountByTypeAndId(type, item);
              if (!Number.isSafeInteger(balance) || balance < 0) return halt('活动币库存未知，已停止');
              owned = Math.min(balance, balances.get(key) ?? balance);
              if (owned - reserve < unit) {
                if (reserve || strategy !== undefined) return finish(reserve ? '预留箱币后不足一抽，已停止' : '箱币不足一抽，已停止');
                break;
              }
            }
            if (!reset) {
              multi = model.isMultiBoxSetting();
              if (typeof multi !== 'boolean') return halt('抽箱模式未知，已停止');
              if (multi && !allowReset) return halt('游戏已开启跨箱连抽，请关闭跨箱设置或允许换箱');
              let single = precise;
              if (!single) {
                count = multi ? model.getMultiBoxPlayCount() : model.getMultiPlayCount();
                cost = multi ? model.getMultiBoxCostCount() : model.getMultiCostCount();
                if (!positive(count) || !positive(cost) || cost % unit !== 0 ||
                    (!multi && (!positive(Number(session.maxCount)) || cost !== count * unit || count > left || count > Number(session.maxCount))) ||
                    (multi && cost / unit < left)) return halt('游戏抽取次数与费用不匹配，已停止');
                if (cost > owned) return halt('活动币不足以执行游戏当前批次，请调小游戏内连抽数量');
                single = cost > owned - reserve || cost / unit > maxDraws - draws;
                if (multi && single) return halt('跨箱连抽超过本次上限或会动用预留箱币，请调小游戏内连抽数量');
              }
              if (single) {
                // Use a native single draw rather than inventing a partial batch.
                count = model.getSinglePlayCount();
                cost = model.getSingleCostCount();
                if (count !== 1 || cost !== unit) return halt('单抽费用未同步，已停止');
              }
            }
          }
        } catch {
          return halt('游戏抽箱设置未同步，已停止，请打开活动箱子页面后重试');
        }

        if (needSelectChoice) {
          if (stopRequested) break;
          checkWriteContext(options);
          const gemsBeforeSel = readGemsSafe();
          selectedBox = box;
          let chosen;
          try {
            chosen = await request(eventGachaService.selectResetTarget, box, needSelectChoice.order, needSelectChoice.index);
          } catch (err) {
            if (stopRequested || /身份|停止/.test(String(err?.message || err))) throw err;
            return unconfirmed('大奖选择请求未确认，已停止，请在游戏内核对');
          }
          const gemsAfterSel = readGemsSafe();
          if (gemsBeforeSel && gemsAfterSel &&
              ((gemsBeforeSel.paid != null && gemsAfterSel.paid < gemsBeforeSel.paid) ||
               (gemsBeforeSel.free != null && gemsAfterSel.free < gemsBeforeSel.free))) {
            throw new Error('安全熔断：活动箱子选择大奖期间检测到神绊石减少，已立即停止');
          }
          if (stopRequested) break;
          if (!isServiceReplyOk(chosen) || chosen.errStatus) {
            return unconfirmed('大奖选择回执异常，已停止，请在游戏内核对');
          }
          const confirmed = chosen?.eventBoxGachaSession;
          if (!confirmed || Number(confirmed.eventId) !== id || Number(confirmed.currentBoxNo) !== box ||
              (confirmed.targetIndex != null && confirmed.targetIndex !== needSelectChoice.index)) {
            return unconfirmed('大奖选择结果与当前箱池不符，已停止，请在游戏内核对');
          }
          data = chosen;
          continue; // Revalidate the returned inventory and fixed target before drawing.
        }

        if (stopRequested) break;
        checkWriteContext(options);
        const gemsBefore = readGemsSafe();
        let next;
        try {
          next = reset ? await request(eventGachaService.resetBox, box)
            : await request(eventGachaService.play, count, cost, multi);
        } catch (err) {
          if (stopRequested || /身份|停止/.test(String(err?.message || err))) throw err;
          return unconfirmed('请求超时或失败，结果待确认，已停止，请先核对箱子库存');
        }
        const gemsAfter = readGemsSafe();
        if (gemsBefore && gemsAfter &&
            ((gemsBefore.paid != null && gemsAfter.paid < gemsBefore.paid) ||
             (gemsBefore.free != null && gemsAfter.free < gemsBefore.free))) {
          throw new Error('安全熔断：活动箱子抽取期间检测到神绊石减少，已立即停止');
        }
        if (!isServiceReplyOk(next) || next.errStatus) {
          return unconfirmed('操作回执异常，已停止，请先核对箱子库存');
        }
        const nextSession = next?.eventBoxGachaSession;
        if (!nextSession || Number(nextSession.eventId) !== id || !positive(Number(nextSession.currentBoxNo))) {
          return unconfirmed('操作结果未确认，已停止，请先核对箱子库存');
        }
        if (!part.draws && !part.resets) parts.push(part);
        if (reset) {
          if (Number(nextSession.currentBoxNo) <= box) return unconfirmed('重置后箱号未更新，已停止');
          part.resets++;
          resets++;
        } else {
          const spentDraws = cost / unit;
          const nextBox = Number(nextSession.currentBoxNo);
          if (nextBox < box || (!multi && nextBox !== box && spentDraws !== left)) {
            return unconfirmed('抽取后箱号不符，结果待确认，已停止');
          }
          let after;
          if (precise && nextBox === box) {
            after = readPrizes(next.currentBoxLineups);
            if (!after || after.left > before.left || before.left - after.left > 1) {
              return unconfirmed('抽后大奖库存未确认，已停止，请核对箱子');
            }
          }
          if (nextBox === box) {
            if (!Array.isArray(next.currentBoxLineups) || !next.currentBoxLineups.length ||
                next.currentBoxLineups.some(row => !Number.isSafeInteger(row?.remainCount) || row.remainCount < 0)) {
              return unconfirmed('抽后箱内库存未同步，结果待确认，已停止');
            }
            const remaining = next.currentBoxLineups.reduce((sum, row) => sum + row.remainCount, 0);
            if (remaining !== left - spentDraws) return unconfirmed('抽后库存与预期不符，结果待确认，已停止');
          }
          balances.set(key, owned - cost);
          part.draws += spentDraws;
          part.spent += cost;
          draws += spentDraws;
          if (stopRequested) break;
          if (!allowReset && nextBox !== box) return finish('本箱已抽空，游戏已切换箱号，未继续抽取');
          if (precise) {
            const remainingPrizes = after.left;
            if (remainingPrizes === 0) return finish('第 ' + box + ' 箱大奖已全部抽到，已停止');
            if (strategy === 'first' && remainingPrizes < before.left) {
              return finish('第 ' + box + ' 箱已抽到大奖，已停止');
            }
          }
        }
        data = next;
        if (stopRequested || draws >= maxDraws) break;
        if (!next.currentBoxLineups?.length) return halt('箱内库存未同步，已停止，请刷新后再试');
        await sleepJitter(240, options.humanizedDelay !== false, 650, 1500);
      }
    }
    return stopRequested ? finish('已停止活动箱子抽取', 'stopped') : finish();
  }

  // ==================== 12. SCORE ATTACK / BUDOKAI (SOLO & GUILD) ====================
  function isScoreAttackEventType(GameConst, evType) {
    const ET = GameConst.EVENT_TYPE || {};
    return (
      evType === ET.SCORE_ATTACK ||
      evType === ET.SIN_SCORE_ATTACK ||
      evType === ET.GUILD_SCORE_ATTACK ||
      evType === ET.SIN_SCORE_ATTACK_V2
    );
  }

  async function ensureScoreAttackMasters(core, isGuild) {
    const { Singleton, SingletonConst, dao } = core;
    if (isGuild) {
      const svc = Singleton[SingletonConst.SERVICE_GUILD_SCORE_ATTACK];
      if (svc && (!dao.GuildSAStageMasters || dao.GuildSAStageMasters.length === 0)) {
        try {
          await requiredSync(callCb(svc.getMasterData, svc), 15000, '拉取公会武斗会主数据');
        } catch (err) {
          if (!dao.GuildSAStageMasters || dao.GuildSAStageMasters.length === 0) throw err;
        }
      }
      return svc;
    }
    const svc = Singleton[SingletonConst.SERVICE_SOLO_SCORE_ATTACK];
    if (svc && (!dao.ScoreAttackStageMasters || dao.ScoreAttackStageMasters.length === 0)) {
      try {
        await requiredSync(callCb(svc.getMasterData, svc), 15000, '拉取个人武斗会主数据');
      } catch (err) {
        if (!dao.ScoreAttackStageMasters || dao.ScoreAttackStageMasters.length === 0) throw err;
      }
    }
    return svc;
  }

  function readDailyMissionProgress(core) {
    try {
      const MissionUtils = req('MissionUtils');
      const gc = core?.GameConst?.MISSION_CATEGORY;
      if (!MissionUtils || typeof MissionUtils.getUserMissionsByCategory !== 'function' || !gc) {
        return null;
      }
      const daily = MissionUtils.getUserMissionsByCategory(gc.DAILY) || [];
      const event = gc.EVENT != null ? (MissionUtils.getUserMissionsByCategory(gc.EVENT) || []) : [];
      const summarize = (rows) => {
        let received = 0;
        let receivable = 0;
        let incomplete = 0;
        for (const m of rows) {
          if (!m) continue;
          if (typeof m.isReceived === 'function' && m.isReceived()) received++;
          else if (typeof m.isReceivable === 'function' && m.isReceivable()) receivable++;
          else incomplete++;
        }
        return { total: rows.length, received, receivable, incomplete };
      };
      return {
        daily: summarize(daily),
        event: summarize(event),
      };
    } catch {
      return null;
    }
  }

  async function getScoreAttackOverview() {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页，无法读取武斗会数据');
    const { Singleton, SingletonConst, GameConst, dao } = core;
    const EventMasterUtils = req('EventMasterUtils');
    const SoloUtils = req('SoloScoreAttackMasterUtils');
    const GuildUtils = req('GuildScoreAttackMasterUtils');
    const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];

    if (eqService && typeof eqService.getUserData === 'function') {
      await requiredSync(callCb(eqService.getUserData, eqService), 12000, '同步武斗会挑战记录');
    }

    const availEvents = (EventMasterUtils && EventMasterUtils.getMainMasterAvailable ? EventMasterUtils.getMainMasterAvailable() : []) || [];
    const saEvents = availEvents.filter((ev) => isScoreAttackEventType(GameConst, ev.getEventType()));

    const userEventQuests = (dao && dao.UserEventQuests) || [];
    const results = [];

    for (const ev of saEvents) {
      const eventId = ev.getEventId();
      const eventType = ev.getEventType();
      const worldId = ev.getWorldId ? ev.getWorldId() : 0;
      const isGuild = eventType === GameConst.EVENT_TYPE.GUILD_SCORE_ATTACK;
      const isSoloV2 =
        eventType === GameConst.EVENT_TYPE.SIN_SCORE_ATTACK ||
        eventType === GameConst.EVENT_TYPE.SIN_SCORE_ATTACK_V2;

      const svc = await ensureScoreAttackMasters(core, isGuild);
      const masterUtils = isGuild ? GuildUtils : SoloUtils;
      const areas = (masterUtils && worldId && masterUtils.getAreaMastersByWorldId ? masterUtils.getAreaMastersByWorldId(worldId) : []) || [];

      const stages = [];
      let todayUsedTotal = 0;
      let stageLimitFallback = 0;

      for (const area of areas) {
        const areaStages = (masterUtils.getStageMastersByAreaId && masterUtils.getStageMastersByAreaId(area.getAreaId())) || [];
        for (const sm of areaStages) {
          const stageId = sm.getStageId();
          const inSession =
            masterUtils.isInSessionStage ? Boolean(masterUtils.isInSessionStage(stageId)) : true;
          const uq = userEventQuests.find((q) => q.getStageId && q.getStageId() === stageId);
          const todayCount = uq && uq.getTodayPlayCount ? Number(uq.getTodayPlayCount() || 0) : 0;
          todayUsedTotal += todayCount;
          const bestScore = uq && uq.getBestScore ? Number(uq.getBestScore() || 0) : (uq && uq.getHighScore ? Number(uq.getHighScore() || 0) : 0);
          const clearCount = uq && uq.getClearCount ? Number(uq.getClearCount() || 0) : 0;
          const attrCode = sm.getAttribute ? Number(sm.getAttribute() || 0) : 0;
          if (stageLimitFallback <= 0) {
            const stLim = Number(
              safeCall(sm, 'getMaxPlayCount', 0) ||
              safeCall(sm, 'getDailyPlayLimit', 0) ||
              safeCall(sm, 'getTodayPlayLimit', 0) ||
              0
            );
            if (Number.isSafeInteger(stLim) && stLim > 0) stageLimitFallback = stLim;
          }
          stages.push({
            stageId,
            name: (sm.getName && sm.getName()) || `武斗会关卡 #${stageId}`,
            attr: ATTR_NAMES[attrCode] || '无',
            attrCode,
            inSession,
            todayCount,
            bestScore,
            canSkip: Boolean(inSession && (bestScore > 0 || clearCount > 0)),
          });
        }
      }

      let maxDailyCount = 0;
      try {
        const fm = EventMasterUtils.getFeatureMaster && EventMasterUtils.getFeatureMaster(eventId);
        if (fm) {
          const candidates = isGuild
            ? ['getMaxGuildScoreAttackCount', 'getMaxScoreAttackCount', 'getMaxChallengeCount', 'getMaxPlayCount', 'getMaxSinScoreAttackCount']
            : ['getMaxSinScoreAttackCount', 'getMaxScoreAttackCount', 'getMaxChallengeCount', 'getMaxPlayCount'];
          for (const methodName of candidates) {
            if (typeof fm[methodName] === 'function') {
              const v = Number(fm[methodName]() || 0);
              if (Number.isSafeInteger(v) && v > 0) {
                maxDailyCount = v;
                break;
              }
            }
          }
        }
      } catch {}
      if (maxDailyCount <= 0 && stageLimitFallback > 0) {
        maxDailyCount = stageLimitFallback;
      }
      const limitKnown = Number.isSafeInteger(maxDailyCount) && maxDailyCount > 0;
      const remainDailyCount = limitKnown ? Math.max(0, maxDailyCount - todayUsedTotal) : 0;

      // Solo Score Attack Orders
      let orders = [];
      let ordersStatus = isSoloV2 ? 'unknown' : 'not_applicable';
      if (isSoloV2 && svc && typeof svc.getOrder === 'function') {
        try {
          const orderRes = await withTimeout(
            svc.getOrder.length >= 2
              ? callCbCompat(svc.getOrder, svc, [eventId])
              : callCb(svc.getOrder, svc),
            12000,
            '读取武斗会词条'
          );
          if (!Array.isArray(orderRes?.orderUniqueIds)) throw new Error('词条状态未同步');
          const selectedSet = new Set(orderRes.orderUniqueIds);
          const allOrderGroups = ((dao && dao.ScoreAttackOrderGroupMasters) || []).filter((og) => {
            if (typeof og?.getEventId === 'function') {
              const ogEvId = Number(og.getEventId() || 0);
              if (ogEvId > 0 && ogEvId !== eventId) return false;
            }
            return true;
          });
          orders = allOrderGroups.map((og) => {
            const uid = og.getOrderUniqueId ? og.getOrderUniqueId() : 0;
            const effId = og.getOrderEffectId ? og.getOrderEffectId() : 0;
            const om = SoloUtils && SoloUtils.getOrderMaster ? SoloUtils.getOrderMaster(effId) : null;
            return {
              orderUniqueId: uid,
              name: (om && om.getName && om.getName()) || (om && om.getText && om.getText()) || `词条 #${uid}`,
              bonus: og.getScoreRate ? Number(og.getScoreRate() || 0) : (og.getBonusRate ? Number(og.getBonusRate() || 0) : 0),
              selected: selectedSet.has(uid),
            };
          });
          ordersStatus = 'loaded';
        } catch {
          ordersStatus = 'unknown';
        }
      }

      results.push({
        eventId,
        eventType,
        isGuild,
        isSoloV2,
        typeLabel: isGuild ? '公会武斗会' : isSoloV2 ? '个人武斗会' : '积分战',
        name: (ev.getName && ev.getName()) || `武斗会 #${eventId}`,
        maxDailyCount,
        limitKnown,
        todayUsedTotal,
        remainDailyCount,
        stages: stages.filter((s) => s.inSession),
        orders,
        ordersStatus,
        ordersTotal: orders.length,
      });
    }

    return { events: results, dailyMissionSummary: readDailyMissionProgress(core) };
  }

  async function toggleScoreAttackOrder(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止更新武斗会词条' };
    await waitNotTransitioning();
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const entryBlock = getBlockedBattleStateReason(core);
    if (entryBlock) return { status: 'blocked', summary: entryBlock };
    checkWriteContext(options);
    const svc = core.Singleton[core.SingletonConst.SERVICE_SOLO_SCORE_ATTACK];
    if (!svc || typeof svc.updateOrder !== 'function') {
      throw new Error('个人武斗会词条服务不可用');
    }
    const eventId = Number(options.eventId || 0);
    if (!Number.isSafeInteger(eventId) || eventId <= 0) {
      throw new Error('未指定武斗会活动，禁止修改词条');
    }
    const items = Array.isArray(options.items)
      ? options.items
      : [{ orderUniqueId: Number(options.orderUniqueId || 0), isSelected: Boolean(options.isSelected) }];

    const overview = await getScoreAttackOverview();
    const ev = overview.events.find(e => e.eventId === eventId && e.isSoloV2);
    const changes = new Map();
    for (const it of items) {
      const id = Number(it.orderUniqueId);
      const order = ev?.orders?.find(o => Number(o.orderUniqueId) === id);
      if (!order || !Number.isSafeInteger(id) || id <= 0 || typeof it.isSelected !== 'boolean') {
        return {status:'blocked',summary:'武斗会活动或词条库已变化，请重新读取'};
      }
      if (it.isSelected === order.selected) changes.delete(id);
      else changes.set(id, it.isSelected);
    }
    let updated = 0;
    for (const [id, selected] of changes) {
      if (stopRequested) return {status:'stopped',summary:'已停止更新武斗会词条'};
      await waitNotTransitioning();
      const loopBlock = getBlockedBattleStateReason(getCore());
      if (loopBlock) return { status: 'blocked', summary: loopBlock };
      checkWriteContext(options);
      if (!req('EventMasterUtils')?.getMainMasterAvailable?.().some(e => e.getEventId() === eventId)) {
        return {status:'blocked',summary:'武斗会已结束，停止更新词条'};
      }
      await requiredSync(writeCb(svc.updateOrder, svc, eventId, id, selected), 12000, '更新武斗会词条');
      updated++;
    }
    return { status: 'done', summary: `已更新 ${updated} 项武斗会加分词条` };
  }

  async function skipScoreAttackStage(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止武斗会扫荡' };
    await waitNotTransitioning();
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const entryBlock = getBlockedBattleStateReason(core);
    if (entryBlock) return { status: 'blocked', summary: entryBlock };
    checkWriteContext(options);
    const { Singleton, SingletonConst, basic } = core;
    const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
    if (!eqService || typeof eqService.skipBattle !== 'function' || typeof eqService.getStageData !== 'function') {
      throw new Error('武斗会扫荡服务不可用');
    }
    const reqEventId = Number(options.eventId || 0);
    const reqStageId = Number(options.stageId || 0);
    if (!Number.isSafeInteger(reqEventId) || reqEventId <= 0 || !Number.isSafeInteger(reqStageId) || reqStageId <= 0) {
      return { status: 'blocked', summary: '未明确指定武斗会活动或关卡，禁止自动回退目标' };
    }

    const overview = await getScoreAttackOverview();
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止武斗会扫荡' };
    const ev = overview.events.find((e) => e.eventId === reqEventId);
    if (!ev) return { status: 'blocked', summary: `未找到指定武斗会活动 (#${reqEventId})，请先刷新武斗会列表` };

    const stage = ev.stages.find((s) => s.stageId === reqStageId);
    if (!stage) return { status: 'blocked', summary: `活动「${ev.name}」中未找到指定关卡 (#${reqStageId})，禁止混用关卡` };
    if (!stage.canSkip) {
      throw new Error(`「${stage.name}」尚未打出最高分记录，请先手动或自动实打通关 1 次再扫荡`);
    }
    if (!ev.limitKnown) {
      return { status: 'blocked', summary: `无法核实「${ev.name}」今日挑战次数上限，已停止扫荡以防浪费次数` };
    }
    if (ev.remainDailyCount <= 0) {
      return { status: 'skipped', summary: `「${ev.name}」今日挑战次数已全部用完（绝不耗石购买次数）` };
    }

    const stageModel = await requiredSync(callCb(eqService.getStageData, eqService, stage.stageId), 12000, `读取武斗会关卡「${stage.name}」详情`);
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止武斗会扫荡' };
    if (!validStageDetail(stageModel, stage.stageId)) {
      return { status: 'blocked', summary: `武斗会关卡「${stage.name}」详情校验失败，已停止扫荡` };
    }
    const uq = (core.dao?.UserEventQuests || []).find((q) => safeCall(q, 'getStageId', 0) === stage.stageId) || null;
    if (!stageModel.isUnlockSkip?.() || !stageModel.isCanSkip?.() || !stageModel.isPassSkipCondition?.(uq)) {
      return { status: 'blocked', summary: `「${stage.name}」暂未满足扫荡条件` };
    }

    const { count: countReader, readAP, readTickets } = sweepReaders(core);
    const reqSkipRaw = options.skipCount == null ? ev.remainDailyCount : Math.floor(Number(options.skipCount));
    let skipCount = Math.min(ev.remainDailyCount, Math.max(1, Number.isFinite(reqSkipRaw) && reqSkipRaw > 0 ? reqSkipRaw : ev.remainDailyCount));

    if (typeof stageModel.getSkipRemainPlayCount === 'function') {
      const rawRem = stageModel.getSkipRemainPlayCount(uq);
      if (rawRem !== undefined && rawRem !== -1) {
        const remSkip = countReader(rawRem);
        if (remSkip === null) return { status: 'blocked', summary: `无法确认「${stage.name}」可扫荡次数` };
        if (remSkip <= 0) return { status: 'skipped', summary: `「${stage.name}」今日可扫荡次数已用完` };
        skipCount = Math.min(skipCount, remSkip);
      }
    }
    const unitTickets = countReader(safeCall(stageModel, 'getSkipTicketCount', null));
    if (unitTickets === null) {
      return { status: 'blocked', summary: `无法确认「${stage.name}」扫荡券消耗，已停止扫荡` };
    }
    if (unitTickets > 0) {
      if (options.skipTicketBudgetExhausted === true) {
        return { status: 'skipped', summary: '单轮扫荡券预算已耗尽，停止武斗会扫荡' };
      }
      const liveTickets = readTickets();
      if (liveTickets === null) return { status: 'blocked', summary: '无法确认扫荡券库存，已停止扫荡' };
      const cap = Math.max(0, Math.floor(Number(options.runMaxSkipTickets) || 0));
      const effTickets = cap > 0 ? Math.min(liveTickets, cap) : liveTickets;
      const byTicket = Math.floor(effTickets / unitTickets);
      if (byTicket <= 0) return { status: 'skipped', summary: '扫荡券不足，无法扫荡武斗会' };
      skipCount = Math.min(skipCount, byTicket);
    }

    const masterUtils = req(ev.isGuild ? 'GuildScoreAttackMasterUtils' : 'SoloScoreAttackMasterUtils');
    const stMaster = masterUtils && typeof masterUtils.getStageMaster === 'function' ? masterUtils.getStageMaster(stage.stageId) : null;
    const rawAp = typeof stageModel.getStamina === 'function' ? stageModel.getStamina() : safeCall(stMaster, 'getStamina', 0);
    const unitAp = countReader(rawAp);
    if (unitAp === null) return { status: 'blocked', summary: `无法确认「${stage.name}」AP 消耗` };
    if (unitAp > 0) {
      const liveAp = readAP();
      if (liveAp === null) return { status: 'blocked', summary: '当前 AP 未知，停止武斗会扫荡' };
      const apReserve = Math.max(0, Math.floor(Number(options.apReserve) || 0));
      const byAp = Math.floor(Math.max(0, liveAp - apReserve) / unitAp);
      if (byAp <= 0) return { status: 'skipped', summary: `当前可用 AP 不足（余 ${liveAp}，预留 ${apReserve}），无法扫荡武斗会` };
      skipCount = Math.min(skipCount, byAp);
    }

    const deckStrategy = options.deckStrategy || (Number(options.deckId || 0) > 0 ? 'fixed' : 'counter');
    const fixedDeckId = Number(options.deckId || 0);
    if (deckStrategy === 'fixed' && (!(Number.isSafeInteger(fixedDeckId) && fixedDeckId > 0) || !questDeckState(core, fixedDeckId).hasCharacters)) {
      return { status: 'blocked', summary: `指定的编队 #${fixedDeckId || 0} 无效或未配置魂友，已停止武斗会扫荡` };
    }
    const fakeStageModel = {
      getMaxEnemyAttribute: () => stage.attrCode || 0,
      getLastPlayDeckId: () => fixedDeckId || basic.getMainDeckId(),
    };
    let deckChoice;
    try {
      deckChoice = pickDeckForBattle(core, fakeStageModel, deckStrategy, fixedDeckId, false);
    } catch (deckErr) {
      return { status: 'blocked', summary: (deckErr && deckErr.message) || '武斗会扫荡编队不可用，已停止' };
    }
    const deckId = deckChoice.deckId;
    if (!deckId || !questDeckState(core, deckId).hasCharacters) {
      return { status: 'blocked', summary: '未找到有效的武斗会扫荡编队（未配置上阵魂友），已停止' };
    }

    if (stopRequested) return { status: 'stopped', summary: '已按请求停止武斗会扫荡' };
    await waitNotTransitioning();
    const preSkipBlock = getBlockedBattleStateReason(getCore());
    if (preSkipBlock) return { status: 'blocked', summary: preSkipBlock };
    checkWriteContext(options);
    if (!req('EventMasterUtils')?.getMainMasterAvailable?.().some((e) => Number(e.getEventId()) === ev.eventId)) {
      return { status: 'blocked', summary: '武斗会活动已结束，已停止扫荡' };
    }
    if (masterUtils && typeof masterUtils.isInSessionStage === 'function' && !masterUtils.isInSessionStage(stage.stageId)) {
      return { status: 'blocked', summary: `关卡「${stage.name}」当前场次已结束，已停止扫荡` };
    }

    const beforeUsed = ev.todayUsedTotal;
    let skipRes = null;
    try {
      skipRes = await withTimeout(
        callCbCompat(eqService.skipBattle, eqService, [stage.stageId, deckId, skipCount]),
        20000,
        `武斗会扫荡「${stage.name}」`
      );
    } catch (err) {
      return {
        status: 'unconfirmed',
        submittedUnknown: true,
        summary: `武斗会扫荡「${stage.name}」请求异常（${(err && err.message) || err}），结果未确认，请在游戏内核对剩余次数`,
        eventId: ev.eventId,
        stageId: stage.stageId,
        deckId,
        requestedCount: skipCount,
      };
    }
    if (!isServiceReplyOk(skipRes) || (skipRes.errStatus != null && Number(skipRes.errStatus) !== 0)) {
      return {
        status: 'unconfirmed',
        submittedUnknown: true,
        summary: `武斗会扫荡「${stage.name}」未收到有效回执，已停止，请在游戏内核对剩余次数`,
        eventId: ev.eventId,
        stageId: stage.stageId,
        deckId,
        requestedCount: skipCount,
      };
    }

    refreshGlobalHeader();
    let afterOverview = null;
    try {
      afterOverview = await getScoreAttackOverview();
    } catch {}
    const afterEv = afterOverview && afterOverview.events.find((e) => e.eventId === ev.eventId);
    const deductedCount = afterEv ? Math.max(0, afterEv.todayUsedTotal - beforeUsed) : null;
    if (deductedCount === null || deductedCount <= 0) {
      return {
        status: 'unconfirmed',
        summary: `武斗会扫荡「${stage.name}」请求已返回但未核实到次数扣减（前 ${beforeUsed} 次），请在游戏内核对`,
        eventId: ev.eventId,
        stageId: stage.stageId,
        deckId,
        requestedCount: skipCount,
        deductedCount,
        dailyMissionSummary: afterOverview ? afterOverview.dailyMissionSummary : null,
      };
    }

    return {
      status: 'done',
      summary: `已为「${ev.name} · ${stage.name}」完成 ${deductedCount} 次保底扫荡（剩余 ${afterEv.remainDailyCount}/${afterEv.maxDailyCount} 次，${deckChoice.note}）`,
      eventId: ev.eventId,
      stageId: stage.stageId,
      deckId,
      requestedCount: skipCount,
      deductedCount,
      ticketsSpent: unitTickets * deductedCount,
      remainDailyCount: afterEv.remainDailyCount,
      maxDailyCount: afterEv.maxDailyCount,
      dailyMissionSummary: afterOverview.dailyMissionSummary || null,
    };
  }

  async function scoreAttackNextStep(options = {}) {
    if (stopRequested) return { action: 'stopped', summary: '已按请求停止武斗会挑战' };
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const fatal = detectFatalTitlePopup(core);
    if (fatal) throw new Error(fatal.text);
    const entryBlock = getBlockedBattleStateReason(core);
    if (entryBlock) {
      return { action: 'blocked', summary: entryBlock };
    }
    await waitNotTransitioning();
    checkWriteContext(options);
    const { Singleton, SingletonConst, SceneConst, GameConst, basic } = core;
    const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
    const ButtonUtils = req('ButtonUtils');
    const LoadingUtils = req('LoadingUtils');
    if (!eqService || typeof eqService.getStageData !== 'function' || typeof eqService.startBattle !== 'function') {
      throw new Error('活动战斗服务未就绪');
    }

    const reqEventId = Number(options.eventId || 0);
    const reqStageId = Number(options.stageId || 0);
    if (!Number.isSafeInteger(reqEventId) || reqEventId <= 0 || !Number.isSafeInteger(reqStageId) || reqStageId <= 0) {
      return { action: 'blocked', summary: '未明确指定武斗会活动或关卡，禁止自动回退目标' };
    }

    const overview = await getScoreAttackOverview();
    if (stopRequested) return { action: 'stopped', summary: '已按请求停止武斗会挑战' };
    const ev = overview.events.find((e) => e.eventId === reqEventId);
    if (!ev) {
      return { action: 'blocked', summary: `未找到指定武斗会活动 (#${reqEventId})，请重新扫描` };
    }
    if (!ev.limitKnown) {
      return { action: 'blocked', summary: `无法核实「${ev.name}」今日挑战次数上限，已停止出击以防浪费次数` };
    }
    if (ev.remainDailyCount <= 0) {
      return { action: 'done', summary: `「${ev.name}」今日次数已全部清完（绝不碎石买次数）` };
    }
    const stage = ev.stages.find((s) => s.stageId === reqStageId);
    if (!stage) {
      return { action: 'blocked', summary: `活动「${ev.name}」中未找到指定关卡 (#${reqStageId})，禁止混用关卡` };
    }

    const stageModel = await requiredSync(callCb(eqService.getStageData, eqService, stage.stageId), 12000, `读取武斗会关卡「${stage.name}」详情`);
    if (stopRequested) return { action: 'stopped', summary: '已按请求停止武斗会挑战' };
    if (!validStageDetail(stageModel, stage.stageId)) {
      return { action: 'blocked', summary: `武斗会关卡「${stage.name}」详情校验失败，已停止出击` };
    }

    const { count: countReader, readAP } = sweepReaders(core);
    const masterUtils = req(ev.isGuild ? 'GuildScoreAttackMasterUtils' : 'SoloScoreAttackMasterUtils');
    const stMaster = masterUtils && typeof masterUtils.getStageMaster === 'function' ? masterUtils.getStageMaster(stage.stageId) : null;
    const rawAp = typeof stageModel.getStamina === 'function' ? stageModel.getStamina() : safeCall(stMaster, 'getStamina', 0);
    const unitAp = countReader(rawAp);
    if (unitAp === null) return { action: 'blocked', summary: `无法确认「${stage.name}」AP 消耗` };
    if (unitAp > 0) {
      const liveAp = readAP();
      const apReserve = Math.max(0, Math.floor(Number(options.apReserve) || 0));
      if (liveAp === null || liveAp < unitAp + apReserve) {
        return { action: 'blocked', summary: `当前 AP 不足（余 ${liveAp ?? '--'}，需 ${unitAp + apReserve}），已停止武斗会出击` };
      }
    }

    const deckStrategy = options.deckStrategy || 'counter';
    const fixedDeckId = Number(options.deckId || 0);
    if (deckStrategy === 'fixed' && (!(Number.isSafeInteger(fixedDeckId) && fixedDeckId > 0) || !questDeckState(core, fixedDeckId).hasCharacters)) {
      return { action: 'blocked', summary: `指定的编队 #${fixedDeckId || 0} 无效或未配置魂友，已停止武斗会出击` };
    }
    const fakeStageModel = {
      getMaxEnemyAttribute: () => stage.attrCode || 0,
      getLastPlayDeckId: () => fixedDeckId || basic.getMainDeckId(),
    };
    let deckChoice;
    try {
      deckChoice = pickDeckForBattle(core, fakeStageModel, deckStrategy, fixedDeckId, false);
    } catch (deckErr) {
      return { action: 'blocked', summary: (deckErr && deckErr.message) || '武斗会出击编队不可用，已停止' };
    }
    if (!deckChoice.deckId || !questDeckState(core, deckChoice.deckId).hasCharacters) {
      return { action: 'blocked', summary: '未找到可用的武斗会出击编队（未配置上阵魂友），已停止' };
    }

    if (stopRequested) return { action: 'stopped', summary: '已按请求停止武斗会挑战' };
    await waitNotTransitioning();
    const preSaBlock = getBlockedBattleStateReason(getCore());
    if (preSaBlock) return { action: 'blocked', summary: preSaBlock };
    checkWriteContext(options);
    if (!req('EventMasterUtils')?.getMainMasterAvailable?.().some((e) => Number(e.getEventId()) === ev.eventId)) {
      return { action: 'blocked', summary: '武斗会活动已结束，已停止出击' };
    }
    if (masterUtils && typeof masterUtils.isInSessionStage === 'function' && !masterUtils.isInSessionStage(stage.stageId)) {
      return { action: 'blocked', summary: `关卡「${stage.name}」当前场次已结束，已停止出击` };
    }

    const epoch = stopEpoch;
    const fp = computeAccountFingerprint(core.basic);
    const battlePollId = `sa_${++questPollSeq}_${stage.stageId}`;
    const scope = beginBattleDiag(battlePollId);
    const unconfirmed = (reason) => ({
      action: 'unconfirmed',
      eventId: ev.eventId,
      stageId: stage.stageId,
      stageName: `${ev.typeLabel} · ${stage.name}`,
      summary: `武斗会「${stage.name}」${reason}，已停止，请在游戏内继续或结算原战斗`,
    });
    let battleStage;
    try {
      battleStage = await withTimeout(
        startQuestBattle(eqService, [
          stage.stageId,
          deckChoice.deckId,
          '',
          '',
          ...(eqService.startBattle.length >= 6 ? [0] : []),
        ]),
        20000,
        `进入武斗会「${stage.name}」`
      );
    } catch (err) {
      recordDiagError('start', err, scope);
      return unconfirmed('开战请求未确认');
    }
    try {
      const problem = questBattleReplyProblem(battleStage, stage.stageId, GameConst.BATTLE_TYPE);
      if (problem) return unconfirmed(problem);
    } catch {
      return unconfirmed('开战回执不可读');
    }
    if (stopRequested || epoch !== stopEpoch) {
      return {
        action: 'stopped',
        lateAccepted: true,
        eventId: ev.eventId,
        stageId: stage.stageId,
        summary: `武斗会「${stage.name}」开战已受理，已停止自动操作，请在游戏内接管或结算`,
      };
    }

    try {
      await waitNotTransitioning();
      const live = getCore();
      if (stopRequested || epoch !== stopEpoch || !live.ready || !live.scene || !live.basic ||
          !getCurrentPlace(live).inGame || core.dao !== live.dao || core.sceneMgr !== live.sceneMgr ||
          fp !== computeAccountFingerprint(live.basic) || connectionIssue(live) ||
          findActiveQuestResults(live).length || hasQuestRewardPopup(live)) {
        return unconfirmed('开战后账号、画面或结算状态变化');
      }
      const session = live.dao.BattleSession;
      const sessionStage = session?.stageId ?? safeCall(session, 'getStageId', null);
      const sessionType = session?.battleType ?? safeCall(session, 'getBattleType', null);
      const types = GameConst.BATTLE_TYPE;
      if (session && hasResumableBattleSession(live) && (
          (sessionStage != null && String(sessionStage) !== String(stage.stageId)) ||
          (sessionType != null && (sessionType === types.RAID || sessionType === types.EVENT_RAID)))) {
        return unconfirmed('开战后战斗会话与武斗会关卡不一致');
      }
      const params = { stageModel: battleStage, deckId: deckChoice.deckId, eventId: ev.eventId };
      const exit = questExitFor(battlePollId, stage.stageId);
      exit.fp = fp;
      exit.epoch = epoch;
      const alreadyEntered = live.sceneMgr._currentRootName === SceneConst.ROOT_NAME.BATTLE;
      if (alreadyEntered && (!hasResumableBattleSession(live) || String(sessionStage) !== String(stage.stageId))) {
        return unconfirmed('无法核实当前战斗会话');
      }
      if (!alreadyEntered) {
        try { ButtonUtils?.enableAllButtons?.(); } catch {}
        try { LoadingUtils?.forceActiveLoading?.(GameConst.LOADING_TYPE.SIMPLE, false); } catch {}
        markCurrentSceneResultsStale(live);
        transitionQuestScene(live, params, false, scope);
      }
    } catch (err) {
      recordDiagError('transSync', err, scope);
      return unconfirmed('开战后无法确认场景切换');
    }

    return {
      action: 'battle_started',
      battlePollId,
      eventId: ev.eventId,
      stageId: stage.stageId,
      stageName: `${ev.typeLabel} · ${stage.name}`,
      deckId: deckChoice.deckId,
      deckNote: deckChoice.note,
      beforeUsed: ev.todayUsedTotal,
      beforeRemain: ev.remainDailyCount,
      maxDailyCount: ev.maxDailyCount,
    };
  }

  // ==================== 13. SAFE EQUIPMENT CLEANUP (BATCH SELL LOW-RARITY FODDER) ====================
  function collectSafeEquipSaleCandidates(core, maxRarity) {
    const { GameConst, dao } = core;
    const EquipmentUtils = req('EquipmentUtils');
    const DeckUtils = req('DeckUtils');
    if (!EquipmentUtils) {
      return { ok: false, summary: '武器仓库服务未就绪' };
    }
    if (GameConst?.RARITY?.SSR == null || GameConst?.EQUIPMENT_TYPE?.AWAKE == null) {
      return { ok: false, summary: '武器稀有度或专武常量未就绪，已安全暂停武器自动出售' };
    }

    // Build set of all equipmentCds currently equipped in ANY deck (fail-closed on any deck read error!)
    const equippedCds = new Set();
    try {
      const decks =
        DeckUtils && typeof DeckUtils.getDecks === 'function'
          ? DeckUtils.getDecks()
          : dao && Array.isArray(dao.UserDecks)
            ? dao.UserDecks
            : null;
      if (!Array.isArray(decks) || decks.length === 0) {
        return { ok: false, summary: '编队数据未就绪或为空，已安全暂停武器自动出售' };
      }
      for (const d of decks) {
        if (!d || typeof d.getAllEquipments !== 'function') {
          return { ok: false, summary: '编队装备信息不完整，已安全暂停武器自动出售' };
        }
        const eqList = d.getAllEquipments();
        if (!Array.isArray(eqList)) {
          return { ok: false, summary: '编队装备列表异常，已安全暂停武器自动出售' };
        }
        for (const eq of eqList) {
          if (eq == null) continue;
          const rawCd =
            (eq.userData && typeof eq.userData.getEquipmentCd === 'function' ? eq.userData.getEquipmentCd() : null) ??
            (typeof eq.getEquipmentCd === 'function' ? eq.getEquipmentCd() : null);
          const cd = rawCd != null ? String(rawCd).trim() : '';
          if (!cd) {
            return { ok: false, summary: '编队已装备武器缺少唯一编号，已安全暂停武器自动出售' };
          }
          equippedCds.add(cd);
        }
      }
    } catch (err) {
      return {
        ok: false,
        summary: `编队装备信息读取失败（${(err && err.message) || '未知错误'}），已安全暂停武器出售`,
      };
    }

    const allEquips = (EquipmentUtils.getEquipments ? EquipmentUtils.getEquipments() : []) || [];
    const candidates = [];
    const rarityBreakdown = { 1: 0, 2: 0, 3: 0 };
    const sampleNames = [];
    let protectedCount = 0;

    for (const eq of allEquips) {
      if (!eq || !eq.userData || !eq.mainMaster) {
        protectedCount++;
        continue;
      }
      const ud = eq.userData;
      const mm = eq.mainMaster;
      const rawCd = typeof ud.getEquipmentCd === 'function' ? ud.getEquipmentCd() : '';
      const cd = rawCd != null ? String(rawCd).trim() : '';
      if (!cd || equippedCds.has(cd)) {
        protectedCount++;
        continue;
      }

      if (typeof mm.getRarity !== 'function' || typeof mm.getEquipmentType !== 'function') {
        protectedCount++;
        continue;
      }
      const rarity = Number(mm.getRarity());
      if (!Number.isFinite(rarity) || rarity <= 0 || rarity > maxRarity || rarity >= GameConst.RARITY.SSR) {
        protectedCount++;
        continue;
      }

      // Skip awake/exclusive weapons
      const eqType = Number(mm.getEquipmentType());
      if (!Number.isFinite(eqType)) {
        protectedCount++;
        continue;
      }
      if (eqType === GameConst.EQUIPMENT_TYPE.AWAKE) {
        protectedCount++;
        continue;
      }

      // Fail-closed: require verifiable protect, favorite, level, limit-break, and evolution states
      const hasProtect =
        typeof ud.getIsProtect === 'function' || (ud._data && typeof ud._data.isProtect === 'boolean');
      const hasFav =
        typeof ud.getIsFavorite === 'function' || (ud._data && typeof ud._data.isFavorite === 'boolean');
      if (
        !hasProtect ||
        !hasFav ||
        typeof ud.getLevel !== 'function' ||
        typeof ud.getExceedLimit !== 'function' ||
        typeof ud.getEvolutionCount !== 'function'
      ) {
        protectedCount++;
        continue;
      }

      const rawProtect = typeof ud.getIsProtect === 'function' ? ud.getIsProtect() : ud._data && ud._data.isProtect;
      const rawFav = typeof ud.getIsFavorite === 'function' ? ud.getIsFavorite() : ud._data && ud._data.isFavorite;
      const rawLv = ud.getLevel();
      const rawEx = ud.getExceedLimit();
      const rawEvo = ud.getEvolutionCount();
      if (
        typeof rawProtect !== 'boolean' ||
        typeof rawFav !== 'boolean' ||
        typeof rawLv !== 'number' ||
        typeof rawEx !== 'number' ||
        typeof rawEvo !== 'number' ||
        !Number.isFinite(rawLv) ||
        !Number.isFinite(rawEx) ||
        !Number.isFinite(rawEvo)
      ) {
        protectedCount++;
        continue;
      }
      if (rawProtect || rawFav || rawLv > 1 || rawEx > 0 || rawEvo > 0) {
        protectedCount++;
        continue;
      }
      if (typeof ud.getExp === 'function') {
        const exp = ud.getExp();
        if (typeof exp !== 'number' || !Number.isFinite(exp) || exp > 0) {
          protectedCount++;
          continue;
        }
      }
      if (typeof ud.getAbilityLevel === 'function') {
        const abLv = ud.getAbilityLevel();
        if (typeof abLv !== 'number' || !Number.isFinite(abLv) || abLv > 1) {
          protectedCount++;
          continue;
        }
      }
      if (typeof ud.getSkillLevel === 'function') {
        const skLv = ud.getSkillLevel();
        if (typeof skLv !== 'number' || !Number.isFinite(skLv) || skLv > 1) {
          protectedCount++;
          continue;
        }
      }

      candidates.push(cd);
      rarityBreakdown[rarity] = (rarityBreakdown[rarity] || 0) + 1;
      if (sampleNames.length < 5) {
        const rName = rarity === 1 ? 'N' : rarity === 2 ? 'R' : 'SR';
        const eqName = typeof mm.getName === 'function' ? mm.getName() : '';
        sampleNames.push(eqName ? `[${rName}] ${eqName}` : `[${rName}] 武器 #${cd}`);
      }
    }

    candidates.sort();
    return {
      ok: true,
      maxRarity,
      candidateCds: candidates,
      candidateCdsHash: sha256Hex(candidates.join(',')),
      candidateCount: candidates.length,
      protectedCount,
      rarityBreakdown,
      sampleNames,
    };
  }

  function previewEquipSale(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const maxRarity = Math.min(3, Math.max(1, Number(options.equipSaleMaxRarity || 2)));
    return collectSafeEquipSaleCandidates(core, maxRarity);
  }

  async function runSafeEquipmentSale(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    checkWriteContext(options);
    const { Singleton, SingletonConst, GameConst } = core;
    const eqService = Singleton[SingletonConst.SERVICE_EQUIPMENT];
    const EquipmentUtils = req('EquipmentUtils');
    if (!eqService || !EquipmentUtils) {
      return { status: 'skipped', summary: '武器仓库服务未就绪' };
    }

    // HARD SAFETY CAP: NEVER sell SSR (4) or above! Max allowed is SR (3), default R (2).
    const maxRarity = Math.min(3, Math.max(1, Number(options.equipSaleMaxRarity || 2)));
    const scan = collectSafeEquipSaleCandidates(core, maxRarity);
    if (!scan.ok) {
      return { status: 'skipped', summary: scan.summary };
    }

    let candidates = scan.candidateCds;
    const hasExpectedCds = Array.isArray(options.expectedCds) && options.expectedCds.length > 0;
    const expectedHash = typeof options.expectedCdsHash === 'string' ? options.expectedCdsHash.trim() : '';
    if (options.requireExpectedCds === true && !hasExpectedCds && !expectedHash) {
      return {
        status: 'unconfirmed',
        summary: '缺少非空的出售预览快照校验列表，已中止出售，请重新预览确认',
      };
    }
    if (expectedHash && scan.candidateCdsHash !== expectedHash) {
      return {
        status: 'unconfirmed',
        summary: '预览后武器仓库快照指纹已变化，已中止出售，请重新预览确认',
      };
    }
    if (Array.isArray(options.expectedCds)) {
      const expectedSet = new Set(options.expectedCds.map((x) => String(x ?? '').trim()).filter(Boolean));
      const sameInventory =
        candidates.length === expectedSet.size && candidates.every((cd) => expectedSet.has(cd));
      if (!sameInventory) {
        return {
          status: 'unconfirmed',
          summary: `预览后武器仓库库存或保护状态已变化（预览 ${expectedSet.size} 件 / 当前 ${candidates.length} 件），已中止出售，请重新预览确认`,
        };
      }
      candidates = [...expectedSet].sort();
    }

    if (candidates.length === 0) {
      const rLabel = maxRarity >= 3 ? 'N/R/SR' : maxRarity === 2 ? 'N/R' : 'N';
      return { status: 'skipped', summary: `仓库中没有可安全出售的未锁定 ${rLabel} 狗粮武器` };
    }

    let soldCount = 0;
    const batchSize = Math.min(50, Number(GameConst?.EQUIPMENT_SALE_MAX_COUNT) || 50);
    for (let i = 0; i < candidates.length; i += batchSize) {
      if (stopRequested) break;
      checkWriteContext(options);
      const chunk = candidates.slice(i, i + batchSize);
      const liveScan = collectSafeEquipSaleCandidates(getCore(), maxRarity);
      if (!liveScan.ok || chunk.some(cd => !liveScan.candidateCds.includes(cd))) {
        return {status:'stopped', summary:'武器保护或编队状态已变化，取消本批出售，已核实售出 ' + soldCount + ' 件'};
      }
      const saleRes = await withTimeout(
        writeCb(eqService.sale, eqService, chunk),
        20000,
        `批量出售狗粮武器 (${chunk.length}件)`
      );
      const afterEquips = EquipmentUtils.getEquipments?.();
      const afterIds = afterEquips?.map((eq) => {
        const raw = eq?.userData?.getEquipmentCd?.();
        return raw != null ? String(raw).trim() : '';
      });
      if (!Array.isArray(afterIds) || afterIds.some(id => !id)) {
        return {status:'unconfirmed', summary:'出售后无法核对仓库，已停止后续批次'};
      }
      const afterSet = new Set(afterIds);
      const removedCount = chunk.filter(cd => !afterSet.has(String(cd))).length;
      soldCount += removedCount;
      if (!isServiceReplyOk(saleRes) || saleRes.errStatus || removedCount !== chunk.length) {
        return {status:'unconfirmed', summary:`出售回执或库存未确认（已核实售出 ${soldCount} 件），已停止后续批次`};
      }
      if (stopRequested) break;
      if (i + batchSize < candidates.length) {
        await sleepJitter(300, options.humanizedDelay !== false, 650, 1400);
      }
    }

    refreshGlobalHeader();
    const rLabel = maxRarity >= 3 ? 'N/R/SR' : maxRarity === 2 ? 'N/R' : 'N';
    if (stopRequested && soldCount < candidates.length) {
      return {
        status: 'stopped',
        summary: `已按请求停止武器出售（已售出 ${soldCount}/${candidates.length} 件 ${rLabel} 狗粮武器）`,
      };
    }
    return {
      status: 'done',
      summary: `已安全出售 ${soldCount} 件未锁定/未强化的 ${rLabel} 狗粮武器（已自动保护 SSR、已装备、专武与已突破武器）`,
    };
  }

  /**
   * Task: Daily Quiz Auto-Answer (100% Correct) & Reward Claim (`runDailyQuiz`)
   */
  async function runDailyQuiz(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止每日答题' };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止每日答题' };
    closeSafePopups(false);
    const core = getCore();
    const { Singleton, SingletonConst, dao } = core;
    const quizService = Singleton[SingletonConst.SERVICE_QUIZ];
    const QuizMasterUtils = req('QuizMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');

    if (!quizService || !QuizMasterUtils || !DateTimeUtils) {
      return { status: 'skipped', summary: '每日答题服务模块未就绪' };
    }

    if (stopRequested) return { status: 'stopped', summary: '已按请求停止每日答题' };
    if (!dao.QuizMainMasters || dao.QuizMainMasters.length === 0 || !dao.QuizDetailMasters) {
      await requiredSync(callCb(quizService.getMasterData, quizService), 12000, '同步每日答题题库');
    }
    if (typeof quizService.getUserData === 'function') {
      await requiredSync(callCb(quizService.getUserData, quizService), 12000, '同步每日答题进度');
    }
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止每日答题' };

    const mainMaster = QuizMasterUtils.getMainMaster && QuizMasterUtils.getMainMaster();
    if (!mainMaster) {
      return { status: 'skipped', summary: '当前暂无开放中的每日答题活动' };
    }

    const userQuiz = dao.UserQuizzes;
    if (!userQuiz) {
      return { status: 'skipped', summary: '尚未同步每日答题进度' };
    }

    const getCompactDay = (d) => (typeof d === 'string' ? d.substring(0, 8) : formatDayKey(d).replace(/-/g, ''));
    const startDayKey = formatDayKey(DateTimeUtils.getCurrentDate());
    const todayStr = getCompactDay(DateTimeUtils.getCurrentDate());
    const receiveDate = userQuiz.getReceiveDate ? String(userQuiz.getReceiveDate() || '') : '';
    if (receiveDate && receiveDate.substring(0, 8) >= todayStr) {
      return { status: 'skipped', summary: '今日每日答题已完成并领奖' };
    }

    const sceneUpdateDate = userQuiz.getSceneUpdateDate ? String(userQuiz.getSceneUpdateDate() || '') : '';
    const sceneId = userQuiz.getSceneId ? Number(userQuiz.getSceneId()) : 101;
    const isTodaySession = Boolean(sceneUpdateDate && sceneUpdateDate.substring(0, 8) >= todayStr);
    if (isTodaySession && sceneId === 401) {
      return { status: 'skipped', summary: '今日每日答题已完成' };
    }

    const checkQuizDayRollover = () => {
      if (startDayKey && typeof DateTimeUtils.getCurrentDate === 'function') {
        const curDayKey = formatDayKey(DateTimeUtils.getCurrentDate());
        return Boolean(curDayKey && curDayKey !== startDayKey);
      }
      return false;
    };

    let quizInfo = null;
    let drewNewQuiz = false;
    if (!isTodaySession || Number(userQuiz.getIsDecided()) === 0) {
      if (checkQuizDayRollover()) return { status: 'stopped', summary: '检测到跨日，已停止每日答题' };
      quizInfo = QuizMasterUtils.getNewQuiz([]);
      if (!quizInfo) {
        return { status: 'skipped', summary: '题库中暂无可用题目' };
      }
      checkWriteContext(options);
      const decRes = await withTimeout(
        writeCb(quizService.postDecisionQuiz, quizService, quizInfo.getQuizQuestionId()),
        12000,
        '抽取今日每日答题'
      );
      if (!isServiceReplyOk(decRes) || decRes.errStatus) throw new Error('抽取今日每日答题回执异常');
      await requiredSync(writeCb(quizService.postUpdateScene, quizService, 102), 10000, '进入答题状态');
      drewNewQuiz = true;
      await sleep(220);
    } else {
      quizInfo = QuizMasterUtils.getDetailMastersWithQuizQuestionIdy(userQuiz.getLastPlayQuestionId());
      if (!quizInfo) return {status:'skipped', summary:'当前题目未同步，已保留原答题进度'};
    }

    if (stopRequested) return { status: 'stopped', summary: '已按请求停止每日答题' };
    if (checkQuizDayRollover()) return { status: 'stopped', summary: '检测到跨日，已停止每日答题' };
    const alreadyAnsweredToday = !drewNewQuiz && isTodaySession && (sceneId === 201 || sceneId === 202 || sceneId === 301 || sceneId === 302);
    if (!alreadyAnsweredToday) {
      const rawAns = typeof quizInfo.getAnswerNo === 'function' ? Number(quizInfo.getAnswerNo()) : NaN;
      if (!Number.isSafeInteger(rawAns) || rawAns <= 0) {
        return { status: 'skipped', summary: '今日题目正确答案未知，已安全跳过（不盲目提交）' };
      }
      checkWriteContext(options);
      await requiredSync(writeCb(quizService.postUpdateScene, quizService, 201), 10000, '提交答题进度');
      const ansRes = await withTimeout(
        writeCb(quizService.postChoiceAnswer, quizService, quizInfo.getQuizQuestionId(), rawAns, true),
        12000,
        '提交每日答题正确答案'
      );
      if (!isServiceReplyOk(ansRes) || ansRes.errStatus) {
        throw new Error('提交每日答题答案未收到有效回执');
      }
      await sleep(220);
    }

    if (stopRequested) return { status: 'stopped', summary: '已按请求停止每日答题领奖' };
    if (checkQuizDayRollover()) return { status: 'stopped', summary: '检测到跨日，已停止每日答题领奖' };
    checkWriteContext(options);
    const recvRes = await withTimeout(
      writeCb(quizService.postReceive, quizService, mainMaster.getQuizId()),
      12000,
      '领取每日答题奖励'
    );
    if (!isServiceReplyOk(recvRes) || recvRes.errStatus) {
      throw new Error('每日答题领奖未收到有效回执，请在游戏内核对奖励');
    }
    await requiredSync(writeCb(quizService.postUpdateScene, quizService, 401), 10000, '完成今日答题').catch(() => {});
    if (typeof quizService.getUserData === 'function') {
      await requiredSync(callCb(quizService.getUserData, quizService), 10000, '刷新每日答题状态').catch(() => {});
    }
    refreshGlobalHeader();

    return {
      status: 'done',
      summary: '已完成今日每日答题（自动选择正确答案）并领取奖励',
    };
  }

  /**
   * Task: VIP Daily & Monthly Free Reward Claim (`runVipReward`)
   */
  async function runVipReward(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止 VIP 领奖' };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止 VIP 领奖' };
    closeSafePopups(false);
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, dao, UserUtils } = core;
    const vipService = Singleton[SingletonConst.SERVICE_VIP];
    const VIPMasterUtils = req('VIPMasterUtils');

    if (!vipService || !VIPMasterUtils || !UserUtils || typeof vipService.getVIPInfo !== 'function') {
      return { status: 'skipped', summary: 'VIP 服务模块未就绪' };
    }

    if (stopRequested) return { status: 'stopped', summary: '已按请求停止 VIP 领奖' };
    if (!dao.VipGroupMasters || dao.VipGroupMasters.length === 0) {
      if (typeof vipService.getMasterData === 'function') {
        await requiredSync(callCb(vipService.getMasterData, vipService), 12000, '同步 VIP 主数据');
      }
    }

    await requiredSync(callCb(vipService.getVIPInfo, vipService), 12000, '同步 VIP 领奖状态');
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止 VIP 领奖' };

    if (typeof VIPMasterUtils.isOpen === 'function' && !VIPMasterUtils.isOpen()) {
      return { status: 'skipped', summary: '当前 VIP 系统未开放' };
    }

    const userVip = typeof UserUtils.getUserVIPInfo === 'function' ? UserUtils.getUserVIPInfo() : null;
    if (!userVip) {
      return { status: 'skipped', summary: '尚未获取到 VIP 状态数据' };
    }

    const apMax = Number((GameConst && GameConst.MAX_AP) || 999);
    const curAp = safeCall(UserUtils.getUserBasicData(), 'getCurrentStamina', null);
    const bagStatus = getWeaponBagStatus(getCore());
    if (!options.allowApOverflow && (curAp === null || curAp >= apMax)) {
      return {
        status: 'skipped',
        summary: curAp === null ? '当前 AP 未知，已暂缓 VIP 领奖以防溢出' : `当前体力已满(${curAp}/${apMax})，已暂缓 VIP 领奖`,
      };
    }
    if (!bagStatus.known || bagStatus.full) {
      return {
        status: 'skipped',
        summary: !bagStatus.known ? '武器仓库容量未知，已暂缓 VIP 领奖' : `武器仓库已满(${bagStatus.owned}/${bagStatus.max})，已暂缓 VIP 领奖`,
      };
    }

    const claimedParts = [];

    if (typeof userVip.isAvailable === 'function' && userVip.isAvailable()) {
      if (typeof vipService.receive !== 'function') {
        return { status: 'skipped', summary: 'VIP 每日奖励领取接口不可用' };
      }
      checkWriteContext(options);
      const dailyRes = await withTimeout(writeCb(vipService.receive, vipService), 12000, '领取 VIP 每日奖励');
      if (!isServiceReplyOk(dailyRes) || dailyRes.errStatus) {
        throw new Error('VIP 每日奖励未收到有效回执，请在游戏内核对状态');
      }
      claimedParts.push('VIP 每日奖励');
      await requiredSync(callCb(vipService.getVIPInfo, vipService), 12000, '刷新 VIP 状态');
      await sleep(260);
    }

    if (stopRequested) {
      if (claimedParts.length > 0) refreshGlobalHeader();
      return {
        status: 'stopped',
        summary: claimedParts.length > 0 ? `已按请求停止，已领取：${claimedParts.join('、')}` : '已按请求停止 VIP 领奖',
      };
    }

    const freshVip = typeof UserUtils.getUserVIPInfo === 'function' ? UserUtils.getUserVIPInfo() : userVip;
    const monthlyId =
      typeof VIPMasterUtils.getUserMonthlyVIPId === 'function' ? VIPMasterUtils.getUserMonthlyVIPId() : null;
    if (
      monthlyId &&
      freshVip &&
      typeof VIPMasterUtils.getMonthlyNotReceivedReward === 'function' &&
      typeof freshVip.getMonthlyReceivedRewardIdList === 'function' &&
      typeof freshVip.getMyMonthlyEarnedPaidGem === 'function'
    ) {
      const notReceived = VIPMasterUtils.getMonthlyNotReceivedReward(
        monthlyId,
        freshVip.getMonthlyReceivedRewardIdList(monthlyId),
        freshVip.getMyMonthlyEarnedPaidGem(monthlyId)
      );
      if (Array.isArray(notReceived) && notReceived.length > 0) {
        if (typeof vipService.monthlyReceive !== 'function') {
          if (claimedParts.length > 0) {
            refreshGlobalHeader();
            return {
              status: 'partial',
              summary: `已领取：${claimedParts.join('、')}；月度 VIP 领取接口不可用`,
            };
          }
          return { status: 'skipped', summary: '月度 VIP 奖励领取接口不可用' };
        }
        checkWriteContext(options);
        try {
          const monthlyRes = await withTimeout(writeCb(vipService.monthlyReceive, vipService), 12000, '领取月度 VIP 奖励');
          if (!isServiceReplyOk(monthlyRes) || monthlyRes.errStatus) {
            throw new Error('月度 VIP 奖励未收到有效回执，请在游戏内核对状态');
          }
          claimedParts.push('月度 VIP 奖励');
          await sleep(240);
        } catch (err) {
          if (claimedParts.length > 0) {
            refreshGlobalHeader();
            return {
              status: 'unconfirmed',
              summary: `已领取：${claimedParts.join('、')}；月度 VIP 奖励领取未确认（${err && err.message ? err.message : '请求异常'}），请在游戏内核对`,
            };
          }
          throw err;
        }
      }
    }

    if (claimedParts.length === 0) {
      return { status: 'skipped', summary: '今日 VIP 每日及月度奖励已全部领取' };
    }

    await requiredSync(callCb(vipService.getVIPInfo, vipService), 10000, '刷新 VIP 领奖状态').catch(() => {});
    refreshGlobalHeader();
    return {
      status: 'done',
      summary: `已领取：${claimedParts.join('、')}`,
    };
  }

  function sweepReaders({ UserUtils, GameConst, ItemUtils }) {
    // Keep an unknown value distinct from zero. Never use a stage cost as the player balance.
    const count = x => {
      if (typeof x === 'string' && /^\d+$/.test(x.trim())) x = Number(x);
      return Number.isSafeInteger(x) && x >= 0 ? x : null;
    };
    const readAP = () => {
      const player = UserUtils.getUserBasicData();
      return count(safeCall(player, typeof player?.getCurrentStamina === 'function'
        ? 'getCurrentStamina' : 'getStamina', null));
    };
    const hasSkipTicketConst = Boolean(GameConst?.ITEM_TYPE?.SKIP != null && GameConst?.ITEM_ID?.QUEST_SKIP != null);
    const readInventory = () => {
      if (!hasSkipTicketConst) return null;
      if (!ItemUtils) return null;
      if (typeof ItemUtils.getUserItemByTypeAndId === 'function') {
        const item = ItemUtils.getUserItemByTypeAndId(GameConst.ITEM_TYPE.SKIP, GameConst.ITEM_ID.QUEST_SKIP);
        return item ? count(safeCall(item, 'getCount', null)) : 0;
      }
      if (typeof ItemUtils.getItemCountByTypeAndId === 'function') {
        return count(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.SKIP, GameConst.ITEM_ID.QUEST_SKIP));
      }
      return null;
    };
    const readTickets = () => {
      try { return readInventory(); } catch { return null; }
    };
    return { count, readAP, readTickets };
  }

  /**
   * Task: Event Daily Limited Quests Safe Skip (`runEventDailyQuests`)
   */
  async function runEventDailyQuests(options = {}) {
    if (stopRequested) return { status: 'skipped', summary: '已停止活动扫荡' };
    await ensureInGame();
    if (stopRequested) return { status: 'skipped', summary: '已停止活动扫荡' };
    closeSafePopups(false);
    const core = getCore();
    const { Singleton, SingletonConst, UserUtils } = core;
    const service = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
    const quests = req('EventQuestUtils');
    const masters = req('EventQuestMasterUtils');
    const eventMasters = req('EventMasterUtils');
    const dates = req('DateTimeUtils');
    const skip = summary => ({ status: 'skipped', summary });
    if (!service || !quests || !dates ||
        !['getQuestData', 'getUserData', 'getStageData', 'skipBattle'].every(k => typeof service[k] === 'function') ||
        typeof quests.getUserQuests !== 'function' || typeof quests.getStageRemainCount !== 'function' ||
        typeof dates.getCurrentDate !== 'function') {
      return skip('活动关卡或次数接口未就绪，请稍后刷新');
    }

    const { count, readAP, readTickets } = sweepReaders(core);

    const targetEventId = options.eventId !== undefined && options.eventId !== null && options.eventId !== '' && options.eventId !== 0
      ? count(options.eventId)
      : 0;
    if (targetEventId === null) return skip('所选活动标识无效');
    let targetWorldId = null;
    let worldIdAmbiguous = false;
    if (targetEventId > 0 && typeof eventMasters?.getMainMasterAvailable === 'function') {
      const avail = eventMasters.getMainMasterAvailable() || [];
      const matchedEv = avail.find(ev => count(safeCall(ev, 'getEventId', null)) === targetEventId);
      if (!matchedEv) return skip('所选活动未开放或已结束，已停止');
      targetWorldId = count(safeCall(matchedEv, 'getWorldId', null));
      if (targetWorldId !== null) {
        worldIdAmbiguous = avail.some(ev => {
          const eid = count(safeCall(ev, 'getEventId', null));
          const wid = count(safeCall(ev, 'getWorldId', null));
          return eid !== null && eid !== targetEventId && wid === targetWorldId;
        });
      }
    }

    const maxRunsCap = options.maxRuns !== undefined && options.maxRuns !== null && options.maxRuns !== '' && Number(options.maxRuns) !== 0
      ? count(options.maxRuns)
      : null;
    if (options.maxRuns !== undefined && options.maxRuns !== null && options.maxRuns !== '' && Number(options.maxRuns) !== 0 && !maxRunsCap) {
      return skip('本次扫荡次数上限无效');
    }

    const eventQuestModel = await requiredSync(callCb(service.getQuestData, service), 15000, '同步活动关卡数据');
    if (stopRequested) return skip('已停止活动扫荡');
    if (!eventQuestModel) return skip('未读到活动关卡，请刷新');
    Singleton[SingletonConst.EVENT_QUEST_DATA] = { eventQuestModel };
    await requiredSync(callCb(service.getUserData, service), 15000, '同步活动关卡次数记录');
    if (stopRequested) return skip('已停止活动扫荡');

    if (targetEventId > 0 && typeof eventMasters?.getMainMasterAvailable === 'function') {
      const availNow = eventMasters.getMainMasterAvailable() || [];
      if (!availNow.some(ev => count(safeCall(ev, 'getEventId', null)) === targetEventId)) {
        return skip('所选活动已关闭，已停止');
      }
      if (targetWorldId !== null) {
        worldIdAmbiguous =
          worldIdAmbiguous ||
          availNow.some(ev => {
            const eid = count(safeCall(ev, 'getEventId', null));
            const wid = count(safeCall(ev, 'getWorldId', null));
            return eid !== null && eid !== targetEventId && wid === targetWorldId;
          });
      }
    }

    const basic = UserUtils.getUserBasicData();
    const chosen = options.eventDeckId ?? options.deckId;
    const explicitDeck = Number(options.eventDeckId) > 0 || Number(options.deckId) > 0;
    if (explicitDeck && !isUsableSweepDeck(core, count(chosen), true)) return skip('所选扫荡队已失效，请重新选择');
    let deckId = count(chosen) || count(safeCall(basic, 'getDailyBulkSkipDeckId', null)) ||
      count(safeCall(basic, 'getMainDeckId', null));
    if (!isUsableSweepDeck(core, deckId, false)) {
      deckId = count(safeCall(basic, 'getMainDeckId', null));
    }
    if (!isUsableSweepDeck(core, deckId, false)) return skip('没有可用的扫荡编队');
    const reserve = count(options.apReserve ?? 0);
    if (reserve === null) return skip('AP 预留设置无效');
    let budget = readAP();
    if (budget === null) return skip('暂时读不到当前 AP，请回到主页刷新后重试');
    let ticketBudget = options.skipTicketBudgetExhausted ? 0 : readTickets();
    const runMaxSkipTickets = Math.max(0, Math.floor(Number(options.runMaxSkipTickets) || 0));
    if (ticketBudget !== null && runMaxSkipTickets > 0) {
      ticketBudget = Math.min(ticketBudget, runMaxSkipTickets);
    }
    const startDay = formatDayKey(dates.getCurrentDate());
    const cleared = new Map();
    for (const record of quests.getUserQuests() || []) {
      const id = count(safeCall(record, 'getStageId', null));
      if (id && count(safeCall(record, 'getClearCount', null)) > 0) cleared.set(id, record);
    }
    const stages = Array.isArray(eventQuestModel.stages) ? eventQuestModel.stages
      : [...cleared.keys()].map(id => masters?.getStageMaster?.(id)).filter(Boolean);
    const seen = new Set();
    const done = [];
    const reasons = new Set();
    let total = 0;
    let spent = 0;
    let ticketsSpent = 0;
    let stoppedByWindow = false;
    let unconfirmedSweep = false;
    for (const st of stages) {
      if (stopRequested) break;
      if (maxRunsCap && total >= maxRunsCap) break;
      if (startDay) {
        const curDay = formatDayKey(dates.getCurrentDate());
        if (curDay && curDay !== startDay) {
          reasons.add('已跨日，已停止扫荡');
          stoppedByWindow = true;
          break;
        }
      }
      if (targetEventId > 0 && typeof eventMasters?.getMainMasterAvailable === 'function') {
        const availLoop = eventMasters.getMainMasterAvailable() || [];
        const stillOpen = availLoop.some(ev => count(safeCall(ev, 'getEventId', null)) === targetEventId);
        if (!stillOpen) {
          reasons.add('活动已关闭，已停止扫荡');
          stoppedByWindow = true;
          break;
        }
      }
      const id = count(safeCall(st, 'getStageId', null));
      if (!id || seen.has(id) || !cleared.has(id)) continue;
      if (targetEventId > 0) {
        const stEventId = count(safeCall(st, 'getEventId', null));
        const stWorldId = count(safeCall(st, 'getWorldId', null));
        if (stEventId !== null) {
          if (stEventId !== targetEventId) continue;
          if (targetWorldId !== null && stWorldId !== null && stWorldId !== targetWorldId) continue;
        } else if (targetWorldId !== null && stWorldId !== null) {
          if (stWorldId !== targetWorldId) continue;
          if (worldIdAmbiguous) {
            reasons.add('多个活动共享同一世界 ID，无法唯一确认关卡归属');
            continue;
          }
        } else {
          reasons.add('无法确认关卡所属活动');
          continue;
        }
      }
      seen.add(id);
      if (!(count(safeCall(st, 'getMaxBattleCount', null)) > 0)) continue;
      if (total > 0) {
        await requiredSync(callCb(service.getUserData, service), 12000, '同步活动关卡次数');
        if (stopRequested) break;
      }
      let runs, cost;
      try {
        if (quests.isOpeningByStageId && !quests.isOpeningByStageId(id)) continue;
        const now = dates.getCurrentDate();
        if (st.getFromDate && st.getToDate && !dates.isDateInRange(now, st.getFromDate(), st.getToDate())) continue;
        if (st.getReleaseStartDate && st.getReleaseEndDate && st.getReleaseStartDate() && st.getReleaseEndDate()
            && !dates.isDateInRange(now, st.getReleaseStartDate(), st.getReleaseEndDate())) continue;
        runs = count(quests.getStageRemainCount(id));
        if (runs === null) { reasons.add('无法确认挑战次数'); continue; }
        if (!runs) continue;
        if (typeof quests.getAreaRemainCount === 'function' && typeof st.getAreaId === 'function') {
          const areaId = count(st.getAreaId());
          if (areaId) {
            const areaRem = count(quests.getAreaRemainCount(areaId));
            if (areaRem !== null) runs = Math.min(runs, areaRem);
            if (!runs) continue;
          }
        }
        const maxSkip = st.getMaxSkipCount ? count(st.getMaxSkipCount()) : 0;
        if (maxSkip === null) { reasons.add('无法确认扫荡上限'); continue; }
        if (maxSkip > 0) {
          const left = count(quests.getSkipRemainCount?.(id));
          if (left === null) { reasons.add('无法确认剩余扫荡次数'); continue; }
          runs = Math.min(runs, left);
        }
        if (!runs) continue;
        cost = count(safeCall(st, 'getStamina', null));
        if (cost === null) { reasons.add('单次 AP 未知'); continue; }
        if (options.onlyZeroAp && cost) { reasons.add('仅扫零 AP'); continue; }
      } catch { reasons.add('活动条件读取失败'); continue; }
      if (stopRequested) break;
      const detail = await withTimeout(callCb(service.getStageData, service, id), 12000, '读取活动关 #' + id);
      if (stopRequested) break;
      if (!validStageDetail(detail, id)) { reasons.add('活动关卡详情不匹配'); break; }
      const tickets = count(safeCall(detail, 'getSkipTicketCount', null));
      if (tickets === null) { reasons.add('无法确认扫荡券消耗'); continue; }
      if (tickets > 0 && options.allowSkipTickets !== true) {
        reasons.add('该关卡需要消耗扫荡券，请在「活动」页开启「允许使用扫荡券」，再点击「活动每日限次关」');
        continue;
      }
      if ((detail.isUnlockSkip && !detail.isUnlockSkip()) || (detail.isCanSkip && !detail.isCanSkip()) ||
          (detail.isPassSkipCondition && !detail.isPassSkipCondition(cleared.get(id)))) {
        reasons.add('关卡未满足扫荡条件'); continue;
      }
      if (typeof detail.getSkipRemainPlayCount === 'function') {
        const detailSkipRem = count(detail.getSkipRemainPlayCount(cleared.get(id)));
        if (detailSkipRem !== null) runs = Math.min(runs, detailSkipRem);
        if (!runs) { reasons.add('剩余扫荡次数为 0'); continue; }
      }
      if (tickets > 0) {
        const liveTickets = readTickets();
        if (liveTickets === null || ticketBudget === null) { reasons.add('无法确认扫荡券库存'); continue; }
        ticketBudget = Math.min(ticketBudget, liveTickets);
        runs = Math.min(runs, Math.floor(ticketBudget / tickets));
        if (!runs) { reasons.add('扫荡券不足'); continue; }
      }
      const current = readAP();
      if (current === null) { reasons.add('当前 AP 未知'); break; }
      budget = Math.min(budget, current);
      if (cost) runs = Math.min(runs, Math.floor(Math.max(0, budget - reserve) / cost));
      if (!runs) { reasons.add('预留后 AP 不足'); continue; }
      if (maxRunsCap) runs = Math.min(runs, Math.max(0, maxRunsCap - total));
      if (!runs) break;
      if (stopRequested) break;
      if (startDay) {
        const curDayBeforeSubmit = formatDayKey(dates.getCurrentDate());
        if (curDayBeforeSubmit && curDayBeforeSubmit !== startDay) {
          reasons.add('已跨日，已停止扫荡');
          stoppedByWindow = true;
          break;
        }
      }
      if (explicitDeck && (deckId !== count(chosen) || !isUsableSweepDeck(getCore(), count(chosen), true))) {
        reasons.add('指定扫荡队不可用，已停止'); break;
      }
      if (targetEventId > 0 && typeof eventMasters?.getMainMasterAvailable === 'function') {
        if (!eventMasters.getMainMasterAvailable().some(e => count(safeCall(e, 'getEventId', null)) === targetEventId)) {
          reasons.add('活动已关闭，已停止扫荡');
          stoppedByWindow = true;
          break;
        }
      }
      checkWriteContext(options);
      const preEventSkipBlock = getBlockedBattleStateReason(getCore());
      if (preEventSkipBlock) { reasons.add(preEventSkipBlock); break; }
      let result;
      try {
        result = await withTimeout(callCbCompat(service.skipBattle, service, [id, deckId, runs]), 15000, '扫荡活动关 #' + id);
      } catch (err) {
        reasons.add('扫荡未确认，已停止');
        unconfirmedSweep = true;
        break;
      }
      if (!isServiceReplyOk(result) || result.errStatus) {
        reasons.add('扫荡未确认，已停止');
        unconfirmedSweep = true;
        break;
      }
      total += runs;
      budget -= runs * cost;
      spent += runs * cost;
      if (tickets > 0) {
        ticketBudget -= runs * tickets;
        ticketsSpent += runs * tickets;
      }
      done.push((safeCall(st, 'getName', '') || '#' + id) + '×' + runs);
      if (stopRequested) break;
      await sleep(280);
    }
    if (total > 0 && !stopRequested) {
      await requiredSync(callCb(service.getUserData, service), 10000, '刷新活动关卡次数').catch(() => {});
    }
    if (stopRequested) reasons.add('已停止');
    const why = [...reasons].join('、');
    const status = (unconfirmedSweep || reasons.has('扫荡未确认，已停止')) ? 'unconfirmed' : (stopRequested || stoppedByWindow) ? 'stopped' : 'done';
    if (!total) return { status: status === 'done' ? 'skipped' : status, ticketsSpent: 0, ...(unconfirmedSweep ? { submittedUnknown: true } : {}), summary: why || '没有已通关且尚有次数的活动限次关' };
    refreshGlobalHeader();
    const ticketText = ticketsSpent > 0 ? '，用券 ' + ticketsSpent + ' 张' : '';
    return {
      status,
      ticketsSpent,
      ...(unconfirmedSweep ? { submittedUnknown: true } : {}),
      summary: '已扫荡 ' + total + ' 次，预计消耗 ' + spent + ' AP' + ticketText +
        (why ? '（' + why + '）' : ''),
      details: done.join('、'),
    };
  }

  // ==================== 14. ENCYCLOPEDIA & ACCOUNT ARCHIVE (READ-ONLY, PRIVACY-SAFE) ====================
  const RARITY_LABELS = { 1: 'N', 2: 'R', 3: 'SR', 4: 'SSR', 5: 'UR' };
  const STATUS_TYPE_LABELS = { 1: '物理', 2: '魔法', 3: '辅助', 4: '回复' };
  const WEAPON_TYPE_LABELS = {
    1: '剑',
    2: '斧槌',
    3: '特殊剑',
    4: '武具',
    5: '枪',
    6: '杖',
    7: '弓',
    8: '枪械',
    9: '魔具',
  };

  function safeCall(obj, fnName, fallback, ...args) {
    try {
      if (obj && typeof obj[fnName] === 'function') {
        const v = obj[fnName](...args);
        return v !== undefined && v !== null ? v : fallback;
      }
    } catch {}
    return fallback;
  }

  async function getWikiData() {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，请先登录进入游戏后再刷新百科');
    }
    const { dao, basic, GameConst, ItemUtils, Singleton, SingletonConst } = core;
    const DateTimeUtils = req('DateTimeUtils');
    const RingMasterUtils = req('RingMasterUtils');
    const RingUtils = req('RingUtils');
    const ResourceConstants = req('ResourceConstants');
    const snap = getSnapshot();
    if (!snap || !snap.ready || !snap.player) {
      throw new Error((snap && snap.place && snap.place.label) || '游戏基础数据尚未加载完成，请回到游戏主页稍候再刷新百科');
    }

    let assetHostUrl = '';
    let webLoader = null;
    try {
      const loader =
        Singleton[SingletonConst.ASSET_LOADER] ||
        Singleton.assetLoader ||
        Singleton['AssetLoader'];
      if (loader && typeof loader.getHostUrl === 'function') {
        assetHostUrl = String(loader.getHostUrl() || '');
      } else if (loader && loader._hostUrl) {
        assetHostUrl = String(loader._hostUrl);
      }
      if (assetHostUrl && !assetHostUrl.endsWith('/')) assetHostUrl += '/';
      webLoader = (loader && loader._loader) || loader || null;
    } catch {}
    const ICON_CONST = (ResourceConstants && ResourceConstants.ICON) || {};
    const ILLUST_CONST = (ResourceConstants && ResourceConstants.ILLUSTRATION) || {};
    const charIconPrefix = ICON_CONST.CHARACTER || 'image/character/icon/';
    const summonMainPrefix = ILLUST_CONST.SUMMON_DECK_MAIN || 'image/summon/deck/main/';
    const summonProfPrefix = ILLUST_CONST.SUMMON_PROFILE || 'image/summon/profile/';
    const summonIconPrefix = ICON_CONST.SUMMON || 'image/summon/icon/';
    const equipIconPrefix = ICON_CONST.EQUIPMENT || 'image/equipment/icon/';
    const itemIconPrefix = ICON_CONST.ITEM || 'image/item/icon/';
    const ensurePng = (p) => (/\.(png|jpg|jpeg|webp)(\?.*)?$/i.test(p) ? p : `${p}.png`);

    const resolveOfficialAssetUrl = (...relCandidates) => {
      if (!assetHostUrl) return '';
      for (const rel of relCandidates) {
        if (!rel) continue;
        const cleanRel = ensurePng(String(rel).replace(/^\/+/, ''));
        try {
          if (webLoader && typeof webLoader._convertToMD5Path === 'function' && typeof webLoader._makeRemoteUrl === 'function') {
            const fullKey = assetHostUrl + cleanRel;
            const hasManifestHit = webLoader._manifest && typeof webLoader._manifest.getManifestData === 'function'
              ? Boolean(webLoader._manifest.getManifestData(fullKey) || webLoader._manifest.getManifestData(cleanRel))
              : true;
            if (!hasManifestHit && relCandidates.length > 1) continue;
            const md5Path = webLoader._convertToMD5Path(fullKey);
            const finalUrl = webLoader._makeRemoteUrl(md5Path);
            if (finalUrl && /^https?:\/\//i.test(finalUrl)) return finalUrl;
          }
        } catch {}
      }
      const first = relCandidates.find(Boolean);
      return first ? `${assetHostUrl}${ensurePng(String(first).replace(/^\/+/, ''))}` : '';
    };

    try {
      if (!dao.RingEffectListMasters || !dao.RingEffectListMasters.length) {
        await ensureRingMasterData(core).catch(() => {});
      }
    } catch {}

    const now = DateTimeUtils && DateTimeUtils.getCurrentDate ? DateTimeUtils.getCurrentDate() : null;
    const inRelease = (m) => {
      if (!DateTimeUtils || !now) return true;
      try {
        if (typeof m.getReleaseStartDate === 'function' && typeof m.getReleaseEndDate === 'function') {
          return DateTimeUtils.isDateInRange(now, m.getReleaseStartDate(), m.getReleaseEndDate());
        }
      } catch {}
      return true;
    };

    const hasUserCharacters = Array.isArray(dao.UserCharacters);
    const hasUserSummons = Array.isArray(dao.UserSummons);
    const hasUserEquipments = Array.isArray(dao.UserEquipments);
    const hasUserItems = Array.isArray(dao.UserItems);
    const hasItemUtils = Boolean(ItemUtils && typeof ItemUtils.getItemCountByTypeAndId === 'function');

    const ownedCharMap = new Map();
    for (const uc of dao.UserCharacters || []) {
      const id = safeCall(uc, 'getCharacterId', 0);
      if (id) {
        ownedCharMap.set(id, {
          level: Number(safeCall(uc, 'getLevel', 1)),
          exceedLimit: Number(safeCall(uc, 'getExceedLimit', 0)),
          rarityUp: Number(safeCall(uc, 'getRarityUp', 0)),
        });
      }
    }
    const ownedSummonMap = new Map();
    for (const us of dao.UserSummons || []) {
      const id = safeCall(us, 'getSummonId', 0);
      if (id) {
        ownedSummonMap.set(id, {
          level: Number(safeCall(us, 'getLevel', 1)),
          exceedLimit: Number(safeCall(us, 'getExceedLimit', 0)),
          skillLevel: Number(safeCall(us, 'getSkillLevel', 1)),
        });
      }
    }
    const equipMasterRarityMap = new Map();
    for (const em of dao.EquipmentMainMasters || []) {
      const eid = safeCall(em, 'getEquipmentId', 0);
      if (eid) equipMasterRarityMap.set(eid, Number(safeCall(em, 'getRarity', 0)));
    }
    const ownedEquipCountMap = new Map();
    let totalUserEquips = 0;
    const equipRarityCounts = { 1: 0, 2: 0, 3: 0, 4: 0 };
    for (const ue of dao.UserEquipments || []) {
      const id = safeCall(ue, 'getEquipmentId', 0);
      if (!id) continue;
      totalUserEquips++;
      ownedEquipCountMap.set(id, (ownedEquipCountMap.get(id) || 0) + 1);
      const r = equipMasterRarityMap.get(id) || 0;
      if (equipRarityCounts[r] !== undefined) equipRarityCounts[r]++;
    }

    const characters = [];
    const charByRarity = { 1: { owned: 0, total: 0 }, 2: { owned: 0, total: 0 }, 3: { owned: 0, total: 0 }, 4: { owned: 0, total: 0 } };
    const charByAttr = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    const ssrTodoChars = [];

    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const EventBoostGroupMasterUtils = req('EventBoostGroupMasterUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const SummonMasterUtils = req('SummonMasterUtils');
    const EquipmentMasterUtils = req('EquipmentMasterUtils');
    const ExchangeMasterUtils = req('ExchangeMasterUtils');
    const ItemMasterUtils = req('ItemMasterUtils');

    for (const cm of dao.CharacterMainMasters || []) {
      if (!cm || !inRelease(cm)) continue;
      const id = safeCall(cm, 'getCharacterId', 0);
      if (!id) continue;
      const rarity = Number(safeCall(cm, 'getRarity', 0));
      const attrCode = Number(safeCall(cm, 'getAttribute', 0));
      const weaponType = Number(safeCall(cm, 'getWeaponType1', 0));
      const weaponType2 = Number(safeCall(cm, 'getWeaponType2', 0));
      const weaponTypes = [weaponType, weaponType2].filter((x, idx, arr) => x > 0 && arr.indexOf(x) === idx);
      const statusType = Number(safeCall(cm, 'getStatusType', 0));
      const name = safeCall(cm, 'getName', `魂友 #${id}`);
      const ownedInfo = ownedCharMap.get(id) || null;
      const owned = hasUserCharacters ? Boolean(ownedInfo) : null;
      if (charByRarity[rarity]) {
        charByRarity[rarity].total++;
        if (owned) charByRarity[rarity].owned++;
      }
      if (owned && charByAttr[attrCode] !== undefined) charByAttr[attrCode]++;
      if (owned && rarity >= 4 && ownedInfo.level < 80) {
        ssrTodoChars.push({ id, name, attr: ATTR_NAMES[attrCode] || '无', level: ownedInfo.level, exceedLimit: ownedInfo.exceedLimit });
      }
      let pTotal = 0, pHp = 0, pAtk = 0, pMatk = 0, pSpd = 0;
      try {
        const m = owned
          ? (CharacterUtils && CharacterUtils.getCharacterByCharacterId && CharacterUtils.getCharacterByCharacterId(id))
          : (CharacterUtils && CharacterUtils.getMaxStatusCharacterModel && CharacterUtils.getMaxStatusCharacterModel(id));
        if (m) {
          pTotal = Number(safeCall(m, 'getTotalStatus', 0));
          pHp = Number(safeCall(m, 'getHp', 0));
          pAtk = Number(safeCall(m, 'getAtkPhysics', 0));
          pMatk = Number(safeCall(m, 'getAtkMagic', 0));
          pSpd = Number(safeCall(m, 'getSpd', 0));
        }
      } catch {}
      characters.push({
        id,
        name,
        rarity,
        rarityLabel: RARITY_LABELS[rarity] || `R${rarity}`,
        attrCode,
        attr: ATTR_NAMES[attrCode] || '无',
        weaponType,
        weaponType2,
        weaponTypes,
        weaponLabel: weaponTypes.map((w) => WEAPON_TYPE_LABELS[w]).filter(Boolean).join(' / '),
        statusType,
        statusTypeLabel: STATUS_TYPE_LABELS[statusType] || '',
        owned,
        level: ownedInfo ? ownedInfo.level : 0,
        exceedLimit: ownedInfo ? ownedInfo.exceedLimit : 0,
        total: pTotal,
        hp: pHp,
        atk: pAtk,
        matk: pMatk,
        spd: pSpd,
        iconPath: resolveOfficialAssetUrl(`${charIconPrefix}${id}.png`),
      });
    }
    characters.sort((a, b) => Number(b.owned) - Number(a.owned) || b.rarity - a.rarity || b.level - a.level || b.id - a.id);

    const summons = [];
    const summonByRarity = { 1: { owned: 0, total: 0 }, 2: { owned: 0, total: 0 }, 3: { owned: 0, total: 0 }, 4: { owned: 0, total: 0 } };
    const summonByAttr = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    const ssrTodoSummons = [];

    for (const sm of dao.SummonMainMasters || []) {
      if (!sm || !inRelease(sm)) continue;
      const id = safeCall(sm, 'getSummonId', 0);
      if (!id) continue;
      const rarity = Number(safeCall(sm, 'getRarity', 0));
      const attrCode = Number(safeCall(sm, 'getAttribute', 0));
      const name = safeCall(sm, 'getName', `神器 #${id}`);
      const ownedInfo = ownedSummonMap.get(id) || null;
      const owned = hasUserSummons ? Boolean(ownedInfo) : null;
      if (summonByRarity[rarity]) {
        summonByRarity[rarity].total++;
        if (owned) summonByRarity[rarity].owned++;
      }
      if (owned && summonByAttr[attrCode] !== undefined) summonByAttr[attrCode]++;
      if (owned && rarity >= 4 && ownedInfo.level < 80) {
        ssrTodoSummons.push({ id, name, attr: ATTR_NAMES[attrCode] || '无', level: ownedInfo.level, exceedLimit: ownedInfo.exceedLimit });
      }
      let sTotal = 0, sHp = 0, sAtk = 0, sMatk = 0, sSpd = 0;
      try {
        const m = owned
          ? (SummonUtils && SummonUtils.getSummonBySummonId && SummonUtils.getSummonBySummonId(id))
          : (SummonUtils && SummonUtils.getMaxStatusSummonModel && SummonUtils.getMaxStatusSummonModel(id));
        if (m) {
          sTotal = Number(safeCall(m, 'getTotalStatus', 0));
          sHp = Number(safeCall(m, 'getHp', 0));
          sAtk = Number(safeCall(m, 'getAtkPhysics', 0));
          sMatk = Number(safeCall(m, 'getAtkMagic', 0));
          sSpd = Number(safeCall(m, 'getSpd', 0));
        }
      } catch {}
      summons.push({
        id,
        name,
        rarity,
        rarityLabel: RARITY_LABELS[rarity] || `R${rarity}`,
        attrCode,
        attr: ATTR_NAMES[attrCode] || '无',
        owned,
        level: ownedInfo ? ownedInfo.level : 0,
        exceedLimit: ownedInfo ? ownedInfo.exceedLimit : 0,
        total: sTotal,
        hp: sHp,
        atk: sAtk,
        matk: sMatk,
        spd: sSpd,
        iconPath: resolveOfficialAssetUrl(`${summonMainPrefix}${id}.png`, `${summonProfPrefix}${id}.png`, `${summonIconPrefix}${id}.png`),
      });
    }
    summons.sort((a, b) => Number(b.owned) - Number(a.owned) || b.rarity - a.rarity || b.level - a.level || b.id - a.id);

    const equipments = [];
    for (const em of dao.EquipmentMainMasters || []) {
      if (!em) continue;
      const id = safeCall(em, 'getEquipmentId', 0);
      if (!id) continue;
      const rarity = Number(safeCall(em, 'getRarity', 0));
      const attrCode = Number(safeCall(em, 'getAttribute', 0));
      const weaponType = Number(safeCall(em, 'getWeaponType', 0));
      const eqType = Number(safeCall(em, 'getEquipmentType', 1));
      const iconName = safeCall(em, 'getIconName', '') || String(id);
      const rawOwnedCount = ownedEquipCountMap.get(id) || 0;
      const ownedCount = hasUserEquipments ? rawOwnedCount : null;
      equipments.push({
        id,
        name: safeCall(em, 'getName', `武器 #${id}`),
        rarity,
        rarityLabel: RARITY_LABELS[rarity] || `R${rarity}`,
        attrCode,
        attr: ATTR_NAMES[attrCode] || '无',
        weaponType,
        weaponLabel: WEAPON_TYPE_LABELS[weaponType] || '',
        isAwake: GameConst.EQUIPMENT_TYPE && eqType === GameConst.EQUIPMENT_TYPE.AWAKE,
        owned: hasUserEquipments ? rawOwnedCount > 0 : null,
        ownedCount,
        iconPath: resolveOfficialAssetUrl(`${equipIconPrefix}${iconName}`),
      });
    }
    equipments.sort((a, b) => Number(b.owned === true) - Number(a.owned === true) || b.rarity - a.rarity || (b.ownedCount || 0) - (a.ownedCount || 0) || b.id - a.id);

    const ringEffects = [];
    const ringBookStats = { total: 0, byGroup: { 1: 0, 2: 0, 3: 0, 4: 0 } };
    let ownedHighRankAbilities = 0;
    try {
      for (const rm of (RingMasterUtils && RingMasterUtils.getMainMasters ? RingMasterUtils.getMainMasters() : []) || []) {
        const cnt = hasItemUtils ? Number(ItemUtils.getItemCountByTypeAndId(rm.getItemType(), rm.getItemId()) || 0) : 0;
        ringBookStats.total += cnt;
        const gt = rm.getRingGroupType ? rm.getRingGroupType() : 4;
        ringBookStats.byGroup[gt] = (ringBookStats.byGroup[gt] || 0) + cnt;
      }
      const charGroupMap = buildRingEffectGroupMap(core, GameConst.UNIT_TYPE.CHARACTER);
      const sumGroupMap = buildRingEffectGroupMap(core, GameConst.UNIT_TYPE.SUMMON);
      const seenRing = new Set();
      for (const em of dao.RingEffectListMasters || []) {
        const eid = safeCall(em, 'getRingEffectId', 0);
        const itype = Number(safeCall(em, 'getRingItemType', 0));
        const iid = Number(safeCall(em, 'getRingItemId', 0));
        const key = `${eid}:${itype}`;
        if (!eid || seenRing.has(key)) continue;
        seenRing.add(key);
        const isSummon = itype === GameConst.ITEM_TYPE.SUMMON_RING_ABILITY;
        const rank = Number(safeCall(em, 'getRingRank', 1));
        const name = formatRingEffectName(RingUtils, GameConst, em, eid);
        const ownedCount = itype && iid && hasItemUtils ? Number(ItemUtils.getItemCountByTypeAndId(itype, iid) || 0) : null;
        if (ownedCount !== null && ownedCount > 0 && rank >= 3) ownedHighRankAbilities += ownedCount;
        const gType = (isSummon ? sumGroupMap[eid] : charGroupMap[eid]) || charGroupMap[eid] || sumGroupMap[eid] || 4;
        ringEffects.push({
          id: eid,
          unitScope: isSummon ? 'summon' : 'character',
          unitLabel: isSummon ? '神器' : '魂友',
          groupType: gType,
          groupLabel: RING_GROUP_LABELS[gType] || '其他',
          rank,
          name,
          ownedCount,
        });
      }
      ringEffects.sort((a, b) => (b.ownedCount || 0) - (a.ownedCount || 0) || b.rank - a.rank || a.id - b.id);
    } catch {}

    const items = [];
    const userItemCountMap = new Map();
    for (const ui of dao.UserItems || []) {
      const cnt = Number(safeCall(ui, 'getCount', 0));
      if (cnt <= 0) continue;
      const key = `${safeCall(ui, 'getItemType', 0)}:${safeCall(ui, 'getItemId', 0)}`;
      userItemCountMap.set(key, (userItemCountMap.get(key) || 0) + cnt);
    }
    for (const im of dao.ItemMainMasters || []) {
      const id = safeCall(im, 'getItemId', 0);
      const itype = Number(safeCall(im, 'getItemType', 0));
      if (!id) continue;
      if (
        itype === GameConst.ITEM_TYPE.RING_ABILITY ||
        itype === GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY ||
        itype === GameConst.ITEM_TYPE.SUMMON_RING_ABILITY
      ) {
        continue;
      }
      const count = hasUserItems ? (userItemCountMap.get(`${itype}:${id}`) || 0) : null;
      const name = safeCall(im, 'getName', '');
      if (!name) continue;
      const iconName = safeCall(im, 'getIconName', '');
      items.push({
        id,
        itemType: itype,
        name,
        description: safeCall(im, 'getDescription', '') || safeCall(im, 'getText', ''),
        count,
        iconPath: iconName ? resolveOfficialAssetUrl(`${itemIconPrefix}${iconName}`) : '',
      });
    }
    items.sort((a, b) => Number((b.count || 0) > 0) - Number((a.count || 0) > 0) || (b.count || 0) - (a.count || 0) || a.id - b.id);

    const freeGem = hasItemUtils
      ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0)
      : null;
    const paidGem = hasItemUtils
      ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0)
      : null;
    const equipMaxCount = Number(safeCall(basic, 'getEquipmentMaxCount', 0));
    const p = snap.player || {};
    const b = snap.badges || {};

    // Compute exact remaining free Crave Stones obtainable across currently open & playable game sources
    const freeGemSummary = (() => {
      const isFreeGemType = (tp) => Number(tp) === 2 || Number(tp) === 4; // FREE_GEM=2, BALANCE_GEM=4
      const inWindow = (m) => {
        if (!m) return false;
        if (!inRelease(m)) return false;
        if (DateTimeUtils && now && typeof m.getFromDate === 'function' && typeof m.getToDate === 'function') {
          const fd = m.getFromDate();
          const td = m.getToDate();
          if ((fd || td) && !DateTimeUtils.isDateInRange(now, fd, td)) return false;
        }
        return true;
      };
      const sumRewardMap = (rows, idGetter = 'getRewardId') => {
        const m = new Map();
        for (const r of rows || []) {
          if (!isFreeGemType(safeCall(r, 'getItemType', 0))) continue;
          const rid = safeCall(r, idGetter, 0);
          const cnt = Number(safeCall(r, 'getCount', 0));
          if (rid && cnt > 0) m.set(rid, (m.get(rid) || 0) + cnt);
        }
        return m;
      };
      const sources = [];
      let totalGems = 0;
      let claimableNowGems = 0;
      const pushSrc = (category, label, countText, gems, claimableNow = false) => {
        const g = Math.max(0, Math.round(Number(gems) || 0));
        if (g <= 0) return;
        totalGems += g;
        if (claimableNow) claimableNowGems += g;
        sources.push({ category, label, countText, gems: g, claimableNow });
      };

      // 1) Unread Stories (detailed by category)
      const storyCounts = (b && b.unreadStoryCounts) || {};
      const storyDefs = [
        ['character', '魂友剧情（含未持有酒馆第1话）'],
        ['summon', '神器剧情（含未持有酒馆第1话）'],
        ['main', '主线剧情未读'],
        ['side', '支线剧情未读'],
        ['event', '活动剧情未读'],
      ];
      for (const [k, lbl] of storyDefs) {
        const c = Number(storyCounts[k] || 0);
        if (c > 0) pushSrc('剧情挖矿', lbl, `${c} 篇 × 50`, c * 50, true);
      }

      // 2) Main Story vs Regular Side/SP Quests (strictly open worlds & areas only)
      try {
        const qClearGems = sumRewardMap(dao.QuestClearRewardMasters);
        const qAchGems = sumRewardMap(dao.QuestAchieveMasters, 'getAchieveId');
        const worldMap = new Map();
        for (const w of dao.QuestWorldMasters || []) {
          if (!inWindow(w)) continue;
          const wid = safeCall(w, 'getWorldId', 0);
          if (wid) worldMap.set(wid, w);
        }
        const areaSet = new Set();
        for (const a of dao.QuestAreaMasters || []) {
          if (!inWindow(a)) continue;
          const aid = safeCall(a, 'getAreaId', 0);
          if (aid) areaSet.add(aid);
        }
        const uqMap = new Map();
        for (const uq of dao.UserRegularQuests || []) {
          const sid = safeCall(uq, 'getStageId', 0);
          if (sid) uqMap.set(sid, uq);
        }
        const WT = (GameConst && GameConst.WORLD_TYPE) || { STORY_QUEST: 1, SP_QUEST: 2, SIDE_QUEST: 3, SERIES_SIDE_QUEST: 6 };
        let mainFirstCnt = 0;
        let mainFirstGems = 0;
        let mainAchCnt = 0;
        let mainAchGems = 0;
        let otherFirstCnt = 0;
        let otherFirstGems = 0;
        let otherAchCnt = 0;
        let otherAchGems = 0;

        for (const st of dao.QuestStageMasters || []) {
          if (!inWindow(st)) continue;
          const wid = safeCall(st, 'getWorldId', 0);
          const aid = safeCall(st, 'getAreaId', 0);
          const world = worldMap.get(wid);
          if (!world) continue;
          if (areaSet.size > 0 && !areaSet.has(aid)) continue;
          const wType = Number(safeCall(world, 'getWorldType', 0));
          // Only count actual playable quest worlds (Story, SP/Daily, Side, Series Side)
          if (![WT.STORY_QUEST, WT.SP_QUEST, WT.SIDE_QUEST, WT.SERIES_SIDE_QUEST].includes(wType)) continue;
          const isMain = wType === WT.STORY_QUEST;

          const sid = safeCall(st, 'getStageId', 0);
          const uq = uqMap.get(sid);
          const cleared = uq && Number(safeCall(uq, 'getClearCount', 0)) > 0;
          if (!cleared) {
            const g = qClearGems.get(safeCall(st, 'getClearRewardId', 0)) || 0;
            if (g > 0) {
              if (isMain) { mainFirstCnt++; mainFirstGems += g; }
              else { otherFirstCnt++; otherFirstGems += g; }
            }
          }
          const achPairs = [
            [safeCall(st, 'getAchieveId1', 0), uq && Boolean(safeCall(uq, 'getIsClearMission1', false))],
            [safeCall(st, 'getAchieveId2', 0), uq && Boolean(safeCall(uq, 'getIsClearMission2', false))],
            [safeCall(st, 'getAchieveId3', 0), uq && Boolean(safeCall(uq, 'getIsClearMission3', false))],
          ];
          for (const [aidItem, done] of achPairs) {
            if (aidItem && !done) {
              const g = qAchGems.get(aidItem) || 0;
              if (g > 0) {
                if (isMain) { mainAchCnt++; mainAchGems += g; }
                else { otherAchCnt++; otherAchGems += g; }
              }
            }
          }
        }
        pushSrc('主线关卡', '主线未首通奖励', `${mainFirstCnt} 关`, mainFirstGems, false);
        pushSrc('主线关卡', '主线未满星成就', `${mainAchCnt} 项`, mainAchGems, false);
        pushSrc('常驻支线/日常', '支线与训练关未首通奖励', `${otherFirstCnt} 关`, otherFirstGems, false);
        pushSrc('常驻支线/日常', '支线与训练关未满星成就', `${otherAchCnt} 项`, otherAchGems, false);
      } catch {}

      // 3) Currently Open Event Quests ONLY (strictly filter by open event worldIds!)
      const openEventWorldIds = new Set();
      try {
        const EventUtils = req('EventUtils');
        const allEvs = EventMasterUtils && EventMasterUtils.getEventMasters ? EventMasterUtils.getEventMasters() : (dao.EventMainMasters || []);
        for (const ev of allEvs || []) {
          const isOpen = EventUtils && typeof EventUtils.isOpenEvent === 'function'
            ? EventUtils.isOpenEvent(ev)
            : inWindow(ev);
          if (!isOpen) continue;
          const wid = safeCall(ev, 'getWorldId', 0);
          if (wid) openEventWorldIds.add(wid);
        }
      } catch {}

      if (openEventWorldIds.size > 0) {
        try {
          const eqClearGems = sumRewardMap(dao.EventQuestClearRewardMasters);
          const eqAchGems = sumRewardMap(dao.EventQuestAchieveMasters, 'getAchieveId');
          const ueqMap = new Map();
          for (const uq of dao.UserEventQuests || []) {
            const sid = safeCall(uq, 'getStageId', 0);
            if (sid) ueqMap.set(sid, uq);
          }
          let evFirstCnt = 0;
          let evFirstGems = 0;
          let evAchCnt = 0;
          let evAchGems = 0;
          for (const st of dao.EventQuestStageMasters || []) {
            if (!openEventWorldIds.has(safeCall(st, 'getWorldId', 0))) continue;
            if (!inWindow(st)) continue;
            const sid = safeCall(st, 'getStageId', 0);
            const uq = ueqMap.get(sid);
            const cleared = uq && Number(safeCall(uq, 'getClearCount', 0)) > 0;
            if (!cleared) {
              const g = eqClearGems.get(safeCall(st, 'getClearRewardId', 0)) || 0;
              if (g > 0) {
                evFirstCnt++;
                evFirstGems += g;
              }
            }
            const achPairs = [
              [safeCall(st, 'getAchieveId1', 0), uq && Boolean(safeCall(uq, 'getIsClearMission1', false))],
              [safeCall(st, 'getAchieveId2', 0), uq && Boolean(safeCall(uq, 'getIsClearMission2', false))],
              [safeCall(st, 'getAchieveId3', 0), uq && Boolean(safeCall(uq, 'getIsClearMission3', false))],
            ];
            for (const [aid, done] of achPairs) {
              if (aid && !done) {
                const g = eqAchGems.get(aid) || 0;
                if (g > 0) {
                  evAchCnt++;
                  evAchGems += g;
                }
              }
            }
          }
          pushSrc('限时活动', '当前活动关卡未首通奖励', `${evFirstCnt} 关`, evFirstGems, false);
          pushSrc('限时活动', '当前活动关卡未满星成就', `${evAchCnt} 项`, evAchGems, false);
        } catch {}
      }

      // 4) Regular & Active Event RAID First Clear (strictly released / open only)
      try {
        const rGems = sumRewardMap(dao.RaidClearRewardMasters);
        const urMap = new Map();
        for (const ur of dao.UserRegularRaids || []) {
          const sid = safeCall(ur, 'getStageId', 0);
          if (sid) urMap.set(sid, ur);
        }
        let rCnt = 0;
        let rTotal = 0;
        for (const st of dao.RaidStageMasters || []) {
          if (!inWindow(st)) continue;
          const ur = urMap.get(safeCall(st, 'getStageId', 0));
          if (!ur || safeCall(ur, 'getIsUnreleased', false)) continue;
          if (Number(safeCall(ur, 'getTotalClearCount', 0)) > 0) continue;
          const g = rGems.get(safeCall(st, 'getFirstClearRewardId', 0)) || 0;
          if (g > 0) {
            rCnt++;
            rTotal += g;
          }
        }
        pushSrc('RAID 首通', '常驻 RAID 未首通奖励', `${rCnt} 关`, rTotal, false);

        if (openEventWorldIds.size > 0) {
          const erGems = sumRewardMap(dao.EventRaidClearRewardMasters);
          const uerMap = new Map();
          for (const ur of dao.UserEventRaids || []) {
            const sid = safeCall(ur, 'getStageId', 0);
            if (sid) uerMap.set(sid, ur);
          }
          let erCnt = 0;
          let erTotal = 0;
          for (const st of dao.EventRaidStageMasters || []) {
            if (!openEventWorldIds.has(safeCall(st, 'getWorldId', 0))) continue;
            if (!inWindow(st)) continue;
            const ur = uerMap.get(safeCall(st, 'getStageId', 0));
            if (ur && Number(safeCall(ur, 'getTotalClearCount', 0)) > 0) continue;
            const g = erGems.get(safeCall(st, 'getFirstClearRewardId', 0)) || 0;
            if (g > 0) {
              erCnt++;
              erTotal += g;
            }
          }
          pushSrc('RAID 首通', '当前活动 RAID 未首通奖励', `${erCnt} 关`, erTotal, false);
        }
      } catch {}

      // 5) Missions (strictly use UserMissions + native isReceived / isReceivable / active date window!)
      try {
        const mGems = sumRewardMap(dao.MissionRewardMasters);
        let claimCnt = 0;
        let claimGems = 0;
        let todoCnt = 0;
        let todoGems = 0;
        for (const um of dao.UserMissions || []) {
          try {
            const mm = um.mainMaster;
            const dm = um.detailMaster;
            if (!mm || !dm) continue;
            if (DateTimeUtils && now) {
              if (!DateTimeUtils.isDateInRange(now, safeCall(mm, 'getFromDate', ''), safeCall(mm, 'getToDate', ''))) continue;
              if (!DateTimeUtils.isDateInRange(now, safeCall(dm, 'getReleaseStartDate', ''), safeCall(dm, 'getReleaseEndDate', ''))) continue;
            }
            if (typeof um.isReceived === 'function' && um.isReceived()) continue;
            const g = mGems.get(safeCall(dm, 'getRewardId', 0)) || 0;
            if (g <= 0) continue;
            if (typeof um.isReceivable === 'function' && um.isReceivable()) {
              claimCnt++;
              claimGems += g;
            } else {
              todoCnt++;
              todoGems += g;
            }
          } catch {}
        }
        pushSrc('任务奖励', '已完成可立即领取任务', `${claimCnt} 项`, claimGems, true);
        pushSrc('任务奖励', '当前进行中未完成任务', `${todoCnt} 项`, todoGems, false);
      } catch {}

      return { totalGems, claimableNowGems, sources };
    })();

    const accountFingerprint = computeAccountFingerprint(basic);
    const account = {
      accountFingerprint,
      name: p.name || '导师',
      level: p.level || 1,
      ap: p.ap || 0,
      maxAp: p.maxAp || 0,
      bp: p.bp || 0,
      maxBp: p.maxBp || 5,
      gold: p.gold || 0,
      freeGem,
      paidGem,
      totalGem: freeGem !== null && paidGem !== null ? freeGem + paidGem : null,
      freeGemSummary,
      skipTickets: p.skipTickets || 0,
      apPotions: p.apPotions || 0,
      bpPotions: p.bpPotions || 0,
      joinedGuild: Boolean(b.joinedGuild),
      unreadStories: Number(b.unreadStories || 0),
      unreadStoryGems: Number(b.unreadStoryGems || 0),
      inventoryKnown: {
        characters: hasUserCharacters,
        summons: hasUserSummons,
        equipments: hasUserEquipments,
        items: hasUserItems,
        itemUtils: hasItemUtils,
      },
      charOwned: hasUserCharacters ? characters.filter((c) => c.owned === true).length : null,
      charTotal: characters.length,
      charByRarity,
      charByAttr,
      summonOwned: hasUserSummons ? summons.filter((s) => s.owned === true).length : null,
      summonTotal: summons.length,
      summonByRarity,
      summonByAttr,
      equipOwnedCount: hasUserEquipments ? totalUserEquips : null,
      equipMaxCount,
      equipRarityCounts,
      ringBooksTotal: hasItemUtils ? ringBookStats.total : null,
      ringBooksByGroup: ringBookStats.byGroup,
      ownedHighRankAbilities: hasItemUtils ? ownedHighRankAbilities : null,
      ssrTodoChars: ssrTodoChars.sort((a, b) => a.level - b.level).slice(0, 12),
      ssrTodoSummons: ssrTodoSummons.sort((a, b) => a.level - b.level).slice(0, 12),
    };

    // 7. Active Events & Exchanges Overview
    const activeEvents = [];
    try {
      const availEvs = (EventMasterUtils && EventMasterUtils.getMainMasterAvailable ? EventMasterUtils.getMainMasterAvailable() : []) || [];
      for (const ev of availEvs) {
        const eventId = safeCall(ev, 'getEventId', 0);
        const boostUnits = [];
        try {
          const fm = EventMasterUtils.getFeatureMaster && EventMasterUtils.getFeatureMaster(eventId);
          const bgId = fm && fm.getBoostGroupId && fm.getBoostGroupId();
          if (bgId && EventBoostGroupMasterUtils) {
            const seenU = new Set();
            for (const g of EventBoostGroupMasterUtils.getEventBoostGroupMasters(bgId) || []) {
              for (const u of EventBoostGroupMasterUtils.getEventBoostUnitGroupMasters(g.getBoostUnitGroupId()) || []) {
                const tType = u.getTargetType();
                const tId = u.getTargetId();
                const uk = `${tType}:${tId}`;
                if (seenU.has(uk)) continue;
                seenU.add(uk);
                if (tType === GameConst.UNIT_TYPE.CHARACTER) {
                  const cm = CharacterMasterUtils && CharacterMasterUtils.getMainMaster(tId);
                  boostUnits.push({
                    kind: 'character',
                    id: tId,
                    name: safeCall(cm, 'getName', `魂友 #${tId}`),
                    owned: ownedCharMap.has(tId),
                  });
                } else if (tType === GameConst.UNIT_TYPE.SUMMON) {
                  const sm = SummonMasterUtils && SummonMasterUtils.getMainMaster(tId);
                  boostUnits.push({
                    kind: 'summon',
                    id: tId,
                    name: safeCall(sm, 'getName', `神器 #${tId}`),
                    owned: ownedSummonMap.has(tId),
                  });
                }
              }
            }
          }
        } catch {}
        activeEvents.push({
          eventId,
          name: safeCall(ev, 'getName', `活动 #${eventId}`),
          toDate: safeCall(ev, 'getToDate', '') || safeCall(ev, 'getEndDate', ''),
          boostUnits: boostUnits.slice(0, 30),
        });
      }
    } catch {}

    const exchanges = [];
    try {
      const exMains = (ExchangeMasterUtils && ExchangeMasterUtils.getMainMasters ? ExchangeMasterUtils.getMainMasters() : (dao.ExchangeMainMasters || [])) || [];
      const historyMap = new Map();
      for (const h of dao.UserExchangeHistories || []) {
        const lid = safeCall(h, 'getListId', 0);
        if (lid) historyMap.set(lid, Number(safeCall(h, 'getCount', 0) || safeCall(h, 'getExchangeCount', 0)));
      }
      for (const ex of exMains) {
        if (!ex) continue;
        const fromD = safeCall(ex, 'getFromDate', '');
        const toD = safeCall(ex, 'getToDate', '');
        if (DateTimeUtils && now && fromD && toD) {
          try {
            if (!DateTimeUtils.isDateInRange(now, fromD, toD)) continue;
          } catch {}
        }
        const exId = safeCall(ex, 'getExchangeId', 0);
        if (!exId) continue;
        const details = (dao.ExchangeDetailMasters || [])
          .filter((d) => safeCall(d, 'getExchangeId', 0) === exId)
          .map((d) => {
            const listId = safeCall(d, 'getListId', 0);
            const limit = Number(safeCall(d, 'getLimitCount', 0) || safeCall(d, 'getExchangeLimit', 0));
            const used = historyMap.get(listId) || 0;
            const remain = limit > 0 ? Math.max(0, limit - used) : -1;
            const costId = safeCall(d, 'getCostItemId', 0);
            const costType = safeCall(d, 'getCostItemType', 0);
            const costCount = Number(safeCall(d, 'getCostCount', 0));
            const skuId = Number(safeCall(d, 'getSkuId', 0) || 0);
            const costMaster = costId && ItemMasterUtils ? ItemMasterUtils.getMainMaster(costId) : null;
            const costName = safeCall(costMaster, 'getName', '');
            const IT = (GameConst && GameConst.ITEM_TYPE) || {};
            const isGemCost = Boolean(
              (IT.FREE_GEM != null && Number(costType) === Number(IT.FREE_GEM)) ||
              (IT.PAID_GEM != null && Number(costType) === Number(IT.PAID_GEM)) ||
              (IT.BALANCE_GEM != null && Number(costType) === Number(IT.BALANCE_GEM)) ||
              /(神絆石|神绊石|原神石|ジェム)/i.test(costName)
            );
            const isPaidCost = Boolean(
              skuId !== 0 ||
              (IT.PAID_GEM != null && Number(costType) === Number(IT.PAID_GEM)) ||
              /(有償|有偿|課金|课金|DMMポイント)/i.test(costName)
            );
            const itemName = safeCall(d, 'getName', `商品 #${listId}`);
            let highlightTag = '';
            if (/原神石|神絆石|ジェム/.test(itemName)) highlightTag = '必换·神绊石';
            else if (/ガチャチケット|召喚チケット|チケット/.test(itemName)) highlightTag = '必换·抽卡券';
            else if (/限界突破|突破|覚醒|虹の|神器/.test(itemName)) highlightTag = '必换·突破素材';
            else if (/AP回復|BP回復|RP回復|スキップ/.test(itemName)) highlightTag = '推荐·药水券';
            return {
              listId,
              name: itemName,
              limit,
              used,
              remain,
              costType: Number(costType || 0),
              costId: Number(costId || 0),
              skuId,
              isGemCost,
              isPaidCost,
              costName,
              costCount,
              ownedCost: costType && costId && hasItemUtils ? Number(ItemUtils.getItemCountByTypeAndId(costType, costId) || 0) : null,
              highValue: Boolean(highlightTag),
              highlightTag,
            };
          })
          .filter((x) => x.remain !== 0)
          .sort((a, b) => Number(b.highValue) - Number(a.highValue) || a.listId - b.listId);
        if (details.length > 0) {
          exchanges.push({
            exchangeId: exId,
            name: safeCall(ex, 'getName', `交换所 #${exId}`),
            toDate: toD,
            items: details.slice(0, 30),
          });
        }
      }
    } catch {}

    // 8. Pieces Warehouse + Breakthrough-Ready Checklist (specific pieces ONLY!)
    const pieces = [];
    const breakthroughReady = [];
    try {
      const charExMap = new Map();
      for (const e of dao.CharacterExceedLimitMasters || []) {
        const k = `${safeCall(e, 'getExceedLimitType', 0)}:${Number(safeCall(e, 'getExceedLimit', 0))}`;
        charExMap.set(k, e);
      }
      const sumExMap = new Map();
      for (const e of dao.SummonExceedLimitMasters || []) {
        const k = `${safeCall(e, 'getExceedLimitType', 0)}:${Number(safeCall(e, 'getExceedLimit', 0))}`;
        sumExMap.set(k, e);
      }

      for (const up of dao.UserPieces || []) {
        const count = Number(safeCall(up, 'getCount', 0));
        if (count <= 0) continue;
        const pid = safeCall(up, 'getPieceId', 0);
        const uType = Number(safeCall(up, 'getUnitType', 0));
        if (!pid) continue;
        let kind = 'other';
        let kindLabel = '其他';
        let name = `碎片 #${pid}`;
        let ownedUnit = false;
        let iconPath = '';
        if (uType === GameConst.UNIT_TYPE.CHARACTER || (CharacterMasterUtils && CharacterMasterUtils.getMainMaster(pid))) {
          const cm = CharacterMasterUtils && CharacterMasterUtils.getMainMaster(pid);
          kind = 'character';
          kindLabel = '魂友碎片';
          name = safeCall(cm, 'getName', name);
          ownedUnit = ownedCharMap.has(pid);
          iconPath = resolveOfficialAssetUrl(`${charIconPrefix}${pid}.png`);
          if (ownedUnit && cm) {
            const info = ownedCharMap.get(pid);
            const curEx = Number(info.exceedLimit || 0);
            const maxEx = CharacterMasterUtils && CharacterMasterUtils.getMaxExceedLimit ? Number(CharacterMasterUtils.getMaxExceedLimit(pid) || 4) : 4;
            if (curEx < maxEx) {
              const nextM = charExMap.get(`${safeCall(cm, 'getExceedLimitType', 0)}:${curEx + 1}`);
              const needPiece = nextM ? Number(safeCall(nextM, 'getExceedLimitPiece', 0)) : 0;
              const price = nextM ? Number(safeCall(nextM, 'getExceedLimitPrice', 0)) : 0;
              if (needPiece > 0 && count >= needPiece) {
                const attrCode = Number(safeCall(cm, 'getAttribute', 0));
                breakthroughReady.push({
                  kind: 'character',
                  kindLabel: '魂友',
                  id: pid,
                  name,
                  rarity: Number(safeCall(cm, 'getRarity', 0)),
                  rarityLabel: RARITY_LABELS[safeCall(cm, 'getRarity', 0)] || '',
                  attr: ATTR_NAMES[attrCode] || '无',
                  attrCode,
                  iconPath,
                  curEx,
                  maxEx,
                  ownedPieces: count,
                  needPieces: needPiece,
                  price,
                });
              }
            }
          }
        } else if (uType === GameConst.UNIT_TYPE.SUMMON || (SummonMasterUtils && SummonMasterUtils.getMainMaster(pid))) {
          const sm = SummonMasterUtils && SummonMasterUtils.getMainMaster(pid);
          kind = 'summon';
          kindLabel = '神器碎片';
          name = safeCall(sm, 'getName', name);
          ownedUnit = ownedSummonMap.has(pid);
          iconPath = resolveOfficialAssetUrl(`${summonMainPrefix}${pid}.png`, `${summonProfPrefix}${pid}.png`, `${summonIconPrefix}${pid}.png`);
          if (ownedUnit && sm) {
            const info = ownedSummonMap.get(pid);
            const curEx = Number(info.exceedLimit || 0);
            const maxEx = SummonMasterUtils && SummonMasterUtils.getMaxExceedLimit ? Number(SummonMasterUtils.getMaxExceedLimit(pid) || 4) : 4;
            if (curEx < maxEx) {
              const nextM = sumExMap.get(`${safeCall(sm, 'getExceedLimitType', 0)}:${curEx + 1}`);
              const needPiece = nextM ? Number(safeCall(nextM, 'getExceedLimitPiece', 0)) : 0;
              const price = nextM ? Number(safeCall(nextM, 'getExceedLimitPrice', 0)) : 0;
              if (needPiece > 0 && count >= needPiece) {
                const attrCode = Number(safeCall(sm, 'getAttribute', 0));
                breakthroughReady.push({
                  kind: 'summon',
                  kindLabel: '神器',
                  id: pid,
                  name,
                  rarity: Number(safeCall(sm, 'getRarity', 0)),
                  rarityLabel: RARITY_LABELS[safeCall(sm, 'getRarity', 0)] || '',
                  attr: ATTR_NAMES[attrCode] || '无',
                  attrCode,
                  iconPath,
                  curEx,
                  maxEx,
                  ownedPieces: count,
                  needPieces: needPiece,
                  price,
                });
              }
            }
          }
        } else if (EquipmentMasterUtils) {
          const em = (dao.EquipmentMainMasters || []).find((e) => safeCall(e, 'getGroupId', 0) === pid || safeCall(e, 'getEquipmentId', 0) === pid);
          if (em) {
            kind = 'equipment';
            kindLabel = '武器碎片';
            name = safeCall(em, 'getName', name);
            ownedUnit = ownedEquipCountMap.has(safeCall(em, 'getEquipmentId', 0));
            const iconName = safeCall(em, 'getIconName', '');
            if (iconName) iconPath = resolveOfficialAssetUrl(`${equipIconPrefix}${iconName}`);
          }
        }
        pieces.push({ id: pid, kind, kindLabel, name, count, ownedUnit, iconPath });
      }
      pieces.sort((a, b) => b.count - a.count || a.id - b.id);
      breakthroughReady.sort((a, b) => b.rarity - a.rarity || b.ownedPieces - a.ownedPieces);
    } catch {}

    let weaponPieces = [];
    try { weaponPieces = weaponCatalog(core, discoverWeaponQuestAreas(core), true); } catch { /* 专武表加载中时保留其他图鉴 */ }

    return {
      assetHostUrl,
      account,
      characters,
      summons,
      equipments,
      ringEffects,
      items: items.slice(0, 800),
      activeEvents,
      exchanges: exchanges.slice(0, 30),
      pieces,
      weaponPieces,
      breakthroughReady,
    };
  }

  function locateWikiTarget() {
    const core = getCore();
    if (!core.ready || !core.scene || !core.basic) throw new Error('请先在此账号进入游戏');
    const candidates = walkSceneComponents(core.scene, (name, c, node) =>
      c.enabled !== false && node.activeInHierarchy !== false && node.opacity !== 0 &&
      /^(?:Simple)?(?:Character|Summon|Equipment)Detail(?:Popup2?|View)$|^Unit(?:Character|Summon|Equipment)FortifyDetailLayer$|^(?:InventoryEquipmentDetailLayer|UnitEquipmentStatusMaxDetailPopup)$/.test(name));
    // Popups cover the underlying enhancement page. Never guess from a list icon.
    const top = candidates.filter(x => /Popup/.test(x.name));
    const targets = new Map();
    for (const {name,comp} of (top.length ? top : candidates)) {
      const kind = name.includes('Equipment') ? 'equipment' : name.includes('Summon') ? 'summon' : 'character';
      const getter = {character:'getCharacterId',summon:'getSummonId',equipment:'getEquipmentId'}[kind];
      let model = comp._model || comp.basicInformation?._icon?._model || comp._icon?._model;
      if (kind === 'equipment' && !model) {
        const cd = comp._equipmentCd || comp._selectedCd;
        try { if (cd) model = req('EquipmentUtils')?.getEquipment(cd); } catch {}
      }
      const id = Number(safeCall(model?.userData, getter, 0) || safeCall(model, getter, 0) ||
        safeCall(model?.mainMaster, getter, 0));
      if (Number.isSafeInteger(id) && id > 0) targets.set(kind + ':' + id, {kind,id});
    }
    if (targets.size !== 1) throw new Error('请在对应账号单独打开魂友、神器或武器详情后重试');
    return targets.values().next().value;
  }

  function weaponPanel(model, isOwnedStats = false) {
    if (!model) return null;
    const panel = { isOwnedStats };
    for (const [key, method] of Object.entries({
      level:'getLevel', evolution:'getEvolutionCount', hp:'getHp', atk:'getAtkPhysics',
      matk:'getAtkMagic', def:'getDefPhysics', mdef:'getDefMagic', spd:'getSpd',
      mind:'getMind', crit:'getCritical', total:'getTotalStatus'
    })) {
      const value = safeCall(['level','evolution'].includes(key) ? model.userData : model, method, null);
      panel[key] = value != null && Number.isFinite(Number(value)) ? Number(value) : null;
    }
    return panel;
  }

  function weaponPreview(utils, id, owned) {
    let max = null;
    try { max = utils?.getMaxStatusEquipmentModel?.(id); } catch {}
    const final = weaponPanel(max);
    const stages = [];
    if (final?.level > 0) {
      const cap = safeCall(max.userData, 'getExceedLimit', null);
      if (cap != null && Number.isInteger(final.evolution) && final.evolution <= 20 && utils.createEquipment) {
        for (let step = 0; step < final.evolution; step++) {
          try {
            const ref = weaponPanel(utils.createEquipment(id, final.level, 1, cap, step));
            if (ref?.level === final.level && ref.evolution === step) stages.push(ref);
          } catch {}
        }
      }
      stages.push(final);
    }
    return { stats: weaponPanel(owned, true) || final, evolutionStats: stages };
  }

  async function getWikiDetail(kind, id) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { dao, Singleton, SingletonConst } = core;
    const numId = Number(id || 0);
    const CharacterUtils = req('CharacterUtils');
    const SummonUtils = req('SummonUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const SummonMasterUtils = req('SummonMasterUtils');
    const EquipmentMasterUtils = req('EquipmentMasterUtils');
    const AbilityMasterUtils = req('AbilityMasterUtils');
    const ResourceConstants = req('ResourceConstants');

    let assetHostUrl = '';
    let webLoader = null;
    try {
      const loader = Singleton[SingletonConst.ASSET_LOADER] || Singleton.assetLoader || Singleton.AssetLoader;
      assetHostUrl = String(loader?.getHostUrl?.() || loader?._hostUrl || '');
      if (assetHostUrl && !assetHostUrl.endsWith('/')) assetHostUrl += '/';
      webLoader = (loader && loader._loader) || loader || null;
    } catch {}
    const ICON_CONST = (ResourceConstants && ResourceConstants.ICON) || {};
    const ILLUST_CONST = (ResourceConstants && ResourceConstants.ILLUSTRATION) || {};
    const resolveDetailAssetUrl = (...relCandidates) => {
      if (!assetHostUrl) return '';
      const ensurePngLocal = (p) => (/\.(png|jpg|jpeg|webp)(\?.*)?$/i.test(p) ? p : `${p}.png`);
      for (const rel of relCandidates) {
        if (!rel) continue;
        const cleanRel = ensurePngLocal(String(rel).replace(/^\/+/, ''));
        try {
          if (webLoader && typeof webLoader._convertToMD5Path === 'function' && typeof webLoader._makeRemoteUrl === 'function') {
            const fullKey = assetHostUrl + cleanRel;
            const hasManifestHit = webLoader._manifest && typeof webLoader._manifest.getManifestData === 'function'
              ? Boolean(webLoader._manifest.getManifestData(fullKey) || webLoader._manifest.getManifestData(cleanRel))
              : true;
            if (!hasManifestHit && relCandidates.length > 1) continue;
            const md5Path = webLoader._convertToMD5Path(fullKey);
            const finalUrl = webLoader._makeRemoteUrl(md5Path);
            if (finalUrl && /^https?:\/\//i.test(finalUrl)) return finalUrl;
          }
        } catch {}
      }
      const first = relCandidates.find(Boolean);
      return first ? `${assetHostUrl}${ensurePngLocal(String(first).replace(/^\/+/, ''))}` : '';
    };

    const collectPortraitAssets = (kind, id, owned) => {
      if (!assetHostUrl || !id) return [];
      const key = kind.toUpperCase();
      const prefix = ILLUST_CONST[key] || 'image/' + kind + '/stand/';
      const types = ResourceConstants?.STAND_IMAGE_TYPE || {};
      const homeForm = Number(safeCall(owned, 'getHomeSettingFormId', 0));
      const ids = [id];
      if (Number.isSafeInteger(homeForm) && homeForm > 0 && homeForm !== id) ids.push(homeForm);
      const candidates = [];
      // Stand assets use unit/form ID + two-digit image type, unlike profile thumbnails.
      for (const [type, suffix, label] of [
        ['FULL', '03', '完整立绘'], ['EFFECT', '02', '特效立绘'],
        ['SIMPLE', '01', '普通立绘'], ['BUST_UP', '04', '半身立绘'],
      ]) {
        for (const unit of ids) {
          const code = String(types[type] ?? suffix).padStart(2, '0');
          candidates.push([unit === id ? label : '主页' + label, prefix + unit + code + '.png']);
        }
      }
      const profile = ILLUST_CONST[key + '_PROFILE'] || 'image/' + kind + '/profile/';
      candidates.push(['档案图', profile + id + '.png']);
      const deck = kind === 'summon' ? ILLUST_CONST.SUMMON_DECK_MAIN : ILLUST_CONST.CHARACTER_DECK;
      if (deck) candidates.push(['编队图', deck + id + '.png']);
      const portraits = [];
      const seen = new Set();
      for (const [label, path] of candidates) {
        const rel = path.replace(/^\/+/, '');
        const full = assetHostUrl + rel;
        let url = full;
        let known;
        try {
          const manifest = webLoader?._manifest;
          if (typeof manifest?.getManifestData === 'function') {
            known = Boolean(manifest.getManifestData(full) || manifest.getManifestData(rel));
          }
          if (webLoader?._convertToMD5Path && webLoader?._makeRemoteUrl) {
            const resolved = webLoader._makeRemoteUrl(webLoader._convertToMD5Path(full));
            if (/^https:\/\//i.test(resolved)) url = resolved;
          }
        } catch {}
        if (!seen.has(url)) {
          seen.add(url);
          portraits.push({ label, url, known });
        }
      }
      const verified = portraits.filter(p => p.known);
      return (verified.length ? verified : portraits).map(({ label, url }) => ({ label, url }));
    };

    const formatSkillDesc = (rawDesc, effectMaster, attackRange) => {
      if (!rawDesc) return '';
      let text = String(rawDesc);
      if (text.includes('{') && AbilityMasterUtils && typeof AbilityMasterUtils.getTextFormatValueMap === 'function' && effectMaster) {
        try {
          const map = AbilityMasterUtils.getTextFormatValueMap(text, effectMaster, attackRange || 1);
          if (map && typeof map === 'object') {
            for (const [k, v] of Object.entries(map)) {
              if (v !== undefined && v !== null) {
                text = text.split(`{${k}}`).join(String(v));
              }
            }
          }
        } catch {}
      }
      const rangeMap = { 1: '近距離', 2: '中距離', 3: '遠距離' };
      text = text
        .replace(/\{attackType\.\d+\}/g, '攻撃')
        .replace(/\{attackRange\}/g, rangeMap[attackRange] || '近距離')
        .replace(/\{category\}/g, 'スキル')
        .replace(/\{target\.\d+\}/g, '敵')
        .replace(/\{[a-zA-Z0-9_.]+\}/g, '');
      return text.replace(/\/{2,}/g, '/').replace(/^\/|\/$/g, '').trim();
    };

    let wikiIdx = window.__CS_WIKI_IDX__;
    if (!wikiIdx || wikiIdx.daoRef !== dao) {
      const abilityMainById = new Map();
      for (const a of dao.AbilityMainMasters || []) {
        const id = safeCall(a, 'getAbilityId', 0);
        if (id) abilityMainById.set(id, a);
      }
      const abilityTopEffById = new Map();
      for (const e of dao.AbilityEffectMasters || []) {
        const id = safeCall(e, 'getAbilityId', 0);
        if (!id) continue;
        const prev = abilityTopEffById.get(id);
        if (!prev || Number(safeCall(e, 'getLevel', 0)) > Number(safeCall(prev, 'getLevel', 0))) {
          abilityTopEffById.set(id, e);
        }
      }
      const skillMainById = new Map();
      for (const s of dao.SkillMainMasters || []) {
        const id = safeCall(s, 'getSkillId', 0);
        if (id) skillMainById.set(id, s);
      }
      const skillTopEffById = new Map();
      for (const e of dao.SkillEffectMasters || []) {
        const id = safeCall(e, 'getSkillId', 0);
        if (!id) continue;
        const prev = skillTopEffById.get(id);
        if (!prev || Number(safeCall(e, 'getLevel', 0)) > Number(safeCall(prev, 'getLevel', 0))) {
          skillTopEffById.set(id, e);
        }
      }
      const fieldTopById = new Map();
      for (const f of dao.SummonFieldEffectMasters || []) {
        const id = safeCall(f, 'getFieldEffectId', 0);
        if (!id) continue;
        const prev = fieldTopById.get(id);
        if (!prev || Number(safeCall(f, 'getLevel', 0)) > Number(safeCall(prev, 'getLevel', 0))) {
          fieldTopById.set(id, f);
        }
      }
      const eqAbGroupById = new Map();
      for (const g of dao.EquipmentAbilityGroupMasters || []) {
        const gid = safeCall(g, 'getAbilityGroupId', 0);
        if (!gid) continue;
        if (!eqAbGroupById.has(gid)) eqAbGroupById.set(gid, []);
        eqAbGroupById.get(gid).push(g);
      }
      wikiIdx = { daoRef: dao, abilityMainById, abilityTopEffById, skillMainById, skillTopEffById, fieldTopById, eqAbGroupById };
      Object.defineProperty(window, '__CS_WIKI_IDX__', {
        value: wikiIdx,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }

    const getAbilityText = (abId, attackRange = 1) => {
      if (!abId) return null;
      const am = wikiIdx.abilityMainById.get(abId);
      if (!am) return null;
      const topEff = wikiIdx.abilityTopEffById.get(abId);
      const rawDesc =
        (topEff && (safeCall(topEff, 'getDescription', '') || safeCall(topEff, 'getText', ''))) ||
        safeCall(am, 'getDescription', '') ||
        '';
      return {
        name: safeCall(am, 'getName', `能力 #${abId}`),
        description: formatSkillDesc(rawDesc, topEff, attackRange),
      };
    };

    const getSkillText = (skId, attackRange = 1) => {
      if (!skId) return null;
      const sm = wikiIdx.skillMainById.get(skId);
      if (!sm) return null;
      const topEff = wikiIdx.skillTopEffById.get(skId);
      const rawDesc =
        (topEff && (safeCall(topEff, 'getDescription', '') || safeCall(topEff, 'getText', ''))) ||
        safeCall(sm, 'getDescription', '') ||
        '';
      return {
        name: safeCall(sm, 'getName', `技能 #${skId}`),
        description: formatSkillDesc(rawDesc, topEff, attackRange),
      };
    };

    if (kind === 'character') {
      const mm = CharacterMasterUtils ? CharacterMasterUtils.getMainMaster(numId) : null;
      if (!mm) throw new Error('未找到该魂友数据');
      const ownedModel = CharacterUtils && CharacterUtils.getCharacterByCharacterId ? CharacterUtils.getCharacterByCharacterId(numId) : null;
      let model = ownedModel;
      if (!model) {
        try {
          model = CharacterUtils && CharacterUtils.getMaxStatusCharacterModel ? CharacterUtils.getMaxStatusCharacterModel(numId) : null;
        } catch {}
      }
      const attackRange = Number(safeCall(mm, 'getNature', 1) || 1);

      const stats = model
        ? {
            isOwnedStats: Boolean(ownedModel),
            level: Number(safeCall(model.userData, 'getLevel', 1)),
            hp: Number(safeCall(model, 'getHp', 0)),
            atk: Number(safeCall(model, 'getAtkPhysics', 0)),
            matk: Number(safeCall(model, 'getAtkMagic', 0)),
            def: Number(safeCall(model, 'getDefPhysics', 0)),
            mdef: Number(safeCall(model, 'getDefMagic', 0)),
            spd: Number(safeCall(model, 'getSpd', 0)),
            mind: Number(safeCall(model, 'getMind', 0)),
            total: Number(safeCall(model, 'getTotalStatus', 0)),
          }
        : null;

      const skills = [];
      const pushUniqueSkill = (kindLabel, obj) => {
        if (!obj || !obj.name) return;
        const normName = String(obj.name).trim();
        const normDesc = String(obj.description || '').trim();
        if (!normName) return;
        if (!skills.some((s) => s.name === normName && s.description === normDesc)) {
          skills.push({ kind: kindLabel, name: normName, description: normDesc });
        }
      };

      const extractSkillFromModel = (mObj, fallbackKind) => {
        if (!mObj || typeof mObj !== 'object') return;
        const mMaster = mObj.mainMaster || mObj.master || null;
        const mEff = mObj.effectMaster || mObj.effect || null;
        const abId = Number(
          safeCall(mObj, 'getAbilityId', 0) ||
          safeCall(mMaster, 'getAbilityId', 0) ||
          safeCall(mObj, 'getSkillId', 0) ||
          safeCall(mMaster, 'getSkillId', 0) ||
          0
        );
        const directName =
          safeCall(mObj, 'getName', '') ||
          safeCall(mMaster, 'getName', '') ||
          '';
        const directDesc =
          safeCall(mObj, 'getDescription', '') ||
          safeCall(mEff, 'getDescription', '') ||
          safeCall(mEff, 'getText', '') ||
          safeCall(mMaster, 'getDescription', '') ||
          safeCall(mMaster, 'getText', '') ||
          '';
        const ct = Number(
          safeCall(mObj, 'getCoolTime', 0) ||
          safeCall(mMaster, 'getCoolTime', 0) ||
          safeCall(mEff, 'getCoolTime', 0) ||
          safeCall(mObj, 'getRecastTurn', 0) ||
          safeCall(mMaster, 'getRecastTurn', 0) ||
          0
        );
        let obj = null;
        if (directName) {
          obj = { name: directName, description: formatSkillDesc(directDesc, mEff, attackRange) };
        } else if (abId) {
          obj = getAbilityText(abId, attackRange) || getSkillText(abId, attackRange);
        }
        if (!obj || !obj.name) return;
        const ctTag = ct > 0 ? `（CT ${ct}）` : '';
        pushUniqueSkill(fallbackKind, {
          name: `${obj.name}${ctTag}`,
          description: obj.description,
        });
      };

      const resolveAnySkillById = (sid) => {
        const idNum = Number(sid || 0);
        if (!idNum) return null;
        return getAbilityText(idNum, attackRange) || getSkillText(idNum, attackRange);
      };

      // 1) 普通攻击
      pushUniqueSkill('普通攻击', resolveAnySkillById(safeCall(mm, 'getNormalAbilityId', 0)));

      // 2) 神绊技能 / 必杀技（兼容多种主表与运行时模型命名）
      const burstGetters = [
        'getBurstAbilityId',
        'getBurstSkillId',
        'getCraveAbilityId',
        'getCraveSkillId',
        'getBraveAbilityId',
        'getBraveSkillId',
        'getSpecialAbilityId',
        'getSpAbilityId',
        'getUltimateAbilityId',
        'getFinishAbilityId',
      ];
      for (const fn of burstGetters) {
        pushUniqueSkill('神绊技能', resolveAnySkillById(safeCall(mm, fn, 0)));
      }
      if (mm && mm._data && typeof mm._data === 'object') {
        for (const [k, v] of Object.entries(mm._data)) {
          if (/(?:burst|crave|brave|special|sp_?ability|ultimate)/i.test(k) && /id$/i.test(k) && Number(v) > 0) {
            pushUniqueSkill('神绊技能', resolveAnySkillById(v));
          }
        }
      }
      if (model) {
        for (const prop of [
          'burstAbilityModel',
          'burstModel',
          'burstSkillModel',
          'craveAbilityModel',
          'craveSkillModel',
          'braveAbilityModel',
          'specialAbilityModel',
          'spAbilityModel',
        ]) {
          try {
            if (model[prop]) extractSkillFromModel(model[prop], '神绊技能');
          } catch {}
        }
      }

      // 3) 主动技能（兼容 Ability1/2/3、Skill1/2/3、Group 表及 CharacterModel 数组属性）
      const activeGetters = [
        'getAbility1Id',
        'getAbility2Id',
        'getAbility3Id',
        'getActiveAbility1Id',
        'getActiveAbility2Id',
        'getActiveAbility3Id',
        'getCommandAbility1Id',
        'getCommandAbility2Id',
        'getSkill1Id',
        'getSkill2Id',
        'getSkill3Id',
      ];
      for (const fn of activeGetters) {
        pushUniqueSkill('主动技', resolveAnySkillById(safeCall(mm, fn, 0)));
      }
      if (mm && mm._data && typeof mm._data === 'object') {
        for (const [k, v] of Object.entries(mm._data)) {
          if (/^(?:active_?|command_?)?(?:ability|skill)_?[1-4]_?id$/i.test(k) && Number(v) > 0) {
            pushUniqueSkill('主动技', resolveAnySkillById(v));
          }
        }
      }
      const sgId = safeCall(mm, 'getSkillGroupId', 0);
      if (sgId) {
        for (const sg of (dao.CharacterSkillGroupMasters || []).filter((x) => safeCall(x, 'getSkillGroupId', 0) === sgId)) {
          pushUniqueSkill('主动技', resolveAnySkillById(safeCall(sg, 'getSkillId', 0) || safeCall(sg, 'getAbilityId', 0)));
        }
      }
      const abgId = safeCall(mm, 'getAbilityGroupId', 0);
      if (abgId) {
        const abGroupList = dao.CharacterAbilityGroupMasters || dao.AbilityGroupMasters || [];
        for (const ag of abGroupList.filter((x) => safeCall(x, 'getAbilityGroupId', 0) === abgId)) {
          const aid = safeCall(ag, 'getAbilityId', 0) || safeCall(ag, 'getSkillId', 0);
          const abType = Number(safeCall(ag, 'getAbilityType', 0) || safeCall(ag, 'getType', 0));
          const label = abType === 2 || /burst|crave/i.test(String(safeCall(ag, 'getCategory', ''))) ? '神绊技能' : '主动技';
          pushUniqueSkill(label, resolveAnySkillById(aid));
        }
      }
      for (const tblName of ['CharacterAbilityMasters', 'CharacterSkillMasters']) {
        const rows = dao[tblName];
        if (!Array.isArray(rows)) continue;
        for (const row of rows) {
          if (safeCall(row, 'getCharacterId', 0) !== numId) continue;
          const aid = safeCall(row, 'getAbilityId', 0) || safeCall(row, 'getSkillId', 0);
          pushUniqueSkill('主动技', resolveAnySkillById(aid));
        }
      }
      if (model) {
        const listProps = [
          'abilityModels',
          'activeAbilityModels',
          'activeModels',
          'skillModels',
          'commandAbilityModels',
          'battleAbilityModels',
          'actionAbilityModels',
        ];
        for (const prop of listProps) {
          try {
            const arr = model[prop];
            if (Array.isArray(arr)) {
              for (const item of arr) {
                const isBurst = Boolean(
                  safeCall(item, 'isBurst', false) ||
                  safeCall(item, 'isCrave', false) ||
                  safeCall(item, 'isSpecial', false) ||
                  (item && item.mainMaster && (safeCall(item.mainMaster, 'isBurst', false) || safeCall(item.mainMaster, 'isCrave', false)))
                );
                extractSkillFromModel(item, isBurst ? '神绊技能' : '主动技');
              }
            }
          } catch {}
        }
        // Dynamic reflection fallback on CharacterModel for any other skill/ability properties
        try {
          const seenKeys = new Set([
            'passiveModels', 'normalAbilityModel', 'userData', 'mainMaster',
            ...listProps,
          ]);
          const proto = Object.getPrototypeOf(model);
          const propNames = [
            ...Object.keys(model),
            ...(proto ? Object.getOwnPropertyNames(proto) : []),
          ];
          for (const key of propNames) {
            if (seenKeys.has(key)) continue;
            if (!/(?:ability|skill|burst|crave|brave|special)/i.test(key)) continue;
            if (/passive|normal|level|board|exp|count|max|min|id$|ids$/i.test(key)) continue;
            seenKeys.add(key);
            let val = null;
            try {
              const raw = model[key];
              val = typeof raw === 'function' && raw.length === 0 && /^get/i.test(key) ? raw.call(model) : raw;
            } catch { continue; }
            if (!val || typeof val !== 'object') continue;
            const kindHint = /(?:burst|crave|brave|special)/i.test(key) ? '神绊技能' : '主动技';
            if (Array.isArray(val)) {
              for (const it of val) extractSkillFromModel(it, kindHint);
            } else {
              extractSkillFromModel(val, kindHint);
            }
          }
        } catch {}
      }

      // 4) 被动技能
      try {
        const pModels = (model && model.passiveModels) || [];
        for (const pm of pModels) {
          const pname = safeCall(pm, 'getName', '') || (pm.mainMaster && safeCall(pm.mainMaster, 'getName', ''));
          const pdesc =
            safeCall(pm, 'getDescription', '') ||
            (pm.effectMaster && safeCall(pm.effectMaster, 'getDescription', '')) ||
            (pm.mainMaster && safeCall(pm.mainMaster, 'getDescription', ''));
          if (pname) {
            pushUniqueSkill('被动', {
              name: pname,
              description: formatSkillDesc(pdesc, pm.effectMaster, attackRange),
            });
          }
        }
      } catch {}

      const RACE_LABELS = { 1: '人类', 2: '神生种', 3: '星生种', 4: '人造种', 5: '神器' };
      const bioText = String(safeCall(mm, 'getText', '') || '').trim();
      const voiceActor = String(safeCall(mm, 'getVoiceActor', '') || '').trim();
      const rawIllust =
        safeCall(mm, 'getIllustrator', '') ||
        safeCall(mm, 'getIllustratorName', '') ||
        (mm._data && (mm._data.illustrator || mm._data.illustratorName || mm._data.illust)) ||
        '';
      const bioIllustMatch = bioText.match(/(?:イラスト|Illustrator|絵師|原画|画师)[：:\s]+([^\n\r]+)/i);
      const illustrator = String(rawIllust || (bioIllustMatch ? bioIllustMatch[1] : '') || '').trim();
      const raceLabel = RACE_LABELS[Number(safeCall(mm, 'getRace', 0))] || '';

      const profiles = [];
      if (bioText) profiles.push({ title: '角色简介', text: bioText });
      for (const t of (dao.CharacterTextMasters || [])
        .filter((x) => safeCall(x, 'getCharacterId', 0) === numId && safeCall(x, 'getText', ''))
        .slice(0, 3)) {
        const rawTitle = safeCall(t, 'getTitle', '角色台词');
        const cleanTitle = /獲得|入手/.test(rawTitle) ? '获得台词' : /プロフィール/.test(rawTitle) ? '角色简介' : rawTitle;
        profiles.push({ title: cleanTitle, text: safeCall(t, 'getText', '') });
      }

      const attrCode = Number(safeCall(mm, 'getAttribute', 0));
      const statusType = Number(safeCall(mm, 'getStatusType', 0));

      // Growth / Exceed Limit Material Gap calculation
      const growthGaps = [];
      try {
        const curEx = ownedModel ? Number(safeCall(ownedModel.userData, 'getExceedLimit', 0)) : 0;
        const maxEx = CharacterMasterUtils && CharacterMasterUtils.getMaxExceedLimit ? Number(CharacterMasterUtils.getMaxExceedLimit(numId) || 4) : 4;
        const pieceObj = (dao.UserPieces || []).find((p) => safeCall(p, 'getPieceId', 0) === numId);
        const ownedPieces = pieceObj ? Number(safeCall(pieceObj, 'getCount', 0)) : 0;
        const exMasters = (dao.CharacterExceedLimitMasters || []).filter(
          (e) => safeCall(e, 'getExceedLimitType', 0) === safeCall(mm, 'getExceedLimitType', 0) || safeCall(e, 'getRarity', 0) === safeCall(mm, 'getRarity', 0)
        );
        const nextEx = exMasters.find((e) => Number(safeCall(e, 'getExceedLimit', 0)) === curEx + 1);
        const needPieces = nextEx ? Number(safeCall(nextEx, 'getNeedPieceCount', 0) || safeCall(nextEx, 'getPieceCount', 0) || 0) : 0;
        if (curEx < maxEx) {
          growthGaps.push({
            label: `下一突破 (${curEx}→${curEx + 1}突) 专属碎片`,
            owned: ownedPieces,
            need: needPieces || 50,
          });
        } else {
          growthGaps.push({ label: `已达最大突破 (${curEx}/${maxEx}) · 结余碎片`, owned: ownedPieces, need: 0 });
        }
      } catch {}

      const charPortraits = collectPortraitAssets('character', numId, ownedModel);
      return {
        kind: 'character',
        id: numId,
        assetHostUrl,
        iconPath: resolveDetailAssetUrl(`${ICON_CONST.CHARACTER || 'image/character/icon/'}${numId}.png`),
        portraits: charPortraits,
        name: safeCall(mm, 'getName', `魂友 #${numId}`),
        rarityLabel: RARITY_LABELS[safeCall(mm, 'getRarity', 0)] || '',
        attr: ATTR_NAMES[attrCode] || '无',
        weaponLabel: WEAPON_TYPE_LABELS[safeCall(mm, 'getWeaponType1', 0)] || '',
        statusTypeLabel: STATUS_TYPE_LABELS[statusType] || '',
        raceLabel,
        voiceActor,
        illustrator,
        owned: Boolean(ownedModel),
        stats,
        skills,
        profiles,
        growthGaps,
      };
    }

    if (kind === 'summon') {
      const mm = SummonMasterUtils ? SummonMasterUtils.getMainMaster(numId) : null;
      if (!mm) throw new Error('未找到该神器数据');
      const ownedModel = SummonUtils && SummonUtils.getSummonBySummonId ? SummonUtils.getSummonBySummonId(numId) : null;
      let model = ownedModel;
      if (!model) {
        try {
          model = SummonUtils && SummonUtils.getMaxStatusSummonModel ? SummonUtils.getMaxStatusSummonModel(numId) : null;
        } catch {}
      }

      const stats = model
        ? {
            isOwnedStats: Boolean(ownedModel),
            level: Number(safeCall(model.userData, 'getLevel', 1)),
            hp: Number(safeCall(model, 'getHp', 0)),
            atk: Number(safeCall(model, 'getAtkPhysics', 0)),
            matk: Number(safeCall(model, 'getAtkMagic', 0)),
            def: Number(safeCall(model, 'getDefPhysics', 0)),
            mdef: Number(safeCall(model, 'getDefMagic', 0)),
            spd: Number(safeCall(model, 'getSpd', 0)),
            mind: Number(safeCall(model, 'getMind', 0)),
            total: Number(safeCall(model, 'getTotalStatus', 0)),
          }
        : null;

      const skills = [];
      const mainSk = getSkillText(safeCall(mm, 'getSkillId', 0), 1);
      if (mainSk) skills.push({ kind: '召唤技', ...mainSk });
      try {
        const pModels = (model && model.passiveModels) || [];
        for (const pm of pModels) {
          const pname = safeCall(pm, 'getName', '') || (pm.mainMaster && safeCall(pm.mainMaster, 'getName', ''));
          const pdesc =
            safeCall(pm, 'getDescription', '') ||
            (pm.effectMaster && safeCall(pm.effectMaster, 'getDescription', ''));
          if (pname && !skills.some((s) => s.name === pname)) {
            skills.push({ kind: '被动', name: pname, description: formatSkillDesc(pdesc, pm.effectMaster, 1) });
          }
        }
      } catch {}
      const fieldId = safeCall(mm, 'getFieldEffectId', 0);
      if (fieldId || (model && model.fieldEffectModel)) {
        const feModel = model && model.fieldEffectModel;
        const fm = (feModel && feModel.effectMaster) || wikiIdx.fieldTopById.get(fieldId) || null;
        const feName =
          safeCall(feModel, 'getName', '') ||
          safeCall(fm, 'getName', '') ||
          '场地效果';
        let feSkillDesc = '';
        try {
          if (model && model.fieldEffectSkill) {
            feSkillDesc = formatSkillDesc(
              safeCall(model.fieldEffectSkill, 'getDescription', ''),
              model.fieldEffectSkill.effectMaster,
              1
            );
          }
        } catch {}
        if (!feSkillDesc && fm) {
          const feSkillId = safeCall(fm, 'getSkillId', 0);
          const feSk = getSkillText(feSkillId, 1);
          if (feSk && feSk.description) feSkillDesc = feSk.description;
        }
        const comboDesc = formatSkillDesc(
          safeCall(feModel, 'getDescription', '') || safeCall(fm, 'getComboDescription', ''),
          null,
          1
        );
        const combinedFieldDesc = [
          feSkillDesc,
          comboDesc && comboDesc !== feSkillDesc ? `连携效果：${comboDesc}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        if (feName || combinedFieldDesc) {
          skills.push({
            kind: '场地效果',
            name: feName,
            description: combinedFieldDesc,
          });
        }
      }

      const bioText = String(safeCall(mm, 'getText', '') || '').trim();
      const voiceActor = String(safeCall(mm, 'getVoiceActor', '') || '').trim();
      const rawIllust =
        safeCall(mm, 'getIllustrator', '') ||
        safeCall(mm, 'getIllustratorName', '') ||
        (mm._data && (mm._data.illustrator || mm._data.illustratorName || mm._data.illust)) ||
        '';
      const bioIllustMatch = bioText.match(/(?:イラスト|Illustrator|絵師|原画|画师)[：:\s]+([^\n\r]+)/i);
      const illustrator = String(rawIllust || (bioIllustMatch ? bioIllustMatch[1] : '') || '').trim();

      const profiles = [];
      if (bioText) profiles.push({ title: '神器简介', text: bioText });
      for (const t of (dao.SummonTextMasters || [])
        .filter((x) => safeCall(x, 'getSummonId', 0) === numId && safeCall(x, 'getText', ''))
        .slice(0, 3)) {
        const rawTitle = safeCall(t, 'getTitle', '神器台词');
        const cleanTitle = /獲得|入手/.test(rawTitle) ? '获得台词' : /プロフィール/.test(rawTitle) ? '神器简介' : rawTitle;
        profiles.push({ title: cleanTitle, text: safeCall(t, 'getText', '') });
      }

      const summonPortraits = collectPortraitAssets('summon', numId, ownedModel);

      const attrCode = Number(safeCall(mm, 'getAttribute', 0));
      return {
        kind: 'summon',
        id: numId,
        assetHostUrl,
        iconPath: resolveDetailAssetUrl(
          `${ILLUST_CONST.SUMMON_DECK_MAIN || 'image/summon/deck/main/'}${numId}.png`,
          `${ILLUST_CONST.SUMMON_PROFILE || 'image/summon/profile/'}${numId}.png`,
          `${ICON_CONST.SUMMON || 'image/summon/icon/'}${numId}.png`
        ),
        portraits: summonPortraits,
        name: safeCall(mm, 'getName', `神器 #${numId}`),
        rarityLabel: RARITY_LABELS[safeCall(mm, 'getRarity', 0)] || '',
        attr: ATTR_NAMES[attrCode] || '无',
        voiceActor,
        illustrator,
        owned: Boolean(ownedModel),
        stats,
        skills,
        profiles,
      };
    }

    if (kind === 'equipment') {
      const EquipmentUtils = req('EquipmentUtils');
      const mm = EquipmentMasterUtils && EquipmentMasterUtils.getMainMaster
        ? EquipmentMasterUtils.getMainMaster(numId)
        : (dao.EquipmentMainMasters || []).find((e) => safeCall(e, 'getEquipmentId', 0) === numId);
      if (!mm) throw new Error('未找到该武器数据');

      let eqModel = null;
      try {
        const ownedUe = EquipmentUtils && EquipmentUtils.getUserEquipmentById ? EquipmentUtils.getUserEquipmentById(numId) : null;
        if (ownedUe && EquipmentUtils.getEquipment) {
          eqModel = EquipmentUtils.getEquipment(ownedUe.getEquipmentCd());
        }
      } catch {}
      const { stats, evolutionStats } = weaponPreview(EquipmentUtils, numId, eqModel);

      const skills = [];
      const addEqSkill = (kindLabel, ab) => {
        if (ab && ab.name && !skills.some((s) => s.name === ab.name && s.description === ab.description)) {
          skills.push({ kind: kindLabel, ...ab });
        }
      };

      // Primary source: EquipmentAbilityGroupMasters via mainMaster.getAbilityGroupId()
      const abGroupId = Number(safeCall(mm, 'getAbilityGroupId', 0));
      if (abGroupId && wikiIdx.eqAbGroupById.has(abGroupId)) {
        const groupEntries = wikiIdx.eqAbGroupById
          .get(abGroupId)
          .slice()
          .sort((a, b) => Number(safeCall(b, 'getEvolutionCount', 0)) - Number(safeCall(a, 'getEvolutionCount', 0)));
        if (groupEntries.length > 0) {
          const topAbId = safeCall(groupEntries[0], 'getAbilityId', 0);
          addEqSkill('武器技能（满进化）', getAbilityText(topAbId, 1) || getSkillText(topAbId, 1));
          const baseAbId = safeCall(groupEntries[groupEntries.length - 1], 'getAbilityId', 0);
          if (baseAbId && baseAbId !== topAbId) {
            addEqSkill('武器技能（初始）', getAbilityText(baseAbId, 1) || getSkillText(baseAbId, 1));
          }
        }
      }
      // Secondary: model.abilityModel if present
      try {
        const am = model && model.abilityModel;
        if (am && am.mainMaster) {
          const aid = safeCall(am.mainMaster, 'getAbilityId', 0);
          addEqSkill('武器技能', getAbilityText(aid, 1));
        }
      } catch {}
      // Fallback: direct ability/skill getters
      for (const abFn of ['getAbility1Id', 'getAbility2Id', 'getSkillId', 'getPassiveId']) {
        const ab = getAbilityText(safeCall(mm, abFn, 0), 1) || getSkillText(safeCall(mm, abFn, 0), 1);
        addEqSkill('武器技能', ab);
      }

      const attrCode = Number(safeCall(mm, 'getAttribute', 0));
      const iconName = safeCall(mm, 'getIconName', '') || String(numId);
      const eqIconFile = /\.(png|jpg|jpeg|webp)(\?.*)?$/i.test(iconName) ? iconName : `${iconName}.png`;
      return {
        kind: 'equipment',
        id: numId,
        assetHostUrl,
        iconPath: resolveDetailAssetUrl(`${ICON_CONST.EQUIPMENT || 'image/equipment/icon/'}${eqIconFile}`),
        name: safeCall(mm, 'getName', `武器 #${numId}`),
        rarityLabel: RARITY_LABELS[safeCall(mm, 'getRarity', 0)] || '',
        attr: ATTR_NAMES[attrCode] || '无',
        weaponLabel: WEAPON_TYPE_LABELS[safeCall(mm, 'getWeaponType', 0)] || '',
        owned: Boolean(eqModel),
        stats, evolutionStats,
        description: safeCall(mm, 'getDescription', '') || safeCall(mm, 'getText', ''),
        skills,
        profiles: [],
      };
    }

    throw new Error('不支持的百科详情类型');
  }

  async function searchWikiByEffect(rawQuery) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const q = String(rawQuery || '').trim();
    if (!q) return { results: [] };

    const { dao } = core;
    const AbilityMasterUtils = req('AbilityMasterUtils');
    const ownedCharSet = new Set((dao.UserCharacters || []).map((u) => safeCall(u, 'getCharacterId', 0)));
    const ownedSumSet = new Set((dao.UserSummons || []).map((u) => safeCall(u, 'getSummonId', 0)));
    const ownedEqSet = new Set((dao.UserEquipments || []).map((u) => safeCall(u, 'getEquipmentId', 0)));

    // Expand common Chinese combat effect queries to official JP game terms
    const KEYWORD_SYNONYMS = {
      '降防': ['DEF', 'MDEF', 'DOWN', '防御', '耐性DOWN'],
      '减防': ['DEF', 'MDEF', 'DOWN', '防御'],
      '降攻': ['ATK', 'MATK', 'DOWN', '攻撃'],
      '回血': ['HP', '回復', '再生', 'リジェネ'],
      '治疗': ['HP', '回復', '再生'],
      '护盾': ['バリア', 'シールド', '被ダメージ', 'カット', '軽減'],
      '减伤': ['被ダメージ', 'カット', '軽減', '耐性UP'],
      '驱散': ['解除', '消去', '打ち消'],
      '净化': ['状態異常', '回復', '解除'],
      '充能': ['神絆ゲージ', 'ゲージ', 'BP'],
      '奥义': ['神絆ゲージ', '奥義', 'ブレイブ'],
      '暴击': ['CRT', 'クリティカル'],
      '全体': ['全体'],
      '异常': ['状態異常', '毒', '麻痺', '暗闇', '睡眠', '封印', '魅了', '火傷', '凍結'],
      '加速': ['SPD', '行動速度', 'CT'],
      '增伤': ['与ダメージ', 'ダメージUP', '上限'],
    };
    const terms = [q.toLowerCase()];
    for (const [zhKey, jpList] of Object.entries(KEYWORD_SYNONYMS)) {
      if (q.includes(zhKey)) {
        for (const jp of jpList) terms.push(jp.toLowerCase());
      }
    }

    const matchesText = (text) => {
      if (!text) return false;
      const low = String(text).toLowerCase();
      return terms.some((t) => low.includes(t));
    };

    // Index ability & skill descriptions once
    const abDescMap = new Map();
    for (const am of dao.AbilityMainMasters || []) {
      const aid = safeCall(am, 'getAbilityId', 0);
      if (!aid) continue;
      const effs = (dao.AbilityEffectMasters || []).filter((e) => safeCall(e, 'getAbilityId', 0) === aid);
      const top = effs.sort((a, b) => Number(safeCall(b, 'getLevel', 0)) - Number(safeCall(a, 'getLevel', 0)))[0];
      const desc = (top && (safeCall(top, 'getDescription', '') || safeCall(top, 'getText', ''))) || safeCall(am, 'getDescription', '');
      if (matchesText(desc) || matchesText(safeCall(am, 'getName', ''))) {
        abDescMap.set(aid, { name: safeCall(am, 'getName', ''), desc });
      }
    }
    const skDescMap = new Map();
    for (const sm of dao.SkillMainMasters || []) {
      const sid = safeCall(sm, 'getSkillId', 0);
      if (!sid) continue;
      const effs = (dao.SkillEffectMasters || []).filter((e) => safeCall(e, 'getSkillId', 0) === sid);
      const top = effs.sort((a, b) => Number(safeCall(b, 'getLevel', 0)) - Number(safeCall(a, 'getLevel', 0)))[0];
      const desc = (top && (safeCall(top, 'getDescription', '') || safeCall(top, 'getText', ''))) || safeCall(sm, 'getDescription', '');
      if (matchesText(desc) || matchesText(safeCall(sm, 'getName', ''))) {
        skDescMap.set(sid, { name: safeCall(sm, 'getName', ''), desc });
      }
    }

    const results = [];
    // Characters
    for (const cm of dao.CharacterMainMasters || []) {
      const id = safeCall(cm, 'getCharacterId', 0);
      if (!id) continue;
      const hitSkills = [];
      for (const fn of ['getNormalAbilityId', 'getBraveAbilityId', 'getSkill1Id', 'getSkill2Id', 'getSkill3Id']) {
        const aid = safeCall(cm, fn, 0);
        if (abDescMap.has(aid)) hitSkills.push(abDescMap.get(aid));
        if (skDescMap.has(aid)) hitSkills.push(skDescMap.get(aid));
      }
      const sgId = safeCall(cm, 'getSkillGroupId', 0);
      if (sgId) {
        for (const sg of (dao.CharacterSkillGroupMasters || []).filter((x) => safeCall(x, 'getSkillGroupId', 0) === sgId)) {
          const sid = safeCall(sg, 'getSkillId', 0);
          if (skDescMap.has(sid)) hitSkills.push(skDescMap.get(sid));
        }
      }
      if (hitSkills.length > 0) {
        results.push({
          kind: 'character',
          kindLabel: '魂友',
          id,
          name: safeCall(cm, 'getName', `魂友 #${id}`),
          rarity: Number(safeCall(cm, 'getRarity', 0)),
          rarityLabel: RARITY_LABELS[safeCall(cm, 'getRarity', 0)] || '',
          attr: ATTR_NAMES[safeCall(cm, 'getAttribute', 0)] || '无',
          owned: ownedCharSet.has(id),
          matchedSkill: hitSkills[0].name,
          matchedDesc: hitSkills[0].desc.replace(/\{[^}]+\}/g, '').slice(0, 100),
        });
      }
    }

    // Summons
    for (const sm of dao.SummonMainMasters || []) {
      const id = safeCall(sm, 'getSummonId', 0);
      if (!id) continue;
      const sid = safeCall(sm, 'getSkillId', 0);
      if (skDescMap.has(sid)) {
        const hit = skDescMap.get(sid);
        results.push({
          kind: 'summon',
          kindLabel: '神器',
          id,
          name: safeCall(sm, 'getName', `神器 #${id}`),
          rarity: Number(safeCall(sm, 'getRarity', 0)),
          rarityLabel: RARITY_LABELS[safeCall(sm, 'getRarity', 0)] || '',
          attr: ATTR_NAMES[safeCall(sm, 'getAttribute', 0)] || '无',
          owned: ownedSumSet.has(id),
          matchedSkill: hit.name,
          matchedDesc: hit.desc.replace(/\{[^}]+\}/g, '').slice(0, 100),
        });
      }
    }

    // Equipments
    for (const em of dao.EquipmentMainMasters || []) {
      const id = safeCall(em, 'getEquipmentId', 0);
      if (!id) continue;
      const abGroupId = Number(safeCall(em, 'getAbilityGroupId', 0));
      let hit = null;
      if (abGroupId) {
        const grp = (dao.EquipmentAbilityGroupMasters || []).find((g) => safeCall(g, 'getAbilityGroupId', 0) === abGroupId && abDescMap.has(safeCall(g, 'getAbilityId', 0)));
        if (grp) hit = abDescMap.get(safeCall(grp, 'getAbilityId', 0));
      }
      if (hit) {
        results.push({
          kind: 'equipment',
          kindLabel: '武器',
          id,
          name: safeCall(em, 'getName', `武器 #${id}`),
          rarity: Number(safeCall(em, 'getRarity', 0)),
          rarityLabel: RARITY_LABELS[safeCall(em, 'getRarity', 0)] || '',
          attr: ATTR_NAMES[safeCall(em, 'getAttribute', 0)] || '无',
          owned: ownedEqSet.has(id),
          matchedSkill: hit.name,
          matchedDesc: hit.desc.replace(/\{[^}]+\}/g, '').slice(0, 100),
        });
      }
    }

    results.sort((a, b) => Number(b.owned) - Number(a.owned) || b.rarity - a.rarity || b.id - a.id);
    return { query: q, total: results.length, results: results.slice(0, 120) };
  }

  async function findWikiDrops(itemType, itemId) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { dao } = core;
    const tType = Number(itemType || 0);
    const tId = Number(itemId || 0);
    if (!tId) return { sources: [] };

    const sources = [];
    const seen = new Set();
    const pushSource = (category, stageName, detail) => {
      const k = `${category}:${stageName}`;
      if (seen.has(k)) return;
      seen.add(k);
      sources.push({ category, stageName, detail });
    };

    const matchDropRow = (row) => {
      const id = Number(safeCall(row, 'getItemId', 0) || (row._data && row._data.itemId) || 0);
      if (id !== tId) return false;
      if (tType > 0) {
        const tp = Number(safeCall(row, 'getItemType', 0) || (row._data && row._data.itemType) || 0);
        if (tp > 0 && tp !== tType) return false;
      }
      return true;
    };

    // 1. Regular Quest Drops
    try {
      const matchedRewardIds = new Set();
      for (const d of dao.QuestDropMasters || []) {
        if (matchDropRow(d)) {
          const rid = safeCall(d, 'getRewardId', 0) || (d._data && d._data.dropId);
          if (rid) matchedRewardIds.add(rid);
        }
      }
      if (matchedRewardIds.size > 0) {
        for (const st of dao.QuestStageMasters || []) {
          const rid = safeCall(st, 'getDropRewardId', 0) || safeCall(st, 'getRewardId', 0) || (st._data && (st._data.dropRewardId || st._data.rewardId));
          if (rid && matchedRewardIds.has(rid)) {
            pushSource('主线 / 日常关卡', safeCall(st, 'getName', `关卡 #${safeCall(st, 'getStageId', 0)}`), `消耗 AP ${safeCall(st, 'getStamina', '--')}`);
          }
        }
      }
    } catch {}

    // 2. Regular RAID Rewards
    try {
      const matchedRaidRewardIds = new Set();
      for (const d of dao.RaidClearRewardMasters || []) {
        if (matchDropRow(d)) {
          const rid = safeCall(d, 'getRewardId', 0);
          if (rid) matchedRaidRewardIds.add(rid);
        }
      }
      if (matchedRaidRewardIds.size > 0) {
        for (const st of dao.RaidStageMasters || []) {
          const rid = safeCall(st, 'getClearRewardId', 0) || safeCall(st, 'getRewardId', 0) || (st._data && (st._data.clearRewardId || st._data.rewardId));
          if (rid && matchedRaidRewardIds.has(rid)) {
            pushSource('常驻 RAID', safeCall(st, 'getName', `RAID #${safeCall(st, 'getStageId', 0)}`), '团体战掉落');
          }
        }
      }
    } catch {}

    // 3. Event Quest & Event RAID
    try {
      const matchedEvDropIds = new Set();
      for (const d of dao.EventQuestDropMasters || []) {
        if (matchDropRow(d)) {
          const rid = safeCall(d, 'getRewardId', 0);
          if (rid) matchedEvDropIds.add(rid);
        }
      }
      for (const st of dao.EventQuestStageMasters || []) {
        const rid = safeCall(st, 'getDropRewardId', 0) || safeCall(st, 'getRewardId', 0) || (st._data && (st._data.dropRewardId || st._data.rewardId));
        if (rid && matchedEvDropIds.has(rid)) {
          pushSource('活动关卡', safeCall(st, 'getName', `活动关 #${safeCall(st, 'getStageId', 0)}`), '活动期间掉落');
        }
      }
      const matchedEvRaidIds = new Set();
      for (const d of dao.EventRaidClearRewardMasters || []) {
        if (matchDropRow(d)) {
          const rid = safeCall(d, 'getRewardId', 0);
          if (rid) matchedEvRaidIds.add(rid);
        }
      }
      for (const st of dao.EventRaidStageMasters || []) {
        const rid = safeCall(st, 'getClearRewardId', 0) || safeCall(st, 'getRewardId', 0) || (st._data && (st._data.clearRewardId || st._data.rewardId));
        if (rid && matchedEvRaidIds.has(rid)) {
          pushSource('活动 RAID', safeCall(st, 'getName', `活动RAID #${safeCall(st, 'getStageId', 0)}`), '活动团体战掉落');
        }
      }
    } catch {}

    return { sources: sources.slice(0, 40) };
  }

  // Both clients show one EVOLVE_QUEST quota shared by all elements.
  // SERIES_SIDE_STORY is a different quest. A stage limit is never a world balance.
  function evolveChallenge(core) {
    try {
      const id = core.GameConst.WORLD_ID?.EVOLVE_QUEST;
      const master = req('EvolveQuestMasterUtils');
      const quests = req('QuestUtils');
      if (id == null || !master || !quests) return null;
      const limit = master.getWorldMaster(id)?.getLimitCount();
      if (!Number.isSafeInteger(limit) || limit <= 0) return null;
      const user = quests.getUserWorld(id);
      // The game uses the world limit before a player's first attempt.
      if (!user && !Array.isArray(core.dao.UserWorlds)) return null;
      const remaining = user ? user.getRemainPlayCount() : limit;
      if (!Number.isSafeInteger(remaining) || remaining < 0 || remaining > limit) return null;
      return { id, limit, remaining };
    } catch { return null; }
  }

  async function runGrowthQuest(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已停止仗魂锻霸扫荡', ticketsSpent: 0 };
    await ensureInGame();
    await waitNotTransitioning();
    if (stopRequested) return { status: 'stopped', summary: '已停止仗魂锻霸扫荡', ticketsSpent: 0 };
    closeSafePopups(true);
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils, dao } = core;
    const questService = Singleton[SingletonConst.SERVICE_QUEST];
    const evolveService = Singleton[SingletonConst.SERVICE_EVOLVE_QUEST];
    const EvolveQuestMasterUtils = req('EvolveQuestMasterUtils');
    const QuestUtils = req('QuestUtils');
    const CampaignUtils = req('CampaignUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const DeckUtils = req('DeckUtils');

    if (!questService || !EvolveQuestMasterUtils || !QuestUtils || !DateTimeUtils ||
        !['getQuestData', 'getUserData', 'getStageData', 'skipBattle'].every(k => typeof questService[k] === 'function')) {
      return { status: 'skipped', summary: '仗魂锻霸服务模块未就绪', ticketsSpent: 0 };
    }

    const { readAP, readTickets } = sweepReaders(core);
    const startDay = typeof DateTimeUtils.getCurrentDate === 'function'
      ? formatDayKey(DateTimeUtils.getCurrentDate())
      : '';

    const skip = summary => ({ status: 'skipped', summary, ticketsSpent: 0 });
    const blocked = getBlockedBattleStateReason(core);
    if (blocked) return skip(blocked);
    if (evolveService?.getMasterData && (!dao.EvolveQuestAreaMasters?.length ||
        !dao.EvolveQuestStageMasters?.length || !dao.EvolveQuestWorldMasters?.length)) {
      await requiredSync(callCb(evolveService.getMasterData, evolveService), 12000, '同步仗魂锻霸主数据');
    }
    if (stopRequested) return { status: 'stopped', summary: '已停止仗魂锻霸扫荡', ticketsSpent: 0 };

    const questModel = await requiredSync(callCb(questService.getQuestData, questService), 15000, '同步仗魂锻霸进度');
    if (stopRequested) return { status: 'stopped', summary: '已停止仗魂锻霸扫荡', ticketsSpent: 0 };
    if (!questModel || questModel.error) return skip('未能同步仗魂锻霸进度，未提交扫荡');
    if (Singleton[SingletonConst.QUEST_DATA]) {
      Singleton[SingletonConst.QUEST_DATA].questModel = questModel;
    } else {
      Singleton[SingletonConst.QUEST_DATA] = { questModel };
    }
    await requiredSync(callCb(questService.getUserData, questService), 15000, '同步仗魂锻霸次数记录');
    if (stopRequested) return { status: 'stopped', summary: '已停止仗魂锻霸扫荡', ticketsSpent: 0 };

    const balance = evolveChallenge(core);
    if (!balance) return skip('暂时无法确认仗魂锻霸挑战次数，请刷新游戏关卡页');
    if (balance.remaining === 0) return skip('今日仗魂锻霸挑战次数已全部用完');
    const attr = options.growthAttr ?? 0;
    const elements = ['自动', '火', '水', '风', '土', '光', '暗'];
    if (!Number.isInteger(attr) || attr < 0 || attr >= elements.length) return skip('仗魂锻霸属性无效，请重新选择');
    const target = attr ? elements[attr] + '属性' : '自动';
    const nowDate = DateTimeUtils.getCurrentDate();
    const rawAreas = EvolveQuestMasterUtils.getAreaMasters(balance.id) || [];
    const openAreas = rawAreas.filter((a) => {
      try {
        return a.getWorldId() === balance.id && (!attr || a.getAreaAttribute() === attr) && (!a.getFromDate || !a.getToDate || DateTimeUtils.isDateInRange(nowDate, a.getFromDate(), a.getToDate()));
      } catch {
        return false;
      }
    });
    if (openAreas.length === 0) {
      return skip(`仗魂锻霸剩余 ${balance.remaining}/${balance.limit} 次，${target}暂无开放关卡`);
    }

    const basic = UserUtils.getUserBasicData();
    const deckId = basic.getMainDeckId();
    if (!deckId || !isUsableSweepDeck(core, deckId, false)) return skip('未确认主力队或主力队未配置上阵魂友，未提交仗魂锻霸扫荡');

    const onlyZeroAp = Boolean(options.onlyZeroAp);
    const allowSkipTickets = Boolean(options.allowSkipTickets);
    const apReserve = Math.max(0, Number(options.apReserve) || 0);
    const runMaxSkipTickets = Math.max(0, Math.floor(Number(options.runMaxSkipTickets) || 0));
    const userQuests = QuestUtils.getUserQuests() || [];
    const clearedMap = new Map();
    for (const uq of userQuests) {
      if (uq && typeof uq.getStageId === 'function' && uq.getClearCount && uq.getClearCount() > 0) {
        clearedMap.set(uq.getStageId(), uq);
      }
    }

    // Collect highest cleared skippable stage across currently open 仗魂鍛覇 areas
    let chosenArea = null;
    let chosenStage = null;
    let chosenAreaName = '';
    let chosenUnitAp = 0;
    let chosenUnitTicket = 0;
    let chosenRemain = 0;
    let apBlocked = false;
    let ticketBlocked = false;

    const candidates = openAreas.flatMap(area =>
      (EvolveQuestMasterUtils.getStageMastersByAreaId(area.getAreaId()) || [])
        .filter((s) => {
          try {
            return s.getWorldId() === balance.id && s.getAreaId() === area.getAreaId() && (
              !s.getReleaseStartDate ||
              !s.getReleaseEndDate ||
              !s.getReleaseStartDate() ||
              DateTimeUtils.isDateInRange(nowDate, s.getReleaseStartDate(), s.getReleaseEndDate())
            );
          } catch {
            return false;
          }
        })
        .map(st => ({ area, st, section: safeCall(st, 'getSection', 0) }))
    ).sort((a, b) => b.section - a.section);

    for (const { area, st } of candidates) {
      if (stopRequested) return { status: 'stopped', summary: '已停止仗魂锻霸扫荡', ticketsSpent: 0 };
      const sid = st.getStageId();
      const uq = clearedMap.get(sid);
      if (!uq) continue;
      if (questModel && typeof questModel.isPlayableStage === 'function' && !questModel.isPlayableStage(sid)) continue;
      const remain = QuestUtils.getBattleRemainCount(sid);
      if (!Number.isSafeInteger(remain) || remain <= 0) continue;

      const rate = CampaignUtils
        ? CampaignUtils.getMaxRateByStageAndCampaignType(st, questModel, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
        : 1;
      const stamina = st.getStamina?.();
      if (!Number.isSafeInteger(stamina) || stamina < 0) continue;
      const apCost = Math.ceil(stamina * (rate !== undefined ? rate : 1));
      if (!Number.isSafeInteger(apCost) || apCost < 0) continue;
      if (onlyZeroAp && apCost > 0) { apBlocked = true; continue; }

      const stageDetail = await withTimeout(callCb(questService.getStageData, questService, sid), 12000, `读取仗魂锻霸 #${sid}`);
      if (stopRequested) return { status: 'stopped', summary: '已停止仗魂锻霸扫荡', ticketsSpent: 0 };
      if (!validStageDetail(stageDetail, sid)) {
        return skip('仗魂锻霸关卡详情未确认，未提交扫荡');
      }
      if (!stageDetail.isUnlockSkip?.() || !stageDetail.isCanSkip?.() || !stageDetail.isPassSkipCondition?.(uq)) continue;
      const ticketCost = stageDetail.getSkipTicketCount?.();
      if (!Number.isSafeInteger(ticketCost) || ticketCost < 0) continue;
      if (ticketCost > 0 && !allowSkipTickets) { ticketBlocked = true; continue; }

      const skipRemain = stageDetail.getSkipRemainPlayCount?.(uq);
      if (!Number.isSafeInteger(skipRemain) || skipRemain <= 0) continue;
      let cappedRemain = Math.min(balance.remaining, remain, skipRemain);
      if (ticketCost > 0) {
        if (options.skipTicketBudgetExhausted) {
          ticketBlocked = true;
          continue;
        }
        const liveTickets = readTickets();
        if (liveTickets === null) continue;
        const effTickets = runMaxSkipTickets > 0 ? Math.min(liveTickets, runMaxSkipTickets) : liveTickets;
        cappedRemain = Math.min(cappedRemain, Math.floor(effTickets / ticketCost));
        if (cappedRemain <= 0) {
          ticketBlocked = true;
          continue;
        }
      }

      chosenArea = area;
      chosenStage = st;
      chosenAreaName = (area.getName && area.getName()) || '仗魂锻霸';
      chosenUnitAp = apCost;
      chosenUnitTicket = ticketCost;
      chosenRemain = cappedRemain;
      break;
    }

    if (!chosenStage) {
      const reason = ticketBlocked ? '扫荡券未启用、库存不足或已达上限' :
        apBlocked ? '当前策略仅扫 0 AP 关卡' : '未找到已通关且可扫荡的开放关卡';
      return skip(`仗魂锻霸（${target}）剩余 ${balance.remaining}/${balance.limit} 次，${reason}`);
    }

    let runCount = chosenRemain;
    if (chosenUnitAp > 0) {
      const curAp = readAP();
      if (curAp === null) {
        return { status: 'unconfirmed', summary: '当前 AP 未知，已停止仗魂锻霸扫荡', ticketsSpent: 0 };
      }
      const usableAp = Math.max(0, curAp - apReserve);
      const maxByAp = Math.floor(usableAp / chosenUnitAp);
      if (maxByAp <= 0) {
        return {
          status: 'skipped',
          ticketsSpent: 0,
          summary: `当前可用 AP 不足（余 ${curAp}，预留 ${apReserve}，单次需 ${chosenUnitAp} AP），已跳过仗魂锻霸`,
        };
      }
      runCount = Math.min(runCount, maxByAp);
    }

    if (stopRequested) return { status: 'stopped', summary: '已停止仗魂锻霸扫荡', ticketsSpent: 0 };
    if (startDay && typeof DateTimeUtils.getCurrentDate === 'function') {
      const liveDate = DateTimeUtils.getCurrentDate();
      const curDay = formatDayKey(liveDate);
      if (curDay && curDay !== startDay) {
        return { status: 'stopped', summary: '检测到跨日，已停止提交仗魂锻霸扫荡', ticketsSpent: 0 };
      }
      try {
        if (chosenArea && chosenArea.getFromDate && chosenArea.getToDate &&
            !DateTimeUtils.isDateInRange(liveDate, chosenArea.getFromDate(), chosenArea.getToDate())) {
          return { status: 'stopped', summary: '仗魂锻霸活动窗口已关闭，已停止扫荡', ticketsSpent: 0 };
        }
        if (chosenStage.getReleaseStartDate && chosenStage.getReleaseEndDate && chosenStage.getReleaseStartDate() &&
            !DateTimeUtils.isDateInRange(liveDate, chosenStage.getReleaseStartDate(), chosenStage.getReleaseEndDate())) {
          return { status: 'stopped', summary: '仗魂锻霸关卡已关闭，已停止扫荡', ticketsSpent: 0 };
        }
      } catch { return skip('无法确认仗魂锻霸开放时间，未提交扫荡'); }
    }

    checkWriteContext(options);
    const actual = elements[safeCall(chosenArea, 'getAreaAttribute', 0)] || target;
    const stageName = actual + ' · ' + ((chosenStage.getName && chosenStage.getName()) || chosenAreaName);
    const preGrowthBlock = getBlockedBattleStateReason(getCore());
    if (preGrowthBlock) {
      return { status: 'skipped', summary: preGrowthBlock, ticketsSpent: 0 };
    }
    const live = evolveChallenge(getCore());
    const liveBasic = UserUtils.getUserBasicData();
    const stageLeft = QuestUtils.getBattleRemainCount(chosenStage.getStageId());
    if (!live || live.id !== balance.id || !Number.isSafeInteger(stageLeft) || stageLeft <= 0 ||
        live.remaining <= 0 || !liveBasic || liveBasic.getMainDeckId() !== deckId ||
        !isUsableSweepDeck(getCore(), deckId, false) ||
        (attr && chosenArea.getAreaAttribute() !== attr)) {
      return skip('仗魂锻霸次数或主力队已变化，请刷新后核对');
    }
    runCount = Math.min(runCount, live.remaining, stageLeft);
    const sweepRes = await withTimeout(
      writeCb(questService.skipBattle, questService, chosenStage.getStageId(), deckId, runCount),
      15000, `扫荡仗魂锻霸「${stageName}」×${runCount}`
    );
    if (!isServiceReplyOk(sweepRes) || (sweepRes.errStatus != null && Number(sweepRes.errStatus) !== 0)) {
      return {
        status: 'unconfirmed',
        ticketsSpent: 0,
        summary: `仗魂锻霸「${stageName}」扫荡结果未确认，已停止，请在游戏内核对次数与余额`,
      };
    }
    try {
      await requiredSync(callCb(questService.getUserData, questService), 10000, '刷新仗魂锻霸次数记录');
    } catch {
      return {
        status: 'unconfirmed',
        ticketsSpent: 0,
        summary: `仗魂锻霸「${stageName}」扫荡后刷新次数记录失败，结果未确认，请在游戏内核对次数`,
      };
    }
    const updated = await withTimeout(callCb(questService.getQuestData, questService), 10000, '刷新仗魂锻霸次数').catch(() => null);
    if (updated && !updated.error) Singleton[SingletonConst.QUEST_DATA].questModel = updated;
    const afterLive = evolveChallenge(getCore());
    const afterStageLeft = QuestUtils.getBattleRemainCount(chosenStage.getStageId());
    if (!afterLive || afterLive.remaining > live.remaining ||
        !Number.isSafeInteger(afterStageLeft) || afterStageLeft > stageLeft) {
      return {
        status: 'unconfirmed',
        ticketsSpent: 0,
        summary: `仗魂锻霸「${stageName}」扫荡后次数校验异常，结果未确认，请在游戏内核对次数`,
      };
    }
    refreshGlobalHeader();

    const ticketsSpent = chosenUnitTicket * runCount;
    const ticketText = ticketsSpent > 0 ? `，用券 ${ticketsSpent} 张` : '';
    return {
      status: 'done',
      ticketsSpent,
      summary: `已扫荡仗魂锻霸「${stageName}」共 ${runCount} 次（消耗 ${chosenUnitAp * runCount} AP${ticketText}）`,
    };
  }

  async function runTask(taskKey, options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止，未提交新任务' };
    if (options && options.expectedAccountKey) checkWriteContext(options);
    if (taskKey !== 'enter') {
      const caps = detectCapabilities(getCore());
      if (caps && caps[taskKey] && caps[taskKey].supported === false) {
        return {
          status: 'skipped',
          skipped: true,
          summary: caps[taskKey].reason || '台服当前版本暂未实装该功能，已自动跳过',
        };
      }
    }
    switch (taskKey) {
      case 'enter':
        return ensureInGame();
      case 'freeGemShop':
        return runFreeGemShop(options);
      case 'vipReward':
        return runVipReward(options);
      case 'dailyQuiz':
        return runDailyQuiz(options);
      case 'goldShop':
        return runGoldShop(options);
      case 'guildCheer':
        return runGuildCheer(options);
      case 'dailyTraining':
        return runDailyTraining(options);
      case 'growthQuest':
        return runGrowthQuest(options);
      case 'eventDailyQuests':
        return runEventDailyQuests(options);
      case 'harvest':
        return runHarvest(options);
      case 'expedition':
        return runExpedition(options);
      case 'missions':
        return runMissions(options);
      case 'presents':
        return runPresents(options);
      case 'freeGacha':
        return runFreeGacha(options);
      case 'battlePass':
        return runBattlePass(options);
      case 'eventBoxGacha':
        return runEventBoxGacha(options);
      case 'equipSale':
        return runSafeEquipmentSale(options);
      default:
        throw new Error(`未知任务模块: ${taskKey}`);
    }
  }

  /**
   * Extract static CDN asset URLs from the game's decrypted ResourceManifestModel
   * so Electron's shared local asset cache can pre-download them in background.
   */
  function getPreloadAssetManifest(scope = 'raid') {
    const core = getCore();
    const { Singleton, SingletonConst } = core;
    const AssetCommonUtils = req('AssetCommonUtils');
    const AssetLoaderCls = req('AssetLoader');
    const assetLoader =
      (Singleton && Singleton[SingletonConst.ASSET_LOADER]) ||
      (AssetLoaderCls && AssetLoaderCls.instance) ||
      null;
    const manifest =
      (assetLoader && assetLoader._manifest) ||
      (assetLoader && assetLoader._loader && assetLoader._loader._manifest) ||
      null;
    if (!assetLoader || !manifest || !manifest.assets || !AssetCommonUtils) {
      return { ok: false, error: '游戏资源清单尚未加载完成，请先进入游戏主页' };
    }

    const hostUrl =
      (typeof assetLoader.getHostUrl === 'function' && assetLoader.getHostUrl()) ||
      assetLoader._hostUrl ||
      (assetLoader._loader && assetLoader._loader._hostUrl) ||
      '';
    if (!hostUrl || typeof hostUrl !== 'string') {
      return { ok: false, error: '未获取到游戏静态资源服务器地址' };
    }

    const assetKeys = Object.keys(manifest.assets || {});
    const isRaidScope = scope !== 'all';

    const RAID_INCLUDE_RE =
      /(raid|battle|enemy|boss|effect|skill|weapon|summon|sound\/se|sound\/bgm|common|ui\/battle|field|stage|character\/.*(?:battle|sd|spine|icon|cutin)|atlas|skel)/i;
    const HEAVY_EXCLUDE_RE = /(\.mp4$|^adv\/|\/adv\/|^story\/|\/story\/|^gallery\/|\/gallery\/|^movie\/|\/movie\/|voice)/i;

    const pickedKeys = [];
    const fallbackKeys = [];

    // Filter keys BEFORE computing MD5 paths so raid preload manifest resolves in milliseconds
    for (const key of assetKeys) {
      if (!key || /\.mp4$/i.test(key)) continue;
      if (!isRaidScope) {
        pickedKeys.push(key);
      } else if (!HEAVY_EXCLUDE_RE.test(key)) {
        fallbackKeys.push(key);
        if (RAID_INCLUDE_RE.test(key)) {
          pickedKeys.push(key);
        }
      }
    }

    const targetKeys = isRaidScope && pickedKeys.length < 30 ? fallbackKeys : pickedKeys;
    const baseHost = hostUrl.replace(/\/+$/, '');
    const finalUrls = [];
    let finalSize = 0;

    for (const key of targetKeys) {
      let fullUrl = '';
      let size = 0;
      try {
        const meta = manifest.getManifestData(key);
        if (meta) {
          size = Number(meta.size || 0);
          let rel = '';
          if (assetLoader._loader && typeof assetLoader._loader._convertToMD5Asset === 'function') {
            rel = assetLoader._loader._convertToMD5Asset(meta);
          } else {
            rel = AssetCommonUtils.convertMD5Path(meta);
          }
          if (rel) {
            fullUrl = `${baseHost}/${String(rel).replace(/^\/+/, '')}`;
          }
        }
      } catch {}
      if (!fullUrl && typeof assetLoader.getAssetUrl === 'function') {
        try {
          fullUrl = assetLoader.getAssetUrl(key) || '';
        } catch {}
      }
      if (fullUrl) {
        finalUrls.push(fullUrl);
        finalSize += size;
      }
    }

    return {
      ok: true,
      scope: isRaidScope ? 'raid' : 'all',
      hostUrl,
      totalCount: finalUrls.length,
      totalSizeBytes: finalSize,
      urls: finalUrls,
    };
  }

  // ==================== 15. WEAPON FRAGMENT QUEST FARM & CROSS-SERVER OFFICIAL GLOSSARY ====================
  // PIECE is the general breakthrough/limited quest category. It is not EQUIPMENT.
  function discoverWeaponQuestAreas(core) {
    const { GameConst, dao } = core;
    const masters = req('QuestMasterUtils');
    const cats = GameConst.AREA_CATEGORY || {};
    const category = cats.EQUIPMENT ?? cats.WEAPON ?? 33;
    let list = [];
    try { list = masters?.getAreaMastersByCategory?.(category) || []; } catch {}
    if (!list.length) {
      list = (dao.QuestAreaMasters || []).filter(a => {
        const id = safeCall(a, 'getAreaId', 0);
        let cat = null;
        try { cat = safeCall(masters?.getAreaCategoryMasterByAreaId?.(id), 'getAreaCategory', null); } catch { return false; }
        return cat === category || (cat == null && safeCall(a, 'getDisplayEquipmentId', 0) > 0);
      });
    }
    const seen = new Set();
    return list.filter(a => {
      const id = safeCall(a, 'getAreaId', 0);
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    }).sort((a,b) => safeCall(a,'getOrder',0) - safeCall(b,'getOrder',0));
  }

  function weaponCatalog(core, areas, includeOutsideQuests = false) {
    const { dao, GameConst, Singleton, SingletonConst } = core;
    const types = GameConst.UNIT_TYPE || {};
    const pieces = req('PieceUtils');
    const equips = req('EquipmentMasterUtils');
    const inventory = req('EquipmentUtils');
    const chars = req('CharacterMasterUtils');
    const summons = req('SummonMasterUtils');
    const icons = req('ResourceConstants')?.ICON || {};
    const loader = Singleton[SingletonConst.ASSET_LOADER] || Singleton.assetLoader || Singleton.AssetLoader;
    const host = String(safeCall(loader, 'getHostUrl', loader?._hostUrl || '')).replace(/\/?$/, '/');
    const web = loader?._loader || loader;
    const attempt = fn => { try { return fn(); } catch { return undefined; } };
    const icon = path => {
      if (!path || host === '/') return '';
      const url = host + path.replace(/^\/+/, '') + (/\.(?:png|jpg|webp)$/i.test(path) ? '' : '.png');
      return attempt(() => web._makeRemoteUrl(web._convertToMD5Path(url))) || url;
    };
    const byId = (list, method) => new Map((list || []).map(m => [safeCall(m, method, 0), m]));
    const equipmentById = byId(dao.EquipmentMainMasters, 'getEquipmentId');
    const pieceById = byId((dao.UserPieces || []).filter(p => safeCall(p,'getUnitType',types.EQUIPMENT ?? 3) === (types.EQUIPMENT ?? 3)), 'getPieceId');
    const equippedGroups = new Set((dao.UserEquipments || []).map(m =>
      safeCall(equipmentById.get(safeCall(m,'getEquipmentId',0)), 'getGroupId', 0)));
    const unitTables = [
      {kind:'character', type:types.CHARACTER ?? 1, api:chars, masters:dao.CharacterMainMasters,
        method:'getCharacterId', users:dao.UserCharacters, prefix:icons.CHARACTER || 'image/character/icon/'},
      {kind:'summon', type:types.SUMMON ?? 2, api:summons, masters:dao.SummonMainMasters,
        method:'getSummonId', users:dao.UserSummons, prefix:icons.SUMMON || 'image/summon/icon/'},
    ];
    for (const table of unitTables) {
      table.byId = byId(table.masters, table.method);
      table.owned = byId(table.users, table.method);
    }
    const rows = [];
    const seen = new Set();
    function add(area, table, unitId, equipmentId) {
      const areaId = safeCall(area, 'getAreaId', 0);
      const unit = table?.byId.get(unitId) || attempt(() => table?.api?.getMainMaster(unitId));
      equipmentId ||= safeCall(unit, 'getPieceEquipmentId', 0);
      const em = equipmentById.get(equipmentId) || attempt(() => equips?.getMainMaster(equipmentId));
      const group = safeCall(em, 'getGroupId', 0) || equipmentId;
      const key = [table?.kind, unitId, group].join(':');
      if (!areaId && (!group || seen.has(key))) return;
      seen.add(key);
      const detail = group && attempt(() => pieces?.getPieceExchangeDetailMasterByUnit(types.EQUIPMENT ?? 3, group));
      const pieceId = safeCall(detail, 'getCostPieceId', 0) || group;
      const balance = pieceId && (attempt(() => pieces?.getUserPiece(pieceId)) || pieceById.get(pieceId));
      const raw = balance != null
        ? (Number.isSafeInteger(balance) ? balance : safeCall(balance, 'getCount', Number.isSafeInteger(balance.count) ? balance.count : null))
        : (pieceId && dao.UserPieces != null ? 0 : null);
      const count = Number.isSafeInteger(raw) && raw >= 0 ? raw : null;
      let exchanged = null;
      if (detail && typeof pieces?.getUserPieceExchangeHistory === 'function') {
        exchanged = attempt(() => Boolean(pieces.getUserPieceExchangeHistory(detail.getPieceExchangeId(), detail.getListId()))) ?? null;
      }
      if (exchanged === null && areaId) exchanged = attempt(() => pieces?.isCompletePieceExchangeArea(areaId)) ?? null;
      const ownedCount = equipmentId ? attempt(() => inventory?.getGroupEquipmentPossessionCount(equipmentId)) : null;
      const hasWeapon = Number.isFinite(ownedCount) ? ownedCount > 0 :
        (group && dao.UserEquipments != null ? equippedGroups.has(group) : null);
      const unlocked = exchanged === true || hasWeapon === true ? true : (exchanged === false || hasWeapon === false ? false : null);
      const attrCode = Number(safeCall(unit, 'getAttribute', 0) || safeCall(em, 'getAttribute', 0));
      rows.push({
        areaId, kind:table?.kind, unitId, equipmentId, pieceId, count, exchanged, unlocked,
        owned: table && unitId && Array.isArray(table.users) ? table.owned.has(unitId) : null,
        attrCode, attr:ATTR_NAMES[attrCode] || '无',
        name:safeCall(unit,'getName',safeCall(area,'getName','未知角色')),
        weaponName:safeCall(em,'getName',''),
        icon:table && unitId ? icon(table.prefix + unitId) : '',
        weaponIcon:equipmentId ? icon((icons.EQUIPMENT || 'image/equipment/icon/') + (safeCall(em,'getIconName','') || equipmentId)) : '',
      });
    }
    for (const area of areas) {
      const type = safeCall(area,'getDisplayUnitType',types.CHARACTER ?? 1);
      const table = unitTables.find(t => t.type === type);
      add(area, table, safeCall(area,'getDisplayUnitId',0), safeCall(area,'getDisplayEquipmentId',0));
    }
    if (includeOutsideQuests) {
      for (const table of unitTables) {
        for (const [id, m] of table.byId) {
          const equipment = safeCall(m, 'getPieceEquipmentId', 0);
          if (id && equipment) add(null, table, id, equipment);
        }
      }
    }
    return rows;
  }

  function weaponPlayable(model, id) {
    try {
      if (model?.getStage && !model.getStage(id)) return false;
      return !!model && (!model.isPlayableStage || !!model.isPlayableStage(id));
    } catch { return false; }
  }

  function weaponRemaining(core, questModel, st) {
    const qu = req('QuestUtils');
    const id = st.getStageId();
    const aid = st.getAreaId();
    const max = safeCall(st,'getMaxBattleCount',null);
    const raw = qu?.getBattleRemainCount?.(id);
    if (Number.isSafeInteger(raw) && raw >= 0) return raw;
    if (max !== 0 || (raw != null && raw !== -1)) return null;
    const area = typeof questModel?.getAreaRemainCount === 'function'
      ? questModel.getAreaRemainCount(aid) : qu?.getAreaRemainCount?.(aid);
    if (area === undefined || area === -1) return -1;
    return Number.isSafeInteger(area) && area >= 0 ? area : null;
  }

  function weaponStages(core, areaId) {
    const masters = req('QuestMasterUtils');
    const stages = masters?.getStageMastersByAreaId?.(areaId) || core.dao.QuestStageMasters || [];
    return stages.filter(s => safeCall(s, 'getAreaId', areaId) === areaId)
      .sort((a,b) => safeCall(b,'getDifficulty',0) - safeCall(a,'getDifficulty',0) || b.getStageId() - a.getStageId());
  }

  function weaponSelected(row, options, first = false) {
    if (!row || row.owned !== true) return false;
    if (!options.targets.some(t => t.areaId === row.areaId && t.unitId === row.unitId && t.equipmentId === row.equipmentId)) return false;
    return first || (row.count !== null && row.count < 100 && (options.includeExchanged === true || row.exchanged === false));
  }

  // The same pair of read-only requests serves the overview, first clears, repeats and sweeps.
  async function syncWeaponProgress(core, service) {
    const fp = computeAccountFingerprint(core.basic);
    const epoch = stopEpoch;
    const check = () => {
      const live = getCore();
      if (epoch !== stopEpoch || (operation && stopRequested)) throw new Error('武器关卡读取已停止');
      const issue = connectionIssue(live);
      if (issue) throw new Error(issue.reason);
      if (!live.ready || !live.basic || live.dao !== core.dao || live.sceneMgr !== core.sceneMgr ||
          computeAccountFingerprint(live.basic) !== fp) throw new Error('武器关卡读取期间账号已变化，请重新扫描');
      const block = getBlockedBattleStateReason(live);
      if (block) throw new Error(block);
      if (isClientLoading() || hasQuestRewardPopup(live) || findActiveQuestResults(live).length) {
        throw new Error('游戏仍在加载或结算，请回到主页后刷新武器列表');
      }
    };
    const read = async (method, ms, label) => {
      check();
      try {
        return await requiredSync(callCb(method, service), ms, label);
      } catch (err) {
        const issue = connectionIssue(getCore());
        if (issue) throw new Error(issue.reason);
        if (/超时/.test(err?.message || '')) {
          throw new Error(label + '超时，请检查当前账号的游戏画面。如有网络错误，请先刷新该账号游戏窗口');
        }
        throw err;
      }
    };
    const model = await read(service.getQuestData, 15000, '同步武器关卡数据');
    check();
    (core.Singleton[core.SingletonConst.QUEST_DATA] ||= {}).questModel = model;
    await read(service.getUserData, 12000, '同步武器关卡记录');
    check();
    return model;
  }

  async function getWeaponQuestOverview() {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页，无法扫描武器关卡');
    const { Singleton, SingletonConst, GameConst, dao } = core;
    const QuestMasterUtils = req('QuestMasterUtils');
    const QuestUtils = req('QuestUtils');
    const CampaignUtils = req('CampaignUtils');
    const questService = Singleton[SingletonConst.SERVICE_QUEST];
    if (!questService) throw new Error('关卡服务未就绪');

    const questModel = await syncWeaponProgress(core, questService);

    const areas = discoverWeaponQuestAreas(core);
    const userQuests = (QuestUtils && typeof QuestUtils.getUserQuests === 'function' ? QuestUtils.getUserQuests() : []) || [];
    const uqByStage = new Map();
    for (const uq of userQuests) {
      const sid = Number(safeCall(uq, 'getStageId', 0));
      if (sid) uqByStage.set(sid, uq);
    }

    const equipNameById = new Map();
    for (const em of dao.EquipmentMainMasters || []) {
      const id = Number(safeCall(em, 'getEquipmentId', 0));
      if (id) equipNameById.set(id, String(safeCall(em, 'getName', '') || ''));
    }
    const itemNameById = new Map();
    for (const im of dao.ItemMainMasters || []) {
      const id = Number(safeCall(im, 'getItemId', 0));
      if (id) itemNameById.set(id, String(safeCall(im, 'getName', '') || ''));
    }
    const dropsByRewardId = new Map();
    for (const d of dao.QuestDropMasters || []) {
      const rid = Number(safeCall(d, 'getRewardId', 0) || (d._data && d._data.dropId) || 0);
      if (!rid) continue;
      const itemId = Number(safeCall(d, 'getItemId', 0) || (d._data && d._data.itemId) || 0);
      const itemType = Number(safeCall(d, 'getItemType', 0) || (d._data && d._data.itemType) || 0);
      let label = '';
      if (GameConst && GameConst.ITEM_TYPE && itemType === GameConst.ITEM_TYPE.EQUIPMENT) {
        label = equipNameById.get(itemId) || '';
      } else {
        label = itemNameById.get(itemId) || equipNameById.get(itemId) || '';
      }
      if (!label) continue;
      if (!dropsByRewardId.has(rid)) dropsByRewardId.set(rid, []);
      const arr = dropsByRewardId.get(rid);
      if (!arr.includes(label) && arr.length < 4) arr.push(label);
    }

    const resultAreas = [];
    const rows = new Map(weaponCatalog(core, areas).map(row => [row.areaId, row]));
    for (const area of areas) {
      const areaId = Number(safeCall(area, 'getAreaId', 0));
      const areaName = String(safeCall(area, 'getName', `武器区域 #${areaId}`) || '');
      const row = rows.get(areaId);
      const areaOwned = row && row.unitId ? row.owned === true : true;
      const stages = weaponStages(core, areaId)
        .map((st) => {
          const sid = Number(safeCall(st, 'getStageId', 0));
          const uq = uqByStage.get(sid);
          const cleared = Boolean(uq && Number(safeCall(uq, 'getClearCount', 0)) > 0);
          const rate = CampaignUtils
            ? CampaignUtils.getMaxRateByStageAndCampaignType(st, questModel, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
            : 1;
          const apCost = Math.ceil(Number(safeCall(st, 'getStamina', 0)) * (rate !== undefined ? rate : 1));
          const stageRemain = weaponRemaining(core, questModel, st);
          const playable = areaOwned && weaponPlayable(questModel, sid);
          const dropRid = Number(safeCall(st, 'getDropRewardId', 0) || safeCall(st, 'getRewardId', 0) || (st._data && (st._data.dropRewardId || st._data.rewardId)) || 0);
          const drops = dropRid ? dropsByRewardId.get(dropRid) || [] : [];
          return {
            stageId: sid,
            areaId,
            areaName,
            stageName: String(safeCall(st, 'getName', `关卡 #${sid}`) || ''),
            apCost,
            cleared,
            remainCount: stageRemain, playable,
            difficulty: Number(safeCall(st,'getDifficulty',0)), drops,
          };
        });

      if (stages.length > 0) {
        resultAreas.push({
          areaId,
          areaName,
          ...rows.get(areaId),
          stages,
        });
      }
    }

    return {
      totalAreas: resultAreas.length,
      totalStages: resultAreas.reduce((acc, a) => acc + a.stages.length, 0),
      areas: resultAreas,
    };
  }

  async function runWeaponQuestFarm(options = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止武器碎片扫荡' };
    await ensureInGame();
    await waitNotTransitioning();
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止武器碎片扫荡' };
    const preWeaponBlock = getBlockedBattleStateReason(getCore());
    if (preWeaponBlock) return { status: 'skipped', summary: preWeaponBlock, apPotionsUsed: 0 };
    checkWriteContext(options);
    closeSafePopups(true);

    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils, ItemUtils } = core;
    const QuestMasterUtils = req('QuestMasterUtils');
    const QuestUtils = req('QuestUtils');
    const CampaignUtils = req('CampaignUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const questService = Singleton[SingletonConst.SERVICE_QUEST];
    if (!questService) throw new Error('关卡服务未就绪');
    const startDay = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
      ? formatDayKey(DateTimeUtils.getCurrentDate())
      : '';

    const questModel = await syncWeaponProgress(core, questService);
    if (stopRequested) return { status: 'skipped', summary: '已按请求停止武器碎片扫荡' };

    const basic = UserUtils.getUserBasicData();
    const explicitDeckId = Number(options.deckId) || 0;
    if (explicitDeckId > 0 && !isUsableSweepDeck(core, explicitDeckId, true)) {
      throw new Error(`指定的扫荡编队 #${explicitDeckId} 不可用或未配置魂友`);
    }
    let deckId = explicitDeckId || safeCall(basic, 'getDailyBulkSkipDeckId', 0) || safeCall(basic, 'getMainDeckId', 0);
    if (!explicitDeckId && !isUsableSweepDeck(core, deckId, false)) {
      const mainId = safeCall(basic, 'getMainDeckId', 0);
      if (isUsableSweepDeck(core, mainId, false)) deckId = mainId;
    }
    if (!deckId || !isUsableSweepDeck(core, deckId, explicitDeckId > 0)) {
      throw new Error('未找到可用的扫荡编队（请确认编队已配置上阵魂友）');
    }

    const targetStageId = Math.max(0, Math.floor(Number(options.stageId) || 0));
    const targetAreaId = Math.max(0, Math.floor(Number(options.areaId) || 0));
    const maxRuns = Math.max(1, Math.min(200, Math.floor(Number(options.maxRuns) || 10)));
    const apReserve = Math.max(0, Math.floor(Number(options.apReserve) || 0));
    const allowSkipTickets = Boolean(options.allowSkipTickets);
    const useApPotion = Boolean(options.useApPotion) && options.apPotionBudgetExhausted !== true;
    const maxApPotions = options.apPotionBudgetExhausted === true
      ? 0
      : Math.max(0, Math.floor(Number(options.maxApPotions ?? 0) || 0));
    const runMaxSkipTickets = Math.max(0, Math.floor(Number(options.runMaxSkipTickets ?? 0) || 0));
    const skipTicketBudgetExhausted = options.skipTicketBudgetExhausted === true;

    const { count, readAP, readTickets } = sweepReaders(core);
    let ticketBudget = skipTicketBudgetExhausted ? 0 : (runMaxSkipTickets > 0 ? runMaxSkipTickets : Infinity);
    let apBudget = Infinity;

    const areas = discoverWeaponQuestAreas(core);
    if (areas.length === 0) {
      return { status: 'skipped', summary: '当前未检测到开放中的武器关卡（请先在游戏内进入一次关卡页刷新主表）' };
    }

    const userQuests = (QuestUtils && typeof QuestUtils.getUserQuests === 'function' ? QuestUtils.getUserQuests() : []) || [];
    const uqByStage = new Map();
    for (const uq of userQuests) {
      const sid = Number(safeCall(uq, 'getStageId', 0));
      if (sid) uqByStage.set(sid, uq);
    }

    const candidates = [];
    const selected = options.targets;
    if (!Array.isArray(selected) || !selected.length) return { status: 'skipped', summary: '未选择角色，禁止全扫' };
    const rows = new Map(weaponCatalog(core, areas).map(row => [row.areaId, row]));
    for (const area of areas) {
      const aid = Number(safeCall(area, 'getAreaId', 0));
      const row = rows.get(aid);
      if (row && row.unitId && row.owned !== true) continue;
      if (!weaponSelected(row, options)) continue;
      if (targetAreaId > 0 && aid !== targetAreaId) continue;
      const areaName = String(safeCall(area, 'getName', `武器区域 #${aid}`) || '');
      for (const st of weaponStages(core, aid)) {
        const sid = st.getStageId();
        if (!weaponPlayable(questModel, sid)) continue;
        if (weaponRemaining(core, questModel, st) === 0) continue;
        if (targetStageId > 0 && sid !== targetStageId) continue;
        const uq = uqByStage.get(sid);
        if (!uq || Number(safeCall(uq, 'getClearCount', 0)) <= 0) continue;
        candidates.push({ area, areaId: aid, areaName, st, stageId: sid, uq });
        if (targetStageId === 0) break; // when sweeping all areas, pick highest cleared stage per area
      }
    }

    if (candidates.length === 0) {
      return { status: 'skipped', summary: '所选角色无可扫荡关卡，请刷新碎片、兑换及通关状态' };
    }

    let totalRuns = 0;
    let totalApSpent = 0;
    let totalTicketsSpent = 0;
    let apPotionsUsed = 0;
    let unconfirmedStop = false;
    let submittedUnconfirmed = false;
    const doneDetails = [];
    const reasons = new Set();
    const submittedPieces = new Set();

    for (const cand of candidates) {
      if (stopRequested || totalRuns >= maxRuns || unconfirmedStop) break;
      if (submittedPieces.has(rows.get(cand.areaId).pieceId)) continue;
      const { areaId, areaName, st, stageId, uq } = cand;
      const stageName = String(safeCall(st, 'getName', `关卡 #${stageId}`) || '');

      const rate = CampaignUtils
        ? CampaignUtils.getMaxRateByStageAndCampaignType(st, questModel, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
        : 1;
      const baseAp = count(safeCall(st, 'getStamina', null));
      const multiplier = rate === undefined ? 1 : rate;
      if (baseAp === null || !Number.isFinite(multiplier) || multiplier < 0) {
        reasons.add('无法确认单次 AP 消耗');
        continue;
      }
      const unitAp = Math.ceil(baseAp * multiplier);

      const rawUnitCost = typeof st.getCostItemCount === 'function' ? st.getCostItemCount() : 0;
      const unitCostItem = rawUnitCost === undefined ? 0 : count(rawUnitCost);
      if (unitCostItem === null) {
        reasons.add('无法确认门票道具消耗');
        continue;
      }
      let costItemType = 0;
      let costItemId = 0;
      if (unitCostItem > 0) {
        costItemType = Number(safeCall(st, 'getCostItemType', 0)) || 0;
        costItemId = Number(safeCall(st, 'getCostItemId', 0)) || 0;
        const ownedCost = costItemType && costItemId && ItemUtils && typeof ItemUtils.getItemCountByTypeAndId === 'function'
          ? count(ItemUtils.getItemCountByTypeAndId(costItemType, costItemId))
          : null;
        if (ownedCost === null || ownedCost < unitCostItem) {
          reasons.add('门票道具不足或无法确认');
          continue;
        }
      }

      let stageModel;
      try {
        stageModel = await withTimeout(callCb(questService.getStageData, questService, stageId), 12000, `读取武器关 ${stageName}`);
      } catch (err) {
        refreshGlobalHeader();
        return {
          status: 'unconfirmed',
          submittedUnknown: true,
          details: doneDetails.join('、'),
          totalRuns,
          apPotionsUsed,
          ticketsSpent: totalTicketsSpent,
          summary: `读取武器关「${stageName}」详情异常（${(err && err.message) || err}），已停止待核对`,
        };
      }
      if (stopRequested) break;

      if (!validStageDetail(stageModel, stageId)) { reasons.add('武器关卡详情不匹配'); break; }
      const unitTickets = count(safeCall(stageModel, 'getSkipTicketCount', null));
      if (unitTickets === null) {
        reasons.add('无法确认关卡详情或扫荡券消耗');
        continue;
      }
      if ((stageModel.isUnlockSkip && !stageModel.isUnlockSkip()) ||
          (stageModel.isCanSkip && !stageModel.isCanSkip()) ||
          (stageModel.isPassSkipCondition && !stageModel.isPassSkipCondition(uq))) {
        reasons.add(`${stageName}未满足扫荡条件`);
        continue;
      }

      if (unitTickets > 0 && !allowSkipTickets) {
        reasons.add('未允许使用扫荡券');
        continue;
      }

      let stageRuns = 0;
      const baseRem = weaponRemaining(core, questModel, st);
      if (baseRem === null) { reasons.add('无法确认挑战次数'); continue; }
      let stageSkipRem = Infinity;
      if (typeof stageModel.getSkipRemainPlayCount === 'function') {
        const remVal = stageModel.getSkipRemainPlayCount(uq);
        if (remVal !== undefined && remVal !== -1) {
          if (count(remVal) === null) { reasons.add('无法确认扫荡次数'); continue; }
          stageSkipRem = Number(remVal);
        }
      }

      while (!stopRequested && totalRuns < maxRuns) {
        checkWriteContext(options);
        if (startDay && DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function') {
          const curDay = formatDayKey(DateTimeUtils.getCurrentDate());
          if (curDay && curDay !== startDay) {
            reasons.add('检测到跨日，已停止扫荡');
            break;
          }
        }
        let runs = maxRuns - totalRuns;
        if (baseRem >= 0) runs = Math.min(runs, baseRem - stageRuns);
        if (Number.isFinite(stageSkipRem)) runs = Math.min(runs, stageSkipRem - stageRuns);

        const live = weaponCatalog(core, [cand.area])[0];
        if (!weaponSelected(live, options)) {
          if (stageRuns === 0) reasons.add('目标已变化或碎片已足够');
          break;
        }
        const remainShards = 100 - live.count;
        if (remainShards <= 0) {
          if (stageRuns === 0) reasons.add('碎片已达 100');
          break;
        }
        if (remainShards <= 5) {
          runs = Math.min(runs, 1);
        } else {
          runs = Math.min(runs, remainShards - 5);
        }

        if (unitCostItem > 0) {
          const ownedCost = ItemUtils && typeof ItemUtils.getItemCountByTypeAndId === 'function'
            ? count(ItemUtils.getItemCountByTypeAndId(costItemType, costItemId))
            : null;
          if (ownedCost === null || ownedCost < unitCostItem) {
            reasons.add('门票道具不足或无法确认');
            break;
          }
          runs = Math.min(runs, Math.floor(ownedCost / unitCostItem));
        }

        if (runs <= 0) {
          if (stageRuns === 0) reasons.add(`${stageName}今日次数已用完`);
          break;
        }

        if (unitTickets > 0) {
          const liveTickets = readTickets();
          if (liveTickets === null) {
            reasons.add('无法确认扫荡券库存');
            break;
          }
          ticketBudget = Math.min(ticketBudget, liveTickets);
          runs = Math.min(runs, Math.floor(ticketBudget / unitTickets));
          if (runs <= 0) {
            reasons.add('扫荡券不足或已达单次运行上限');
            break;
          }
        }

        if (unitAp > 0) {
          const liveAp = readAP();
          if (liveAp === null) { reasons.add('无法确认 AP 余额'); unconfirmedStop = true; break; }
          apBudget = Math.min(apBudget, liveAp);
          let availAp = Math.max(0, apBudget - apReserve);
          if (availAp < unitAp && useApPotion && maxApPotions > apPotionsUsed && !stopRequested) {
            if (liveAp !== apBudget) { reasons.add('等待 AP 同步'); unconfirmedStop = true; break; }
            const needAp = apReserve + unitAp * Math.min(runs, 5);
            let rec;
            try {
              rec = await recoverApIfNeeded(needAp, maxApPotions - apPotionsUsed, (cnt) => {
                apPotionsUsed += cnt;
              }, Boolean(options.pushApLimitedOnly || options.dailyApLimitedOnly));
            } catch (err) {
              const usedOnErr = Number(err && err.potionsUsed);
              if (Number.isFinite(usedOnErr) && usedOnErr > apPotionsUsed) apPotionsUsed = usedOnErr;
              refreshGlobalHeader();
              return {
                status: 'unconfirmed',
                submittedUnknown: true,
                details: doneDetails.join('、'),
                totalRuns,
                apPotionsUsed,
                ticketsSpent: totalTicketsSpent,
                summary: `武器碎片扫荡补药异常（${(err && err.message) || err}），已停止并锁定配额待核对`,
              };
            }
            if (rec && (rec.unconfirmed || rec.submittedUnknown)) {
              reasons.add('补药回执未确认，已停止');
              unconfirmedStop = true;
              submittedUnconfirmed = true;
              break;
            }
            apBudget = readAP();
            if (apBudget === null) { reasons.add('无法确认补药后 AP 余额'); unconfirmedStop = true; break; }
            availAp = Math.max(0, apBudget - apReserve);
          }
          if (stopRequested) break;
          const maxByAp = Math.floor(availAp / unitAp);
          runs = Math.min(runs, maxByAp);
          if (runs <= 0) {
            reasons.add('预留后 AP 不足');
            break;
          }
        }

        if (stopRequested) break;
        checkWriteContext(options);
        const beforeSkip = weaponCatalog(core, [cand.area])[0];
        if (!weaponSelected(beforeSkip, options) || beforeSkip.count !== live.count || beforeSkip.pieceId !== live.pieceId) {
          if (stageRuns === 0) reasons.add('目标已变化或碎片已足够');
          break;
        }
        const liveWeaponBlock = getBlockedBattleStateReason(getCore());
        if (liveWeaponBlock) {
          reasons.add(liveWeaponBlock);
          break;
        }
        let skipRes;
        try {
          skipRes = await withTimeout(
            callCbCompat(questService.skipBattle, questService, [stageId, deckId, runs]),
            15000,
            `扫荡武器关 ${stageName}`
          );
        } catch (err) {
          if (operation) operation.rejected = true;
          refreshGlobalHeader();
          return {
            status: 'unconfirmed',
            submittedUnknown: true,
            details: doneDetails.join('、'),
            totalRuns,
            apPotionsUsed,
            ticketsSpent: totalTicketsSpent,
            summary: `扫荡武器关「${stageName}」异常或超时（${(err && err.message) || err}），结果未确认，已停止以防重复扣费`,
          };
        }
        if (!isServiceReplyOk(skipRes) || skipRes.errStatus) {
          reasons.add('扫荡未确认，已停止');
          unconfirmedStop = true;
          submittedUnconfirmed = true;
          break;
        }

        submittedPieces.add(live.pieceId);
        stageRuns += runs;
        totalRuns += runs;
        totalApSpent += runs * unitAp;
        totalTicketsSpent += runs * unitTickets;
        ticketBudget -= runs * unitTickets;
        apBudget -= runs * unitAp;

        if (stopRequested) break;
        // 成功回执不能证明碎片已到账。零掉落和库存延迟均不自动重扫。
        const postLive = weaponCatalog(core, [cand.area])[0];
        if (!weaponSelected(postLive, options) || postLive.pieceId !== live.pieceId) break;
        if (postLive.count <= live.count) {
          reasons.add('碎片未增加或尚未同步，已停止该目标');
          break;
        }
        if (postLive.count >= 100) break;
        await sleep(240);
      }

      if (stageRuns > 0) {
        doneDetails.push(`${areaName}·${stageName}×${stageRuns}`);
      }
      if (stopRequested || unconfirmedStop) break;
      await sleep(280);
    }

    refreshGlobalHeader();
    const why = [...reasons].join('、');
    const status = (submittedUnconfirmed || reasons.has('扫荡未确认，已停止') || reasons.has('补药回执未确认，已停止')) ? 'unconfirmed' : stopRequested ? 'stopped' : 'done';
    if (totalRuns <= 0) {
      return { status: status === 'done' ? 'skipped' : status,
        summary: why || (stopRequested ? '已按请求停止' : '暂无可扫荡的武器碎片关卡'),
        apPotionsUsed,
        ticketsSpent: totalTicketsSpent,
        submittedUnknown: submittedUnconfirmed };
    }
    const ticketNote = totalTicketsSpent > 0 ? `，用券 ${totalTicketsSpent} 张` : '';
    const potionNote = apPotionsUsed > 0 ? `，喝 AP 药 ${apPotionsUsed} 瓶` : '';
    return {
      status,
      summary: `${status === 'stopped' ? '已停止，' : ''}已扫荡武器碎片关 ${totalRuns} 次，消耗 ${totalApSpent} AP${ticketNote}${potionNote}${why ? `（${why}）` : ''}`,
      details: doneDetails.join('、'),
      totalRuns,
      apPotionsUsed,
      ticketsSpent: totalTicketsSpent,
      submittedUnknown: submittedUnconfirmed,
    };
  }

  /**
   * Read-only master text exporter keyed by numeric master ID.
   * Used to align JP <-> TW/CN official translations by shared master IDs (ZERO personal/account IDs).
   */
  function exportMasterTextById() {
    const core = getCore();
    if (!core.ready || !core.dao) throw new Error('游戏主表尚未加载完成');
    const { dao } = core;
    const out = {
      character: {},
      summon: {},
      equipment: {},
      equipmentDesc: {},
      item: {},
      itemDesc: {},
      skill: {},
      skillDesc: {},
      ability: {},
      abilityDesc: {},
      ring: {},
      area: {},
      stage: {},
      event: {},
    };
    const put = (bucket, id, text) => {
      const n = Number(id);
      const t = String(text || '').trim();
      if (Number.isFinite(n) && n > 0 && t && t.length <= 240) {
        bucket[String(n)] = t;
      }
    };

    for (const m of dao.CharacterMainMasters || []) {
      put(out.character, safeCall(m, 'getCharacterId', 0), safeCall(m, 'getName', ''));
    }
    for (const m of dao.SummonMainMasters || []) {
      put(out.summon, safeCall(m, 'getSummonId', 0), safeCall(m, 'getName', ''));
    }
    for (const m of dao.EquipmentMainMasters || []) {
      const id = safeCall(m, 'getEquipmentId', 0);
      put(out.equipment, id, safeCall(m, 'getName', ''));
      put(out.equipmentDesc, id, safeCall(m, 'getDescription', ''));
    }
    for (const m of dao.ItemMainMasters || []) {
      const id = safeCall(m, 'getItemId', 0);
      put(out.item, id, safeCall(m, 'getName', ''));
      put(out.itemDesc, id, safeCall(m, 'getDescription', ''));
    }
    for (const m of dao.SkillMainMasters || []) {
      const id = safeCall(m, 'getSkillId', 0);
      put(out.skill, id, safeCall(m, 'getName', ''));
      put(out.skillDesc, id, safeCall(m, 'getDescription', ''));
    }
    for (const m of dao.AbilityMainMasters || []) {
      const id = safeCall(m, 'getAbilityId', 0);
      put(out.ability, id, safeCall(m, 'getName', ''));
      put(out.abilityDesc, id, safeCall(m, 'getDescription', ''));
    }
    for (const m of dao.RingEffectListMasters || dao.RingMainMasters || []) {
      const id = safeCall(m, 'getRingEffectId', 0) || safeCall(m, 'getRingId', 0);
      put(out.ring, id, safeCall(m, 'getName', ''));
    }
    for (const m of dao.QuestAreaMasters || []) {
      put(out.area, safeCall(m, 'getAreaId', 0), safeCall(m, 'getName', ''));
    }
    for (const m of dao.QuestStageMasters || []) {
      put(out.stage, safeCall(m, 'getStageId', 0), safeCall(m, 'getName', ''));
    }
    for (const m of dao.EventMainMasters || []) {
      put(out.event, safeCall(m, 'getEventId', 0), safeCall(m, 'getName', ''));
    }
    out.raidStage = {};
    for (const m of dao.RaidStageMasters || []) {
      put(out.raidStage, safeCall(m, 'getStageId', 0), safeCall(m, 'getName', ''));
    }
    out.eventRaidStage = {};
    for (const m of dao.EventRaidStageMasters || []) {
      put(out.eventRaidStage, safeCall(m, 'getStageId', 0), safeCall(m, 'getName', ''));
    }
    out.enemy = {};
    for (const m of dao.EnemyMainMasters || []) {
      put(out.enemy, safeCall(m, 'getEnemyId', 0), safeCall(m, 'getName', ''));
    }

    let totalEntries = 0;
    for (const bucket of Object.values(out)) {
      totalEntries += Object.keys(bucket).length;
    }
    return { totalEntries, tables: out };
  }

  /**
   * Read-only Recent Version Updates, Official Notices, Campaigns,
   * Event Schedule & Rerun History, and Live + Master Gacha Pool Archive.
   * Zero write requests, zero personal/account IDs.
   */
  async function getUpdateAndScheduleArchive() {
    const core = getCore();
    if (!core.ready || !core.dao) throw new Error('游戏主表尚未加载完成，请进入游戏主页后重试');
    const { dao, Singleton, SingletonConst, GameConst } = core;
    const DateTimeUtils = req('DateTimeUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const EventBoostGroupMasterUtils = req('EventBoostGroupMasterUtils');
    const GachaMasterUtils = req('GachaMasterUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const SummonMasterUtils = req('SummonMasterUtils');
    const ResourceConstants = req('ResourceConstants');

    let assetHostUrl = '';
    let webLoader = null;
    try {
      const loader = Singleton[SingletonConst.ASSET_LOADER] || Singleton.assetLoader;
      if (loader && typeof loader.getHostUrl === 'function') {
        assetHostUrl = String(loader.getHostUrl() || '');
        if (assetHostUrl && !assetHostUrl.endsWith('/')) assetHostUrl += '/';
      }
      webLoader = (loader && loader._loader) || loader || null;
    } catch {}

    const hasManifestApi = Boolean(
      webLoader && webLoader._manifest && typeof webLoader._manifest.getManifestData === 'function'
    );

    // Collect manifest path keys once (if exposed internally) for accurate event/gacha banner discovery
    let manifestKeys = null;
    try {
      const mf = webLoader && webLoader._manifest;
      const rawMap =
        (mf && (mf._data || mf._manifest || mf.manifest || mf._map || mf._files || mf.files)) || null;
      if (rawMap instanceof Map) {
        manifestKeys = [...rawMap.keys()].map(String);
      } else if (rawMap && typeof rawMap === 'object') {
        manifestKeys = Object.keys(rawMap);
      }
    } catch {}

    const toRemoteAssetUrl = (relPath, requireManifest = true) => {
      if (!assetHostUrl || !relPath) return '';
      if (/^https?:\/\//i.test(String(relPath))) return String(relPath);
      const ensureImg = (p) => (/\.(png|jpg|jpeg|webp)(\?.*)?$/i.test(p) ? p : `${p}.png`);
      const clean = ensureImg(String(relPath).replace(/^\/+/, '').replace(assetHostUrl, ''));
      try {
        if (webLoader && typeof webLoader._convertToMD5Path === 'function' && typeof webLoader._makeRemoteUrl === 'function') {
          const fullKey = assetHostUrl + clean;
          if (requireManifest && hasManifestApi) {
            const hit = Boolean(
              webLoader._manifest.getManifestData(fullKey) || webLoader._manifest.getManifestData(clean)
            );
            if (!hit) return '';
          }
          const md5Path = webLoader._convertToMD5Path(fullKey);
          const finalUrl = webLoader._makeRemoteUrl(md5Path);
          if (finalUrl && /^https?:\/\//i.test(finalUrl)) return finalUrl;
        } else if (!requireManifest || !hasManifestApi) {
          return `${assetHostUrl}${clean}`;
        }
      } catch {}
      return '';
    };

    const resolveScheduleAsset = (...relCandidates) => {
      for (const rel of relCandidates) {
        const u = toRemoteAssetUrl(rel, true);
        if (u) return u;
      }
      return '';
    };

    const findBannersInManifest = (kindTokenRe, idStr, extraRelPaths = []) => {
      const urls = [];
      const seen = new Set();
      const addUrl = (u) => {
        if (u && /^https?:\/\//i.test(u) && !seen.has(u)) {
          seen.add(u);
          urls.push(u);
        }
      };
      for (const rel of extraRelPaths) {
        if (!rel) continue;
        addUrl(toRemoteAssetUrl(rel, true));
      }
      if (manifestKeys && idStr) {
        const idBoundaryRe = new RegExp(`(^|[/\\-_])${idStr}(?:$|\\.|_|/)`);
        for (const k of manifestKeys) {
          if (urls.length >= 6) break;
          if (!/\.(png|jpg|jpeg|webp)$/i.test(k)) continue;
          if (kindTokenRe.test(k) && idBoundaryRe.test(k)) {
            addUrl(toRemoteAssetUrl(k, false));
          }
        }
      }
      return urls;
    };

    const parseDateMs = (raw) => {
      if (raw === null || raw === undefined || raw === '') return 0;
      if (raw instanceof Date) {
        const ms = raw.getTime();
        const y = raw.getFullYear();
        return Number.isFinite(ms) && y > 1990 && y < 2090 ? ms : 0;
      }
      if (typeof raw === 'object') {
        try {
          if (typeof raw.toDate === 'function') return parseDateMs(raw.toDate());
          if (typeof raw.getTime === 'function') return parseDateMs(new Date(raw.getTime()));
          if (typeof raw.unix === 'function') return parseDateMs(raw.unix());
          if (raw.year && raw.month && raw.day) {
            const d = new Date(
              Number(raw.year),
              Number(raw.month) - 1,
              Number(raw.day),
              Number(raw.hour || 0),
              Number(raw.minute || 0),
              Number(raw.second || 0)
            );
            return parseDateMs(d);
          }
          if (typeof raw.valueOf === 'function') {
            const v = raw.valueOf();
            if (v !== raw) return parseDateMs(v);
          }
        } catch {}
        return 0;
      }
      const parseCompactDigits = (digits) => {
        if (/^\d{14}$/.test(digits)) {
          const y = Number(digits.slice(0, 4));
          const mo = Number(digits.slice(4, 6));
          const da = Number(digits.slice(6, 8));
          if (y >= 2000 && y < 2090 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
            return parseDateMs(
              new Date(
                y,
                mo - 1,
                da,
                Number(digits.slice(8, 10)),
                Number(digits.slice(10, 12)),
                Number(digits.slice(12, 14))
              )
            );
          }
          return 0;
        }
        if (/^\d{12}$/.test(digits)) {
          const y = Number(digits.slice(0, 4));
          const mo = Number(digits.slice(4, 6));
          const da = Number(digits.slice(6, 8));
          if (y >= 2000 && y < 2090 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
            return parseDateMs(new Date(y, mo - 1, da, Number(digits.slice(8, 10)), Number(digits.slice(10, 12)), 0));
          }
          return 0;
        }
        if (/^\d{8}$/.test(digits)) {
          const y = Number(digits.slice(0, 4));
          const mo = Number(digits.slice(4, 6));
          const da = Number(digits.slice(6, 8));
          if (y >= 2000 && y < 2090 && mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
            return parseDateMs(new Date(y, mo - 1, da, 0, 0, 0));
          }
          return 0;
        }
        return -1;
      };
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        if (raw <= 0) return 0;
        const intStr = Number.isInteger(raw) ? String(raw) : '';
        if (intStr.length === 14 || intStr.length === 12 || intStr.length === 8) {
          const compact = parseCompactDigits(intStr);
          if (compact >= 0) return compact;
        }
        const ms = raw < 1e12 ? raw * 1000 : raw;
        const y = new Date(ms).getFullYear();
        return y > 1990 && y < 2090 ? ms : 0;
      }
      const s = String(raw).trim();
      if (!s || /^0{4}[-/]0{2}[-/]0{2}/.test(s)) return 0;
      if (/^\d{14}$/.test(s) || /^\d{12}$/.test(s) || /^\d{8}$/.test(s)) {
        const compact = parseCompactDigits(s);
        if (compact >= 0) return compact;
      }
      if (/^\d{10,13}$/.test(s)) {
        return parseDateMs(Number(s));
      }
      // Try DateTimeUtils parser if available
      try {
        if (DateTimeUtils && typeof DateTimeUtils.getDateFromString === 'function') {
          const dt = DateTimeUtils.getDateFromString(s);
          const ms = parseDateMs(dt);
          if (ms > 0) return ms;
        }
      } catch {}
      const norm = s.replace(/\//g, '-').replace(/^(\d{4}-\d{1,2}-\d{1,2})\s+(\d{1,2}:\d{2})/, '$1T$2');
      const ms = Date.parse(norm);
      if (!Number.isFinite(ms)) return 0;
      const y = new Date(ms).getFullYear();
      return y > 1990 && y < 2090 ? ms : 0;
    };

    const isPermanentSentinelDate = (raw) => {
      if (raw === null || raw === undefined || raw === '') return false;
      if (GameConst && GameConst.MAX_TO_DATE != null && String(raw) === String(GameConst.MAX_TO_DATE)) return true;
      if (raw instanceof Date) return raw.getFullYear() >= 2090;
      const s = String(raw).trim();
      return /^(?:209\d|21\d\d|9999)/.test(s);
    };

    const fmtDate = (ms) => {
      if (!ms || !Number.isFinite(ms)) return '';
      const d = new Date(ms);
      const pad = (x) => String(x).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    let nowMs = Date.now();
    try {
      const cur = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function' ? DateTimeUtils.getCurrentDate() : null;
      const parsedCur = parseDateMs(cur);
      if (parsedCur > 0) nowMs = parsedCur;
    } catch {}

    // Dynamic date range extractor: inspects prototype getters + own properties + _data + Term/Schedule tables
    const FROM_KEY_RE = /(?:(?:from|start|open|begin|release|publish|public|hold_?start|event_?start|display_?from)(?:_?(?:date|time|datetime|at|term))?|(?:date|time|datetime|term)_?(?:from|start|open|begin))$/i;
    const TO_KEY_RE = /(?:(?:to|end|close|finish|expire|limit|hold_?end|event_?end|display_?to)(?:_?(?:date|time|datetime|at|term))?|(?:date|time|datetime|term)_?(?:to|end|close|finish))$/i;
    const EXCLUDE_KEY_RE = /reward|exchange|bonus|mission|shop|story|banner|notice|login|ticket|item|count|id$|type$|flag$|num$/i;

    const extractDateRange = (obj) => {
      let fromTs = 0;
      let toTs = 0;
      let permanentEnd = false;
      if (!obj || typeof obj !== 'object') return { fromTs, toTs, permanentEnd };

      const fastFromMethods = [
        'getFromDate', 'getOpenDate', 'getStartDate', 'getStartDatetime', 'getFromDatetime', 'getOpenDatetime',
        'getEventStartDate', 'getEventFromDate', 'getEventStartDatetime', 'getOpenStartDate', 'getHoldFromDate',
        'getPeriodFromDate', 'getDisplayFromDate', 'getReleaseDate', 'getReleaseStartDate', 'getPublishDate',
        'getStartAt', 'getOpenAt', 'getDateFrom',
      ];
      const fastToMethods = [
        'getToDate', 'getCloseDate', 'getEndDate', 'getEndDatetime', 'getToDatetime', 'getCloseDatetime',
        'getEventEndDate', 'getEventToDate', 'getEventEndDatetime', 'getOpenEndDate', 'getHoldToDate',
        'getPeriodToDate', 'getDisplayToDate', 'getReleaseEndDate', 'getLimitDate', 'getEndAt', 'getCloseAt',
        'getDateTo',
      ];
      for (const m of fastFromMethods) {
        const val = safeCall(obj, m, null);
        const ms = parseDateMs(val);
        if (ms > 0) { fromTs = ms; break; }
      }
      for (const m of fastToMethods) {
        const val = safeCall(obj, m, null);
        if (isPermanentSentinelDate(val)) { permanentEnd = true; break; }
        const ms = parseDateMs(val);
        if (ms > 0) { toTs = ms; break; }
      }

      const inspectObj = (target) => {
        if (!target || typeof target !== 'object') return;
        const keys = new Set(Object.keys(target));
        const proto = Object.getPrototypeOf(target);
        if (proto && proto !== Object.prototype) {
          for (const k of Object.getOwnPropertyNames(proto)) keys.add(k);
        }
        for (const k of keys) {
          if (fromTs > 0 && (toTs > 0 || permanentEnd)) break;
          if (!k || k === 'constructor' || EXCLUDE_KEY_RE.test(k)) continue;
          const isFrom = !fromTs && FROM_KEY_RE.test(k);
          const isTo = !toTs && !permanentEnd && TO_KEY_RE.test(k);
          if (!isFrom && !isTo) continue;
          let val = null;
          try {
            if (typeof target[k] === 'function' && target[k].length === 0) {
              val = target[k]();
            } else if (typeof target[k] !== 'function') {
              val = target[k];
            }
          } catch {}
          if (isTo && isPermanentSentinelDate(val)) {
            permanentEnd = true;
            continue;
          }
          const ms = parseDateMs(val);
          if (ms > 0) {
            if (isFrom) fromTs = ms;
            else if (isTo) toTs = ms;
          }
        }
      };

      if (!fromTs || (!toTs && !permanentEnd)) inspectObj(obj);
      if ((!fromTs || (!toTs && !permanentEnd)) && obj._data) inspectObj(obj._data);
      if ((!fromTs || (!toTs && !permanentEnd)) && typeof obj.getMaster === 'function') {
        try { inspectObj(obj.getMaster()); } catch {}
      }
      return { fromTs, toTs, permanentEnd };
    };

    const computeStatus = (fromMs, toMs, forceActive = false, permanentEnd = false) => {
      if (forceActive) return 'active';
      if (fromMs > 0 && nowMs < fromMs) return 'upcoming';
      if (permanentEnd) return 'permanent';
      if (toMs > 0 && nowMs > toMs) return 'ended';
      if (fromMs > 0 || toMs > 0) return 'active';
      return 'unknown';
    };

    const ICON_CONST = (ResourceConstants && ResourceConstants.ICON) || {};
    const BANNER_CONST = (ResourceConstants && ResourceConstants.BANNER) || {};
    const charIconPrefix = ICON_CONST.CHARACTER || 'image/character/icon/';
    const summonIconPrefix = ICON_CONST.SUMMON || 'image/summon/icon/';
    const equipIconPrefix = ICON_CONST.EQUIPMENT || 'image/equipment/icon/';

    // Collect all dynamic banner prefixes from ResourceConstants
    const eventBannerPrefixes = [];
    const gachaBannerPrefixes = [];
    try {
      for (const [groupKey, groupObj] of Object.entries(ResourceConstants || {})) {
        if (!groupObj || typeof groupObj !== 'object') continue;
        for (const [k, v] of Object.entries(groupObj)) {
          if (typeof v !== 'string' || !v) continue;
          const combo = `${groupKey}_${k}`;
          if (/EVENT/i.test(combo) && /BANNER|LOGO|TITLE|TOP|HEADER|ICON/i.test(combo)) {
            eventBannerPrefixes.push(v);
          }
          if (/GACHA/i.test(combo) && /BANNER|TOP|LOGO|TITLE|HEADER|IMAGE/i.test(combo)) {
            gachaBannerPrefixes.push(v);
          }
        }
      }
    } catch {}

    // 1. Events Archive + Multi-Source Dates + Rerun Tracking + Rich Event Details
    const EVENT_TYPE_MAP = {};
    try {
      const ET = (GameConst && GameConst.EVENT_TYPE) || {};
      if (ET.RAID != null) EVENT_TYPE_MAP[ET.RAID] = 'RAID 活动';
      if (ET.RAID_BOX != null) EVENT_TYPE_MAP[ET.RAID_BOX] = '箱子 RAID';
      if (ET.NO_EXPEDITION_EVENT_RAID != null) EVENT_TYPE_MAP[ET.NO_EXPEDITION_EVENT_RAID] = '特别 RAID';
      if (ET.STORY != null) EVENT_TYPE_MAP[ET.STORY] = '剧情活动';
      if (ET.QUEST != null) EVENT_TYPE_MAP[ET.QUEST] = '关卡活动';
      if (ET.BOX_GACHA != null) EVENT_TYPE_MAP[ET.BOX_GACHA] = '箱子活动';
      if (ET.SCORE_ATTACK != null) EVENT_TYPE_MAP[ET.SCORE_ATTACK] = '个人武斗会';
      if (ET.GUILD_SCORE_ATTACK != null) EVENT_TYPE_MAP[ET.GUILD_SCORE_ATTACK] = '公会武斗祭';
      if (ET.GUILD_SOLO_TOWER != null) EVENT_TYPE_MAP[ET.GUILD_SOLO_TOWER] = '爬塔 / 魔塔';
    } catch {}

    const availableEventIds = new Set();
    try {
      const avail = (EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function'
        ? EventMasterUtils.getMainMasterAvailable()
        : []) || [];
      for (const a of avail) {
        const id = Number(safeCall(a, 'getEventId', 0));
        if (id) availableEventIds.add(id);
      }
    } catch {}

    // Build auxiliary date & stage & exchange indexes across all DAO event tables
    const auxDatesByEventId = new Map();
    const auxDatesByWorldId = new Map();
    const stagesByWorldId = new Map();
    const stagesByEventId = new Map();
    const recordAuxRange = (map, key, fromTs, toTs) => {
      if (!key || (!fromTs && !toTs)) return;
      const cur = map.get(key) || { fromTs: 0, toTs: 0 };
      if (fromTs > 0 && (!cur.fromTs || fromTs < cur.fromTs)) cur.fromTs = fromTs;
      if (toTs > 0 && (!cur.toTs || toTs > cur.toTs)) cur.toTs = toTs;
      map.set(key, cur);
    };

    // Scan any Event* auxiliary tables in dao (e.g., EventScheduleMasters, EventTermMasters, EventFeatureMasters)
    try {
      for (const [k, arr] of Object.entries(dao || {})) {
        if (!Array.isArray(arr) || !/^Event/i.test(k) || k === 'EventMainMasters') continue;
        for (const row of arr) {
          const eid = Number(safeCall(row, 'getEventId', 0) || (row && row._data && row._data.eventId) || 0);
          const wid = Number(safeCall(row, 'getWorldId', 0) || (row && row._data && row._data.worldId) || 0);
          const dr = extractDateRange(row);
          if (eid) recordAuxRange(auxDatesByEventId, eid, dr.fromTs, dr.toTs);
          if (wid) recordAuxRange(auxDatesByWorldId, wid, dr.fromTs, dr.toTs);
        }
      }
    } catch {}

    // Index Event Quest stages, Event RAID stages, Score Attack stages
    const collectStageTable = (list, kindLabel) => {
      for (const st of list || []) {
        const sid = Number(safeCall(st, 'getStageId', 0));
        const wid = Number(safeCall(st, 'getWorldId', 0));
        const eid = Number(safeCall(st, 'getEventId', 0) || (st && st._data && st._data.eventId) || 0);
        const dr = extractDateRange(st);
        if (eid) recordAuxRange(auxDatesByEventId, eid, dr.fromTs, dr.toTs);
        if (wid) recordAuxRange(auxDatesByWorldId, wid, dr.fromTs, dr.toTs);
        const info = {
          stageId: sid,
          kind: kindLabel,
          name: String(safeCall(st, 'getName', `关卡 #${sid}`) || ''),
          ap: Number(safeCall(st, 'getStamina', 0) || safeCall(st, 'getBattlePoint', 0)),
          fromDate: fmtDate(dr.fromTs),
          toDate: fmtDate(dr.toTs),
        };
        if (wid) {
          if (!stagesByWorldId.has(wid)) stagesByWorldId.set(wid, []);
          stagesByWorldId.get(wid).push(info);
        }
        if (eid) {
          if (!stagesByEventId.has(eid)) stagesByEventId.set(eid, []);
          stagesByEventId.get(eid).push(info);
        }
      }
    };
    collectStageTable(dao.EventQuestStageMasters, '活动关卡');
    collectStageTable(dao.EventRaidStageMasters, '活动 RAID');
    collectStageTable(dao.ScoreAttackStageMasters, '个人武斗会');
    collectStageTable(dao.GuildSAStageMasters, '公会武斗祭');

    // Index ExchangeMainMasters for event date fallback & reward preview
    const exchangesByNormName = new Map();
    const exchangesByEventId = new Map();
    const normalizeSeriesKey = (name) =>
      String(name || '')
        .replace(/[\[【（(][^\]】）)]*(?:復刻|复刻|リバイバル|revival|rerun)[^\]】）)]*[\]】）)]/gi, '')
        .replace(/(?:復刻|复刻|リバイバル|revival|rerun)/gi, '')
        .replace(/第\s*\d+\s*[回弹彈期]/g, '')
        .replace(/[\s　・·\-_!！?？~～「」『』【】]/g, '')
        .toLowerCase();

    const ownedCharIds = new Set(
      (dao.UserCharacters || []).map((u) => Number(safeCall(u, 'getCharacterId', 0))).filter(Boolean)
    );
    const ownedSummonIds = new Set(
      (dao.UserSummons || []).map((u) => Number(safeCall(u, 'getSummonId', 0))).filter(Boolean)
    );

    const readTextFromObj = (obj, extraKeys = []) => {
      if (!obj || typeof obj !== 'object') return '';
      const keys = [
        ...extraKeys,
        'getDescription', 'getHelpText', 'getDetail', 'getOverview', 'getSummary',
        'getNoticeText', 'getExplanation', 'getCatchCopy', 'getSubTitle', 'getCaption',
        'getMessage', 'getBody', 'getContent', 'getText',
        'description', 'helpText', 'detail', 'overview', 'summary', 'explanation', 'caption', 'message', 'body', 'content', 'text',
      ];
      const parts = [];
      const seen = new Set();
      const probe = (target) => {
        if (!target || typeof target !== 'object') return;
        for (const k of keys) {
          let v = null;
          try {
            if (typeof target[k] === 'function' && target[k].length === 0) v = target[k]();
            else if (typeof target[k] === 'string') v = target[k];
          } catch {}
          if (typeof v === 'string') {
            const clean = v
              .replace(/<br\s*\/?>/gi, '\n')
              .replace(/<\/p>/gi, '\n')
              .replace(/<[^>]+>/g, '')
              .replace(/&nbsp;/g, ' ')
              .replace(/&amp;/g, '&')
              .replace(/&lt;/g, '<')
              .replace(/&gt;/g, '>')
              .replace(/\n{3,}/g, '\n\n')
              .trim();
            if (clean && clean.length >= 2 && !seen.has(clean)) {
              seen.add(clean);
              parts.push(clean);
            }
          }
        }
      };
      probe(obj);
      if (obj._data) probe(obj._data);
      return parts.join('\n').slice(0, 2000);
    };

    const resolveExchangeItemName = (d) => {
      const direct = String(safeCall(d, 'getName', '') || safeCall(d, 'getItemName', '') || '').trim();
      if (direct) return direct;
      const t = Number(safeCall(d, 'getItemType', 0) || safeCall(d, 'getTargetType', 0) || safeCall(d, 'getRewardType', 0));
      const id = Number(safeCall(d, 'getItemId', 0) || safeCall(d, 'getTargetId', 0) || safeCall(d, 'getRewardId', 0));
      if (!id) return '';
      const IT = (GameConst && GameConst.ITEM_TYPE) || {};
      try {
        if ((IT.CHARACTER && t === IT.CHARACTER) && CharacterMasterUtils && CharacterMasterUtils.getMainMaster) {
          const m = CharacterMasterUtils.getMainMaster(id);
          if (m && m.getName) return `[魂友] ${m.getName()}`;
        }
        if ((IT.SUMMON && t === IT.SUMMON) && SummonMasterUtils && SummonMasterUtils.getMainMaster) {
          const m = SummonMasterUtils.getMainMaster(id);
          if (m && m.getName) return `[神器] ${m.getName()}`;
        }
        const EquipmentMasterUtils = req('EquipmentMasterUtils');
        if ((IT.EQUIPMENT && t === IT.EQUIPMENT) && EquipmentMasterUtils && EquipmentMasterUtils.getMainMaster) {
          const m = EquipmentMasterUtils.getMainMaster(id);
          if (m && m.getName) return `[武器] ${m.getName()}`;
        }
        const ItemMasterUtils = req('ItemMasterUtils');
        if (ItemMasterUtils && typeof ItemMasterUtils.getMainMaster === 'function') {
          const m = ItemMasterUtils.getMainMaster(t, id) || ItemMasterUtils.getMainMaster(id);
          if (m && m.getName) return String(m.getName());
        }
      } catch {}
      return '';
    };

    // Index Event Stories by worldId / eventId
    const storiesByWorldId = new Map();
    const storiesByEventId = new Map();
    try {
      for (const st of dao.StoryMainMasters || []) {
        const sid = Number(safeCall(st, 'getStoryId', 0));
        const wid = Number(safeCall(st, 'getWorldId', 0));
        const eid = Number(safeCall(st, 'getEventId', 0) || (st && st._data && st._data.eventId) || 0);
        const sname = String(safeCall(st, 'getName', '') || safeCall(st, 'getTitle', '') || '').trim();
        if (!sid || !sname) continue;
        const row = { storyId: sid, name: sname };
        if (wid) {
          if (!storiesByWorldId.has(wid)) storiesByWorldId.set(wid, []);
          if (storiesByWorldId.get(wid).length < 20) storiesByWorldId.get(wid).push(row);
        }
        if (eid) {
          if (!storiesByEventId.has(eid)) storiesByEventId.set(eid, []);
          if (storiesByEventId.get(eid).length < 20) storiesByEventId.get(eid).push(row);
        }
      }
    } catch {}

    // Pre-index all characters & summons with release timestamps so events & gachas can link same-period new units
    const buildUnitCatalog = (masters, kind, idGetter, iconPrefix, ownedSet) =>
      (masters || [])
        .map((m, idx) => {
          const id = Number(safeCall(m, idGetter, 0));
          if (!id) return null;
          const dr = extractDateRange(m);
          const attrCode = Number(safeCall(m, 'getAttribute', 0));
          const rarity = Number(safeCall(m, 'getRarity', 0));
          const statusType = kind === 'character' ? Number(safeCall(m, 'getStatusType', 0)) : 0;
          return {
            kind,
            id,
            idx,
            name: String(safeCall(m, 'getName', `${kind} #${id}`) || ''),
            attrCode,
            attr: ATTR_NAMES[attrCode] || '无',
            rarity,
            rarityLabel: RARITY_LABELS[rarity] || '',
            statusTypeLabel: STATUS_TYPE_LABELS[statusType] || '',
            owned: ownedSet ? ownedSet.has(id) : false,
            fromTs: dr.fromTs,
            fromDate: fmtDate(dr.fromTs),
            iconPath: toRemoteAssetUrl(`${iconPrefix}${id}.png`, false),
          };
        })
        .filter(Boolean);

    const allCharsCatalog = buildUnitCatalog(dao.CharacterMainMasters, 'character', 'getCharacterId', charIconPrefix, ownedCharIds);
    const allSummonsCatalog = buildUnitCatalog(dao.SummonMainMasters, 'summon', 'getSummonId', summonIconPrefix, ownedSummonIds);
    const allEquipsCatalog = buildUnitCatalog(dao.EquipmentMainMasters, 'equipment', 'getEquipmentId', equipIconPrefix, null);
    const allDatedUnits = [...allCharsCatalog, ...allSummonsCatalog].filter((u) => u.fromTs > 0);

    try {
      const exDetailsById = new Map();
      for (const d of dao.ExchangeDetailMasters || []) {
        const exId = Number(safeCall(d, 'getExchangeId', 0));
        if (!exId) continue;
        if (!exDetailsById.has(exId)) exDetailsById.set(exId, []);
        const nm = resolveExchangeItemName(d);
        if (nm && exDetailsById.get(exId).length < 18) {
          exDetailsById.get(exId).push({
            name: nm,
            limit: Number(safeCall(d, 'getLimitCount', 0) || safeCall(d, 'getExchangeLimit', 0)),
            costCount: Number(safeCall(d, 'getCostCount', 0)),
          });
        }
      }
      for (const ex of dao.ExchangeMainMasters || []) {
        const exId = Number(safeCall(ex, 'getExchangeId', 0));
        const exName = String(safeCall(ex, 'getName', '') || '').trim();
        const eid = Number(safeCall(ex, 'getEventId', 0) || (ex && ex._data && ex._data.eventId) || 0);
        const dr = extractDateRange(ex);
        const entry = {
          exchangeId: exId,
          name: exName,
          fromTs: dr.fromTs,
          toTs: dr.toTs,
          fromDate: fmtDate(dr.fromTs),
          toDate: fmtDate(dr.toTs),
          items: exDetailsById.get(exId) || [],
        };
        if (eid) {
          exchangesByEventId.set(eid, entry);
          recordAuxRange(auxDatesByEventId, eid, dr.fromTs, dr.toTs);
        }
        const nk = normalizeSeriesKey(exName.replace(/交換所|交换所/g, ''));
        if (nk && !exchangesByNormName.has(nk)) exchangesByNormName.set(nk, entry);
      }
    } catch {}

    // Precompute exact free-gem rewards per event worldId (quest clear + quest achieve + raid first clear)
    const evQuestClearGemsByWorld = new Map();
    const evQuestAchieveGemsByWorld = new Map();
    const evRaidClearGemsByWorld = new Map();
    try {
      const isFreeGemType = (tp) => Number(tp) === 2 || Number(tp) === 4; // FREE_GEM=2, BALANCE_GEM=4
      const sumGemRewardMap = (rows, idGetter = 'getRewardId') => {
        const m = new Map();
        for (const r of rows || []) {
          if (!isFreeGemType(safeCall(r, 'getItemType', 0))) continue;
          const rid = Number(safeCall(r, idGetter, 0));
          const cnt = Number(safeCall(r, 'getCount', 0));
          if (rid && cnt > 0) m.set(rid, (m.get(rid) || 0) + cnt);
        }
        return m;
      };
      const eqClearMap = sumGemRewardMap(dao.EventQuestClearRewardMasters);
      const eqAchMap = sumGemRewardMap(dao.EventQuestAchieveMasters, 'getAchieveId');
      for (const st of dao.EventQuestStageMasters || []) {
        const wid = Number(safeCall(st, 'getWorldId', 0));
        if (!wid) continue;
        const cg = eqClearMap.get(Number(safeCall(st, 'getClearRewardId', 0))) || 0;
        if (cg > 0) evQuestClearGemsByWorld.set(wid, (evQuestClearGemsByWorld.get(wid) || 0) + cg);
        const ag =
          (eqAchMap.get(Number(safeCall(st, 'getAchieveId1', 0))) || 0) +
          (eqAchMap.get(Number(safeCall(st, 'getAchieveId2', 0))) || 0) +
          (eqAchMap.get(Number(safeCall(st, 'getAchieveId3', 0))) || 0);
        if (ag > 0) evQuestAchieveGemsByWorld.set(wid, (evQuestAchieveGemsByWorld.get(wid) || 0) + ag);
      }
      const erClearMap = sumGemRewardMap(dao.EventRaidClearRewardMasters);
      for (const st of dao.EventRaidStageMasters || []) {
        const wid = Number(safeCall(st, 'getWorldId', 0));
        if (!wid) continue;
        const rg = erClearMap.get(Number(safeCall(st, 'getFirstClearRewardId', 0))) || 0;
        if (rg > 0) evRaidClearGemsByWorld.set(wid, (evRaidClearGemsByWorld.get(wid) || 0) + rg);
      }
    } catch {}

    const rawEvents =
      (EventMasterUtils && typeof EventMasterUtils.getEventMasters === 'function' ? EventMasterUtils.getEventMasters() : null) ||
      dao.EventMainMasters ||
      [];

    const parsedEvents = [];
    const seenEvIds = new Set();
    for (const ev of rawEvents) {
      const eventId = Number(safeCall(ev, 'getEventId', 0));
      if (!eventId || seenEvIds.has(eventId)) continue;
      seenEvIds.add(eventId);
      const name = String(safeCall(ev, 'getName', `活动 #${eventId}`) || '').trim();
      const eventType = Number(safeCall(ev, 'getEventType', 0));
      const worldId = Number(safeCall(ev, 'getWorldId', 0));
      const seriesKey = normalizeSeriesKey(name) || `ev-${eventId}`;

      // Multi-source date resolution
      let { fromTs, toTs, permanentEnd } = extractDateRange(ev);
      if ((!fromTs || !toTs) && EventMasterUtils) {
        for (const fnName of ['getFeatureMaster', 'getScheduleMaster', 'getTermMaster', 'getEventTermMaster']) {
          if (typeof EventMasterUtils[fnName] === 'function') {
            try {
              const sub = EventMasterUtils[fnName](eventId);
              const subDr = extractDateRange(sub);
              if (!fromTs && subDr.fromTs) fromTs = subDr.fromTs;
              if (!toTs && subDr.toTs) toTs = subDr.toTs;
              if (subDr.permanentEnd) permanentEnd = true;
            } catch {}
          }
        }
      }
      if (!fromTs || !toTs) {
        const auxE = auxDatesByEventId.get(eventId);
        if (auxE) {
          if (!fromTs && auxE.fromTs) fromTs = auxE.fromTs;
          if (!toTs && auxE.toTs) toTs = auxE.toTs;
        }
      }
      if (!fromTs || !toTs) {
        const auxW = worldId ? auxDatesByWorldId.get(worldId) : null;
        if (auxW) {
          if (!fromTs && auxW.fromTs) fromTs = auxW.fromTs;
          if (!toTs && auxW.toTs) toTs = auxW.toTs;
        }
      }
      const linkedExchange = exchangesByEventId.get(eventId) || exchangesByNormName.get(seriesKey) || null;
      if (!fromTs && linkedExchange && linkedExchange.fromTs) fromTs = linkedExchange.fromTs;
      if (!toTs && linkedExchange && linkedExchange.toTs) toTs = linkedExchange.toTs;

      const isAvailNow = availableEventIds.has(eventId);
      const status = computeStatus(fromTs, toTs, isAvailNow, permanentEnd);
      const explicitRerun =
        Boolean(safeCall(ev, 'getIsReprint', false) || safeCall(ev, 'isReprint', false) || (ev._data && ev._data.isReprint)) ||
        /復刻|复刻|リバイバル|revival/i.test(name);

      // Extract event boost units (特效魂友 & 神器)
      const boostUnits = [];
      try {
        const fm = EventMasterUtils && typeof EventMasterUtils.getFeatureMaster === 'function' ? EventMasterUtils.getFeatureMaster(eventId) : null;
        const bgId = fm && typeof fm.getBoostGroupId === 'function' ? fm.getBoostGroupId() : 0;
        if (bgId && EventBoostGroupMasterUtils && typeof EventBoostGroupMasterUtils.getEventBoostGroupMasters === 'function') {
          const seenBoost = new Set();
          const groups = EventBoostGroupMasterUtils.getEventBoostGroupMasters(bgId) || [];
          for (const g of groups) {
            const ugs = EventBoostGroupMasterUtils.getEventBoostUnitGroupMasters
              ? EventBoostGroupMasterUtils.getEventBoostUnitGroupMasters(g.getBoostUnitGroupId()) || []
              : [];
            for (const u of ugs) {
              const tType = Number(safeCall(u, 'getTargetType', 0));
              const tId = Number(safeCall(u, 'getTargetId', 0));
              if (!tId) continue;
              const bk = `${tType}:${tId}`;
              if (seenBoost.has(bk)) continue;
              seenBoost.add(bk);
              if (GameConst.UNIT_TYPE && tType === GameConst.UNIT_TYPE.CHARACTER) {
                const cm = CharacterMasterUtils && CharacterMasterUtils.getMainMaster ? CharacterMasterUtils.getMainMaster(tId) : null;
                const ac = Number(safeCall(cm, 'getAttribute', 0));
                boostUnits.push({
                  kind: 'character',
                  id: tId,
                  name: safeCall(cm, 'getName', `魂友 #${tId}`),
                  attrCode: ac,
                  attr: ATTR_NAMES[ac] || '无',
                  rarityLabel: RARITY_LABELS[safeCall(cm, 'getRarity', 0)] || '',
                  iconPath: toRemoteAssetUrl(`${charIconPrefix}${tId}.png`, false),
                });
              } else if (GameConst.UNIT_TYPE && tType === GameConst.UNIT_TYPE.SUMMON) {
                const sm = SummonMasterUtils && SummonMasterUtils.getMainMaster ? SummonMasterUtils.getMainMaster(tId) : null;
                const ac = Number(safeCall(sm, 'getAttribute', 0));
                boostUnits.push({
                  kind: 'summon',
                  id: tId,
                  name: safeCall(sm, 'getName', `神器 #${tId}`),
                  attrCode: ac,
                  attr: ATTR_NAMES[ac] || '无',
                  rarityLabel: RARITY_LABELS[safeCall(sm, 'getRarity', 0)] || '',
                  iconPath: toRemoteAssetUrl(`${summonIconPrefix}${tId}.png`, false),
                });
              }
            }
          }
        }
      } catch {}

      const eventBannerCands = [
        ...eventBannerPrefixes.map((p) => `${p}${eventId}.png`),
        BANNER_CONST.EVENT ? `${BANNER_CONST.EVENT}${eventId}.png` : '',
        `image/banner/event/${eventId}.png`,
        `image/event/banner/${eventId}.png`,
        `image/event/logo/${eventId}.png`,
        `image/event/top/${eventId}.png`,
        `image/banner/event/event_${eventId}.png`,
      ];
      const banners = findBannersInManifest(/event.*(?:banner|logo|top|header|bg|title)|banner.*event/i, String(eventId), eventBannerCands);
      const linkedStages = [
        ...(stagesByEventId.get(eventId) || []),
        ...((worldId ? stagesByWorldId.get(worldId) : null) || []),
      ].slice(0, 24);
      const linkedStories = [
        ...(storiesByEventId.get(eventId) || []),
        ...((worldId ? storiesByWorldId.get(worldId) : null) || []),
      ].slice(0, 16);

      // Extract event description from EventMainMaster + EventFeatureMaster
      const descParts = [];
      const evDesc = readTextFromObj(ev);
      if (evDesc) descParts.push(evDesc);
      try {
        const fm = EventMasterUtils && typeof EventMasterUtils.getFeatureMaster === 'function' ? EventMasterUtils.getFeatureMaster(eventId) : null;
        const fmDesc = readTextFromObj(fm);
        if (fmDesc && !descParts.includes(fmDesc)) descParts.push(fmDesc);
      } catch {}

      // Correlate same-period newly released characters & summons (within event window)
      const newUnits = [];
      if (fromTs > 0) {
        const winStart = fromTs - 2 * 86400000;
        const winEnd = Math.min(toTs > fromTs ? toTs : fromTs + 18 * 86400000, fromTs + 21 * 86400000);
        for (const u of allDatedUnits) {
          if (u.fromTs >= winStart && u.fromTs <= winEnd) {
            newUnits.push(u);
          }
        }
        newUnits.sort((a, b) => b.rarity - a.rarity || a.fromTs - b.fromTs || a.id - b.id);
      }

      const questClearGems = worldId ? (evQuestClearGemsByWorld.get(worldId) || 0) : 0;
      const questAchieveGems = worldId ? (evQuestAchieveGemsByWorld.get(worldId) || 0) : 0;
      const raidClearGems = worldId ? (evRaidClearGemsByWorld.get(worldId) || 0) : 0;
      const storyGems = linkedStories.length * 50;
      const totalRewardGems = questClearGems + questAchieveGems + raidClearGems + storyGems;

      parsedEvents.push({
        eventId,
        worldId,
        name,
        eventType,
        typeLabel: EVENT_TYPE_MAP[eventType] || '限时活动',
        description: descParts.join('\n').slice(0, 1600),
        fromTs,
        toTs,
        fromDate: fmtDate(fromTs),
        toDate: fmtDate(toTs),
        durationDays: fromTs > 0 && toTs > fromTs ? Math.max(1, Math.round((toTs - fromTs) / 86400000)) : null,
        status,
        seriesKey,
        explicitRerun,
        isRerun: explicitRerun,
        runIndex: 1,
        totalRuns: 1,
        daysSincePrevRun: null,
        daysSinceEnded: status === 'ended' && toTs > 0 ? Math.max(0, Math.floor((nowMs - toTs) / 86400000)) : null,
        bannerUrl: banners[0] || '',
        banners,
        newUnits: newUnits.slice(0, 16),
        boostUnits: boostUnits.slice(0, 20),
        linkedGachas: [],
        stages: linkedStages,
        stories: linkedStories,
        exchange: linkedExchange,
        seriesRuns: [],
        rewardGems: {
          total: totalRewardGems,
          questClear: questClearGems,
          questAchieve: questAchieveGems,
          raidClear: raidClearGems,
          story: storyGems,
          source: totalRewardGems > 0 ? 'dao' : 'none',
        },
      });
    }

    // Group by seriesKey chronologically to compute rerun history & attach full seriesRuns timeline
    const bySeries = new Map();
    for (const ev of parsedEvents) {
      if (!bySeries.has(ev.seriesKey)) bySeries.set(ev.seriesKey, []);
      bySeries.get(ev.seriesKey).push(ev);
    }
    for (const group of bySeries.values()) {
      group.sort((a, b) => (a.fromTs || a.eventId) - (b.fromTs || b.eventId));
      const total = group.length;
      for (let i = 0; i < group.length; i++) {
        const cur = group[i];
        cur.totalRuns = total;
        cur.runIndex = i + 1;
        if (i > 0) {
          cur.isRerun = true;
          const prev = group[i - 1];
          if (cur.fromTs > 0 && prev.fromTs > 0) {
            cur.daysSincePrevRun = Math.max(0, Math.round((cur.fromTs - prev.fromTs) / 86400000));
          }
        }
      }
      const timeline = group.map((x) => ({
        eventId: x.eventId,
        name: x.name,
        runIndex: x.runIndex,
        isRerun: x.isRerun,
        fromDate: x.fromDate,
        toDate: x.toDate,
        status: x.status,
        daysSincePrevRun: x.daysSincePrevRun,
      }));
      for (const cur of group) cur.seriesRuns = timeline;
    }

    const statusOrder = { active: 0, upcoming: 1, ended: 2, unknown: 3, permanent: 4 };
    parsedEvents.sort(
      (a, b) =>
        (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9) ||
        (a.status === 'upcoming' ? (a.fromTs || 0) - (b.fromTs || 0) : (b.fromTs || b.eventId) - (a.fromTs || a.eventId))
    );

    // 2. Gacha Pool Archive: Live gachaService.getList() + All DAO Gacha Master Tables
    const parsedGachas = [];
    const gachaById = new Map();

    const classifyGachaType = (name, isSelectPick, isFree, isPaidOnly, status) => {
      if (isSelectPick || /セレクト|自选|自選/i.test(name)) return '自选 PU 卡池';
      if (/ステップ|step|阶梯|階梯/i.test(name)) return '阶梯 Step 卡池';
      if (isFree || /無料|免费|免費/i.test(name)) return '免费卡池';
      if (/チケット|券/i.test(name)) return '券抽卡池';
      if (isPaidOnly || /有償|付费|付費|確定|必得/i.test(name)) return '付费 / 必得卡池';
      if (/レアガチャ|常設|常驻|常规|プレミアム/i.test(name) || status === 'permanent') return '常驻卡池';
      return '限定 / PU 卡池';
    };

    const upsertGacha = (entry) => {
      if (!entry || !entry.gachaId) return;
      const existing = gachaById.get(entry.gachaId);
      if (existing) {
        if (entry.status === 'active') existing.status = 'active';
        if (!existing.fromTs && entry.fromTs) { existing.fromTs = entry.fromTs; existing.fromDate = entry.fromDate; }
        if (!existing.toTs && entry.toTs) { existing.toTs = entry.toTs; existing.toDate = entry.toDate; }
        if (!existing.bannerUrl && entry.bannerUrl) existing.bannerUrl = entry.bannerUrl;
        if (entry.banners && entry.banners.length > existing.banners.length) existing.banners = entry.banners;
        if (entry.buttons && entry.buttons.length > 0) existing.buttons = entry.buttons;
        if (entry.pickupUnits && entry.pickupUnits.length > 0) existing.pickupUnits = entry.pickupUnits;
        if (entry.description && !existing.description) existing.description = entry.description;
        existing.isLive = existing.isLive || entry.isLive;
        return;
      }
      gachaById.set(entry.gachaId, entry);
      parsedGachas.push(entry);
    };

    const unwrapServicePayload = (res) => {
      if (!res) return null;
      if (
        Array.isArray(res) &&
        res.length >= 2 &&
        (typeof res[0] === 'number' || res[0] === null || res[0] === undefined || typeof res[0] === 'boolean')
      ) {
        return res[1];
      }
      return res;
    };

    // Dynamic paid currency type/id sets from GameConst (handles PAID_GEM, DMM_POINT, ECOIN, CASH, etc. across JP & TW)
    const PAID_ITEM_TYPES = new Set();
    const PAID_ITEM_IDS = new Set();
    const PAID_CONST_RE = /(?:PAID|MONEY|CASH|ECOIN|DMM_?POINT|POINT_?PAID|BILLING|REAL_?MONEY|STORE|CURRENCY)/i;
    const FREE_OR_BAL_RE = /(?:FREE|BALANCE|BONUS|TICKET|FRIEND|EVENT|BOX|MEDAL|MILE|GOLD|COIN_?FREE)/i;
    try {
      for (const [k, v] of Object.entries((GameConst && GameConst.ITEM_TYPE) || {})) {
        if (typeof v === 'number' && PAID_CONST_RE.test(k) && !FREE_OR_BAL_RE.test(k)) PAID_ITEM_TYPES.add(v);
      }
      for (const [k, v] of Object.entries((GameConst && GameConst.ITEM_ID) || {})) {
        if (typeof v === 'number' && PAID_CONST_RE.test(k) && !FREE_OR_BAL_RE.test(k)) PAID_ITEM_IDS.add(v);
      }
    } catch {}

    const hasNonEmptyToken = (v) => {
      if (v === null || v === undefined || v === false) return false;
      if (typeof v === 'number') return Number.isFinite(v) && v > 0;
      const s = String(v).trim();
      return Boolean(s && s !== '0' && s.toLowerCase() !== 'false' && s.toLowerCase() !== 'null' && s.toLowerCase() !== 'none');
    };

    const inspectPaidFlag = (obj) => {
      if (!obj || typeof obj !== 'object') return false;
      const targets = [obj, obj._data].filter((t) => t && typeof t === 'object');
      const paidGetters = [
        'isPaid', 'getIsPaid', 'isPaidOnly', 'getIsPaidOnly', 'isUsePaidGem', 'getUsePaidGem',
        'isOnlyPaidGem', 'getOnlyPaidGem', 'isBilling', 'getIsBilling', 'isRealMoney', 'isDmmPoint', 'isEcoin',
        'paidOnly', 'usePaidGem', 'onlyPaidGem', 'isPaidGacha', 'getIsPaidGacha',
      ];
      for (const t of targets) {
        for (const k of paidGetters) {
          try {
            const v = typeof t[k] === 'function' && t[k].length === 0 ? t[k]() : t[k];
            if (v === true || v === 1 || v === '1') return true;
          } catch {}
        }
      }
      return false;
    };

    // 2a) Read LIVE open gachas from SERVICE_GACHA (read-only getList, same as opening Gacha tab)
    try {
      const gachaService = Singleton[SingletonConst.SERVICE_GACHA];
      if (gachaService && typeof gachaService.getList === 'function') {
        const rawListRes = await withTimeout(callCb(gachaService.getList, gachaService), 10000, '获取当前卡池列表').catch(() => null);
        const listRes = unwrapServicePayload(rawListRes);
        const liveList =
          (Array.isArray(listRes) && listRes) ||
          (listRes && (listRes.gachaList || listRes.list || listRes.gachas)) ||
          [];
        for (const g of liveList) {
          if (!g) continue;
          const gachaId = Number(safeCall(g, 'getGachaId', 0) || (g._data && g._data.gachaId) || g.gachaId || 0);
          if (!gachaId) continue;
          const name = String(safeCall(g, 'getGachaName', '') || safeCall(g, 'getName', '') || (g._data && g._data.name) || `卡池 #${gachaId}`).trim();
          const { fromTs, toTs } = extractDateRange(g);
          const isSelectPick = Boolean(safeCall(g, 'isSelectPick', false));
          const rawBtns = (typeof g.getButtons === 'function' ? g.getButtons() : g.buttons) || [];
          let hasFreeBtn = false;
          let allPaidBtns = rawBtns.length > 0;
          const buttons = [];
          for (const btn of rawBtns) {
            if (!btn) continue;
            const costCount = Number(safeCall(btn, 'getCostCount', 0) || (btn._data && btn._data.costCount) || 0);
            const rawSku =
              safeCall(btn, 'getSkuId', null) ??
              safeCall(btn, 'getProductId', null) ??
              safeCall(btn, 'getGoodsId', null) ??
              (btn._data && (btn._data.skuId ?? btn._data.productId ?? btn._data.goodsId));
            const hasSku = hasNonEmptyToken(rawSku);
            const priceVal = Number(
              safeCall(btn, 'getPrice', 0) ||
                safeCall(btn, 'getPoint', 0) ||
                safeCall(btn, 'getDmmPoint', 0) ||
                safeCall(btn, 'getEcoin', 0) ||
                safeCall(btn, 'getMoney', 0) ||
                (btn._data && (btn._data.price || btn._data.point || btn._data.dmmPoint || btn._data.ecoin || btn._data.money)) ||
                0
            );
            const drawCount = Number(safeCall(btn, 'getDrawCount', 0) || safeCall(btn, 'getCount', 0) || safeCall(btn, 'getLotteryCount', 0) || 1);
            const remainCount = safeCall(btn, 'getRemainCount', null);
            const costType = Number(
              safeCall(btn, 'getCostItemType', 0) ||
                safeCall(btn, 'getCostType', 0) ||
                (btn._data && (btn._data.costItemType || btn._data.costType)) ||
                0
            );
            const costItemId = Number(
              safeCall(btn, 'getCostItemId', 0) ||
                (btn._data && btn._data.costItemId) ||
                0
            );
            const btnLabel = String(safeCall(btn, 'getButtonName', '') || safeCall(btn, 'getName', '') || `${drawCount}连抽`);
            const isPaid = Boolean(
              hasSku ||
                priceVal > 0 ||
                PAID_ITEM_TYPES.has(costType) ||
                PAID_ITEM_IDS.has(costItemId) ||
                inspectPaidFlag(btn) ||
                /有償|有偿|付费|付費|ecoin|dmm|pt|円|\$/i.test(btnLabel)
            );
            const isFree = !isPaid && costCount === 0 && !hasSku && priceVal <= 0;
            if (isFree) hasFreeBtn = true;
            if (!isPaid) allPaidBtns = false;

            let currencyLabel = '';
            if (hasSku || priceVal > 0) currencyLabel = priceVal > 0 ? `直购/点数 ${priceVal}` : '付费直购';
            else if (isPaid) currencyLabel = `有偿石 ${costCount}`;
            else if (isFree) currencyLabel = '免费 0 消耗';
            else if (GameConst.ITEM_TYPE && (costType === GameConst.ITEM_TYPE.BALANCE_GEM || costType === GameConst.ITEM_TYPE.FREE_GEM)) {
              currencyLabel = `神绊石 ${costCount}`;
            } else {
              currencyLabel = `消耗 ${costCount}`;
            }

            buttons.push({
              label: btnLabel,
              drawCount,
              costCount: priceVal > 0 ? priceVal : costCount,
              currencyLabel,
              isFree,
              isPaid,
              remainCount: remainCount !== null && remainCount !== undefined && Number.isFinite(Number(remainCount)) ? Number(remainCount) : null,
            });
          }

          const gachaFlagPaid = inspectPaidFlag(g);
          const rawBannerHint = `${safeCall(g, 'getBannerPath', '') || ''} ${safeCall(g, 'getImagePath', '') || ''} ${safeCall(g, 'getBannerUrl', '') || ''}`;
          const bannerLooksPaid = /(?:^|[_/\-])paid(?:[_/\-.]|$)/i.test(rawBannerHint);
          const nameLooksPaid = /有償|有偿|付费|付費|paid|必中|必得|確定|确定|特别自选step|自选step\s*up/i.test(name);
          const isPaidPool = !hasFreeBtn && (allPaidBtns || gachaFlagPaid || bannerLooksPaid || (buttons.length === 0 && nameLooksPaid) || (nameLooksPaid && buttons.every((b) => !b.isFree)));

          const bannerCands = [
            safeCall(g, 'getBannerPath', ''),
            safeCall(g, 'getImagePath', ''),
            safeCall(g, 'getBannerUrl', ''),
            ...gachaBannerPrefixes.map((p) => `${p}${gachaId}.png`),
            BANNER_CONST.GACHA ? `${BANNER_CONST.GACHA}${gachaId}.png` : '',
            `image/banner/gacha/${gachaId}.png`,
            `image/gacha/banner/${gachaId}.png`,
            `image/gacha/top/${gachaId}.png`,
            `image/banner/gacha/gacha_${gachaId}.png`,
          ];
          const banners = findBannersInManifest(/gacha.*(?:banner|top|logo|bg|img)|banner.*gacha/i, String(gachaId), bannerCands);
          const desc = String(safeCall(g, 'getDescription', '') || safeCall(g, 'getText', '') || (g._data && g._data.description) || '').trim();

          upsertGacha({
            gachaId,
            name,
            typeLabel: classifyGachaType(name, isSelectPick, hasFreeBtn, isPaidPool, 'active'),
            fromTs,
            toTs,
            fromDate: fmtDate(fromTs),
            toDate: fmtDate(toTs),
            status: 'active',
            isLive: true,
            isPaidPool,
            isSelectPick,
            hasFreeBtn,
            bannerUrl: banners[0] || '',
            banners,
            buttons,
            pickupUnits: [],
            description: desc,
          });
        }
      }
    } catch {}

    // 2b) Scan GachaMasterUtils + any DAO Gacha master tables for historical / upcoming gachas
    const masterGachaLists = [];
    try {
      if (GachaMasterUtils) {
        for (const fn of ['getMainMasters', 'getGachaMainMasters', 'getAllGachaMasters', 'getMasters']) {
          if (typeof GachaMasterUtils[fn] === 'function') {
            const list = GachaMasterUtils[fn]();
            if (Array.isArray(list) && list.length > 0) masterGachaLists.push(list);
          }
        }
      }
      for (const [k, arr] of Object.entries(dao || {})) {
        if (Array.isArray(arr) && /gacha/i.test(k) && /main|master/i.test(k) && !/detail|lineup|rate|box|event|ticket/i.test(k)) {
          masterGachaLists.push(arr);
        }
      }
    } catch {}

    for (const rawList of masterGachaLists) {
      for (const g of rawList) {
        if (!g) continue;
        const gachaId = Number(safeCall(g, 'getGachaId', 0) || (g._data && g._data.gachaId) || 0);
        if (!gachaId) continue;
        const name = String(safeCall(g, 'getName', '') || safeCall(g, 'getGachaName', '') || `卡池 #${gachaId}`).trim();
        const { fromTs, toTs, permanentEnd } = extractDateRange(g);
        const status = computeStatus(fromTs, toTs, false, permanentEnd);
        const bannerCands = [
          ...gachaBannerPrefixes.map((p) => `${p}${gachaId}.png`),
          BANNER_CONST.GACHA ? `${BANNER_CONST.GACHA}${gachaId}.png` : '',
          `image/banner/gacha/${gachaId}.png`,
          `image/gacha/banner/${gachaId}.png`,
          `image/gacha/top/${gachaId}.png`,
        ];
        const banners = findBannersInManifest(/gacha.*(?:banner|top|logo|bg|img)|banner.*gacha/i, String(gachaId), bannerCands);
        const masterPaid =
          !/無料|免费|免費/i.test(name) &&
          /有償|有偿|付费|付費|paid|必中|必得|確定|确定|特别自选step|自选step\s*up/i.test(name);
        upsertGacha({
          gachaId,
          name,
          typeLabel: classifyGachaType(name, false, false, masterPaid, status),
          fromTs,
          toTs,
          fromDate: fmtDate(fromTs),
          toDate: fmtDate(toTs),
          status,
          isLive: false,
          isPaidPool: masterPaid,
          isSelectPick: /セレクト|自选|自選/i.test(name),
          hasFreeBtn: /無料|免费|免費/i.test(name),
          bannerUrl: banners[0] || '',
          banners,
          buttons: [],
          pickupUnits: [],
          description: String(safeCall(g, 'getDescription', '') || safeCall(g, 'getText', '') || '').trim(),
        });
      }
    }

    parsedGachas.sort(
      (a, b) =>
        (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9) ||
        (a.status === 'upcoming' ? (a.fromTs || 0) - (b.fromTs || 0) : (b.fromTs || b.gachaId) - (a.fromTs || a.gachaId))
    );

    // 3. Real In-Game Announcements / News (お知らせ) + Active Campaigns
    const notices = [];
    const seenNotices = new Set();
    const pushNotice = (n) => {
      if (!n || !n.title) return;
      const k = `${n.id || ''}:${n.title}`;
      if (seenNotices.has(k)) return;
      seenNotices.add(k);
      notices.push(n);
    };

    const parseNoticeItem = (raw) => {
      if (!raw || typeof raw !== 'object') return null;
      const id = Number(
        safeCall(raw, 'getNewsId', 0) ||
          safeCall(raw, 'getInformationId', 0) ||
          safeCall(raw, 'getNoticeId', 0) ||
          safeCall(raw, 'getId', 0) ||
          raw.newsId ||
          raw.informationId ||
          raw.id ||
          (raw._data && (raw._data.newsId || raw._data.informationId || raw._data.id)) ||
          0
      );
      const title = String(
        safeCall(raw, 'getTitle', '') ||
          safeCall(raw, 'getName', '') ||
          safeCall(raw, 'getSubject', '') ||
          raw.title ||
          raw.subject ||
          (raw._data && (raw._data.title || raw._data.subject || raw._data.name)) ||
          ''
      ).trim();
      if (!title) return null;

      let detailUrl = '';
      const urlKeys = ['getUrl', 'getPageUrl', 'getDetailUrl', 'getWebUrl', 'getHtmlUrl', 'getLinkUrl', 'getNewsUrl', 'url', 'pageUrl', 'detailUrl', 'webUrl', 'htmlUrl', 'linkUrl'];
      const probeUrls = (t) => {
        if (!t || typeof t !== 'object') return;
        for (const k of urlKeys) {
          let v = null;
          try {
            v = typeof t[k] === 'function' && t[k].length === 0 ? t[k]() : t[k];
          } catch {}
          if (typeof v === 'string' && /^https?:\/\//i.test(v.trim())) {
            detailUrl = v.trim();
            return;
          }
        }
      };
      probeUrls(raw);
      if (!detailUrl && raw._data) probeUrls(raw._data);

      const rawHtmlCandidates = [
        safeCall(raw, 'getBody', ''),
        safeCall(raw, 'getHtml', ''),
        safeCall(raw, 'getDetail', ''),
        safeCall(raw, 'getContent', ''),
        safeCall(raw, 'getMessage', ''),
        safeCall(raw, 'getText', ''),
        raw.body,
        raw.html,
        raw.detail,
        raw.content,
        raw.message,
        raw.text,
        raw._data && (raw._data.body || raw._data.html || raw._data.detail || raw._data.content || raw._data.message || raw._data.text),
      ];
      const bodyRaw = String(rawHtmlCandidates.find((x) => typeof x === 'string' && x.trim()) || '').trim();
      const images = [];
      const addImg = (u) => {
        if (u && /^https?:\/\//i.test(u) && !images.includes(u)) images.push(u);
      };
      const imgMatches = bodyRaw.match(/<img[^>]+src=["']([^"']+)["']/gi) || [];
      for (const m of imgMatches) {
        const sm = m.match(/src=["']([^"']+)["']/i);
        if (sm && sm[1]) addImg(sm[1]);
      }
      for (const bk of ['getBannerUrl', 'getImageUrl', 'getBannerPath', 'getImagePath', 'getThumbnailPath', 'bannerUrl', 'imageUrl', 'bannerPath', 'imagePath']) {
        let v = null;
        try {
          v = typeof raw[bk] === 'function' ? raw[bk]() : (raw[bk] || (raw._data && raw._data[bk]));
        } catch {}
        if (typeof v === 'string' && v.trim()) {
          addImg(toRemoteAssetUrl(v.trim(), false));
        }
      }
      if (id > 0) {
        const mfImgs = findBannersInManifest(/(?:news|notice|info|information|announce).*(?:banner|img|image|top|thumb)/i, String(id), [
          `image/news/${id}.png`,
          `image/banner/news/${id}.png`,
          `image/information/${id}.png`,
        ]);
        for (const u of mfImgs) addImg(u);
      }

      const bodyText = (bodyRaw
        ? bodyRaw
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/p>/gi, '\n')
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/g, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/\n{3,}/g, '\n\n')
            .trim()
        : readTextFromObj(raw));

      const dr = extractDateRange(raw);
      const category = String(safeCall(raw, 'getCategoryName', '') || safeCall(raw, 'getCategory', '') || raw.category || '官方公告');
      return {
        id,
        title,
        category,
        ts: dr.fromTs,
        date: fmtDate(dr.fromTs),
        detailUrl,
        bodyText: bodyText.slice(0, 4000),
        images: images.slice(0, 8),
      };
    };

    // Probe read-only News / Information service if available (parse ALL before sorting newest-first!)
    try {
      for (const [k, svcKey] of Object.entries(SingletonConst || {})) {
        if (!/^SERVICE_(NEWS|INFO|INFORMATION|NOTICE|ANNOUNCEMENT)/i.test(k)) continue;
        const svc = Singleton[svcKey];
        if (!svc) continue;
        const fn = svc.getList || svc.getNewsList || svc.getInformationList || svc.getData;
        if (typeof fn !== 'function') continue;
        const rawRes = await withTimeout(callCb(fn, svc), 6000, '读取官方公告').catch(() => null);
        const res = unwrapServicePayload(rawRes);
        const arr =
          (Array.isArray(res) && res) ||
          (res && (res.newsList || res.informationList || res.noticeList || res.list || res.items)) ||
          [];
        for (const item of arr) {
          pushNotice(parseNoticeItem(item));
        }
      }
    } catch {}

    // Scan DAO for any News/Information/Notice tables (parse ALL before sorting newest-first!)
    try {
      for (const [k, arr] of Object.entries(dao || {})) {
        if (!Array.isArray(arr) || !/(News|Notice|Information|Announce)/i.test(k)) continue;
        for (const item of arr) {
          pushNotice(parseNoticeItem(item));
        }
      }
    } catch {}
    notices.sort((a, b) => (b.ts || 0) - (a.ts || 0) || (b.id || 0) - (a.id || 0));

    // Cross-link events with same-period non-permanent gachas & matching notices
    const isStarterOrPermanentGacha = (g) =>
      g.status === 'permanent' ||
      g.typeLabel === '常驻卡池' ||
      /白金|プラチナ|武器扭蛋|武器ガチャ|新玩家|初心者|スタートダッシュ|レアガチャ/i.test(g.name || '');

    for (const ev of parsedEvents) {
      const evCore = ev.seriesKey && ev.seriesKey.length >= 3 ? ev.seriesKey : '';
      const matchedGachas = [];
      for (const g of parsedGachas) {
        if (isStarterOrPermanentGacha(g)) continue;
        const gKey = normalizeSeriesKey(g.name);
        const nameHit = Boolean(evCore && gKey && gKey.includes(evCore));
        const timeHit = Boolean(ev.fromTs > 0 && g.fromTs > 0 && Math.abs(g.fromTs - ev.fromTs) <= 2 * 86400000);
        if (nameHit || timeHit) {
          matchedGachas.push({
            gachaId: g.gachaId,
            name: g.name,
            typeLabel: g.typeLabel,
            status: g.status,
            fromDate: g.fromDate,
            toDate: g.toDate,
            bannerUrl: g.bannerUrl,
          });
        }
      }
      ev.linkedGachas = matchedGachas.slice(0, 8);
      if (!ev.description && evCore) {
        const hitNotice = notices.find((n) => n.bodyText && normalizeSeriesKey(n.title).includes(evCore));
        if (hitNotice) ev.description = hitNotice.bodyText.slice(0, 1200);
      }
    }

    // Active / Upcoming Campaigns (AP半减、掉落翻倍等)
    const campaigns = [];
    try {
      for (const [k, arr] of Object.entries(dao || {})) {
        if (!Array.isArray(arr) || !/Campaign/i.test(k)) continue;
        for (const c of arr) {
          const dr = extractDateRange(c);
          const st = computeStatus(dr.fromTs, dr.toTs, false, dr.permanentEnd);
          if (st !== 'active' && st !== 'upcoming') continue;
          const cname = String(safeCall(c, 'getName', '') || safeCall(c, 'getTitle', '') || safeCall(c, 'getDescription', '') || '').trim();
          if (!cname) continue;
          campaigns.push({
            name: cname,
            status: st,
            fromTs: dr.fromTs,
            toTs: dr.toTs,
            fromDate: fmtDate(dr.fromTs),
            toDate: fmtDate(dr.toTs),
          });
        }
      }
    } catch {}

    // 4. Recent New Units (sorted by REAL release date DESC, fallback to master array insertion order DESC)
    const selectRecentUnits = (catalog, limit) => {
      const dated = catalog.filter((x) => x.fromTs > 0 && x.fromTs <= nowMs + 90 * 86400000);
      if (dated.length >= 4) {
        dated.sort((a, b) => b.fromTs - a.fromTs || b.rarity - a.rarity || b.idx - a.idx);
        return dated.slice(0, limit);
      }
      const highRarity = catalog.filter((x) => x.rarity >= 3);
      const pool = highRarity.length >= limit ? highRarity : catalog;
      return pool.slice().sort((a, b) => b.idx - a.idx).slice(0, limit);
    };

    const recentChars = selectRecentUnits(allCharsCatalog, 18);
    const recentSummons = selectRecentUnits(allSummonsCatalog, 12);
    const recentEquips = selectRecentUnits(allEquipsCatalog, 12);

    // 5. Build "Recent Version Updates" timeline grouped by open/release date (YYYY-MM-DD)
    // Exclude permanent standard/starter pools so the top timeline stays focused on real version updates
    const timelineMap = new Map();
    const pushTimeline = (dayKey, item) => {
      if (!dayKey) return;
      if (!timelineMap.has(dayKey)) timelineMap.set(dayKey, { date: dayKey, events: [], gachas: [], units: [], campaigns: [] });
      timelineMap.get(dayKey)[item.bucket].push(item.data);
    };
    const cutoffMs = nowMs - 45 * 86400000;
    for (const e of parsedEvents) {
      if (e.fromTs >= cutoffMs || e.status === 'active' || e.status === 'upcoming') {
        const day = (e.fromDate || '').slice(0, 10) || (e.status === 'active' ? '当前进行中' : '');
        if (day) pushTimeline(day, { bucket: 'events', data: { eventId: e.eventId, name: e.name, status: e.status, typeLabel: e.typeLabel, isRerun: e.isRerun } });
      }
    }
    for (const g of parsedGachas) {
      if (isStarterOrPermanentGacha(g)) continue;
      if (g.fromTs >= cutoffMs || g.status === 'upcoming') {
        const day = (g.fromDate || '').slice(0, 10);
        if (day) pushTimeline(day, { bucket: 'gachas', data: { gachaId: g.gachaId, name: g.name, status: g.status, typeLabel: g.typeLabel } });
      }
    }
    for (const u of [...recentChars, ...recentSummons]) {
      if (u.fromTs >= cutoffMs && u.fromDate) {
        pushTimeline(u.fromDate.slice(0, 10), { bucket: 'units', data: { kind: u.kind, id: u.id, name: u.name, rarityLabel: u.rarityLabel, attr: u.attr } });
      }
    }
    for (const c of campaigns) {
      const day = (c.fromDate || '').slice(0, 10);
      if (day) pushTimeline(day, { bucket: 'campaigns', data: c });
    }
    const versionTimeline = [...timelineMap.values()]
      .sort((a, b) => (a.date === '当前进行中' ? -1 : b.date === '当前进行中' ? 1 : b.date.localeCompare(a.date)))
      .slice(0, 12);

    return {
      nowMs,
      nowDate: fmtDate(nowMs),
      assetHostUrl,
      summary: {
        activeEvents: parsedEvents.filter((e) => e.status === 'active').length,
        upcomingEvents: parsedEvents.filter((e) => e.status === 'upcoming').length,
        totalEvents: parsedEvents.length,
        rerunEvents: parsedEvents.filter((e) => e.isRerun).length,
        activeGachas: parsedGachas.filter((g) => g.status === 'active').length,
        upcomingGachas: parsedGachas.filter((g) => g.status === 'upcoming').length,
        totalGachas: parsedGachas.length,
        noticeCount: notices.length,
      },
      events: parsedEvents.slice(0, 300),
      gachas: parsedGachas.slice(0, 300),
      recentChars,
      recentSummons,
      recentEquips,
      notices: notices.slice(0, 40),
      campaigns: campaigns.slice(0, 20),
      versionTimeline,
    };
  }

  /**
   * Read-only Gacha Pool Detail: fetches UP / pickup units, pullable lineup with probabilities,
   * owned status, Step Up details, and same-period correlated units.
   */
  async function getGachaPoolDetail(gachaId) {
    const gid = Number(gachaId) || 0;
    if (!gid) throw new Error('无效的卡池 ID');
    const core = getCore();
    if (!core.ready) throw new Error('游戏数据尚未就绪');
    const { dao, Singleton, SingletonConst, GameConst } = core;
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const SummonMasterUtils = req('SummonMasterUtils');
    const EquipmentMasterUtils = req('EquipmentMasterUtils');
    const ResourceConstants = req('ResourceConstants');

    const ATTR_NAMES = { 1: '火', 2: '水', 3: '风', 4: '土', 5: '光', 6: '暗' };
    const RARITY_LABELS = { 1: 'N', 2: 'R', 3: 'SR', 4: 'SSR', 5: 'UR' };
    const ICON_CONST = (ResourceConstants && ResourceConstants.ICON) || {};
    const charIconPrefix = ICON_CONST.CHARACTER || 'image/character/icon/';
    const summonIconPrefix = ICON_CONST.SUMMON || 'image/summon/icon/';
    const equipIconPrefix = ICON_CONST.EQUIPMENT || 'image/equipment/icon/';

    let assetHostUrl = '';
    let webLoader = null;
    try {
      const loader = Singleton[SingletonConst.ASSET_LOADER] || Singleton.assetLoader;
      if (loader && typeof loader.getHostUrl === 'function') {
        assetHostUrl = String(loader.getHostUrl() || '');
        if (assetHostUrl && !assetHostUrl.endsWith('/')) assetHostUrl += '/';
      }
      webLoader = (loader && loader._loader) || loader || null;
    } catch {}

    const toAssetUrl = (relPath) => {
      if (!assetHostUrl || !relPath) return '';
      if (/^https?:\/\//i.test(String(relPath))) return String(relPath);
      const clean = String(relPath).replace(/^\/+/, '');
      try {
        if (webLoader && typeof webLoader._convertToMD5Path === 'function' && typeof webLoader._makeRemoteUrl === 'function') {
          const finalUrl = webLoader._makeRemoteUrl(webLoader._convertToMD5Path(assetHostUrl + clean));
          if (finalUrl && /^https?:\/\//i.test(finalUrl)) return finalUrl;
        }
      } catch {}
      return assetHostUrl + clean;
    };

    const unwrapPayload = (res) => {
      if (!res) return null;
      if (Array.isArray(res) && res.length >= 2 && (typeof res[0] === 'number' || res[0] == null || typeof res[0] === 'boolean')) {
        return res[1];
      }
      return res;
    };

    const ownedCharIds = new Set((dao.UserCharacters || []).map((u) => Number(safeCall(u, 'getCharacterId', 0))).filter(Boolean));
    const ownedSummonIds = new Set((dao.UserSummons || []).map((u) => Number(safeCall(u, 'getSummonId', 0))).filter(Boolean));
    const ownedEquipIds = new Set((dao.UserEquipments || []).map((u) => Number(safeCall(u, 'getEquipmentId', 0))).filter(Boolean));

    const charById = new Map();
    for (const m of dao.CharacterMainMasters || []) {
      const id = Number(safeCall(m, 'getCharacterId', 0));
      if (id) charById.set(id, m);
    }
    const summonById = new Map();
    for (const m of dao.SummonMainMasters || []) {
      const id = Number(safeCall(m, 'getSummonId', 0));
      if (id) summonById.set(id, m);
    }
    const equipById = new Map();
    for (const m of dao.EquipmentMainMasters || []) {
      const id = Number(safeCall(m, 'getEquipmentId', 0));
      if (id) equipById.set(id, m);
    }

    const IT = (GameConst && GameConst.ITEM_TYPE) || {};
    const UT = (GameConst && GameConst.UNIT_TYPE) || {};

    const resolvePoolUnit = (kindHint, rawType, rawId, rateVal, isPickup) => {
      const id = Number(rawId) || 0;
      if (!id) return null;
      let kind = kindHint || '';
      const t = Number(rawType) || 0;
      if (!kind && t > 0) {
        if ((IT.CHARACTER && t === IT.CHARACTER) || (UT.CHARACTER && t === UT.CHARACTER)) kind = 'character';
        else if ((IT.SUMMON && t === IT.SUMMON) || (UT.SUMMON && t === UT.SUMMON)) kind = 'summon';
        else if ((IT.EQUIPMENT && t === IT.EQUIPMENT) || (UT.EQUIPMENT && t === UT.EQUIPMENT)) kind = 'equipment';
      }
      if (!kind) {
        if (charById.has(id)) kind = 'character';
        else if (summonById.has(id)) kind = 'summon';
        else if (equipById.has(id)) kind = 'equipment';
        else return null;
      }
      let m = null;
      let owned = false;
      let iconPrefix = charIconPrefix;
      if (kind === 'character') {
        m = (CharacterMasterUtils && CharacterMasterUtils.getMainMaster && CharacterMasterUtils.getMainMaster(id)) || charById.get(id);
        owned = ownedCharIds.has(id);
        iconPrefix = charIconPrefix;
      } else if (kind === 'summon') {
        m = (SummonMasterUtils && SummonMasterUtils.getMainMaster && SummonMasterUtils.getMainMaster(id)) || summonById.get(id);
        owned = ownedSummonIds.has(id);
        iconPrefix = summonIconPrefix;
      } else if (kind === 'equipment') {
        m = (EquipmentMasterUtils && EquipmentMasterUtils.getMainMaster && EquipmentMasterUtils.getMainMaster(id)) || equipById.get(id);
        owned = ownedEquipIds.has(id);
        iconPrefix = equipIconPrefix;
      }
      if (!m) return null;
      const ac = Number(safeCall(m, 'getAttribute', 0));
      const rarity = Number(safeCall(m, 'getRarity', 0));
      const rateNum = rateVal != null && rateVal !== '' && Number.isFinite(Number(rateVal)) ? Number(rateVal) : null;
      return {
        kind,
        id,
        name: String(safeCall(m, 'getName', `${kind} #${id}`) || ''),
        attrCode: ac,
        attr: ATTR_NAMES[ac] || '无',
        rarity,
        rarityLabel: RARITY_LABELS[rarity] || '',
        owned,
        isPickup: Boolean(isPickup),
        rate: rateNum,
        iconPath: toAssetUrl(`${iconPrefix}${id}.png`),
      };
    };

    const unitMap = new Map();
    const recordUnit = (entry) => {
      if (!entry) return;
      const key = `${entry.kind}:${entry.id}`;
      const cur = unitMap.get(key);
      if (cur) {
        if (entry.isPickup) cur.isPickup = true;
        if (entry.rate != null && (cur.rate == null || entry.rate > cur.rate)) cur.rate = entry.rate;
      } else {
        unitMap.set(key, entry);
      }
    };

    const descriptions = [];
    const steps = [];
    const seenVisited = new Set();

    const readProp = (obj, names) => {
      for (const k of names) {
        try {
          if (typeof obj[k] === 'function' && obj[k].length === 0) {
            const v = obj[k]();
            if (v !== undefined && v !== null && v !== '') return v;
          } else if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') {
            return obj[k];
          }
        } catch {}
      }
      if (obj._data && obj._data !== obj) {
        for (const k of names) {
          if (obj._data[k] !== undefined && obj._data[k] !== null && obj._data[k] !== '') return obj._data[k];
        }
      }
      return null;
    };

    const harvestObject = (node, depth = 0, parentPickup = false) => {
      if (!node || typeof node !== 'object' || depth > 6) return;
      if (seenVisited.has(node)) return;
      seenVisited.add(node);

      if (Array.isArray(node)) {
        for (const item of node.slice(0, 600)) harvestObject(item, depth + 1, parentPickup);
        return;
      }

      const isPu = Boolean(
        parentPickup ||
          readProp(node, ['isPickup', 'isPickUp', 'getIsPickup', 'getIsPickUp', 'isFeatured', 'pickup', 'pickUp', 'isSelectPick'])
      );
      const rate = readProp(node, ['getRate', 'getProbability', 'getEmissionRate', 'getProvideRate', 'getRatio', 'rate', 'probability', 'emissionRate', 'provideRate', 'ratio']);

      const charId = readProp(node, ['getCharacterId', 'characterId', 'charId']);
      const summonId = readProp(node, ['getSummonId', 'summonId']);
      const equipId = readProp(node, ['getEquipmentId', 'equipmentId', 'weaponId']);
      if (charId) recordUnit(resolvePoolUnit('character', 0, charId, rate, isPu));
      if (summonId) recordUnit(resolvePoolUnit('summon', 0, summonId, rate, isPu));
      if (equipId) recordUnit(resolvePoolUnit('equipment', 0, equipId, rate, isPu));

      const genericId = readProp(node, ['getItemId', 'getTargetId', 'getUnitId', 'getRewardId', 'itemId', 'targetId', 'unitId', 'rewardId']);
      const genericType = readProp(node, ['getItemType', 'getTargetType', 'getUnitType', 'getRewardType', 'itemType', 'targetType', 'unitType', 'rewardType']);
      if (genericId && !charId && !summonId && !equipId) {
        recordUnit(resolvePoolUnit('', genericType, genericId, rate, isPu));
      }

      // Check step info
      const stepNo = readProp(node, ['getStep', 'getStepNo', 'getStepNumber', 'step', 'stepNo', 'stepNumber']);
      if (stepNo && Number(stepNo) > 0 && Number(stepNo) <= 20) {
        const sLabel = String(readProp(node, ['getDescription', 'getName', 'getText', 'getLabel', 'description', 'name', 'text']) || `Step ${stepNo}`);
        const sCost = Number(readProp(node, ['getCostCount', 'costCount', 'cost']) || 0);
        const sDraw = Number(readProp(node, ['getDrawCount', 'getLotteryCount', 'drawCount', 'count']) || 0);
        if (!steps.some((x) => x.stepNo === Number(stepNo))) {
          steps.push({ stepNo: Number(stepNo), label: sLabel, costCount: sCost, drawCount: sDraw });
        }
      }

      // Description text
      const dTxt = readProp(node, ['getDescription', 'getDetailText', 'getAttention', 'getNote', 'description', 'detailText', 'attention', 'note']);
      if (typeof dTxt === 'string' && dTxt.trim().length >= 8 && !descriptions.includes(dTxt.trim())) {
        descriptions.push(dTxt.trim());
      }

      // Traverse children (own keys + zero-arg getter arrays/objects)
      const keys = new Set(Object.keys(node));
      const proto = Object.getPrototypeOf(node);
      if (proto && proto !== Object.prototype) {
        for (const k of Object.getOwnPropertyNames(proto)) {
          if (/^get(Pickup|PickUp|SelectPick|Lineup|Lottery|Detail|Rate|Prob|Emission|Provide|Unit|Character|Summon|Equipment|Item|Step|Group|List|Data)/i.test(k)) {
            keys.add(k);
          }
        }
      }
      for (const k of keys) {
        if (k === 'constructor' || k === 'parent' || k === '_parent') continue;
        let val = null;
        try {
          if (typeof node[k] === 'function' && node[k].length === 0) val = node[k]();
          else if (typeof node[k] !== 'function') val = node[k];
        } catch {}
        if (!val || typeof val !== 'object') continue;
        const nextPu = parentPickup || /pickup|pick_?up|select_?pick|featured/i.test(k);
        if (Array.isArray(val) && val.length > 0 && typeof val[0] === 'number') {
          if (/char/i.test(k)) for (const id of val) recordUnit(resolvePoolUnit('character', 0, id, null, nextPu));
          else if (/summon/i.test(k)) for (const id of val) recordUnit(resolvePoolUnit('summon', 0, id, null, nextPu));
          else if (/equip|weapon/i.test(k)) for (const id of val) recordUnit(resolvePoolUnit('equipment', 0, id, null, nextPu));
          else if (nextPu) for (const id of val) recordUnit(resolvePoolUnit('', 0, id, null, true));
        } else {
          harvestObject(val, depth + 1, nextPu);
        }
      }
    };

    let source = 'summary_only';
    const gachaService = Singleton[SingletonConst.SERVICE_GACHA];

    // 1) Read-only GachaService detail / rate / lineup APIs (strictly NEVER calls play/draw/buy/set!)
    if (gachaService) {
      const READ_ONLY_PRIORITY = [
        'getDetail', 'getGachaDetail', 'getLotteryInfo', 'getProbability', 'getEmissionRate',
        'getProvideRate', 'getRate', 'getLineup', 'getPickup', 'getSelectPickList', 'getInfo',
      ];
      const WRITE_BLOCK_RE = /play|draw|exec|buy|use|set|update|post|send|delete|reset|exchange|confirm|selectPick$|save|commit/i;
      const proto = Object.getPrototypeOf(gachaService);
      const discovered = new Set(READ_ONLY_PRIORITY);
      for (const k of [...Object.keys(gachaService), ...(proto ? Object.getOwnPropertyNames(proto) : [])]) {
        if (
          typeof gachaService[k] === 'function' &&
          /^(get|fetch|load)/i.test(k) &&
          /(detail|rate|prob|lineup|lottery|emission|provide|pickup|select|step|info|item|unit)/i.test(k) &&
          !WRITE_BLOCK_RE.test(k)
        ) {
          discovered.add(k);
        }
      }
      for (const fnName of discovered) {
        if (typeof gachaService[fnName] !== 'function') continue;
        try {
          const raw = await withTimeout(callCb(gachaService[fnName], gachaService, gid), 5000, `读取卡池详情 ${fnName}`).catch(() => null);
          const payload = unwrapPayload(raw);
          if (payload && typeof payload === 'object') {
            const before = unitMap.size;
            harvestObject(payload, 0, false);
            if (unitMap.size > before) {
              source = 'live_api';
              break;
            }
          }
        } catch {}
      }

      // Also inspect the live list object for this gachaId
      if (typeof gachaService.getList === 'function') {
        try {
          const rawList = await withTimeout(callCb(gachaService.getList, gachaService), 6000, '读取卡池项').catch(() => null);
          const listRes = unwrapPayload(rawList);
          const liveList = (Array.isArray(listRes) && listRes) || (listRes && (listRes.gachaList || listRes.list)) || [];
          const hit = liveList.find((g) => Number(safeCall(g, 'getGachaId', 0) || (g && g._data && g._data.gachaId) || 0) === gid);
          if (hit) {
            const before = unitMap.size;
            harvestObject(hit, 0, false);
            if (unitMap.size > before && source === 'summary_only') source = 'live_api';
          }
        } catch {}
      }
    }

    // 2) Scan DAO *Gacha* master tables for rows belonging to gid
    try {
      for (const [k, arr] of Object.entries(dao || {})) {
        if (!Array.isArray(arr) || !/gacha/i.test(k) || /user/i.test(k)) continue;
        for (const row of arr) {
          const rowGid = Number(readProp(row, ['getGachaId', 'gachaId', 'getGachaMainId', 'gachaMainId']) || 0);
          if (rowGid === gid) {
            const before = unitMap.size;
            harvestObject(row, 0, /pickup|pick_?up|select/i.test(k));
            if (unitMap.size > before && source === 'summary_only') source = 'dao_master';
          }
        }
      }
    } catch {}

    const allUnits = [...unitMap.values()];
    // Normalize raw lottery rates / weights (Crave Saga often returns weights or 1/10000~1/1000000 integers like 5500 instead of 0~100%)
    const ratedUnits = allUnits.filter((u) => u.rate != null && u.rate > 0);
    const sumRawRate = ratedUnits.reduce((acc, u) => acc + u.rate, 0);
    let rateMode = 'percent';
    if (sumRawRate > 105) {
      let divisor = 0;
      if (sumRawRate >= 9500 && sumRawRate <= 10500) divisor = 100;
      else if (sumRawRate >= 95000 && sumRawRate <= 105000) divisor = 1000;
      else if (sumRawRate >= 950000 && sumRawRate <= 1050000) divisor = 10000;
      if (divisor > 0) {
        for (const u of ratedUnits) u.rate = Number((u.rate / divisor).toFixed(4));
      } else {
        rateMode = 'weight_share';
        for (const u of ratedUnits) u.rate = Number(((u.rate / sumRawRate) * 100).toFixed(3));
      }
    }
    allUnits.sort((a, b) => (b.isPickup ? 1 : 0) - (a.isPickup ? 1 : 0) || b.rarity - a.rarity || (b.rate || 0) - (a.rate || 0) || a.id - b.id);
    const pickupUnits = allUnits.filter((u) => u.isPickup);

    const groupDefs = [
      { key: 'character:4', label: 'SSR 魂友', kind: 'character', rarity: 4 },
      { key: 'summon:4', label: 'SSR 神器', kind: 'summon', rarity: 4 },
      { key: 'equipment:4', label: 'SSR 武器', kind: 'equipment', rarity: 4 },
      { key: 'character:3', label: 'SR 魂友', kind: 'character', rarity: 3 },
      { key: 'summon:3', label: 'SR 神器', kind: 'summon', rarity: 3 },
      { key: 'equipment:3', label: 'SR 武器', kind: 'equipment', rarity: 3 },
      { key: 'other', label: '其他可抽取（R / 武器）', kind: '', rarity: 0 },
    ];
    const groupBuckets = new Map(groupDefs.map((d) => [d.key, { ...d, items: [], totalRate: 0, ownedCount: 0 }]));
    for (const u of allUnits) {
      const k = `${u.kind}:${u.rarity}`;
      const bucket = groupBuckets.get(k) || groupBuckets.get('other');
      bucket.items.push(u);
      if (u.owned) bucket.ownedCount++;
      if (u.rate != null) bucket.totalRate += u.rate;
    }
    const lineupGroups = [...groupBuckets.values()]
      .filter((b) => b.items.length > 0)
      .map((b) => ({
        label: b.label,
        kind: b.kind,
        rarity: b.rarity,
        totalCount: b.items.length,
        ownedCount: b.ownedCount,
        totalRate: b.totalRate > 0 ? Number(b.totalRate.toFixed(3)) : null,
        items: b.items.slice(0, 80),
      }));

    steps.sort((a, b) => a.stepNo - b.stepNo);

    return {
      gachaId: gid,
      source,
      rateMode,
      totalPoolCount: allUnits.length,
      ownedPoolCount: allUnits.filter((u) => u.owned).length,
      pickupUnits: pickupUnits.slice(0, 30),
      lineupGroups,
      steps: steps.slice(0, 12),
      description: descriptions.join('\n\n').slice(0, 2000),
    };
  }

  /**
   * Read-only Official Notice Detail: fetches full text, HTML link, and embedded images.
   */
  async function getNoticeDetail(noticeId) {
    const nid = Number(noticeId) || 0;
    const core = getCore();
    if (!core.ready) throw new Error('游戏数据尚未就绪');
    const { dao, Singleton, SingletonConst } = core;

    const unwrapPayload = (res) => {
      if (!res) return null;
      if (Array.isArray(res) && res.length >= 2 && (typeof res[0] === 'number' || res[0] == null || typeof res[0] === 'boolean')) {
        return res[1];
      }
      return res;
    };

    const images = [];
    const addImg = (u) => {
      if (u && /^https?:\/\//i.test(u) && !images.includes(u)) images.push(u);
    };
    let bodyText = '';
    let detailUrl = '';

    const extractFromRecord = (raw) => {
      if (!raw || typeof raw !== 'object') return;
      const targets = [raw, raw._data].filter((x) => x && typeof x === 'object');
      const urlKeys = ['getUrl', 'getPageUrl', 'getDetailUrl', 'getWebUrl', 'getHtmlUrl', 'getLinkUrl', 'getNewsUrl', 'url', 'pageUrl', 'detailUrl', 'webUrl', 'htmlUrl', 'linkUrl'];
      const textKeys = ['getBody', 'getHtml', 'getDetail', 'getContent', 'getMessage', 'getDescription', 'getText', 'body', 'html', 'detail', 'content', 'message', 'description', 'text'];
      const imgKeys = ['getBannerUrl', 'getImageUrl', 'getBannerPath', 'getImagePath', 'bannerUrl', 'imageUrl', 'bannerPath', 'imagePath'];
      for (const t of targets) {
        if (!detailUrl) {
          for (const k of urlKeys) {
            try {
              const v = typeof t[k] === 'function' && t[k].length === 0 ? t[k]() : t[k];
              if (typeof v === 'string' && /^https?:\/\//i.test(v.trim())) { detailUrl = v.trim(); break; }
            } catch {}
          }
        }
        for (const k of imgKeys) {
          try {
            const v = typeof t[k] === 'function' && t[k].length === 0 ? t[k]() : t[k];
            if (typeof v === 'string' && /^https?:\/\//i.test(v.trim())) addImg(v.trim());
          } catch {}
        }
        for (const k of textKeys) {
          try {
            const v = typeof t[k] === 'function' && t[k].length === 0 ? t[k]() : t[k];
            if (typeof v === 'string' && v.trim()) {
              const imgMatches = v.match(/<img[^>]+src=["']([^"']+)["']/gi) || [];
              for (const m of imgMatches) {
                const sm = m.match(/src=["']([^"']+)["']/i);
                if (sm && sm[1]) addImg(sm[1]);
              }
              const cleaned = v
                .replace(/<br\s*\/?>/gi, '\n')
                .replace(/<\/p>/gi, '\n')
                .replace(/<[^>]+>/g, '')
                .replace(/&nbsp;/g, ' ')
                .replace(/&amp;/g, '&')
                .replace(/&lt;/g, '<')
                .replace(/&gt;/g, '>')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
              if (cleaned.length > bodyText.length) bodyText = cleaned;
            }
          } catch {}
        }
      }
    };

    // 1) Probe read-only news service detail methods
    if (nid > 0) {
      try {
        for (const [k, svcKey] of Object.entries(SingletonConst || {})) {
          if (!/^SERVICE_(NEWS|INFO|INFORMATION|NOTICE|ANNOUNCEMENT)/i.test(k)) continue;
          const svc = Singleton[svcKey];
          if (!svc) continue;
          for (const fnName of ['getDetail', 'getNewsDetail', 'getInformationDetail', 'getNoticeDetail', 'getData']) {
            if (typeof svc[fnName] !== 'function') continue;
            const raw = await withTimeout(callCb(svc[fnName], svc, nid), 5000, '读取公告正文').catch(() => null);
            const payload = unwrapPayload(raw);
            if (payload && typeof payload === 'object') {
              extractFromRecord(payload);
              if (payload.news) extractFromRecord(payload.news);
              if (payload.information) extractFromRecord(payload.information);
              if (payload.notice) extractFromRecord(payload.notice);
              if (bodyText || detailUrl) break;
            }
          }
        }
      } catch {}

      // 2) Inspect DAO record for this noticeId
      try {
        for (const [k, arr] of Object.entries(dao || {})) {
          if (!Array.isArray(arr) || !/(News|Notice|Information|Announce)/i.test(k)) continue;
          const hit = arr.find((r) => {
            const id = Number(
              safeCall(r, 'getNewsId', 0) ||
                safeCall(r, 'getInformationId', 0) ||
                safeCall(r, 'getNoticeId', 0) ||
                safeCall(r, 'getId', 0) ||
                (r && r._data && (r._data.newsId || r._data.informationId || r._data.id)) ||
                0
            );
            return id === nid;
          });
          if (hit) extractFromRecord(hit);
        }
      } catch {}
    }

    return {
      id: nid,
      bodyText: bodyText.slice(0, 6000),
      detailUrl,
      images: images.slice(0, 10),
    };
  }

  // ==================== 15. NON-INVASIVE GACHA OBSERVER & SAFE EVENT EXCHANGE ====================
  const gachaRecordQueue = [];
  let gachaObserverInstalled = false;

  function parseGachaResultItems(core, payload) {
    const items = [];
    const visited = new Set();
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const SummonMasterUtils = req('SummonMasterUtils');
    const EquipmentMasterUtils = req('EquipmentMasterUtils');
    const IT = (core && core.GameConst && core.GameConst.ITEM_TYPE) || {};

    const pushEntry = (obj) => {
      if (!obj || typeof obj !== 'object') return;
      const itemType = Number(safeCall(obj, 'getItemType', 0) || obj.itemType || (obj._data && obj._data.itemType) || 0);
      const itemId = Number(
        safeCall(obj, 'getItemId', 0) ||
        safeCall(obj, 'getCharacterId', 0) ||
        safeCall(obj, 'getSummonId', 0) ||
        safeCall(obj, 'getEquipmentId', 0) ||
        obj.itemId ||
        obj.characterId ||
        obj.summonId ||
        obj.equipmentId ||
        (obj._data && (obj._data.itemId || obj._data.characterId || obj._data.summonId || obj._data.equipmentId)) ||
        0
      );
      if (!itemId) return;
      let kind = 'unit';
      let name = String(safeCall(obj, 'getName', '') || obj.name || '').trim();
      let rarity = Number(safeCall(obj, 'getRarity', 0) || obj.rarity || (obj._data && obj._data.rarity) || 0);
      if ((IT.CHARACTER && itemType === IT.CHARACTER) || safeCall(obj, 'getCharacterId', 0)) {
        kind = 'character';
        const m = CharacterMasterUtils && CharacterMasterUtils.getMainMaster ? CharacterMasterUtils.getMainMaster(itemId) : null;
        if (m) {
          if (!name) name = String(safeCall(m, 'getName', '') || '');
          if (!rarity) rarity = Number(safeCall(m, 'getRarity', 0) || 0);
        }
      } else if ((IT.SUMMON && itemType === IT.SUMMON) || safeCall(obj, 'getSummonId', 0)) {
        kind = 'summon';
        const m = SummonMasterUtils && SummonMasterUtils.getMainMaster ? SummonMasterUtils.getMainMaster(itemId) : null;
        if (m) {
          if (!name) name = String(safeCall(m, 'getName', '') || '');
          if (!rarity) rarity = Number(safeCall(m, 'getRarity', 0) || 0);
        }
      } else if ((IT.EQUIPMENT && itemType === IT.EQUIPMENT) || safeCall(obj, 'getEquipmentId', 0)) {
        kind = 'equipment';
        const m = EquipmentMasterUtils && EquipmentMasterUtils.getMainMaster ? EquipmentMasterUtils.getMainMaster(itemId) : null;
        if (m) {
          if (!name) name = String(safeCall(m, 'getName', '') || '');
          if (!rarity) rarity = Number(safeCall(m, 'getRarity', 0) || 0);
        }
      }
      const isNew = Boolean(safeCall(obj, 'getIsNew', false) || safeCall(obj, 'isNew', false) || obj.isNew || (obj._data && obj._data.isNew));
      items.push({
        kind,
        id: itemId,
        name: name || `#${itemId}`,
        rarity,
        isNew,
      });
    };

    const walk = (node, depth = 0) => {
      if (!node || typeof node !== 'object' || depth > 4 || visited.has(node)) return;
      visited.add(node);
      if (Array.isArray(node)) {
        for (const el of node.slice(0, 60)) {
          if (el && typeof el === 'object') {
            const hasUnit = Boolean(
              safeCall(el, 'getItemId', 0) ||
              safeCall(el, 'getCharacterId', 0) ||
              safeCall(el, 'getSummonId', 0) ||
              el.itemId || el.characterId || el.summonId ||
              (el._data && (el._data.itemId || el._data.characterId || el._data.summonId))
            );
            if (hasUnit) pushEntry(el);
            else walk(el, depth + 1);
          }
        }
        return;
      }
      for (const key of ['resultList', 'gachaResultList', 'results', 'items', 'rewards', 'dropList', 'lotList', 'data', 'result']) {
        if (node[key]) walk(node[key], depth + 1);
      }
    };

    walk(payload, 0);
    return items;
  }

  function installGachaObserver() {
    if (gachaObserverInstalled) return true;
    try {
      const core = getCore();
      if (!core.ready || !core.Singleton || !core.SingletonConst) return false;
      const gachaService = core.Singleton[core.SingletonConst.SERVICE_GACHA];
      if (!gachaService || typeof gachaService.play !== 'function') return false;
      if (gachaService.__csGachaObserved) {
        gachaObserverInstalled = true;
        return true;
      }
      const origPlay = gachaService.play;
      const wrappedPlay = function (...args) {
        const currentCore = getCore();
        const gachaId = Number(args[0]) || 0;
        const { ItemUtils, GameConst, dao } = currentCore || {};
        const readGems = () => {
          try {
            if (!ItemUtils || !GameConst || !GameConst.ITEM_TYPE || !GameConst.ITEM_ID) return null;
            const free = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0);
            const paid = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0);
            return free + paid;
          } catch {
            return null;
          }
        };
        const gemsBefore = readGems();
        const playFingerprint = currentCore && currentCore.basic ? computeAccountFingerprint(currentCore.basic) : '';
        let gachaName = gachaId ? `卡池 #${gachaId}` : '抽卡';
        try {
          const GachaMasterUtils = req('GachaMasterUtils');
          const m = GachaMasterUtils && typeof GachaMasterUtils.getMainMaster === 'function' ? GachaMasterUtils.getMainMaster(gachaId) : null;
          if (m && typeof m.getName === 'function' && m.getName()) gachaName = String(m.getName());
          else if (dao && Array.isArray(dao.GachaMainMasters)) {
            const hit = dao.GachaMainMasters.find((x) => Number(safeCall(x, 'getGachaId', 0)) === gachaId);
            if (hit) gachaName = String(safeCall(hit, 'getName', gachaName) || gachaName);
          }
        } catch {}

        const cbIndex = args.findIndex((a) => typeof a === 'function');
        if (cbIndex >= 0) {
          const origCb = args[cbIndex];
          args[cbIndex] = function (...cbArgs) {
            try {
              const first = cbArgs[0];
              const replyPayload = cbArgs.length <= 1 ? cbArgs[0] : cbArgs;
              const isErr =
                first === false ||
                (typeof first === 'number' && first !== 0) ||
                (first && typeof first === 'object' && first.errStatus != null && Number(first.errStatus) !== 0) ||
                !isServiceReplyOk(replyPayload);
              if (!isErr && cbArgs.some((x) => x != null)) {
                const gemsAfter = readGems();
                const costGems = gemsBefore != null && gemsAfter != null && gemsBefore > gemsAfter ? gemsBefore - gemsAfter : 0;
                const liveCore = getCore();
                const liveFp = liveCore && liveCore.basic ? computeAccountFingerprint(liveCore.basic) : '';
                const ownerFp = playFingerprint || liveFp;
                const items = parseGachaResultItems(liveCore, cbArgs);
                const drawCount = Math.max(1, items.length || Number(args[2]) || 1);
                if (ownerFp && (!liveFp || liveFp === ownerFp)) {
                  gachaRecordQueue.push({
                    id: `auto_${Date.now()}_${gachaId}_${Math.random().toString(36).slice(2, 6)}`,
                    ts: Date.now(),
                    accountFingerprint: ownerFp,
                    gachaId,
                    gachaName,
                    drawCount,
                    costGems,
                    isFree: costGems === 0,
                    source: 'auto',
                    items,
                  });
                  if (gachaRecordQueue.length > 100) gachaRecordQueue.splice(0, gachaRecordQueue.length - 100);
                }
              }
            } catch {}
            return origCb.apply(this, cbArgs);
          };
        }
        return origPlay.apply(this, args);
      };
      gachaService.play = wrappedPlay;
      try {
        Object.defineProperty(gachaService, '__csGachaObserved', { value: true, enumerable: false });
      } catch {}
      gachaObserverInstalled = true;
      return true;
    } catch {
      return false;
    }
  }

  function drainGachaRecords(expectedFingerprint = '') {
    installGachaObserver();
    if (gachaRecordQueue.length === 0) return [];
    let exp = String(expectedFingerprint || '').trim();
    if (!exp) {
      const core = getCore();
      exp = core && core.basic ? computeAccountFingerprint(core.basic) : '';
    }
    if (!exp) return [];
    const matched = [];
    const kept = [];
    for (const r of gachaRecordQueue) {
      if (r && r.accountFingerprint === exp) matched.push(r);
      else if (r && r.accountFingerprint) kept.push(r);
    }
    gachaRecordQueue.length = 0;
    for (const k of kept) gachaRecordQueue.push(k);
    return matched;
  }

  function resolveExchangeService(core) {
    const { Singleton, SingletonConst } = core;
    const candidates = [
      Singleton && SingletonConst && Singleton[SingletonConst.SERVICE_EXCHANGE],
      Singleton && SingletonConst && Singleton[SingletonConst.SERVICE_SHOP],
    ].filter(Boolean);
    for (const svc of candidates) {
      // Only accept explicit exchange methods; never fall back to generic shop `purchase`
      for (const methodName of ['exchange', 'buyExchange', 'purchaseExchange']) {
        if (typeof svc[methodName] === 'function') {
          const arity = svc[methodName].length;
          if (arity === 0 || arity === 3) {
            return { svc, methodName };
          }
        }
      }
    }
    return null;
  }

  async function previewEventExchange(exchangeId, requestedItems = [], opts = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const fp = computeAccountFingerprint(core.basic);
    if (opts && opts.expectedAccountFingerprint && String(opts.expectedAccountFingerprint) !== fp) {
      throw new Error('当前账号已变化，已中止交换所预览');
    }
    const { dao, GameConst, ItemUtils } = core;
    const ItemMasterUtils = req('ItemMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const IT = (GameConst && GameConst.ITEM_TYPE) || {};
    const exId = Number(exchangeId) || 0;
    if (!exId) throw new Error('无效的交换所 ID');

    const exSvc = core.Singleton && core.SingletonConst && core.Singleton[core.SingletonConst.SERVICE_EXCHANGE];
    const shopSvc = core.Singleton && core.SingletonConst && core.Singleton[core.SingletonConst.SERVICE_SHOP];
    const syncTargets = [];
    if (exSvc && typeof exSvc.getUserData === 'function') syncTargets.push(exSvc);
    if (shopSvc && shopSvc !== exSvc && typeof shopSvc.getUserData === 'function') syncTargets.push(shopSvc);
    const hasSyncApi = syncTargets.length > 0;
    for (const syncSvc of syncTargets) {
      const syncRes = await withTimeout(callCb(syncSvc.getUserData, syncSvc), 12000, '同步交换所库存');
      if (!isServiceReplyOk(syncRes) || (syncRes && syncRes.errStatus != null && Number(syncRes.errStatus) !== 0)) {
        throw new Error('同步交换所最新库存失败，已中止预览');
      }
    }

    const nowDate = DateTimeUtils && typeof DateTimeUtils.getCurrentDate === 'function'
      ? DateTimeUtils.getCurrentDate()
      : null;
    const isOpenByDate = (obj) => {
      if (!DateTimeUtils || !nowDate || typeof DateTimeUtils.isDateInRange !== 'function') return true;
      if (typeof obj.getFromDate === 'function' && typeof obj.getToDate === 'function') {
        try {
          return Boolean(DateTimeUtils.isDateInRange(nowDate, obj.getFromDate(), obj.getToDate()));
        } catch {
          return false;
        }
      }
      return true;
    };

    const exMainMaster = Array.isArray(dao.ExchangeMainMasters)
      ? dao.ExchangeMainMasters.find((m) => Number(safeCall(m, 'getExchangeId', 0)) === exId)
      : null;
    const exchangeClosed = Boolean(exMainMaster && !isOpenByDate(exMainMaster));

    const hasHistoryTable = Array.isArray(dao.UserExchangeHistories);
    const historyMap = new Map();
    if (hasHistoryTable) {
      for (const h of dao.UserExchangeHistories) {
        const lid = Number(safeCall(h, 'getListId', 0));
        if (lid) historyMap.set(lid, Number(safeCall(h, 'getCount', 0) || safeCall(h, 'getExchangeCount', 0)));
      }
    }

    const detailMap = new Map();
    for (const d of dao.ExchangeDetailMasters || []) {
      if (Number(safeCall(d, 'getExchangeId', 0)) === exId) {
        detailMap.set(Number(safeCall(d, 'getListId', 0)), d);
      }
    }

    const defaultReserve = Math.max(0, Math.floor(Number(opts && opts.reserveTokens) || 0));
    const reserveByToken = opts && opts.reserveByToken && typeof opts.reserveByToken === 'object' ? opts.reserveByToken : null;

    const reqList = Array.isArray(requestedItems) ? requestedItems : [];
    const verifiedItems = [];
    const rejectedItems = [];
    const costByTokenKey = new Map();
    const seenReqListIds = new Set();

    for (const reqItem of reqList) {
      const listId = Number(reqItem && reqItem.listId) || 0;
      const qty = Math.floor(Number(reqItem && reqItem.qty) || 0);
      if (!listId || qty <= 0) {
        rejectedItems.push({ listId, reason: '兑换商品或数量无效' });
        continue;
      }
      if (seenReqListIds.has(listId)) {
        rejectedItems.push({ listId, reason: '重复的商品条目，请勿重复选择' });
        continue;
      }
      seenReqListIds.add(listId);
      if (exchangeClosed) {
        rejectedItems.push({ listId, reason: '该交换所活动已关闭或未在开放期内' });
        continue;
      }
      const d = detailMap.get(listId);
      if (!d) {
        rejectedItems.push({ listId, reason: '商品已下架或不存在' });
        continue;
      }
      const name = String(safeCall(d, 'getName', `商品 #${listId}`));
      if (!isOpenByDate(d)) {
        rejectedItems.push({ listId, name, reason: '商品未在兑换开放期内或已过期' });
        continue;
      }
      const costType = Number(safeCall(d, 'getCostItemType', 0));
      const costId = Number(safeCall(d, 'getCostItemId', 0));
      const costCount = Number(safeCall(d, 'getCostCount', 0));
      const skuId = Number(safeCall(d, 'getSkuId', 0) || 0);
      const rawLimit = safeCall(d, 'getLimitCount', null) ?? safeCall(d, 'getExchangeLimit', null);
      const limit = rawLimit != null ? Number(rawLimit) : NaN;
      const costMaster = costId && ItemMasterUtils ? ItemMasterUtils.getMainMaster(costId) : null;
      const costName = String(safeCall(costMaster, 'getName', ''));

      const isGemOrPaid =
        skuId !== 0 ||
        (IT.FREE_GEM != null && costType === Number(IT.FREE_GEM)) ||
        (IT.PAID_GEM != null && costType === Number(IT.PAID_GEM)) ||
        (IT.BALANCE_GEM != null && costType === Number(IT.BALANCE_GEM)) ||
        /(神絆石|神绊石|原神石|ジェム|有償|有偿|課金|课金|DMMポイント)/i.test(costName);

      if (isGemOrPaid) {
        rejectedItems.push({ listId, name, reason: '安全红线拦截：禁止消耗神绊石或付费货币' });
        continue;
      }
      if (!Number.isSafeInteger(costType) || costType <= 0 || !Number.isSafeInteger(costId) || costId <= 0) {
        rejectedItems.push({ listId, name, reason: '货币类型或币种 ID 未知，拒绝兑换' });
        continue;
      }
      if (!Number.isSafeInteger(costCount) || costCount <= 0) {
        rejectedItems.push({ listId, name, reason: '价格字段无法核实' });
        continue;
      }
      if (!Number.isSafeInteger(limit) || limit < 0) {
        rejectedItems.push({ listId, name, reason: '限购上限无法核实' });
        continue;
      }
      if (limit > 0 && !hasHistoryTable) {
        rejectedItems.push({ listId, name, reason: '无法同步已兑换记录，无法核实剩余限购次数' });
        continue;
      }
      const used = historyMap.get(listId) || 0;
      const remain = limit > 0 ? Math.max(0, limit - used) : -1;
      if (remain === 0) {
        rejectedItems.push({ listId, name, reason: '商品已兑完（剩余 0）' });
        continue;
      }
      if (remain > 0 && qty > remain) {
        rejectedItems.push({ listId, name, reason: `剩余可换仅 ${remain} 件（申请 ${qty} 件），请重新确认数量` });
        continue;
      }

      const ownedCost = ItemUtils && typeof ItemUtils.getItemCountByTypeAndId === 'function'
        ? Number(ItemUtils.getItemCountByTypeAndId(costType, costId))
        : NaN;
      if (!Number.isFinite(ownedCost) || ownedCost < 0) {
        rejectedItems.push({ listId, name, reason: '无法确认当前代币库存' });
        continue;
      }
      const tokenKey = `${costType}:${costId}`;
      const tokenReserve = reserveByToken && tokenKey in reserveByToken
        ? Math.max(0, Math.floor(Number(reserveByToken[tokenKey]) || 0))
        : defaultReserve;
      const usedTokensSoFar = costByTokenKey.get(tokenKey) || 0;
      const totalCost = qty * costCount;
      const maxSpendable = Math.max(0, ownedCost - tokenReserve);
      if (usedTokensSoFar + totalCost > maxSpendable) {
        rejectedItems.push({
          listId,
          name,
          reason: `扣除预留 ${tokenReserve} 后代币不足（需 ${totalCost}，当前可用 ${Math.max(0, maxSpendable - usedTokensSoFar)}）`,
        });
        continue;
      }
      costByTokenKey.set(tokenKey, usedTokensSoFar + totalCost);
      verifiedItems.push({
        listId,
        name,
        qty,
        unitCost: costCount,
        totalCost,
        costType,
        costId,
        costName: costName || `代币 #${costId}`,
        ownedCost,
        reserveTokens: tokenReserve,
        usedBefore: used,
        remain,
      });
    }

    const svcInfo = resolveExchangeService(core);
    return {
      exchangeId: exId,
      accountFingerprint: fp,
      reserveTokens: defaultReserve,
      hasSyncApi,
      canAutoExecute: Boolean(svcInfo && hasSyncApi),
      serviceMethod: svcInfo ? svcInfo.methodName : '',
      verifiedItems,
      rejectedItems,
      totalCost: verifiedItems.reduce((s, x) => s + x.totalCost, 0),
    };
  }

  async function runEventExchange(payload = {}) {
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止活动兑换' };
    await ensureInGame();
    if (stopRequested) return { status: 'stopped', summary: '已按请求停止活动兑换' };
    if (payload && payload.expectedAccountKey) checkWriteContext(payload);
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { dao, GameConst, ItemUtils } = core;
    const fp = computeAccountFingerprint(core.basic);
    if (!payload.expectedAccountFingerprint || String(payload.expectedAccountFingerprint) !== fp) {
      return { status: 'blocked', summary: '账号身份已变化，已取消活动商店兑换，请重新预览确认' };
    }
    const itemsReq = Array.isArray(payload.items) ? payload.items : [];
    if (itemsReq.length === 0) return { status: 'skipped', summary: '未选择任何可兑换商品' };

    const reserveTokens = Math.max(0, Math.floor(Number(payload.reserveTokens) || 0));
    const fresh = await previewEventExchange(payload.exchangeId, itemsReq, {
      expectedAccountFingerprint: payload.expectedAccountFingerprint,
      reserveTokens,
      reserveByToken: payload.reserveByToken,
    });
    if (!fresh.canAutoExecute) {
      return {
        status: 'unsupported',
        summary: fresh.hasSyncApi
          ? '当前游戏客户端未暴露标准交换所直连方法，请在游戏内交换所按预览清单手动兑换（毕业估算不受影响）。'
          : '当前游戏客户端缺少交换所实时库存同步接口，为防价格/限购漂移仅允许只读预览，请在游戏内手动兑换。',
      };
    }
    // Atomic pre-flight check: ANY rejected, missing, repriced, re-currencied or reduced item aborts the whole batch BEFORE any submission
    if (fresh.rejectedItems.length > 0 || fresh.verifiedItems.length !== itemsReq.length) {
      const firstReason = (fresh.rejectedItems[0] && fresh.rejectedItems[0].reason) || '部分商品已下架、售罄或超出预留代币';
      return {
        status: 'blocked',
        summary: `整单核对未通过（零提交）：${firstReason}，请重新预览确认`,
      };
    }

    const reqById = new Map(itemsReq.map((x) => [Number(x.listId), x]));
    for (const v of fresh.verifiedItems) {
      const orig = reqById.get(v.listId);
      if (
        !orig ||
        Number(orig.qty) !== v.qty ||
        (orig.unitCost != null && Number(orig.unitCost) !== v.unitCost) ||
        (orig.costType != null && Number(orig.costType) !== v.costType) ||
        (orig.costId != null && Number(orig.costId) !== v.costId)
      ) {
        return {
          status: 'blocked',
          summary: `商品「${v.name}」价格、币种或可兑数量与确认清单不一致（零提交），请重新预览确认`,
        };
      }
    }

    const svcInfo = resolveExchangeService(core);
    const readGems = () => {
      if (!ItemUtils || !GameConst?.ITEM_TYPE || !GameConst?.ITEM_ID) return { free: 0, paid: 0 };
      return {
        free: Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0),
        paid: Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0),
      };
    };
    const readUsedCount = (listId) => {
      for (const h of dao.UserExchangeHistories || []) {
        if (Number(safeCall(h, 'getListId', 0)) === listId) {
          return Number(safeCall(h, 'getCount', 0) || safeCall(h, 'getExchangeCount', 0));
        }
      }
      return 0;
    };

    let exchangedCount = 0;
    let totalTokensSpent = 0;
    const completedItems = [];
    for (let idx = 0; idx < fresh.verifiedItems.length; idx++) {
      const item = fresh.verifiedItems[idx];
      if (stopRequested) {
        refreshGlobalHeader();
        return {
          status: 'stopped',
          exchangedCount,
          totalTokensSpent,
          completedItems,
          summary: `已停止活动兑换（已确认完成 ${exchangedCount} 项，实际消耗 ${totalTokensSpent} 代币）`,
        };
      }
      const liveFp = computeAccountFingerprint(getCore().basic);
      if (liveFp !== fp) {
        return {
          status: 'blocked',
          exchangedCount,
          totalTokensSpent,
          completedItems,
          summary: `兑换过程中账号发生变化，已停止后续兑换（此前已完成 ${exchangedCount} 项）`,
        };
      }

      // For every item after the first (idx > 0), re-sync and re-verify live price, currency, stock, and reserve BEFORE submitting!
      if (idx > 0) {
        const recheck = await previewEventExchange(
          payload.exchangeId,
          [{ listId: item.listId, qty: item.qty }],
          {
            expectedAccountFingerprint: fp,
            reserveTokens,
            reserveByToken: payload.reserveByToken,
          }
        );
        if (stopRequested) {
          refreshGlobalHeader();
          return {
            status: 'stopped',
            exchangedCount,
            totalTokensSpent,
            completedItems,
            summary: `已停止活动兑换（已确认完成 ${exchangedCount} 项，实际消耗 ${totalTokensSpent} 代币）`,
          };
        }
        const rv = recheck.verifiedItems && recheck.verifiedItems[0];
        if (
          !recheck.canAutoExecute ||
          recheck.rejectedItems.length > 0 ||
          !rv ||
          rv.listId !== item.listId ||
          rv.qty !== item.qty ||
          rv.unitCost !== item.unitCost ||
          rv.costType !== item.costType ||
          rv.costId !== item.costId
        ) {
          refreshGlobalHeader();
          const reason =
            (recheck.rejectedItems[0] && recheck.rejectedItems[0].reason) ||
            '价格、币种、限购余量或代币预留已发生变化';
          return {
            status: 'blocked',
            exchangedCount,
            totalTokensSpent,
            completedItems,
            summary: `兑换「${item.name}」前实时复核未通过（${reason}），已中止剩余项（此前已确认完成 ${exchangedCount} 项，实际消耗 ${totalTokensSpent} 代币），请重新预览`,
          };
        }
      }

      const beforeOwned = Number(ItemUtils.getItemCountByTypeAndId(item.costType, item.costId));
      const beforeUsed = readUsedCount(item.listId);
      if (!Number.isFinite(beforeOwned) || beforeOwned - item.totalCost < item.reserveTokens) {
        return {
          status: 'blocked',
          exchangedCount,
          totalTokensSpent,
          completedItems,
          summary: `兑换「${item.name}」前核对余额将跌破预留 ${item.reserveTokens}，已中止后续兑换（此前已完成 ${exchangedCount} 项）`,
        };
      }

      const gemsBefore = readGems();
      let res;
      try {
        res = await withTimeout(
          writeCb(svcInfo.svc[svcInfo.methodName], svcInfo.svc, item.listId, item.qty),
          15000,
          `兑换「${item.name}」`
        );
      } catch (err) {
        refreshGlobalHeader();
        return {
          status: 'unconfirmed',
          exchangedCount,
          totalTokensSpent,
          completedItems,
          summary: `兑换「${item.name}」请求超时或异常（${err && err.message ? err.message : '未知错误'}），结果待核对，已停止后续兑换（此前已确认完成 ${exchangedCount} 项，消耗 ${totalTokensSpent} 代币）`,
        };
      }
      if (!isServiceReplyOk(res) || (res && res.errStatus != null && Number(res.errStatus) !== 0)) {
        refreshGlobalHeader();
        const codeText = res && res.errStatus != null ? `（错误码 ${res.errStatus}）` : '';
        return {
          status: 'failed',
          exchangedCount,
          totalTokensSpent,
          completedItems,
          summary: `兑换「${item.name}」失败${codeText}，已停止后续兑换（此前已确认完成 ${exchangedCount} 项，消耗 ${totalTokensSpent} 代币）`,
        };
      }
      const gemsAfter = readGems();
      if (gemsAfter.paid < gemsBefore.paid || gemsAfter.free < gemsBefore.free) {
        throw new Error('安全熔断：活动商店兑换期间检测到神绊石减少，已立即中止后续兑换');
      }

      // Strictly verify observed token deduction & exchange history increment against expected cost/qty!
      const afterOwned = Number(ItemUtils.getItemCountByTypeAndId(item.costType, item.costId));
      const afterUsed = readUsedCount(item.listId);
      const observedSpent = Number.isFinite(afterOwned) && Number.isFinite(beforeOwned) ? beforeOwned - afterOwned : NaN;
      const observedUsedDelta = afterUsed - beforeUsed;
      const isLimitedItem = item.remain > 0;

      // Overcharge alert: server deducted MORE than confirmed totalCost!
      if (Number.isFinite(observedSpent) && observedSpent > item.totalCost) {
        refreshGlobalHeader();
        return {
          status: 'overcharged',
          exchangedCount,
          totalTokensSpent: totalTokensSpent + observedSpent,
          observedOvercharge: observedSpent - item.totalCost,
          completedItems,
          summary: `⚠️ 异常超扣告警：「${item.name}」预期消耗 ${item.totalCost} 代币，实际扣除 ${observedSpent} 代币（超扣 ${observedSpent - item.totalCost}），已立即中止后续兑换，请到游戏内核对`,
        };
      }

      const costMatchesExactly = Number.isFinite(observedSpent) && observedSpent === item.totalCost;
      const usedMatchesExactly = !isLimitedItem || observedUsedDelta === item.qty;

      if (!costMatchesExactly || !usedMatchesExactly) {
        refreshGlobalHeader();
        const obsNote = Number.isFinite(observedSpent) && observedSpent > 0 ? `（观测到余额减少 ${observedSpent}，历史增加 ${observedUsedDelta}）` : `（观测到历史增加 ${observedUsedDelta}，余额未变动）`;
        return {
          status: 'unconfirmed',
          exchangedCount,
          totalTokensSpent,
          observedDeltaTokens: Number.isFinite(observedSpent) && observedSpent > 0 ? observedSpent : 0,
          observedDeltaUsed: Math.max(0, observedUsedDelta),
          completedItems,
          summary: `兑换「${item.name}×${item.qty}」回执与实际扣款/限购变化不完全一致${obsNote}，已标记待核对并停止后续兑换（不自动重试、不按计划金额虚报完成）`,
        };
      }

      exchangedCount++;
      totalTokensSpent += observedSpent;
      completedItems.push({ listId: item.listId, name: item.name, qty: item.qty, spent: observedSpent });
      await sleep(280);
    }

    refreshGlobalHeader();
    return {
      status: 'done',
      exchangedCount,
      totalTokensSpent,
      completedItems,
      summary: `已完成 ${exchangedCount} 项活动兑换（实际消耗 ${totalTokensSpent} 代币：${completedItems.slice(0, 5).map((x) => `${x.name}×${x.qty}`).join('、')}）`,
    };
  }

  Object.defineProperty(window, '__CS_HELPER__', {
    value: {
      version: '3.0.0-tw.14.quest6',
    getSnapshot,
    requestStop,
    clearStop,
    detectCapabilities,
    runDiagnosticsProbe,
    getPreloadAssetManifest,
    setPowerSaver,
    reclaimIdleMemory,
    getPartyStatus,
    getAccountIdentity,
    recoveryProbe,
    reconcileRaid: exclusiveAction(reconcileRaid),
    reconcileQuestBattle: exclusiveAction(reconcileQuestBattle),
    ensureInGame,
    navigateTo: exclusiveAction(navigateTo),
    closeSafePopups,
    runTask: exclusiveAction(runTask),
    previewEquipSale,
    scanUnreadStories,
    mineNextStory: exclusiveAction(mineNextStory),
    pushNextQuestStep: exclusiveAction(pushNextQuestStep),
    getRepeatableQuestStages,
    getFavoriteQuestStages,
    skipFavoriteQuests: exclusiveAction(skipFavoriteQuests),
    raidNextStep: exclusiveAction(raidNextStep),
    claimRaidResultsOnly: exclusiveAction(claimRaidResultsOnly),
    pollActiveBattle,
    getRingOverview,
    drawRingBatch: exclusiveAction(drawRingBatch),
    installRingAbility: exclusiveAction(installRingAbility),
    getDeckOverview,
    autoOrganizeDeck: exclusiveAction(autoOrganizeDeck),
    previewDeckUpgradeAndForge,
    upgradeAndForgeDeck: exclusiveAction(upgradeAndForgeDeck),
    upgradeSingleUnit: exclusiveAction(upgradeSingleUnit),
    exceedLimitByPiece: exclusiveAction(exceedLimitByPiece),
    organizeDeckEquipmentsOnly: exclusiveAction(organizeDeckEquipmentsOnly),
    autoOrganizeSixAttrDecks: exclusiveAction(autoOrganizeSixAttrDecks),
    getSixAttrTargetDeckIds,
    buildEventBoostDeck: exclusiveAction(buildEventBoostDeck),
    copyDeck: exclusiveAction(copyDeck),
    renameDeck: exclusiveAction(renameDeck),
    clearDeck: exclusiveAction(clearDeck),
    exportDeckPreset,
    inspectDeckPresetDiff,
    applyDeckPreset: exclusiveAction(applyDeckPreset),
    collectSmartDeckRoster,
    applySmartDeckPlan: exclusiveAction(applySmartDeckPlan),
    configureI18n,
    drainPendingTranslations,
    applyTranslations,
    releaseFailedTranslations,
    getScoreAttackOverview,
    toggleScoreAttackOrder: exclusiveAction(toggleScoreAttackOrder),
    skipScoreAttackStage: exclusiveAction(skipScoreAttackStage),
    scoreAttackNextStep: exclusiveAction(scoreAttackNextStep),
    getWikiData,
    locateWikiTarget,
    getWikiDetail,
    searchWikiByEffect,
    findWikiDrops,
    previewWikiUpgrade,
    previewWikiBreakthrough,
    getRaidBossCatalog,
    getWeaponQuestOverview,
    runWeaponQuestFarm: exclusiveAction(runWeaponQuestFarm),
    exportMasterTextById,
    getUpdateAndScheduleArchive,
    getGachaPoolDetail,
    getNoticeDetail,
    installGachaObserver,
    drainGachaRecords,
    previewEventExchange,
    runEventExchange: exclusiveAction(runEventExchange),
    },
    writable: true,
    configurable: true,
    enumerable: false,
  });

  return true;
})();
