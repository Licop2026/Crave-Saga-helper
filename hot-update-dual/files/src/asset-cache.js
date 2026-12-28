'use strict';

const { app, net } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const STATIC_EXT_RE =
  /\.(png|jpg|jpeg|webp|gif|mp3|m4a|ogg|wav|atlas|skel|json|plist|bin|wasm|js|css|ttf|woff2|fnt|mp4)$/i;
const EXCLUDED_PATH_RE =
  /(\/api\/|index_dmm\.html|index\.html|manifest|version|getMd5Data|login|auth|session|token)/i;
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB safety cap per asset

function guessContentType(urlPath) {
  const ext = path.extname(String(urlPath || '')).toLowerCase();
  switch (ext) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    case '.mp3':
      return 'audio/mpeg';
    case '.m4a':
      return 'audio/mp4';
    case '.ogg':
      return 'audio/ogg';
    case '.wav':
      return 'audio/wav';
    case '.mp4':
      return 'video/mp4';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.plist':
      return 'application/xml; charset=utf-8';
    case '.js':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.wasm':
      return 'application/wasm';
    case '.atlas':
      return 'text/plain; charset=utf-8';
    case '.ttf':
      return 'font/ttf';
    case '.woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}

const ALLOWED_CDN_SUFFIXES = [
  'crave-saga.net',
  'crave-saga.com',
  'cravesaga.com',
  'ero-labs.com',
  'ero-labs.cloud',
  'erolabsshare.net',
  'cloudfront.net',
  'amazonaws.com',
  'akamaized.net',
];
const extraAllowedHosts = new Set();

function registerAssetHost(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol === 'https:' && u.hostname) {
      extraAllowedHosts.add(u.hostname.toLowerCase());
    }
  } catch {}
}

function isCacheableStaticAssetUrl(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:') return false;
  const host = u.hostname.toLowerCase();
  const hostOk =
    extraAllowedHosts.has(host) ||
    ALLOWED_CDN_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  if (!hostOk) return false;
  const pathname = u.pathname || '';
  if (!STATIC_EXT_RE.test(pathname)) return false;
  if (EXCLUDED_PATH_RE.test(pathname)) return false;
  return true;
}

const VERSION_QUERY_KEYS = new Set(['v', 'ver', 'version', 'hash', 'rev', 'md5', 'sha', 'build']);

function normalizeCacheKey(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const kept = [];
    for (const [k, v] of u.searchParams.entries()) {
      const lk = k.toLowerCase();
      if (VERSION_QUERY_KEYS.has(lk) && v) {
        kept.push(`${lk}=${v}`);
      }
    }
    kept.sort();
    return kept.length ? `${u.origin}${u.pathname}?${kept.join('&')}` : `${u.origin}${u.pathname}`;
  } catch {
    return String(rawUrl || '');
  }
}

