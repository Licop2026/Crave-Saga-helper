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
const MAX_HANDOFF_BYTES = 12 * 1024 * 1024; // 12 MB total in-memory redirect handoff cap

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
  // Master tables and boot code have stable URLs across client updates.
  // Only immutable media or explicit asset revisions may survive a restart.
  if (/\.(?:js|wasm|css)$/i.test(pathname) || /\/(?:bin|master|config|settings|src)\//i.test(pathname)) return false;
  if (/[?&](?:token|access_token|auth|authorization|sig|signature|x-amz-signature|x-amz-security-token|key|api_key|apikey|session)=/i.test(u.search)) return false;
  if (/[/_.-][a-f0-9]{16,64}\.[a-z0-9]+$/i.test(pathname)) return true;
  if (/\.(json|bin|plist)$/i.test(pathname)) return false;
  return /\/v?\d+\.\d+\.\d+\//i.test(pathname) ||
    [...u.searchParams].some(([k,v]) => /^(v|ver|version|hash|rev|md5|sha|build|_v)$/i.test(k) && v.length);
}

function normalizeCacheKey(rawUrl) {
  const u = new URL(rawUrl);
  // Preserve every query parameter. Prior releases discarded unknown revisions.
  // Unchanged content-addressed URLs retain their existing file names.
  return u.search ? 'revision:2:' + u.origin + u.pathname + u.search : u.origin + u.pathname;
}

function usablePayload(rawUrl, buf, type) {
  if (!buf.length || buf.length > MAX_SINGLE_FILE_BYTES || /html|javascript/i.test(type)) return false;
  if (/^\s*<(?:!doctype|html|head|body)\b/i.test(buf.toString('utf8', 0, 128))) return false;
  if (/\.json$/i.test(new URL(rawUrl).pathname)) {
    try { JSON.parse(buf.toString('utf8')); } catch { return false; }
  }
  return true;
}

function fetchAsset(url, session, signal) {
  const opts = { method: 'GET', cache: 'no-store', signal };
  return session?.fetch ? session.fetch(url, opts) : net.fetch(url, opts);
}

const CUSTOM_DIR = '神绊双服助手-asset-cache';
const OWNER = '.cravesaga-cache-v1';
const isDir = p => fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory();
const isFile = p => fs.lstatSync(p, { throwIfNoEntry: false })?.isFile();

function checkRoot(root, custom) {
  if (!isDir(root) || (custom && !isFile(path.join(root, OWNER)))) {
    throw new Error('缓存目录不可用，请检查磁盘连接或重新选择目录');
  }
}

function prepareRoot(root, custom, selecting = false) {
  // Never recreate a missing volume or claim a pre-existing user folder.
  if (!fs.existsSync(root) && (!custom || selecting)) {
    fs.mkdirSync(root);
    if (custom) fs.writeFileSync(path.join(root, OWNER), '1', { flag: 'wx' });
  }
  checkRoot(root, custom);
  const probe = path.join(root, '.write-' + crypto.randomBytes(8).toString('hex'));
  fs.writeFileSync(probe, '', { flag: 'wx' });
  fs.unlinkSync(probe);
}

// Only complete cache pairs are eligible for migration and removal.
function* entries(root) {
  for (const shard of fs.readdirSync(root)) {
    const dir = path.join(root, shard);
    if (!/^[a-f0-9]{2}$/.test(shard) || !isDir(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (!/^[a-f0-9]{64}\.bin$/.test(name) || !name.startsWith(shard)) continue;
      const bin = path.join(dir, name);
      const meta = bin.slice(0, -4) + '.json';
      if (!isFile(bin) || !isFile(meta)) continue;
      const size = fs.statSync(bin).size;
      if (size > MAX_SINGLE_FILE_BYTES || fs.statSync(meta).size > 65536) continue;
      yield { shard, bin, meta, size };
    }
  }
}

function ownedPair(entry) {
  let data;
  try { data = JSON.parse(fs.readFileSync(entry.meta, 'utf8')); } catch { return false; }
  return data?.size === entry.size && typeof data.contentType === 'string' && Number.isFinite(data.savedAt);
}

async function copyPair(entry, target, created) {
  const dir = path.join(target, entry.shard);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir);
  if (!isDir(dir)) throw new Error('目标缓存分区不可用');
  const bin = path.join(dir, path.basename(entry.bin));
  const meta = path.join(dir, path.basename(entry.meta));
  if (fs.existsSync(bin) || fs.existsSync(meta)) {
    // A previous run may already have populated this location. Keep conflicts on both disks.
    if (!isFile(bin) || !isFile(meta) || fs.statSync(bin).size !== entry.size ||
        fs.statSync(meta).size > 65536 || !ownedPair({bin,meta,size:entry.size})) return false;
    return (await fs.promises.readFile(bin)).equals(await fs.promises.readFile(entry.bin));
  }
  for (const [src, dest] of [[entry.bin, bin], [entry.meta, meta]]) {
    const data = await fs.promises.readFile(src);
    const file = await fs.promises.open(dest, 'wx');
    created.push(dest);
    try { await file.writeFile(data); } finally { await file.close(); }
    if (!(await fs.promises.readFile(dest)).equals(data)) throw new Error('缓存复制校验失败');
  }
  return true;
}

