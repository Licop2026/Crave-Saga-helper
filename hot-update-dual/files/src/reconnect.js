'use strict';

// One limiter per slot. Deadlines also cover a bridge call that never settles.
const HOUR = 3600000;
const MAX_RECOVERY = 600000;

function watchdog(now = Date.now()) {
  let progress = now, signature = '', loading = null, stallSince = null, battleFrames = 0;
  return (poll, lastResponse, at = Date.now()) => {
    const state = poll?.state || 'loading';
    if (state === 'loading' || state === 'loading_battle' || state === 'transitioning') {
      battleFrames = 0;
      stallSince = null;
      loading ??= at;
      if (at - loading >= 120000) return '加载停滞超过 120 秒';
    } else if (state === 'losing' || state === 'retrying_network') {
      battleFrames = 0;
      stallSince ??= at;
      if (at - stallSince >= 90000) return '战斗结算或网络重连停滞超过 90 秒';
    } else if (
      state === 'fighting' ||
      state === 'settling' ||
      state === 'ended' ||
      state === 'win' ||
      state === 'lose' ||
      state === 'suspended_wipe' ||
      state === 'suspended_turn'
    ) {
      stallSince = null;
      battleFrames += 1;
      // Require sustained non-loading battle progress rather than resetting on single-frame flicker
      if (battleFrames >= 2) loading = null;
    } else {
      battleFrames = 0;
      stallSince = null;
    }
    const next = [state, poll?.wave, poll?.turn, poll?.bossHpPct].join('/');
    if (signature !== next) {
      signature = next;
      progress = at;
    }
    // Unchanged battle AND silent transport, including a 15 second grace period.
    if (state === 'fighting' && at - Math.max(progress, lastResponse || 0) >= 315000) {
      return '战斗与网络连续 315 秒无进展';
    }
    return '';
  };
}

function bounded(work, ms, signal, label) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason || new Error('重连已停止'));
    let done = false;
    const abort = () => finish(reject, signal.reason || new Error('重连已停止'));
    const timer = setTimeout(() => finish(reject, new Error(label + '超时，已停止等待')), Math.max(1, ms));
    function finish(fn, value) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      fn(value);
    }
    signal?.addEventListener('abort', abort, {once:true});
    Promise.resolve().then(() => !done && work()).then(v => finish(resolve, v), e => finish(reject, e));
  });
}

async function recover(slot, io) {
  if (slot.reconnecting) throw new Error('当前窗口已在重连');
  const now = io.now || Date.now;
  const start = now();
  const end = Math.min(start + MAX_RECOVERY, io.deadline || Infinity);
  const check = () => {
    io.check();
    if (now() >= end) throw new Error('重连已到时限，请手动核对战况');
  };
  const run = (fn, limit, label) => bounded(() => {
    check();
    return fn();
  }, Math.min(limit, end - now()), io.signal, label);
  const maxAttempts = Math.max(1, Math.floor(Number(io.maxAttempts) || 3));
  slot.reconnecting = true;
  try {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      check();
      slot.reloads = (slot.reloads || []).filter(t => now() - t < HOUR);
      if (slot.reloads.length >= 5) throw new Error('本账号一小时内已刷新 5 次，暂停自动重连');
      slot.reloads.push(now());
      io.reload(attempt);
      const until = Math.min(end, now() + 120000);
      let ready = false;
      let transientErrors = 0;
      let nextReport = now() + 15000;
      while (now() < until) {
        await io.wait(Math.min(2000, Math.max(1, until - now())));
        check();
        let state;
        try {
          state = await run(io.probe, 12000, '重连页面检查');
        } catch (err) {
          check();
          if (io.signal?.aborted) throw err;
          transientErrors += 1;
          ready = false;
          if (transientErrors >= 6) break;
          if (now() >= nextReport) {
            io.report(Math.floor((now()-start)/1000));
            nextReport = now()+15000;
          }
          continue;
        }
        check();
        if (state && typeof state === 'object') transientErrors = 0;
        if (ready && state?.status === 'ready') {
          const expiresAt = Math.min(end, now() + 35000);
          const result = await run(() => io.reconcile(expiresAt), 35000, '核实原战斗');
          check();
          if (result?.status !== 'ready' && result?.status !== 'resumed' && result?.status !== 'ended') {
            throw new Error(result?.reason || '原任务状态不明，禁止重复入场');
          }
          return result.status;
        }
        ready = state?.status === 'ready';
        if (state?.status === 'blocked') throw new Error(state.reason || '需要手动处理游戏提示');
        if (now() >= nextReport) {
          io.report(Math.floor((now()-start)/1000));
          nextReport = now()+15000;
        }
      }
    }
    throw new Error(`连续 ${maxAttempts} 次刷新未恢复，已停止挂机`);
  } finally {
    slot.reconnecting = false;
  }
}

module.exports = { watchdog, bounded, recover, controller: () => new AbortController() };
