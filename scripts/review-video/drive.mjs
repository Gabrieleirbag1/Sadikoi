// Drives the Sadikoi iOS app in the Simulator for the App Store review video (run by .github/workflows/review-video.yml).
// Taps, typing and swipes are real touches (XCUITest); the page is only read (through bridge.js) to know where to tap.
//
//   node scripts/review-video/drive.mjs   (env: UDID, DB, SHOTS)
import { remote } from 'webdriverio';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';

const UDID = process.env.UDID;
const DB = process.env.DB;
const SHOTS = process.env.SHOTS || 'shots';
const stamp = Date.now().toString().slice(-5);
const NEW_USER = { username: `alex${stamp}`, email: `alex${stamp}@sadikoi.test`, password: 'MyDemoPassw0rd!' };
const REVIEW = { email: process.env.REVIEW_EMAIL || 'review@sadikoi.test', password: process.env.REVIEW_PASSWORD || 'ReviewPassw0rd!2026' };
fs.mkdirSync(SHOTS, { recursive: true });

const sql = q => execFileSync('python3', ['-c',
  'import sqlite3,sys\nfor r in sqlite3.connect(sys.argv[1]).execute(sys.argv[2]): print("|".join(map(str, r)))', DB, q]).toString().trim();

const driver = await remote({
  hostname: '127.0.0.1', port: 4723, path: '/', logLevel: 'warn', connectionRetryTimeout: 900000,
  capabilities: {
    platformName: 'iOS',
    'appium:automationName': 'XCUITest',
    'appium:udid': UDID,
    'appium:platformVersion': process.env.SIM_VERSION,
    'appium:bundleId': 'com.missclick.sadikoi',
    'appium:noReset': true,
    'appium:newCommandTimeout': 600,
    'appium:wdaLaunchTimeout': 900000,
    'appium:wdaConnectionTimeout': 900000,
  },
});

const sleep = ms => new Promise(r => setTimeout(r, ms));
let step = 0;
const shot = async name => { try { await native(); await driver.saveScreenshot(`${SHOTS}/${String(++step).padStart(2, '0')}-${name}.png`); } catch {} };

// ---------- page access: bridge.js (added to the CI build) polls this server and runs what we send ----------
// Appium can't attach to the WebView of recent iOS simulators ("Empty page dictionary"): touches stay native (XCUITest).
const queue = [];          // commands waiting for the page
const waiting = [];        // page requests waiting for a command (long polling)
const pending = new Map(); // id -> resolve
let nextId = 0, lastSeen = 0;
const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Content-Type', 'application/json');
  lastSeen = Date.now();
  if (req.method === 'OPTIONS') return res.end();
  if (req.url.startsWith('/next')) {
    if (queue.length) return res.end(JSON.stringify(queue.shift()));
    const entry = { res, timer: setTimeout(() => { const i = waiting.indexOf(entry); if (i >= 0) waiting.splice(i, 1); res.end('{}'); }, 20000) };
    return waiting.push(entry);
  }
  if (req.url.startsWith('/result')) {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const { id, result, error } = JSON.parse(body);
      pending.get(id)?.({ result, error });
      pending.delete(id);
      res.end('{}');
    });
    return;
  }
  res.statusCode = 404; res.end('{}');
});
server.listen(9999, '127.0.0.1');

function send(code, timeout = 30000) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Page did not answer')); }, timeout);
    pending.set(id, value => { clearTimeout(timer); resolve(value); });
    const command = { id, code };
    const entry = waiting.shift();
    if (entry) { clearTimeout(entry.timer); entry.res.end(JSON.stringify(command)); } else queue.push(command);
  });
}
async function js(fn, ...args) {
  const { result, error } = await send(`(${fn})(...${JSON.stringify(args)})`);
  if (error) throw new Error(`In page: ${error}`);
  return result;
}
async function web() {
  for (let i = 0; i < 120; i++) {
    if (Date.now() - lastSeen < 25000) { try { if (await js(() => 1) === 1) return; } catch {} }
    if (i % 10 === 0) console.log('waiting for the page bridge...');
    await sleep(1000);
  }
  throw new Error('The page never reached the bridge (bridge.js missing from the build?)');
}
const native = async () => {};

// ---------- DOM helpers (run inside the WebView) ----------
function findInPage(selector, text) {
  const re = text ? new RegExp(text, 'i') : null;
  const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
  return [...document.querySelectorAll(selector)].find(el => visible(el) && (!re || re.test(el.textContent || el.value || el.title || ''))) || null;
}
const FIND = `(${findInPage})`;

async function locate(selector, text, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const rect = await js((find, sel, txt) => {
      const el = eval(find)(sel, txt);
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, disabled: !!el.disabled, w: innerWidth };
    }, FIND, selector, text || null);
    if (rect && !rect.disabled) return rect;
    await sleep(400);
  }
  throw new Error(`Not found: ${selector} ${text || ''}`);
}

// CSS pixels -> screen points (the WebView fills the screen; viewport-fit=cover).
let scale = null;
async function toScreen(p) {
  if (scale === null) {
    await native();
    const { width } = await driver.getWindowRect();
    scale = width / p.w;
  }
  return { x: Math.round(p.x * scale), y: Math.round(p.y * scale) };
}