function createAssetCacheManager({ isEnabled, onStateChange, onLog, location, saveLocation }) {
  const defaultRoot = path.join(app.getPath('userData'), 'asset-cache');
  let cacheRoot = typeof location === 'string' && path.isAbsolute(location) && path.basename(location) === CUSTOM_DIR
    ? location : defaultRoot;
  let changing = false;
  let locationError = '';
  function storageError(err) {
    const message = '缓存不可用，请检查磁盘连接、权限或空间。' + err.message;
    if (message === locationError) return;
    locationError = message;
    emit(true);
  }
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

  function readCached(rawUrl, metadataOnly = false) {
    const { dir, binPath, metaPath } = getEntryPaths(rawUrl);
    try {
      if (!fs.lstatSync(dir).isDirectory() || !fs.lstatSync(metaPath).isFile()) return null;
      const st = fs.lstatSync(binPath);
      if (!st.isFile() || !st.size || st.size > MAX_SINGLE_FILE_BYTES) return null;
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      if (meta?.size !== st.size || /html|javascript/i.test(meta.contentType)) return null;
      if (metadataOnly) return meta;
      const buf = fs.readFileSync(binPath);
      return usablePayload(rawUrl, buf, meta.contentType) ? { buf, meta } : null;
    } catch { return null; }
  }

  function hasCached(rawUrl) {
    return Boolean(readCached(rawUrl, true));
  }

  function writeCached(rawUrl, buf, contentType) {
    if (!Buffer.isBuffer(buf) || !usablePayload(rawUrl, buf, contentType)) return false;
    const { dir, binPath, metaPath } = getEntryPaths(rawUrl);
    const existed = fs.existsSync(binPath);
    let prevSize = 0;
    if (existed) {
      try {
        prevSize = fs.statSync(binPath).size;
      } catch {}
    }

    try {
      checkRoot(cacheRoot, cacheRoot !== defaultRoot);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir);
      if (!isDir(dir)) throw new Error('缓存分区不可用');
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
    } catch (err) {
      storageError(err);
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
            'Access-Control-Allow-Private-Network': 'true',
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
        const cached = takeHit(normalizeCacheKey(targetUrl)) || readCached(targetUrl);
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
          'Access-Control-Allow-Private-Network': 'true',
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'Cache-Control': 'no-store',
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
          const res = await fetchAsset(job.url, job.session, ctrl.signal);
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
          if (gen === cacheGeneration) bgSavingKeys.delete(job.key);
          bgSaveActive -= 1;
          pumpBackgroundSaves();
        }
      })();
    }
  }

  const handoff = new Map();
  let handoffBytes = 0;
  function takeHit(key) {
    const hit = handoff.get(key);
    if (hit) {
      clearTimeout(hit.timer);
      handoff.delete(key);
      handoffBytes -= hit.buf.length;
    }
    return hit;
  }

  function getRedirectUrlIfCached(rawUrl) {
    const enabled = typeof isEnabled === 'function' ? Boolean(isEnabled()) : true;
    if (changing || locationError || !enabled || !localPort) return null;
    if (!isCacheableStaticAssetUrl(rawUrl)) return null;
    const hit = readCached(rawUrl);
    if (!hit) return null;
    // Keep a bounded handoff across the redirect, even if the directory changes.
    // Oversized single assets skip the in-memory handoff and are served directly from disk.
    const key = normalizeCacheKey(rawUrl);
    if (!handoff.has(key) && hit.buf.length <= MAX_HANDOFF_BYTES) {
      while (handoff.size && handoffBytes + hit.buf.length > MAX_HANDOFF_BYTES) {
        takeHit(handoff.keys().next().value);
      }
      handoff.set(key, hit);
      handoffBytes += hit.buf.length;
      hit.timer = setTimeout(() => takeHit(key), 2500);
      hit.timer.unref?.();
    }
    return `http://127.0.0.1:${localPort}/a?t=${serverToken}&u=${encodeURIComponent(rawUrl)}`;
  }

  function recordCompletedAsset(rawUrl, slotSession) {
    const enabled = typeof isEnabled === 'function' ? Boolean(isEnabled()) : true;
    if (changing || locationError || !enabled || preload.running) return;
    if (!isCacheableStaticAssetUrl(rawUrl)) return;
    const key = normalizeCacheKey(rawUrl);
    if (bgSavingKeys.has(key) || hasCached(rawUrl)) return;
    if (bgSaveQueue.length >= 120) return; // Cap queue to avoid burst overhead
    bgSavingKeys.add(key);
    bgSaveQueue.push({ url: rawUrl, key, session: slotSession });
    pumpBackgroundSaves();
  }

  function scanDiskStats() {
    stats.fileCount = stats.totalBytes = 0;
    try {
      prepareRoot(cacheRoot, cacheRoot !== defaultRoot);
      for (const entry of entries(cacheRoot)) {
        stats.fileCount++;
        stats.totalBytes += entry.size;
      }
      locationError = '';
    } catch (err) { storageError(err); }
    stats.scanned = true;
    emit(true);
  }

  // Yield after every shard instead of blocking the Electron UI on 60k+ entries.
  async function scanAtStartup() {
    const generation = cacheGeneration;
    const root = cacheRoot;
    let count = 0, bytes = 0;
    try {
      if (!fs.existsSync(root)) return;
      for (const shard of await fs.promises.readdir(root, { withFileTypes: true })) {
        if (generation !== cacheGeneration) return;
        if (!shard.isDirectory() || !/^[a-f0-9]{2}$/.test(shard.name)) continue;
        const dir = path.join(root, shard.name);
        const names = new Set((await fs.promises.readdir(dir, {withFileTypes:true})).filter(f=>f.isFile()).map(f=>f.name));
        for (const name of names) {
          if (!/^[a-f0-9]{64}\.bin$/.test(name) || !names.has(name.slice(0,-4)+'.json')) continue;
          try { bytes += fs.statSync(path.join(dir,name)).size; count++; } catch {}
        }
      }
    } catch {} finally {
      if (generation === cacheGeneration) {
        Object.assign(stats, {fileCount:count,totalBytes:bytes,scanned:true});
        emit(true);
      }
    }
  }

  function setStatusText(text) {
    preload.text = String(text || '');
    emit(true);
  }

  async function startPreload({ urls, scope = 'raid', hostUrl = '', getSession }) {
    if (locationError) return { ok: false, error: locationError };
    if (changing || preload.running) {
      return { ok: false, error: '请等待缓存任务结束' };
    }
    if (hostUrl) registerAssetHost(hostUrl);

    preload.running = true;
    preload.stopping = false;
    preload.text = '正在检查本地已有资源…';
    emit(true);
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
      preload.running = false;
      const msg = '未解析到可预下载的游戏资源清单，请先进入游戏主页后重试';
      preload.text = msg;
      emit(true);
      return { ok: false, error: msg };
    }

    const pending = [];
    let already = 0;
    let inspected = 0;
    for (const u of cleanUrls) {
      if (++inspected % 120 === 0) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (preload.stopping) {
          preload.running = preload.stopping = false;
          setStatusText('已停止检查本地资源');
          return {ok:true, stopped:true};
        }
      }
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
          const res = await fetchAsset(url, targetSession, reqCtrl.signal);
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

  function cancelSaves() {
    cacheGeneration++;
    bgSaveQueue.length = 0;
    bgSavingKeys.clear();
  }

  function locationFor(parent) {
    if (!parent) return defaultRoot;
    const base = fs.realpathSync(parent);
    if (fs.existsSync(defaultRoot) && base === fs.realpathSync(defaultRoot)) return defaultRoot;
    return path.basename(base) === CUSTOM_DIR ? base : path.join(base, CUSTOM_DIR);
  }

  async function changeLocation(target, migrate) {
    if (changing || preload.running) return { ok: false, error: '请等待缓存任务结束' };
    if (target === cacheRoot) {
      scanDiskStats();
      return locationError ? { ok: false, error: locationError } : { ok: true, unchanged: true };
    }
    const source = cacheRoot;
    const created = [];
    const moved = [];
    let skipped = 0;
    changing = true;
    cancelSaves();
    preload.text = migrate ? '正在校验并迁移缓存…' : '正在切换目录…';
    emit(true);
    try {
      prepareRoot(target, target !== defaultRoot, true);
      if (fs.existsSync(source) && fs.realpathSync(source) === fs.realpathSync(target)) {
        return { ok: true, unchanged: true };
      }
      if (migrate) {
        checkRoot(source, source !== defaultRoot);
        for (const entry of entries(source)) {
          if (!ownedPair(entry) || !(await copyPair(entry, target, created))) {
            skipped++;
            continue;
          }
          moved.push(entry);
          preload.text = '已校验 ' + moved.length + ' 个资源…';
          emit();
        }
      }
      checkRoot(target, target !== defaultRoot);
      if (migrate) checkRoot(source, source !== defaultRoot);
      if (!saveLocation(target === defaultRoot ? '' : target)) throw new Error('保存缓存路径失败');
      cacheRoot = target;
      stats.sessionHits = stats.sessionSavedBytes = 0;
      // Only remove verified pairs after committing the new path.
      for (const entry of moved) {
        try {
          const dest = path.join(target, entry.shard, path.basename(entry.bin));
          if (!isDir(path.dirname(entry.bin)) || !isDir(path.dirname(dest)) ||
              !isFile(dest) || !isFile(dest.slice(0, -4) + '.json') ||
              !isFile(entry.bin) || !isFile(entry.meta) || fs.statSync(dest).size !== entry.size ||
              fs.statSync(entry.bin).size !== entry.size) {
            skipped++;
            continue;
          }
          fs.unlinkSync(entry.bin);
          fs.unlinkSync(entry.meta);
        } catch { skipped++; }
      }
      return { ok: true, moved: moved.length, skipped };
    } catch (err) {
      for (const file of created) {
        try { fs.unlinkSync(file); } catch {}
      }
      return { ok: false, error: err.message };
    } finally {
      changing = false;
      preload.text = '';
      scanDiskStats();
    }
  }

  function clearCache() {
    if (changing || preload.running) return { ok: false, error: '请等待缓存任务结束' };
    try {
      cancelSaves();
      checkRoot(cacheRoot, cacheRoot !== defaultRoot);
      for (const entry of entries(cacheRoot)) {
        if (!ownedPair(entry)) continue;
        fs.unlinkSync(entry.bin);
        fs.unlinkSync(entry.meta);
      }
      stats.sessionHits = stats.sessionSavedBytes = 0;
      preload.text = '';
      log('info', '已清空本地游戏静态资源缓存');
      scanDiskStats();
      return { ok: true, state: getPublicState() };
    } catch (err) {
      scanDiskStats();
      return { ok: false, error: err.message };
    }
  }

  function getPublicState() {
    return {
      enabled: typeof isEnabled === 'function' ? Boolean(isEnabled()) : true,
      directory: cacheRoot,
      isDefault: cacheRoot === defaultRoot,
      changing, locationError,
      fileCount: stats.fileCount,
      totalBytes: stats.totalBytes,
      sessionHits: stats.sessionHits,
      sessionSavedBytes: stats.sessionSavedBytes,
      scanned: stats.scanned,
      preload: { ...preload },
    };
  }

  startLocalCacheServer();
  try { prepareRoot(cacheRoot, cacheRoot !== defaultRoot); }
  catch (err) { locationError = err.message; }
  const scanTimer = setTimeout(() => { if (!changing) void scanAtStartup(); }, 800);
  // Detect removal even while the game is idle. Don't create a replacement
  // folder on the system disk when a removable volume is missing.
  const diskTimer = setInterval(() => {
    if (changing || cacheRoot === defaultRoot) return;
    try {
      checkRoot(cacheRoot, true);
      fs.accessSync(cacheRoot, fs.constants.W_OK);
      if (locationError && !preload.running) scanDiskStats();
    } catch (err) {
      if (!locationError) storageError(err);
    }
  }, 10000);
  diskTimer.unref();

  function dispose() {
    cacheGeneration++;
    clearTimeout(scanTimer);
    clearInterval(diskTimer);
    stopPreload();
    if (localServer) {
      try {
        localServer.close();
      } catch {}
      localServer = null;
      localPort = 0;
    }
  }

  function isLocalCacheUrl(rawUrl) {
    return Boolean(localPort && typeof rawUrl === 'string' && rawUrl.startsWith(`http://127.0.0.1:${localPort}/a?`));
  }

  return {
    getRedirectUrlIfCached,
    isLocalCacheUrl,
    recordCompletedAsset,
    registerAssetHost,
    setStatusText,
    startPreload,
    stopPreload,
    clearCache,
    get cacheRoot() { return cacheRoot; },
    locationFor, changeLocation,
    ensureAvailable() {
      prepareRoot(cacheRoot, cacheRoot !== defaultRoot);
      if (locationError) scanDiskStats();
    },
    getPublicState,
    dispose,
  };
}

module.exports = {
  createAssetCacheManager,
  isCacheableStaticAssetUrl,
  registerAssetHost,
};
