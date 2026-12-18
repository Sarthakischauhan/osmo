// Smoke test for a packaged Osmo app: `node scripts/smoke-packaged.js <path to the app's executable>`.
//
// Launches the app the way a user would (no OSMO_DESKTOP_URL, so it starts its bundled Python server) and passes once
// 1. the bundled server answers /api/health and proves this launch's token (the Python runtime, the server and the
//    core_server from PyPI all made it into the package), and serves the web app;
// 2. the workspace, orb, audio and overlay windows have loaded that web app with their preload bridges: React has
//    rendered the workspace and the orb, the hidden audio window (which shows nothing) has window.osmoAudio to run on,
//    and the overlay window has booted its renderer, with WebGL or, on a runner without a GPU, without it (logged, not
//    a failure: it then draws nothing, and computer support works the same).
// The windows are read over Chrome DevTools Protocol on a local port. Used by .github/workflows/desktop.yml.
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const ORIGIN = 'http://127.0.0.1:8787';
const DEBUG_PORT = 9333;
const TIMEOUT_MS = Number(process.env.OSMO_SMOKE_TIMEOUT_MS ?? 180_000);

/** The windows runApp opens, by the URL each loads. */
export const WINDOWS = { workspace: `${ORIGIN}/`, orb: `${ORIGIN}/#orb`, audio: `${ORIGIN}/#audio`, overlay: `${ORIGIN}/#overlay` };

const loaded = "document.readyState === 'complete'";
const rendered = "(document.getElementById('root')?.childElementCount ?? 0) > 0";
/** What each window must show once it is up: an expression evaluated in its page. */
export const READY = {
  workspace: `${loaded} && window.osmoDesktop !== undefined && ${rendered}`,
  orb: `${loaded} && window.osmoDesktop !== undefined && document.documentElement.classList.contains('osmo-orb-window') && ${rendered}`,
  audio: `${loaded} && window.osmoAudio !== undefined`,
  // OverlayApp sets data-overlay once its renderer is created: 'webgl', or 'unsupported' with no WebGL.
  overlay: `${loaded} && window.osmoOverlay !== undefined && document.documentElement.classList.contains('osmo-overlay-window') && ['webgl', 'unsupported'].includes(document.documentElement.dataset.overlay)`,
};

/** What to log of a window once it is up: an expression evaluated in its page. */
export const REPORT = { overlay: 'document.documentElement.dataset.overlay' };

/** The DevTools page target of each window, or the names of the windows that have none yet. */
export function findWindows(targets) {
  const pages = targets.filter(target => target.type === 'page');
  const found = {};
  const missing = [];
  for (const [name, url] of Object.entries(WINDOWS)) {
    // The audio window may carry ?debugAudio=1 before its hash.
    const page = pages.find(target => target.url === url || (name === 'audio' && target.url.startsWith(`${ORIGIN}/?`) && target.url.endsWith('#audio')));
    if (page) found[name] = page; else missing.push(name);
  }
  return { found, missing };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(what, deadline, check) {
  let last = 'not tried';
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
      last = `got ${JSON.stringify(value)}`;
    } catch (error) { last = String(error?.message ?? error); }
    await sleep(500);
  }
  throw new Error(`Timed out waiting for ${what} (last error: ${last})`);
}

/** Evaluate an expression in a page over its DevTools WebSocket. */
function evaluate(webSocketDebuggerUrl, expression) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(webSocketDebuggerUrl);
    const timer = setTimeout(() => { socket.close(); reject(new Error('DevTools did not answer')); }, 5000);
    socket.onerror = () => { clearTimeout(timer); reject(new Error('DevTools socket error')); };
    socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    socket.onmessage = message => {
      const reply = JSON.parse(String(message.data));
      if (reply.id !== 1) return;
      clearTimeout(timer);
      socket.close();
      if (reply.error || reply.result?.exceptionDetails) reject(new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails)));
      else resolve(reply.result.result.value);
    };
  });
}

async function smoke(executable) {
  const token = randomBytes(32).toString('hex');
  // No OSMO_DESKTOP_URL: the app starts and trusts its own bundled server, as it does for a user.
  const { OSMO_DESKTOP_URL: _external, ...env } = process.env;
  const app = spawn(executable, [`--remote-debugging-port=${DEBUG_PORT}`, '--remote-allow-origins=*'], {
    env: { ...env, OSMO_DESKTOP_TOKEN: token },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  let exit;
  app.on('exit', (code, signal) => { exit = `exited with ${signal ?? code}`; });
  app.on('error', error => { exit = `could not start: ${error.message}`; });
  const deadline = Date.now() + TIMEOUT_MS;
  const alive = () => { if (exit) throw new Error(`The app ${exit}`); };
  try {
    await until('the bundled server to prove this launch\'s token', deadline, async () => {
      alive();
      const health = await fetch(`${ORIGIN}/api/health`, { headers: { 'X-Osmo-Desktop-Token': token }, signal: AbortSignal.timeout(2000) });
      return health.ok && health.headers.get('x-osmo-desktop-token') === token;
    });
    console.log('✓ bundled server is up and holds this launch\'s token');
    const page = await fetch(`${ORIGIN}/`, { headers: { 'X-Osmo-Desktop-Token': token } });
    if (!page.ok || !(await page.text()).includes('<div id="root">')) throw new Error(`The server did not serve the web app (HTTP ${page.status})`);
    console.log('✓ bundled server serves the web app');

    const windows = await until('the workspace, orb, audio and overlay windows', deadline, async () => {
      alive();
      const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`, { signal: AbortSignal.timeout(2000) })).json();
      const { found, missing } = findWindows(targets);
      if (missing.length) throw new Error(`no window yet for ${missing.join(', ')}`);
      return found;
    });
    for (const [name, target] of Object.entries(windows)) {
      await until(`the ${name} window to render`, deadline, async () => {
        alive();
        return await evaluate(target.webSocketDebuggerUrl, READY[name]);
      });
      const detail = REPORT[name] ? ` (${await evaluate(target.webSocketDebuggerUrl, REPORT[name])})` : '';
      console.log(`✓ ${name} window is up${detail}: ${READY[name]}`);
    }
    alive();
    console.log('Packaged app smoke test passed');
  } finally {
    app.kill('SIGTERM');
    for (let i = 0; i < 20 && !exit; i++) await sleep(500);
    if (!exit) app.kill('SIGKILL');
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [executable] = process.argv.slice(2);
  if (!executable) {
    console.error('Usage: node scripts/smoke-packaged.js <path to the packaged app executable>');
    process.exit(2);
  }
  smoke(executable).then(() => process.exit(0), error => {
    console.error(`Packaged app smoke test failed: ${error.message}`);
    process.exit(1);
  });
}
