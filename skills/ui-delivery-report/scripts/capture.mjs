#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const OVERLAY_ATTR = 'data-ui-delivery-report-overlay';
const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
const CHANGE_ACTIONS = new Set(['click', 'dblclick', 'fill', 'type', 'select', 'press']);

async function loadPlaywright() {
  try {
    return await import('playwright');
  } catch {}

  const candidates = [process.env.PLAYWRIGHT_PATH].filter(Boolean);
  try {
    const root = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
    candidates.push(path.join(root, 'playwright', 'index.mjs'), path.join(root, 'playwright', 'index.js'));
  } catch {}

  for (const file of candidates) {
    if (fs.existsSync(file)) return await import(pathToFileURL(file).href);
  }
  console.error(
    'Playwright not found. Install with:\n' +
      '  npm install -g playwright && "$(npm prefix -g)/bin/playwright" install chromium'
  );
  process.exit(1);
}

function parseViewport(text) {
  const m = /^(\d+)x(\d+)$/i.exec(String(text).trim());
  if (!m) throw new Error(`Invalid viewport "${text}", expected WxH`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

function readPngSize(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(24);
    fs.readSync(fd, buf, 0, 24, 0);
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  } finally {
    fs.closeSync(fd);
  }
}

function collectDiagnostics(page) {
  const diag = { consoleErrors: [], pageErrors: [], failedRequests: [] };
  page.on('console', (m) => m.type() === 'error' && diag.consoleErrors.push(m.text()));
  page.on('pageerror', (e) => diag.pageErrors.push(e.message || String(e)));
  page.on('requestfailed', (req) => {
    const failure = req.failure()?.errorText || 'failed';
    if (failure !== 'net::ERR_ABORTED') diag.failedRequests.push({ url: req.url(), status: null, failure });
  });
  page.on('response', (res) => {
    if (res.status() >= 400) diag.failedRequests.push({ url: res.url(), status: res.status(), failure: res.statusText() });
  });
  return diag;
}

function unionRects(a, b) {
  if (!a) return b ? { ...b } : null;
  if (!b) return { ...a };
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

async function checkHorizontalOverflow(page) {
  return page.evaluate((attr) => {
    const vw = document.documentElement.clientWidth;
    const sw = document.documentElement.scrollWidth;
    const overflowPx = Math.max(0, sw - vw);
    if (overflowPx <= 1) return { overflowPx: 0, scrollWidth: sw, clientWidth: vw, offenders: [] };
    const offenders = [];
    for (const el of document.querySelectorAll('body *')) {
      if (el.closest(`[${attr}]`)) continue;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || r.right <= vw + 1) continue;
      const cls = typeof el.className === 'string' && el.className.trim()
        ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
        : '';
      offenders.push({
        element: `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${cls}`,
        overflowRightPx: Math.round(r.right - vw),
        text: (el.innerText || '').trim().slice(0, 40),
      });
      if (offenders.length >= 6) break;
    }
    return { overflowPx, scrollWidth: sw, clientWidth: vw, offenders };
  }, OVERLAY_ATTR);
}

async function scanInteractive(page) {
  return page.evaluate((attr) => {
    const query =
      'button,a[href],input:not([type="hidden"]),select,textarea,details>summary,[contenteditable="true"],' +
      '[role="button"],[role="tab"],[role="switch"],[role="checkbox"],[role="radio"],[role="combobox"],[role="menuitem"],[role="slider"]';

    const selectorOf = (el) => {
      const testId = el.getAttribute('data-testid');
      if (testId) return `[data-testid="${CSS.escape(testId)}"]`;
      if (el.id) return `#${CSS.escape(el.id)}`;
      const tag = el.tagName.toLowerCase();
      for (const key of ['aria-label', 'name']) {
        const val = el.getAttribute(key);
        if (!val) continue;
        const candidate = `${tag}[${key}="${val.replace(/"/g, '\\"')}"]`;
        if (document.querySelectorAll(candidate).length === 1) return candidate;
      }
      const parts = [];
      for (let cur = el; cur && cur !== document.body && parts.length < 4; cur = cur.parentElement) {
        if (cur.id) {
          parts.unshift(`#${CSS.escape(cur.id)}`);
          break;
        }
        const t = cur.tagName.toLowerCase();
        const sibs = [...(cur.parentElement?.children || [])].filter((c) => c.tagName === cur.tagName);
        parts.unshift(sibs.length > 1 ? `${t}:nth-of-type(${sibs.indexOf(cur) + 1})` : t);
      }
      return parts.join(' > ');
    };

    const labelOf = (el) => {
      const aria = el.getAttribute('aria-label');
      if (aria) return aria.trim();
      const forLabel = el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`) : null;
      const wrapped = forLabel || el.closest('label');
      const raw = wrapped ? wrapped.innerText : el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('title') || '';
      return raw.trim().replace(/\s+/g, ' ').slice(0, 60);
    };

    const seen = new Set();
    const groups = new Map();
    const deduplicated = [];
    let totalVisible = 0;

    for (const el of document.querySelectorAll(query)) {
      if (seen.has(el) || el.closest(`[${attr}]`)) continue;
      seen.add(el);
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (s.visibility === 'hidden' || s.display === 'none' || r.width < 2 || r.height < 2) continue;
      totalVisible++;

      const tag = el.tagName.toLowerCase();
      const role = el.getAttribute('role') || tag;
      const type = el.getAttribute('type') || undefined;
      const label = labelOf(el);
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
      const key = cls ? `${tag}|${role}|${type || ''}|${cls}` : '';
      const existing = key && groups.get(key);
      if (existing) {
        existing.count++;
        if (existing.samples.length < 3 && label && !existing.samples.includes(label)) existing.samples.push(label);
        continue;
      }
      const entry = {
        tag,
        role,
        type,
        label,
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        selector: selectorOf(el),
        bbox: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
        count: 1,
        samples: label ? [label] : [],
      };
      if (key) groups.set(key, entry);
      deduplicated.push(entry);
    }
    return { totalVisible, deduplicated };
  }, OVERLAY_ATTR);
}

async function installOverlay(page) {
  await page.evaluate((attr) => {
    if (document.getElementById('__ui_dr_overlay')) return;
    const style = document.createElement('style');
    style.setAttribute(attr, 'true');
    style.textContent = `
      #__ui_dr_overlay{position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden}
      #__ui_dr_cursor{position:fixed;left:0;top:0;width:22px;height:22px;opacity:0;transform:translate3d(-40px,-40px,0);transition:transform 110ms cubic-bezier(.2,.8,.2,1),opacity 80ms ease;filter:drop-shadow(0 1px 2px rgba(0,0,0,.45))}
      .__ui_dr_ripple{position:fixed;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:9999px;border:2.5px solid #2563eb;background:rgba(37,99,235,.18);animation:__ui_dr_r 320ms ease-out forwards}
      @keyframes __ui_dr_r{0%{transform:scale(.35);opacity:.95}100%{transform:scale(1.75);opacity:0}}
      #__ui_dr_key{position:fixed;padding:3px 8px;border-radius:6px;background:rgba(15,23,42,.88);color:#f8fafc;font:600 12px/1.3 ui-monospace,monospace;box-shadow:0 2px 8px rgba(0,0,0,.25);opacity:0;transition:opacity 100ms ease}
    `;
    document.head.appendChild(style);
    const root = document.createElement('div');
    root.id = '__ui_dr_overlay';
    root.setAttribute(attr, 'true');
    root.innerHTML =
      '<svg id="__ui_dr_cursor" viewBox="0 0 24 24" fill="none"><path d="M5 3L19 12L12.5 13.5L9.5 20L5 3Z" fill="#0f172a" stroke="#fff" stroke-width="1.8" stroke-linejoin="round"/></svg>' +
      '<div id="__ui_dr_key"></div>';
    document.body.appendChild(root);
  }, OVERLAY_ATTR);
}

async function updateOverlay(page, { x, y, ripple, key, anchor }) {
  await page.evaluate(
    ({ x, y, ripple, key, anchor }) => {
      const root = document.getElementById('__ui_dr_overlay');
      const cursor = document.getElementById('__ui_dr_cursor');
      if (cursor && x !== undefined) {
        cursor.style.opacity = '1';
        cursor.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
      }
      if (ripple && root && x !== undefined) {
        const ring = document.createElement('div');
        ring.className = '__ui_dr_ripple';
        ring.style.left = `${Math.round(x)}px`;
        ring.style.top = `${Math.round(y)}px`;
        root.appendChild(ring);
        setTimeout(() => ring.remove(), 360);
      }
      const badge = document.getElementById('__ui_dr_key');
      if (key && badge) {
        badge.textContent = key;
        badge.style.left = `${Math.round(anchor ? Math.min(innerWidth - 90, Math.max(8, anchor.x + anchor.width - 56)) : innerWidth - 90)}px`;
        badge.style.top = `${Math.round(anchor ? Math.max(8, anchor.y - 28) : innerHeight - 40)}px`;
        badge.style.opacity = '1';
        clearTimeout(window.__uiDrKeyTimer);
        window.__uiDrKeyTimer = setTimeout(() => (badge.style.opacity = '0'), 450);
      }
    },
    { x, y, ripple, key, anchor }
  );
}

async function detectOverlayRects(page) {
  return page.evaluate((attr) => {
    const query =
      '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[role="tooltip"],' +
      '[role="status"],[role="alert"],[aria-modal="true"],[data-open="true"],[data-state="open"],dialog[open]';
    const rects = [];
    for (const el of document.querySelectorAll(query)) {
      if (el.closest(`[${attr}]`)) continue;
      const s = getComputedStyle(el);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) continue;
      const r = el.getBoundingClientRect();
      if (r.width >= 4 && r.height >= 4) rects.push({ x: r.x, y: r.y, width: r.width, height: r.height });
    }
    return rects;
  }, OVERLAY_ATTR);
}

function finalizeCropBox(mode, rect, viewport) {
  const { width: vw, height: vh } = viewport;
  if (mode === 'viewport' || !rect) return { x: 0, y: 0, width: vw, height: vh };

  const pad = mode === 'element' ? 32 : 48;
  const minW = mode === 'element' ? 240 : 320;
  const minH = mode === 'element' ? 140 : 200;

  let x1 = Math.max(0, Math.floor(rect.x - pad));
  let y1 = Math.max(0, Math.floor(rect.y - pad));
  let x2 = Math.min(vw, Math.ceil(rect.x + rect.width + pad));
  let y2 = Math.min(vh, Math.ceil(rect.y + rect.height + pad));

  const expand = (a, b, min, max) => {
    if (b - a >= min) return [a, b];
    const half = Math.ceil((min - (b - a)) / 2);
    const na = Math.max(0, a - half);
    const nb = Math.min(max, na + min);
    return [Math.max(0, nb - min), nb];
  };
  [x1, x2] = expand(x1, x2, minW, vw);
  [y1, y2] = expand(y1, y2, minH, vh);

  let w = x2 - x1;
  let h = y2 - y1;
  if (mode === 'auto' && w * h >= vw * vh * 0.65) return { x: 0, y: 0, width: vw, height: vh };
  return { x: x1, y: y1, width: Math.max(2, w & ~1), height: Math.max(2, h & ~1) };
}

async function runStep(page, step, fallbackSelector, visual) {
  const selector = step.target || fallbackSelector;
  const loc = selector ? page.locator(selector).first() : null;
  let box = null;

  if (loc && step.action !== 'wait' && (await loc.count()) > 0) {
    await loc.scrollIntoViewIfNeeded().catch(() => {});
    box = await loc.boundingBox().catch(() => null);
  }

  const movePointer = async (ripple) => {
    if (!visual || !box) return;
    await updateOverlay(page, { x: box.x + box.width / 2, y: box.y + box.height / 2, ripple });
    await page.waitForTimeout(120);
  };

  const requireLoc = () => {
    if (!loc) throw new Error(`${step.action} requires target or selector`);
    return loc;
  };

  const timeout = 5000;
  const actions = {
    wait: async () => 250,
    hover: async () => {
      await movePointer(false);
      await requireLoc().hover({ timeout });
      return 180;
    },
    click: async () => {
      await movePointer(true);
      await requireLoc().click({ timeout });
      return 280;
    },
    dblclick: async () => {
      await movePointer(true);
      await requireLoc().dblclick({ timeout });
      return 280;
    },
    fill: async () => {
      await movePointer(true);
      await requireLoc().fill(String(step.value ?? ''), { timeout });
      return 200;
    },
    type: async () => {
      await movePointer(true);
      await requireLoc().click({ timeout });
      await requireLoc().pressSequentially(String(step.value ?? ''), { delay: 30 });
      return 220;
    },
    select: async () => {
      await movePointer(true);
      await requireLoc().selectOption(step.value, { timeout });
      return 220;
    },
    focus: async () => {
      await requireLoc().focus({ timeout });
      return 180;
    },
    press: async () => {
      if (loc && step.target) await loc.focus({ timeout }).catch(() => {});
      if (visual) {
        const active = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        });
        await updateOverlay(page, { key: step.key, anchor: active || box });
      }
      await page.keyboard.press(step.key);
      return 260;
    },
    scroll: async () => {
      if (loc && step.target) {
        await loc.evaluate((el, d) => el.scrollBy({ left: d.dx, top: d.dy, behavior: 'smooth' }), {
          dx: step.dx ?? 0,
          dy: step.dy ?? 300,
        });
      } else {
        await page.mouse.wheel(step.dx ?? 0, step.dy ?? 300);
      }
      return 300;
    },
  };

  const handler = actions[step.action];
  if (!handler) throw new Error(`Unsupported action "${step.action}"`);
  const defaultMs = await handler();
  await page.waitForTimeout(step.ms ?? defaultMs);
  return box;
}

async function runAssertions(page, spec, scopeSelector) {
  if (!spec) return [];
  const results = [];
  if (spec.visible) {
    results.push({ check: `visible(${spec.visible})`, passed: await page.locator(spec.visible).first().isVisible().catch(() => false) });
  }
  if (spec.hidden) {
    results.push({ check: `hidden(${spec.hidden})`, passed: await page.locator(spec.hidden).first().isHidden().catch(() => true) });
  }
  if (spec.text) {
    const text = (await page.locator(spec.target || scopeSelector || 'body').first().innerText().catch(() => '')) || '';
    results.push({ check: `text("${spec.text}")`, passed: text.includes(spec.text) });
  }
  if (spec.url) {
    results.push({ check: `url("${spec.url}")`, passed: page.url().includes(spec.url), detail: page.url() });
  }
  return results;
}

function encodeWebp({ rawFrames, cropBox, viewport, outputPath }) {
  if (!rawFrames.length) throw new Error('No frames captured');
  const { width: imgW, height: imgH } = readPngSize(rawFrames[0].file);
  const sx = imgW / viewport.width;
  const sy = imgH / viewport.height;
  const cw = Math.max(2, Math.min(imgW, Math.round(cropBox.width * sx)) & ~1);
  const ch = Math.max(2, Math.min(imgH, Math.round(cropBox.height * sy)) & ~1);
  const cx = Math.max(0, Math.min(imgW - cw, Math.round(cropBox.x * sx)));
  const cy = Math.max(0, Math.min(imgH - ch, Math.round(cropBox.y * sy)));

  const concatFile = path.join(path.dirname(rawFrames[0].file), 'frames.txt');
  const lines = [];
  rawFrames.forEach((f, i) => {
    const escaped = f.file.replace(/'/g, "'\\''");
    lines.push(`file '${escaped}'`);
    if (i < rawFrames.length - 1) {
      const dt = Math.min(1.2, Math.max(0.04, (rawFrames[i + 1].ts - f.ts) / 1000));
      lines.push(`duration ${dt.toFixed(3)}`);
    } else {
      lines.push('duration 1.100', `file '${escaped}'`);
    }
  });
  fs.writeFileSync(concatFile, lines.join('\n') + '\n', 'utf8');

  const res = spawnSync(
    'ffmpeg',
    [
      '-y', '-f', 'concat', '-safe', '0', '-i', concatFile,
      '-vf', `crop=${cw}:${ch}:${cx}:${cy},scale='min(960,iw)':-2:flags=lanczos`,
      '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', '82',
      '-compression_level', '4', '-loop', '0', '-fps_mode', 'vfr',
      outputPath,
    ],
    { encoding: 'utf8' }
  );
  if (res.status !== 0) throw new Error(`ffmpeg failed (${res.status}): ${res.stderr.slice(-400)}`);
}

async function renderContactSheet(browser, { title, id, viewport, cropBox, keyframes, sheetPath, diagFlags }) {
  const cols = Math.min(4, Math.max(1, keyframes.length));
  const tileW = cols <= 2 ? 480 : 340;
  const sheetW = Math.min(1600, Math.max(640, cols * (tileW + 16) + 32));
  const page = await browser.newPage({ viewport: { width: sheetW, height: 900 }, deviceScaleFactor: 1 });

  try {
    const payload = keyframes.map((kf) => ({
      label: kf.label,
      error: kf.error || null,
      failed: (kf.assertions || []).filter((a) => !a.passed).map((a) => a.check),
      expectChange: kf.expectChange,
      dataUrl: 'data:image/png;base64,' + fs.readFileSync(kf.file).toString('base64'),
    }));

    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"/><style>
      *{box-sizing:border-box}body{margin:0;padding:16px;background:#0f172a;color:#f8fafc;font-family:system-ui,"Noto Sans CJK SC","Noto Sans CJK TC",sans-serif}
      .hdr{display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;gap:12px}.title{font:600 15px/1.3 inherit}.meta{font:12px/1.3 ui-monospace,monospace;color:#94a3b8}
      .grid{display:grid;grid-template-columns:repeat(${cols},minmax(0,1fr));gap:12px}
      .card{background:#1e293b;border:1px solid #334155;border-radius:8px;overflow:hidden}.card.warn{border-color:#f59e0b}.card.fail{border-color:#ef4444}
      .bar{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 10px;font-size:12px;background:#0f172a;border-bottom:1px solid #334155}
      .lbl{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .b{flex-shrink:0;font:11px/1.4 ui-monospace,monospace;padding:1px 6px;border-radius:999px;background:#334155;color:#e2e8f0}
      .b.ok{background:#064e3b;color:#a7f3d0}.b.warn{background:#78350f;color:#fde68a}.b.fail{background:#7f1d1d;color:#fecaca}
      .wrap{background:#fff}canvas{display:block;width:100%;height:auto}.err{padding:6px 10px;font-size:11px;color:#fecaca;background:#450a0a}
    </style></head><body><div class="hdr"><div class="title" id="t"></div><div class="meta" id="m"></div></div><div class="grid" id="g"></div></body></html>`);

    const diffs = await page.evaluate(
      async ({ title, id, viewport, cropBox, payload, tileW, diagFlags }) => {
        document.getElementById('t').textContent = `${title} (${id})`;
        document.getElementById('m').textContent =
          `crop ${cropBox.width}x${cropBox.height} @ ${viewport.width}x${viewport.height}` +
          (diagFlags.length ? ` | ${diagFlags.join(', ')}` : '');
        const load = (src) => new Promise((res, rej) => Object.assign(new Image(), { onload() { res(this); }, onerror: rej, src }));

        const grid = document.getElementById('g');
        const out = [];
        let prev = null;

        for (let i = 0; i < payload.length; i++) {
          const item = payload[i];
          const img = await load(item.dataUrl);
          const sx = img.naturalWidth / viewport.width;
          const sy = img.naturalHeight / viewport.height;
          const sw = Math.round(cropBox.width * sx);
          const sh = Math.round(cropBox.height * sy);

          const canvas = document.createElement('canvas');
          canvas.width = tileW;
          canvas.height = Math.max(40, Math.round((sh / Math.max(1, sw)) * tileW));
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, Math.round(cropBox.x * sx), Math.round(cropBox.y * sy), sw, sh, 0, 0, canvas.width, canvas.height);

          const cur = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
          let diffPct = null;
          if (prev && prev.length === cur.length) {
            let changed = 0;
            for (let p = 0; p < cur.length; p += 4) {
              if (Math.abs(cur[p] - prev[p]) > 12 || Math.abs(cur[p + 1] - prev[p + 1]) > 12 || Math.abs(cur[p + 2] - prev[p + 2]) > 12) changed++;
            }
            diffPct = Number(((changed / (canvas.width * canvas.height)) * 100).toFixed(2));
          }
          prev = cur;

          const noVisualChange = i > 0 && item.expectChange && diffPct !== null && diffPct < 0.05;
          const failText = [item.error, ...item.failed].filter(Boolean).join(' | ');
          out.push({ diffPct, noVisualChange });

          const card = document.createElement('div');
          card.className = 'card' + (failText ? ' fail' : noVisualChange ? ' warn' : '');
          const badge = failText
            ? ['b fail', 'FAIL']
            : noVisualChange
              ? ['b warn', '0% ⚠']
              : diffPct !== null
                ? ['b ok', `Δ ${diffPct}%`]
                : ['b', 'base'];
          card.innerHTML = `<div class="bar"><div class="lbl"></div><span class="${badge[0]}">${badge[1]}</span></div><div class="wrap"></div>`;
          card.querySelector('.lbl').textContent = `${i + 1}. ${item.label}`;
          card.querySelector('.wrap').appendChild(canvas);
          if (failText) {
            const err = document.createElement('div');
            err.className = 'err';
            err.textContent = failText;
            card.appendChild(err);
          }
          grid.appendChild(card);
        }
        return out;
      },
      { title, id, viewport, cropBox, payload, tileW, diagFlags }
    );

    const h = await page.evaluate(() => Math.ceil(document.body.getBoundingClientRect().height));
    await page.setViewportSize({ width: sheetW, height: Math.max(120, Math.min(4000, h)) });
    await page.screenshot({ path: sheetPath, fullPage: true });
    return diffs;
  } finally {
    await page.close();
  }
}

async function openPreparedPage(browser, { url, viewport, dpr, colorScheme, setup }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: dpr, colorScheme: colorScheme || 'light' });
  const page = await context.newPage();
  const diag = collectDiagnostics(page);
  await page.goto(url, { waitUntil: 'load', timeout: 25000 });
  await page.evaluate(() => document.fonts?.ready).catch(() => {});
  await page.waitForTimeout(250);
  if (setup.length) {
    for (const step of setup) await runStep(page, step, null, false);
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.activeElement?.blur?.());
    await page.waitForTimeout(120);
  }
  return { context, page, diag };
}