async function touch(x, y) {
  await native();
  await driver.action('pointer', { parameters: { pointerType: 'touch' } })
    .move({ x, y, origin: 'viewport' }).down().pause(60).up().perform();
}

/** Real tap on the element; falls back to a DOM click if `check` says nothing happened. */
async function tap(selector, text, { after = 900, check } = {}) {
  const rect = await locate(selector, text);
  await sleep(350);
  await touch(...Object.values(await toScreen(rect)));
  await sleep(after);
  if (check && !(await check())) {
    console.log(`tap fallback: ${selector} ${text || ''}`);
    await js((find, sel, txt) => eval(find)(sel, txt)?.click(), FIND, selector, text || null);
    await sleep(after);
  }
}

async function type(selector, value) {
  await tap(selector, null, { after: 500 });
  await native();
  // One key at a time: WebDriverAgent rejects a whole word ("Key Up action is not balanced").
  for (const char of value) {
    try { await driver.keys([char]); } catch (e) { console.log('key failed:', char, e.message.split('\n')[0]); break; }
  }
  await sleep(400);
  // Fallback: the value didn't arrive through the keyboard.
  const ok = await js(sel => document.querySelector(sel)?.value, selector);
  if (ok !== value) {
    console.log(`type fallback for ${selector} (got ${JSON.stringify(ok)})`);
    await js((sel, v) => {
      const el = document.querySelector(sel);
      el.value = v;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, selector, value);
  }
  await sleep(300);
}

const exists = async (selector, text) => js((find, sel, txt) => !!eval(find)(sel, txt), FIND, selector, text || null);
async function waitFor(selector, text, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await exists(selector, text)) return; await sleep(500); }
  await shot('timeout');
  throw new Error(`Timeout waiting for ${selector} ${text || ''}`);
}
// Taking the focus away closes the iOS keyboard (WebDriverAgent can't find a key to dismiss it).
async function hideKeyboard() { await js(() => document.activeElement?.blur()); await sleep(600); }

async function closeTutorial() {
  for (let i = 0; i < 6; i++) {
    if (await exists('app-tutorial-modal .tutorial-footer button')) {
      await sleep(1800);
      await tap('app-tutorial-modal .tutorial-footer button', null, { after: 1000 });
      return;
    }
    await sleep(500);
  }
}
const captchaReady = () => waitFor('form button[type=submit]:not([disabled])', null, 30000);

async function swipe(fromX, toX, y) {
  const a = await toScreen({ x: fromX, y, w: null }), b = await toScreen({ x: toX, y, w: null });
  await native();
  await driver.action('pointer', { parameters: { pointerType: 'touch' } })
    .move({ x: a.x, y: a.y, origin: 'viewport' }).down()
    .move({ x: b.x, y: b.y, origin: 'viewport', duration: 350 }).up().perform();
}

// Visible finger: the Simulator's recording shows no touches.
async function injectTouchIndicator() {
  await js(() => {
    if (window.__touchIndicator) return;
    window.__touchIndicator = true;
    addEventListener('touchstart', e => {
      for (const t of e.changedTouches) {
        const d = document.createElement('div');
        d.style.cssText = `position:fixed;left:${t.clientX - 22}px;top:${t.clientY - 22}px;width:44px;height:44px;border-radius:50%;
          background:rgba(120,120,120,.35);border:2px solid rgba(255,255,255,.85);pointer-events:none;z-index:2147483647;
          transition:transform .45s ease-out, opacity .45s ease-out;`;
        document.documentElement.appendChild(d);
        requestAnimationFrame(() => requestAnimationFrame(() => { d.style.transform = 'scale(1.5)'; d.style.opacity = '0'; }));
        setTimeout(() => d.remove(), 600);
      }
    }, { capture: true, passive: true });
  });
}

