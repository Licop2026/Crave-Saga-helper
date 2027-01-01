'use strict';

const { app, BrowserWindow, dialog, net, session } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const Module = require('module');
const path = require('path');

const BUNDLED_APP_DIR = path.join(__dirname, '..');

// Portable mode for cloud PCs / USB drives: if a `portable-data` folder exists
// next to the executable (non-macOS), redirect Electron userData (config, logins,
// hot-updates) there so settings and hot-updates persist across cloud PC reboots.
(() => {
  try {
    if (process.platform === 'darwin') return;
    const portableDir = path.join(path.dirname(process.execPath), 'portable-data');
    if (fs.existsSync(portableDir) && fs.statSync(portableDir).isDirectory()) {
      app.setPath('userData', portableDir);
    }
  } catch {}
})();

// ============================================================================
// Build-time injected security material (replaced by scripts/harden-build.js)
// In plain dev mode these placeholders stay null and the app runs unhardened.
// ============================================================================
const __SEC_HARDENED__ = false;
const __SEC_PUB_PARTS__ = null; // Array of XOR-masked byte arrays for SPKI DER Ed25519 public key
const __SEC_PUB_MASK__ = 0;
const __SEC_KEY_PARTS__ = null; // Array of XOR-masked byte arrays for 32-byte vault seed
const __SEC_KEY_MASK__ = 0;

const VAULT_MAGIC = Buffer.from('CSH1', 'ascii');
const VAULT_VERSION = 1;

function reconstructBytes(parts, mask) {
  if (!Array.isArray(parts) || parts.length === 0) return null;
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    for (let j = 0; j < seg.length; j += 1) {
      out.push((seg[j] ^ ((mask + i * 31 + j * 17) & 0xff)) & 0xff);
    }
  }
  return Buffer.from(out);
}

const VERIFY_PUBLIC_KEY = (() => {
  if (!__SEC_HARDENED__) return null;
  try {
    const der = reconstructBytes(__SEC_PUB_PARTS__, __SEC_PUB_MASK__);
    if (!der || der.length < 32) return null;
    return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
  } catch {
    return null;
  }
})();

const VAULT_MASTER_KEY = (() => {
  if (!__SEC_HARDENED__) return null;
  try {
    const seed = reconstructBytes(__SEC_KEY_PARTS__, __SEC_KEY_MASK__);
    const pubDer = reconstructBytes(__SEC_PUB_PARTS__, __SEC_PUB_MASK__);
    if (!seed || seed.length !== 32 || !pubDer) return null;
    // Bind decryption key to the embedded public key so swapping the pubkey invalidates all .csbin files
    return crypto
      .createHmac('sha256', seed)
      .update(pubDer)
      .update('cravesaga-jp-helper-vault-v1')
      .digest();
  } catch {
    return null;
  }
})();

const EXPECTED_MANIFEST_REGION = 'dual';
const GITHUB_REPO = 'Licop2026/Crave-Saga-helper';
const HOT_UPDATE_SUBDIR = 'hot-update-dual';
const PREBOOT_UPDATE_SOURCES = [
  {
    name: 'jsDelivr CDN',
    baseUrl: `https://cdn.jsdelivr.net/gh/${GITHUB_REPO}@main/${HOT_UPDATE_SUBDIR}`,
  },
  {
    name: 'GitHub Raw',
    baseUrl: `https://raw.githubusercontent.com/${GITHUB_REPO}/main/${HOT_UPDATE_SUBDIR}`,
  },
];
const DUAL_UPDATE_PUBLIC_KEY = [
  '-----BEGIN PUBLIC KEY-----',
  'MCowBQYDK2VwAyEAfjkkvidajk+N7u5ktRbJlzlEEtobHaKrYFL+SuPTT1U=',
  '-----END PUBLIC KEY-----',
].join('\n');

function verifyEd25519Signature(dataBuf, sigBase64, requireDualKeyFallback = false) {
  if (!Buffer.isBuffer(dataBuf) || typeof sigBase64 !== 'string') {
    return false;
  }
  const clean = sigBase64.trim();
  if (!clean) return false;
  let verifyKey = VERIFY_PUBLIC_KEY;
  if (!__SEC_HARDENED__) {
    if (!requireDualKeyFallback) return true;
    verifyKey = DUAL_UPDATE_PUBLIC_KEY;
  }
  if (!verifyKey) return false;
  try {
    const sigBuf = Buffer.from(clean, 'base64');
    if (sigBuf.length !== 64) return false;
    return crypto.verify(null, dataBuf, verifyKey, sigBuf);
  } catch {
    return false;
  }
}

