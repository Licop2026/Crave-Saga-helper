'use strict';

(() => {
  if (window.__CS_ANDROID_ORCHESTRATOR__) return;
  // Never run orchestrator inside outer DMM/FANZA/EROLABS portal shells — only inside the actual Cocos game frame
  try {
    const h = String((window.location && window.location.hostname) || '').toLowerCase();
    if (/(?:^|\.)(?:dmm\.(?:com|co\.jp)|ero-labs\.(?:com|cloud))$/i.test(h)) {
      return;
    }
  } catch {}
  window.__CS_ANDROID_ORCHESTRATOR__ = true;

  const bridge = () => window.AndroidGameBridge;

  const TASK_META = {
    freeGemShop: '商店免费神绊石领取',
    vipReward: 'VIP 每日及月度奖励领取',
    dailyQuiz: '每日答题自动答对领奖',
    freeGacha: '每日免费卡池自动抽',
    goldShop: '金币商店一键扫货',
    guildCheer: '公会全员应援',
    dailyTraining: '日常训练关卡扫荡',
    growthQuest: '仗魂锻霸扫荡',
    eventDailyQuests: '活动每日限次关扫荡',
    harvest: '欧特房间抚摸与收获',
    expedition: '远征收取与重新派遣',
    missions: '常设与日常任务领奖',
    battlePass: '通行证等级奖励一键领',
    eventBoxGacha: '活动箱子一键抽完',
    equipSale: '狗粮武器安全清理',
    presents: '礼物箱安全领取',
  };

  const DAILY_SEQUENCE = [
    'freeGemShop',
    'vipReward',
    'dailyQuiz',
    'freeGacha',
    'goldShop',
    'guildCheer',
    'dailyTraining',
    'growthQuest',
    'eventDailyQuests',
    'harvest',
    'expedition',
    'missions',
    'battlePass',
    'eventBoxGacha',
    'equipSale',
    'presents',
  ];

  const DEFAULT_OFF_TASKS = new Set([
    'vipReward',
    'dailyQuiz',
    'growthQuest',
    'eventDailyQuests',
    'battlePass',
    'eventBoxGacha',
    'equipSale',
    'presents',
  ]);

  const running = {
    active: false,
    stopping: false,
    mode: null, // 'daily' | 'raid' | 'push' | 'mining' | null
    currentTask: null,
    progressText: '',
    taskStatuses: {},
  };

  function postEvent(type, payload) {
    try {
      const b = bridge();
      if (b && typeof b.postEvent === 'function') {
        b.postEvent(JSON.stringify({ type, payload }));
      }
    } catch {}
  }

  function addLog(level, text) {
    postEvent('log', {
      level,
      text: String(text || ''),
      ts: Date.now(),
    });
  }

  function pushRunning() {
    postEvent('running', {
      active: running.active,
      stopping: running.stopping,
      mode: running.mode,
      currentTask: running.currentTask,
      progressText: running.progressText,
      taskStatuses: { ...running.taskStatuses },
    });
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function interruptibleSleep(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (running.stopping) return;
      await sleep(Math.min(250, end - Date.now()));
    }
  }

  async function humanizedSleep(minMs, maxMs) {
    const wait = Math.floor(minMs + Math.random() * Math.max(0, maxMs - minMs));
    await interruptibleSleep(wait);
  }

  function hasCocosRuntimeOrDom() {
    try {
      if (window.cc || typeof window.__require === 'function') return true;
      if (
        document.getElementById('GameCanvas') ||
        document.getElementById('Cocos2dGameContainer') ||
        document.getElementById('GameDiv')
      ) {
        return true;
      }
    } catch {}
    return false;
  }

  function getHelper() {
    return window.__CS_HELPER__ || null;
  }

  function pushSnapshot() {
    if (!hasCocosRuntimeOrDom()) return;
    const helper = getHelper();
    if (!helper || typeof helper.getSnapshot !== 'function') {
      postEvent('snapshot', { ready: false, sceneLabel: '等待游戏引擎加载…' });
      return;
    }
    try {
      const snap = helper.getSnapshot();
      postEvent('snapshot', snap || { ready: false });
    } catch {
      postEvent('snapshot', { ready: false });
    }
  }

  function applyPowerSaver(enabled) {
    const helper = getHelper();
    if (!helper || typeof helper.setPowerSaver !== 'function') return;
    try {
      helper.setPowerSaver(Boolean(enabled));
    } catch {}
  }

  function applyI18n(enabled) {
    const helper = getHelper();
    const dict = window.__CS_I18N_DICT__;
    if (!helper || typeof helper.configureI18n !== 'function' || !dict) return;
    try {
      helper.configureI18n({
        enabled: Boolean(enabled),
        autoTranslate: false,
        exactDict: dict.EXACT_DICT || {},
        regexRules: dict.REGEX_RULES || [],
        cache: {},
        resetPending: false,
      });
    } catch {}
  }

  // Fit Cocos canvas cleanly to mobile portrait WebView
  function applyInnerPureCanvas() {
    try {
      let vpW = window.innerWidth || 375;
      let vpH = window.innerHeight || 667;
      const b = bridge();
      if (b && typeof b.getViewportMetrics === 'function') {
        try {
          const m = JSON.parse(b.getViewportMetrics());
          if (m && m.w >= 200 && m.h >= 300) {
            vpW = m.w;
            vpH = m.h;
          }
        } catch {}
      }

      const id = 'cs-android-pure-inner';
      let style = document.getElementById(id);
      if (!style) {
        style = document.createElement('style');
        style.id = id;
        (document.head || document.documentElement).appendChild(style);
      }
      style.textContent = `
        html, body {
          position: fixed !important; top: 0 !important; left: 0 !important;
          right: 0 !important; bottom: 0 !important;
          margin: 0 !important; padding: 0 !important; overflow: hidden !important;
          overscroll-behavior: none !important; touch-action: none !important;
          scrollbar-width: none !important; background: #070b0f !important;
          width: ${vpW}px !important; height: ${vpH}px !important;
        }
        body {
          display: flex !important; align-items: center !important; justify-content: center !important;
        }
        html::-webkit-scrollbar, body::-webkit-scrollbar {
          display: none !important; width: 0 !important; height: 0 !important;
        }
        #Background, #NewsFooter, #copyright, .bannerimg, section + section {
          display: none !important;
        }
        #w, #page, #main {
          position: fixed !important; top: 0 !important; left: 0 !important;
          margin: 0 !important; padding: 0 !important; overflow: hidden !important;
          touch-action: none !important;
          width: ${vpW}px !important; height: ${vpH}px !important;
          display: flex !important; align-items: center !important; justify-content: center !important;
        }
        .GG_header {
          position: fixed !important; top: 0 !important; left: 0 !important;
          width: ${vpW}px !important; height: ${vpH}px !important;
          margin: 0 !important; padding: 0 !important; overflow: hidden !important;
          display: flex !important; align-items: center !important; justify-content: center !important;
          background: #070b0f !important; touch-action: none !important;
        }
        #GameDiv, #Cocos2dGameContainer {
          position: relative !important; top: auto !important; left: auto !important;
          right: auto !important; bottom: auto !important;
          margin: 0 auto !important; flex-shrink: 0 !important;
        }
      `;
      if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }

      if (window.cc && cc.view && cc.game && cc.game.frame && typeof cc.view.setFrameSize === 'function') {
        let ratio = 9 / 16;
        if (typeof cc.view.getDesignResolutionSize === 'function') {
          const d = cc.view.getDesignResolutionSize();
          if (d && d.width > 0 && d.height > 0) ratio = d.width / d.height;
        }
        let targetW = vpW;
        let targetH = Math.round(targetW / ratio);
        if (targetH > vpH) {
          targetH = vpH;
          targetW = Math.round(targetH * ratio);
        }
        const cur = cc.view.getFrameSize ? cc.view.getFrameSize() : null;
        if (!cur || Math.abs(cur.width - targetW) > 2 || Math.abs(cur.height - targetH) > 2) {
          cc.view.setFrameSize(targetW, targetH);
        }
        const frameEl = cc.game.frame || document.getElementById('GameDiv') || document.getElementById('Cocos2dGameContainer');
        if (frameEl && frameEl.style) {
          frameEl.style.marginLeft = 'auto';
          frameEl.style.marginRight = 'auto';
          frameEl.style.left = '0px';
        }
      }
    } catch {}
  }

  async function waitForActiveBattle(stageName, exitRoot, battleOptions) {
    const helper = getHelper();
    const startedAt = Date.now();
    const maxBattleMs = 12 * 60 * 1000;
    let lastReportTurn = 0;
    let lastPollErrAt = 0;

    await interruptibleSleep(1600);

    while (Date.now() - startedAt < maxBattleMs) {
      if (running.stopping) {
        return { outcome: 'stopped' };
      }
      let poll = null;
      try {
        poll = await helper.pollActiveBattle({ exitRoot, ...(battleOptions || {}) });
      } catch (err) {
        if (Date.now() - lastPollErrAt > 15000) {
          lastPollErrAt = Date.now();
          addLog('warn', `战斗轮询异常（将自动重试）：${err && err.message ? err.message : err}`);
        }
        await interruptibleSleep(1000);
        continue;
      }

      if (!poll) {
        await interruptibleSleep(1000);
        continue;
      }

      if (poll.state === 'fatal_title' || poll.state === 'desync_title' || poll.state === 'disconnected') {
        return { outcome: 'fatal_title', reason: poll.reason || '游戏连接中断或已返回标题画面' };
      }
      if (poll.state === 'win') return { outcome: 'win' };
      if (poll.state === 'lose') return { outcome: 'lose' };
      if (poll.state === 'suspended_wipe') return { outcome: 'suspended_wipe', turn: poll.turn };
      if (poll.state === 'suspended_turn') {
        return { outcome: 'suspended_turn', turn: poll.turn, damage: poll.damage };
      }
      if (poll.state === 'not_in_battle' && Date.now() - startedAt > 6000) {
        return { outcome: 'not_in_battle' };
      }
      if (poll.state === 'settling') {
        running.progressText = `${stageName} · 结算退出中…`;
        pushRunning();
      }

      if (poll.state === 'fighting') {
        const hpStr =
          poll.bossHpPct !== null && poll.bossHpPct !== undefined
            ? ` · 敌方HP ${poll.bossHpPct}%`
            : '';
        running.progressText = `${stageName} · Wave ${poll.wave} / Turn ${poll.turn}${hpStr}`;
        pushRunning();
        if (poll.turn && poll.turn !== lastReportTurn && poll.turn % 4 === 0) {
          lastReportTurn = poll.turn;
          addLog('info', `战斗进行中：${stageName}（Turn ${poll.turn}${hpStr}）`);
        }
      }

      await interruptibleSleep(1250);
    }

    throw new Error(`战斗「${stageName}」超过 12 分钟仍未结束，已安全停止`);
  }

  async function executeDaily(cfg) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏标题/主页后再试');
      return;
    }

    const enabledTasks = (cfg && cfg.tasks) || {};
    const opts = (cfg && cfg.options) || {};
    const taskKeys = DAILY_SEQUENCE.filter((k) =>
      DEFAULT_OFF_TASKS.has(k) ? enabledTasks[k] === true : enabledTasks[k] !== false
    );

    if (taskKeys.length === 0) {
      addLog('warn', '请至少勾选一项日常任务');
      return;
    }

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'daily';
    running.currentTask = null;
    running.progressText = '正在检查游戏主场景状态…';
    running.taskStatuses = {};
    for (const k of taskKeys) running.taskStatuses[k] = 'pending';
    pushRunning();

    try {
      addLog('info', '正在检查游戏主场景状态…');
      const enterRes = await helper.ensureInGame();
      if (enterRes && enterRes.entered) {
        addLog('success', '已自动从标题画面进入游戏主页');
      }

      for (const key of taskKeys) {
        if (running.stopping) {
          addLog('warn', '已按请求停止后续日常任务');
          break;
        }
        const title = TASK_META[key] || key;
        running.currentTask = key;
        running.progressText = `正在执行：${title}`;
        running.taskStatuses[key] = 'running';
        pushRunning();
        addLog('info', `开始执行：${title}…`);

        try {
          const payload = {
            trainingScope: 'all',
            trainingLimit: 10,
            onlyZeroAp: false,
            apReserve: 0,
            dailyUseApPotion: Boolean(opts.dailyUseApPotion),
            maxApPotions: Math.max(1, Math.min(999, Number(opts.maxApPotions) || 5)),
            deckId: 0,
            allowSkipTickets: Boolean(opts.allowSkipTickets),
            harvestAutoReceive: true,
            harvestAutoReplant: true,
            claimEventMissions: Boolean(opts.claimEventMissions),
            eventBoxAutoReset: Boolean(opts.eventBoxAutoReset),
            allowApOverflow: false,
            skipPresentStamina: true,
            equipSaleMaxRarity: 2, // Safe: N+R only, never SSR+
            humanizedDelay: true,
          };
          const result = await helper.runTask(key, payload);
          if (result && result.status === 'done') {
            running.taskStatuses[key] = 'done';
            addLog('success', `${title}：${result.summary}`);
            if (result.details) addLog('info', `└ 明细：${result.details}`);
          } else if (result && (result.status === 'unconfirmed' || result.status === 'stopped')) {
            running.taskStatuses[key] = result.status === 'unconfirmed' ? 'failed' : 'skipped';
            addLog('warn', `${title}：${result.summary || '已停止或回执未确认'}`);
          } else {
            running.taskStatuses[key] = 'skipped';
            addLog('skip', `${title}：${(result && result.summary) || '无需执行'}`);
          }
        } catch (err) {
          running.taskStatuses[key] = 'failed';
          addLog('error', `${title}失败：${err && err.message ? err.message : err}`);
        }

        pushSnapshot();
        pushRunning();
        await humanizedSleep(500, 1400);
      }

      if (!running.stopping) {
        addLog('success', '一键日常流水线全部执行完毕！');
      }
    } catch (err) {
      addLog('error', err && err.message ? err.message : String(err));
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeRaid(cfg) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏标题/主页后再试');
      return;
    }

    const rawOpts = (cfg && cfg.options) || {};
    const opts = {
      raidCategory: rawOpts.raidCategory || 'auto',
      raidMode: rawOpts.raidMode || 'rescue',
      raidMaxBattles: Math.max(1, Math.min(200, Number(rawOpts.raidMaxBattles) || 20)),
      raidDifficulties:
        Array.isArray(rawOpts.raidDifficulties) && rawOpts.raidDifficulties.length > 0
          ? rawOpts.raidDifficulties.map(Number)
          : [20, 30, 40, 41, 50, 60],
      raidRescueSource: rawOpts.raidRescueSource || 'all',
      raidMaxMembers: Math.max(0, Number(rawOpts.raidMaxMembers) || 0),
      raidMinHpPct: Math.max(0, Math.min(100, Number(rawOpts.raidMinHpPct) || 0)),
      raidHostAttr: Number(rawOpts.raidHostAttr) || 0,
      raidAutoRescue: rawOpts.raidAutoRescue !== false,
      raidRescueScope: 'all',
      raidSwitchTurn: Number(rawOpts.raidSwitchTurn) || 0,
      raidDeckStrategy: rawOpts.raidDeckStrategy || 'last',
      raidDeckId: Number(rawOpts.raidDeckId) || 0,
      raidUseBpPotion: rawOpts.raidUseBpPotion !== false,
      raidMaxBpPotions: Math.max(1, Math.min(999, Number(rawOpts.raidMaxBpPotions) || 10)),
      raidUseApPotion: rawOpts.raidUseApPotion !== false,
      raidMaxApPotions: Math.max(1, Math.min(999, Number(rawOpts.raidMaxApPotions) || 5)),
    };

    const maxBattles = opts.raidMaxBattles;
    const catLabel =
      opts.raidCategory === 'regular'
        ? '常驻 RAID'
        : opts.raidCategory === 'event'
          ? '活动 RAID'
          : '智能 RAID';
    const modeLabel =
      opts.raidMode === 'host'
        ? '自动自发'
        : opts.raidMode === 'both'
          ? '先自发后抢车'
          : '自动抢救援车';

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'raid';
    running.currentTask = 'raid';
    running.progressText = `准备启动 ${catLabel} · ${modeLabel}…`;
    running.taskStatuses = {};
    pushRunning();

    const budgetState = { bpPotionsUsed: 0, apPotionsUsed: 0 };
    let battlesDone = 0;
    let resultsClaimed = 0;
    let emptyWaitStreak = 0;
    let loggedFallbackTip = false;

    try {
      const enterRes = await helper.ensureInGame();
      if (enterRes && enterRes.entered) {
        addLog('success', '已自动从标题画面进入游戏主页');
      }

      addLog('info', `开始 ${catLabel} 挂机（模式：${modeLabel}，上限 ${maxBattles} 场）…`);

      while (battlesDone < maxBattles) {
        if (running.stopping) {
          addLog('warn', `已按请求停止 RAID 挂机（已参战 ${battlesDone} 场，领取结算 ${resultsClaimed} 场）`);
          break;
        }

        running.progressText = `正在扫描 ${catLabel} (${battlesDone}/${maxBattles})…`;
        pushRunning();

        const step = await helper.raidNextStep(opts, budgetState);
        if (!step) break;

        // Always account for any potions consumed during this step (even if join/host failed)
        if ((step.bpPotionsUsed || 0) > 0 || (step.apPotionsUsed || 0) > 0) {
          budgetState.bpPotionsUsed += step.bpPotionsUsed || 0;
          budgetState.apPotionsUsed += step.apPotionsUsed || 0;
          if (step.potionItems && step.potionItems.length > 0) {
            addLog('info', `自动补充药水：${step.potionItems.join('、')}`);
          }
        }

        if (step.fallbackTip && !loggedFallbackTip) {
          loggedFallbackTip = true;
          addLog('info', step.fallbackTip);
        }

        if (step.action === 'blocked') {
          addLog('warn', step.summary || 'RAID 条件不满足，已停止挂机');
          break;
        }

        if (step.action === 'claimed_results') {
          resultsClaimed += step.claimedCount || 0;
          addLog('success', `领取结算：${step.summary}`);
          pushSnapshot();
          await humanizedSleep(500, 1200);
          continue;
        }

        if (step.action === 'retry_claim') {
          await interruptibleSleep(350);
          continue;
        }

        if (step.action === 'waiting_rescue') {
          emptyWaitStreak++;
          if (emptyWaitStreak === 1 || emptyWaitStreak % 4 === 0) {
            addLog('info', step.summary);
          }
          running.progressText = `等待新救援房间（第 ${emptyWaitStreak} 次刷新）…`;
          pushRunning();
          await interruptibleSleep(3500);
          continue;
        }

        if (step.action === 'battle_started') {
          emptyWaitStreak = 0;

          addLog(
            'info',
            `[${battlesDone + 1}/${maxBattles}] 进入「${step.stageName}」${step.deckNote ? `（${step.deckNote}）` : ''}`
          );

          const battleOutcome = await waitForActiveBattle(step.stageName, 'RAID', {
            isEventRaid: Boolean(step.isEventRaid),
            raidAutoRescue: opts.raidAutoRescue !== false,
            raidRescueScope: 'all',
            raidSwitchTurn: opts.raidSwitchTurn,
          });

          if (battleOutcome.outcome === 'fatal_title') {
            addLog('error', `RAID 异常中止：${battleOutcome.reason || '游戏已返回标题画面'}`);
            postEvent('toast', { level: 'error', text: battleOutcome.reason || '游戏已返回标题画面，已安全停止' });
            break;
          }

          if (battleOutcome.outcome === 'stopped') {
            addLog('warn', `已按请求停止 RAID 挂机（当前场次「${step.stageName}」将继续在游戏内自动运行）`);
            break;
          }

          battlesDone++;
          pushSnapshot();

          if (battleOutcome.outcome === 'suspended_wipe') {
            addLog('warn', `「${step.stageName}」队伍全灭，已自动求援并切下一车`);
          } else if (battleOutcome.outcome === 'suspended_turn') {
            addLog(
              'success',
              `「${step.stageName}」已打满 ${opts.raidSwitchTurn} 回合（伤害 ${(battleOutcome.damage || 0).toLocaleString()}），切下一车`
            );
          } else if (battleOutcome.outcome === 'lose') {
            addLog('warn', `「${step.stageName}」讨伐超时或失败`);
          } else if (battleOutcome.outcome === 'not_in_battle') {
            addLog('warn', `「${step.stageName}」战斗状态异常退出（可能断线或已结束）`);
          } else {
            addLog('success', `讨伐完成：「${step.stageName}」（${battlesDone}/${maxBattles}）`);
          }

          await humanizedSleep(600, 1400);
        }
      }

      if (!running.stopping && battlesDone > 0) {
        try {
          const finalSweep = await helper.raidNextStep(
            { ...opts, claimOnly: true },
            budgetState
          );
          if (finalSweep && finalSweep.action === 'claimed_results') {
            resultsClaimed += finalSweep.claimedCount || 0;
            addLog('success', `收尾结算：${finalSweep.summary}`);
          }
        } catch {}
      }

      addLog(
        'success',
        `${catLabel} 挂机结束：参战 ${battlesDone} 场，领奖 ${resultsClaimed} 场（累计用药：RP×${budgetState.bpPotionsUsed} / AP×${budgetState.apPotionsUsed}）`
      );
    } catch (err) {
      addLog('error', `RAID 挂机异常中止：${err && err.message ? err.message : err}`);
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeQuestPush(cfg) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏标题/主页后再试');
      return;
    }

    const rawOpts = (cfg && cfg.options) || {};
    const opts = {
      pushTarget: rawOpts.pushTarget || 'main_normal',
      pushEventId: 0,
      pushMaxStages: Math.max(1, Math.min(100, Number(rawOpts.pushMaxStages) || 15)),
      pushDeckStrategy: rawOpts.pushDeckStrategy || 'counter',
      pushDeckId: Number(rawOpts.pushDeckId) || 0,
      pushUseApPotion: rawOpts.pushUseApPotion !== false,
      pushMaxApPotions: Math.max(1, Math.min(999, Number(rawOpts.pushMaxApPotions) || 10)),
    };

    const maxStages = opts.pushMaxStages;
    const modeLabel =
      opts.pushTarget === 'main_hard'
        ? '主线 HARD'
        : opts.pushTarget === 'event'
          ? '当前活动关卡'
          : '主线 NORMAL';

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'push';
    running.currentTask = 'push';
    running.progressText = `准备推进 ${modeLabel}（上限 ${maxStages} 战）…`;
    running.taskStatuses = {};
    pushRunning();

    const budgetState = { apPotionsUsed: 0 };
    let stagesCleared = 0;
    let storiesRead = 0;
    let storyGems = 0;

    try {
      const enterRes = await helper.ensureInGame();
      if (enterRes && enterRes.entered) {
        addLog('success', '已自动从标题画面进入游戏主页');
      }

      addLog('info', `开始自动推图：${modeLabel}（最多 ${maxStages} 战，自动跳过关联剧情）…`);

      while (stagesCleared < maxStages) {
        if (running.stopping) {
          addLog('warn', `已按请求停止推图（已通关 ${stagesCleared} 关，读完 ${storiesRead} 篇剧情）`);
          break;
        }

        running.progressText = `检索下一处未通关节点 (${stagesCleared}/${maxStages})…`;
        pushRunning();

        const step = await helper.pushNextQuestStep(opts, budgetState);
        if (!step || step.action === 'complete') {
          addLog('success', (step && step.summary) || `${modeLabel}已全部推进完成！`);
          break;
        }
        if (step.action === 'blocked') {
          addLog('warn', step.summary || '推图条件不足，已停止');
          break;
        }
        if (step.action === 'story') {
          storiesRead++;
          storyGems += step.gemsEarned || 0;
          const gemStr = step.gemsEarned ? `（+${step.gemsEarned} 神绊石）` : '';
          addLog('success', `自动完成剧情：「${step.title}」${gemStr}`);
          pushSnapshot();
          await humanizedSleep(500, 1200);
          continue;
        }
        if (step.action === 'battle_started') {
          budgetState.apPotionsUsed += step.apPotionsUsed || 0;
          if (step.apPotionsUsed > 0) {
            addLog('info', `自动补充体力：${(step.potionItems || []).join('、')}`);
          }
          addLog('info', `[${stagesCleared + 1}/${maxStages}] 出击「${step.stageName}」`);

          const battleOutcome = await waitForActiveBattle(step.stageName, 'QUEST_TOP', {});
          pushSnapshot();

          if (battleOutcome.outcome === 'fatal_title') {
            addLog('error', `自动推图异常中止：${battleOutcome.reason || '游戏已返回标题画面'}`);
            postEvent('toast', { level: 'error', text: battleOutcome.reason || '游戏已返回标题画面，已安全停止' });
            break;
          }
          if (battleOutcome.outcome === 'stopped') {
            addLog('warn', `已按请求停止自动推图（当前关卡「${step.stageName}」已停止监控）`);
            break;
          }
          if (battleOutcome.outcome === 'lose') {
            addLog('error', `关卡「${step.stageName}」战斗失败（未消耗神绊石复活），已安全停止`);
            break;
          }
          if (battleOutcome.outcome === 'not_in_battle') {
            addLog('warn', `关卡「${step.stageName}」战斗异常退出（可能断线或弹窗中断），已安全停止且未计入通关`);
            break;
          }
          stagesCleared++;
          addLog('success', `通关「${step.stageName}」（${stagesCleared}/${maxStages}）`);
          await humanizedSleep(600, 1400);
        }
      }

      if (stagesCleared > 0 || storiesRead > 0) {
        const gemNote = storyGems > 0 ? `，剧情领石 +${storyGems}` : '';
        addLog('success', `推图结束：共通关 ${stagesCleared} 场战斗、完成 ${storiesRead} 篇剧情${gemNote}`);
      }
    } catch (err) {
      addLog('error', `自动推图异常中止：${err && err.message ? err.message : err}`);
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeStoryMining(cfg) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止当前任务');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请等待进入游戏标题/主页后再试');
      return;
    }

    const rawOpts = (cfg && cfg.options) || {};
    const limit = Math.max(1, Math.min(100, Number(rawOpts.miningLimit) || 25));
    const categories = ['character', 'summon', 'main', 'side', 'event'];

    running.active = true;
    running.stopping = false;
    if (typeof helper.clearStop === 'function') helper.clearStop();
    running.mode = 'mining';
    running.currentTask = 'mining';
    running.progressText = '正在扫描未读剧情…';
    running.taskStatuses = {};
    pushRunning();

    let mined = 0;
    let totalGems = 0;

    try {
      const enterRes = await helper.ensureInGame();
      if (enterRes && enterRes.entered) {
        addLog('success', '已自动从标题画面进入游戏主页');
      }

      const scan = await helper.scanUnreadStories({ categories, sync: true });
      const totalAvail = (scan && scan.total) || 0;
      const skippedAdult = (scan && scan.skippedAdult) || 0;
      if (totalAvail <= 0) {
        if (skippedAdult > 0) {
          addLog('skip', `当前无可挖普通剧情（另有 ${skippedAdult} 篇受限剧情已自动跳过）`);
        } else {
          addLog('skip', '当前暂无未读剧情可挖矿（若图鉴仍有红点，可能为未达等级/前置条件或皮肤/语音红点）');
        }
        return;
      }

      const target = Math.min(limit, totalAvail);
      const adultHint = skippedAdult > 0 ? `（另有 ${skippedAdult} 篇 R18 剧情已自动跳过）` : '';
      addLog('info', `发现 ${totalAvail} 篇未读剧情，本次计划挖取 ${target} 篇${adultHint}…`);

      const attemptedStoryIds = [];
      while (mined < target) {
        if (running.stopping) {
          addLog('warn', `已按请求停止挖矿（已读 ${mined} 篇，累计 +${totalGems} 神绊石）`);
          break;
        }
        running.progressText = `正在挖未读剧情 (${mined + 1}/${target})…`;
        pushRunning();

        const step = await helper.mineNextStory({ categories, syncFirst: false, excludeStoryIds: attemptedStoryIds });
        if (!step || step.done === true) {
          addLog('success', '所有可挖未读剧情已全部读完！');
          break;
        }
        if (step.storyId !== undefined && step.storyId !== null) {
          attemptedStoryIds.push(String(step.storyId));
        }
        mined++;
        totalGems += step.gemsEarned || 0;
        const gemStr = step.gemsEarned ? ` +${step.gemsEarned} 石` : '';
        addLog('success', `[${mined}/${target}] ${step.title || '剧情'}${gemStr}`);
        pushSnapshot();
        await humanizedSleep(400, 1000);
      }

      addLog('success', `未读剧情挖矿完成：共读 ${mined} 篇，累计获得 +${totalGems} 神绊石！`);
    } catch (err) {
      addLog('error', `剧情挖矿异常中止：${err && err.message ? err.message : err}`);
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  async function executeDeckAction(kind, opts) {
    if (running.active) {
      addLog('warn', '已有任务在运行中，请先停止后再配队');
      return;
    }
    const helper = getHelper();
    if (!helper) {
      addLog('error', '游戏引擎尚未就绪，请先进入游戏主页');
      return;
    }
    const damageType = opts && (opts.damageType === 'physical' || opts.damageType === 'magic')
      ? opts.damageType
      : 'auto';
    const typeNote = damageType === 'physical' ? '（物理优先）' : damageType === 'magic' ? '（魔法优先）' : '';
    const label =
      kind === 'event'
        ? '组建活动加成队'
        : kind === 'upgradeMain'
          ? '一键升级目标编队'
          : kind === 'single'
            ? `单队智能配队${typeNote}`
            : `一键六属性配队${typeNote}`;
    running.active = true;
    running.stopping = false;
    running.mode = 'deck';
    running.currentTask = kind;
    running.progressText = `正在执行：${label}…`;
    pushRunning();
    try {
      await helper.ensureInGame();
      const snap = helper.getSnapshot();
      const decks = (snap && Array.isArray(snap.decks) && snap.decks) || [];
      const selectedDeckId = Number((opts && opts.deckStartId) || 0);
      const fallbackDeckId =
        (snap && snap.player && Number(snap.player.mainDeckId || 0)) ||
        (decks[0] && Number(decks[0].id || 0)) ||
        0;
      const targetDeckId = selectedDeckId || fallbackDeckId;

      const formatSlotTag = (deckId) => {
        const idx = decks.findIndex((d) => Number(d.id) === Number(deckId));
        if (idx < 0) return '';
        const grp = Math.floor(idx / 10) + 1;
        const pos = (idx % 10) + 1;
        return `GROUP ${grp} 部队${pos}`;
      };

      addLog('info', `开始执行：${label}…`);
      let res = null;
      let locNote = '';
      if (kind === 'event') {
        if (!targetDeckId) throw new Error('未能读取目标编队 ID');
        locNote = formatSlotTag(targetDeckId);
        res = await helper.buildEventBoostDeck({ deckId: targetDeckId });
      } else if (kind === 'upgradeMain') {
        if (!targetDeckId) throw new Error('未能读取目标编队 ID');
        locNote = formatSlotTag(targetDeckId);
        res = await helper.upgradeAndForgeDeck({
          deckId: targetDeckId,
          autoOrganizeFirst: false,
          upgradeChars: true,
          upgradeCharAbilities: Boolean(opts && opts.upgradeCharAbilities),
          upgradeSummons: true,
          upgradeEquips: true,
          forgeRings: false,
        });
      } else if (kind === 'single') {
        if (!targetDeckId) throw new Error('未能读取目标编队 ID');
        locNote = formatSlotTag(targetDeckId);
        const attr = Number((opts && opts.deckAttr) || 0);
        res = await helper.autoOrganizeDeck({
          deckId: targetDeckId,
          attributes: attr > 0 ? [attr] : [],
          damageType,
          unitTypes: [1, 2, 3],
        });
      } else {
        const startId = selectedDeckId || (decks[0] && Number(decks[0].id || 0)) || 0;
        const startIdx = Math.max(0, decks.findIndex((d) => Number(d.id) === startId));
        const endIdx = startIdx + 5;
        const g1 = Math.floor(startIdx / 10) + 1;
        const p1 = (startIdx % 10) + 1;
        const g2 = Math.floor(endIdx / 10) + 1;
        const p2 = (endIdx % 10) + 1;
        locNote = g1 === g2 ? `GROUP ${g1} 部队${p1}~${p2}` : `GROUP ${g1} 部队${p1} ~ GROUP ${g2} 部队${p2}`;
        res = await helper.autoOrganizeSixAttrDecks({ startDeckId: startId, damageType });
      }
      const rawSummary = (res && res.summary) || `${label}完成！`;
      const summary = locNote ? `【已保存至 ${locNote}】${rawSummary}` : rawSummary;
      addLog('success', summary);
      postEvent('toast', { level: 'success', text: summary });
    } catch (err) {
      const msg = `${label}失败：${err && err.message ? err.message : err}`;
      addLog('error', msg);
      postEvent('toast', { level: 'error', text: msg });
    } finally {
      running.active = false;
      running.stopping = false;
      running.mode = null;
      running.currentTask = null;
      running.progressText = '';
      pushSnapshot();
      pushRunning();
    }
  }

  function handleCommand(cmd) {
    if (!cmd || !cmd.action) return;
    switch (cmd.action) {
      case 'runDaily':
        executeDaily(cmd.config || {});
        break;
      case 'runRaid':
        executeRaid(cmd.config || {});
        break;
      case 'runPush':
        executeQuestPush(cmd.config || {});
        break;
      case 'runMining':
        executeStoryMining(cmd.config || {});
        break;
      case 'deckSixAttrs':
        executeDeckAction('six', cmd.options || {});
        break;
      case 'deckSingle':
        executeDeckAction('single', cmd.options || {});
        break;
      case 'deckEventBoost':
        executeDeckAction('event', cmd.options || {});
        break;
      case 'deckUpgradeMain':
        executeDeckAction('upgradeMain', cmd.options || {});
        break;
      case 'setPowerSaver':
        applyPowerSaver(Boolean(cmd.enabled));
        addLog('info', cmd.enabled ? '已开启挂机省电模式（15 FPS 降发热）' : '已恢复 60 FPS 流畅模式');
        break;
      case 'setI18n':
        applyI18n(Boolean(cmd.enabled));
        addLog('info', cmd.enabled ? '已开启游戏界面离线中文汉化' : '已关闭游戏界面中文汉化');
        break;
      case 'stop':
        if (running.active) {
          running.stopping = true;
          const hStop = getHelper();
          if (hStop && typeof hStop.requestStop === 'function') {
            try { hStop.requestStop(); } catch {}
          }
          running.progressText = '正在安全停止当前任务…';
          pushRunning();
          addLog('warn', '收到停止指令，已阻断后续请求，将在当前在途步骤完成后安全停止…');
        }
        break;
      case 'teleport': {
        if (running.active) {
          addLog('warn', '自动化任务正在运行中，请先停止后再使用场景快捷直达');
          postEvent('toast', { level: 'warn', text: '任务运行中，请先停止后再传送' });
          break;
        }
        const helper = getHelper();
        const target = String(cmd.target || 'HOME');
        if (helper && typeof helper.navigateTo === 'function') {
          helper.navigateTo(target).then(() => {
            addLog('info', `已传送至：${target}`);
            pushSnapshot();
          }).catch((e) => {
            addLog('warn', `传送失败：${e && e.message ? e.message : e}`);
          });
        }
        break;
      }
      case 'goHome': {
        if (running.active) {
          addLog('warn', '自动化任务正在运行中，请先停止后再切回主页');
          break;
        }
        const helper = getHelper();
        if (helper && typeof helper.navigateTo === 'function') {
          helper.navigateTo('HOME').then(() => {
            addLog('info', '已尝试切回游戏主页');
            pushSnapshot();
          }).catch(() => {});
        }
        break;
      }
      case 'refreshSnapshot':
        pushSnapshot();
        pushRunning();
        break;
      case 'fitCanvas':
        applyInnerPureCanvas();
        break;
      default:
        break;
    }
  }

  // Command poller (only active inside a real Cocos game frame)
  setInterval(() => {
    try {
      if (!hasCocosRuntimeOrDom()) return;
      const b = bridge();
      if (!b || typeof b.pollCommand !== 'function') return;
      for (let i = 0; i < 5; i++) {
        const raw = b.pollCommand();
        if (!raw) break;
        const cmd = JSON.parse(raw);
        handleCommand(cmd);
      }
    } catch {}
  }, 350);

  setInterval(() => pushSnapshot(), 2500);
  setInterval(() => {
    if (hasCocosRuntimeOrDom()) applyInnerPureCanvas();
  }, 1500);
  window.addEventListener('resize', () => applyInnerPureCanvas());
  window.addEventListener('scroll', () => {
    try {
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0);
    } catch {}
  }, { passive: true });
  // Prevent dragging black margins from scrolling the game viewport away on mobile WebView
  if (document && typeof document.addEventListener === 'function') {
    document.addEventListener('touchmove', (e) => {
      try {
        const t = e && e.target;
        if (!t || (t.id !== 'GameCanvas' && t.tagName !== 'CANVAS')) {
          if (e.cancelable) e.preventDefault();
        }
      } catch {}
    }, { passive: false });
  }

  // Initial bootstrap & auto-apply saved offline i18n
  setTimeout(() => {
    if (!hasCocosRuntimeOrDom()) return;
    applyInnerPureCanvas();
    try {
      const b = bridge();
      if (b && typeof b.getSavedConfig === 'function') {
        const saved = JSON.parse(b.getSavedConfig() || '{}');
        if (saved && saved.cnPatchEnabled) {
          applyI18n(true);
        }
        if (saved && saved.powerSaverMode) {
          applyPowerSaver(true);
        }
      }
    } catch {}
    pushSnapshot();
    pushRunning();
    addLog('success', '神绊双服安卓引擎已就绪（日服 DMM/FANZA + 台服 EROLABS 统一内核 · RAID 容错 + 推图结算增强 + 急停穿透已启用）');
  }, 900);
})();