// ====================================================================================
try {
  await web();
  await waitFor('.auth-mode-switcher button', null, 60000);
  await injectTouchIndicator();
  await sleep(2000);
  fs.writeFileSync(`${SHOTS}/ready`, '');   // the workflow starts recording when this file appears
  await sleep(2500);

  // ---------- 1) Account: register with "Login" checked ----------
  await tap('.auth-mode-switcher button', 'register|inscrire');
  await type('#username', NEW_USER.username);
  await type('#email', NEW_USER.email);
  await hideKeyboard();
  // "Login" box: shown being checked (log in right after signing up).
  if (await js(() => document.querySelector('#login')?.checked)) await tap('#login', null, { after: 500 });
  await tap('#login', null, { after: 900 });
  await type('#password', NEW_USER.password);
  await type('#confirmPassword', NEW_USER.password);
  await hideKeyboard();
  await captchaReady(); await sleep(800);
  await tap('form button[type=submit]', null, { after: 1500 });
  await shot('register-sent');

  await waitFor('.otp-box');
  await sleep(1200);
  const code = sql(`SELECT s.auth_code FROM user_security s JOIN users u ON u.id = s.user_id WHERE u.username='${NEW_USER.username}' ORDER BY s.id DESC LIMIT 1`);
  console.log('device code', code);
  await tap('.otp-box', null, { after: 300 });
  await native();
  for (const digit of code) { try { await driver.keys([digit]); } catch {} await sleep(250); }
  const typed = await js(() => [...document.querySelectorAll('.otp-box')].map(i => i.value).join(''));
  if (typed !== code) {
    console.log(`otp fallback (got ${typed})`);
    await js(c => [...document.querySelectorAll('.otp-box')].forEach((el, i) => { el.value = c[i]; el.dispatchEvent(new Event('input', { bubbles: true })); }), code);
  }
  await hideKeyboard();
  await sleep(800);
  await tap('button', '^\\s*(verify device|vérifier l\'appareil)\\s*$', { after: 2500 });
  await closeTutorial();
  await shot('registered');

  // Profile -> Delete account (NOT confirmed) -> Logout
  await tap('app-home-footer .icon-button:has(img[alt="Account"])', null, { after: 1500 });
  await locate('.danger-actions'); await sleep(800);
  await tap('.danger-actions button', 'delete account|supprimer le compte', { after: 1800 });
  await shot('delete-modal');
  await tap('.modal-footer .background-danger', 'close|fermer', { after: 1200 });
  await tap('.danger-actions button', 'logout|déconnexion', { after: 1500 });
  await tap('.logout-container button.background-danger', null, { after: 2000 });

  // Login with the review account (no emailed code for it)
  await waitFor('#username');
  await sleep(800);
  await type('#username', REVIEW.email);
  await type('#password', REVIEW.password);
  await hideKeyboard();
  await captchaReady(); await sleep(800);
  await tap('form button[type=submit]', null, { after: 2500 });
  await closeTutorial();
  await shot('review-logged-in');

  // ---------- 2) Group: answer the daily question, chat, block Gabriel ----------
  await tap('.group-grid-item-name, .group-list-item-name', 'Review Group', { after: 2500, check: () => exists('app-vote-bubbles, app-question') });
  await closeTutorial();
  await waitFor('app-vote-bubbles canvas');
  await sleep(1500);
  for (let attempt = 0; attempt < 6 && !(await exists('.vote-bubbles-submit button')); attempt++) {
    const ball = await js(() => {
      const box = document.querySelector('app-vote-bubbles .vote-bubbles-box');
      const cmp = window.ng?.getComponent(document.querySelector('app-vote-bubbles'));
      const c = cmp?.engine?.candidates.find(c => c.name === 'Alice') || cmp?.engine?.candidates[0];
      if (!c) return null;
      const r = box.getBoundingClientRect();
      return { x: r.left + c.x, y: r.top + c.y, w: innerWidth };
    });
    if (!ball) { console.log('no ball position'); break; }
    await touch(...Object.values(await toScreen(ball)));
    await sleep(1200);
  }
  if (!(await exists('.vote-bubbles-submit button'))) {
    console.log('bubble fallback');
    await js(() => [...document.querySelectorAll('app-vote-bubbles ul.sr-only button')].find(b => /alice/i.test(b.textContent))?.click());
    await sleep(1000);
  }
  await tap('.vote-bubbles-submit button', null, { after: 2500 });
  await closeTutorial();
  await shot('voted');

  await type('.chat-input-area textarea', 'Hi everyone! See you on Saturday');
  await tap('.chat-input-area button.background-secondary', null, { after: 1800 });
  await hideKeyboard();
  await shot('message-sent');

  await tap('button.chat-avatar-btn[title="Gabriel"]', null, { after: 1500, check: () => exists('.chat-profile-popover') });
  await tap('.chat-profile-popover .user-profile-action', '^\\s*(block|bloquer)\\s*$', { after: 1500 });
  await tap('.modal .background-danger', '^\\s*(block|bloquer)\\s*$', { after: 2200 });
  await shot('blocked');

  // ---------- 3) Navigate: profile, swipe, settings ----------
  await tap('app-home-footer .icon-button:has(img[alt="Account"])', null, { after: 1800 });
  const w = await js(() => innerWidth), h = await js(() => innerHeight);
  await swipe(60, w - 60, Math.round(h / 2)); await sleep(1500);    // swipe right: back to the group
  await swipe(w - 60, 60, Math.round(h / 2)); await sleep(1500);    // swipe left: profile again
  await tap('.menu-button', null, { after: 2500 });
  await shot('settings');
  await sleep(1500);

  console.log('blocks:', sql('SELECT blocker_id, blocked_id FROM user_blocks'));
  console.log('last message:', sql('SELECT content FROM chat_messages ORDER BY id DESC LIMIT 1'));
  fs.writeFileSync(`${SHOTS}/done`, '');
} catch (e) {
  console.error(e);
  await shot('error');
  try { await web(); fs.writeFileSync(`${SHOTS}/page.html`, await driver.getPageSource()); } catch {}
  process.exitCode = 1;
} finally {
  await Promise.race([driver.deleteSession().catch(() => {}), sleep(15000)]);
  process.exit(process.exitCode || 0);
}