function decryptVaultBuffer(buf, relPath) {
  if (!VAULT_MASTER_KEY) {
    throw new Error('Vault key unavailable');
  }
  if (!Buffer.isBuffer(buf) || buf.length < 50) {
    throw new Error('Invalid vault container');
  }
  if (!buf.subarray(0, 4).equals(VAULT_MAGIC) || buf[4] !== VAULT_VERSION) {
    throw new Error('Unsupported vault format');
  }
  const salt = buf.subarray(5, 21);
  const iv = buf.subarray(21, 33);
  const tag = buf.subarray(33, 49);
  const ciphertext = buf.subarray(49);

  const normalizedRel = String(relPath || '').replace(/\\/g, '/');
  const fileKey = Buffer.from(
    crypto.hkdfSync(
      'sha256',
      VAULT_MASTER_KEY,
      salt,
      Buffer.from(`csbin:${normalizedRel}`, 'utf8'),
      32
    )
  );

  const decipher = crypto.createDecipheriv('aes-256-gcm', fileKey, iv);
  decipher.setAAD(Buffer.from(normalizedRel, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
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

function sha256File(filePath) {
  return sha256Buffer(fs.readFileSync(filePath));
}

function isSafeRelPath(relPath) {
  if (typeof relPath !== 'string' || !relPath) return false;
  if (relPath.startsWith('/') || relPath.startsWith('\\') || relPath.includes('..')) return false;
  return /^(package\.json|src\/[a-zA-Z0-9._/-]+)$/.test(relPath);
}

function failSecurityAndExit(reason) {
  try {
    if (app.isReady()) {
      dialog.showErrorBox('安全校验失败', `程序完整性或运行环境校验未通过（${reason}），请从官方渠道重新下载安装。`);
    }
  } catch {}
  process.exit(1);
}

function enforceAntiDebugRuntime() {
  if (!__SEC_HARDENED__) return;

  // 1. Block dangerous Node / Electron injection environment variables
  const blockedEnvKeys = [
    'ELECTRON_RUN_AS_NODE',
    'NODE_OPTIONS',
    'NODE_INSPECT_RESUME_ON_START',
    'ELECTRON_ENABLE_LOGGING',
    'ELECTRON_DEBUG_NOTIFICATIONS',
    'V8_FLAGS',
  ];
  for (const key of blockedEnvKeys) {
    if (process.env[key] !== undefined && String(process.env[key]).trim() !== '') {
      process.exit(1);
    }
  }

  // 2. Block inspector / remote-debugging CLI flags
  const allArgs = [...(process.execArgv || []), ...(process.argv || [])];
  const blockedFlagRe =
    /^--(inspect|inspect-brk|inspect-port|debug|debug-brk|remote-debugging-port|remote-debugging-pipe|js-flags|expose-gc|enable-logging)(=|$)/i;
  for (const arg of allArgs) {
    if (typeof arg === 'string' && blockedFlagRe.test(arg.trim())) {
      process.exit(1);
    }
  }

  // 3. Detect attached V8 inspector
  try {
    const inspector = require('inspector');
    if (typeof inspector.url === 'function' && inspector.url()) {
      process.exit(1);
    }
  } catch {}

  // 4. Globally lock down DevTools and debug shortcuts across every WebContents
  app.on('web-contents-created', (_event, contents) => {
    contents.on('devtools-opened', () => {
      try {
        contents.closeDevTools();
      } catch {}
    });

    contents.on('before-input-event', (event, input) => {
      const key = String(input.key || '').toLowerCase();
      const ctrlOrCmd = Boolean(input.control || input.meta);
      const isF12 = key === 'f12';
      const isDevToolsCombo =
        ctrlOrCmd &&
        ((input.shift && (key === 'i' || key === 'j' || key === 'c')) ||
          (input.alt && (key === 'i' || key === 'j')) ||
          key === 'u');
      if (isF12 || isDevToolsCombo) {
        event.preventDefault();
      }
    });
  });

  // 5. Periodic V8 inspector check
  const guardTimer = setInterval(() => {
    try {
      const inspector = require('inspector');
      if (typeof inspector.url === 'function' && inspector.url()) {
        process.exit(1);
      }
    } catch {}
  }, 5000);
  if (typeof guardTimer.unref === 'function') {
    guardTimer.unref();
  }
}

function verifySignedDirectory(dirPath, manifestName, sigName, requireMainEntry) {
  const manifestPath = path.join(dirPath, manifestName);
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, reason: `missing_${manifestName}` };
  }

  let rawManifestBuf;
  try {
    rawManifestBuf = fs.readFileSync(manifestPath);
  } catch {
    return { ok: false, reason: `read_${manifestName}_failed` };
  }

  const isHotUpdateManifest = manifestName === 'manifest.json';
  if (__SEC_HARDENED__ || isHotUpdateManifest) {
    const sigPath = path.join(dirPath, sigName);
    if (!fs.existsSync(sigPath)) {
      return { ok: false, reason: `missing_${sigName}` };
    }
    let sigText = '';
    try {
      sigText = fs.readFileSync(sigPath, 'utf8');
    } catch {
      return { ok: false, reason: `read_${sigName}_failed` };
    }
    if (!verifyEd25519Signature(rawManifestBuf, sigText, isHotUpdateManifest)) {
      return { ok: false, reason: 'invalid_signature' };
    }
  }

  let manifest;
  try {
    manifest = JSON.parse(rawManifestBuf.toString('utf8'));
  } catch {
    return { ok: false, reason: 'invalid_manifest_json' };
  }

  if (!manifest || !manifest.files || typeof manifest.files !== 'object') {
    return { ok: false, reason: 'invalid_manifest' };
  }
  if (isHotUpdateManifest && manifest.region !== EXPECTED_MANIFEST_REGION) {
    return { ok: false, reason: 'region_mismatch' };
  }

  const entries = Object.entries(manifest.files);
  if (entries.length === 0) {
    return { ok: false, reason: 'empty_manifest' };
  }

  if (requireMainEntry) {
    const hasMain = Boolean(manifest.files['src/main.csbin'] || manifest.files['src/main.js']);
    if (!hasMain) {
      return { ok: false, reason: 'missing_main_entry' };
    }
  }

  for (const [relPath, meta] of entries) {
    if (!isSafeRelPath(relPath)) {
      return { ok: false, reason: `unsafe_path:${relPath}` };
    }
    const fullPath = path.join(dirPath, relPath);
    if (!fs.existsSync(fullPath)) {
      return { ok: false, reason: `missing_file:${relPath}` };
    }
    const expectedHash = typeof meta === 'string' ? meta : meta && meta.sha256;
    if (!expectedHash || sha256File(fullPath).toLowerCase() !== String(expectedHash).toLowerCase()) {
      return { ok: false, reason: `hash_mismatch:${relPath}` };
    }
  }

  return { ok: true, manifest };
}

function installVaultModuleLoader(activeAppDir) {
  // Register .csbin loader in Node Module._extensions so require() executes decrypted JS purely in memory
  Module._extensions['.csbin'] = function loadCsbin(mod, filename) {
    const relPath = path.relative(activeAppDir, filename).replace(/\\/g, '/');
    const encBuf = fs.readFileSync(filename);
    const plainSource = decryptVaultBuffer(encBuf, relPath).toString('utf8');
    mod._compile(plainSource, filename);
  };

  // Allow require('./updater') / require('./i18n-dict') to transparently resolve .csbin when .js is absent
  const origResolve = Module._resolveFilename;
  Module._resolveFilename = function patchedResolve(request, parent, isMain, options) {
    try {
      return origResolve.call(this, request, parent, isMain, options);
    } catch (err) {
      if (parent && parent.filename && (request.startsWith('./') || request.startsWith('../'))) {
        const base = path.resolve(path.dirname(parent.filename), request);
        const csbinPath = base.endsWith('.csbin') ? base : `${base.replace(/\.js$/i, '')}.csbin`;
        if (fs.existsSync(csbinPath)) {
          return csbinPath;
        }
      }
      throw err;
    }
  };
}

function createVaultApi(activeAppDir) {
  return Object.freeze({
    hardened: __SEC_HARDENED__,
    verifySignature: verifyEd25519Signature,
    readText(relPath) {
      const normalized = String(relPath || '').replace(/\\/g, '/');
      if (__SEC_HARDENED__) {
        const csbinRel = normalized.endsWith('.csbin')
          ? normalized
          : `${normalized.replace(/\.js$/i, '')}.csbin`;
        const csbinFull = path.join(activeAppDir, csbinRel);
        if (fs.existsSync(csbinFull)) {
          return decryptVaultBuffer(fs.readFileSync(csbinFull), csbinRel).toString('utf8');
        }
      }
      const plainFull = path.join(activeAppDir, normalized);
      return fs.readFileSync(plainFull, 'utf8');
    },
  });
}

async function resolvePrebootSession(userDataDir) {
  const preSession = session.fromPartition('preboot-updater', { cache: false });
  try {
    const cfg = readJsonSafe(path.join(userDataDir, 'helper-config.json')) || {};
    const jpMode = cfg.proxyJp && cfg.proxyJp.mode;
    const jpRules = cfg.proxyJp && typeof cfg.proxyJp.rules === 'string' ? cfg.proxyJp.rules.trim() : '';
    const twMode = cfg.proxyTw && cfg.proxyTw.mode;
    const twRules = cfg.proxyTw && typeof cfg.proxyTw.rules === 'string' ? cfg.proxyTw.rules.trim() : '';
    const baseMode = cfg.proxyMode || 'system';
    const baseRules = typeof cfg.proxyRules === 'string' ? cfg.proxyRules.trim() : '';

    if (jpMode === 'custom' && jpRules) {
      await preSession.setProxy({ mode: 'fixed_servers', proxyRules: jpRules });
    } else if (twMode === 'custom' && twRules) {
      await preSession.setProxy({ mode: 'fixed_servers', proxyRules: twRules });
    } else if (baseMode === 'custom' && baseRules) {
      await preSession.setProxy({ mode: 'fixed_servers', proxyRules: baseRules });
    } else if (baseMode === 'direct' && jpMode === 'direct' && twMode === 'direct') {
      await preSession.setProxy({ mode: 'direct' });
    } else {
      await preSession.setProxy({ mode: 'system' });
    }
  } catch {}
  return preSession;
}

function createPrebootSplash(currentVersion) {
  try {
    const win = new BrowserWindow({
      width: 360,
      height: 134,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: false,
      center: true,
      show: false,
      backgroundColor: '#0f172a',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;}
body{background:#0f172a;color:#e2e8f0;height:134px;padding:18px 20px;display:flex;flex-direction:column;justify-content:space-between;border:1px solid rgba(148,163,184,.22);border-radius:10px;overflow:hidden;-webkit-app-region:drag;user-select:none;}
.head{display:flex;align-items:center;justify-content:space-between;}
.title{font-size:14px;font-weight:700;letter-spacing:.3px;color:#f8fafc;}
.ver{font-size:11px;color:#94a3b8;background:rgba(148,163,184,.14);padding:2px 8px;border-radius:999px;}
.status{font-size:12px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:8px;}
.track{width:100%;height:6px;background:rgba(148,163,184,.18);border-radius:999px;overflow:hidden;margin-top:10px;}
.bar{height:100%;width:18%;background:linear-gradient(90deg,#38bdf8,#818cf8);border-radius:999px;transition:width .18s ease;}
.bar.indet{animation:indet 1.2s ease-in-out infinite;}
@keyframes indet{0%{transform:translateX(-60%);width:40%;}50%{transform:translateX(85%);width:45%;}100%{transform:translateX(260%);width:40%;}}
</style></head><body>
<div class="head"><div class="title">神绊双服助手</div><div class="ver">v${String(currentVersion || '1.0.0').replace(/[<>&"]/g, '')}</div></div>
<div class="status" id="st">正在检查热更新…</div>
<div class="track"><div class="bar indet" id="bar"></div></div>
</body></html>`;
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
    win.once('ready-to-show', () => {
      try {
        if (!win.isDestroyed()) win.show();
      } catch {}
    });
    const setStatus = (text, percent) => {
      try {
        if (!win || win.isDestroyed()) return;
        const js = `(() => {
          const st = document.getElementById('st');
          const bar = document.getElementById('bar');
          if (st) st.textContent = ${JSON.stringify(String(text || ''))};
          if (bar) {
            if (${Number.isFinite(percent) ? 'true' : 'false'}) {
              bar.classList.remove('indet');
              bar.style.width = ${JSON.stringify(`${Math.max(4, Math.min(100, Number(percent) || 0))}%`)};
            } else {
              bar.classList.add('indet');
            }
          }
        })();`;
        win.webContents.executeJavaScript(js, true).catch(() => {});
      } catch {}
    };
    const close = () => {
      try {
        if (win && !win.isDestroyed()) win.destroy();
      } catch {}
    };
    return { win, setStatus, close };
  } catch {
    return { win: null, setStatus: () => {}, close: () => {} };
  }
}

async function fetchPrebootBuffer(preSession, url, timeoutMs, currentVersion) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await net.fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
      session: preSession,
      headers: {
        'User-Agent': `Crave-Saga-Helper/${currentVersion}`,
        'Cache-Control': 'no-cache',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

async function tryPrebootHotUpdate({
  currentVersion,
  bundledVersion,
  currentAppDir,
  hotUpdateRoot,
  activeJsonPath,
  userDataDir,
  splash,
}) {
  const preSession = await resolvePrebootSession(userDataDir);
  let chosen = null;
  const ts = Date.now();
  for (const src of PREBOOT_UPDATE_SOURCES) {
    try {
      const rawBuf = await fetchPrebootBuffer(
        preSession,
        `${src.baseUrl}/manifest.json?t=${ts}`,
        3200,
        currentVersion
      );
      const sigBuf = await fetchPrebootBuffer(
        preSession,
        `${src.baseUrl}/manifest.sig?t=${ts}`,
        3200,
        currentVersion
      );
      const sigText = sigBuf.toString('utf8').trim();
      if (!verifyEd25519Signature(rawBuf, sigText, true)) continue;
      const manifest = JSON.parse(rawBuf.toString('utf8'));
      if (!manifest || manifest.region !== EXPECTED_MANIFEST_REGION || !manifest.version || !manifest.files) continue;
      chosen = { manifest, rawBuf, sigText, source: src };
      break;
    } catch {}
  }
  if (!chosen) return null;

  const latestVersion = String(chosen.manifest.version).trim().replace(/^v/i, '');
  if (compareSemver(latestVersion, currentVersion) <= 0) return null;
  if (chosen.manifest.minAppVersion && compareSemver(bundledVersion, chosen.manifest.minAppVersion) < 0) {
    return null;
  }

  const entries = Object.entries(chosen.manifest.files);
  if (!entries.length || (!chosen.manifest.files['src/main.csbin'] && !chosen.manifest.files['src/main.js'])) {
    return null;
  }

  splash.setStatus(`发现新版本 v${latestVersion}，正在启动前更新…`, 8);

  const stagingDir = path.join(hotUpdateRoot, `staging-v${latestVersion}-${Date.now()}`);
  const finalDirName = `v${latestVersion}`;
  const finalDir = path.join(hotUpdateRoot, finalDirName);
  fs.mkdirSync(stagingDir, { recursive: true });

  const localLookupDirs = [currentAppDir, BUNDLED_APP_DIR].filter(Boolean);
  const tryReuseLocal = (relPath, expectedHash) => {
    for (const dir of localLookupDirs) {
      try {
        const candidate = path.join(dir, relPath);
        if (!fs.existsSync(candidate)) continue;
        const buf = fs.readFileSync(candidate);
        if (sha256Buffer(buf).toLowerCase() === expectedHash) return buf;
      } catch {}
    }
    return null;
  };

  try {
    let done = 0;
    const sourcesOrdered = [
      chosen.source,
      ...PREBOOT_UPDATE_SOURCES.filter((s) => s.baseUrl !== chosen.source.baseUrl),
    ];

    for (const [relPath, meta] of entries) {
      if (!isSafeRelPath(relPath)) throw new Error(`unsafe:${relPath}`);
      const expectedHash = String(typeof meta === 'string' ? meta : meta && meta.sha256 || '').toLowerCase();
      if (!expectedHash) throw new Error(`nohash:${relPath}`);

      let buf = tryReuseLocal(relPath, expectedHash);
      if (!buf) {
        const fileTs = Date.now();
        for (const src of sourcesOrdered) {
          try {
            const downloaded = await fetchPrebootBuffer(
              preSession,
              `${src.baseUrl}/files/${relPath}?v=${encodeURIComponent(latestVersion)}&t=${fileTs}`,
              10000,
              currentVersion
            );
            if (sha256Buffer(downloaded).toLowerCase() === expectedHash) {
              buf = downloaded;
              break;
            }
          } catch {}
        }
      }
      if (!buf) throw new Error(`download_failed:${relPath}`);

      const outPath = path.join(stagingDir, relPath);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, buf);

      done += 1;
      const pct = Math.round((done / entries.length) * 92) + 8;
      splash.setStatus(`正在更新至 v${latestVersion} (${done}/${entries.length})…`, pct);
    }

    fs.writeFileSync(path.join(stagingDir, 'manifest.json'), chosen.rawBuf);
    fs.writeFileSync(path.join(stagingDir, 'manifest.sig'), `${chosen.sigText}\n`, 'utf8');

    const check = verifySignedDirectory(stagingDir, 'manifest.json', 'manifest.sig', true);
    if (!check.ok) throw new Error(`verify_failed:${check.reason}`);

    fs.rmSync(finalDir, { recursive: true, force: true });
    fs.renameSync(stagingDir, finalDir);

    writeJsonAtomic(activeJsonPath, {
      version: latestVersion,
      dir: finalDirName,
      appliedAt: Date.now(),
      pendingVerify: true,
      bootFailures: 0,
    });

    try {
      for (const name of fs.readdirSync(hotUpdateRoot)) {
        if (name === 'active.json' || name === finalDirName) continue;
        if (name.startsWith('v') || name.startsWith('staging-')) {
          fs.rmSync(path.join(hotUpdateRoot, name), { recursive: true, force: true });
        }
      }
    } catch {}

    splash.setStatus(`已更新至 v${latestVersion}，正在启动…`, 100);
    return { version: latestVersion, dir: finalDirName, previousVersion: currentVersion };
  } catch {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
    return null;
  }
}

function launchSelectedRuntime(runtimeBase, bundledVersion, hotUpdateRoot, activeJsonPath, prebootUpdatedFrom) {
  const runtime = {
    ...runtimeBase,
    ...(prebootUpdatedFrom ? { prebootUpdatedFrom } : {}),
  };

  const active = readJsonSafe(activeJsonPath);
  if (active && active.version && active.dir) {
    if (compareSemver(active.version, bundledVersion) <= 0) {
      try {
        fs.unlinkSync(activeJsonPath);
      } catch {}
    } else if (Number(active.bootFailures || 0) >= 2) {
      runtime.fallbackReason = `热更版本 v${active.version} 连续启动失败，已自动回退到内置版本 v${bundledVersion}`;
      try {
        fs.unlinkSync(activeJsonPath);
      } catch {}
    } else {
      const targetDir = path.join(hotUpdateRoot, String(active.dir));
      const check = verifySignedDirectory(targetDir, 'manifest.json', 'manifest.sig', true);
      if (!check.ok) {
        runtime.fallbackReason = `热更包安全校验未通过（${check.reason}），已回退到内置版本 v${bundledVersion}`;
        try {
          fs.unlinkSync(activeJsonPath);
        } catch {}
      } else {
        try {
          writeJsonAtomic(activeJsonPath, {
            ...active,
            bootFailures: Number(active.bootFailures || 0) + 1,
            lastBootAt: Date.now(),
          });
        } catch {}

        const hotMainCsbin = path.join(targetDir, 'src', 'main.csbin');
        const hotMainJs = path.join(targetDir, 'src', 'main.js');
        const hotMainEntry = __SEC_HARDENED__ && fs.existsSync(hotMainCsbin) ? hotMainCsbin : hotMainJs;

        global.__CS_HELPER_RUNTIME__ = {
          ...runtime,
          mode: 'hot',
          version: String(active.version),
          appDir: targetDir,
          activeDirName: String(active.dir),
        };
        global.__CS_VAULT__ = createVaultApi(targetDir);
        if (__SEC_HARDENED__) {
          installVaultModuleLoader(targetDir);
        }

        try {
          require(hotMainEntry);
          return;
        } catch (err) {
          console.error('[bootstrap] Failed to boot hot-update main, rolling back:', err);
          runtime.fallbackReason = `热更版本 v${active.version} 加载异常，已自动回退到内置版本 v${bundledVersion}`;
          try {
            fs.unlinkSync(activeJsonPath);
          } catch {}
        }
      }
    }
  }

  global.__CS_HELPER_RUNTIME__ = runtime;
  global.__CS_VAULT__ = createVaultApi(BUNDLED_APP_DIR);
  if (__SEC_HARDENED__) {
    installVaultModuleLoader(BUNDLED_APP_DIR);
  }

  const bundledMainCsbin = path.join(__dirname, 'main.csbin');
  const bundledMainJs = path.join(__dirname, 'main.js');
  const mainEntry = __SEC_HARDENED__ && fs.existsSync(bundledMainCsbin) ? bundledMainCsbin : bundledMainJs;
  require(mainEntry);
}

function boot() {
  enforceAntiDebugRuntime();

  // In hardened build, verify bundled app.asar integrity before executing anything
  if (__SEC_HARDENED__) {
    if (!VERIFY_PUBLIC_KEY || !VAULT_MASTER_KEY) {
      failSecurityAndExit('key_init_failed');
    }
    const bundledCheck = verifySignedDirectory(
      BUNDLED_APP_DIR,
      'integrity.json',
      'integrity.sig',
      true
    );
    if (!bundledCheck.ok) {
      failSecurityAndExit(`bundled_${bundledCheck.reason}`);
    }
  }

  const bundledPkg = readJsonSafe(path.join(BUNDLED_APP_DIR, 'package.json')) || {};
  const bundledVersion = bundledPkg.version || '1.0.0';
  const userDataDir = app.getPath('userData');
  const hotUpdateRoot = path.join(userDataDir, 'hot-update');
  const activeJsonPath = path.join(hotUpdateRoot, 'active.json');

  const runtime = {
    mode: 'bundled',
    version: bundledVersion,
    bundledVersion,
    appDir: BUNDLED_APP_DIR,
    bundledAppDir: BUNDLED_APP_DIR,
    hotUpdateRoot,
    activeJsonPath,
    fallbackReason: null,
    hardened: __SEC_HARDENED__,
  };

  // Determine currently installed version (bundled or active hot update) for pre-boot check
  let currentVersion = bundledVersion;
  let currentAppDir = BUNDLED_APP_DIR;
  const preActive = readJsonSafe(activeJsonPath);
  if (preActive && preActive.version && preActive.dir && Number(preActive.bootFailures || 0) < 2) {
    if (compareSemver(preActive.version, bundledVersion) > 0) {
      const candidateDir = path.join(hotUpdateRoot, String(preActive.dir));
      if (fs.existsSync(path.join(candidateDir, 'manifest.json'))) {
        currentVersion = String(preActive.version);
        currentAppDir = candidateDir;
      }
    }
  }

  const holdBeforeMain = () => {};
  app.on('window-all-closed', holdBeforeMain);

  app.whenReady().then(async () => {
    let prebootUpdatedFrom = '';
    const splash = createPrebootSplash(currentVersion);
    try {
      const updated = await Promise.race([
        tryPrebootHotUpdate({
          currentVersion,
          bundledVersion,
          currentAppDir,
          hotUpdateRoot,
          activeJsonPath,
          userDataDir,
          splash,
        }),
        new Promise((resolve) => setTimeout(() => resolve(null), 25000)),
      ]);
      if (updated && updated.version) {
        prebootUpdatedFrom = updated.previousVersion || currentVersion;
      }
    } catch {}
    splash.close();
    launchSelectedRuntime(runtime, bundledVersion, hotUpdateRoot, activeJsonPath, prebootUpdatedFrom);
    setTimeout(() => {
      try {
        app.removeListener('window-all-closed', holdBeforeMain);
      } catch {}
    }, 1500);
  });
}

boot();
