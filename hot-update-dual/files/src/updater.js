'use strict';

const { app, net, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Dual-server edition shares the GitHub repo with JP/TW using strictly isolated `hot-update-dual` path
const GITHUB_REPO = 'Licop2026/Crave-Saga-helper';
const HOT_UPDATE_SUBDIR = 'hot-update-dual';
const EXPECTED_MANIFEST_REGION = 'dual';
const DUAL_UPDATE_PUBLIC_KEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAfjkkvidajk+N7u5ktRbJlzlEEtobHaKrYFL+SuPTT1U=',
  '-----END PUBLIC KEY-----',
].join('\n');
const GITHUB_RELEASES_URL = GITHUB_REPO ? `https://github.com/${GITHUB_REPO}/releases` : '';
const UPDATE_SOURCES = GITHUB_REPO
  ? [
      {
        name: 'GitHub Raw (Dual)',
        baseUrl: `https://raw.githubusercontent.com/${GITHUB_REPO}/main/${HOT_UPDATE_SUBDIR}`,
      },
      {
        name: 'jsDelivr CDN (Dual)',
        baseUrl: `https://cdn.jsdelivr.net/gh/${GITHUB_REPO}@main/${HOT_UPDATE_SUBDIR}`,
      },
    ]
  : [];

function verifyDualManifestSignature(rawBuf, sigText, publicKeyPem = DUAL_UPDATE_PUBLIC_KEY) {
  try {
    if (!Buffer.isBuffer(rawBuf) || !rawBuf.length) return false;
    const cleanSig = String(sigText || '').trim();
    if (!cleanSig) return false;
    const sigBuf = Buffer.from(cleanSig, 'base64');
    if (sigBuf.length !== 64) return false;
    return crypto.verify(null, rawBuf, publicKeyPem, sigBuf);
  } catch {
    return false;
  }
}

