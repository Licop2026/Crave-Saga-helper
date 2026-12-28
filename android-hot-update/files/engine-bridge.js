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
  if (window.__CS_HELPER__ && window.__CS_HELPER__.version === '2.17.0') {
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

  function getHarvestStorageKey(core) {
    try {
      const ucd = core && core.basic && typeof core.basic.getUserCd === 'function' ? String(core.basic.getUserCd() || '') : '';
      if (ucd) return `${HARVEST_SEED_STORAGE_KEY}_${ucd}`;
    } catch {}
    return HARVEST_SEED_STORAGE_KEY;
  }

  function loadRememberedHarvestSeeds(core) {
    try {
      const key = getHarvestStorageKey(core);
      const scoped = localStorage.getItem(key);
      if (scoped) return JSON.parse(scoped) || {};
      return JSON.parse(localStorage.getItem(HARVEST_SEED_STORAGE_KEY) || '{}') || {};
    } catch {
      return {};
    }
  }

  function saveRememberedHarvestSeeds(map, core) {
    try {
      localStorage.setItem(getHarvestStorageKey(core), JSON.stringify(map || {}));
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
      if (!node) return;
      if (!isRoot && node.active === false) return;
      const comps = node._components || [];
      for (const comp of comps) {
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

  function detectFatalTitlePopup(core) {
    if (!core || !core.ready || !core.scene) return null;
    const fatalRe = /データの?不整合|タイトル(?:画面)?へ戻ります|数据不一致|數據不一致|将跳转至标题画面|セッションが切れ|再ログイン/i;
    for (const { node } of countOpenPopups(core)) {
      let text = '';
      const collect = (n) => {
        if (!n || n.active === false || n.activeInHierarchy === false) return;
        for (const c of n._components || []) {
          if (typeof (c && c.string) === 'string') text += c.string;
        }
        for (const child of n.children || []) collect(child);
      };
      collect(node);
      if (fatalRe.test(text.replace(/\s+/g, ''))) {
        return { text: '游戏提示数据异常或需返回标题，已停止后续请求' };
      }
    }
    return null;
  }

  function closeSafePopups(includeBulkConfirm = false) {
    const core = getCore();
    if (!core.ready || !core.scene) return 0;
    if (detectFatalTitlePopup(core)) return 0;
    const ButtonUtils = req('ButtonUtils');
    const popups = countOpenPopups(core);
    let closed = 0;
    const safePattern = includeBulkConfirm
      ? /SimpleTextPopup|SimpleFullWidthTextPopup|MessagePopup|LikeCountNoticePopup|ReceiveItemListPopup|RandomReceiveListPopup|ReceiveListPopup|DailyBulkSkipBattleEndResult|DailyBulkSkipConfirmPopup|NewsView|UserLevelUpPopup|BattleFirstClearRewardPopup|FirstClearRewardPopup|ReleaseNewStoryPopup|ReleaseNewUnitPopup|ReleaseNewAreaPopup|BattleFriendRequestPopup|FriendRequestPopup|AchieveUserListPopup/i
      : /SimpleTextPopup|SimpleFullWidthTextPopup|MessagePopup|LikeCountNoticePopup|ReceiveItemListPopup|DailyBulkSkipBattleEndResult|NewsView/i;
    for (const item of popups) {
      const { name, comp } = item;
      if (safePattern.test(name)) {
        try {
          if (typeof comp._onTapCloseButton === 'function') {
            comp._onTapCloseButton();
            closed++;
          } else if (typeof comp.close === 'function') {
            comp.close();
            closed++;
          } else if (comp.okButton && comp.okButton.node) {
            comp.okButton.node.emit('touchend');
            closed++;
          }
        } catch {}
      }
    }
    if (closed > 0 && ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
      try { ButtonUtils.enableAllButtons(); } catch {}
    }
    return closed;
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
    try {
      for (const m of ShopUtils.getActiveMainMasters() || []) {
        shopIds.add(m.getShopId());
      }
    } catch {}
    for (const sid of Object.values(ShopSceneConst.SHOP_ID || {})) {
      if (sid !== ShopSceneConst.SHOP_ID.GOLD && sid !== ShopSceneConst.SHOP_ID.VESTORIA_PASS) {
        shopIds.add(sid);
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
      for (const d of details) {
        if (!d) continue;
        const listId = d.getListId();
        if (seenListIds.has(listId)) continue;
        const skuId = typeof d.getSkuId === 'function' ? d.getSkuId() : 0;
        const costCount = typeof d.getCostCount === 'function' ? d.getCostCount() : 999;
        if (skuId !== 0 || costCount !== 0) continue;
        if (ShopUtils.isOrderPack && ShopUtils.isOrderPack(shopId, listId)) continue;

        const remain = ShopUtils.getRemainCount(d);
        if (remain === undefined || remain <= 0) continue;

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
  async function recoverApIfNeeded(minApNeeded, maxPotionsAllowed = 5) {
    const core = getCore();
    if (!core.ready || !core.basic) return { used: 0, ap: 0, items: [] };
    const { Singleton, SingletonConst, GameConst, ItemUtils, UserUtils } = core;
    const ItemMasterUtils = req('ItemMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const itemService = Singleton[SingletonConst.SERVICE_ITEM];

    let curAp = UserUtils.getUserBasicData().getCurrentStamina();
    if (curAp >= minApNeeded || maxPotionsAllowed <= 0 || !itemService || !ItemMasterUtils || !DateTimeUtils) {
      return { used: 0, ap: curAp, items: [] };
    }

    const now = DateTimeUtils.getCurrentDate();
    const candidates = (ItemMasterUtils.getItemsByType(GameConst.ITEM_TYPE.AP_RECOVERY) || [])
      .filter((m) => DateTimeUtils.isDateInRange(now, m.getFromDate(), m.getToDate()))
      .slice()
      .sort((a, b) => {
        const aLim = a.getToDate() && a.getToDate() < GameConst.MAX_TO_DATE ? 0 : 1;
        const bLim = b.getToDate() && b.getToDate() < GameConst.MAX_TO_DATE ? 0 : 1;
        if (aLim !== bLim) return aLim - bLim;
        if (aLim === 0 && a.getToDate() !== b.getToDate()) return a.getToDate() - b.getToDate();
        return b.getItemId() - a.getItemId();
      });

    let usedTotal = 0;
    const usedLabels = [];

    for (const master of candidates) {
      if (curAp >= minApNeeded || usedTotal >= maxPotionsAllowed) break;
      const itemId = master.getItemId();
      let owned = ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.AP_RECOVERY, itemId) || 0;
      let usedHere = 0;

      while (owned > 0 && curAp < minApNeeded && usedTotal < maxPotionsAllowed && curAp < GameConst.MAX_AP - 80) {
        await withTimeout(callCb(itemService.use, itemService, itemId, 1, 0), 12000, '使用体力回复药');
        usedTotal++;
        usedHere++;
        owned--;
        curAp = UserUtils.getUserBasicData().getCurrentStamina();
      }
      if (usedHere > 0) {
        usedLabels.push(`${master.getName()}×${usedHere}`);
      }
    }

    if (usedTotal > 0) refreshGlobalHeader();
    return { used: usedTotal, ap: curAp, items: usedLabels };
  }

  async function recoverBpIfNeeded(minBpNeeded, maxPotionsAllowed = 5) {
    const core = getCore();
    if (!core.ready || !core.basic) return { used: 0, bp: 0, items: [] };
    const { Singleton, SingletonConst, GameConst, ItemUtils, UserUtils } = core;
    const ItemMasterUtils = req('ItemMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const itemService = Singleton[SingletonConst.SERVICE_ITEM];

    let curBp = UserUtils.getUserBasicData().getCurrentBattlePoint();
    if (curBp >= minBpNeeded || maxPotionsAllowed <= 0 || !itemService || !ItemMasterUtils || !DateTimeUtils) {
      return { used: 0, bp: curBp, items: [] };
    }

    const now = DateTimeUtils.getCurrentDate();
    const candidates = (ItemMasterUtils.getItemsByType(GameConst.ITEM_TYPE.BP_RECOVERY) || [])
      .filter((m) => DateTimeUtils.isDateInRange(now, m.getFromDate(), m.getToDate()))
      .slice()
      .sort((a, b) => {
        const aLim = a.getToDate() && a.getToDate() < GameConst.MAX_TO_DATE ? 0 : 1;
        const bLim = b.getToDate() && b.getToDate() < GameConst.MAX_TO_DATE ? 0 : 1;
        if (aLim !== bLim) return aLim - bLim;
        const ai = typeof a.getIndex === 'function' ? a.getIndex() : 0;
        const bi = typeof b.getIndex === 'function' ? b.getIndex() : 0;
        return bi - ai;
      });

    let usedTotal = 0;
    const usedLabels = [];

    for (const master of candidates) {
      if (curBp >= minBpNeeded || usedTotal >= maxPotionsAllowed) break;
      const itemId = master.getItemId();
      let owned = ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.BP_RECOVERY, itemId) || 0;
      let usedHere = 0;

      while (owned > 0 && curBp < minBpNeeded && usedTotal < maxPotionsAllowed && curBp < GameConst.MAX_BP - 5) {
        // Use 1 bottle at a time and re-read BP so large RP potions (+5 etc.) never overdose
        await withTimeout(callCb(itemService.use, itemService, itemId, 1, 0), 12000, '使用救援BP回复药');
        usedTotal++;
        usedHere++;
        owned--;
        curBp = UserUtils.getUserBasicData().getCurrentBattlePoint();
      }
      if (usedHere > 0) {
        usedLabels.push(`${master.getName()}×${usedHere}`);
      }
    }

    if (usedTotal > 0) refreshGlobalHeader();
    return { used: usedTotal, bp: curBp, items: usedLabels };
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
        if (!DateTimeUtils || !now) return true;
        try {
          return DateTimeUtils.isDateInRange(now, fromDate, toDate);
        } catch {
          return true;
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

    return {
      total: list.length,
      allUnlockedUnread: Object.values(counts).reduce((a, b) => a + b, 0),
      estimatedGems,
      skippedAdult,
      counts,
      list,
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
      growthQuestRemain: 0,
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
        badges.receivableMissions =
          (MissionUtils.getReceivableNormalMissionCount() || 0) +
          (MissionUtils.getReceivableGuildMissionCount ? (MissionUtils.getReceivableGuildMissionCount() || 0) : 0);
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

    try {
      const GrothQuestMasterUtils = req('GrothQuestMasterUtils');
      const QuestUtils = req('QuestUtils');
      const DateTimeUtils = req('DateTimeUtils');
      if (GrothQuestMasterUtils && QuestUtils && DateTimeUtils && dao.GrothQuestAreaMasters && dao.GrothQuestStageMasters) {
        const nowDate = DateTimeUtils.getCurrentDate();
        const areas = (GrothQuestMasterUtils.getAreaMasters(GameConst.WORLD_ID.SERIES_SIDE_STORY) || []).filter((a) =>
          DateTimeUtils.isDateInRange(nowDate, a.getFromDate(), a.getToDate())
        );
        if (areas.length > 0) {
          const stages = GrothQuestMasterUtils.getStageMastersByAreaId(areas[0].getAreaId()) || [];
          if (stages.length > 0) {
            const rem = QuestUtils.getBattleRemainCount(stages[0].getStageId());
            badges.growthQuestRemain = Number.isFinite(rem) && rem > 0 ? rem : 0;
          }
        }
      }
    } catch {}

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
      if (EventMasterUtils && typeof EventMasterUtils.getMainMasterAvailable === 'function' && dao.EventMainMasters) {
        const evs = EventMasterUtils.getMainMasterAvailable() || [];
        badges.activeEvents = evs.slice(0, 8).map((e) => ({
          eventId: e.getEventId(),
          worldId: e.getWorldId(),
          eventType: e.getEventType(),
          name: e.getName(),
          isRaidEvent:
            e.getEventType() === GameConst.EVENT_TYPE.RAID ||
            e.getEventType() === GameConst.EVENT_TYPE.RAID_BOX ||
            e.getEventType() === GameConst.EVENT_TYPE.NO_EXPEDITION_EVENT_RAID,
        }));
      }
    } catch {}

    const decks = [];
    try {
      if (dao.UserDecks) {
        const activeDeckId = basic.getDailyBulkSkipDeckId() || basic.getMainDeckId();
        for (const d of dao.UserDecks) {
          if (typeof d.getDeckId === 'function' && Math.floor(d.getDeckId() / 1000) === GameConst.DECK_TYPE.QUEST) {
            decks.push({
              id: d.getDeckId(),
              name: typeof d.getDeckName === 'function' ? d.getDeckName() : `编队 ${d.getDeckId()}`,
              isDefault: d.getDeckId() === activeDeckId,
            });
          }
        }
      }
    } catch {}

    // Privacy-safe player snapshot: NEVER includes displayId or userCd!
    return {
      ready: true,
      loggedIn: true,
      place,
      player: {
        name: basic.getUserName(),
        level: basic.getLevel(),
        ap: basic.getCurrentStamina(),
        maxAp,
        bp: basic.getCurrentBattlePoint(),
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
      decks: decks.slice(0, 30),
    };
  }

  async function ensureInGame() {
    let core = getCore();
    if (!core.ready) {
      throw new Error('游戏引擎尚未加载完成，请等待游戏画面出现。');
    }
    let place = getCurrentPlace(core);
    if (place.inGame) {
      closeSafePopups();
      return { entered: false, place };
    }

    if (place.onTitle) {
      const findComp = (node, className) => {
        if (!node) return null;
        const c = node.getComponent && node.getComponent(className);
        if (c) return c;
        for (const ch of node.children || []) {
          const r = findComp(ch, className);
          if (r) return r;
        }
        return null;
      };

      for (let attempt = 0; attempt < 25; attempt++) {
        core = getCore();
        place = getCurrentPlace(core);
        if (place.inGame) return { entered: true, place };

        const popups = countOpenPopups(core);
        for (const p of popups) {
          try {
            const btns = p.node && p.node.getComponentsInChildren ? p.node.getComponentsInChildren('CommonButton') : [];
            const activeBtn = btns.find((b) => b && b.node && b.node.activeInHierarchy && b.interactable && typeof b._tapEventFunc === 'function');
            if (activeBtn) {
              activeBtn._tapEventFunc();
            } else if (p.comp && p.comp._events && p.comp._events.CLOSE) {
              p.comp.requestEvent('CLOSE');
              if (typeof p.comp.close === 'function') p.comp.close();
            } else if (typeof p.comp.close === 'function') {
              p.comp.close();
            }
          } catch {}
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

    core = getCore();
    place = getCurrentPlace(core);
    if (!place.inGame) {
      throw new Error('当前不在游戏主场景，请先完成登录或进入游戏主页。');
    }
    await sleep(600);
    closeSafePopups();
    return { entered: true, place };
  }

  async function waitNotTransitioning(maxWaitMs = 12000) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const core = getCore();
      if (core.ready && core.sceneMgr && !core.sceneMgr.isDuringTransition()) {
        return;
      }
      await sleep(220);
    }
  }

  async function safeSceneTransition(rootName, windowNo, isStack = true, parameter = undefined) {
    await waitNotTransitioning();
    const core = getCore();
    const { sceneMgr } = core;
    if (!sceneMgr) throw new Error('SceneManager 未初始化');
    if (typeof sceneMgr.isSameCurrentWindow === 'function' && sceneMgr.isSameCurrentWindow(rootName, windowNo)) {
      return;
    }
    const ButtonUtils = req('ButtonUtils');
    if (ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
      try { ButtonUtils.enableAllButtons(); } catch {}
    }
    sceneMgr.transition(rootName, windowNo, isStack, parameter);
    await sleep(480);
    await waitNotTransitioning();
  }

  async function navigateTo(target) {
    await ensureInGame();
    await waitNotTransitioning();
    const core = getCore();
    const { sceneMgr, SceneConst, Singleton, SingletonConst } = core;
    const ShopSceneConst = req('ShopSceneConst');
    const EventMasterUtils = req('EventMasterUtils');
    const R = SceneConst.ROOT_NAME;
    const W = SceneConst.WINDOW_NO;
    if (!sceneMgr) throw new Error('SceneManager 未初始化');
    if (sceneMgr._currentRootName === R.BATTLE) {
      throw new Error('当前正在战斗场景中，无法直接跳转页面');
    }

    closeSafePopups(true);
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
            await withTimeout(callCb(raidService.getUserData, raidService), 10000, '同步常驻 RAID 数据').catch(() => {});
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
        const latest = EventMasterUtils && typeof EventMasterUtils.getLatestMainMaster === 'function'
          ? EventMasterUtils.getLatestMainMaster()
          : null;
        if (latest) {
          await safeSceneTransition(R.EVENT, W.TOP, true, { eventId: latest.getEventId() });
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
  async function runFreeGemShop() {
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const shopService = Singleton[SingletonConst.SERVICE_SHOP];
    if (!shopService) {
      throw new Error('商店服务模块未就绪');
    }

    await withTimeout(callCb(shopService.getUserData, shopService), 15000, '同步商店免费礼包状态');
    const freeItems = findClaimableFreeShopItems(getCore());

    if (freeItems.length === 0) {
      return { status: 'skipped', summary: '今日商店免费神绊石已领取完毕' };
    }

    let claimedPacks = 0;
    let totalGems = 0;
    const names = [];

    for (const item of freeItems) {
      const paidBefore = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0);
      const freeBefore = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0);
      // ShopExtensionService.prototype.purchase(shopId, listId, count, receipt, skuId=0, clientGem, isPass=false, cb)
      const res = await withTimeout(
        new Promise((resolve, reject) => {
          try {
            shopService.purchase(item.shopId, item.listId, item.remain, '', 0, paidBefore, false, (r) => resolve(r));
          } catch (err) {
            reject(err);
          }
        }),
        15000,
        `领取商店免费礼包「${item.name}」`
      );

      const paidAfter = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0);
      const freeAfter = Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0);
      if (paidAfter < paidBefore || freeAfter < freeBefore) {
        throw new Error('安全熔断：检测到商店领取过程中神绊石减少，已立即中止后续购买');
      }

      if (res && (res.items || res.receiveItems || res.user)) {
        claimedPacks++;
        totalGems += item.freeGems || 0;
        names.push(item.freeGems > 0 ? `${item.name}(+${item.freeGems}石)` : item.name);
      }
      await sleep(260);
    }

    await withTimeout(callCb(shopService.getUserData, shopService), 10000, '刷新商店记录');
    refreshGlobalHeader();

    if (claimedPacks === 0) {
      return { status: 'skipped', summary: '暂无可领取的商店免费礼包' };
    }

    const gemText = totalGems > 0 ? `，入账 ${totalGems} 免费神绊石` : '';
    return {
      status: 'done',
      summary: `已领取 ${claimedPacks} 份商店免费礼包${gemText}`,
      details: names.join('、'),
    };
  }

  /**
   * Task 1: Gold Shop Bulk Purchase (SHOP_ID.GOLD = 700001)
   */
  async function runGoldShop(options = {}) {
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, ItemUtils, UserUtils } = core;
    const ShopSceneConst = req('ShopSceneConst');
    const ShopUtils = req('ShopUtils');
    const ShopMasterUtils = req('ShopMasterUtils');
    const ItemMasterUtils = req('ItemMasterUtils');
    const shopService = Singleton[SingletonConst.SERVICE_SHOP];
    if (!shopService || !ShopUtils || !ShopSceneConst) {
      throw new Error('商店服务模块未就绪');
    }

    await withTimeout(callCb(shopService.getUserData, shopService), 15000, '同步商店数据');
    const goldShopId = ShopSceneConst.SHOP_ID.GOLD;
    const detailMasters = ShopUtils.getActiveDetailMasters(goldShopId) || [];
    const goldItem = ItemUtils.getUserItemByTypeAndId(GameConst.ITEM_TYPE.GOLD, GameConst.ITEM_ID.GOLD);
    let availableGold = goldItem ? goldItem.getCount() : 0;
    let simulatedAp = UserUtils.getUserBasicData().getCurrentStamina();

    const targetListIds = [];
    const itemNames = [];
    let totalCost = 0;

    for (const master of detailMasters) {
      const remain = ShopUtils.getRemainCount(master);
      if (remain === 0) continue;
      const unitCost = master.getCostCount();
      if (unitCost > availableGold) continue;

      const buyCount = remain !== undefined ? Math.min(remain, Math.floor(availableGold / unitCost)) : 1;
      if (buyCount <= 0) continue;

      if (!options.allowApOverflow && master.getItemId() === GameConst.ITEM_ID.AP_DIRECT_ADD) {
        const apDelta = buyCount * master.getCount();
        if (simulatedAp + apDelta > GameConst.MAX_AP) {
          continue;
        }
        simulatedAp += apDelta;
      }

      availableGold -= buyCount * unitCost;
      totalCost += buyCount * unitCost;
      targetListIds.push(master.getListId());

      let itemName = '商店道具';
      try {
        if (ItemMasterUtils && typeof ItemMasterUtils.getMainMaster === 'function') {
          const im = ItemMasterUtils.getMainMaster(master.getItemId());
          if (im && typeof im.getName === 'function' && im.getName()) itemName = im.getName();
        } else if (ShopMasterUtils) {
          const dm = ShopMasterUtils.getDetailMaster(master.getListId());
          if (dm && typeof dm.getName === 'function' && dm.getName()) itemName = dm.getName();
        }
      } catch {}
      itemNames.push(`${itemName}×${buyCount * master.getCount()}`);
    }

    if (targetListIds.length === 0) {
      const checkInfo = ShopUtils.getSelectItemInfoByShopId(goldShopId);
      if (checkInfo && !checkInfo.isCostItemEnough) {
        return { status: 'skipped', summary: '金币不足，跳过剩余金币商店商品' };
      }
      return { status: 'skipped', summary: '今日金币商店已全部买完' };
    }

    const paidGem = ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM);
    const res = await withTimeout(
      callCb(shopService.purchaseBulk, shopService, goldShopId, targetListIds.join(','), paidGem),
      15000,
      '金币商店批量购买'
    );
    await withTimeout(callCb(shopService.getUserData, shopService), 10000, '刷新商店记录');
    refreshGlobalHeader();

    if (!res || !res.items) {
      throw new Error('金币商店购买响应异常');
    }
    return {
      status: 'done',
      summary: `已购买 ${targetListIds.length} 种商品（消耗 ${totalCost.toLocaleString()} 金币）`,
      details: itemNames.slice(0, 8).join('、') + (itemNames.length > 8 ? ` 等 ${itemNames.length} 项` : ''),
    };
  }

  /**
   * Task 2: Guild Cheer All
   */
  async function runGuildCheer(options = {}) {
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils } = core;
    const GuildMasterUtils = req('GuildMasterUtils');
    const guildService = Singleton[SingletonConst.SERVICE_GUILD];
    const likeService = Singleton[SingletonConst.SERVICE_LIKE];

    if (!UserUtils.getUserBasicData().getIsJoinedGuild()) {
      return { status: 'skipped', summary: '当前账号未加入公会，已跳过公会应援' };
    }

    await withTimeout(callCb(guildService.enter, guildService), 15000, '同步公会状态');
    const memberRes = await withTimeout(callCb(guildService.getMemberList, guildService), 15000, '获取公会成员列表');
    const members = (memberRes && memberRes.list) || [];
    const myCd = UserUtils.getUserBasicData().getUserCd();

    const targetCds = [];
    for (const m of members) {
      if (m.getUserCd() !== myCd && !m.isSendLike()) {
        targetCds.push(m.getUserCd());
      }
    }

    if (targetCds.length === 0) {
      return { status: 'skipped', summary: `今日公会全员已应援完毕（共 ${members.length} 名成员）` };
    }

    const likeMaster = GuildMasterUtils && typeof GuildMasterUtils.getLikeMaster === 'function'
      ? GuildMasterUtils.getLikeMaster()
      : null;
    const apPerMember = likeMaster ? Number(likeMaster.getSenderAP() || 0) : 1;
    const currentAp = UserUtils.getUserBasicData().getCurrentStamina();
    let sendCds = targetCds;
    if (!options.allowApOverflow && apPerMember > 0) {
      const headroom = GameConst.MAX_AP - currentAp;
      if (headroom < apPerMember) {
        return {
          status: 'skipped',
          summary: `当前 AP(${currentAp}/${GameConst.MAX_AP}) 接近上限，暂跳过公会应援防溢出`,
        };
      }
      const maxSafeCount = Math.floor(headroom / apPerMember);
      if (maxSafeCount < targetCds.length) {
        sendCds = targetCds.slice(0, maxSafeCount);
      }
    }
    const apGain = apPerMember * sendCds.length;

    await withTimeout(
      callCb(likeService.send, likeService, GameConst.LIKE_CATEGORY.GUILD, sendCds),
      15000,
      '发送全员公会应援'
    );
    refreshGlobalHeader();

    const partialNote = sendCds.length < targetCds.length ? `（已防爆预留其余 ${targetCds.length - sendCds.length} 人）` : '';
    return {
      status: 'done',
      summary: `已应援 ${sendCds.length} 名公会成员，恢复 ${apGain} AP${partialNote}`,
    };
  }

  /**
   * Task 3: Daily SP Training Quests Bulk Skip
   */
  async function runDailyTraining(options = {}) {
    await ensureInGame();
    closeSafePopups(true);
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils } = core;
    const QuestMasterUtils = req('QuestMasterUtils');
    const QuestUtils = req('QuestUtils');
    const CampaignUtils = req('CampaignUtils');
    const DeckUtils = req('DeckUtils');
    const questService = Singleton[SingletonConst.SERVICE_QUEST];

    if (!questService || !QuestMasterUtils || !QuestUtils) {
      throw new Error('关卡服务模块未就绪');
    }

    const questModel = await withTimeout(callCb(questService.getQuestData, questService), 15000, '同步日常关卡数据');
    if (Singleton[SingletonConst.QUEST_DATA]) {
      Singleton[SingletonConst.QUEST_DATA].questModel = questModel;
    } else {
      Singleton[SingletonConst.QUEST_DATA] = { questModel };
    }
    await withTimeout(callCb(questService.getUserData, questService), 15000, '同步关卡次数记录');

    const basic = UserUtils.getUserBasicData();
    let deckId = Number(options.deckId) || basic.getDailyBulkSkipDeckId() || basic.getMainDeckId();
    if (DeckUtils && !DeckUtils.getDeck(deckId)) {
      deckId = basic.getMainDeckId();
    }

    const scope = options.trainingScope || 'all';
    const onlyZeroAp = Boolean(options.onlyZeroAp);
    const allowSkipTickets = Boolean(options.allowSkipTickets);
    const maxPerArea = Math.max(1, Math.min(20, Number(options.trainingLimit) || 10));
    const apReserve = Math.max(0, Number(options.apReserve) || 0);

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
      const areaId = area.getAreaId();
      const areaName = area.getName();
      const areaRemain = QuestUtils.getAreaRemainCount(areaId);
      if (areaRemain <= 0) continue;

      const stages = (QuestMasterUtils.getStageMastersByAreaId(areaId) || [])
        .slice()
        .sort((a, b) => b.getStageId() - a.getStageId());

      let chosenStage = null;
      let chosenUserQuest = null;
      let chosenUnitAp = 0;

      for (const st of stages) {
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
        const ticketCost = stageModel.getSkipTicketCount();
        if (ticketCost > 0 && !allowSkipTickets) continue;

        const canSkip = stageModel.isUnlockSkip() && stageModel.isCanSkip() && stageModel.isPassSkipCondition(uq);
        if (!canSkip) continue;

        chosenStage = st;
        chosenUserQuest = uq;
        chosenUnitAp = apCost;
        const maxSkip = stageModel.getSkipRemainPlayCount(chosenUserQuest);
        const desiredCount = Math.min(maxPerArea, maxSkip !== undefined ? maxSkip : areaRemain, areaRemain);
        if (desiredCount > 0) {
          candidatePlans.push({
            areaName,
            stageId: st.getStageId(),
            unitAp: chosenUnitAp,
            desiredCount,
            maxSkipCount: maxSkip !== undefined ? maxSkip : areaRemain,
          });
        }
        break;
      }

      if (!chosenStage) {
        unskippable.push(onlyZeroAp ? `${areaName}(非0AP活动期)` : `${areaName}(无已满3星可扫荡难度)`);
      }
    }

    if (candidatePlans.length === 0) {
      if (unskippable.length > 0) {
        return {
          status: 'skipped',
          summary: onlyZeroAp
            ? '当前非 0 AP 减半期（可在策略中取消勾选「仅扫荡 0 AP」正常刷日常）'
            : `无可扫荡的日常训练本：${unskippable.join('；')}`,
        };
      }
      return { status: 'skipped', summary: '今日日常训练本次数已全部扫荡完毕' };
    }

    const fullApNeeded = candidatePlans.reduce((sum, p) => sum + p.unitAp * p.desiredCount, 0);
    let potionSummary = '';
    if (fullApNeeded > 0 && Boolean(options.dailyUseApPotion)) {
      const budget = options.apPotionBudget;
      const allowed = budget
        ? Math.max(0, (Number(budget.max) || 0) - (Number(budget.used) || 0))
        : Math.max(0, Number(options.maxApPotions) || 5);
      const rec = await recoverApIfNeeded(fullApNeeded + apReserve, allowed);
      if (rec.used > 0) {
        if (budget) budget.used = (Number(budget.used) || 0) + rec.used;
        potionSummary = `（自动使用 ${rec.items.join('、')}）`;
      }
    }

    let availAp = Math.max(0, UserUtils.getUserBasicData().getCurrentStamina() - apReserve);
    const configs = [];
    const areaNotes = [];
    let totalSpentAp = 0;

    for (const plan of candidatePlans) {
      let count = plan.desiredCount;
      if (plan.unitAp > 0) {
        count = Math.min(count, Math.floor(availAp / plan.unitAp));
      }
      if (count <= 0) {
        unskippable.push(`${plan.areaName}(体力不足，需${plan.unitAp}AP)`);
        continue;
      }
      const cost = count * plan.unitAp;
      availAp -= cost;
      totalSpentAp += cost;
      configs.push({
        stageId: plan.stageId,
        skipCount: count,
        maxSkipCount: plan.maxSkipCount,
      });
      areaNotes.push(`${plan.areaName}×${count}`);
    }

    if (configs.length === 0) {
      return {
        status: 'skipped',
        summary: `当前体力不足以扫荡日常本（预留 ${apReserve} AP 后不足单次消耗）`,
      };
    }

    await withTimeout(
      callCb(questService.bulkSkipBattle, questService, deckId, configs, [], null),
      20000,
      '一键扫荡日常训练本'
    );
    await withTimeout(callCb(questService.getUserData, questService), 10000, '刷新日常关卡次数');
    refreshGlobalHeader();

    const extraWarn = unskippable.length ? `；跳过：${unskippable.join('、')}` : '';
    return {
      status: 'done',
      summary: `已扫荡 ${areaNotes.join('、')}（消耗 ${totalSpentAp} AP）${potionSummary}`,
      details: extraWarn ? extraWarn.slice(1) : undefined,
    };
  }

  /**
   * Task 4: Ortoh Room / Harvest Free Care, Max-Level Receive & Auto-Replant
   */
  async function runHarvest(options = {}) {
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, UserUtils, ItemUtils } = core;
    const HarvestMasterUtils = req('HarvestMasterUtils');
    const ItemMasterUtils = req('ItemMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const CampaignUtils = req('CampaignUtils');
    const harvestService = Singleton[SingletonConst.SERVICE_HARVEST];

    if (!harvestService || !HarvestMasterUtils || !DateTimeUtils) {
      return { status: 'skipped', summary: '欧特房间模块尚未开放' };
    }

    await withTimeout(callCb(harvestService.getUserData, harvestService), 15000, '同步欧特房间数据');
    const mainMaster = HarvestMasterUtils.getMainMaster();
    if (!mainMaster) {
      return { status: 'skipped', summary: '未读取到欧特房间配置数据' };
    }

    const maxSlot = mainMaster.getHarvestMaxSlot();
    const resetTime = mainMaster.getResetTime();
    const rememberedSeeds = loadRememberedHarvestSeeds(core);
    const autoReceive = options.harvestAutoReceive !== false;
    const autoReplant = options.harvestAutoReplant !== false;

    const actions = [];
    const notes = [];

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

    for (let slotId = 1; slotId <= maxSlot; slotId++) {
      if (isSlotLocked(slotId)) continue;

      let now = DateTimeUtils.getCurrentDate();
      let uh = (core.dao.UserHarvests || []).find((x) => x.getSlotId() === slotId);
      if (uh && uh.getItemId()) {
        rememberedSeeds[String(slotId)] = uh.getItemId();
        saveRememberedHarvestSeeds(rememberedSeeds, core);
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
            const owned = ItemUtils.getItemCountByTypeAndId(seedMaster.getItemType(), seedMaster.getItemId()) || 0;
            if (owned >= seedMaster.getUseCount()) {
              await withTimeout(callCb(harvestService.useItem, harvestService, slotId, lastHarvestItemId), 12000, `槽位${slotId}续种`);
              await withTimeout(callCb(harvestService.getUserData, harvestService), 10000, '刷新槽位状态');
              uh = (core.dao.UserHarvests || []).find((x) => x.getSlotId() === slotId);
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
          rememberedSeeds[String(slotId)] = uh.getItemId();
          saveRememberedHarvestSeeds(rememberedSeeds, core);
          await withTimeout(callCb(harvestService.receive, harvestService, slotId), 15000, `收获欧特槽位${slotId}`);
          await withTimeout(callCb(harvestService.getUserData, harvestService), 10000, '刷新欧特收获');
          actions.push(`槽${slotId}满级已收获`);
        } else {
          notes.push(`槽${slotId}已满级`);
        }
        continue;
      }

      now = DateTimeUtils.getCurrentDate();
      const giftLimit = mainMaster.getGiftCount() + (CampaignUtils && CampaignUtils.getLimitBreakOrutoPresent ? CampaignUtils.getLimitBreakOrutoPresent() : 0);
      const canCareToday =
        uh.getTodayCount() < giftLimit ||
        DateTimeUtils.getCheckDate(uh.getHarvestDate(), resetTime) < DateTimeUtils.getCheckDate(now, resetTime);

      if (canCareToday) {
        const careMaster = HarvestMasterUtils.getCareMaster(itemMaster.getNormalCareItemId());
        if (careMaster) {
          await withTimeout(
            callCb(harvestService.increaseIntimacy, harvestService, slotId, careMaster.getItemId(), careMaster.getUseCount()),
            15000,
            `抚摸欧特槽位${slotId}`
          );
          await withTimeout(callCb(harvestService.getUserData, harvestService), 10000, '刷新好感度');
          const updated = (core.dao.UserHarvests || []).find((x) => x.getSlotId() === slotId);
          const lvStr = updated ? `Lv.${updated.getLevel()}/${itemMaster.getHarvestItemLevelMax()}` : '';
          actions.push(`槽${slotId}免费抚摸(${lvStr})`);

          if (
            updated &&
            autoReceive &&
            updated.getLevel() >= itemMaster.getHarvestItemLevelMax() &&
            (!updated.getReceiveDate() ||
              DateTimeUtils.getCheckDate(updated.getReceiveDate(), resetTime) < DateTimeUtils.getCheckDate(now, resetTime))
          ) {
            await withTimeout(callCb(harvestService.receive, harvestService, slotId), 15000, `收获满级槽位${slotId}`);
            await withTimeout(callCb(harvestService.getUserData, harvestService), 10000, '刷新收获状态');
            actions.push(`槽${slotId}升满并直接收获`);
          }
        }
      } else {
        notes.push(`槽${slotId}今日已抚摸(Lv.${uh.getLevel()}/${itemMaster.getHarvestItemLevelMax()})`);
      }
    }

    refreshGlobalHeader();
    if (actions.length === 0) {
      return {
        status: 'skipped',
        summary: notes.length > 0 ? `欧特房间无需操作：${notes.join('、')}` : '欧特房间今日已完成',
      };
    }
    return {
      status: 'done',
      summary: actions.join('；'),
      details: notes.length > 0 ? notes.join('、') : undefined,
    };
  }

  /**
   * Task 5: Expedition Collect & Re-dispatch
   */
  async function runExpedition() {
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst } = core;
    const ExpeditionUtils = req('ExpeditionUtils');
    const expService = Singleton[SingletonConst.SERVICE_EXPEDITION];
    if (!expService || !ExpeditionUtils) {
      return { status: 'skipped', summary: '远征模块未开放' };
    }

    await withTimeout(callCb(expService.getUserData, expService), 15000, '同步远征数据');
    const summaryParts = [];

    for (const [isEvent, label, getter] of [
      [false, '常规远征', ExpeditionUtils.getUserExpeditions],
      [true, '活动远征', ExpeditionUtils.getUserEventExpeditions],
    ]) {
      const list = (typeof getter === 'function' ? getter() : []) || [];
      const receivable = list.filter((item) => typeof item.canReceive === 'function' && item.canReceive());
      if (receivable.length === 0) continue;

      const res = await withTimeout(callCb(expService.receiveAll, expService, isEvent), 15000, `领取${label}`);
      const slotIds = res && res.slotIds;
      if (slotIds && (Array.isArray(slotIds) ? slotIds.length > 0 : String(slotIds).length > 0)) {
        await withTimeout(callCb(expService.startAll, expService, slotIds, isEvent), 15000, `重新派遣${label}`);
        summaryParts.push(`${label}收取并重派 ${receivable.length} 队`);
      } else {
        summaryParts.push(`${label}已收取 ${receivable.length} 队`);
      }
    }

    refreshGlobalHeader();
    if (summaryParts.length === 0) {
      return { status: 'skipped', summary: '暂无已完成的远征队伍' };
    }
    return { status: 'done', summary: summaryParts.join('；') };
  }

  /**
   * Task 6: Permanent / Daily / Weekly / Guild / Event Missions Claim All
   */
  // Claim one native mission group at a time. Never infer success from request length.
  async function runMissions(options = {}) {
    const shouldStop = typeof options.shouldStop === 'function' ? options.shouldStop : () => false;
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils } = core;
    const MissionUtils = req('MissionUtils');
    const GuildSceneConst = req('GuildSceneConst');
    const missionService = Singleton[SingletonConst.SERVICE_MISSION];
    const guildService = Singleton[SingletonConst.SERVICE_GUILD];

    if (!missionService || !MissionUtils) {
      throw new Error('任务服务模块未就绪');
    }

    const MC = GameConst.MISSION_CATEGORY;
    const gc = (GuildSceneConst && GuildSceneConst.MISSION_CATEGORY) || {};
    const categories = [
      [MC.DAILY, '每日', false],
      [MC.WEEKLY, '每周', false],
      [MC.NORMAL, '常设', false],
      [MC.DECORATION, '勋章', false],
      [MC.BEGINNER, '新手', false],
      [MC.INTERMEDIATE, '中级', false],
      [MC.ADVANCED, '上级', false],
      [MC.EVENT, '活动', true],
    ];

    const held = new Set();
    const sent = new Set();
    const confirmed = new Set();
    let inFlightIds = [];

    const finish = (status, reason) => {
      refreshGlobalHeader();
      return {
        status,
        summary: [`已核实领取 ${confirmed.size} 项任务奖励`, reason, ...held].filter(Boolean).join('；'),
        ...(inFlightIds.length ? { inFlightIds: inFlightIds.slice() } : {}),
      };
    };

    const syncMissions = async () => {
      const reply = await withTimeout(callCb(missionService.getUserData, missionService), 15000, '同步任务进度');
      if (!reply || reply.ok === false || reply.success === false || !Array.isArray((getCore().dao || {}).UserMissions)) {
        throw new Error('任务状态未同步');
      }
    };

    if (shouldStop()) return finish('stopped', '已停止，不再发送领取请求');

    if (UserUtils.getUserBasicData().getIsJoinedGuild() && guildService) {
      try {
        const gReply = await withTimeout(callCb(guildService.enter, guildService), 12000, '同步公会任务状态');
        if (gReply) {
          if (gc.DAILY !== undefined) categories.push([gc.DAILY, '公会每日', false]);
          if (gc.WEEKLY !== undefined) categories.push([gc.WEEKLY, '公会每周', false]);
          if (gc.EVENT !== undefined) categories.push([gc.EVENT, '公会活动', true]);
        } else {
          held.add('公会未同步，已跳过');
        }
      } catch {
        held.add('公会未同步，已跳过');
      }
    }

    let projectedAp = 0;
    let lastObservedAp = null;
    const cdOf = (m) => String(m.getMissionCd() ?? '');
    const isReady = (m) => Boolean(m && typeof m.isReceivable === 'function' && m.isReceivable() === true && !m.isReceived());
    const hasBlockedMetaTotal = (rowsInGroup) => {
      for (const total of rowsInGroup) {
        if (!total || total.isReceived() || isReady(total)) continue;
        const needed = Number((total.detailMaster && typeof total.detailMaster.getConditionCount === 'function' && total.detailMaster.getConditionCount()) || 0);
        const peers = rowsInGroup.filter((m) => m !== total);
        if (needed > 1 && peers.length >= needed && peers.filter((m) => m.isReceived() || isReady(m)).length >= needed) {
          return true;
        }
      }
      return false;
    };

    try {
      await syncMissions();

      for (const [catId, catLabel, isEvent] of categories) {
        if (shouldStop()) return finish('stopped', '已停止，不再发送领取请求');
        if (catId === undefined || catId === null) continue;
        const getList = () => {
          try {
            return MissionUtils.getUserMissionsByCategory(catId) || [];
          } catch {
            return [];
          }
        };
        const snapshot = getList();
        const groups = new Set(snapshot.filter(isReady).map((m) => m.getMissionGroupId()));

        if (isEvent) {
          for (const total of snapshot) {
            if (!total || total.isReceived() || isReady(total)) continue;
            const grp = total.getMissionGroupId();
            const needed = Number((total.detailMaster && typeof total.detailMaster.getConditionCount === 'function' && total.detailMaster.getConditionCount()) || 0);
            const peers = snapshot.filter((m) => m.getMissionGroupId() === grp && m !== total);
            if (needed > 1 && peers.length === needed && peers.every((m) => m.isReceived())) {
              held.add(`${catLabel}组 ${grp} 子项已领，仍有未达标总任务，请在游戏内核对`);
            }
          }
        }

        for (const group of groups) {
          if (shouldStop()) return finish('stopped', '已停止，不再发送领取请求');
          if (!Number.isSafeInteger(group) || group <= 0) {
            held.add('任务分组未知，已保留');
            continue;
          }
          const rows = getList().filter((m) => m.getMissionGroupId() === group);
          const pending = rows.filter(isReady);
          if (!pending.length) continue;

          const allInGroup = typeof MissionUtils.getUserMissionsByMissionGroupId === 'function'
            ? MissionUtils.getUserMissionsByMissionGroupId(group)
            : null;

          if (isEvent) {
            // Preserve any event group whose meta total (e.g. 0/3, 0/4) is not yet ready
            if (
              options.claimEventMissions !== true ||
              !Array.isArray(allInGroup) ||
              !allInGroup.length ||
              !pending.every((m) => allInGroup.some((r) => cdOf(r) === cdOf(m))) ||
              !allInGroup.every((m) => m.getMissionGroupId() === group && (m.isReceived() || isReady(m)))
            ) {
              held.add(`${catLabel}组 ${group} 已保留，请在游戏任务页核对总进度`);
              continue;
            }
          } else {
            const checkRows = Array.isArray(allInGroup) && allInGroup.length ? allInGroup : rows;
            if (hasBlockedMetaTotal(checkRows)) {
              held.add(`${catLabel}组 ${group} 存在未同步总进度任务，已保留，请在游戏任务页核对`);
              continue;
            }
          }

          const ap = Number(UserUtils.getUserBasicData().getCurrentStamina());
          let nextAp = Number.isSafeInteger(ap)
            ? (lastObservedAp !== null && ap === lastObservedAp ? Math.max(projectedAp, ap) : ap)
            : projectedAp;

          const ids = new Set();
          for (const m of pending) {
            const id = cdOf(m);
            if (!/^[a-zA-Z0-9_:-]+$/.test(id) || id === '0' || sent.has(id) || ids.has(id)) {
              return finish('unconfirmed', '任务编号异常或重复，已停止');
            }
            if (!options.allowApOverflow) {
              const rewards = m.rewardMasters;
              if (!Array.isArray(rewards)) throw new Error('奖励未同步');
              const gain = rewards
                .filter((r) => r.getItemId() === GameConst.ITEM_ID.AP_DIRECT_ADD)
                .reduce((n, r) => n + r.getCount(), 0);
              if (!Number.isSafeInteger(gain) || gain < 0) throw new Error('奖励数量异常');
              if (gain && (!Number.isSafeInteger(ap) || nextAp + gain > (GameConst.MAX_AP || 999))) {
                held.add('保留可能超过 AP 上限的任务奖励');
                continue;
              }
              nextAp += gain;
            }
            ids.add(id);
          }

          if (!ids.size || (isEvent && ids.size !== pending.length)) continue;
          if (shouldStop()) return finish('stopped', '已停止，不再发送领取请求');

          const batchIds = [...ids];
          for (const id of batchIds) sent.add(id);
          inFlightIds = batchIds.slice();

          const reply = await withTimeout(
            callCb(missionService.receive, missionService, batchIds.join(',')),
            15000,
            `领取${catLabel}任务奖励`
          );
          if (!reply || reply.ok === false || reply.success === false) {
            return finish('unconfirmed', `${catLabel}领奖未确认（在途编号：${batchIds.join(',')}），已停止，请在游戏内核对`);
          }

          await syncMissions();
          const updated = (getCore().dao && getCore().dao.UserMissions) || [];
          for (const m of updated) {
            if (m.getMissionGroupId() === group && ids.has(cdOf(m)) && m.isReceived()) {
              confirmed.add(cdOf(m));
            }
          }
          if (confirmed.size !== sent.size) {
            return finish('unconfirmed', `${catLabel}领取记录不完整（待核对编号：${batchIds.join(',')}），已停止，未自动重试`);
          }

          inFlightIds = [];
          lastObservedAp = Number.isSafeInteger(ap) ? ap : lastObservedAp;
          projectedAp = nextAp;
          if (shouldStop()) {
            return finish('stopped', `已停止，不再发送领取请求（停止前最后一批 ${batchIds.join(',')} 已回读核实）`);
          }
          await sleep(260);
        }
      }
    } catch (err) {
      const inFlightNote = inFlightIds.length ? `（在途编号：${inFlightIds.join(',')}，请单独核对）` : '';
      return finish('unconfirmed', `任务数据或领奖回执未确认${inFlightNote}：${err && err.message ? err.message : err}`);
    }

    const curPlace = getCurrentPlace(getCore());
    if (curPlace.key === 'MISSION') {
      try { await navigateTo('MISSION'); } catch {}
    }

    return finish(
      held.size ? 'partial' : confirmed.size ? 'done' : 'skipped',
      !held.size && !confirmed.size ? '当前没有可领取的任务奖励' : ''
    );
  }

  /**
   * Task 7: Present Box Claim
   */
  async function runPresents(options = {}) {
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils } = core;
    const PresentSceneConst = req('PresentSceneConst');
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
    const presents = (listRes && listRes.presents) || [];
    if (presents.length === 0) {
      return { status: 'skipped', summary: '礼物箱为空' };
    }

    let simulatedAp = UserUtils.getUserBasicData().getCurrentStamina();
    const targetCds = [];
    let skippedAp = 0;

    for (const p of presents) {
      const ud = p && p.userData;
      if (!ud) continue;
      const iType = ud.getItemType();
      if (iType === GameConst.ITEM_TYPE.DUMMY || iType === GameConst.ITEM_TYPE.RANDOM_ITEM_BOX) continue;
      if (iType === GameConst.ITEM_TYPE.STAMINA) {
        if (options.skipPresentStamina !== false || simulatedAp + ud.getCount() > GameConst.MAX_AP) {
          skippedAp++;
          continue;
        }
        simulatedAp += ud.getCount();
      }
      targetCds.push(ud.getPresentCd());
    }

    if (targetCds.length === 0) {
      return {
        status: 'skipped',
        summary: skippedAp > 0 ? `已保留礼物箱中的 ${skippedAp} 份体力道具` : '礼物箱暂无可一键领取的普通道具',
      };
    }

    await withTimeout(callCb(presentService.receive, presentService, targetCds.join(',')), 15000, '批量领取礼物箱');
    refreshGlobalHeader();

    const note = skippedAp > 0 ? `（已智能保留 ${skippedAp} 份体力）` : '';
    return {
      status: 'done',
      summary: `已从礼物箱领取 ${targetCds.length} 件物品${note}`,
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
      await withTimeout(callCb(storyService.getUserData, storyService), 15000, '同步未读剧情记录');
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
    await ensureInGame();
    const core = getCore();
    const { Singleton, SingletonConst, GameConst } = core;
    const storyService = Singleton[SingletonConst.SERVICE_STORY];
    if (!storyService) throw new Error('剧情服务模块未就绪');

    if (options.syncFirst) {
      await withTimeout(callCb(storyService.getUserData, storyService), 15000, '同步剧情数据');
    }

    const categories = Array.isArray(options.categories) ? options.categories : null;
    const scan = collectUnreadStoriesInMemory(getCore(), categories);
    if (scan.list.length === 0) {
      await withTimeout(callCb(storyService.getUserData, storyService), 12000, '二次核验新解锁剧情');
      const rescan = collectUnreadStoriesInMemory(getCore(), categories);
      if (rescan.list.length === 0) {
        return { done: true, remaining: 0, skippedAdult: rescan.skippedAdult };
      }
      return mineSpecificStoryItem(storyService, GameConst, rescan.list[0], rescan.list.length - 1);
    }

    return mineSpecificStoryItem(storyService, GameConst, scan.list[0], scan.list.length - 1);
  }

  async function mineSpecificStoryItem(storyService, GameConst, target, remainingAfter) {
    const res = await withTimeout(
      new Promise((resolve, reject) => {
        try {
          storyService.readStory(target.storyId, (data) => resolve(data), false, Boolean(target.isSample));
        } catch (err) {
          reject(err);
        }
      }),
      15000,
      `读取剧情「${target.title || target.storyId}」`
    );

    if (!res) {
      throw new Error('剧情领取响应为空');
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
  function pickDeckForBattle(core, stageModel, deckStrategy = 'counter', fixedDeckId = 0, isRaidHost = false) {
    const { GameConst, basic, dao } = core;
    const DeckUtils = req('DeckUtils');
    const fallbackId =
      (stageModel && typeof stageModel.getLastPlayDeckId === 'function' && stageModel.getLastPlayDeckId(isRaidHost)) ||
      (stageModel && typeof stageModel.getPrevStageLastPlayDeckId === 'function' && stageModel.getPrevStageLastPlayDeckId()) ||
      basic.getMainDeckId();

    const ensureValid = (id) => {
      if (!id) return basic.getMainDeckId();
      if (!DeckUtils) return id;
      const d = DeckUtils.getDeck(id);
      return d && d.getCharacters && d.getCharacters().length > 0 ? id : basic.getMainDeckId();
    };

    if (deckStrategy === 'fixed' && Number(fixedDeckId) > 0) {
      return { deckId: ensureValid(Number(fixedDeckId)), note: '指定编队' };
    }
    if (deckStrategy === 'last') {
      return { deckId: ensureValid(fallbackId), note: '上次/主力编队' };
    }

    let enemyAttr = stageModel && typeof stageModel.getMaxEnemyAttribute === 'function'
      ? Number(stageModel.getMaxEnemyAttribute() || 0)
      : 0;
    if (!enemyAttr && stageModel && Array.isArray(stageModel.enemies) && stageModel.enemies.length > 0) {
      const lastEnemy = stageModel.enemies[stageModel.enemies.length - 1];
      if (lastEnemy && typeof lastEnemy.getAttribute === 'function') {
        enemyAttr = Number(lastEnemy.getAttribute() || 0);
      }
    }
    const counterAttr = (GameConst.WEAKNESS_ATTRIBUTE && GameConst.WEAKNESS_ATTRIBUTE[enemyAttr]) || 0;

    if (!counterAttr || !DeckUtils || !dao.UserDecks) {
      return { deckId: ensureValid(fallbackId), note: '主力编队' };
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
    const sorted = FriendUtils && typeof FriendUtils.sortFriendModels === 'function'
      ? FriendUtils.sortFriendModels(list, preferAttr || 0)
      : list;

    for (const fm of sorted) {
      if (!fm || typeof fm.getUserCd !== 'function') continue;
      let sum = typeof fm.getSummon === 'function' ? fm.getSummon(preferAttr || 0) : null;
      if (!sum && typeof fm.getSummon === 'function') {
        for (const a of [1, 2, 3, 4, 5, 6, 0]) {
          sum = fm.getSummon(a);
          if (sum) break;
        }
      }
      if (sum && typeof sum.getSummonCd === 'function') {
        return {
          friendUserCd: fm.getUserCd(),
          friendSummonCd: sum.getSummonCd(),
          friendName: typeof fm.getUserName === 'function' ? fm.getUserName() : '好友助战',
        };
      }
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
    sceneMgr.transition(R.RAID, W.RAID.RAID_RESCUE, false, {});
  }

  async function pollActiveBattle(options = {}) {
    const core = getCore();
    if (!core.ready) return { state: 'loading' };
    const fatal = detectFatalTitlePopup(core);
    if (fatal) {
      return { state: 'fatal_title', reason: fatal.text };
    }
    const place = getCurrentPlace(core);
    if (place.onTitle || place.key === 'TITLE') {
      return { state: 'fatal_title', reason: '游戏已返回标题画面' };
    }
    const BattleEndResultConst = req('BattleEndResultConst');
    const BattleConst = req('BattleConst');
    const BattleMenuAction = req('BattleMenuAction');
    const BattleServiceLogic = req('BattleServiceLogic');
    const ButtonUtils = req('ButtonUtils');

    // Close settlement popups (first-clear reward, level-up, new story/unit, friend request, RAID participants)
    // Prefer _onTapCloseButton() so Cocos Popup fires POPUP_EVENT.CLOSE and advances the settlement waterfall cleanly
    const settlementPopups = core.scene
      ? walkSceneComponents(
          core.scene,
          (cname) =>
            /AchieveUserListPopup|BattleFirstClearRewardPopup|FirstClearRewardPopup|UserLevelUpPopup|ReleaseNewStoryPopup|ReleaseNewUnitPopup|BattleFriendRequestPopup|FriendRequestPopup|RandomReceiveListPopup/i.test(
              cname
            )
        )
      : [];
    for (const p of settlementPopups) {
      try {
        if (p.comp && typeof p.comp._onTapCloseButton === 'function') p.comp._onTapCloseButton();
        else if (p.comp && typeof p.comp.close === 'function') p.comp.close();
      } catch {}
    }

    const results = core.scene
      ? walkSceneComponents(core.scene, (cname) => /BattleEndResult$/i.test(cname) && !/DailyBulkSkip/i.test(cname))
      : [];

    if (settlementPopups.length > 0 && results.length === 0) {
      // Wait for official settlement waterfall to finish before leaving BATTLE
      return { state: 'settling' };
    }

    if (results.length > 0) {
      const resName = (results[0] && results[0].name) || '';
      const resComp = results[0] && results[0].comp;
      const bStatus = resComp && resComp._battleStatus !== undefined ? resComp._battleStatus : 1;
      const WIN_CODE =
        (BattleEndResultConst && BattleEndResultConst.BATTLE_STATUS && BattleEndResultConst.BATTLE_STATUS.WIN) || 1;
      const isWin = bStatus === WIN_CODE;

      closeSafePopups(true);
      if (ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
        try {
          ButtonUtils.enableAllButtons();
        } catch {}
      }

      const { sceneMgr, SceneConst } = core;
      if (sceneMgr && !sceneMgr.isDuringTransition()) {
        const isEvRaid =
          /EventRaidBattleEndResult/i.test(resName) ||
          settlementPopups.some((p) => /EventRaid/i.test(p.name)) ||
          Boolean(options.isEventRaid);
        const isRaidSettlement =
          options.exitRoot === 'RAID' ||
          /RaidBattleEndResult/i.test(resName) ||
          settlementPopups.some((p) => /AchieveUserListPopup/i.test(p.name));

        // Prefer official result button handlers first so Cocos tears down BattleSession cleanly
        let nudged = false;
        try {
          if (isRaidSettlement && resComp && typeof resComp._onTapRaidButton === 'function') {
            resComp._onTapRaidButton();
            nudged = true;
          } else if (resComp && typeof resComp._onTapNextButton === 'function') {
            resComp._onTapNextButton();
            nudged = true;
          } else if (resComp && typeof resComp._onTapNextButton1 === 'function') {
            resComp._onTapNextButton1();
            nudged = true;
          }
        } catch {}

        if (!nudged) {
          if (isRaidSettlement) {
            transitionAfterRaidBattle(core, resComp && resComp._stageId, isEvRaid);
          } else {
            sceneMgr.transition(SceneConst.ROOT_NAME.QUEST_TOP, SceneConst.WINDOW_NO.TOP, false);
          }
        }
        await sleep(650);
        await waitNotTransitioning();
      }

      // If still on BATTLE scene after official button tap, fallback once to transition
      const afterPlace = getCurrentPlace(getCore());
      if (afterPlace.key === 'BATTLE') {
        try {
          if (options.exitRoot === 'RAID' || /Raid/i.test(resName)) {
            transitionAfterRaidBattle(getCore(), resComp && resComp._stageId, /EventRaid/i.test(resName) || Boolean(options.isEventRaid));
          }
        } catch {}
        return { state: 'settling' };
      }

      refreshGlobalHeader();
      return {
        state: isWin ? 'win' : 'lose',
        stageId: resComp && resComp._stageId,
      };
    }

    if (place.key !== 'BATTLE') {
      if (core.dao && core.dao.BattleSession) {
        return { state: 'transitioning' };
      }
      return { state: 'not_in_battle', place: place.key };
    }

    const loaders = core.scene ? walkSceneComponents(core.scene, (cname) => cname === 'BattleLoader') : [];
    const loader = loaders[0] && loaders[0].comp;
    const bSys = loader && typeof loader.getBattleSystem === 'function' ? loader.getBattleSystem() : null;
    if (!bSys || !bSys.getBattleFsm || !bSys.getBattleFsm()) {
      return { state: 'loading_battle' };
    }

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

    const fsmState = bSys.getBattleFsm().getCurrentState();
    const stageModel = loader.getStageModel();
    const battleType = stageModel ? stageModel.battleType : 0;
    const isEventRaidBattle = battleType === core.GameConst.BATTLE_TYPE.EVENT_RAID;
    const isRaid = battleType === core.GameConst.BATTLE_TYPE.RAID || isEventRaidBattle;

    const loseStateKey = (BattleConst && BattleConst.BattleFsm && BattleConst.BattleFsm.State.lose) || 'lose';
    const continuePopups = walkSceneComponents(core.scene, (cname) => /ContinueConfirmPopup|RaidBattleRescueRequestPopup/i.test(cname));

    if (fsmState === loseStateKey || continuePopups.length > 0) {
      if (isRaid && BattleServiceLogic && typeof BattleServiceLogic.suspendRaidBattle === 'function') {
        if (options.raidAutoRescue !== false && BattleMenuAction && typeof BattleMenuAction.sendRescue === 'function') {
          try {
            const rescueScope = options.raidRescueScope || 'all';
            const toAll = rescueScope === 'all';
            const toFriend = rescueScope === 'all' || rescueScope === 'friend';
            const toGuild = rescueScope === 'all' || rescueScope === 'guild';
            await new Promise((r) => BattleMenuAction.sendRescue(bSys, toAll, toFriend, toGuild, () => r()));
          } catch {}
        }
        await new Promise((r) => BattleServiceLogic.suspendRaidBattle(battleType, () => r()));
        transitionAfterRaidBattle(core, stageModel && stageModel.stageId, isEventRaidBattle);
        await sleep(480);
        await waitNotTransitioning();
        return { state: 'suspended_wipe', turn: bSys.totalTurnCount || 1 };
      }

      if (BattleMenuAction && typeof BattleMenuAction.retire === 'function') {
        try { BattleMenuAction.retire(bSys); } catch {}
      }
      return { state: 'losing', turn: bSys.totalTurnCount || 1 };
    }

    const switchTurn = Number(options.raidSwitchTurn) || 0;
    if (isRaid && switchTurn > 0 && (bSys.totalTurnCount || 1) > switchTurn && BattleServiceLogic) {
      const turnFsm = bSys.getTurnActionFsm && bSys.getTurnActionFsm();
      const tState = turnFsm && turnFsm.getCurrentState();
      const score = bSys.getScore && bSys.getScore();
      if (tState === 'commandSelect' && score && score.totalDamage > 0) {
        await new Promise((r) => BattleServiceLogic.suspendRaidBattle(battleType, () => r()));
        transitionAfterRaidBattle(core, stageModel && stageModel.stageId, isEventRaidBattle);
        await sleep(480);
        await waitNotTransitioning();
        return {
          state: 'suspended_turn',
          turn: bSys.totalTurnCount,
          damage: score.totalDamage,
        };
      }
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
      new Promise((resolve, reject) => {
        try {
          storyService.readStory(storyId, (data) => resolve(data), false, false);
        } catch (err) {
          reject(err);
        }
      }),
      15000,
      '读取关卡剧情'
    );
    let gems = 0;
    for (const r of (res && res.receiveRewards) || []) {
      const iType = typeof r.getItemType === 'function' ? r.getItemType() : r.itemType;
      const cnt = typeof r.getCount === 'function' ? r.getCount() : (r.count || 0);
      if (iType === GameConst.ITEM_TYPE.FREE_GEM) gems += cnt;
    }
    return gems;
  }

  async function pushNextQuestStep(options = {}, budgetState = {}) {
    await ensureInGame();
    await waitNotTransitioning();
    closeSafePopups(true);

    const core = getCore();
    const { Singleton, SingletonConst, SceneConst, GameConst, UserUtils } = core;
    const CampaignUtils = req('CampaignUtils');
    const StoryMasterUtils = req('StoryMasterUtils');
    const EventMasterUtils = req('EventMasterUtils');
    const EventQuestUtils = req('EventQuestUtils');
    const GuestMasterUtils = req('GuestMasterUtils');
    const storyService = Singleton[SingletonConst.SERVICE_STORY];

    const targetMode = options.pushTarget || 'main_normal';
    const deckStrategy = options.pushDeckStrategy || 'counter';
    const fixedDeckId = Number(options.pushDeckId) || 0;
    const useApPotion = options.pushUseApPotion !== false;
    const maxApPotions = Math.max(0, Number(options.pushMaxApPotions ?? 5) - (Number(budgetState.apPotionsUsed) || 0));

    if (storyService) {
      await withTimeout(callCb(storyService.getUserData, storyService), 20000, '同步关卡剧情记录');
    }

    if (targetMode === 'main_normal' || targetMode === 'main_hard') {
      const questService = Singleton[SingletonConst.SERVICE_QUEST];
      if (!questService) throw new Error('主线关卡服务未就绪');

      const questModel = await withTimeout(callCb(questService.getQuestData, questService), 20000, '同步主线进度');
      Singleton[SingletonConst.QUEST_DATA] = { questModel };
      await withTimeout(callCb(questService.getUserData, questService), 20000, '同步主线通关次数');

      const diff = targetMode === 'main_hard' ? GameConst.DIFFICULTY.HARD : GameConst.DIFFICULTY.NORMAL;
      const worldId = GameConst.WORLD_ID.MAIN_QUEST;

      const allMainStages = (questModel.stages || [])
        .filter((s) => s.getWorldId() === worldId && s.getDifficulty() === diff && s.getEpisode() !== 999)
        .slice()
        .sort((a, b) => a.getStageId() - b.getStageId());

      for (const st of allMainStages) {
        const sid = st.getStageId();
        const qStories = (StoryMasterUtils ? StoryMasterUtils.getQuestMasters(sid) : []) || [];
        for (const qs of qStories) {
          const storyId = qs.getStoryId();
          if (questModel.isReadStory(storyId)) continue;
          if (questModel.isReleasedStory(storyId)) {
            const mm = StoryMasterUtils.getMainMaster(storyId);
            const gems = await readInlineQuestStory(storyService, GameConst, storyId);
            refreshGlobalHeader();
            return {
              action: 'story',
              title: (mm && mm.getName()) || '主线剧情',
              gemsEarned: gems,
            };
          }
        }

        if (!questModel.isClearStage(sid) && questModel.isPlayableStage(sid)) {
          return launchQuestStageBattle({
            core,
            service: questService,
            questModel,
            stageMaster: st,
            isEvent: false,
            deckStrategy,
            fixedDeckId,
            useApPotion,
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

    const eventQuestModel = await withTimeout(callCb(eqService.getQuestData, eqService), 20000, '同步活动关卡进度');
    Singleton[SingletonConst.EVENT_QUEST_DATA] = { eventQuestModel };
    await withTimeout(callCb(eqService.getUserData, eqService), 20000, '同步活动通关记录');

    const availableEvents = (EventMasterUtils.getMainMasterAvailable() || []).filter((ev) => {
      const et = ev.getEventType();
      return et !== GameConst.EVENT_TYPE.GUILD_SCORE_ATTACK && et !== GameConst.EVENT_TYPE.GUILD_SOLO_TOWER;
    });

    if (availableEvents.length === 0) {
      return { action: 'complete', summary: '当前没有正在开放的常规/RAID活动关卡' };
    }

    const preferredEventId = Number(options.pushEventId) || 0;
    const targetEvents = preferredEventId
      ? availableEvents.filter((e) => e.getEventId() === preferredEventId)
      : availableEvents;

    for (const ev of targetEvents) {
      const worldId = ev.getWorldId();
      const evName = ev.getName();

      const evStories = (StoryMasterUtils ? StoryMasterUtils.getEventMasters(ev.getEventId()) : []) || [];
      for (const es of evStories) {
        const storyId = es.getStoryId();
        if (eventQuestModel.isReadStory(storyId)) continue;
        const canRead = es.getStageId()
          ? eventQuestModel.isReleasedStory(storyId)
          : eventQuestModel.isPlayableStory(storyId);
        if (canRead) {
          const mm = StoryMasterUtils.getMainMaster(storyId);
          const gems = await readInlineQuestStory(storyService, GameConst, storyId);
          refreshGlobalHeader();
          return {
            action: 'story',
            title: `${evName} · ${(mm && mm.getName()) || '活动剧情'}`,
            gemsEarned: gems,
          };
        }
      }

      const evStages = (eventQuestModel.stages || [])
        .filter((s) => s.getWorldId() === worldId)
        .slice()
        .sort((a, b) => a.getStageId() - b.getStageId());

      for (const st of evStages) {
        const sid = st.getStageId();
        if (EventQuestUtils && typeof EventQuestUtils.isOpeningByStageId === 'function' && !EventQuestUtils.isOpeningByStageId(sid)) {
          continue;
        }

        const stStories = (StoryMasterUtils ? StoryMasterUtils.getEventQuestMasters(sid) : []) || [];
        for (const qs of stStories) {
          const storyId = qs.getStoryId();
          if (eventQuestModel.isReadStory(storyId)) continue;
          if (eventQuestModel.isReleasedStory(storyId) || (qs.getPlayType() === GameConst.STORY_PLAY_TYPE.BATTLE_START && eventQuestModel.isPlayableStory(storyId))) {
            const mm = StoryMasterUtils.getMainMaster(storyId);
            const gems = await readInlineQuestStory(storyService, GameConst, storyId);
            refreshGlobalHeader();
            return {
              action: 'story',
              title: `${evName} · ${(mm && mm.getName()) || '活动剧情'}`,
              gemsEarned: gems,
            };
          }
        }

        if (!eventQuestModel.isClearStage(sid) && eventQuestModel.isPlayableStage(sid)) {
          return launchQuestStageBattle({
            core,
            service: eqService,
            questModel: eventQuestModel,
            stageMaster: st,
            eventName: evName,
            isEvent: true,
            deckStrategy,
            fixedDeckId,
            useApPotion,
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

  async function launchQuestStageBattle({
    core,
    service,
    questModel,
    stageMaster,
    eventName = '',
    isEvent,
    deckStrategy,
    fixedDeckId,
    useApPotion,
    maxApPotions,
    GuestMasterUtils,
    CampaignUtils,
    SceneConst,
    GameConst,
    UserUtils,
  }) {
    const stageId = stageMaster.getStageId();
    const stageName = [eventName, stageMaster.getName()].filter(Boolean).join(' · ');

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
    let apPotionsUsed = 0;
    let potionItems = [];

    if (UserUtils.getUserBasicData().getCurrentStamina() < apNeeded) {
      if (useApPotion && maxApPotions > 0) {
        const rec = await recoverApIfNeeded(apNeeded, maxApPotions);
        apPotionsUsed = rec.used;
        potionItems = rec.items;
      }
      if (UserUtils.getUserBasicData().getCurrentStamina() < apNeeded) {
        return {
          action: 'blocked',
          summary: `体力不足（关卡「${stageName}」需 ${apNeeded} AP，当前 ${UserUtils.getUserBasicData().getCurrentStamina()} AP）`,
        };
      }
    }

    const stageModel = await withTimeout(callCb(service.getStageData, service, stageId), 15000, `读取关卡详情 ${stageName}`);
    const deckChoice = pickDeckForBattle(core, stageModel, deckStrategy, fixedDeckId, false);
    const friendChoice = pickBestFriendSummon(questModel.friends || [], deckChoice.counterAttr || 0);
    const guestId = GuestMasterUtils && typeof GuestMasterUtils.resolveGuestIdByStageModel === 'function'
      ? GuestMasterUtils.resolveGuestIdByStageModel(stageModel) || 0
      : 0;

    const bType = stageModel.getBattleType ? stageModel.getBattleType() : GameConst.BATTLE_TYPE.QUEST;
    const isScoreAttack =
      bType === GameConst.BATTLE_TYPE.EVENT_SCORE_ATTACK ||
      bType === GameConst.BATTLE_TYPE.EVENT_SIN_SCORE_ATTACK_V2;

    const battleStage = await withTimeout(
      callCb(
        service.startBattle,
        service,
        stageId,
        deckChoice.deckId,
        isScoreAttack ? '' : friendChoice.friendUserCd,
        isScoreAttack ? '' : friendChoice.friendSummonCd,
        0
      ),
      20000,
      `进入关卡 ${stageName}`
    );

    const ButtonUtils = req('ButtonUtils');
    if (ButtonUtils && typeof ButtonUtils.enableAllButtons === 'function') {
      try { ButtonUtils.enableAllButtons(); } catch {}
    }

    core.sceneMgr.transition(
      SceneConst.ROOT_NAME.BATTLE,
      SceneConst.WINDOW_NO.TOP,
      false,
      getFullAutoBattleParams({
        stageModel: battleStage,
        deckId: deckChoice.deckId,
        guestId,
      }),
      undefined,
      true
    );

    return {
      action: 'battle_started',
      stageId,
      stageName,
      apCost: apNeeded,
      apPotionsUsed,
      potionItems,
      deckNote: deckChoice.note,
      friendName: friendChoice.friendName,
    };
  }

  /**
   * ============================================================================
   * MODULE 4: Regular & Event RAID Auto-Farm (Fixed v2.1)
   * ============================================================================
   */
  async function raidNextStep(options = {}, budgetState = {}) {
    await ensureInGame();
    await waitNotTransitioning();
    const fatalBefore = detectFatalTitlePopup(getCore());
    if (fatalBefore) {
      return { action: 'blocked', summary: fatalBefore.text };
    }
    closeSafePopups(true);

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
    const activeRaidEvents = getActiveRaidEvents(core);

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
          summary: '当前无开放中的活动 RAID（已按「仅活动 RAID」设置安全停止，未切换常驻）',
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

    // Sync RAID user progress (UserRegularRaids / UserEventRaids)
    if (typeof raidService.getUserData === 'function') {
      await withTimeout(callCb(raidService.getUserData, raidService), 12000, '同步 RAID 挑战记录').catch(() => {});
    }

    // 1) Resume active Raid BattleSession if one is suspended in DAO.BattleSession
    const existingSession = core.dao.BattleSession;
    if (existingSession && typeof existingSession.canResume === 'function' && existingSession.canResume()) {
      const sType = existingSession.getBattleType();
      if (sType === GameConst.BATTLE_TYPE.RAID || sType === GameConst.BATTLE_TYPE.EVENT_RAID) {
        const resumeSvc = Singleton[sType === GameConst.BATTLE_TYPE.EVENT_RAID ? SingletonConst.SERVICE_EVENT_RAID : SingletonConst.SERVICE_RAID];
        const resumeRes = await withTimeout(
          new Promise((resolve, reject) => {
            try {
              resumeSvc.resumeBattle(existingSession.getRaidCd(), (errStatus, stageModel, joinedUsers, actionLogs) => {
                resolve({ errStatus, stageModel, joinedUsers, actionLogs });
              });
            } catch (err) {
              reject(err);
            }
          }),
          15000,
          '恢复未结束的 RAID 战斗'
        );

        if (!resumeRes.errStatus && resumeRes.stageModel) {
          if (ButtonUtils && ButtonUtils.enableAllButtons) ButtonUtils.enableAllButtons();
          if (LoadingUtils && LoadingUtils.forceActiveLoading) LoadingUtils.forceActiveLoading(GameConst.LOADING_TYPE.SIMPLE, false);
          core.sceneMgr.transition(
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
          return {
            action: 'battle_started',
            isEventRaid: sType === GameConst.BATTLE_TYPE.EVENT_RAID,
            stageName: '恢复进行中的 RAID 战斗',
            isResume: true,
            fallbackTip,
          };
        }
        core.dao.BattleSession = undefined;
      }
    }

    // 2) Visually enter the RAID Rescue lobby if currently on HOME / other non-RAID screen so user sees the jump!
    const curPlace = getCurrentPlace(core);
    const R = SceneConst.ROOT_NAME;
    const W = SceneConst.WINDOW_NO;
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
    if (transitionedLobby) {
      // Let RaidRescueWindow finish its initial onLoad getList() to avoid concurrent duplicate API calls
      await sleep(750);
    }

    // 3) Configure exact filter format matching `RaidAppearFilterPopup` (never send invalid difficulty enum like 999)
    const VALID_DIFFS = new Set([10, 20, 30, 40, 41, 50, 60]);
    const cleanDiffs = Array.isArray(options.raidDifficulties)
      ? options.raidDifficulties.map(Number).filter((d) => VALID_DIFFS.has(d))
      : [];
    const difficulties = cleanDiffs.length > 0 ? cleanDiffs : [10, 20, 30, 40, 41, 50, 60];
    const rescueSource = options.raidRescueSource || 'all';
    const RT = GameConst.RESCUE_TYPE;
    const rescueTypes =
      rescueSource === 'guild'
        ? [RT.GUILD]
        : rescueSource === 'friend'
          ? [RT.FRIEND]
          : [RT.ALL, RT.FRIEND, RT.GUILD];

    const filterKey = isEventRaid ? SingletonConst.EVENT_RAID_APPEAR_FILTER : SingletonConst.REGULAR_RAID_APPEAR_FILTER;
    Singleton[filterKey] = {
      difficulties,
      rescueTypes,
      enemyIds: [],
      sortType: 0,
      sortOrder: 1,
    };

    const listModel = await withTimeout(callCb(raidService.getList, raidService), 15000, '刷新 RAID 列表');

    // 4) Auto-claim ALL unreceived Raid results first!
    const unreceived = (listModel && listModel.unreceivedResultList) || [];
    if (unreceived.length > 0) {
      let claimed = 0;
      for (const item of unreceived) {
        await withTimeout(callCb(raidService.receiveResult, raidService, item.raidCd), 12000, '领取已结束的 RAID 报酬');
        claimed++;
        await sleep(220);
      }
      refreshGlobalHeader();
      return {
        action: 'claimed_results',
        claimedCount: claimed,
        isEventRaid,
        fallbackTip,
        summary: `已自动领取 ${claimed} 场已结束的 RAID 讨伐奖励`,
      };
    }

    if (options.claimOnly) {
      return { action: 'claim_only_done', isEventRaid, fallbackTip };
    }

    const deckStrategy = options.raidDeckStrategy || 'counter';
    const fixedDeckId = Number(options.raidDeckId) || 0;

    // 5) Host / Summon Raid (`appearBattle`) when mode is 'host' or 'both'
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
      if (hostRes) return hostRes;
      if (raidMode === 'host') {
        return {
          action: 'blocked',
          summary: '当前没有满足等级、门票与每日剩余次数的可自发 RAID 关卡',
        };
      }
    }

    // 6) Join Rescue Raid (`joinBattle`)
    const maxMembers = Math.max(0, Number(options.raidMaxMembers) || 0);
    const minHpPct = Math.max(0, Math.min(100, Number(options.raidMinHpPct) || 0));

    const rescues = ((listModel && listModel.rescueRaidDataList) || []).filter((item) => {
      if (!item || !item.isEnableJoin || item.isEntry) return false;
      const sm = rUtils.getRaidStageMaster(item.stageId);
      if (!sm) return false;
      if (difficulties.length > 0 && !difficulties.includes(sm.getDifficulty())) return false;
      if (Number(options.raidHostAttr) > 0 && !isEventRaid && RaidUtils.getAttributeByStageId) {
        if (RaidUtils.getAttributeByStageId(item.stageId) !== Number(options.raidHostAttr)) return false;
      }
      if (sm.getConditionReliefUserLevel && sm.getConditionReliefUserLevel() > UserUtils.getUserBasicData().getLevel()) {
        return false;
      }
      if (maxMembers > 0 && Number(item.entryCount || 0) >= maxMembers) {
        return false;
      }
      if (minHpPct > 0 && Number(item.maxHp) > 0) {
        const hpPct = (Number(item.currentHp || 0) / Number(item.maxHp)) * 100;
        if (hpPct < minHpPct) return false;
      }
      return true;
    });

    if (rescues.length === 0) {
      return {
        action: 'waiting_rescue',
        isEventRaid,
        fallbackTip,
        summary: `当前${isEventRaid ? '活动' : '常驻'}救援列表暂无符合筛选的房间，自动蹲守刷新中…`,
      };
    }

    rescues.sort((a, b) => {
      const sa = rUtils.getRaidStageMaster(a.stageId);
      const sb = rUtils.getRaidStageMaster(b.stageId);
      const da = sa ? sa.getDifficulty() : 0;
      const db = sb ? sb.getDifficulty() : 0;
      if (db !== da) return db - da;
      return (b.currentHp || 0) - (a.currentHp || 0);
    });

    const useBpPotion = options.raidUseBpPotion !== false;
    const maxBpPotions = Math.max(0, Number(options.raidMaxBpPotions ?? 5) - (Number(budgetState.bpPotionsUsed) || 0));

    for (const room of rescues.slice(0, 5)) {
      const sm = rUtils.getRaidStageMaster(room.stageId);
      if (!sm) continue;

      const isFriendRoom = Boolean(room.isFriendRescue || room.isFriend);
      const isGuildRoom = Boolean(room.isGuildRescue || room.isGuild);

      let bpEnough = rUtils.isAvailableJoinBattlePoint(room.stageId, isFriendRoom, isGuildRoom);
      let bpPotionsUsed = 0;
      let potionItems = [];

      if (!bpEnough) {
        const bpCost = Math.max(1, sm.getBattlePoint ? sm.getBattlePoint() : 1);
        if (useBpPotion && maxBpPotions > 0) {
          const rec = await recoverBpIfNeeded(bpCost, maxBpPotions);
          bpPotionsUsed = rec.used;
          potionItems = rec.items;
          bpEnough = rUtils.isAvailableJoinBattlePoint(room.stageId, isFriendRoom, isGuildRoom);
        }
        if (!bpEnough) {
          return {
            action: 'blocked',
            summary: `救援 RP 不足（当前 ${UserUtils.getUserBasicData().getCurrentBattlePoint()} RP，已达本次挂机用药上限或无回复药）`,
          };
        }
      }

      const stageDetail = await withTimeout(
        new Promise((resolve, reject) => {
          try {
            raidService.getStageData(room.stageId, (model) => resolve(model));
          } catch (err) {
            reject(err);
          }
        }),
        12000,
        '读取救援关卡信息'
      );

      if (stageDetail && stageDetail.isUnreceivedResult) {
        return { action: 'retry_claim', summary: '检测到新的未领取 RAID 结果，立即结算…' };
      }

      const deckChoice = pickDeckForBattle(core, stageDetail, deckStrategy, fixedDeckId, false);
      const friendChoice = pickBestFriendSummon((stageDetail && stageDetail.friends) || [], deckChoice.counterAttr || 0);
      if (!friendChoice.friendUserCd || !friendChoice.friendSummonCd) {
        return { action: 'blocked', summary: '未获取到可用助战神器，无法进入 RAID' };
      }

      const joinRes = await withTimeout(
        new Promise((resolve, reject) => {
          try {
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
        }),
        15000,
        '加入救援房间'
      );

      if (joinRes.errStatus || !joinRes.battleStage) {
        continue;
      }

      if (ButtonUtils && ButtonUtils.enableAllButtons) ButtonUtils.enableAllButtons();
      if (LoadingUtils && LoadingUtils.forceActiveLoading) LoadingUtils.forceActiveLoading(GameConst.LOADING_TYPE.SIMPLE, false);

      const diffLabel = (GameConst.RAID_DIFFICULTY_LABEL && GameConst.RAID_DIFFICULTY_LABEL[sm.getDifficulty()]) || '';
      const stageTitle = `${sm.getName()}${diffLabel ? ` [${diffLabel}]` : ''}`;

      core.sceneMgr.transition(
        SceneConst.ROOT_NAME.BATTLE,
        SceneConst.WINDOW_NO.TOP,
        false,
        getFullAutoBattleParams({
          stageModel: joinRes.battleStage,
          joinedUsers: joinRes.joinedUsers || [],
          actionLogs: joinRes.actionLogs || [],
          autoRescueType: options.raidAutoRescue ? GameConst.AUTO_RESCUE_TYPE.ON : GameConst.AUTO_RESCUE_TYPE.OFF,
        }),
        undefined,
        true
      );

      return {
        action: 'battle_started',
        isHost: false,
        isEventRaid,
        fallbackTip,
        stageId: room.stageId,
        stageName: `救援 · ${stageTitle}`,
        bpPotionsUsed,
        potionItems,
        deckNote: deckChoice.note,
      };
    }

    return {
      action: 'waiting_rescue',
      isEventRaid,
      fallbackTip,
      summary: '候选救援房间刚满员或已击杀，继续刷新下一批…',
    };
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
      const openWorldIds = new Set((activeRaidEvents || []).map((e) => e.getWorldId()));
      stageMasters = ((rUtils.getRaidStageMasters && rUtils.getRaidStageMasters()) || []).filter(
        (s) => openWorldIds.has(s.getWorldId()) && rUtils.isOpenArea(s.getAreaId())
      );
    } else {
      stageMasters = (core.dao.RaidStageMasters || []).filter((s) => {
        if (DateTimeUtils && !DateTimeUtils.isDateInRange(now, s.getFromDate(), s.getToDate())) return false;
        const ur = rUtils.getUserRaid && rUtils.getUserRaid(s.getStageId());
        if (ur && typeof ur.getIsUnreleased === 'function' && ur.getIsUnreleased()) return false;
        return Boolean(ur);
      });
    }

    const candidates = stageMasters
      .filter((s) => {
        if (difficulties.length > 0 && !difficulties.includes(s.getDifficulty())) return false;
        if (!rUtils.isAvailableSummonLevel(s.getStageId())) return false;
        if (!isEventRaid && targetAttr > 0 && RaidUtilsAttrMatch(rUtils, s.getStageId(), targetAttr) === false) {
          return false;
        }
        return true;
      })
      .slice()
      .sort((a, b) => b.getDifficulty() - a.getDifficulty());

    const useApPotion = options.raidUseApPotion !== false;
    const maxApPotions = Math.max(0, Number(options.raidMaxApPotions ?? 5) - (Number(budgetState.apPotionsUsed) || 0));

    for (const sm of candidates) {
      const stageId = sm.getStageId();

      const maxCount = sm.getMaxBattleCount();
      if (maxCount > 0) {
        const extra = CampaignUtils
          ? CampaignUtils.getMaxValueByStageAndCampaignTypeForRaid(sm, GameConst.CAMPAIGN_TYPE.RAID_CHALLENGE_COUNTUP) || 0
          : 0;
        const played = !isEventRaid && rUtils.getTodayPlayCount
          ? rUtils.getTodayPlayCount(stageId)
          : ((rUtils.getUserRaid(stageId) && rUtils.getUserRaid(stageId).getTodayPlayCount()) || 0);
        if (played >= maxCount + extra) continue;
      }

      const itemCost = sm.getAppearCostItemCount();
      if (itemCost > 0) {
        const owned = ItemUtils.getItemCountByTypeAndId(sm.getAppearCostItemType(), sm.getAppearCostItemId()) || 0;
        if (owned < itemCost) continue;
      }

      const detailInfo = await withTimeout(
        new Promise((resolve, reject) => {
          try {
            raidService.getStageData(stageId, (model, isEnableAppear) => resolve({ model, isEnableAppear }));
          } catch (err) {
            reject(err);
          }
        }),
        12000,
        '检查自发条件'
      );

      const stageDetail = detailInfo && detailInfo.model;
      if (!stageDetail || (!isEventRaid && stageDetail.isEnableAppear === false)) continue;
      if (stageDetail.isUnreceivedResult) {
        return { action: 'retry_claim', summary: '检测到未领取的 RAID 结算，先执行领取…' };
      }

      const apRate = CampaignUtils
        ? CampaignUtils.getMaxRateByStageAndCampaignTypeForRaid(sm, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
        : 1;
      const apCost = Math.ceil(sm.getStamina() * (apRate !== undefined ? apRate : 1));
      let apPotionsUsed = 0;
      let potionItems = [];

      if (UserUtils.getUserBasicData().getCurrentStamina() < apCost) {
        if (useApPotion && maxApPotions > 0) {
          const rec = await recoverApIfNeeded(apCost, maxApPotions);
          apPotionsUsed = rec.used;
          potionItems = rec.items;
        }
        if (UserUtils.getUserBasicData().getCurrentStamina() < apCost) continue;
      }

      if (StoryMasterUtils && StoryUtils && core.Singleton[core.SingletonConst.SERVICE_STORY]) {
        const raidStory = StoryMasterUtils.getRaidMaster(stageId, GameConst.STORY_PLAY_TYPE.BATTLE_START);
        if (raidStory) {
          const stObj = StoryUtils.getStory(raidStory.getStoryId());
          if (!stObj || !stObj.getIsRead()) {
            await readInlineQuestStory(core.Singleton[core.SingletonConst.SERVICE_STORY], GameConst, raidStory.getStoryId());
          }
        }
      }

      const deckChoice = pickDeckForBattle(core, stageDetail, deckStrategy, fixedDeckId, true);
      const friendChoice = pickBestFriendSummon(stageDetail.friends || [], deckChoice.counterAttr || 0);
      if (!friendChoice.friendUserCd || !friendChoice.friendSummonCd) continue;

      const appearRes = await withTimeout(
        new Promise((resolve, reject) => {
          try {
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

      if (!appearRes || !appearRes.battleStage) continue;

      if (ButtonUtils && ButtonUtils.enableAllButtons) ButtonUtils.enableAllButtons();
      if (LoadingUtils && LoadingUtils.forceActiveLoading) LoadingUtils.forceActiveLoading(GameConst.LOADING_TYPE.SIMPLE, false);

      const diffLabel = (GameConst.RAID_DIFFICULTY_LABEL && GameConst.RAID_DIFFICULTY_LABEL[sm.getDifficulty()]) || '';
      core.sceneMgr.transition(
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

      return {
        action: 'battle_started',
        isHost: true,
        isEventRaid,
        fallbackTip,
        stageId,
        stageName: `自发 · ${sm.getName()}${diffLabel ? ` [${diffLabel}]` : ''}`,
        apCost,
        apPotionsUsed,
        potionItems,
        deckNote: deckChoice.note,
      };
    }

    return null;
  }

  function RaidUtilsAttrMatch(rUtils, stageId, targetAttr) {
    try {
      return rUtils.getAttributeByStageId(stageId) === targetAttr;
    } catch {
      return true;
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
    if (itemType === GameConst.ITEM_TYPE.BALANCE_GEM) {
      throw new Error('安全拦截：绝不消耗神绊石');
    }

    const owned = Number(ItemUtils.getItemCountByTypeAndId(itemType, itemId) || 0);
    if (owned <= 0) {
      return { done: true, reason: 'no_books', drawn: 0, remainingBooks: 0, items: [] };
    }

    const reqCount = Math.max(1, Math.min(999, Number(options.drawCount) || 10));
    const actualCount = Math.min(owned, reqCount);

    const res = await withTimeout(
      callCb(ringService.lotteryMulti, ringService, itemType, itemId, numUnitType, actualCount),
      25000,
      '批量抽取洗练词条'
    );
    if (!res) {
      throw new Error('洗练抽取接口未返回结果');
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
    const itemMaster = ItemMasterUtils ? ItemMasterUtils.getMainMaster(itemId) : null;
    const bookName = (itemMaster && itemMaster.getName && itemMaster.getName()) || `洗练书 #${itemId}`;

    refreshGlobalHeader();

    return {
      done: false,
      bookName,
      drawn: actualCount,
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
    await withTimeout(
      callCb(ringService.list, ringService, numUnitType, unitCd),
      15000,
      '同步单位已习得词条'
    );

    const effectMaster = getRingEffectMasterForUnit(core, RingMasterUtils, ringEffectId, validAbilityItemType);
    const effectName = formatRingEffectName(RingUtils, GameConst, effectMaster, ringEffectId);

    const learnedLinkings = RingUtils.getRingLinkingsByUnit(numUnitType, unitCd) || [];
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

    // Prefer an already-learned unequipped linking (free switch, 0 item consumed)
    const unequipped = learnedLinkings.find(
      (lk) => lk.getRingEffectId() === ringEffectId && !Number(lk.getSlotNum() || 0)
    );
    if (unequipped) {
      await withTimeout(
        callCb(ringService.toggle, ringService, unequipped.getId(), slotNum),
        15000,
        '装配已习得词条'
      );
      refreshGlobalHeader();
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

    // Find owned ability item in inventory
    let abilityItemType = effectMaster && effectMaster.getRingItemType ? effectMaster.getRingItemType() : 0;
    let abilityItemId = effectMaster && effectMaster.getRingItemId ? effectMaster.getRingItemId() : 0;
    let ownedCount =
      abilityItemType && abilityItemId
        ? Number(ItemUtils.getItemCountByTypeAndId(abilityItemType, abilityItemId) || 0)
        : 0;

    if (ownedCount <= 0) {
      const fallbackItem = ((core.dao && core.dao.UserItems) || []).find((ui) => {
        if (!ui.getCount || ui.getCount() <= 0) return false;
        const t = ui.getItemType();
        if (t !== validAbilityItemType && t !== GameConst.ITEM_TYPE.RING_ABILITY) return false;
        return RingUtils.getRingEffectIdByAbilityItem(t, ui.getItemId()) === ringEffectId;
      });
      if (fallbackItem) {
        abilityItemType = fallbackItem.getItemType();
        abilityItemId = fallbackItem.getItemId();
        ownedCount = Number(fallbackItem.getCount() || 0);
      }
    }

    if (ownedCount <= 0 || !abilityItemType || !abilityItemId) {
      throw new Error(`背包中没有可用的词条道具「${effectName}」`);
    }

    const linkRes = await withTimeout(
      callCb(ringService.link, ringService, abilityItemType, abilityItemId, numUnitType, unitCd, unitId),
      15000,
      '习得洗练词条'
    );
    const newLinking = linkRes && linkRes.newLinking;
    const newLinkingId = newLinking ? (typeof newLinking.getId === 'function' ? newLinking.getId() : newLinking._id) : null;
    if (!newLinkingId) {
      throw new Error(`习得词条「${effectName}」失败，请稍后重试`);
    }

    await withTimeout(
      callCb(ringService.toggle, ringService, newLinkingId, slotNum),
      15000,
      '装配新习得词条'
    );

    refreshGlobalHeader();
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
  function getDeckServiceOrThrow(core) {
    const deckService = core.Singleton[core.SingletonConst.SERVICE_DECK];
    if (!deckService) {
      throw new Error('当前客户端未加载 DeckService 编队模块');
    }
    return deckService;
  }

  function summarizeDeckModel(dm, activeDeckId) {
    if (!dm) return null;
    const deckId = dm.getDeckId();
    const chars = (dm.getCharacters ? dm.getCharacters() : []).map((c) => {
      const mm = c.mainMaster;
      const ud = c.userData;
      const attrCode = mm && mm.getAttribute ? Number(mm.getAttribute() || 0) : 0;
      const equips = dm.getEquipments ? dm.getEquipments(ud.getCharacterCd()) || [] : [];
      return {
        position: c.getPosition ? Number(c.getPosition()) : 0,
        characterId: ud && ud.getCharacterId ? ud.getCharacterId() : 0,
        name: (mm && mm.getName && mm.getName()) || '魂友',
        attr: ATTR_NAMES[attrCode] || '无',
        attrCode,
        level: ud && ud.getLevel ? Number(ud.getLevel() || 1) : 1,
        equipCount: equips.length,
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
    return {
      deckId,
      group: dm.getGroup ? Number(dm.getGroup() || 1) : 1,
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

  function setPowerSaver(enabled) {
    try {
      const fps = enabled ? 15 : 60;
      if (window.cc && window.cc.game && typeof window.cc.game.setFrameRate === 'function') {
        window.cc.game.setFrameRate(fps);
      }
      return { ok: true, fps };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  }

  async function upgradeSingleUnit(kind, unitId) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const numId = Number(unitId || 0);
    if (!numId) throw new Error('无效单位 ID');

    if (kind === 'summon') {
      const SummonUtils = req('SummonUtils');
      const SummonMasterUtils = req('SummonMasterUtils');
      const svc = Singleton && Singleton[SingletonConst.SERVICE_SUMMON];
      const live = SummonUtils && SummonUtils.getSummonBySummonId ? SummonUtils.getSummonBySummonId(numId) : null;
      if (!live || !live.userData || !live.mainMaster || !svc) throw new Error('未持有该神器或服务未就绪');
      const curLv = Number(live.userData.getLevel());
      const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
      if (curLv >= maxLv) return { status: 'skipped', summary: `神器「${live.mainMaster.getName()}」已满级 Lv.${curLv}` };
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
      if (items.length === 0) return { status: 'skipped', summary: `神器强化素材不足，无法升级「${live.mainMaster.getName()}」` };
      await withTimeout(callCb(svc.fortifyByItem, svc, live.userData.getSummonCd(), items), 15000, '升级神器');
      const after = SummonUtils.getSummonBySummonId(numId);
      const newLv = after && after.userData ? Number(after.userData.getLevel()) : maxLv;
      refreshGlobalHeader();
      return { status: 'done', upgraded: newLv > curLv ? 1 : 0, summary: `神器「${live.mainMaster.getName()}」已升级至 Lv.${newLv}` };
    }

    const CharacterUtils = req('CharacterUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const svc = Singleton && Singleton[SingletonConst.SERVICE_CHARACTER];
    const live = CharacterUtils && CharacterUtils.getCharacterByCharacterId ? CharacterUtils.getCharacterByCharacterId(numId) : null;
    if (!live || !live.userData || !live.mainMaster || !svc) throw new Error('未持有该魂友或服务未就绪');
    const curLv = Number(live.userData.getLevel());
    const maxLv = Number(live.getMaxLevel ? live.getMaxLevel() : curLv);
    if (curLv >= maxLv) return { status: 'skipped', summary: `魂友「${live.mainMaster.getName()}」已满级 Lv.${curLv}` };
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
    if (items.length === 0) return { status: 'skipped', summary: `魂友经验素材不足，无法升级「${live.mainMaster.getName()}」` };
    await withTimeout(callCb(svc.fortifyByItem, svc, live.userData.getCharacterCd(), items), 15000, '升级魂友');
    const after = CharacterUtils.getCharacterByCharacterId(numId);
    const newLv = after && after.userData ? Number(after.userData.getLevel()) : maxLv;
    refreshGlobalHeader();
    return { status: 'done', upgraded: newLv > curLv ? 1 : 0, summary: `魂友「${live.mainMaster.getName()}」已从 Lv.${curLv} 升级至 Lv.${newLv}` };
  }

  async function exceedLimitByPiece(kind, unitId) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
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
      const curEx = Number(safeCall(live.userData, 'getExceedLimit', 0));
      const maxEx = SummonMasterUtils && SummonMasterUtils.getMaxExceedLimit ? Number(SummonMasterUtils.getMaxExceedLimit(numId) || 4) : 4;
      if (curEx >= maxEx) return { status: 'skipped', summary: `神器「${live.mainMaster.getName()}」已满破` };

      const exType = safeCall(live.mainMaster, 'getExceedLimitType', 0);
      const nextM = (dao.SummonExceedLimitMasters || []).find(
        (e) => safeCall(e, 'getExceedLimitType', 0) === exType && Number(safeCall(e, 'getExceedLimit', 0)) === curEx + 1
      );
      if (!nextM) throw new Error('未找到突破配置');
      const needPiece = Number(safeCall(nextM, 'getExceedLimitPiece', 0));
      const price = Number(safeCall(nextM, 'getExceedLimitPrice', 0));
      const pieceObj = (dao.UserPieces || []).find(
        (p) => safeCall(p, 'getPieceId', 0) === numId && Number(safeCall(p, 'getUnitType', 0)) === GameConst.UNIT_TYPE.SUMMON
      ) || (dao.UserPieces || []).find((p) => safeCall(p, 'getPieceId', 0) === numId);
      const ownedPiece = pieceObj ? Number(safeCall(pieceObj, 'getCount', 0)) : 0;
      if (needPiece <= 0 || ownedPiece < needPiece) {
        return { status: 'skipped', summary: `「${live.mainMaster.getName()}」专属碎片不足（${ownedPiece}/${needPiece}）` };
      }
      if (gold < price) {
        return { status: 'skipped', summary: `金币不足，无法突破「${live.mainMaster.getName()}」` };
      }
      // STRICT SAFETY: 2nd arg isExceedLimitByItem = false -> ONLY consumes unit-specific pieces, NEVER universal stones!
      await withTimeout(callCb(svc.exceedLimitByItem, svc, live.userData.getSummonCd(), false, curEx + 1), 15000, '神器专属碎片突破');
      refreshGlobalHeader();
      return { status: 'done', broken: 1, summary: `神器「${live.mainMaster.getName()}」已使用专属碎片突破至 ${curEx + 1} 突！` };
    }

    const CharacterUtils = req('CharacterUtils');
    const CharacterMasterUtils = req('CharacterMasterUtils');
    const svc = Singleton && Singleton[SingletonConst.SERVICE_CHARACTER];
    const live = CharacterUtils && CharacterUtils.getCharacterByCharacterId ? CharacterUtils.getCharacterByCharacterId(numId) : null;
    if (!live || !live.userData || !live.mainMaster || !svc) throw new Error('未持有该魂友');
    const curEx = Number(safeCall(live.userData, 'getExceedLimit', 0));
    const maxEx = CharacterMasterUtils && CharacterMasterUtils.getMaxExceedLimit ? Number(CharacterMasterUtils.getMaxExceedLimit(numId) || 4) : 4;
    if (curEx >= maxEx) return { status: 'skipped', summary: `魂友「${live.mainMaster.getName()}」已满破` };

    const exType = safeCall(live.mainMaster, 'getExceedLimitType', 0);
    const nextM = (dao.CharacterExceedLimitMasters || []).find(
      (e) => safeCall(e, 'getExceedLimitType', 0) === exType && Number(safeCall(e, 'getExceedLimit', 0)) === curEx + 1
    );
    if (!nextM) throw new Error('未找到突破配置');
    const needPiece = Number(safeCall(nextM, 'getExceedLimitPiece', 0));
    const price = Number(safeCall(nextM, 'getExceedLimitPrice', 0));
    const pieceObj = (dao.UserPieces || []).find(
      (p) => safeCall(p, 'getPieceId', 0) === numId && Number(safeCall(p, 'getUnitType', 0)) === GameConst.UNIT_TYPE.CHARACTER
    ) || (dao.UserPieces || []).find((p) => safeCall(p, 'getPieceId', 0) === numId);
    const ownedPiece = pieceObj ? Number(safeCall(pieceObj, 'getCount', 0)) : 0;
    if (needPiece <= 0 || ownedPiece < needPiece) {
      return { status: 'skipped', summary: `「${live.mainMaster.getName()}」专属碎片不足（${ownedPiece}/${needPiece}）` };
    }
    if (gold < price) {
      return { status: 'skipped', summary: `金币不足，无法突破「${live.mainMaster.getName()}」` };
    }
    // STRICT SAFETY: 2nd arg isExceedLimitByItem = false -> ONLY consumes unit-specific pieces, NEVER universal stones!
    await withTimeout(callCb(svc.exceedLimitByItem, svc, live.userData.getCharacterCd(), false, curEx + 1), 15000, '魂友专属碎片突破');
    refreshGlobalHeader();
    return { status: 'done', broken: 1, summary: `魂友「${live.mainMaster.getName()}」已使用专属碎片突破至 ${curEx + 1} 突！` };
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
    if (options.autoOrganizeFirst) {
      const orgRes = await autoOrganizeDeck({
        deckId,
        attributes: options.attributes || [],
        unitTypes: options.unitTypes || [1, 2, 3],
        excludeCharacterPositions: options.excludeCharacterPositions || [],
        excludeSummonPositions: options.excludeSummonPositions || [],
      });
      if (orgRes && orgRes.summary) details.push(orgRes.summary);
      await sleep(250);
    }

    const dm = DeckUtils.getDeck(deckId);
    if (!dm) throw new Error('未找到目标编队数据');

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
    };

    const doChars = options.upgradeChars !== false;
    const doAbilities = options.upgradeCharAbilities !== false;
    const doSummons = options.upgradeSummons !== false;
    const doEquips = options.upgradeEquips !== false;
    const doRings = Boolean(options.autoInstallRings);

    // 1) Upgrade Characters (fortifyByItem only — NEVER spends gems or break stones)
    const charService = Singleton && Singleton[SingletonConst.SERVICE_CHARACTER];
    if (doChars && charService && typeof charService.fortifyByItem === 'function') {
      for (const c of chars) {
        try {
          const cd = c.userData.getCharacterCd();
          const live = CharacterUtils && CharacterUtils.getCharacter ? CharacterUtils.getCharacter(cd) : c;
          if (!live || !live.userData || !live.mainMaster) continue;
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
          await withTimeout(callCb(charService.fortifyByItem, charService, cd, items), 15000, '升级魂友等级');
          const after = CharacterUtils && CharacterUtils.getCharacter ? CharacterUtils.getCharacter(cd) : null;
          const newLv = after && after.userData ? Number(after.userData.getLevel()) : maxLv;
          if (newLv > curLv) {
            stats.charsUpgraded++;
            details.push(`魂友「${live.mainMaster.getName()}」Lv.${curLv}→Lv.${newLv}`);
          }
          await sleep(180);
        } catch {}
      }
    }

    // 2) Upgrade Character Abilities (abilityUp only)
    if (doAbilities && charService && typeof charService.abilityUp === 'function') {
      for (const c of chars) {
        try {
          const cd = c.userData.getCharacterCd();
          const live = CharacterUtils && CharacterUtils.getCharacter ? CharacterUtils.getCharacter(cd) : c;
          if (!live || !live.userData || !live.mainMaster) continue;
          const curAbLv = Number(safeCall(live.userData, 'getAbilityLevel', 1));
          const maxAbLv = Number(safeCall(live, 'getMaxAbilityLevel', curAbLv));
          if (curAbLv >= maxAbLv) continue;
          let items = [];
          if (CharacterUtils && typeof CharacterUtils.getCharacterAutoAbilityFortifyItems === 'function') {
            items = (CharacterUtils.getCharacterAutoAbilityFortifyItems(live) || []).filter((x) => x && Number(x.count) > 0);
          }
          if (items.length === 0) continue;
          await withTimeout(callCb(charService.abilityUp, charService, cd, items), 15000, '升级魂友能力');
          const after = CharacterUtils && CharacterUtils.getCharacter ? CharacterUtils.getCharacter(cd) : null;
          const newAbLv = after && after.userData ? Number(safeCall(after.userData, 'getAbilityLevel', maxAbLv)) : maxAbLv;
          if (newAbLv > curAbLv) {
            stats.abilitiesUpgraded++;
            details.push(`魂友「${live.mainMaster.getName()}」能力 Lv.${curAbLv}→Lv.${newAbLv}`);
          }
          await sleep(180);
        } catch {}
      }
    }

    // 3) Upgrade Summons (fortifyByItem only — NEVER feeds summon copies!)
    const summonService = Singleton && Singleton[SingletonConst.SERVICE_SUMMON];
    if (doSummons && summonService && typeof summonService.fortifyByItem === 'function') {
      for (const s of summons) {
        try {
          const cd = s.userData.getSummonCd();
          const live = SummonUtils && SummonUtils.getSummon ? SummonUtils.getSummon(cd) : s;
          if (!live || !live.userData || !live.mainMaster) continue;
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
          await withTimeout(callCb(summonService.fortifyByItem, summonService, cd, items), 15000, '升级神器等级');
          const after = SummonUtils && SummonUtils.getSummon ? SummonUtils.getSummon(cd) : null;
          const newLv = after && after.userData ? Number(after.userData.getLevel()) : maxLv;
          if (newLv > curLv) {
            stats.summonsUpgraded++;
            details.push(`神器「${live.mainMaster.getName()}」Lv.${curLv}→Lv.${newLv}`);
          }
          await sleep(180);
        } catch {}
      }
    }

    // 4) Upgrade Equipments (fortifyByItem only — NEVER feeds weapon copies!)
    const equipService = Singleton && Singleton[SingletonConst.SERVICE_EQUIPMENT];
    if (doEquips && equipService && typeof equipService.fortifyByItem === 'function') {
      for (const eq of equips) {
        try {
          const cd = eq.userData.getEquipmentCd();
          const live = EquipmentUtils && EquipmentUtils.getEquipment ? EquipmentUtils.getEquipment(cd) : eq;
          if (!live || !live.userData || !live.mainMaster) continue;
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
          await withTimeout(callCb(equipService.fortifyByItem, equipService, cd, items), 15000, '升级武器等级');
          const after = EquipmentUtils && EquipmentUtils.getEquipment ? EquipmentUtils.getEquipment(cd) : null;
          const newLv = after && after.userData ? Number(after.userData.getLevel()) : maxLv;
          if (newLv > curLv) {
            stats.equipsUpgraded++;
          }
          await sleep(120);
        } catch {}
      }
      if (stats.equipsUpgraded > 0) {
        details.push(`编队武器升级 ×${stats.equipsUpgraded} 把`);
      }
    }

    // 5) Auto-Install Best Backpack Ring Abilities into EMPTY UNLOCKED slots (NEVER unlocks slots or spends gems!)
    if (doRings) {
      try {
        const ringService = await ensureRingMasterData(core);
        const RingMasterUtils = req('RingMasterUtils');
        const RingUtils = req('RingUtils');

        const autoFillUnitRings = async (unitTypeKey, unitModel) => {
          if (!unitModel || !unitModel.userData || !unitModel.mainMaster) return;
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

          await withTimeout(callCb(ringService.list, ringService, numUnitType, unitCd), 15000, '检查洗练槽位');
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

          for (const slotNum of emptySlots) {
            // Re-read current inventory each slot so count stays exact
            const bagItems = (ItemUtils && ItemUtils.getItemsByType ? ItemUtils.getItemsByType(validAbilityItemType) : []) || [];
            const candidates = [];
            for (const item of bagItems) {
              const cnt = Number(safeCall(item.userData, 'getCount', 0));
              if (cnt <= 0) continue;
              const eid = Number(safeCall(item.mainMaster, 'getItemId', 0));
              if (!eid || equippedEffectIds.has(eid)) continue;
              const em = getRingEffectMasterForUnit(core, RingMasterUtils, eid, validAbilityItemType);
              const rank = Number(safeCall(em, 'getRank', 1));
              const eName = formatRingEffectName(RingUtils, GameConst, em, eid);
              candidates.push({ eid, rank, eName, score: scoreEffect(rank, eName) });
            }
            candidates.sort((a, b) => b.score - a.score || b.rank - a.rank);
            if (candidates.length === 0) break;
            const best = candidates[0];
            try {
              const ins = await installRingAbility({
                unitType: unitTypeKey,
                unitId,
                slotNum,
                ringEffectId: best.eid,
              });
              if (ins && ins.status !== 'skipped') {
                equippedEffectIds.add(best.eid);
                stats.ringsInstalled++;
                details.push(`洗练「${unitName}」槽${slotNum}→${best.eName}`);
              }
              await sleep(180);
            } catch {}
          }
        };

        for (const c of chars) await autoFillUnitRings('character', c);
        for (const s of summons) await autoFillUnitRings('summon', s);
      } catch {}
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

    return {
      status: 'done',
      deck: summaryObj,
      stats,
      details,
      summary:
        parts.length > 0
          ? `编队「${summaryObj ? summaryObj.name : deckId}」养成完成：${parts.join('、')}（最新总战力 ${summaryObj ? summaryObj.totalStatus.toLocaleString() : '--'}）`
          : `编队「${summaryObj ? summaryObj.name : deckId}」当前全员均已满级/无空洗练槽位或强化素材不足`,
    };
  }

  async function autoOrganizeDeck(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) {
      throw new Error('游戏尚未进入主页，无法自动配队');
    }
    const deckService = getDeckServiceOrThrow(core);
    const DeckUtils = req('DeckUtils');
    const deckId = Number(options.deckId || 0);
    if (!deckId || !DeckUtils || !DeckUtils.getDeck(deckId)) {
      throw new Error('请选择有效的目标编队');
    }

    const unitTypes = Array.isArray(options.unitTypes) && options.unitTypes.length > 0
      ? options.unitTypes.map(Number).filter((x) => x >= 1 && x <= 3)
      : [1, 2, 3];
    const attributes = Array.isArray(options.attributes)
      ? options.attributes.map(Number).filter((x) => x >= 1 && x <= 6)
      : [];
    const policies = Array.isArray(options.policies)
      ? options.policies.map(Number).filter((x) => x >= 1)
      : [];
    const weaponTypes = Array.isArray(options.weaponTypes)
      ? options.weaponTypes.map(Number).filter((x) => x >= 1)
      : [];
    const excludeCharPos = Array.isArray(options.excludeCharacterPositions)
      ? options.excludeCharacterPositions.map(Number).filter((x) => x >= 1 && x <= 5)
      : [];
    const excludeSummonPos = Array.isArray(options.excludeSummonPositions)
      ? options.excludeSummonPositions.map(Number).filter((x) => x >= 1 && x <= 5)
      : [];

    await withTimeout(
      callCb(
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

    refreshGlobalHeader();
    const updated = DeckUtils.getDeck(deckId);
    const activeDeckId = core.basic.getMainDeckId();
    const summaryObj = summarizeDeckModel(updated, activeDeckId);
    const attrLabel = attributes.length > 0 ? attributes.map((a) => ATTR_NAMES[a] || a).join('/') : '不限属性';
    return {
      status: 'done',
      deck: summaryObj,
      summary: `已为「${summaryObj ? summaryObj.name : deckId}」完成智能配队（${attrLabel}，总战力 ${summaryObj ? summaryObj.totalStatus.toLocaleString() : '--'}）`,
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
    const dm = deckId && DeckUtils ? DeckUtils.getDeck(deckId) : null;
    if (!dm) {
      throw new Error('请选择有效的目标编队');
    }
    const chars = (dm.getCharacters ? dm.getCharacters() : []).filter(Boolean);
    if (chars.length === 0) {
      throw new Error('当前编队没有上阵魂友，无法配装武器');
    }

    for (const c of chars) {
      const cd = c.userData && c.userData.getCharacterCd ? c.userData.getCharacterCd() : '';
      if (!cd) continue;
      await withTimeout(
        callCb(deckService.organizeEquipments, deckService, deckId, cd),
        15000,
        '自动装配角色武器'
      );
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
    const { GameConst } = core;

    const allDecks = (DeckUtils && DeckUtils.getDecks ? DeckUtils.getDecks() : []).filter(
      (d) => d && d.getType && d.getType() === GameConst.DECK_TYPE.QUEST
    );
    const startDeckId = Number(options.startDeckId || 0);
    let startIdx = startDeckId ? allDecks.findIndex((d) => d.getDeckId() === startDeckId) : 0;
    if (startIdx < 0) startIdx = 0;

    const targetDecks = allDecks.slice(startIdx, startIdx + 6);
    if (targetDecks.length < 6) {
      throw new Error(`从所选编队起剩余编队槽不足 6 个（当前仅余 ${targetDecks.length} 个），请选择靠前的起始编队`);
    }

    const autoRename = options.autoRename !== false;
    const policies = Array.isArray(options.policies)
      ? options.policies.map(Number).filter((x) => x >= 1)
      : [];
    const policyTag =
      policies.length === 1 && policies[0] === 1
        ? '物理'
        : policies.length === 1 && policies[0] === 2
          ? '魔法'
          : '属性';
    const results = [];
    for (let i = 0; i < 6; i++) {
      const attr = i + 1; // 1:火 2:水 3:风 4:土 5:光 6:暗
      const dm = targetDecks[i];
      const deckId = dm.getDeckId();
      await withTimeout(
        callCb(deckService.organizeUnits, deckService, deckId, [1, 2, 3], [attr], policies, [], [], []),
        20000,
        `生成${ATTR_NAMES[attr]}${policyTag}队`
      );
      if (autoRename) {
        const nextName = `${ATTR_NAMES[attr]}${policyTag}自动队`;
        await withTimeout(
          callCb(deckService.setName, deckService, deckId, nextName),
          12000,
          '重命名属性编队'
        ).catch(() => {});
      }
      const updated = DeckUtils.getDeck(deckId);
      results.push({
        attr: ATTR_NAMES[attr],
        name: (updated && updated.getDeckName && updated.getDeckName()) || `${ATTR_NAMES[attr]}队`,
        totalStatus: updated && updated.getTotalStatus ? Number(updated.getTotalStatus() || 0) : 0,
      });
    }

    refreshGlobalHeader();
    const detail = results.map((r) => `${r.attr}:${r.totalStatus.toLocaleString()}`).join(' · ');
    return {
      status: 'done',
      results,
      summary: `已一键生成 6 支纯色最优编队（${detail}）`,
    };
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
    if (!deckId || !DeckUtils || !DeckUtils.getDeck(deckId)) {
      throw new Error('请选择有效的目标编队');
    }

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

    const scoreUnit = (u, isBoost) => {
      const rarity = u.mainMaster.getRarity ? Number(u.mainMaster.getRarity() || 0) : 0;
      const lv = u.userData.getLevel ? Number(u.userData.getLevel() || 1) : 1;
      const status = typeof u.getTotalStatus === 'function' ? Number(u.getTotalStatus() || 0) : 0;
      return (isBoost ? 1e9 : 0) + rarity * 1e6 + lv * 1e4 + status;
    };

    const pickedChars = allChars
      .slice()
      .sort((a, b) => scoreUnit(b, boostCharIds.has(b.userData.getCharacterId())) - scoreUnit(a, boostCharIds.has(a.userData.getCharacterId())))
      .slice(0, GameConst.ORGANIZE_CHARACTER_MAX_COUNT || 5);

    const pickedSummons = allSummons
      .slice()
      .sort((a, b) => scoreUnit(b, boostSummonIds.has(b.userData.getSummonId())) - scoreUnit(a, boostSummonIds.has(a.userData.getSummonId())))
      .slice(0, GameConst.ORGANIZE_SUMMON_MAX_COUNT || 5);

    const matchedCharCount = pickedChars.filter((c) => boostCharIds.has(c.userData.getCharacterId())).length;
    const matchedSummonCount = pickedSummons.filter((s) => boostSummonIds.has(s.userData.getSummonId())).length;

    const deckCharacters = pickedChars.map((c, idx) => ({
      characterCd: c.userData.getCharacterCd(),
      position: idx + 1,
    }));
    const deckSummons = pickedSummons.map((s, idx) => ({
      summonCd: s.userData.getSummonCd(),
      position: idx + 1,
    }));

    await withTimeout(
      callCb(deckService.setUnits, deckService, deckId, deckCharacters, deckSummons, []),
      20000,
      '写入活动加成编队'
    );

    // Auto-equip optimal weapons for each picked character
    for (const c of deckCharacters) {
      await withTimeout(
        callCb(deckService.organizeEquipments, deckService, deckId, c.characterCd),
        15000,
        '为活动队角色自动配装武器'
      );
    }

    refreshGlobalHeader();
    const updated = DeckUtils.getDeck(deckId);
    const summaryObj = summarizeDeckModel(updated, core.basic.getMainDeckId());
    return {
      status: 'done',
      deck: summaryObj,
      summary: `已针对「${eventName}」生成活动编队（含加成魂友 ${matchedCharCount} 名、加成神器 ${matchedSummonCount} 个，已自动配满武器）`,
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
    const src = DeckUtils.getDeck(sourceDeckId);
    const dst = DeckUtils.getDeck(targetDeckId);
    if (!src || !dst) throw new Error('编队不存在，请刷新后重试');

    const params = DeckUtils.getDeckCopyParameter(src);
    await withTimeout(
      callCb(deckService.setUnits, deckService, targetDeckId, params.deckCharacters, params.deckSummons, params.deckEquipments),
      20000,
      '复制编队'
    );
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
    const deckId = Number(options.deckId || 0);
    const name = String(options.name || '').trim().slice(0, 12);
    if (!deckId || !name) throw new Error('请输入有效的编队名称（最多 12 字）');
    await withTimeout(callCb(deckService.setName, deckService, deckId, name), 12000, '修改编队名称');
    refreshGlobalHeader();
    return { status: 'done', summary: `编队已重命名为「${name}」` };
  }

  async function clearDeck(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const deckService = getDeckServiceOrThrow(core);
    const deckId = Number(options.deckId || 0);
    const releaseType = Number(options.releaseType || core.GameConst.DECK_RELEASE_TYPE.DECK);
    if (!deckId) throw new Error('请选择有效的目标编队');
    await withTimeout(callCb(deckService.release, deckService, deckId, releaseType), 15000, '清空编队');
    refreshGlobalHeader();
    const modeLabel = releaseType === core.GameConst.DECK_RELEASE_TYPE.EQUIPPED ? '已清空队内所有武器' : '已清空整个编队';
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
    if (!deckId || !DeckUtils || !DeckUtils.getDeck(deckId) || !preset) {
      throw new Error('请选择有效的目标编队与预设');
    }

    const deckCharacters = [];
    const deckSummons = [];
    const deckEquipments = [];
    const usedEquipCds = new Set();
    const missingUnits = [];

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
      const cd = candidates[0].userData.getEquipmentCd();
      usedEquipCds.add(cd);
      return cd;
    };

    for (const pc of preset.characters || []) {
      const uc = CharacterUtils && CharacterUtils.getUserCharacterByCharacterId(pc.characterId);
      if (!uc) {
        missingUnits.push(pc.name || `魂友#${pc.characterId}`);
        continue;
      }
      const charCd = uc.getCharacterCd();
      deckCharacters.push({ characterCd: charCd, position: pc.position });
      for (const pe of pc.equipments || []) {
        const eqCd = pickEquipmentCd(pe.equipmentId);
        if (eqCd) {
          deckEquipments.push({ characterCd: charCd, equipmentCd: eqCd, position: pe.position });
        }
      }
    }

    for (const ps of preset.summons || []) {
      const us = SummonUtils && SummonUtils.getUserSummonBySummonId(ps.summonId);
      if (!us) {
        missingUnits.push(ps.name || `神器#${ps.summonId}`);
        continue;
      }
      deckSummons.push({ summonCd: us.getSummonCd(), position: ps.position });
    }

    if (deckCharacters.length === 0 && deckSummons.length === 0) {
      throw new Error('当前账号未持有该预设中的任何魂友或神器');
    }

    await withTimeout(
      callCb(deckService.setUnits, deckService, deckId, deckCharacters, deckSummons, deckEquipments),
      20000,
      '套用编队预设'
    );
    refreshGlobalHeader();

    const missHint = missingUnits.length > 0 ? `（跳过未持有：${missingUnits.slice(0, 3).join('、')}${missingUnits.length > 3 ? '…' : ''}）` : '';
    return {
      status: 'done',
      summary: `已将预设「${preset.name}」套用到编队（上阵魂友 ${deckCharacters.length}、神器 ${deckSummons.length}、武器 ${deckEquipments.length}）${missHint}`,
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

  function shouldQueueForTranslation(str) {
    if (!i18nState.autoTranslate) return false;
    const trimmed = str.trim();
    if (trimmed.length < 2 || trimmed.length > MAX_SINGLE_TRANSLATE_LEN) return false;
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
        comp._csFontPatched = true;
      }
      if (!comp.useSystemFont) {
        comp.useSystemFont = true;
        comp.font = null;
      }
      if (comp.fontFamily !== CN_FONT_FAMILY) {
        comp.fontFamily = CN_FONT_FAMILY;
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
                finalMsg = msg.indexOf('<') !== -1 ? translateRichText(msg) : translatePlainText(msg);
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
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const gachaService = Singleton[SingletonConst.SERVICE_GACHA];
    if (!gachaService) return { status: 'skipped', summary: '卡池服务未就绪' };

    const listRes = await withTimeout(callCb(gachaService.getList, gachaService), 15000, '获取卡池列表');
    const gachaList = (listRes && listRes.gachaList) || [];
    if (gachaList.length === 0) {
      return { status: 'skipped', summary: '当前没有开放的卡池' };
    }

    let totalPools = 0;
    let totalDraws = 0;
    const details = [];

    for (const g of gachaList) {
      if (!g || typeof g.getButtons !== 'function') continue;
      if (typeof g.isSelectPick === 'function' && g.isSelectPick()) continue;
      const gachaId = g.getGachaId();
      const gachaName = (g.getGachaName && g.getGachaName()) || `卡池 #${gachaId}`;
      const buttons = g.getButtons() || [];

      for (const btn of buttons) {
        if (!btn) continue;
        // STRICT GEM & PAYMENT SAFETY CHECK: only costCount === 0 and skuId === 0!
        const costCount = Number(btn.getCostCount ? btn.getCostCount() : -1);
        const skuId = Number(btn.getSkuId ? btn.getSkuId() : 0);
        if (costCount !== 0 || skuId !== 0) continue;

        const buttonId = btn.getButtonId();
        const drawCount = Number(btn.getDrawCount ? btn.getDrawCount() : 1) || 1;
        const paidBefore = ItemUtils
          ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0)
          : 0;
        const freeBefore = ItemUtils
          ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0)
          : 0;

        try {
          const playRes = await withTimeout(
            callCb(gachaService.play, gachaService, gachaId, buttonId, 1, 0, paidBefore),
            20000,
            `免费抽取「${gachaName}」`
          );
          if (playRes) {
            totalPools++;
            totalDraws += drawCount;
            details.push(`${gachaName}(${drawCount}连)`);
          }
          // Safety audit: verify gems never decreased
          const paidAfter = ItemUtils
            ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0)
            : paidBefore;
          const freeAfter = ItemUtils
            ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0)
            : freeBefore;
          if (paidAfter < paidBefore || freeAfter < freeBefore) {
            throw new Error('安全熔断：检测到神绊石变动，已立即停止后续卡池抽取');
          }
          await sleepJitter(320, options.humanizedDelay !== false, 700, 1500);
        } catch (err) {
          if (String(err && err.message).includes('安全熔断')) throw err;
          // Ignore already-drawn / expired free buttons and continue scanning others
        }
      }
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

  async function runBattlePass() {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, GameConst, dao } = core;
    const bpService = Singleton[SingletonConst.SERVICE_BATTLE_PASS];
    if (!bpService) return { status: 'skipped', summary: '通行证服务未就绪' };

    const passes = (dao && dao.UserBattlePasses) || [];
    if (passes.length === 0) {
      return { status: 'skipped', summary: '当前没有进行中的通行证' };
    }

    let claimedPasses = 0;
    let totalItems = 0;
    let totalGems = 0;
    const failedErrors = [];

    for (const bp of passes) {
      if (!bp || typeof bp.getPassId !== 'function') continue;
      const passId = bp.getPassId();
      const lv = Number(bp.getLevel ? bp.getLevel() : 0);
      const recv = Number(bp.getReceivedLevel ? bp.getReceivedLevel() : 0);
      const specRecv = Number(bp.getSpecialReceivedLevel ? bp.getSpecialReceivedLevel() : lv);
      const premRecv = Number(bp.getPremiumReceivedLevel ? bp.getPremiumReceivedLevel() : lv);
      if (lv <= 0 || (lv <= recv && lv <= specRecv && lv <= premRecv)) continue;

      try {
        const res = await withTimeout(callCb(bpService.receive, bpService, passId), 15000, '领取通行证奖励');
        if (res && Array.isArray(res.receiveRewards) && res.receiveRewards.length > 0) {
          claimedPasses++;
          for (const r of res.receiveRewards) {
            totalItems++;
            const iType = typeof r.getItemType === 'function' ? r.getItemType() : r.itemType;
            const cnt = typeof r.getCount === 'function' ? r.getCount() : (r.count || 0);
            if (iType === GameConst.ITEM_TYPE.FREE_GEM) totalGems += cnt;
          }
        }
      } catch (err) {
        failedErrors.push(err && err.message ? err.message : String(err));
      }
    }

    refreshGlobalHeader();
    if (claimedPasses === 0 && totalItems === 0) {
      if (failedErrors.length > 0) {
        throw new Error(`通行证领奖失败：${failedErrors[0]}`);
      }
      return { status: 'skipped', summary: '当前通行证暂无可领取的等级奖励' };
    }
    const gemHint = totalGems > 0 ? `（含神绊石×${totalGems}）` : '';
    return {
      status: 'done',
      summary: `已领取 ${claimedPasses} 个通行证共 ${totalItems} 项奖励${gemHint}`,
    };
  }

  async function runEventBoxGacha(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, GameConst, ItemUtils } = core;
    const eventGachaService = Singleton[SingletonConst.SERVICE_EVENT_GACHA];
    const EventMasterUtils = req('EventMasterUtils');
    const EventGachaMasterUtils = req('EventGachaMasterUtils');
    if (!eventGachaService || !EventMasterUtils || !EventGachaMasterUtils) {
      return { status: 'skipped', summary: '活动箱子服务未就绪' };
    }

    const availEvents = (EventMasterUtils.getMainMasterAvailable && EventMasterUtils.getMainMasterAvailable()) || [];
    const boxEvents = availEvents.filter((ev) => {
      try {
        const eid = ev.getEventId();
        return Boolean(
          (EventGachaMasterUtils.getMainMaster && EventGachaMasterUtils.getMainMaster(eid)) ||
          (EventGachaMasterUtils.getEventGachaMainMaster && EventGachaMasterUtils.getEventGachaMainMaster(eid)) ||
          ev.getEventType() === GameConst.EVENT_TYPE.RAID_BOX
        );
      } catch {
        return false;
      }
    });

    if (boxEvents.length === 0) {
      return { status: 'skipped', summary: '当前没有开放中的活动箱子池' };
    }

    let grandTotalDraws = 0;
    let grandTotalResets = 0;
    const summaryParts = [];

    for (const ev of boxEvents) {
      const eventId = ev.getEventId();
      const eventName = (ev.getName && ev.getName()) || `活动 #${eventId}`;
      const gachaMaster =
        (EventGachaMasterUtils.getMainMaster && EventGachaMasterUtils.getMainMaster(eventId)) ||
        (EventGachaMasterUtils.getEventGachaMainMaster && EventGachaMasterUtils.getEventGachaMainMaster(eventId));
      if (!gachaMaster) continue;

      const costItemType = Number(gachaMaster.getCostItemType ? gachaMaster.getCostItemType() : 0);
      const costItemId = Number(gachaMaster.getCostItemId ? gachaMaster.getCostItemId() : 0);
      const costPerOnce = Number(gachaMaster.getCostCountPerOnce ? gachaMaster.getCostCountPerOnce() : 0);

      // STRICT GEM SAFETY CHECK
      if (
        !costItemType ||
        !costPerOnce ||
        costItemType === GameConst.ITEM_TYPE.BALANCE_GEM ||
        costItemType === GameConst.ITEM_TYPE.FREE_GEM ||
        costItemType === GameConst.ITEM_TYPE.PAID_GEM
      ) {
        continue;
      }

      let data = await withTimeout(callCb(eventGachaService.getData, eventGachaService, eventId), 15000, '读取活动箱子数据');
      if (!data || !data.eventBoxGachaSession) continue;

      let evDraws = 0;
      let evResets = 0;

      for (let loop = 0; loop < 120; loop++) {
        if (typeof options.shouldStop === 'function' && options.shouldStop()) break;
        const sessionObj = data.eventBoxGachaSession || {};
        const lineups = Array.isArray(data.currentBoxLineups) ? data.currentBoxLineups : [];
        const currentBoxNo = Number(sessionObj.currentBoxNo || sessionObj.boxNo || 1);
        const boxRemain = lineups.reduce((sum, l) => sum + Number(l.remainCount ?? l.stock ?? 0), 0);
        const resetTargets = lineups.filter((l) => Boolean(l.isResetTarget || l.isMain || l.isPickup));
        const targetsCleared = resetTargets.length > 0 && resetTargets.every((l) => Number(l.remainCount ?? l.stock ?? 0) <= 0);
        // Conservative by default: only reset once the entire box is emptied unless caller explicitly opts in to early reset
        const allowEarlyReset = Boolean(options.eventBoxResetOnTarget);
        const canReset = boxRemain <= 0 || (allowEarlyReset && Boolean(sessionObj.isCanReset || targetsCleared));

        if (canReset && currentBoxNo > 0) {
          try {
            const resetRes = await withTimeout(
              callCb(eventGachaService.resetBox, eventGachaService, eventId, currentBoxNo),
              15000,
              `重置第 ${currentBoxNo} 箱`
            );
            if (resetRes && resetRes.eventBoxGachaSession) {
              data = resetRes;
              evResets++;
              grandTotalResets++;
              await sleepJitter(220, options.humanizedDelay !== false, 650, 1450);
              continue;
            }
          } catch {
            // If box cannot be reset (e.g. final non-loop box or target not selected), fall through to draw remaining if any
          }
        }

        const ownedCoins = Number(ItemUtils.getItemCountByTypeAndId(costItemType, costItemId) || 0);
        const affordable = Math.floor(ownedCoins / costPerOnce);
        if (affordable <= 0 || boxRemain <= 0) break;

        const playCount = Math.min(affordable, boxRemain, 100);
        const costCount = playCount * costPerOnce;
        const playRes = await withTimeout(
          callCb(eventGachaService.play, eventGachaService, eventId, playCount, costCount, false),
          20000,
          `抽取活动箱子 ×${playCount}`
        );
        if (!playRes || !playRes.eventBoxGachaSession) break;
        data = playRes;
        evDraws += playCount;
        grandTotalDraws += playCount;
        await sleepJitter(240, options.humanizedDelay !== false, 650, 1500);
      }

      if (evDraws > 0 || evResets > 0) {
        summaryParts.push(`${eventName}：抽 ${evDraws} 次${evResets > 0 ? ` / 重置 ${evResets} 箱` : ''}`);
      }
    }

    refreshGlobalHeader();
    if (grandTotalDraws === 0 && grandTotalResets === 0) {
      return { status: 'skipped', summary: '活动箱子币不足，暂无可抽取次数' };
    }
    return {
      status: 'done',
      summary: `活动箱子共抽 ${grandTotalDraws} 次${grandTotalResets > 0 ? `，自动重置 ${grandTotalResets} 箱` : ''}`,
      details: summaryParts.join('；'),
    };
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
        await withTimeout(callCb(svc.getMasterData, svc), 15000, '拉取公会武斗会主数据').catch(() => {});
      }
      return svc;
    }
    const svc = Singleton[SingletonConst.SERVICE_SOLO_SCORE_ATTACK];
    if (svc && (!dao.ScoreAttackStageMasters || dao.ScoreAttackStageMasters.length === 0)) {
      await withTimeout(callCb(svc.getMasterData, svc), 15000, '拉取个人武斗会主数据').catch(() => {});
    }
    return svc;
  }

  async function getScoreAttackOverview() {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页，无法读取武斗会数据');
    const { Singleton, SingletonConst, GameConst, dao } = core;
    const EventMasterUtils = req('EventMasterUtils');
    const SoloUtils = req('SoloScoreAttackMasterUtils');
    const GuildUtils = req('GuildScoreAttackMasterUtils');
    const EventQuestUtils = req('EventQuestUtils');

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
        if (fm && typeof fm.getMaxSinScoreAttackCount === 'function') {
          maxDailyCount = Number(fm.getMaxSinScoreAttackCount() || 0);
        }
      } catch {}
      const remainDailyCount = maxDailyCount > 0 ? Math.max(0, maxDailyCount - todayUsedTotal) : 0;

      // Solo Score Attack Orders
      let orders = [];
      if (isSoloV2 && svc && typeof svc.getOrder === 'function') {
        try {
          const orderRes = await withTimeout(callCb(svc.getOrder, svc), 12000, '读取武斗会词条');
          const selectedSet = new Set((orderRes && orderRes.orderUniqueIds) || []);
          const allOrderGroups = (dao && dao.ScoreAttackOrderGroupMasters) || [];
          orders = allOrderGroups.slice(0, 40).map((og) => {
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
        } catch {}
      }

      results.push({
        eventId,
        eventType,
        isGuild,
        isSoloV2,
        typeLabel: isGuild ? '公会武斗会' : isSoloV2 ? '个人武斗会' : '积分战',
        name: (ev.getName && ev.getName()) || `武斗会 #${eventId}`,
        maxDailyCount,
        todayUsedTotal,
        remainDailyCount,
        stages: stages.filter((s) => s.inSession),
        orders,
      });
    }

    return { events: results };
  }

  async function toggleScoreAttackOrder(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const svc = core.Singleton[core.SingletonConst.SERVICE_SOLO_SCORE_ATTACK];
    if (!svc || typeof svc.updateOrder !== 'function') {
      throw new Error('个人武斗会词条服务不可用');
    }
    const eventId = Number(options.eventId || 0);
    const items = Array.isArray(options.items)
      ? options.items
      : [{ orderUniqueId: Number(options.orderUniqueId || 0), isSelected: Boolean(options.isSelected) }];

    let updated = 0;
    for (const it of items) {
      if (!it.orderUniqueId) continue;
      await withTimeout(
        callCb(svc.updateOrder, svc, eventId, Number(it.orderUniqueId), Boolean(it.isSelected)),
        12000,
        '更新武斗会词条'
      );
      updated++;
    }
    return { status: 'done', summary: `已更新 ${updated} 项武斗会加分词条` };
  }

  async function skipScoreAttackStage(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, basic } = core;
    const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
    if (!eqService || typeof eqService.skipBattle !== 'function') {
      throw new Error('武斗会扫荡服务不可用');
    }

    const overview = await getScoreAttackOverview();
    const ev = options.eventId
      ? overview.events.find((e) => e.eventId === Number(options.eventId))
      : overview.events[0];
    if (!ev) throw new Error('当前没有开放中的武斗会活动');

    const stage = options.stageId
      ? ev.stages.find((s) => s.stageId === Number(options.stageId))
      : ev.stages.find((s) => s.canSkip) || ev.stages[0];
    if (!stage) throw new Error('当前武斗会没有可挑战的关卡');
    if (!stage.canSkip) {
      throw new Error(`「${stage.name}」尚未打出最高分记录，请先手动或自动实打通关 1 次再扫荡`);
    }
    if (ev.maxDailyCount > 0 && ev.remainDailyCount <= 0) {
      return { status: 'skipped', summary: `「${ev.name}」今日挑战次数已全部用完（绝不耗石购买次数）` };
    }

    const skipCount = ev.maxDailyCount > 0
      ? Math.min(ev.remainDailyCount, Math.max(1, Number(options.skipCount) || ev.remainDailyCount))
      : Math.max(1, Math.min(10, Number(options.skipCount) || 1));

    const deckId = Number(options.deckId || 0) || basic.getMainDeckId();
    await withTimeout(
      callCb(eqService.skipBattle, eqService, stage.stageId, deckId, skipCount),
      20000,
      `武斗会扫荡「${stage.name}」`
    );
    refreshGlobalHeader();
    return {
      status: 'done',
      summary: `已为「${ev.name} · ${stage.name}」完成 ${skipCount} 次保底扫荡`,
    };
  }

  async function scoreAttackNextStep(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, SceneConst, GameConst, basic } = core;
    const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
    const ButtonUtils = req('ButtonUtils');
    const LoadingUtils = req('LoadingUtils');
    if (!eqService) throw new Error('活动战斗服务未就绪');

    const overview = await getScoreAttackOverview();
    const ev = options.eventId
      ? overview.events.find((e) => e.eventId === Number(options.eventId))
      : overview.events[0];
    if (!ev) {
      return { action: 'done', summary: '当前没有开放中的武斗会活动' };
    }
    if (ev.maxDailyCount > 0 && ev.remainDailyCount <= 0) {
      return { action: 'done', summary: `「${ev.name}」今日次数已全部清完（绝不碎石买次数）` };
    }
    const stage = options.stageId
      ? ev.stages.find((s) => s.stageId === Number(options.stageId))
      : ev.stages[0];
    if (!stage) {
      return { action: 'done', summary: `「${ev.name}」当前期次暂无可出击关卡` };
    }

    const deckStrategy = options.deckStrategy || 'counter';
    const fixedDeckId = Number(options.deckId || 0);
    const fakeStageModel = {
      getMaxEnemyAttribute: () => stage.attrCode || 0,
      getLastPlayDeckId: () => fixedDeckId || basic.getMainDeckId(),
    };
    const deckChoice = pickDeckForBattle(core, fakeStageModel, deckStrategy, fixedDeckId, false);

    const battleStage = await withTimeout(
      callCb(eqService.startBattle, eqService, stage.stageId, deckChoice.deckId, '', '', 0),
      20000,
      `进入武斗会「${stage.name}」`
    );
    if (!battleStage) {
      throw new Error('启动武斗会战斗失败，服务器未返回关卡数据');
    }

    if (ButtonUtils && ButtonUtils.enableAllButtons) ButtonUtils.enableAllButtons();
    if (LoadingUtils && LoadingUtils.forceActiveLoading) LoadingUtils.forceActiveLoading(GameConst.LOADING_TYPE.SIMPLE, false);

    core.sceneMgr.transition(
      SceneConst.ROOT_NAME.BATTLE,
      SceneConst.WINDOW_NO.TOP,
      false,
      getFullAutoBattleParams({
        stageModel: battleStage,
        deckId: deckChoice.deckId,
        eventId: ev.eventId,
      }),
      undefined,
      true
    );

    return {
      action: 'battle_started',
      eventId: ev.eventId,
      stageId: stage.stageId,
      stageName: `${ev.typeLabel} · ${stage.name}`,
      deckNote: deckChoice.note,
    };
  }

  // ==================== 13. SAFE EQUIPMENT CLEANUP (BATCH SELL LOW-RARITY FODDER) ====================
  async function runSafeEquipmentSale(options = {}) {
    const core = getCore();
    if (!core.ready || !core.basic) throw new Error('游戏尚未进入主页');
    const { Singleton, SingletonConst, GameConst, dao } = core;
    const eqService = Singleton[SingletonConst.SERVICE_EQUIPMENT];
    const EquipmentUtils = req('EquipmentUtils');
    const DeckUtils = req('DeckUtils');
    if (!eqService || !EquipmentUtils) {
      return { status: 'skipped', summary: '武器仓库服务未就绪' };
    }

    // HARD SAFETY CAP: NEVER sell SSR (4) or above! Max allowed is SR (3), default R (2).
    const maxRarity = Math.min(3, Math.max(1, Number(options.equipSaleMaxRarity || 2)));

    // Build set of all equipmentCds currently equipped in ANY deck (Fail-Closed: never sell if deck scan fails)
    const equippedCds = new Set();
    try {
      const decks = (DeckUtils && DeckUtils.getDecks ? DeckUtils.getDecks() : (dao && dao.UserDecks) || null);
      if (!Array.isArray(decks) || decks.length === 0) {
        throw new Error('编队列表为空');
      }
      for (const d of decks) {
        if (!d || typeof d.getAllEquipments !== 'function') continue;
        for (const eq of d.getAllEquipments() || []) {
          const cd = eq && eq.userData && eq.userData.getEquipmentCd ? eq.userData.getEquipmentCd() : '';
          if (cd) equippedCds.add(cd);
        }
      }
    } catch (err) {
      throw new Error(`安全中止：无法核验已装备武器清单（${err && err.message ? err.message : err}），已禁止出售`);
    }

    const allEquips = (EquipmentUtils.getEquipments ? EquipmentUtils.getEquipments() : []) || [];
    const candidates = [];

    for (const eq of allEquips) {
      if (!eq || !eq.userData || !eq.mainMaster) continue;
      const ud = eq.userData;
      const mm = eq.mainMaster;
      const cd = ud.getEquipmentCd ? ud.getEquipmentCd() : '';
      if (!cd || equippedCds.has(cd)) continue;

      const rarity = mm.getRarity ? Number(mm.getRarity() || 0) : 99;
      if (rarity <= 0 || rarity > maxRarity || rarity >= GameConst.RARITY.SSR) continue;

      // Skip awake/exclusive weapons
      const eqType = mm.getEquipmentType ? Number(mm.getEquipmentType() || 1) : 1;
      if (GameConst.EQUIPMENT_TYPE && eqType === GameConst.EQUIPMENT_TYPE.AWAKE) continue;

      // Skip protected, favorited, leveled, limit-broken, or evolved weapons
      const isProtect = Boolean(ud.getIsProtect ? ud.getIsProtect() : ud._data && ud._data.isProtect);
      const isFav = Boolean(ud.getIsFavorite ? ud.getIsFavorite() : ud._data && ud._data.isFavorite);
      const lv = Number(ud.getLevel ? ud.getLevel() : 1);
      const ex = Number(ud.getExceedLimit ? ud.getExceedLimit() : 0);
      const evo = Number(ud.getEvolutionCount ? ud.getEvolutionCount() : 0);
      if (isProtect || isFav || lv > 1 || ex > 0 || evo > 0) continue;

      candidates.push(cd);
    }

    if (candidates.length === 0) {
      const rLabel = maxRarity >= 3 ? 'N/R/SR' : maxRarity === 2 ? 'N/R' : 'N';
      return { status: 'skipped', summary: `仓库中没有可安全出售的未锁定 ${rLabel} 狗粮武器` };
    }

    let soldCount = 0;
    const batchSize = 50;
    for (let i = 0; i < candidates.length; i += batchSize) {
      if (typeof options.shouldStop === 'function' && options.shouldStop()) break;
      const chunk = candidates.slice(i, i + batchSize);
      await withTimeout(callCb(eqService.sale, eqService, chunk), 20000, `批量出售狗粮武器 (${chunk.length}件)`);
      soldCount += chunk.length;
      if (i + batchSize < candidates.length) {
        await sleepJitter(300, options.humanizedDelay !== false, 650, 1400);
      }
    }

    refreshGlobalHeader();
    const rLabel = maxRarity >= 3 ? 'N/R/SR' : maxRarity === 2 ? 'N/R' : 'N';
    return {
      status: 'done',
      summary: `已安全出售 ${soldCount} 件未锁定/未强化的 ${rLabel} 狗粮武器（已自动保护 SSR、已装备与已突破武器）`,
    };
  }

  /**
   * Task: Daily Quiz Auto-Answer (100% Correct) & Reward Claim (`runDailyQuiz`)
   */
  async function runDailyQuiz() {
    await ensureInGame();
    closeSafePopups(true);
    const core = getCore();
    const { Singleton, SingletonConst, dao } = core;
    const quizService = Singleton[SingletonConst.SERVICE_QUIZ];
    const QuizMasterUtils = req('QuizMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');

    if (!quizService || !QuizMasterUtils || !DateTimeUtils) {
      return { status: 'skipped', summary: '每日答题服务模块未就绪' };
    }

    if (!dao.QuizMainMasters || dao.QuizMainMasters.length === 0 || !dao.QuizDetailMasters) {
      try {
        await withTimeout(callCb(quizService.getMasterData, quizService), 12000, '同步每日答题题库');
      } catch {}
    }

    const mainMaster = QuizMasterUtils.getMainMaster && QuizMasterUtils.getMainMaster();
    if (!mainMaster) {
      return { status: 'skipped', summary: '当前暂无开放中的每日答题活动' };
    }

    const userQuiz = dao.UserQuizzes;
    if (!userQuiz) {
      return { status: 'skipped', summary: '尚未同步每日答题进度' };
    }

    const todayStr = DateTimeUtils.getCurrentDate().substring(0, 8);
    const receiveDate = userQuiz.getReceiveDate ? String(userQuiz.getReceiveDate() || '') : '';
    if (receiveDate && receiveDate.substring(0, 8) >= todayStr) {
      return { status: 'skipped', summary: '今日每日答题已完成并领奖' };
    }

    const sceneUpdateDate = userQuiz.getSceneUpdateDate ? String(userQuiz.getSceneUpdateDate() || '') : '';
    const sceneId = userQuiz.getSceneId ? Number(userQuiz.getSceneId()) : 101;
    const isTodaySession = Boolean(sceneUpdateDate && sceneUpdateDate.substring(0, 8) >= todayStr);

    let quizInfo = null;
    if (!isTodaySession || Number(userQuiz.getIsDecided()) === 0) {
      quizInfo = QuizMasterUtils.getNewQuiz([]);
      if (!quizInfo) {
        return { status: 'skipped', summary: '题库中暂无可用题目' };
      }
      await withTimeout(
        callCb(quizService.postDecisionQuiz, quizService, quizInfo.getQuizQuestionId()),
        12000,
        '抽取今日每日答题'
      );
      await withTimeout(callCb(quizService.postUpdateScene, quizService, 102), 10000, '进入答题状态');
      await sleep(220);
    } else {
      quizInfo = QuizMasterUtils.getDetailMastersWithQuizQuestionIdy(userQuiz.getLastPlayQuestionId());
      if (!quizInfo) {
        quizInfo = QuizMasterUtils.getNewQuiz([]);
        if (!quizInfo) {
          return { status: 'skipped', summary: '无法定位今日题目信息' };
        }
        await withTimeout(
          callCb(quizService.postDecisionQuiz, quizService, quizInfo.getQuizQuestionId()),
          12000,
          '重新抽取今日答题'
        );
      }
    }

    const alreadyAnsweredToday = isTodaySession && (sceneId === 201 || sceneId === 202 || sceneId === 301 || sceneId === 302);
    if (!alreadyAnsweredToday) {
      const answerNo = Number(quizInfo.getAnswerNo()) || 1;
      await withTimeout(callCb(quizService.postUpdateScene, quizService, 201), 10000, '提交答题进度');
      await withTimeout(
        callCb(quizService.postChoiceAnswer, quizService, quizInfo.getQuizQuestionId(), answerNo, true),
        12000,
        '提交每日答题正确答案'
      );
      await sleep(220);
    }

    await withTimeout(
      callCb(quizService.postReceive, quizService, mainMaster.getQuizId()),
      12000,
      '领取每日答题奖励'
    );
    await withTimeout(callCb(quizService.postUpdateScene, quizService, 401), 10000, '完成今日答题').catch(() => {});
    refreshGlobalHeader();

    return {
      status: 'done',
      summary: '已完成今日每日答题（自动选择正确答案）并领取奖励',
    };
  }

  /**
   * Task: VIP Daily & Monthly Free Reward Claim (`runVipReward`)
   */
  async function runVipReward() {
    await ensureInGame();
    closeSafePopups(true);
    const core = getCore();
    const { Singleton, SingletonConst, dao, UserUtils } = core;
    const vipService = Singleton[SingletonConst.SERVICE_VIP];
    const VIPMasterUtils = req('VIPMasterUtils');

    if (!vipService || !VIPMasterUtils || !UserUtils) {
      return { status: 'skipped', summary: 'VIP 服务模块未就绪' };
    }

    if (!dao.VipGroupMasters || dao.VipGroupMasters.length === 0) {
      try {
        await withTimeout(callCb(vipService.getMasterData, vipService), 12000, '同步 VIP 主数据');
      } catch {}
    }

    try {
      await withTimeout(callCb(vipService.getVIPInfo, vipService), 12000, '同步 VIP 领奖状态');
    } catch {}

    if (typeof VIPMasterUtils.isOpen === 'function' && !VIPMasterUtils.isOpen()) {
      return { status: 'skipped', summary: '当前 VIP 系统未开放' };
    }

    const userVip = typeof UserUtils.getUserVIPInfo === 'function' ? UserUtils.getUserVIPInfo() : null;
    if (!userVip) {
      return { status: 'skipped', summary: '尚未获取到 VIP 状态数据' };
    }

    const claimedParts = [];

    if (typeof userVip.isAvailable === 'function' && userVip.isAvailable()) {
      await withTimeout(callCb(vipService.receive, vipService), 12000, '领取 VIP 每日奖励');
      claimedParts.push('VIP 每日奖励');
      await sleep(260);
    }

    try {
      const monthlyId =
        typeof VIPMasterUtils.getUserMonthlyVIPId === 'function' ? VIPMasterUtils.getUserMonthlyVIPId() : null;
      if (monthlyId && typeof VIPMasterUtils.getMonthlyNotReceivedReward === 'function') {
        const notReceived = VIPMasterUtils.getMonthlyNotReceivedReward(
          monthlyId,
          userVip.getMonthlyReceivedRewardIdList(monthlyId),
          userVip.getMyMonthlyEarnedPaidGem(monthlyId)
        );
        if (Array.isArray(notReceived) && notReceived.length > 0) {
          await withTimeout(callCb(vipService.monthlyReceive, vipService), 12000, '领取月度 VIP 奖励');
          claimedParts.push('月度 VIP 奖励');
          await sleep(240);
        }
      }
    } catch {}

    if (claimedParts.length === 0) {
      return { status: 'skipped', summary: '今日 VIP 每日及月度奖励已全部领取' };
    }

    refreshGlobalHeader();
    return {
      status: 'done',
      summary: `已领取：${claimedParts.join('、')}`,
    };
  }

  /**
   * Task: Event Daily Limited Quests Safe Skip (`runEventDailyQuests`)
   */
  async function runEventDailyQuests(options = {}) {
    await ensureInGame();
    closeSafePopups(true);
    const core = getCore();
    const { Singleton, SingletonConst, UserUtils } = core;
    const eqService = Singleton[SingletonConst.SERVICE_EVENT_QUEST];
    const EventQuestUtils = req('EventQuestUtils');
    const EventQuestMasterUtils = req('EventQuestMasterUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const DeckUtils = req('DeckUtils');

    if (!eqService || !EventQuestUtils || !EventQuestMasterUtils || !DateTimeUtils) {
      return { status: 'skipped', summary: '活动关卡服务模块未就绪' };
    }

    const eventQuestModel = await withTimeout(callCb(eqService.getQuestData, eqService), 15000, '同步活动关卡数据');
    Singleton[SingletonConst.EVENT_QUEST_DATA] = { eventQuestModel };
    await withTimeout(callCb(eqService.getUserData, eqService), 15000, '同步活动关卡次数记录');

    const basic = UserUtils.getUserBasicData();
    let deckId = Number(options.deckId) || basic.getDailyBulkSkipDeckId() || basic.getMainDeckId();
    if (DeckUtils && !DeckUtils.getDeck(deckId)) {
      deckId = basic.getMainDeckId();
    }

    const onlyZeroAp = Boolean(options.onlyZeroAp);
    const allowSkipTickets = Boolean(options.allowSkipTickets);
    const apReserve = Math.max(0, Number(options.apReserve) || 0);
    const nowDate = DateTimeUtils.getCurrentDate();

    const userEventQuests = EventQuestUtils.getUserQuests() || [];
    const clearedMap = new Map();
    for (const uq of userEventQuests) {
      if (uq && typeof uq.getStageId === 'function' && uq.getClearCount && uq.getClearCount() > 0) {
        clearedMap.set(uq.getStageId(), uq);
      }
    }

    const allStages = Array.isArray(eventQuestModel && eventQuestModel.stages)
      ? eventQuestModel.stages
      : Array.from(clearedMap.keys())
          .map((sid) => EventQuestMasterUtils.getStageMaster && EventQuestMasterUtils.getStageMaster(sid))
          .filter(Boolean);

    let totalSkips = 0;
    const doneLabels = [];
    let currentAp = basic.getCurrentStamina();

    for (const st of allStages) {
      if (!st || typeof st.getStageId !== 'function') continue;
      const stageId = st.getStageId();
      const maxBattle = typeof st.getMaxBattleCount === 'function' ? Number(st.getMaxBattleCount() || 0) : 0;
      if (maxBattle <= 0) continue; // Only daily limited-count event stages
      if (!clearedMap.has(stageId)) continue; // Only already-cleared stages

      try {
        if (st.getFromDate && st.getToDate && !DateTimeUtils.isDateInRange(nowDate, st.getFromDate(), st.getToDate())) {
          continue;
        }
        if (
          st.getReleaseStartDate &&
          st.getReleaseEndDate &&
          st.getReleaseStartDate() &&
          st.getReleaseEndDate() &&
          !DateTimeUtils.isDateInRange(nowDate, st.getReleaseStartDate(), st.getReleaseEndDate())
        ) {
          continue;
        }
      } catch {}

      const remain = Number(EventQuestUtils.getStageRemainCount(stageId) || 0);
      if (remain <= 0) continue;

      let runCount = remain;
      const maxSkip = typeof st.getMaxSkipCount === 'function' ? Number(st.getMaxSkipCount() || 0) : 0;
      if (maxSkip > 0) {
        const skipRemain = Number(EventQuestUtils.getSkipRemainCount(stageId) || 0);
        if (skipRemain <= 0) continue;
        runCount = Math.min(runCount, skipRemain);
      }

      const apCost = typeof st.getStamina === 'function' ? Number(st.getStamina() || 0) : 0;
      if (onlyZeroAp && apCost > 0) continue;
      if (apCost > 0) {
        const usableAp = Math.max(0, currentAp - apReserve);
        const maxByAp = Math.floor(usableAp / apCost);
        if (maxByAp <= 0) continue;
        runCount = Math.min(runCount, maxByAp);
      }

      let stageDetail = null;
      try {
        stageDetail = await withTimeout(callCb(eqService.getStageData, eqService, stageId), 12000, `读取活动关 #${stageId}`);
      } catch {
        continue;
      }
      const ticketCost =
        stageDetail && typeof stageDetail.getSkipTicketCount === 'function'
          ? Number(stageDetail.getSkipTicketCount() || 0)
          : 0;
      if (ticketCost > 0 && !allowSkipTickets) continue;

      await withTimeout(
        callCb(eqService.skipBattle, eqService, stageId, deckId, runCount),
        15000,
        `扫荡活动限次关「${st.getName ? st.getName() : stageId}」`
      );
      totalSkips += runCount;
      currentAp = Math.max(0, currentAp - apCost * runCount);
      doneLabels.push(`${st.getName ? st.getName() : `关卡#${stageId}`}×${runCount}`);
      await sleep(280);
    }

    if (totalSkips === 0) {
      return { status: 'skipped', summary: '今日无可扫荡的活动每日限次关（或已达上限/AP预留）' };
    }

    refreshGlobalHeader();
    return {
      status: 'done',
      summary: `已扫荡活动每日限次关共 ${totalSkips} 次（${doneLabels.join('、')}）`,
    };
  }

  // ==================== 14. ENCYCLOPEDIA & ACCOUNT ARCHIVE (READ-ONLY, PRIVACY-SAFE) ====================
  const RARITY_LABELS = { 1: 'N', 2: 'R', 3: 'SR', 4: 'SSR', 5: 'UR' };
  const STATUS_TYPE_LABELS = { 1: '物理', 2: '魔法', 3: '辅助', 4: '回复' };
  const WEAPON_TYPE_LABELS = {
    1: '剑',
    2: '斧锤',
    3: '短剑',
    4: '特殊剑',
    5: '枪',
    6: '法杖',
    7: '弓',
    8: '枪械',
    9: '魔具',
  };

  function safeCall(obj, fnName, fallback) {
    try {
      if (obj && typeof obj[fnName] === 'function') {
        const v = obj[fnName]();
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

    const awakeEqOwnerMap = new Map();
    for (const cm of dao.CharacterMainMasters || []) {
      if (!cm || !inRelease(cm)) continue;
      const id = safeCall(cm, 'getCharacterId', 0);
      if (!id) continue;
      const rarity = Number(safeCall(cm, 'getRarity', 0));
      const attrCode = Number(safeCall(cm, 'getAttribute', 0));
      const weaponType = Number(safeCall(cm, 'getWeaponType1', 0));
      const weaponType2 = Number(safeCall(cm, 'getWeaponType2', 0));
      const statusType = Number(safeCall(cm, 'getStatusType', 0));
      const awakeEqId = Number(safeCall(cm, 'getAwakeEquipmentId', 0));
      const awakeType = Number(safeCall(cm, 'getAwakeType', 0));
      const releaseDate = String(safeCall(cm, 'getReleaseStartDate', '') || '').slice(0, 10);
      const name = safeCall(cm, 'getName', `魂友 #${id}`);
      if (awakeEqId) awakeEqOwnerMap.set(awakeEqId, { id, name });
      const ownedInfo = ownedCharMap.get(id) || null;
      const owned = Boolean(ownedInfo);
      if (charByRarity[rarity]) {
        charByRarity[rarity].total++;
        if (owned) charByRarity[rarity].owned++;
      }
      if (owned && charByAttr[attrCode] !== undefined) charByAttr[attrCode]++;
      if (owned && rarity >= 4 && ownedInfo.level < 80) {
        ssrTodoChars.push({ id, name, attr: ATTR_NAMES[attrCode] || '无', level: ownedInfo.level, exceedLimit: ownedInfo.exceedLimit });
      }
      let pTotal = 0, pHp = 0, pAtk = 0, pMatk = 0, pSpd = 0, isAwakened = false;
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
          if (owned && typeof m.isAwakening === 'function') isAwakened = Boolean(m.isAwakening());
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
        weaponLabel: WEAPON_TYPE_LABELS[weaponType] || '',
        weaponLabel2: weaponType2 && weaponType2 !== weaponType ? (WEAPON_TYPE_LABELS[weaponType2] || '') : '',
        statusType,
        statusTypeLabel: STATUS_TYPE_LABELS[statusType] || '',
        hasAwakening: awakeType > 0,
        isAwakened,
        awakeEqId,
        releaseDate,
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
      const weaponType = Number(safeCall(sm, 'getWeaponType', 0));
      const releaseDate = String(safeCall(sm, 'getReleaseStartDate', '') || '').slice(0, 10);
      const name = safeCall(sm, 'getName', `神器 #${id}`);
      const ownedInfo = ownedSummonMap.get(id) || null;
      const owned = Boolean(ownedInfo);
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
        weaponType,
        weaponLabel: WEAPON_TYPE_LABELS[weaponType] || '',
        releaseDate,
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
      const ownedCount = ownedEquipCountMap.get(id) || 0;
      const ownerInfo = awakeEqOwnerMap.get(id) || null;
      equipments.push({
        id,
        name: safeCall(em, 'getName', `武器 #${id}`),
        rarity,
        rarityLabel: RARITY_LABELS[rarity] || `R${rarity}`,
        attrCode,
        attr: ATTR_NAMES[attrCode] || '无',
        weaponType,
        weaponLabel: WEAPON_TYPE_LABELS[weaponType] || '',
        isAwake: (GameConst.EQUIPMENT_TYPE && eqType === GameConst.EQUIPMENT_TYPE.AWAKE) || Boolean(ownerInfo),
        ownerCharId: ownerInfo ? ownerInfo.id : 0,
        ownerCharName: ownerInfo ? ownerInfo.name : '',
        owned: ownedCount > 0,
        ownedCount,
        iconPath: resolveOfficialAssetUrl(`${equipIconPrefix}${iconName}`),
      });
    }
    equipments.sort((a, b) => Number(b.owned) - Number(a.owned) || b.rarity - a.rarity || b.ownedCount - a.ownedCount || b.id - a.id);

    const ringEffects = [];
    const ringBookStats = { total: 0, byGroup: { 1: 0, 2: 0, 3: 0, 4: 0 } };
    let ownedHighRankAbilities = 0;
    try {
      for (const rm of (RingMasterUtils && RingMasterUtils.getMainMasters ? RingMasterUtils.getMainMasters() : []) || []) {
        const cnt = ItemUtils ? Number(ItemUtils.getItemCountByTypeAndId(rm.getItemType(), rm.getItemId()) || 0) : 0;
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
        const ownedCount = itype && iid && ItemUtils ? Number(ItemUtils.getItemCountByTypeAndId(itype, iid) || 0) : 0;
        if (ownedCount > 0 && rank >= 3) ownedHighRankAbilities += ownedCount;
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
      ringEffects.sort((a, b) => b.ownedCount - a.ownedCount || b.rank - a.rank || a.id - b.id);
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
      const count = userItemCountMap.get(`${itype}:${id}`) || 0;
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
    items.sort((a, b) => Number(b.count > 0) - Number(a.count > 0) || b.count - a.count || a.id - b.id);

    const freeGem = ItemUtils
      ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.FREE_GEM, GameConst.ITEM_ID.FREE_GEM) || 0)
      : 0;
    const paidGem = ItemUtils
      ? Number(ItemUtils.getItemCountByTypeAndId(GameConst.ITEM_TYPE.PAID_GEM, GameConst.ITEM_ID.PAID_GEM) || 0)
      : 0;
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

    const account = {
      name: p.name || '导师',
      level: p.level || 1,
      ap: p.ap || 0,
      maxAp: p.maxAp || 0,
      bp: p.bp || 0,
      maxBp: p.maxBp || 5,
      gold: p.gold || 0,
      freeGem,
      paidGem,
      totalGem: freeGem + paidGem,
      freeGemSummary,
      skipTickets: p.skipTickets || 0,
      apPotions: p.apPotions || 0,
      bpPotions: p.bpPotions || 0,
      joinedGuild: Boolean(b.joinedGuild),
      unreadStories: Number(b.unreadStories || 0),
      unreadStoryGems: Number(b.unreadStoryGems || 0),
      charOwned: characters.filter((c) => c.owned).length,
      charTotal: characters.length,
      charByRarity,
      charByAttr,
      summonOwned: summons.filter((s) => s.owned).length,
      summonTotal: summons.length,
      summonByRarity,
      summonByAttr,
      equipOwnedCount: totalUserEquips,
      equipMaxCount,
      equipRarityCounts,
      ringBooksTotal: ringBookStats.total,
      ringBooksByGroup: ringBookStats.byGroup,
      ownedHighRankAbilities,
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
            const costMaster = costId && ItemMasterUtils ? ItemMasterUtils.getMainMaster(costId) : null;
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
              costName: safeCall(costMaster, 'getName', ''),
              costCount,
              ownedCost: costType && costId && ItemUtils ? Number(ItemUtils.getItemCountByTypeAndId(costType, costId) || 0) : 0,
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

    // 9. RAID & Active Event RAID Boss Guide (Weakness, Power, Level, Drops)
    const raidBosses = [];
    try {
      const COUNTER_ATTR = { 1: '水', 2: '土', 3: '火', 4: '风', 5: '暗', 6: '光' };
      const DIFF_LABELS = (GameConst && GameConst.RAID_DIFFICULTY_LABEL) || {
        10: 'EASY', 20: 'NORMAL', 30: 'HARD', 40: 'EXTRA', 41: 'EX+', 50: 'HELL', 60: 'ULTRA',
      };
      const enemyStandPrefix = ILLUST_CONST.ENEMY || 'image/enemy/stand/';
      const itemNameMap = new Map();
      for (const im of dao.ItemMainMasters || []) {
        const iid = safeCall(im, 'getItemId', 0);
        if (iid) itemNameMap.set(iid, safeCall(im, 'getName', ''));
      }
      const buildRaidRows = (stages, waves, enemyGroups, userRaids, clearRewards, isEvent) => {
        const waveByStage = new Map();
        for (const w of waves || []) {
          const sid = safeCall(w, 'getStageId', 0);
          if (sid) waveByStage.set(sid, w);
        }
        const egByGroup = new Map();
        for (const eg of enemyGroups || []) {
          const gid = safeCall(eg, 'getEnemyGroupId', 0);
          if (!gid) continue;
          if (!egByGroup.has(gid) || safeCall(eg, 'getIsBoss', false)) egByGroup.set(gid, eg);
        }
        const urByStage = new Map();
        for (const ur of userRaids || []) {
          const sid = safeCall(ur, 'getStageId', 0);
          if (sid) urByStage.set(sid, ur);
        }
        const rwById = new Map();
        for (const rw of clearRewards || []) {
          const rid = safeCall(rw, 'getRewardId', 0);
          const iid = safeCall(rw, 'getItemId', 0);
          const nm = itemNameMap.get(iid);
          if (rid && nm) {
            if (!rwById.has(rid)) rwById.set(rid, []);
            if (!rwById.get(rid).includes(nm)) rwById.get(rid).push(nm);
          }
        }
        for (const st of stages || []) {
          if (DateTimeUtils && now && typeof st.getFromDate === 'function' && typeof st.getToDate === 'function') {
            const fd = st.getFromDate();
            const td = st.getToDate();
            if ((fd || td) && !DateTimeUtils.isDateInRange(now, fd, td)) continue;
          }
          const sid = safeCall(st, 'getStageId', 0);
          const ur = urByStage.get(sid);
          if (!isEvent && (!ur || safeCall(ur, 'getIsUnreleased', false))) continue;
          const w = waveByStage.get(sid);
          const eg = w ? egByGroup.get(safeCall(w, 'getEnemyGroupId', 0)) : null;
          const attrCode = eg ? Number(safeCall(eg, 'getAttribute', 0)) : 0;
          const enemyId = eg ? Number(safeCall(eg, 'getEnemyId', 0)) : 0;
          const diff = Number(safeCall(st, 'getDifficulty', 0));
          const drops = (rwById.get(safeCall(st, 'getFirstClearRewardId', 0)) || []).slice(0, 4);
          raidBosses.push({
            stageId: sid,
            category: isEvent ? '活动 RAID' : '常驻 RAID',
            isEvent,
            name: safeCall(st, 'getName', `RAID #${sid}`),
            difficulty: diff,
            difficultyLabel: DIFF_LABELS[diff] || `D${diff}`,
            recommendPower: Number(safeCall(st, 'getRecommendPower', 0)),
            stamina: Number(safeCall(st, 'getStamina', 0)),
            battlePoint: Number(safeCall(st, 'getBattlePoint', 0)),
            attrCode,
            attr: ATTR_NAMES[attrCode] || '无',
            weakAttr: COUNTER_ATTR[attrCode] || '任意',
            bossLevel: eg ? Number(safeCall(eg, 'getLevel', 0)) : 0,
            cleared: Boolean(ur && Number(safeCall(ur, 'getTotalClearCount', 0)) > 0),
            drops,
            iconPath: enemyId ? resolveOfficialAssetUrl(`${enemyStandPrefix}${enemyId}.png`) : '',
          });
        }
      };
      buildRaidRows(dao.EventRaidStageMasters, dao.EventRaidWaveMasters, dao.EventRaidEnemyGroupMasters, dao.UserEventRaids, dao.EventRaidClearRewardMasters, true);
      buildRaidRows(dao.RaidStageMasters, dao.RaidWaveMasters, dao.RaidEnemyGroupMasters, dao.UserRegularRaids, dao.RaidClearRewardMasters, false);
      raidBosses.sort((a, b) => Number(b.isEvent) - Number(a.isEvent) || b.difficulty - a.difficulty || a.stageId - b.stageId);
    } catch {}

    // 10. Official Daily Quiz Q&A Database
    const quizzes = [];
    try {
      for (const qd of dao.QuizDetailMasters || []) {
        const qText = String(safeCall(qd, 'getQuestionText', '') || '').trim();
        if (!qText) continue;
        const ansNo = Number(safeCall(qd, 'getAnswerNo', 1));
        const choices = [
          safeCall(qd, 'getChoices1', ''),
          safeCall(qd, 'getChoices2', ''),
          safeCall(qd, 'getChoices3', ''),
          safeCall(qd, 'getChoices4', ''),
        ].filter(Boolean);
        quizzes.push({
          id: safeCall(qd, 'getQuizQuestionId', 0),
          question: qText,
          choices,
          answerNo: ansNo,
          answerText: choices[ansNo - 1] || '',
          explain: String(safeCall(qd, 'getQuizExplain', '') || '').trim(),
        });
      }
    } catch {}

    // 11. Awakening Roster & Material Gap Calculator
    const awakeRoster = [];
    try {
      const awakeMasterByType = new Map();
      for (const am of dao.CharacterAwakeningMasters || []) {
        const tp = Number(safeCall(am, 'getAwakeType', 0));
        if (tp) awakeMasterByType.set(tp, am);
      }
      const userGold = Number(p.gold || 0);
      for (const cm of dao.CharacterMainMasters || []) {
        if (!cm || !inRelease(cm)) continue;
        const awakeType = Number(safeCall(cm, 'getAwakeType', 0));
        if (!awakeType) continue;
        const cid = safeCall(cm, 'getCharacterId', 0);
        const ownedInfo = ownedCharMap.get(cid);
        const owned = Boolean(ownedInfo);
        const am = awakeMasterByType.get(awakeType);
        let isAwakened = false;
        let treeUnlocked = 0;
        let treeTotal = 0;
        if (owned && CharacterUtils && CharacterUtils.getCharacterByCharacterId) {
          try {
            const cModel = CharacterUtils.getCharacterByCharacterId(cid);
            if (cModel) {
              isAwakened = typeof cModel.isAwakening === 'function' ? Boolean(cModel.isAwakening()) : false;
              if (Array.isArray(cModel.trees)) {
                treeTotal = cModel.trees.length;
                treeUnlocked = cModel.trees.filter((tr) => tr && tr.awakeModel && safeCall(tr.awakeModel, 'getIsEnabled', false)).length;
              }
            }
          } catch {}
        }
        const costGold = am ? Number(safeCall(am, 'getCostGold', 0)) : 0;
        const costPiece = am ? Number(safeCall(am, 'getCostPiece', 0)) : 0;
        const pieceObj = (dao.UserPieces || []).find((up) => safeCall(up, 'getPieceId', 0) === cid);
        const ownedPiece = pieceObj ? Number(safeCall(pieceObj, 'getCount', 0)) : 0;
        const mats = [];
        let matsEnough = userGold >= costGold && ownedPiece >= costPiece;
        if (am) {
          for (const idx of [1, 2]) {
            const itype = Number(safeCall(am, `getCostItemType${idx}`, 0));
            const iid = Number(safeCall(am, `getCostItemId${idx}`, 0));
            const need = Number(safeCall(am, `getCostItemCount${idx}`, 0));
            if (itype && iid && need > 0) {
              const own = ItemUtils ? Number(ItemUtils.getItemCountByTypeAndId(itype, iid) || 0) : 0;
              const im = ItemMasterUtils && ItemMasterUtils.getMainMaster ? ItemMasterUtils.getMainMaster(iid) : null;
              mats.push({ name: safeCall(im, 'getName', `素材 #${iid}`), owned: own, need });
              if (own < need) matsEnough = false;
            }
          }
        }
        const attrCode = Number(safeCall(cm, 'getAttribute', 0));
        awakeRoster.push({
          id: cid,
          name: safeCall(cm, 'getName', `魂友 #${cid}`),
          attrCode,
          attr: ATTR_NAMES[attrCode] || '无',
          rarityLabel: RARITY_LABELS[safeCall(cm, 'getRarity', 0)] || 'SSR',
          iconPath: resolveOfficialAssetUrl(`${charIconPrefix}${cid}.png`),
          owned,
          isAwakened,
          canAwakeNow: owned && !isAwakened && matsEnough && Number((ownedInfo && ownedInfo.exceedLimit) || 0) >= 4,
          exceedLimit: ownedInfo ? ownedInfo.exceedLimit : 0,
          costGold,
          costPiece,
          ownedPiece,
          mats,
          treeUnlocked,
          treeTotal,
        });
      }
      awakeRoster.sort((a, b) => Number(b.canAwakeNow) - Number(a.canAwakeNow) || Number(b.owned) - Number(a.owned) || Number(b.isAwakened) - Number(a.isAwakened) || b.id - a.id);
    } catch {}

    // 12. Top R3/R4 Ring Recommendations for Active Main Deck Units
    const ringRecommendations = [];
    try {
      const DeckUtils = req('DeckUtils');
      const mainDeckId = basic.getMainDeckId ? basic.getMainDeckId() : 0;
      const mainDeck = DeckUtils && mainDeckId ? DeckUtils.getDeck(mainDeckId) : null;
      if (mainDeck && RingMasterUtils && RingUtils) {
        const inspectUnit = (unitTypeKey, uModel) => {
          if (!uModel || !uModel.userData || !uModel.mainMaster) return;
          const numUnitType = resolveRingUnitType(GameConst, unitTypeKey);
          const abItemType = unitTypeKey === 'summon' ? GameConst.ITEM_TYPE.SUMMON_RING_ABILITY : GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY;
          const uid = unitTypeKey === 'summon' ? uModel.userData.getSummonId() : uModel.userData.getCharacterId();
          const ucd = unitTypeKey === 'summon' ? uModel.userData.getSummonCd() : uModel.userData.getCharacterCd();
          const uName = uModel.mainMaster.getName ? uModel.mainMaster.getName() : `#${uid}`;
          const stType = Number(safeCall(uModel.mainMaster, 'getStatusType', 0));
          const initM = RingMasterUtils.getInitMaster(uModel.mainMaster.getRingInitId());
          const slotMax = initM && initM.getSlotMax ? Number(initM.getSlotMax() || 0) : 0;
          const rSlot = uModel.userData.getRingSlot ? uModel.userData.getRingSlot() : null;
          const linkings = RingUtils.getRingLinkingsByUnit(numUnitType, ucd) || [];
          const occupied = new Set(linkings.map((lk) => Number(lk.getSlotNum() || 0)).filter((x) => x > 0));
          const equippedIds = new Set(linkings.filter((lk) => Number(lk.getSlotNum() || 0) > 0).map((lk) => Number(lk.getRingEffectId() || 0)));
          let emptySlot = 0;
          for (let sn = 1; sn <= slotMax; sn++) {
            if (isUnitSlotUnlocked(RingUtils, initM, rSlot, sn) && !occupied.has(sn)) {
              emptySlot = sn;
              break;
            }
          }
          if (!emptySlot) return;
          const bagItems = (ItemUtils && ItemUtils.getItemsByType ? ItemUtils.getItemsByType(abItemType) : []) || [];
          const cands = [];
          for (const it of bagItems) {
            const cnt = Number(safeCall(it.userData, 'getCount', 0));
            if (cnt <= 0) continue;
            const eid = Number(safeCall(it.mainMaster, 'getItemId', 0));
            if (!eid || equippedIds.has(eid)) continue;
            const em = getRingEffectMasterForUnit(core, RingMasterUtils, eid, abItemType);
            const rank = Number(safeCall(em, 'getRingRank', safeCall(em, 'getRank', 1)));
            if (rank < 3) continue;
            const eName = formatRingEffectName(RingUtils, GameConst, em, eid);
            let sc = rank * 100;
            if (stType === 1 && /ATK|物理|CRT|ダメージ|与ダメ/.test(eName) && !/MATK/.test(eName)) sc += 35;
            else if (stType === 2 && /MATK|魔法|CRT|ダメージ|与ダメ/.test(eName)) sc += 35;
            else if (stType === 4 && /MIND|回復|HP|SPD/.test(eName)) sc += 35;
            else if (/ATK|MATK|CRT|HP|SPD|ゲージ/.test(eName)) sc += 15;
            cands.push({ eid, rank, eName, cnt, sc });
          }
          cands.sort((a, b) => b.sc - a.sc || b.rank - a.rank);
          if (cands[0]) {
            ringRecommendations.push({
              unitType: unitTypeKey,
              unitLabel: unitTypeKey === 'summon' ? '神器' : '魂友',
              unitId: uid,
              unitName: uName,
              slotNum: emptySlot,
              ringEffectId: cands[0].eid,
              effectName: cands[0].eName,
              rank: cands[0].rank,
              ownedCount: cands[0].cnt,
            });
          }
        };
        for (const c of mainDeck.getCharacters ? mainDeck.getCharacters() : []) inspectUnit('character', c);
        for (const s of mainDeck.getSummons ? mainDeck.getSummons() : []) inspectUnit('summon', s);
      }
    } catch {}

    // 13. Today's Power-Up Red-dot Checklist
    const upgradeChecklist = {
      breakthroughCount: breakthroughReady.length,
      awakeReadyCount: awakeRoster.filter((x) => x.canAwakeNow).length,
      lowLevelSsrCount: ssrTodoChars.length,
      ringRecCount: ringRecommendations.length,
    };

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
      breakthroughReady,
      raidBosses,
      quizzes,
      awakeRoster,
      ringRecommendations,
      upgradeChecklist,
    };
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
      const loader = Singleton[SingletonConst.ASSET_LOADER] || Singleton.assetLoader;
      if (loader && typeof loader.getHostUrl === 'function') {
        assetHostUrl = String(loader.getHostUrl() || '');
        if (assetHostUrl && !assetHostUrl.endsWith('/')) assetHostUrl += '/';
      }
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
      window.__CS_WIKI_IDX__ = wikiIdx;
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
      const RingUtils = req('RingUtils');
      const RingMasterUtils = req('RingMasterUtils');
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
            maxLevel: Number(safeCall(model, 'getMaxLevel', 0)),
            hp: Number(safeCall(model, 'getHp', 0)),
            atk: Number(safeCall(model, 'getAtkPhysics', 0)),
            matk: Number(safeCall(model, 'getAtkMagic', 0)),
            def: Number(safeCall(model, 'getDefPhysics', 0)),
            mdef: Number(safeCall(model, 'getDefMagic', 0)),
            spd: Number(safeCall(model, 'getSpd', 0)),
            mind: Number(safeCall(model, 'getMind', 0)),
            crit: Number(safeCall(model, 'getCritical', 0)),
            total: Number(safeCall(model, 'getTotalStatus', 0)),
          }
        : null;

      const resistances = model
        ? {
            phys: Number(safeCall(model, 'getResistancePhysics', 0)),
            magic: Number(safeCall(model, 'getResistanceMagic', 0)),
            fire: Number(safeCall(model, 'getResistanceFire', 0)),
            water: Number(safeCall(model, 'getResistanceWater', 0)),
            wind: Number(safeCall(model, 'getResistanceWind', 0)),
            thunder: Number(safeCall(model, 'getResistanceThunder', 0)),
            light: Number(safeCall(model, 'getResistanceLight', 0)),
            dark: Number(safeCall(model, 'getResistanceDark', 0)),
          }
        : null;

      const skills = [];
      const pushUniqueSkill = (kindLabel, obj, metaTag = '') => {
        if (!obj || !obj.name) return;
        if (!skills.some((s) => s.name === obj.name && s.description === obj.description)) {
          skills.push({ kind: kindLabel, metaTag, ...obj });
        }
      };

      // 1) Normal Attack via model.abilityModel or getNormalAbilityId
      try {
        const am = model && model.abilityModel;
        if (am && am.mainMaster) {
          const hitCnt = Number(safeCall(am.mainMaster, 'getHitCount', 0));
          const dmgLim = Number(safeCall(am.mainMaster, 'getDamageLimit', 0));
          const mTags = [hitCnt > 1 ? `${hitCnt}连击` : '', dmgLim > 0 ? `上限 ${dmgLim.toLocaleString()}` : ''].filter(Boolean).join(' · ');
          const desc = formatSkillDesc(safeCall(am, 'getDescription', '') || safeCall(am.effectMaster, 'getDescription', ''), am.effectMaster, attackRange);
          pushUniqueSkill('普通攻击', { name: safeCall(am.mainMaster, 'getName', '普通攻击'), description: desc }, mTags);
        } else {
          pushUniqueSkill('普通攻击', getAbilityText(safeCall(mm, 'getNormalAbilityId', 0), attackRange));
        }
      } catch {
        pushUniqueSkill('普通攻击', getAbilityText(safeCall(mm, 'getNormalAbilityId', 0), attackRange));
      }

      // 2) Active Skills & Brave Skill via native model.skillModels (accurate formatted text + CT + damage limit!)
      let loadedModelSkills = 0;
      try {
        const sModels = (model && model.skillModels) || [];
        for (let idx = 0; idx < sModels.length; idx++) {
          const sm = sModels[idx];
          if (!sm || !sm.mainMaster) continue;
          const skName = safeCall(sm, 'getName', '') || safeCall(sm.mainMaster, 'getName', '');
          const skDesc = formatSkillDesc(
            safeCall(sm, 'getDescription', '') || (sm.effectMaster && safeCall(sm.effectMaster, 'getDescription', '')),
            sm.effectMaster,
            attackRange
          );
          const skType = Number(safeCall(sm.mainMaster, 'getSkillType', 0));
          const hitCnt = Number(safeCall(sm.mainMaster, 'getHitCount', 0));
          const dmgLim = Number(safeCall(sm.mainMaster, 'getDamageLimit', 0));
          const isBrave = skType === 2 || idx === sModels.length - 1 && sModels.length >= 3 && /奥義|ブレイブ/.test(skName);
          const kindLabel = isBrave ? '必杀 / 奥义' : `主动技 ${idx + 1}`;
          const mTags = [hitCnt > 1 ? `${hitCnt}连击` : '', dmgLim > 0 ? `上限 ${dmgLim.toLocaleString()}` : ''].filter(Boolean).join(' · ');
          if (skName) {
            pushUniqueSkill(kindLabel, { name: skName, description: skDesc }, mTags);
            loadedModelSkills++;
          }
        }
      } catch {}

      // Fallback via CharacterSkillGroupMasters (getSkillGroupId1..4) if model.skillModels wasn't available
      if (loadedModelSkills === 0) {
        const sgIds = [
          safeCall(mm, 'getSkillGroupId1', 0),
          safeCall(mm, 'getSkillGroupId2', 0),
          safeCall(mm, 'getSkillGroupId3', 0),
          safeCall(mm, 'getSkillGroupId4', 0),
        ].filter(Boolean);
        let skIdx = 0;
        for (const gid of sgIds) {
          const rows = (dao.CharacterSkillGroupMasters || [])
            .filter((x) => safeCall(x, 'getSkillGroupId', 0) === gid)
            .sort((a, b) => Number(safeCall(b, 'getStep', 0)) - Number(safeCall(a, 'getStep', 0)));
          const top = rows[0];
          if (!top) continue;
          skIdx++;
          const charge = Number(safeCall(top, 'getCharge', 0));
          const sk = getSkillText(safeCall(top, 'getSkillId', 0), attackRange);
          if (sk) pushUniqueSkill(`主动技 ${skIdx}`, sk, charge > 0 ? `CT ${charge}` : '');
        }
      }

      // 3) All Passive Skills
      try {
        const pModels = (model && model.passiveModels) || [];
        for (const pm of pModels) {
          const pname = safeCall(pm, 'getName', '') || (pm.mainMaster && safeCall(pm.mainMaster, 'getName', ''));
          const pdesc =
            safeCall(pm, 'getDescription', '') ||
            (pm.effectMaster && (safeCall(pm.effectMaster, 'getDescription', '') || safeCall(pm.effectMaster, 'getText', ''))) ||
            (pm.mainMaster && safeCall(pm.mainMaster, 'getDescription', ''));
          if (pname) {
            pushUniqueSkill('被动', {
              name: pname,
              description: formatSkillDesc(pdesc, pm.effectMaster, attackRange),
            });
          }
        }
      } catch {}

      // 4) Linked Exclusive (Awake) Equipment
      let linkedEquipment = null;
      const awakeEqId = Number(safeCall(mm, 'getAwakeEquipmentId', 0));
      if (awakeEqId && EquipmentMasterUtils) {
        const eqM = EquipmentMasterUtils.getMainMaster ? EquipmentMasterUtils.getMainMaster(awakeEqId) : null;
        if (eqM) {
          const eqIconName = safeCall(eqM, 'getIconName', '') || String(awakeEqId);
          linkedEquipment = {
            id: awakeEqId,
            name: safeCall(eqM, 'getName', `专武 #${awakeEqId}`),
            iconPath: resolveDetailAssetUrl(`${ICON_CONST.EQUIPMENT || 'image/equipment/icon/'}${eqIconName}`),
          };
        }
      }

      // 5) Equipped Ring Abilities (for owned character)
      const equippedRings = [];
      if (ownedModel && RingUtils && RingMasterUtils && core.GameConst) {
        try {
          const cCd = ownedModel.userData.getCharacterCd();
          const uType = core.GameConst.UNIT_TYPE.CHARACTER;
          const linkings = (RingUtils.getRingLinkingsByUnit && RingUtils.getRingLinkingsByUnit(uType, cCd)) || [];
          for (const lk of linkings) {
            const sn = Number(safeCall(lk, 'getSlotNum', 0));
            if (sn <= 0) continue;
            const eid = Number(safeCall(lk, 'getRingEffectId', 0));
            const em = getRingEffectMasterForUnit(core, RingMasterUtils, eid, core.GameConst.ITEM_TYPE.CHARACTER_RING_ABILITY);
            equippedRings.push({
              slotNum: sn,
              rank: Number(safeCall(em, 'getRingRank', safeCall(em, 'getRank', 1))),
              name: formatRingEffectName(RingUtils, core.GameConst, em, eid),
            });
          }
          equippedRings.sort((a, b) => a.slotNum - b.slotNum);
        } catch {}
      }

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
      const releaseDate = String(safeCall(mm, 'getReleaseStartDate', '') || '').slice(0, 10);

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
      const wt1 = Number(safeCall(mm, 'getWeaponType1', 0));
      const wt2 = Number(safeCall(mm, 'getWeaponType2', 0));
      const weaponLabel = [WEAPON_TYPE_LABELS[wt1], wt2 && wt2 !== wt1 ? WEAPON_TYPE_LABELS[wt2] : ''].filter(Boolean).join(' / ');

      const curEx = ownedModel ? Number(safeCall(ownedModel.userData, 'getExceedLimit', 0)) : 0;
      const maxEx = CharacterMasterUtils && CharacterMasterUtils.getMaxExceedLimit ? Number(CharacterMasterUtils.getMaxExceedLimit(numId) || 4) : 4;
      const progressInfo = ownedModel
        ? {
            exceedLimit: curEx,
            maxExceedLimit: maxEx,
            abilityLevel: Number(safeCall(ownedModel.userData, 'getAbilityLevel', 1)),
            maxAbilityLevel: Number(safeCall(ownedModel, 'getMaxAbilityLevel', 0)),
            isAwakening: typeof ownedModel.isAwakening === 'function' ? Boolean(ownedModel.isAwakening()) : false,
            hasAwakening: Number(safeCall(mm, 'getAwakeType', 0)) > 0,
          }
        : { hasAwakening: Number(safeCall(mm, 'getAwakeType', 0)) > 0 };

      // Growth / Exceed Limit Material Gap calculation (fixed: use getExceedLimitPiece!)
      const growthGaps = [];
      try {
        const pieceObj = (dao.UserPieces || []).find((p) => safeCall(p, 'getPieceId', 0) === numId);
        const ownedPieces = pieceObj ? Number(safeCall(pieceObj, 'getCount', 0)) : 0;
        const exType = safeCall(mm, 'getExceedLimitType', 0);
        const nextEx = (dao.CharacterExceedLimitMasters || []).find(
          (e) => safeCall(e, 'getExceedLimitType', 0) === exType && Number(safeCall(e, 'getExceedLimit', 0)) === curEx + 1
        );
        const needPieces = nextEx ? Number(safeCall(nextEx, 'getExceedLimitPiece', 0)) : 0;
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

      // Character Skins & High-Res Stand Illustration
      const standPath = resolveDetailAssetUrl(
        `${ILLUST_CONST.CHARACTER || 'image/character/stand/'}${numId}.png`,
        `${ILLUST_CONST.CHARACTER_PROFILE || 'image/character/profile/'}${numId}.png`
      );
      const skins = [];
      try {
        const formList = (model && model.formMasters) || (dao.CharacterFormMasters || []).filter((f) => safeCall(f, 'getUnitId', 0) === numId);
        const formSkinIds = new Set(formList.map((f) => Number(safeCall(f, 'getSkinId', 0) || (f._data && f._data.skinId) || 0)).filter(Boolean));
        const charIdx = safeCall(mm, 'getIndex', 0);
        for (const sk of dao.SkinMainMasters || []) {
          if (Number(safeCall(sk, 'getUnitType', 0)) !== 1) continue;
          const sid = Number(safeCall(sk, 'getSkinId', 0));
          const sIdx = safeCall(sk, 'getIndex', 0);
          if (formSkinIds.has(sid) || (charIdx && sIdx === charIdx) || Math.floor(sid / 100) === Math.floor(numId / 100)) {
            skins.push({
              skinId: sid,
              name: safeCall(sk, 'getName', `皮肤 #${sid}`),
              releaseDate: String(safeCall(sk, 'getReleaseStartDate', '') || '').slice(0, 10),
              standPath: resolveDetailAssetUrl(`${ILLUST_CONST.CHARACTER || 'image/character/stand/'}${sid}.png`),
            });
          }
        }
      } catch {}

      return {
        kind: 'character',
        id: numId,
        assetHostUrl,
        iconPath: resolveDetailAssetUrl(`${ICON_CONST.CHARACTER || 'image/character/icon/'}${numId}.png`),
        standPath,
        skins,
        name: safeCall(mm, 'getName', `魂友 #${numId}`),
        rarityLabel: RARITY_LABELS[safeCall(mm, 'getRarity', 0)] || '',
        attr: ATTR_NAMES[attrCode] || '无',
        weaponLabel,
        statusTypeLabel: STATUS_TYPE_LABELS[statusType] || '',
        raceLabel,
        releaseDate,
        voiceActor,
        illustrator,
        owned: Boolean(ownedModel),
        progressInfo,
        stats,
        resistances,
        skills,
        linkedEquipment,
        equippedRings,
        profiles,
        growthGaps,
      };
    }

    if (kind === 'summon') {
      const RingUtils = req('RingUtils');
      const RingMasterUtils = req('RingMasterUtils');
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
            maxLevel: Number(safeCall(model, 'getMaxLevel', 0)),
            hp: Number(safeCall(model, 'getHp', 0)),
            atk: Number(safeCall(model, 'getAtkPhysics', 0)),
            matk: Number(safeCall(model, 'getAtkMagic', 0)),
            def: Number(safeCall(model, 'getDefPhysics', 0)),
            mdef: Number(safeCall(model, 'getDefMagic', 0)),
            spd: Number(safeCall(model, 'getSpd', 0)),
            mind: Number(safeCall(model, 'getMind', 0)),
            crit: Number(safeCall(model, 'getCritical', 0)),
            total: Number(safeCall(model, 'getTotalStatus', 0)),
          }
        : null;

      const resistances = model
        ? {
            phys: Number(safeCall(model, 'getResistancePhysics', 0)),
            magic: Number(safeCall(model, 'getResistanceMagic', 0)),
            fire: Number(safeCall(model, 'getResistanceFire', 0)),
            water: Number(safeCall(model, 'getResistanceWater', 0)),
            wind: Number(safeCall(model, 'getResistanceWind', 0)),
            thunder: Number(safeCall(model, 'getResistanceThunder', 0)),
            light: Number(safeCall(model, 'getResistanceLight', 0)),
            dark: Number(safeCall(model, 'getResistanceDark', 0)),
          }
        : null;

      const skills = [];
      const turnCnt = model ? Number(safeCall(model, 'getTurnCount', 0)) : 0;
      const sumLimit = model ? Number(safeCall(model, 'getSummonLimitCount', 0)) : 0;
      const sumMeta = [turnCnt > 0 ? `CT ${turnCnt}回合` : '', sumLimit > 0 ? `可召唤 ${sumLimit}次` : ''].filter(Boolean).join(' · ');
      const mainSk = getSkillText(safeCall(mm, 'getSkillId', 0), 1);
      if (mainSk) skills.push({ kind: '召唤技', metaTag: sumMeta, ...mainSk });

      // Summon Abilities (1~3) — previously completely missing!
      try {
        const abModels = (model && model.abilityModels) || [];
        if (abModels.length > 0) {
          for (let i = 0; i < abModels.length; i++) {
            const am = abModels[i];
            if (!am || !am.mainMaster) continue;
            const aname = safeCall(am, 'getName', '') || safeCall(am.mainMaster, 'getName', '');
            const adesc = formatSkillDesc(
              safeCall(am, 'getDescription', '') || (am.effectMaster && safeCall(am.effectMaster, 'getDescription', '')),
              am.effectMaster,
              1
            );
            if (aname && !skills.some((s) => s.name === aname && s.description === adesc)) {
              skills.push({ kind: `神器能力 ${i + 1}`, metaTag: '', name: aname, description: adesc });
            }
          }
        } else {
          for (const [idx, fn] of ['getAbilityId1', 'getAbilityId2', 'getAbilityId3'].entries()) {
            const ab = getAbilityText(safeCall(mm, fn, 0), 1);
            if (ab && !skills.some((s) => s.name === ab.name)) {
              skills.push({ kind: `神器能力 ${idx + 1}`, metaTag: '', ...ab });
            }
          }
        }
      } catch {}

      try {
        const pModels = (model && model.passiveModels) || [];
        for (const pm of pModels) {
          const pname = safeCall(pm, 'getName', '') || (pm.mainMaster && safeCall(pm.mainMaster, 'getName', ''));
          const pdesc =
            safeCall(pm, 'getDescription', '') ||
            (pm.effectMaster && safeCall(pm.effectMaster, 'getDescription', ''));
          if (pname && !skills.some((s) => s.name === pname)) {
            skills.push({ kind: '被动', metaTag: '', name: pname, description: formatSkillDesc(pdesc, pm.effectMaster, 1) });
          }
        }
      } catch {}

      const fieldId = safeCall(mm, 'getFieldEffectId', 0);
      if (fieldId || (model && model.fieldEffectModel)) {
        const feModel = model && model.fieldEffectModel;
        const fm = (feModel && feModel.effectMaster) || wikiIdx.fieldTopById.get(fieldId) || null;
        const feName = safeCall(feModel, 'getName', '') || safeCall(fm, 'getName', '') || '场地效果';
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
          const feSk = getSkillText(safeCall(fm, 'getSkillId', 0), 1);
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
          const feLv = model ? Number(safeCall(model, 'getFieldEffectLevel', 0)) : 0;
          const feMaxLv = model ? Number(safeCall(model, 'getMaxFieldEffectLevel', 0)) : 0;
          skills.push({
            kind: '场地效果',
            metaTag: feLv > 0 && feMaxLv > 0 ? `Lv.${feLv}/${feMaxLv}` : '',
            name: feName,
            description: combinedFieldDesc,
          });
        }
      }

      // Summon Burst Multipliers
      let summonBurst = null;
      try {
        const bm = (model && model.burstModel) || (dao.SummonBurstMasters || []).find((x) => safeCall(x, 'getSummonBurstId', 0) === safeCall(mm, 'getSummonBurstId', 0));
        if (bm) {
          summonBurst = [
            { label: '1阶爆裂', combo: Number(safeCall(bm, 'getBurst1ComboCount', 0)), rate: Number(safeCall(bm, 'getBurst1DamageRate', 0)) },
            { label: '2阶爆裂', combo: Number(safeCall(bm, 'getBurst2ComboCount', 0)), rate: Number(safeCall(bm, 'getBurst2DamageRate', 0)) },
            { label: '3阶爆裂', combo: Number(safeCall(bm, 'getBurst3ComboCount', 0)), rate: Number(safeCall(bm, 'getBurst3DamageRate', 0)) },
            { label: '4阶爆裂', combo: Number(safeCall(bm, 'getBurst4ComboCount', 0)), rate: Number(safeCall(bm, 'getBurst4DamageRate', 0)) },
            { label: 'Full Burst', combo: Number(safeCall(bm, 'getFullBurstComboCount', 0)), rate: Number(safeCall(bm, 'getFullBurstDamageRate', 0)) },
          ].filter((x) => x.combo > 0 || x.rate > 0);
        }
      } catch {}

      // Equipped Ring Abilities (for owned summon)
      const equippedRings = [];
      if (ownedModel && RingUtils && RingMasterUtils && core.GameConst) {
        try {
          const sCd = ownedModel.userData.getSummonCd();
          const uType = core.GameConst.UNIT_TYPE.SUMMON;
          const linkings = (RingUtils.getRingLinkingsByUnit && RingUtils.getRingLinkingsByUnit(uType, sCd)) || [];
          for (const lk of linkings) {
            const sn = Number(safeCall(lk, 'getSlotNum', 0));
            if (sn <= 0) continue;
            const eid = Number(safeCall(lk, 'getRingEffectId', 0));
            const em = getRingEffectMasterForUnit(core, RingMasterUtils, eid, core.GameConst.ITEM_TYPE.SUMMON_RING_ABILITY);
            equippedRings.push({
              slotNum: sn,
              rank: Number(safeCall(em, 'getRingRank', safeCall(em, 'getRank', 1))),
              name: formatRingEffectName(RingUtils, core.GameConst, em, eid),
            });
          }
          equippedRings.sort((a, b) => a.slotNum - b.slotNum);
        } catch {}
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
      const releaseDate = String(safeCall(mm, 'getReleaseStartDate', '') || '').slice(0, 10);

      const profiles = [];
      if (bioText) profiles.push({ title: '神器简介', text: bioText });
      for (const t of (dao.SummonTextMasters || [])
        .filter((x) => safeCall(x, 'getSummonId', 0) === numId && safeCall(x, 'getText', ''))
        .slice(0, 3)) {
        const rawTitle = safeCall(t, 'getTitle', '神器台词');
        const cleanTitle = /獲得|入手/.test(rawTitle) ? '获得台词' : /プロフィール/.test(rawTitle) ? '神器简介' : rawTitle;
        profiles.push({ title: cleanTitle, text: safeCall(t, 'getText', '') });
      }

      const curEx = ownedModel ? Number(safeCall(ownedModel.userData, 'getExceedLimit', 0)) : 0;
      const maxEx = SummonMasterUtils && SummonMasterUtils.getMaxExceedLimit ? Number(SummonMasterUtils.getMaxExceedLimit(numId) || 4) : 4;
      const progressInfo = ownedModel
        ? {
            exceedLimit: curEx,
            maxExceedLimit: maxEx,
            skillLevel: Number(safeCall(ownedModel.userData, 'getSkillLevel', 1)),
          }
        : null;

      const growthGaps = [];
      try {
        const pieceObj = (dao.UserPieces || []).find((p) => safeCall(p, 'getPieceId', 0) === numId);
        const ownedPieces = pieceObj ? Number(safeCall(pieceObj, 'getCount', 0)) : 0;
        const exType = safeCall(mm, 'getExceedLimitType', 0);
        const nextEx = (dao.SummonExceedLimitMasters || []).find(
          (e) => safeCall(e, 'getExceedLimitType', 0) === exType && Number(safeCall(e, 'getExceedLimit', 0)) === curEx + 1
        );
        const needPieces = nextEx ? Number(safeCall(nextEx, 'getExceedLimitPiece', 0)) : 0;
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

      const attrCode = Number(safeCall(mm, 'getAttribute', 0));
      const standPath = resolveDetailAssetUrl(
        `${ILLUST_CONST.SUMMON || 'image/summon/stand/'}${numId}.png`,
        `${ILLUST_CONST.SUMMON_PROFILE || 'image/summon/profile/'}${numId}.png`
      );
      return {
        kind: 'summon',
        id: numId,
        assetHostUrl,
        iconPath: resolveDetailAssetUrl(
          `${ILLUST_CONST.SUMMON_DECK_MAIN || 'image/summon/deck/main/'}${numId}.png`,
          `${ILLUST_CONST.SUMMON_PROFILE || 'image/summon/profile/'}${numId}.png`,
          `${ICON_CONST.SUMMON || 'image/summon/icon/'}${numId}.png`
        ),
        standPath,
        name: safeCall(mm, 'getName', `神器 #${numId}`),
        rarityLabel: RARITY_LABELS[safeCall(mm, 'getRarity', 0)] || '',
        attr: ATTR_NAMES[attrCode] || '无',
        weaponLabel: WEAPON_TYPE_LABELS[safeCall(mm, 'getWeaponType', 0)] || '',
        releaseDate,
        voiceActor,
        illustrator,
        owned: Boolean(ownedModel),
        progressInfo,
        stats,
        resistances,
        skills,
        summonBurst,
        equippedRings,
        profiles,
        growthGaps,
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
      let model = eqModel;
      if (!model) {
        try {
          if (EquipmentUtils && typeof EquipmentUtils.getMaxStatusEquipmentModel === 'function') {
            model = EquipmentUtils.getMaxStatusEquipmentModel(numId);
          }
        } catch {}
      }

      const stats = model
        ? {
            isOwnedStats: Boolean(eqModel),
            level: Number(safeCall(model.userData, 'getLevel', 1)),
            hp: Number(safeCall(model, 'getHp', 0)),
            atk: Number(safeCall(model, 'getAtkPhysics', 0)),
            matk: Number(safeCall(model, 'getAtkMagic', 0)),
            def: Number(safeCall(model, 'getDefPhysics', 0)),
            mdef: Number(safeCall(model, 'getDefMagic', 0)),
            spd: Number(safeCall(model, 'getSpd', 0)),
            mind: Number(safeCall(model, 'getMind', 0)),
            crit: Number(safeCall(model, 'getCritical', 0)),
            total: Number(safeCall(model, 'getTotalStatus', 0)),
          }
        : null;

      const skills = [];
      const addEqSkill = (kindLabel, ab) => {
        if (ab && ab.name && !skills.some((s) => s.name === ab.name && s.description === ab.description)) {
          skills.push({ kind: kindLabel, metaTag: '', ...ab });
        }
      };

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
      try {
        const am = model && model.abilityModel;
        if (am && am.mainMaster) {
          const aid = safeCall(am.mainMaster, 'getAbilityId', 0);
          addEqSkill('武器技能', getAbilityText(aid, 1));
        }
      } catch {}
      for (const abFn of ['getAbility1Id', 'getAbility2Id', 'getSkillId', 'getPassiveId']) {
        const ab = getAbilityText(safeCall(mm, abFn, 0), 1) || getSkillText(safeCall(mm, abFn, 0), 1);
        addEqSkill('武器技能', ab);
      }

      // Check if this weapon is a character's Exclusive (Awake) Weapon
      let ownerUnit = null;
      const ownerChar = (dao.CharacterMainMasters || []).find((c) => Number(safeCall(c, 'getAwakeEquipmentId', 0)) === numId);
      if (ownerChar) {
        const cid = safeCall(ownerChar, 'getCharacterId', 0);
        ownerUnit = {
          kind: 'character',
          id: cid,
          name: safeCall(ownerChar, 'getName', `魂友 #${cid}`),
          iconPath: resolveDetailAssetUrl(`${ICON_CONST.CHARACTER || 'image/character/icon/'}${cid}.png`),
        };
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
        stats,
        ownerUnit,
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
    const ownedCharSet = new Set((dao.UserCharacters || []).map((u) => safeCall(u, 'getCharacterId', 0)));
    const ownedSumSet = new Set((dao.UserSummons || []).map((u) => safeCall(u, 'getSummonId', 0)));
    const ownedEqSet = new Set((dao.UserEquipments || []).map((u) => safeCall(u, 'getEquipmentId', 0)));

    const KEYWORD_SYNONYMS = {
      '降防': ['DEF', 'MDEF', 'DOWN', '防御', '耐性DOWN'],
      '减防': ['DEF', 'MDEF', 'DOWN', '防御'],
      '降攻': ['ATK', 'MATK', 'DOWN', '攻撃'],
      '回血': ['HP', '回復', '再生', 'リジェネ'],
      '治疗': ['HP', '回復', '再生'],
      '护盾': ['バリア', 'シールド', '被ダメージ', 'カット', '軽減'],
      '减伤': ['被ダメージ', 'カット', '軽減', '耐性UP'],
      '驱散': ['解除', '消去', '打ち消', 'バフ'],
      '净化': ['状態異常', '回復', '解除', '弱体'],
      '充能': ['神絆ゲージ', 'ゲージ', 'BP', 'CT'],
      '奥义': ['神絆ゲージ', '奥義', 'ブレイブ'],
      '暴击': ['CRT', 'クリティカル'],
      '全体': ['全体'],
      '异常': ['状態異常', '毒', '麻痺', '暗闇', '睡眠', '封印', '魅了', '火傷', '凍結'],
      '加速': ['SPD', '行動速度', 'CT'],
      '增伤': ['与ダメージ', 'ダメージUP', '上限'],
      '追击': ['追撃', '追加ダメージ'],
      '无敌': ['無敵', '回避', 'ガッツ', '不死'],
      '复活': ['蘇生', '復活', '戦闘不能'],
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

    // O(1) pre-indexed maps for Abilities, Skills, Character Passives, Summon Passives & SkillGroups
    const topAbEff = new Map();
    for (const e of dao.AbilityEffectMasters || []) {
      const id = safeCall(e, 'getAbilityId', 0);
      if (!id) continue;
      const prev = topAbEff.get(id);
      if (!prev || Number(safeCall(e, 'getLevel', 0)) > Number(safeCall(prev, 'getLevel', 0))) topAbEff.set(id, e);
    }
    const abDescMap = new Map();
    for (const am of dao.AbilityMainMasters || []) {
      const aid = safeCall(am, 'getAbilityId', 0);
      if (!aid) continue;
      const top = topAbEff.get(aid);
      const desc = (top && (safeCall(top, 'getDescription', '') || safeCall(top, 'getText', ''))) || safeCall(am, 'getDescription', '');
      if (matchesText(desc) || matchesText(safeCall(am, 'getName', ''))) {
        abDescMap.set(aid, { name: safeCall(am, 'getName', ''), desc });
      }
    }

    const topSkEff = new Map();
    for (const e of dao.SkillEffectMasters || []) {
      const id = safeCall(e, 'getSkillId', 0);
      if (!id) continue;
      const prev = topSkEff.get(id);
      if (!prev || Number(safeCall(e, 'getLevel', 0)) > Number(safeCall(prev, 'getLevel', 0))) topSkEff.set(id, e);
    }
    const skDescMap = new Map();
    for (const sm of dao.SkillMainMasters || []) {
      const sid = safeCall(sm, 'getSkillId', 0);
      if (!sid) continue;
      const top = topSkEff.get(sid);
      const desc = (top && (safeCall(top, 'getDescription', '') || safeCall(top, 'getText', ''))) || safeCall(sm, 'getDescription', '');
      if (matchesText(desc) || matchesText(safeCall(sm, 'getName', ''))) {
        skDescMap.set(sid, { name: safeCall(sm, 'getName', ''), desc });
      }
    }

    const charPassMap = new Map();
    for (const pe of dao.CharacterPassiveEffectMasters || []) {
      const pid = safeCall(pe, 'getSkillId', 0);
      if (!pid) continue;
      const desc = safeCall(pe, 'getText', '') || safeCall(pe, 'getDescription', '');
      const name = safeCall(pe, 'getName', '');
      if (matchesText(desc) || matchesText(name)) {
        charPassMap.set(pid, { name, desc });
      }
    }

    const sumPassMap = new Map();
    for (const pe of dao.SummonPassiveEffectMasters || []) {
      const pid = safeCall(pe, 'getSkillId', 0);
      if (!pid) continue;
      const desc = safeCall(pe, 'getText', '') || safeCall(pe, 'getDescription', '');
      const name = safeCall(pe, 'getName', '');
      if (matchesText(desc) || matchesText(name)) {
        sumPassMap.set(pid, { name, desc });
      }
    }

    const charSgMap = new Map();
    for (const sg of dao.CharacterSkillGroupMasters || []) {
      const gid = safeCall(sg, 'getSkillGroupId', 0);
      const sid = safeCall(sg, 'getSkillId', 0);
      if (!gid || !sid) continue;
      if (!charSgMap.has(gid)) charSgMap.set(gid, []);
      charSgMap.get(gid).push(sid);
    }

    const eqGroupMap = new Map();
    for (const g of dao.EquipmentAbilityGroupMasters || []) {
      const gid = safeCall(g, 'getAbilityGroupId', 0);
      const aid = safeCall(g, 'getAbilityId', 0);
      if (!gid || !aid) continue;
      if (!eqGroupMap.has(gid)) eqGroupMap.set(gid, []);
      eqGroupMap.get(gid).push(aid);
    }

    const results = [];
    // Characters (Normal + SkillGroup1..4 + Passive1..3)
    for (const cm of dao.CharacterMainMasters || []) {
      const id = safeCall(cm, 'getCharacterId', 0);
      if (!id) continue;
      const hitSkills = [];
      const normId = safeCall(cm, 'getNormalAbilityId', 0);
      if (abDescMap.has(normId)) hitSkills.push({ tag: '普攻', ...abDescMap.get(normId) });
      for (const fn of ['getSkillGroupId1', 'getSkillGroupId2', 'getSkillGroupId3', 'getSkillGroupId4']) {
        const gid = safeCall(cm, fn, 0);
        for (const sid of charSgMap.get(gid) || []) {
          if (skDescMap.has(sid)) hitSkills.push({ tag: '主动', ...skDescMap.get(sid) });
        }
      }
      for (const fn of ['getPassiveId1', 'getPassiveId2', 'getPassiveId3']) {
        const pid = safeCall(cm, fn, 0);
        if (charPassMap.has(pid)) hitSkills.push({ tag: '被动', ...charPassMap.get(pid) });
      }
      if (hitSkills.length > 0) {
        const attrCode = Number(safeCall(cm, 'getAttribute', 0));
        results.push({
          kind: 'character',
          kindLabel: '魂友',
          id,
          name: safeCall(cm, 'getName', `魂友 #${id}`),
          rarity: Number(safeCall(cm, 'getRarity', 0)),
          rarityLabel: RARITY_LABELS[safeCall(cm, 'getRarity', 0)] || '',
          attrCode,
          attr: ATTR_NAMES[attrCode] || '无',
          owned: ownedCharSet.has(id),
          matchedSkill: `[${hitSkills[0].tag}] ${hitSkills[0].name}`,
          matchedDesc: hitSkills[0].desc.replace(/\{[^}]+\}/g, '').slice(0, 110),
        });
      }
    }

    // Summons (Summon Skill + Ability1..3 + Passive1..4)
    for (const sm of dao.SummonMainMasters || []) {
      const id = safeCall(sm, 'getSummonId', 0);
      if (!id) continue;
      const hitSkills = [];
      const sid = safeCall(sm, 'getSkillId', 0);
      if (skDescMap.has(sid)) hitSkills.push({ tag: '召唤技', ...skDescMap.get(sid) });
      for (const fn of ['getAbilityId1', 'getAbilityId2', 'getAbilityId3']) {
        const aid = safeCall(sm, fn, 0);
        if (abDescMap.has(aid)) hitSkills.push({ tag: '能力', ...abDescMap.get(aid) });
      }
      for (const fn of ['getPassiveId1', 'getPassiveId2', 'getPassiveId3', 'getPassiveId4']) {
        const pid = safeCall(sm, fn, 0);
        if (sumPassMap.has(pid)) hitSkills.push({ tag: '被动', ...sumPassMap.get(pid) });
      }
      if (hitSkills.length > 0) {
        const attrCode = Number(safeCall(sm, 'getAttribute', 0));
        results.push({
          kind: 'summon',
          kindLabel: '神器',
          id,
          name: safeCall(sm, 'getName', `神器 #${id}`),
          rarity: Number(safeCall(sm, 'getRarity', 0)),
          rarityLabel: RARITY_LABELS[safeCall(sm, 'getRarity', 0)] || '',
          attrCode,
          attr: ATTR_NAMES[attrCode] || '无',
          owned: ownedSumSet.has(id),
          matchedSkill: `[${hitSkills[0].tag}] ${hitSkills[0].name}`,
          matchedDesc: hitSkills[0].desc.replace(/\{[^}]+\}/g, '').slice(0, 110),
        });
      }
    }

    // Equipments
    for (const em of dao.EquipmentMainMasters || []) {
      const id = safeCall(em, 'getEquipmentId', 0);
      if (!id) continue;
      const abGroupId = Number(safeCall(em, 'getAbilityGroupId', 0));
      let hit = null;
      for (const aid of eqGroupMap.get(abGroupId) || []) {
        if (abDescMap.has(aid)) {
          hit = abDescMap.get(aid);
          break;
        }
      }
      if (hit) {
        const attrCode = Number(safeCall(em, 'getAttribute', 0));
        results.push({
          kind: 'equipment',
          kindLabel: '武器',
          id,
          name: safeCall(em, 'getName', `武器 #${id}`),
          rarity: Number(safeCall(em, 'getRarity', 0)),
          rarityLabel: RARITY_LABELS[safeCall(em, 'getRarity', 0)] || '',
          attrCode,
          attr: ATTR_NAMES[attrCode] || '无',
          owned: ownedEqSet.has(id),
          matchedSkill: `[武器技] ${hit.name}`,
          matchedDesc: hit.desc.replace(/\{[^}]+\}/g, '').slice(0, 110),
        });
      }
    }

    results.sort((a, b) => Number(b.owned) - Number(a.owned) || b.rarity - a.rarity || b.id - a.id);
    return { query: q, total: results.length, results: results.slice(0, 180) };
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

  /**
   * Task: 仗魂鍛覇 (Growth Quest, WORLD_ID.SERIES_SIDE_STORY) Safe Skip (`runGrowthQuest`)
   */
  async function runGrowthQuest(options = {}) {
    await ensureInGame();
    closeSafePopups(true);
    const core = getCore();
    const { Singleton, SingletonConst, GameConst, UserUtils, dao } = core;
    const questService = Singleton[SingletonConst.SERVICE_QUEST];
    const grothService = Singleton[SingletonConst.SERVICE_GROTH_QUEST];
    const GrothQuestMasterUtils = req('GrothQuestMasterUtils');
    const QuestUtils = req('QuestUtils');
    const CampaignUtils = req('CampaignUtils');
    const DateTimeUtils = req('DateTimeUtils');
    const DeckUtils = req('DeckUtils');

    if (!questService || !GrothQuestMasterUtils || !QuestUtils || !DateTimeUtils) {
      return { status: 'skipped', summary: '仗魂锻霸服务模块未就绪' };
    }

    if (grothService && (!dao.GrothQuestAreaMasters || dao.GrothQuestAreaMasters.length === 0)) {
      try {
        await withTimeout(callCb(grothService.getMasterData, grothService), 12000, '同步仗魂锻霸主数据');
      } catch {}
    }

    const questModel = await withTimeout(callCb(questService.getQuestData, questService), 15000, '同步仗魂锻霸进度');
    if (Singleton[SingletonConst.QUEST_DATA]) {
      Singleton[SingletonConst.QUEST_DATA].questModel = questModel;
    } else {
      Singleton[SingletonConst.QUEST_DATA] = { questModel };
    }
    await withTimeout(callCb(questService.getUserData, questService), 15000, '同步仗魂锻霸次数记录');

    const nowDate = DateTimeUtils.getCurrentDate();
    const openAreas = (GrothQuestMasterUtils.getAreaMasters(GameConst.WORLD_ID.SERIES_SIDE_STORY) || []).filter((a) =>
      DateTimeUtils.isDateInRange(nowDate, a.getFromDate(), a.getToDate())
    );
    if (openAreas.length === 0) {
      return { status: 'skipped', summary: '当前暂无开放中的仗魂锻霸关卡' };
    }

    const basic = UserUtils.getUserBasicData();
    let deckId = Number(options.deckId) || basic.getDailyBulkSkipDeckId() || basic.getMainDeckId();
    if (DeckUtils && !DeckUtils.getDeck(deckId)) {
      deckId = basic.getMainDeckId();
    }

    const onlyZeroAp = Boolean(options.onlyZeroAp);
    const allowSkipTickets = Boolean(options.allowSkipTickets);
    const apReserve = Math.max(0, Number(options.apReserve) || 0);
    const userQuests = QuestUtils.getUserQuests() || [];
    const clearedMap = new Map();
    for (const uq of userQuests) {
      if (uq && typeof uq.getStageId === 'function' && uq.getClearCount && uq.getClearCount() > 0) {
        clearedMap.set(uq.getStageId(), uq);
      }
    }

    // Collect highest cleared skippable stage across currently open 仗魂鍛覇 areas
    let chosenStage = null;
    let chosenAreaName = '';
    let chosenUnitAp = 0;
    let chosenRemain = 0;

    for (const area of openAreas) {
      const stages = (GrothQuestMasterUtils.getStageMastersByAreaId(area.getAreaId()) || [])
        .filter((s) => {
          try {
            return (
              !s.getReleaseStartDate ||
              !s.getReleaseEndDate ||
              !s.getReleaseStartDate() ||
              DateTimeUtils.isDateInRange(nowDate, s.getReleaseStartDate(), s.getReleaseEndDate())
            );
          } catch {
            return true;
          }
        })
        .slice()
        .sort((a, b) => (b.getSection ? b.getSection() : b.getStageId()) - (a.getSection ? a.getSection() : a.getStageId()));

      for (const st of stages) {
        const sid = st.getStageId();
        const uq = clearedMap.get(sid);
        if (!uq) continue;
        if (typeof QuestUtils.isPassConditionBoostType === 'function') {
          try {
            if (!QuestUtils.isPassConditionBoostType(GameConst.QUEST_BOOST_TYPE.SKIP, uq)) continue;
          } catch {}
        }

        const remain = Number(QuestUtils.getBattleRemainCount(sid) || 0);
        if (remain <= 0) {
          return { status: 'skipped', summary: '今日仗魂锻霸挑战次数已全部用完' };
        }

        const rate = CampaignUtils
          ? CampaignUtils.getMaxRateByStageAndCampaignType(st, questModel, GameConst.CAMPAIGN_TYPE.QUEST_STAMINA)
          : 1;
        const apCost = Math.ceil((st.getStamina ? st.getStamina() : 0) * (rate !== undefined ? rate : 1));
        if (onlyZeroAp && apCost > 0) continue;

        let stageDetail = null;
        try {
          stageDetail = await withTimeout(callCb(questService.getStageData, questService, sid), 12000, `读取仗魂锻霸 #${sid}`);
        } catch {
          continue;
        }
        const ticketCost =
          stageDetail && typeof stageDetail.getSkipTicketCount === 'function'
            ? Number(stageDetail.getSkipTicketCount() || 0)
            : 0;
        if (ticketCost > 0 && !allowSkipTickets) continue;

        chosenStage = st;
        chosenAreaName = (area.getName && area.getName()) || '仗魂锻霸';
        chosenUnitAp = apCost;
        chosenRemain = remain;
        break;
      }
      if (chosenStage) break;
    }

    if (!chosenStage) {
      return { status: 'skipped', summary: '未找到已通关且满足跳过条件的仗魂锻霸关卡' };
    }

    let runCount = chosenRemain;
    if (chosenUnitAp > 0) {
      const curAp = basic.getCurrentStamina();
      const usableAp = Math.max(0, curAp - apReserve);
      const maxByAp = Math.floor(usableAp / chosenUnitAp);
      if (maxByAp <= 0) {
        return {
          status: 'skipped',
          summary: `当前可用 AP 不足（余 ${curAp}，预留 ${apReserve}，单次需 ${chosenUnitAp} AP），已跳过仗魂锻霸`,
        };
      }
      runCount = Math.min(runCount, maxByAp);
    }

    const stageName = (chosenStage.getName && chosenStage.getName()) || chosenAreaName;
    await withTimeout(
      callCb(questService.skipBattle, questService, chosenStage.getStageId(), deckId, runCount),
      15000,
      `扫荡仗魂锻霸「${stageName}」×${runCount}`
    );
    await withTimeout(callCb(questService.getQuestData, questService), 10000, '刷新仗魂锻霸次数').catch(() => {});
    refreshGlobalHeader();

    return {
      status: 'done',
      summary: `已扫荡仗魂锻霸「${stageName}」共 ${runCount} 次（消耗 ${chosenUnitAp * runCount} AP）`,
    };
  }

  async function runTask(taskKey, options = {}) {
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

  window.__CS_HELPER__ = {
    version: '2.17.0',
    getSnapshot,
    getPreloadAssetManifest,
    setPowerSaver,
    ensureInGame,
    navigateTo,
    closeSafePopups,
    runTask,
    scanUnreadStories,
    mineNextStory,
    pushNextQuestStep,
    raidNextStep,
    pollActiveBattle,
    getRingOverview,
    drawRingBatch,
    installRingAbility,
    getDeckOverview,
    autoOrganizeDeck,
    upgradeAndForgeDeck,
    upgradeSingleUnit,
    exceedLimitByPiece,
    organizeDeckEquipmentsOnly,
    autoOrganizeSixAttrDecks,
    buildEventBoostDeck,
    copyDeck,
    renameDeck,
    clearDeck,
    exportDeckPreset,
    applyDeckPreset,
    configureI18n,
    drainPendingTranslations,
    applyTranslations,
    releaseFailedTranslations,
    getScoreAttackOverview,
    toggleScoreAttackOrder,
    skipScoreAttackStage,
    scoreAttackNextStep,
    getWikiData,
    getWikiDetail,
    searchWikiByEffect,
    findWikiDrops,
  };

  return true;
})();