function collectFlags(entries, kind) {
  const flags = [];
  for (const item of entries) {
    const tag = `[${kind}:${item.id}]`;
    if (item.error) flags.push(`${tag} error: ${item.error}`);
    if (item.horizontalOverflow?.overflowPx > 0) flags.push(`${tag} horizontal overflow +${item.horizontalOverflow.overflowPx}px`);
    if (item.consoleErrors.length) flags.push(`${tag} ${item.consoleErrors.length} console error(s)`);
    if (item.pageErrors.length) flags.push(`${tag} ${item.pageErrors.length} page error(s)`);
    if (item.failedRequests.length) flags.push(`${tag} ${item.failedRequests.length} failed request(s)`);
    for (const st of item.steps || []) {
      const sTag = `[${kind}:${item.id}:${st.label}]`;
      if (st.error) flags.push(`${sTag} ${st.error}`);
      if (st.noVisualChange) flags.push(`${sTag} 0% visual change after ${st.action}`);
      for (const a of st.assertions || []) if (!a.passed) flags.push(`${sTag} assertion failed: ${a.check}`);
    }
  }
  return flags;
}

function formatStarterReport(summary, outDir) {
  const lines = [
    '# UI 交付报告（临时）',
    '',
    `- **目标**：${summary.url}`,
    `- **覆盖**：静态 ${summary.static.length} 项 · 交互 ${summary.interactive.length} 项`,
    `- **自动检查**：${summary.flags.length ? `发现 ${summary.flags.length} 项告警` : '无自动异常（需完成视觉核查）'}`,
    '',
  ];
  if (summary.flags.length) {
    lines.push('## 自动告警', '', ...summary.flags.map((f) => `- ${f}`), '');
  }
  if (summary.static.length) {
    lines.push('## 静态布局', '');
    for (const s of summary.static) {
      const st = s.error ? `FAIL: ${s.error}` : s.horizontalOverflow?.overflowPx > 0 ? `WARN: 横向溢出 +${s.horizontalOverflow.overflowPx}px` : '待视觉核查';
      lines.push(`### ${s.title} (\`${s.viewport.width}x${s.viewport.height}\`) — ${st}`, '');
      if (s.file) lines.push(`![${s.title}](${path.relative(outDir, s.file)})`, '');
    }
  }
  if (summary.interactive.length) {
    lines.push('## 交互组件', '');
    for (const c of summary.interactive) {
      const steps = (c.steps || []).map((s) => `\`${s.label}\``).join(' → ');
      const warns = (c.steps || []).filter((s) => s.noVisualChange).length;
      const fails = (c.steps || []).filter((s) => s.error || (s.assertions || []).some((a) => !a.passed)).length;
      const st = c.error || fails ? 'FAIL' : warns ? `WARN (${warns}步无变化)` : '待视觉核查';
      lines.push(`### ${c.title} — ${st}`, '', `步骤：${steps}`, '');
      if (c.clipFile) lines.push(`![${c.title}](${path.relative(outDir, c.clipFile)})`, '');
    }
  }
  return lines.join('\n');
}