function validateManifestPayload(manifest) {
  if (!manifest || typeof manifest !== 'object') return '清单格式无效';
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) return '清单缺少版本号';
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) return '清单文件列表无效';
  if (manifest.region !== EXPECTED_MANIFEST_REGION) {
    return `清单通道不匹配（期望 ${EXPECTED_MANIFEST_REGION}，实际 ${String(manifest.region || '未指定')}）`;
  }
  return null;
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function parseSemver(ver) {
  const clean = String(ver || '0.0.0').trim().replace(/^v/i, '').split('-')[0];
  const parts = clean.split('.').map((n) => {
    const parsed = parseInt(n, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  });
  return [parts[0] || 0, parts[1] || 0, parts[2] || 0];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isSafeRelPath(relPath) {
  if (typeof relPath !== 'string' || !relPath) return false;
  if (relPath.startsWith('/') || relPath.startsWith('\\') || relPath.includes('..')) return false;
  return /^(package\.json|src\/[a-zA-Z0-9._/-]+)$/.test(relPath);
}

function getRuntimeInfo() {
  if (global.__CS_HELPER_RUNTIME__) {
    return global.__CS_HELPER_RUNTIME__;
  }
  const bundledAppDir = path.join(__dirname, '..');
  const pkg = readJsonSafe(path.join(bundledAppDir, 'package.json')) || {};
  const ver = pkg.version || '1.0.0';
  const hotUpdateRoot = path.join(app.getPath('userData'), 'hot-update');
  return {
    mode: 'bundled',
    version: ver,
    bundledVersion: ver,
    appDir: bundledAppDir,
    bundledAppDir,
    hotUpdateRoot,
    activeJsonPath: path.join(hotUpdateRoot, 'active.json'),
    fallbackReason: null,
  };
}

function markRuntimeHealthy() {
  const rt = getRuntimeInfo();
  if (rt.mode !== 'hot' || !rt.activeJsonPath) return;
  const active = readJsonSafe(rt.activeJsonPath);
  if (!active) return;
  if (active.bootFailures || active.pendingVerify) {
    try {
      writeJsonAtomic(rt.activeJsonPath, {
        ...active,
        bootFailures: 0,
        pendingVerify: false,
        verifiedAt: Date.now(),
      });
    } catch {}
  }
}

function createUpdater({ getNetworkSession, canSafelyRestart, onStateChange, onLog }) {
  const runtime = getRuntimeInfo();

  const state = {
    repo: GITHUB_REPO,
    releasesUrl: GITHUB_RELEASES_URL,
    currentVersion: runtime.version,
    bundledVersion: runtime.bundledVersion,
    runtimeMode: runtime.mode, // 'bundled' | 'hot'
    status: 'idle', // 'idle' | 'checking' | 'available' | 'up-to-date' | 'downloading' | 'ready' | 'full-required' | 'error'
    latestVersion: null,
    minAppVersion: null,
    publishedAt: null,
    notes: [],
    sourceName: '',
    progress: { done: 0, total: 0, percent: 0, text: '' },
    error: '',
    checkedAt: 0,
  };

  let latestManifest = null;
  let latestManifestRawBuf = null;
  let latestManifestSig = '';
  let latestSourceBaseUrl = '';
  let activeJob = false;
  const isHardened = Boolean(global.__CS_VAULT__ && global.__CS_VAULT__.hardened);

  function emit() {
    if (typeof onStateChange === 'function') {
      onStateChange(getPublicState());
    }
  }

  function log(level, text) {
    if (typeof onLog === 'function') {
      onLog(level, text);
    }
  }

  function getPublicState() {
    return {
      ...state,
      notes: Array.isArray(state.notes) ? [...state.notes] : [],
      progress: { ...state.progress },
    };
  }

  async function fetchWithTimeout(url, timeoutMs = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const targetSession = typeof getNetworkSession === 'function' ? getNetworkSession() : undefined;
      const opts = {
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal,
        headers: {
          'User-Agent': `Crave-Saga-Helper/${state.currentVersion}`,
          'Cache-Control': 'no-cache',
        },
      };
      if (targetSession) opts.session = targetSession;
      const res = await net.fetch(url, opts);
      return res;
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchManifestFromSources() {
    const errors = [];
    for (const src of UPDATE_SOURCES) {
      const ts = Date.now();
      const url = `${src.baseUrl}/manifest.json?t=${ts}`;
      try {
        const res = await fetchWithTimeout(url, 12000);
        if (!res.ok) {
          errors.push(`${src.name}: HTTP ${res.status}`);
          continue;
        }
        const rawBuf = Buffer.from(await res.arrayBuffer());
        const sigUrl = `${src.baseUrl}/manifest.sig?t=${ts}`;
        const sigRes = await fetchWithTimeout(sigUrl, 12000);
        if (!sigRes.ok) {
          errors.push(`${src.name}: 缺少更新数字签名（HTTP ${sigRes.status}）`);
          continue;
        }
        const sigText = (await sigRes.text()).trim();
        const sigOk = isHardened
          ? Boolean(
              global.__CS_VAULT__ &&
                typeof global.__CS_VAULT__.verifySignature === 'function' &&
                global.__CS_VAULT__.verifySignature(rawBuf, sigText)
            )
          : verifyDualManifestSignature(rawBuf, sigText);
        if (!sigOk) {
          errors.push(`${src.name}: Ed25519 数字签名校验失败`);
          continue;
        }
        const manifest = JSON.parse(rawBuf.toString('utf8'));
        const invalidReason = validateManifestPayload(manifest);
        if (invalidReason) {
          errors.push(`${src.name}: ${invalidReason}`);
          continue;
        }
        return { manifest, rawBuf, sigText, source: src };
      } catch (err) {
        const msg = err && err.name === 'AbortError' ? '请求超时' : (err && err.message) || String(err);
        errors.push(`${src.name}: ${msg}`);
      }
    }
    throw new Error(errors.join('；'));
  }

  function applyLatestManifestState({ manifest, rawBuf, sigText, source }) {
    latestManifest = manifest;
    latestManifestRawBuf = rawBuf;
    latestManifestSig = sigText;
    latestSourceBaseUrl = source.baseUrl;
    state.checkedAt = Date.now();
    state.latestVersion = String(manifest.version).trim().replace(/^v/i, '');
    state.minAppVersion = manifest.minAppVersion ? String(manifest.minAppVersion).trim().replace(/^v/i, '') : null;
    state.publishedAt = manifest.publishedAt || null;
    state.notes = Array.isArray(manifest.notes) ? manifest.notes.map(String) : [];
    state.sourceName = source.name;
  }

  async function downloadVerifiedFile(relPath, expectedHash, version) {
    // Fast path: reuse identical local file if SHA-256 already matches!
    const localCandidate = path.join(runtime.appDir, relPath);
    if (fs.existsSync(localCandidate)) {
      const localBuf = fs.readFileSync(localCandidate);
      if (sha256Buffer(localBuf).toLowerCase() === String(expectedHash).toLowerCase()) {
        return { ok: true, buf: localBuf, reusedLocal: true };
      }
    }

    const primary = UPDATE_SOURCES.find((s) => s.baseUrl === latestSourceBaseUrl);
    const orderedSources = primary
      ? [primary, ...UPDATE_SOURCES.filter((s) => s.baseUrl !== latestSourceBaseUrl)]
      : [...UPDATE_SOURCES];

    let hashMismatch = false;
    let notFound = false;
    const errors = [];

    for (const src of orderedSources) {
      const fileUrl = `${src.baseUrl}/files/${relPath}?v=${encodeURIComponent(version)}&t=${Date.now()}`;
      try {
        const res = await fetchWithTimeout(fileUrl, 20000);
        if (!res.ok) {
          if (res.status === 404) notFound = true;
          errors.push(`${src.name}: HTTP ${res.status}`);
          continue;
        }
        const buf = Buffer.from(await res.arrayBuffer());
        const actualHash = sha256Buffer(buf);
        if (actualHash.toLowerCase() !== String(expectedHash).toLowerCase()) {
          hashMismatch = true;
          errors.push(`${src.name}: SHA-256 不匹配`);
          continue;
        }
        if (primary && src.baseUrl !== primary.baseUrl) {
          log('info', `文件 ${relPath} 通过备用源 ${src.name} 校验下载成功`);
        }
        return { ok: true, buf, sourceName: src.name };
      } catch (err) {
        const msg = err && err.name === 'AbortError' ? '请求超时' : (err && err.message) || String(err);
        errors.push(`${src.name}: ${msg}`);
      }
    }

    if (hashMismatch) {
      return {
        ok: false,
        hashMismatch: true,
        notFound,
        error: `文件校验失败（SHA-256 不匹配）：${relPath}（可能刚发布新版本或 CDN 缓存同步中，请稍候点击「检查更新」重试）`,
      };
    }
    return {
      ok: false,
      hashMismatch: false,
      notFound,
      error: `下载 ${relPath} 失败（${errors.join('；')}）`,
    };
  }

  async function checkForUpdates({ silent = false } = {}) {
    if (!UPDATE_SOURCES.length) {
      state.status = 'up-to-date';
      state.error = '';
      state.progress = { done: 0, total: 0, percent: 0, text: '双服版暂未配置在线热更源' };
      emit();
      return { ok: true, hasUpdate: false, status: 'up-to-date', version: state.currentVersion, state: getPublicState() };
    }
    if (activeJob) {
      return { ok: false, error: '正在检查或下载更新，请稍候' };
    }
    activeJob = true;
    state.status = 'checking';
    state.error = '';
    state.progress = { done: 0, total: 0, percent: 0, text: '正在连接 GitHub 检查热更新…' };
    emit();

    try {
      const fresh = await fetchManifestFromSources();
      applyLatestManifestState(fresh);
      const { manifest, source } = fresh;

      const cmp = compareSemver(state.latestVersion, state.currentVersion);
      if (cmp <= 0) {
        state.status = 'up-to-date';
        state.progress = { done: 0, total: 0, percent: 100, text: `当前已是最新版本 v${state.currentVersion}` };
        if (!silent) {
          log('info', `检查更新完成：当前 v${state.currentVersion} 已是最新版本（来源：${source.name}）`);
        }
        emit();
        return { ok: true, hasUpdate: false, state: getPublicState() };
      }

      if (state.minAppVersion && compareSemver(state.bundledVersion, state.minAppVersion) < 0) {
        state.status = 'full-required';
        state.progress = {
          done: 0,
          total: 0,
          percent: 0,
          text: `新版本 v${state.latestVersion} 需要完整安装包（当前壳子 v${state.bundledVersion} < 最低要求 v${state.minAppVersion}）`,
        };
        log('warn', `发现新版本 v${state.latestVersion}，本次更新需前往 GitHub Releases 下载完整包`);
        emit();
        return { ok: true, hasUpdate: true, fullRequired: true, state: getPublicState() };
      }

      state.status = 'available';
      state.progress = {
        done: 0,
        total: Object.keys(manifest.files).length,
        percent: 0,
        text: `发现新版本 v${state.latestVersion}（热更新）`,
      };
      log('success', `发现热更新版本 v${state.latestVersion}（当前 v${state.currentVersion}），点击顶栏版本按钮即可一键更新`);
      emit();
      return { ok: true, hasUpdate: true, state: getPublicState() };
    } catch (err) {
      const msg = (err && err.message) || String(err);
      state.checkedAt = Date.now();
      if (silent) {
        state.status = 'idle';
        state.error = '';
        state.progress = { done: 0, total: 0, percent: 0, text: '' };
      } else {
        state.status = 'error';
        state.error = msg;
        state.progress = { done: 0, total: 0, percent: 0, text: `检查更新失败：${msg}` };
        log('warn', `检查热更新失败：${msg}`);
      }
      emit();
      return { ok: false, error: msg, state: getPublicState() };
    } finally {
      activeJob = false;
    }
  }

  function cleanupOldVersions(keepDirName) {
    try {
      if (!fs.existsSync(runtime.hotUpdateRoot)) return;
      for (const name of fs.readdirSync(runtime.hotUpdateRoot)) {
        if (name === 'active.json' || name === keepDirName) continue;
        if (name.startsWith('v') || name.startsWith('staging-')) {
          fs.rmSync(path.join(runtime.hotUpdateRoot, name), { recursive: true, force: true });
        }
      }
    } catch {}
  }

  async function downloadAndApplyUpdate() {
    if (activeJob) {
      return { ok: false, error: '已有更新任务正在进行中' };
    }
    if (!latestManifest || !latestSourceBaseUrl) {
      const checkRes = await checkForUpdates({ silent: false });
      if (!checkRes.ok || !checkRes.hasUpdate || checkRes.fullRequired) {
        return checkRes;
      }
    }
    if (state.status === 'full-required') {
      return { ok: false, error: '当前版本需要下载完整安装包' };
    }

    activeJob = true;
    state.status = 'downloading';
    state.error = '';
    let stagingDir = '';
    let manifestRefreshed = false;

    try {
      while (true) {
        const version = String(latestManifest.version).trim().replace(/^v/i, '');
        const entries = Object.entries(latestManifest.files || {});
        if (entries.length === 0 || (!latestManifest.files['src/main.csbin'] && !latestManifest.files['src/main.js'])) {
          throw new Error('远端更新清单缺少核心入口文件');
        }
        if (state.minAppVersion && compareSemver(state.bundledVersion, state.minAppVersion) < 0) {
          state.status = 'full-required';
          state.progress = {
            done: 0,
            total: 0,
            percent: 0,
            text: `新版本 v${version} 需要完整安装包（当前壳子 v${state.bundledVersion} < 最低要求 v${state.minAppVersion}）`,
          };
          emit();
          return { ok: false, fullRequired: true, error: '当前版本需要下载完整安装包', state: getPublicState() };
        }

        state.progress = { done: 0, total: entries.length, percent: 0, text: `正在下载热更新 v${version}…` };
        emit();

        stagingDir = path.join(runtime.hotUpdateRoot, `staging-v${version}-${Date.now()}`);
        const finalDirName = `v${version}`;
        const finalDir = path.join(runtime.hotUpdateRoot, finalDirName);
        fs.mkdirSync(stagingDir, { recursive: true });

        let done = 0;
        let shouldRestartWithFreshManifest = false;

        for (const [relPath, meta] of entries) {
          if (!isSafeRelPath(relPath)) {
            throw new Error(`更新清单包含非法路径：${relPath}`);
          }
          const expectedHash = typeof meta === 'string' ? meta : meta && meta.sha256;
          if (!expectedHash) {
            throw new Error(`文件缺少 SHA-256 校验值：${relPath}`);
          }

          const fileRes = await downloadVerifiedFile(relPath, expectedHash, version);
          if (!fileRes.ok) {
            if ((fileRes.hashMismatch || fileRes.notFound) && !manifestRefreshed) {
              manifestRefreshed = true;
              try {
                fs.rmSync(stagingDir, { recursive: true, force: true });
              } catch {}
              stagingDir = '';
              state.progress = {
                done: 0,
                total: entries.length,
                percent: 0,
                text: '检测到远端热更版本已刷新，正在重新获取最新清单…',
              };
              emit();
              log('warn', `下载 ${relPath} 校验未匹配，正在自动重新拉取最新热更清单重试…`);

              let fresh = null;
              try {
                fresh = await fetchManifestFromSources();
              } catch {}

              if (fresh) {
                const newMeta = fresh.manifest.files && fresh.manifest.files[relPath];
                const newHash = typeof newMeta === 'string' ? newMeta : newMeta && newMeta.sha256;
                const changed =
                  String(fresh.manifest.version).trim().replace(/^v/i, '') !== version ||
                  String(newHash || '').toLowerCase() !== String(expectedHash).toLowerCase() ||
                  fresh.source.baseUrl !== latestSourceBaseUrl;
                if (changed) {
                  applyLatestManifestState(fresh);
                  if (compareSemver(state.latestVersion, state.currentVersion) <= 0) {
                    state.status = 'up-to-date';
                    state.progress = { done: 0, total: 0, percent: 100, text: `当前已是最新版本 v${state.currentVersion}` };
                    emit();
                    return { ok: true, hasUpdate: false, version: state.currentVersion, state: getPublicState() };
                  }
                  log('info', `已自动刷新至最新热更清单 v${state.latestVersion}（来源：${fresh.source.name}），开始重新下载…`);
                  shouldRestartWithFreshManifest = true;
                  break;
                }
              }
            }
            throw new Error(fileRes.error);
          }

          const outPath = path.join(stagingDir, relPath);
          fs.mkdirSync(path.dirname(outPath), { recursive: true });
          fs.writeFileSync(outPath, fileRes.buf);

          done += 1;
          const percent = Math.round((done / entries.length) * 100);
          state.progress = {
            done,
            total: entries.length,
            percent,
            text: `正在下载并校验热更文件 (${done}/${entries.length})…`,
          };
          emit();
        }

        if (shouldRestartWithFreshManifest) {
          continue;
        }

        if (latestManifestRawBuf) {
          fs.writeFileSync(path.join(stagingDir, 'manifest.json'), latestManifestRawBuf);
        } else {
          writeJsonAtomic(path.join(stagingDir, 'manifest.json'), latestManifest);
        }
        if (latestManifestSig) {
          fs.writeFileSync(path.join(stagingDir, 'manifest.sig'), `${latestManifestSig}\n`, 'utf8');
        }

        fs.rmSync(finalDir, { recursive: true, force: true });
        fs.renameSync(stagingDir, finalDir);
        stagingDir = '';

        writeJsonAtomic(runtime.activeJsonPath, {
          version,
          dir: finalDirName,
          appliedAt: Date.now(),
          pendingVerify: true,
          bootFailures: 0,
        });

        cleanupOldVersions(finalDirName);

        state.status = 'ready';
        state.progress = {
          done: entries.length,
          total: entries.length,
          percent: 100,
          text: `v${version} 已下载并校验完成，点击重启立即生效`,
        };
        log('success', `热更新 v${version} 已就绪（SHA-256 全部通过），点击「立即重启生效」完成升级`);
        emit();
        return { ok: true, version, state: getPublicState() };
      }
    } catch (err) {
      const msg = (err && err.message) || String(err);
      if (stagingDir) {
        try {
          fs.rmSync(stagingDir, { recursive: true, force: true });
        } catch {}
      }
      const total = latestManifest && latestManifest.files ? Object.keys(latestManifest.files).length : 0;
      state.status = 'error';
      state.error = msg;
      state.progress = { done: 0, total, percent: 0, text: `下载热更新失败：${msg}` };
      log('error', `热更新下载失败：${msg}`);
      emit();
      return { ok: false, error: msg, state: getPublicState() };
    } finally {
      activeJob = false;
    }
  }

  function checkRestartSafety(actionLabel) {
    if (typeof canSafelyRestart !== 'function') return { ok: true };
    try {
      const res = canSafelyRestart(actionLabel);
      if (res && res.ok === false) {
        const reason = res.reason || '当前存在运行中任务或在途结算，请先停止并等待结算完成后再操作';
        log('warn', `已拦截${actionLabel}：${reason}`);
        return { ok: false, blocked: true, error: reason };
      }
    } catch {
      const msg = '重启前安全状态校验异常，已阻止操作';
      log('warn', `已拦截${actionLabel}：${msg}`);
      return { ok: false, blocked: true, error: msg };
    }
    return { ok: true };
  }

  function rollbackToBundled() {
    const guard = checkRestartSafety('回退内置版本');
    if (!guard.ok) return guard;
    try {
      if (fs.existsSync(runtime.activeJsonPath)) {
        fs.unlinkSync(runtime.activeJsonPath);
      }
      log('warn', `已清除热更指针，即将重启并回退到内置版本 v${runtime.bundledVersion}`);
      app.relaunch();
      app.quit();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  }

  function restartToApply() {
    const guard = checkRestartSafety('热更新重启');
    if (!guard.ok) return guard;
    app.relaunch();
    app.quit();
    return { ok: true };
  }

  function openReleasesPage() {
    if (!GITHUB_RELEASES_URL) {
      return { ok: false, error: '双服版暂未配置发布页地址' };
    }
    shell.openExternal(GITHUB_RELEASES_URL).catch(() => {});
    return { ok: true };
  }

  return {
    getPublicState,
    checkForUpdates,
    downloadAndApplyUpdate,
    rollbackToBundled,
    restartToApply,
    openReleasesPage,
    markRuntimeHealthy,
  };
}

module.exports = {
  GITHUB_REPO,
  GITHUB_RELEASES_URL,
  DUAL_UPDATE_PUBLIC_KEY,
  compareSemver,
  getRuntimeInfo,
  markRuntimeHealthy,
  verifyDualManifestSignature,
  validateManifestPayload,
  createUpdater,
};