function createAssetCacheManager({ isEnabled, onStateChange, onLog }) {
  const cacheRoot = path.join(app.getPath('userData'), 'asset-cache');
  const serverToken = crypto.randomBytes(12).toString('hex');
  const bgSavingKeys = new Set();
  const bgSaveQueue = [];
  let bgSaveActive = 0;
  let cacheGeneration = 0;

  let localServer = null;
  let localPort = 0;

  const stats = {
    fileCount: 0,
    totalBytes: 0,
    sessionHits: 0,
    sessionSavedBytes: 0,
    scanned: false,
  };

  const preload = {
    running: false,
    stopping: false,
    scope: 'raid', // 'raid' | 'all'
    total: 0,
    alreadyCached: 0,
    downloaded: 0,
    failed: 0,
    downloadedBytes: 0,
    text: '',
  };

  let activeAbortController = null;
  let lastEmitAt = 0;

  function emit(force = false) {
    const now = Date.now();
    if (!force && now - lastEmitAt < 350) return;
    lastEmitAt = now;
    if (typeof onStateChange === 'function') {
      onStateChange(getPublicState());
    }
  }

  function log(level, text) {
    if (typeof onLog === 'function') {
      onLog(level, text);
    }
  }

  function getEntryPaths(rawUrl) {
    const key = normalizeCacheKey(rawUrl);
    const hash = crypto.createHash('sha256').update(key).digest('hex');
    const dir = path.join(cacheRoot, hash.slice(0, 2));
    return {
      key,
      dir,
      binPath: path.join(dir, `${hash}.bin`),
      metaPath: path.join(dir, `${hash}.json`),
    };
  }

  function hasCached(rawUrl) {
    const { binPath, metaPath } = getEntryPaths(rawUrl);
    return fs.existsSync(binPath) && fs.existsSync(metaPath);
  }

  function readCached(rawUrl) {
    const { binPath, metaPath } = getEntryPaths(rawUrl);
    try {
      if (!fs.existsSync(binPath) || !fs.existsSync(metaPath)) return null;
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const buf = fs.readFileSync(binPath);
      if (!meta || !Buffer.isBuffer(buf)) return null;
      return { buf, meta };
    } catch {
      return null;
    }
  }

  function writeCached(rawUrl, buf, contentType) {
    if (!Buffer.isBuffer(buf) || buf.length === 0 || buf.length > MAX_SINGLE_FILE_BYTES) return false;
    const { dir, binPath, metaPath } = getEntryPaths(rawUrl);
    const existed = fs.existsSync(binPath);
    let prevSize = 0;
    if (existed) {
      try {
        prevSize = fs.statSync(binPath).size;
      } catch {}
    }

    try {
      fs.mkdirSync(dir, { recursive: true });
      const tmpBin = `${binPath}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
      const tmpMeta = `${metaPath}.${process.pid}.${Math.random().toString(16).slice(2, 8)}.tmp`;
      fs.writeFileSync(tmpBin, buf);
      fs.renameSync(tmpBin, binPath);
      fs.writeFileSync(
        tmpMeta,
        JSON.stringify({
          contentType: contentType || guessContentType(new URL(rawUrl).pathname),
          size: buf.length,
          savedAt: Date.now(),
        }),
        'utf8'
      );
      fs.renameSync(tmpMeta, metaPath);

      if (!existed) {
        stats.fileCount += 1;
        stats.totalBytes += buf.length;
      } else {
        stats.totalBytes = Math.max(0, stats.totalBytes - prevSize + buf.length);
      }
      return true;
    } catch {
      return false;
    }
  }

  // Local loopback HTTP server serving ONLY already-cached static game assets (zero interference with DMM/HTTPS!)
  function startLocalCacheServer() {
    if (localServer) return;
    localServer = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        if (reqUrl.pathname !== '/a' || reqUrl.searchParams.get('t') !== serverToken) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': '*',
            'Cross-Origin-Resource-Policy': 'cross-origin',
          });
          res.end();
          return;
        }
        const targetUrl = reqUrl.searchParams.get('u') || '';
        if (!targetUrl || !isCacheableStaticAssetUrl(targetUrl)) {
          res.writeHead(400);
          res.end();
          return;
        }
        const cached = readCached(targetUrl);
        if (!cached) {
          res.writeHead(404);
          res.end();
          return;
        }
        stats.sessionHits += 1;
        stats.sessionSavedBytes += cached.buf.length;
        emit(false);
        res.writeHead(200, {
          'Content-Type': cached.meta.contentType || guessContentType(new URL(targetUrl).pathname),
          'Content-Length': String(cached.buf.length),
          'Access-Control-Allow-Origin': '*',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'Cache-Control': 'public, max-age=31536000',
          'X-CS-Asset-Cache': 'HIT',
        });
        res.end(cached.buf);
      } catch {
        try {
          res.writeHead(500);
          res.end();
        } catch {}
      }
    });

    localServer.on('error', () => {
      localPort = 0;
    });
    localServer.listen(0, '127.0.0.1', () => {
      const addr = localServer && localServer.address();
      localPort = addr && typeof addr === 'object' ? addr.port : 0;
    });
    if (typeof localServer.unref === 'function') {
      localServer.unref();
    }
  }

  function pumpBackgroundSaves() {
    while (bgSaveActive < 3 && bgSaveQueue.length > 0) {
      const job = bgSaveQueue.shift();
      if (!job) break;
      const gen = cacheGeneration;
      bgSaveActive += 1;
      (async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 15000);
        try {
          const opts = { method: 'GET', signal: ctrl.signal };
          if (job.session) opts.session = job.session;
          const res = await net.fetch(job.url, opts);
          if (gen === cacheGeneration && res && res.ok && res.status === 200) {
            const buf = Buffer.from(await res.arrayBuffer());
            const ct = res.headers.get('content-type') || guessContentType(new URL(job.url).pathname);
            if (gen === cacheGeneration && writeCached(job.url, buf, ct)) {
              emit(false);
            }
          }
        } catch {
          // Silently ignore background mirror errors
        } finally {
          clearTimeout(timer);
          bgSavingKeys.delete(job.key);
          bgSaveActive -= 1;
          pumpBackgroundSaves();
        }
      })();
    }
  }

  function getRedirectUrlIfCached(rawUrl) {
    const enabled = typeof isEnabled === 'function' ? Boolean(isEnabled()) : true;
    if (!enabled || !localPort) return null;
    if (!isCacheableStaticAssetUrl(rawUrl)) return null;
    if (!hasCached(rawUrl)) return null;
    return `http://127.0.0.1:${localPort}/a?t=${serverToken}&u=${encodeURIComponent(rawUrl)}`;
  }

  function recordCompletedAsset(rawUrl, slotSession) {
    const enabled = typeof isEnabled === 'function' ? Boolean(isEnabled()) : true;
    if (!enabled || preload.running) return;
    if (!isCacheableStaticAssetUrl(rawUrl)) return;
    const key = normalizeCacheKey(rawUrl);
    if (bgSavingKeys.has(key) || hasCached(rawUrl)) return;
    if (bgSaveQueue.length >= 120) return; // Cap queue to avoid burst overhead
    bgSavingKeys.add(key);
    bgSaveQueue.push({ url: rawUrl, key, session: slotSession });
    pumpBackgroundSaves();
  }

  function scanDiskStatsAsync() {
    setTimeout(() => {
      let count = 0;
      let bytes = 0;
      try {
        if (fs.existsSync(cacheRoot)) {
          for (const shard of fs.readdirSync(cacheRoot)) {
            const shardDir = path.join(cacheRoot, shard);
            let st;
            try {
              st = fs.statSync(shardDir);
            } catch {
              continue;
            }
            if (!st.isDirectory()) continue;
            for (const name of fs.readdirSync(shardDir)) {
              if (!name.endsWith('.bin')) continue;
              try {
                const fst = fs.statSync(path.join(shardDir, name));
                count += 1;
                bytes += fst.size;
              } catch {}
            }
          }
        }
      } catch {}
      stats.fileCount = count;
      stats.totalBytes = bytes;
      stats.scanned = true;
      emit(true);
    }, 800);
  }

  function setStatusText(text) {
    preload.text = String(text || '');
    emit(true);
  }

  function startPreload({ urls, scope = 'raid', hostUrl = '', getSession }) {
    if (preload.running) {
      return { ok: false, error: '资源预下载正在进行中' };
    }
    if (hostUrl) registerAssetHost(hostUrl);

    const cleanUrls = [];
    const seen = new Set();
    for (const u of urls || []) {
      if (typeof u !== 'string' || !isCacheableStaticAssetUrl(u)) continue;
      const key = normalizeCacheKey(u);
      if (seen.has(key)) continue;
      seen.add(key);
      cleanUrls.push(u);
    }

    if (cleanUrls.length === 0) {
      const msg = '未解析到可预下载的游戏资源清单，请先进入游戏主页后重试';
      preload.text = msg;
      emit(true);
      return { ok: false, error: msg };
    }

    const pending = [];
    let already = 0;
    for (const u of cleanUrls) {
      if (hasCached(u)) {
        already += 1;
      } else {
        pending.push(u);
      }
    }

    preload.running = true;
    preload.stopping = false;
    preload.scope = scope;
    preload.total = cleanUrls.length;
    preload.alreadyCached = already;
    preload.downloaded = 0;
    preload.failed = 0;
    preload.downloadedBytes = 0;

    if (pending.length === 0) {
      preload.running = false;
      preload.text = `目标资源（${cleanUrls.length} 个文件）已全部在本地缓存中，无需重复下载`;
      emit(true);
      log('success', preload.text);
      return { ok: true, alreadyComplete: true, state: getPublicState() };
    }

    const scopeLabel = scope === 'all' ? '全量静态资源' : '共斗与战斗核心资源';
    preload.text = `正在预下载${scopeLabel}（已缓存 ${already} / 待下 ${pending.length}）…`;
    log('info', `开始后台预下载${scopeLabel}：共 ${cleanUrls.length} 个文件（本地已命中 ${already}，本次需下载 ${pending.length}）`);
    emit(true);

    activeAbortController = new AbortController();
    const signal = activeAbortController.signal;
    const targetSession = typeof getSession === 'function' ? getSession() : undefined;

    let cursor = 0;
    const concurrency = 6;

    async function worker() {
      while (!preload.stopping && !signal.aborted) {
        const idx = cursor;
        cursor += 1;
        if (idx >= pending.length) break;
        const url = pending[idx];

        const reqCtrl = new AbortController();
        const timer = setTimeout(() => reqCtrl.abort(), 20000);
        const onParentAbort = () => reqCtrl.abort();
        signal.addEventListener('abort', onParentAbort, { once: true });

        try {
          const opts = { method: 'GET', signal: reqCtrl.signal };
          if (targetSession) opts.session = targetSession;
          const res = await net.fetch(url, opts);
          if (res && res.ok && res.status === 200) {
            const buf = Buffer.from(await res.arrayBuffer());
            const ct = res.headers.get('content-type') || guessContentType(new URL(url).pathname);
            if (writeCached(url, buf, ct)) {
              preload.downloaded += 1;
              preload.downloadedBytes += buf.length;
            } else {
              preload.failed += 1;
            }
          } else {
            preload.failed += 1;
          }
        } catch {
          if (!preload.stopping) {
            preload.failed += 1;
          }
        } finally {
          clearTimeout(timer);
          signal.removeEventListener('abort', onParentAbort);
        }

        const doneCount = preload.alreadyCached + preload.downloaded + preload.failed;
        const pct = Math.min(100, Math.round((doneCount / preload.total) * 100));
        const mb = (preload.downloadedBytes / (1024 * 1024)).toFixed(1);
        preload.text = `预下载中 ${pct}%（${doneCount}/${preload.total}，新增 ${mb} MB${preload.failed ? `，跳过 ${preload.failed}` : ''}）`;
        emit(false);
      }
    }

    // Run download workers asynchronously in background so IPC returns immediately
    (async () => {
      try {
        const workers = [];
        for (let i = 0; i < concurrency; i += 1) {
          workers.push(worker());
        }
        await Promise.all(workers);

        const mb = (preload.downloadedBytes / (1024 * 1024)).toFixed(1);
        if (preload.stopping) {
          preload.text = `已暂停预下载（本次已缓存 ${preload.downloaded} 个文件 / ${mb} MB，下次自动续传）`;
          log('warn', preload.text);
        } else {
          preload.text = `预下载完成：新增 ${preload.downloaded} 个文件（${mb} MB），共命中本地缓存 ${preload.alreadyCached + preload.downloaded}/${preload.total}`;
          log('success', preload.text);
        }
      } finally {
        preload.running = false;
        preload.stopping = false;
        activeAbortController = null;
        emit(true);
      }
    })();

    return { ok: true, started: true, total: cleanUrls.length, pending: pending.length, state: getPublicState() };
  }

  function stopPreload() {
    if (!preload.running) return { ok: true };
    preload.stopping = true;
    if (activeAbortController) {
      try {
        activeAbortController.abort();
      } catch {}
    }
    preload.text = '正在停止预下载…';
    emit(true);
    return { ok: true };
  }

  function clearCache() {
    if (preload.running) {
      return { ok: false, error: '请先停止正在进行的预下载任务再清空缓存' };
    }
    try {
      cacheGeneration += 1;
      bgSaveQueue.length = 0;
      bgSavingKeys.clear();
      fs.rmSync(cacheRoot, { recursive: true, force: true });
      stats.fileCount = 0;
      stats.totalBytes = 0;
      stats.sessionHits = 0;
      stats.sessionSavedBytes = 0;
      stats.scanned = true;
      preload.text = '';
      log('info', '已清空本地游戏静态资源缓存');
      emit(true);
      return { ok: true, state: getPublicState() };
    } catch (err) {
      return { ok: false, error: (err && err.message) || String(err) };
    }
  }

  function getPublicState() {
    return {
      enabled: typeof isEnabled === 'function' ? Boolean(isEnabled()) : true,
      fileCount: stats.fileCount,
      totalBytes: stats.totalBytes,
      sessionHits: stats.sessionHits,
      sessionSavedBytes: stats.sessionSavedBytes,
      scanned: stats.scanned,
      preload: { ...preload },
    };
  }

  startLocalCacheServer();
  scanDiskStatsAsync();

  function dispose() {
    stopPreload();
    if (localServer) {
      try {
        localServer.close();
      } catch {}
      localServer = null;
      localPort = 0;
    }
  }

  return {
    getRedirectUrlIfCached,
    recordCompletedAsset,
    registerAssetHost,
    setStatusText,
    startPreload,
    stopPreload,
    clearCache,
    getPublicState,
    dispose,
  };
}

module.exports = {
  createAssetCacheManager,
  isCacheableStaticAssetUrl,
  registerAssetHost,
};