async function cmdInspect(url, opts) {
  const { chromium } = await loadPlaywright();
  const viewports = (opts.viewports || '375x812,1280x800').split(',').map(parseViewport);
  const browser = await chromium.launch({ headless: true });

  try {
    const report = { url, title: '', viewports: [], interactive: { totalVisible: 0, deduplicated: [] } };
    const seen = new Set();

    for (const viewport of viewports) {
      const { context, page, diag } = await openPreparedPage(browser, { url, viewport, dpr: 1, setup: [] });
      if (!report.title) report.title = await page.title();
      const horizontalOverflow = await checkHorizontalOverflow(page);
      const scanned = await scanInteractive(page);
      report.interactive.totalVisible = Math.max(report.interactive.totalVisible, scanned.totalVisible);
      for (const item of scanned.deduplicated) {
        if (!seen.has(item.selector)) {
          seen.add(item.selector);
          report.interactive.deduplicated.push({ ...item, discoveredAt: `${viewport.width}x${viewport.height}` });
        }
      }
      report.viewports.push({ viewport, horizontalOverflow, ...diag });
      await context.close();
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await browser.close();
  }
}

async function cmdRun(planPath, opts) {
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'));
  const slug = path.basename(planPath, path.extname(planPath)).replace(/[^a-z0-9_-]/gi, '-') || 'page';
  const outDir = path.resolve(opts.out || path.join(os.tmpdir(), 'ui-delivery-report', `${slug}-${Date.now()}`));
  const [staticDir, clipsDir, sheetsDir] = ['static', 'clips', 'sheets'].map((d) => path.join(outDir, d));
  for (const dir of [staticDir, clipsDir, sheetsDir]) fs.mkdirSync(dir, { recursive: true });

  const only = opts.only ? new Set(opts.only.split(',').map((s) => s.trim()).filter(Boolean)) : null;
  const summaryPath = path.join(outDir, 'summary.json');
  const prev = only && fs.existsSync(summaryPath) ? JSON.parse(fs.readFileSync(summaryPath, 'utf8')) : null;
  const staticMap = new Map((prev?.static || []).map((x) => [x.id, x]));
  const interactiveMap = new Map((prev?.interactive || []).map((x) => [x.id, x]));

  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch({ headless: true });

  try {
    for (const item of plan.static || []) {
      if (only && !only.has(item.id)) continue;
      const viewport = item.viewport || plan.viewport || DEFAULT_VIEWPORT;
      const outFile = path.join(staticDir, `${item.id}.png`);
      let context;
      let diag = { consoleErrors: [], pageErrors: [], failedRequests: [] };
      let horizontalOverflow = null;
      let error = null;

      try {
        const opened = await openPreparedPage(browser, {
          url: item.url || plan.url,
          viewport,
          dpr: 2,
          colorScheme: item.colorScheme,
          setup: [...(plan.setup || []), ...(item.setup || [])],
        });
        context = opened.context;
        diag = opened.diag;
        horizontalOverflow = await checkHorizontalOverflow(opened.page);
        await opened.page.screenshot({ path: outFile, fullPage: item.fullPage !== false });
      } catch (e) {
        error = e.message || String(e);
      } finally {
        await context?.close();
      }

      staticMap.set(item.id, {
        id: item.id,
        title: item.title || item.id,
        viewport,
        file: error ? null : outFile,
        horizontalOverflow,
        ...diag,
        error,
      });
    }

    for (const item of plan.interactive || []) {
      if (only && !only.has(item.id)) continue;
      const viewport = item.viewport || plan.viewport || DEFAULT_VIEWPORT;
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `ui-delivery-report-${item.id}-`));
      const rawFrames = [];
      const keyframes = [];
      const stepResults = [];
      let context;
      let diag = { consoleErrors: [], pageErrors: [], failedRequests: [] };
      let clipFile = null;
      let sheetFile = null;
      let cropBox = { x: 0, y: 0, width: viewport.width, height: viewport.height };
      let error = null;

      try {
        const opened = await openPreparedPage(browser, {
          url: item.url || plan.url,
          viewport,
          dpr: 1,
          colorScheme: item.colorScheme,
          setup: [...(plan.setup || []), ...(item.setup || [])],
        });
        context = opened.context;
        diag = opened.diag;
        const { page } = opened;
        await installOverlay(page);

        let unionRect = null;
        if (item.selector) {
          const root = page.locator(item.selector).first();
          await root.scrollIntoViewIfNeeded().catch(() => {});
          unionRect = unionRects(unionRect, await root.boundingBox().catch(() => null));
        }

        const cdp = await context.newCDPSession(page);
        let recording = true;
        cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
          if (recording) {
            const file = path.join(tmpDir, `raw_${String(rawFrames.length + 1).padStart(4, '0')}.png`);
            fs.writeFileSync(file, Buffer.from(data, 'base64'));
            rawFrames.push({ file, ts: performance.now() });
          }
          cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
        });
        await cdp.send('Page.startScreencast', {
          format: 'png',
          everyNthFrame: 1,
          maxWidth: viewport.width,
          maxHeight: viewport.height,
        });

        for (const [i, step] of (item.steps || [{ label: 'default', action: 'wait', ms: 200 }]).entries()) {
          const before = rawFrames.length;
          let stepErr = null;
          let assertions = [];
          try {
            unionRect = unionRects(unionRect, await runStep(page, step, item.selector, true));
            if (item.selector) {
              unionRect = unionRects(unionRect, await page.locator(item.selector).first().boundingBox().catch(() => null));
            }
            for (const r of await detectOverlayRects(page)) unionRect = unionRects(unionRect, r);
            assertions = await runAssertions(page, step.assert, item.selector);
          } catch (e) {
            stepErr = e.message || String(e);
          }

          const kfPath = path.join(tmpDir, `kf_${String(i + 1).padStart(2, '0')}.png`);
          recording = false;
          await page.evaluate(() => { const ov = document.getElementById('__ui_dr_overlay'); if (ov) ov.style.visibility = 'hidden'; });
          await page.screenshot({ path: kfPath, type: 'png' });
          await page.evaluate(() => { const ov = document.getElementById('__ui_dr_overlay'); if (ov) ov.style.visibility = ''; });
          recording = true;

          if (rawFrames.length === before) {
            const fallback = path.join(tmpDir, `raw_${String(rawFrames.length + 1).padStart(4, '0')}.png`);
            fs.copyFileSync(kfPath, fallback);
            rawFrames.push({ file: fallback, ts: performance.now() });
          }

          const label = step.label || step.action;
          const expectChange = step.expectChange ?? CHANGE_ACTIONS.has(step.action);
          keyframes.push({ label, file: kfPath, error: stepErr, assertions, expectChange });
          stepResults.push({ label, action: step.action, error: stepErr, assertions, pixelDiffPct: null, noVisualChange: false });
        }

        await page.waitForTimeout(120);
        recording = false;
        await cdp.send('Page.stopScreencast').catch(() => {});
        await cdp.detach().catch(() => {});

        cropBox = finalizeCropBox(item.clip || 'auto', unionRect, viewport);
        clipFile = path.join(clipsDir, `${item.id}.webp`);
        encodeWebp({ rawFrames, cropBox, viewport, outputPath: clipFile });

        sheetFile = path.join(sheetsDir, `${item.id}.png`);
        const diagFlags = [
          diag.consoleErrors.length && `${diag.consoleErrors.length} console err`,
          diag.pageErrors.length && `${diag.pageErrors.length} page err`,
          diag.failedRequests.length && `${diag.failedRequests.length} req fail`,
        ].filter(Boolean);

        const diffs = await renderContactSheet(browser, {
          title: item.title || item.id,
          id: item.id,
          viewport,
          cropBox,
          keyframes,
          sheetPath: sheetFile,
          diagFlags,
        });
        diffs.forEach((d, i) => Object.assign(stepResults[i], { pixelDiffPct: d.diffPct, noVisualChange: d.noVisualChange }));
      } catch (e) {
        error = e.message || String(e);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        await context?.close();
      }

      interactiveMap.set(item.id, {
        id: item.id,
        title: item.title || item.id,
        viewport,
        cropBox,
        clipFile,
        sheetFile,
        frameCount: rawFrames.length,
        steps: stepResults,
        ...diag,
        error,
      });
    }
  } finally {
    await browser.close();
  }

  const staticItems = (plan.static || []).map((s) => staticMap.get(s.id)).filter(Boolean);
  const interactiveItems = (plan.interactive || []).map((c) => interactiveMap.get(c.id)).filter(Boolean);
  const flags = [...collectFlags(staticItems, 'static'), ...collectFlags(interactiveItems, 'interactive')];
  const summary = {
    url: plan.url,
    outDir,
    generatedAt: new Date().toISOString(),
    flags,
    static: staticItems,
    interactive: interactiveItems,
  };

  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');
  const reportPath = path.join(outDir, 'report.md');
  fs.writeFileSync(reportPath, formatStarterReport(summary, outDir), 'utf8');
  console.log(JSON.stringify({ outDir, summaryPath, reportPath, staticCount: staticItems.length, interactiveCount: interactiveItems.length, flags }, null, 2));
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      viewports: { type: 'string' },
      out: { type: 'string' },
      only: { type: 'string' },
    },
  });
  const [command, target] = positionals;
  if (command === 'inspect' && target) return cmdInspect(target, values);
  if (command === 'run' && target) return cmdRun(target, values);
  console.log(
    'Usage:\n' +
      '  node capture.mjs inspect <url> [--viewports 375x812,1280x800]\n' +
      '  node capture.mjs run <plan.json> [--out dir] [--only id1,id2]'
  );
  process.exit(command ? 1 : 0);
}

main().catch((e) => {
  console.error(e.stack || e.message || String(e));
  process.exit(1);
});
