import { test, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { desktopCapturer, fake } from './support/electron-stub.js';
import { CHANNELS } from '../src/session-contract.js';
import { SWITCH_ACCELERATOR } from '../src/window-mode.js';

// src/app.js against a stand-in for Electron: the windows, the session in main, and what each window may ask of it.
const ORIGIN = 'http://127.0.0.1:18787';
process.env.OSMO_DESKTOP_URL = ORIGIN;
// A server the user runs with this token, as `OSMO_DESKTOP_TOKEN=... make server` would.
const TOKEN = 'launch-secret';
process.env.OSMO_DESKTOP_TOKEN = TOKEN;
const requests = [];
globalThis.fetch = async (url, init) => { requests.push({ url, init }); return { ok: true, json: async () => ({ automations: [], runs: [] }) }; };
register('./support/electron-hooks.js', import.meta.url);

class FakeSocket {
  static all = [];
  constructor(url, protocols) { this.url = url; this.protocols = protocols; this.readyState = 0; this.sent = []; FakeSocket.all.push(this); }
  send(data) { this.sent.push(data); }
  close() { this.readyState = 3; this.closed = true; queueMicrotask(() => this.onclose?.({})); }
  open() { this.readyState = 1; this.onopen?.({}); }
  message(data) { this.onmessage?.({ data }); }
  json() { return this.sent.filter(item => typeof item === 'string').map(item => JSON.parse(item)); }
}
globalThis.WebSocket = FakeSocket;

const { runApp } = await import('../src/app.js');
const settle = () => new Promise(resolve => setImmediate(resolve));

const audioWindow = () => fake.windows.find(win => win.url === `${ORIGIN}/#audio`);
const workspace = () => fake.windows.find(win => win.url === ORIGIN);
const orb = () => fake.windows.find(win => win.url === `${ORIGIN}/#orb`);
const overlayWindow = () => fake.windows.find(win => win.url === `${ORIGIN}/#overlay`);
const asked = (win, channel) => win.webContents.sent.filter(([name]) => name === channel).map(([, payload]) => payload);

/** What Electron hands a handler: the window's contents and its main frame. */
const from = win => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
const call = (win, channel, ...args) => fake.handlers.get(channel)(from(win), ...args);

before(() => { runApp(); });
beforeEach(async () => { await settle(); });

test('the app starts in the orb: the always-on-top orb is showing, the workspace and the audio renderer are not', () => {
  assert.equal(workspace().options.title, 'Osmo');
  assert.equal(orb().visible, true);
  assert.equal(workspace().visible, false);
  assert.equal(audioWindow().visible, false);
  assert.equal(orb().options.alwaysOnTop, true);
  assert.deepEqual(orb().bounds, { x: 1600 - 24 - 112, y: 900 - 24 - 112, width: 112, height: 112 });
});

test('the orb, the workspace and the audio renderer have different bridges, and only the audio renderer has the microphone', () => {
  assert.match(audioWindow().options.webPreferences.preload, /audio-preload\.cjs$/);
  assert.match(workspace().options.webPreferences.preload, /[\\/]preload\.cjs$/);
  assert.equal(orb().options.webPreferences.preload, workspace().options.webPreferences.preload);
  assert.equal(audioWindow().options.webPreferences.autoplayPolicy, 'no-user-gesture-required');
  assert.equal(audioWindow().options.webPreferences.sandbox, true);
});

test('the microphone is allowed for the audio renderer\'s own page and for no other window', () => {
  const mic = { isMainFrame: true, mediaType: 'audio', securityOrigin: ORIGIN };
  const session = audioWindow().webContents.session;
  assert.equal(session.check(audioWindow().webContents, 'media', ORIGIN, mic), true);
  assert.equal(session.check(workspace().webContents, 'media', ORIGIN, mic), false);
  assert.equal(session.check(orb().webContents, 'media', ORIGIN, mic), false);
  const answers = [];
  session.request(audioWindow().webContents, 'media', allowed => answers.push(allowed), mic);
  session.request(orb().webContents, 'media', allowed => answers.push(allowed), mic);
  session.request(audioWindow().webContents, 'geolocation', allowed => answers.push(allowed), mic);
  assert.deepEqual(answers, [true, false, false]);
});

test('double-clicking the orb shows the workspace and hides the orb; the shortcut goes back and forth', async () => {
  await call(orb(), CHANNELS.showFull);
  assert.deepEqual([workspace().visible, orb().visible, workspace().focused], [true, false, true]);
  fake.shortcuts.get(SWITCH_ACCELERATOR)();
  assert.deepEqual([workspace().visible, orb().visible], [false, true]);
  fake.shortcuts.get(SWITCH_ACCELERATOR)();
  assert.deepEqual([workspace().visible, orb().visible], [true, false]);
});

test('minimizing the workspace shows the orb', () => {
  workspace().emit('minimize');
  assert.deepEqual([workspace().visible, orb().visible], [false, true]);
});

test('closing the workspace hides it to the orb instead of closing it, until the app quits', async () => {
  await call(orb(), CHANNELS.showFull);
  let prevented = 0;
  workspace().emit('close', { preventDefault: () => prevented++ });
  assert.equal(prevented, 1);
  assert.deepEqual([workspace().visible, orb().visible], [false, true]);
});

test('each window may use only its own channels', async () => {
  await assert.rejects(async () => call(workspace(), CHANNELS.showFull), /Untrusted/);
  await assert.rejects(async () => call(orb(), CHANNELS.openThread, 't1'), /Untrusted/);
  await assert.rejects(async () => call(orb(), CHANNELS.audioFrame, new ArrayBuffer(8)), /Untrusted/);
  await assert.rejects(async () => call(workspace(), CHANNELS.audioStarted, {}), /Untrusted/);
  await assert.rejects(async () => call(orb(), CHANNELS.audioBargeIn), /Untrusted/);
  await assert.rejects(async () => call(audioWindow(), CHANNELS.start, {}), /Untrusted/);
  await assert.rejects(async () => call(audioWindow(), CHANNELS.send, { type: 'browser.close', id: 'b' }), /Untrusted/);
  await assert.rejects(async () => fake.handlers.get(CHANNELS.audioReady)({ sender: orb().webContents, senderFrame: {} }), /Untrusted/);
});

test('a start before the audio renderer is up fails with why, and closes the socket it opened', async () => {
  const started = call(orb(), CHANNELS.start, {});
  await settle();
  const socket = FakeSocket.all.at(-1);
  socket.open();
  const snapshot = await started;
  assert.match(snapshot.error, /audio renderer is not running/);
  assert.equal(snapshot.connection, 'disconnected');
  assert.equal(socket.closed, true);
});

test('a call from the orb continues the workspace\'s open thread, with the mic and speakers in the audio renderer, and survives switching windows', async () => {
  await call(audioWindow(), CHANNELS.audioReady);
  await call(workspace(), CHANNELS.openThread, 'open-thread');
  const earlier = { starts: asked(audioWindow(), CHANNELS.audioStart).length, flushes: asked(audioWindow(), CHANNELS.audioFlush).length, stops: asked(audioWindow(), CHANNELS.audioStop).length };

  const started = call(orb(), CHANNELS.start, { voice: 'eve' });
  await settle();
  const sockets = FakeSocket.all.length;
  const socket = FakeSocket.all.at(-1);
  socket.open();
  await settle();
  // The socket is in main, the session asked to continue the open thread, and the microphone was asked for.
  assert.deepEqual(socket.json(), [{ type: 'session.start', voice: 'eve', threadId: 'open-thread' }]);
  assert.equal(asked(audioWindow(), CHANNELS.audioStart).length, earlier.starts + 1);
  await call(audioWindow(), CHANNELS.audioStarted, {});
  assert.equal((await started).connection, 'connected');

  // Microphone frames go from the audio renderer, through main, out the socket.
  const frame = new Uint8Array(4800);
  await call(audioWindow(), CHANNELS.audioFrame, frame);
  assert.deepEqual(socket.sent.slice(-1), [frame]);
  await assert.rejects(async () => call(audioWindow(), CHANNELS.audioFrame, new ArrayBuffer(3)), /Invalid audio frame/);

  // Speech comes back the other way, and a barge-in flushes it.
  const speech = new ArrayBuffer(960);
  socket.message(speech);
  assert.deepEqual(asked(audioWindow(), CHANNELS.audioPlay), [speech]);
  socket.message(JSON.stringify({ type: 'state', state: 'listening', detail: 'barge-in' }));
  assert.equal(asked(audioWindow(), CHANNELS.audioFlush).length, earlier.flushes + 1);
  // The audio renderer's echo guard heard the user over Osmo: main interrupts the answer at once, and does not flush,
  // so the renderer keeps dropping that answer's late audio until the server's barge-in flushes it.
  await call(audioWindow(), CHANNELS.audioBargeIn);
  assert.deepEqual(socket.json().at(-1), { type: 'interrupt' });
  assert.equal(asked(audioWindow(), CHANNELS.audioFlush).length, earlier.flushes + 1);
  socket.message(JSON.stringify({ type: 'state', state: 'listening', detail: 'barge-in' }));
  assert.equal(asked(audioWindow(), CHANNELS.audioFlush).length, earlier.flushes + 2);
  // The workspace's music player: its state reaches the audio renderer's echo guard as well as the server.
  await call(workspace(), CHANNELS.send, { type: 'music.state', playing: true, track: null, positionMs: 0, volume: 50, error: null });
  assert.deepEqual(asked(audioWindow(), CHANNELS.audioMusic).at(-1), true);
  assert.equal(socket.json().at(-1).type, 'music.state');

  // Switching windows changes who is showing, not the call.
  const flushes = asked(audioWindow(), CHANNELS.audioFlush).length;
  await call(orb(), CHANNELS.showFull);
  fake.shortcuts.get(SWITCH_ACCELERATOR)();
  await call(orb(), CHANNELS.showFull);
  assert.equal(socket.closed, undefined);
  assert.equal(FakeSocket.all.length, sockets);
  assert.equal(asked(audioWindow(), CHANNELS.audioStop).length, earlier.stops);
  const next = new Uint8Array(4800);
  await call(audioWindow(), CHANNELS.audioFrame, next);
  assert.deepEqual(socket.sent.slice(-1), [next]);
  assert.equal(asked(audioWindow(), CHANNELS.audioFlush).length, flushes);

  // Both windows are told what the session says.
  socket.message(JSON.stringify({ type: 'state', state: 'speaking' }));
  assert.equal(asked(workspace(), CHANNELS.event).at(-1).state, 'speaking');
  assert.equal(asked(orb(), CHANNELS.event).at(-1).state, 'speaking');
});

test('ending the call closes the socket and stops the microphone', async () => {
  const before = asked(audioWindow(), CHANNELS.audioStop).length;
  await call(workspace(), CHANNELS.end);
  assert.equal(FakeSocket.all.at(-1).closed, true);
  assert.equal(asked(audioWindow(), CHANNELS.audioStop).length, before + 1);
});

test('a crashed audio renderer ends the call and is reloaded', async () => {
  const started = call(orb(), CHANNELS.start, {});
  await settle();
  const socket = FakeSocket.all.at(-1);
  socket.open();
  await settle();
  await call(audioWindow(), CHANNELS.audioStarted, {});
  await started;
  audioWindow().webContents.emit('render-process-gone');
  assert.equal(socket.closed, true);
  assert.equal(audioWindow().reloads, 1);
  const again = call(orb(), CHANNELS.start, {});
  await settle();
  FakeSocket.all.at(-1).open();
  assert.match((await again).error, /audio renderer is not running/);
});

test('quitting lets the workspace close', () => {
  fake.appListeners.get('before-quit')[0]();
  let prevented = 0;
  workspace().emit('close', { preventDefault: () => prevented++ });
  assert.equal(prevented, 0);
});

test('dragging the orb moves its window, keeps it on screen, and the hover box opens from where it now is', async () => {
  const start = { ...orb().bounds };
  assert.deepEqual(await call(orb(), CHANNELS.move, { dx: -100, dy: -50 }), { side: 'below', orbLeft: 0 });
  assert.deepEqual(orb().bounds, { ...start, x: start.x - 100, y: start.y - 50 });
  await call(orb(), CHANNELS.move, { dx: 9000, dy: 9000 });
  const area = { x: 0, y: 0, width: 1600, height: 900 };
  assert.equal(orb().bounds.x + orb().bounds.width, area.x + area.width);
  assert.equal(orb().bounds.y + orb().bounds.height, area.y + area.height);
  // The box is open while it moves: the window keeps its room, flipped above at the bottom of the screen.
  assert.equal((await call(orb(), CHANNELS.box, 200)).side, 'above');
  await call(orb(), CHANNELS.move, { dx: -9000, dy: -9000 });
  assert.deepEqual(orb().bounds, { x: area.x, y: area.y, width: 360, height: 112 + 200 });
  await call(orb(), CHANNELS.box, 0);
  await assert.rejects(async () => call(workspace(), CHANNELS.move, { dx: 1, dy: 1 }), /Untrusted/);
  await assert.rejects(async () => call(orb(), CHANNELS.move, { dx: 'far', dy: 1 }), /Invalid/);
});

test('a tray item keeps automations visible with the window closed, and Osmo never adds itself to the login items', () => {
  assert.equal(fake.trays.length, 1);
  const labels = fake.trays[0].menu.map(item => item.label);
  assert.ok(labels.includes('Open Osmo') && labels.includes('Quit Osmo'));
  assert.deepEqual(fake.loginItems, []);
});

test('Widevine (castLabs ECS components) is waited for once at startup', () => {
  assert.equal(fake.componentsReady, 1);
});

test('the windows carry the token as an HttpOnly cookie set before any of them loads', () => {
  assert.deepEqual(fake.cookies, [{ cookie: { url: ORIGIN, name: 'osmo_token', value: TOKEN, httpOnly: true, sameSite: 'strict' }, windowsBefore: 0 }]);
});

test('main presents the token on every voice socket it opened and every tray request', () => {
  assert.ok(FakeSocket.all.length > 0);
  for (const socket of FakeSocket.all) assert.deepEqual(socket.protocols, ['osmo', `osmo-token.${TOKEN}`]);
  assert.ok(requests.length > 0);
  for (const { url, init } of requests) {
    assert.ok(url.startsWith(ORIGIN));
    assert.equal(init?.headers?.['X-Osmo-Desktop-Token'], TOKEN);
  }
});

test('the overlay covers the primary display, click-through, unfocusable and above everything, and starts hidden', () => {
  const win = overlayWindow();
  assert.deepEqual(win.bounds, { x: 0, y: 0, width: 1600, height: 900 });
  assert.equal(win.visible, false);
  for (const [key, value] of Object.entries({ frame: false, transparent: true, focusable: false, skipTaskbar: true, show: false, enableLargerThanScreen: true })) {
    assert.equal(win.options[key], value, key);
  }
  assert.equal(win.ignoresMouse, true);
  assert.deepEqual(win.alwaysOnTop, { flag: true, level: 'screen-saver' });
  assert.equal(win.allWorkspaces.visibleOnFullScreen, true);
  // No content protection: screen shares and recordings show the overlay; the agent's screenshots dim it instead.
  assert.notEqual(win.contentProtection, true);
  assert.match(win.options.webPreferences.preload, /overlay-preload\.cjs$/);
  assert.equal(win.options.webPreferences.sandbox, true);
  assert.equal(win.options.webPreferences.backgroundThrottling, false);
});

test('the overlay may use none of the session, window, audio or computer-support channels', async () => {
  for (const channel of [CHANNELS.snapshot, CHANNELS.start, CHANNELS.send, CHANNELS.showFull, CHANNELS.move, CHANNELS.openThread, CHANNELS.audioReady, 'desktop:status', 'desktop:enable']) {
    await assert.rejects(async () => call(overlayWindow(), channel, true), /Untrusted/, channel);
  }
});

test('the overlay follows the primary display when it changes', () => {
  const win = overlayWindow();
  win.bounds = { x: 0, y: 0, width: 10, height: 10 };
  for (const listener of fake.screenListeners.get('display-metrics-changed')) listener();
  assert.deepEqual(win.bounds, { x: 0, y: 0, width: 1600, height: 900 });
});

/** A connected session, so the server can ask for desktop actions on `socket`. */
async function connect() {
  await call(audioWindow(), CHANNELS.audioReady);
  const started = call(orb(), CHANNELS.start, {});
  await settle();
  const socket = FakeSocket.all.at(-1);
  socket.open();
  await settle();
  await call(audioWindow(), CHANNELS.audioStarted, {});
  await started;
  return socket;
}
async function request(socket, requestId, action) {
  socket.message(JSON.stringify({ type: 'desktop.request', requestId, action }));
  for (let i = 0; i < 100; i++) {
    const result = socket.json().find(event => event.type === 'desktop.result' && event.requestId === requestId);
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`No result for ${requestId}`);
}
const overlaySent = channel => asked(overlayWindow(), channel);

test('with computer support on, the overlay shows without taking focus; stopping hides and clears it', async () => {
  fake.dialogResponse = 1;
  await call(workspace(), 'desktop:enable', true);
  const win = overlayWindow();
  assert.equal(win.visible, true);
  assert.equal(win.shows.focused, 0);
  const clears = overlaySent(CHANNELS.overlayClear).length;
  fake.shortcuts.get('CommandOrControl+Shift+Escape')();
  assert.equal(win.visible, false);
  assert.equal(overlaySent(CHANNELS.overlayClear).length, clears + 1);
  await call(workspace(), 'desktop:enable', true);
  assert.equal(win.visible, true);
  assert.equal(win.shows.focused, 0);
});

test('a screenshot is taken with the overlay off the screen, and then shows on it as a look', async () => {
  const socket = await connect();
  let opacityAtCapture;
  const getSources = desktopCapturer.getSources;
  desktopCapturer.getSources = async () => {
    opacityAtCapture = overlayWindow().opacity;
    return [{ display_id: '1', thumbnail: { isEmpty: () => false, getSize: () => ({ width: 1440, height: 810 }), toJPEG: () => Buffer.from('jpeg') } }];
  };
  try {
    const result = await request(socket, 'shot', { action: 'screenshot' });
    assert.equal(result.error, undefined);
    assert.equal(opacityAtCapture, 0);
    assert.equal(overlayWindow().opacity, 1);
    assert.deepEqual(overlaySent(CHANNELS.overlayAction).at(-1), { action: { action: 'screenshot' }, pointer: { x: 0.25, y: 0.25 } });
  } finally { desktopCapturer.getSources = getSources; }
});

test('a click shows on the overlay with its label and the pointer first; stopping during its lead stops the click', async () => {
  const socket = FakeSocket.all.at(-1);
  const pending = request(socket, 'click', { action: 'click', x: 0.5, y: 0.5, label: 'the Send button' });
  await settle();
  assert.deepEqual(overlaySent(CHANNELS.overlayAction).at(-1), { action: { action: 'click', x: 0.5, y: 0.5, label: 'the Send button' }, pointer: { x: 0.25, y: 0.25 } });
  fake.shortcuts.get('CommandOrControl+Shift+Escape')();
  assert.equal((await pending).error, 'Computer support stopped');
});

test('"Show agent actions on screen" in the Osmo menu switches the overlay off and on while the app runs', async () => {
  await call(workspace(), 'desktop:enable', true);
  const item = fake.menu[0].submenu.find(entry => entry.label === 'Show agent actions on screen');
  assert.equal(item.type, 'checkbox');
  assert.equal(item.checked, true);
  const win = overlayWindow();
  const clears = overlaySent(CHANNELS.overlayClear).length;
  item.click({ checked: false });
  assert.equal(win.visible, false);
  assert.equal(overlaySent(CHANNELS.overlayClear).length, clears + 1);
  // Off, an action is not drawn and not delayed.
  const actions = overlaySent(CHANNELS.overlayAction).length;
  const socket = FakeSocket.all.at(-1);
  const getSources = desktopCapturer.getSources;
  let opacityAtCapture;
  desktopCapturer.getSources = async () => { opacityAtCapture = win.opacity; return []; };
  try { await request(socket, 'off', { action: 'screenshot' }); } finally { desktopCapturer.getSources = getSources; }
  assert.equal(opacityAtCapture, 1);
  assert.equal(overlaySent(CHANNELS.overlayAction).length, actions);
  item.click({ checked: true });
  assert.equal(win.visible, true);
  assert.equal(win.shows.focused, 0);
});

test('a crashed overlay page is reloaded and does not stop computer support', async () => {
  const win = overlayWindow();
  const statuses = asked(workspace(), 'desktop:status').length;
  assert.equal(win.visible, true);
  win.webContents.emit('render-process-gone');
  assert.equal(win.reloads, 1);
  // Hidden while the page reloads, then back without taking the focus.
  assert.equal(win.visible, false);
  const focused = win.shows.focused;
  win.webContents.emit('did-finish-load');
  assert.equal(win.visible, true);
  assert.equal(win.shows.focused, focused);
  // A page that keeps crashing is left alone after three tries.
  for (let i = 0; i < 5; i++) win.webContents.emit('render-process-gone');
  assert.equal(win.reloads, 3);
  assert.equal(asked(workspace(), 'desktop:status').length, statuses);
  assert.equal((await call(workspace(), 'desktop:status')).enabled, true);
});

const point = { kind: 'point', x: 0.62, y: 0.04, label: 'Wi-Fi is here' };

test('the agent draws on the screen through the overlay alone: no input, no screenshot, no lead', async () => {
  const socket = FakeSocket.all.at(-1);
  const getSources = desktopCapturer.getSources;
  let captures = 0;
  desktopCapturer.getSources = async () => { captures++; return []; };
  try {
    const started = Date.now();
    const result = await request(socket, 'draw', { action: 'annotate', annotation: point });
    assert.deepEqual(result.result, { shown: true });
    assert.ok(Date.now() - started < 300, 'a drawing waits for no lead');
    assert.equal(captures, 0);
    // As main validated it, with no pointer: OverlayApp's fromDesktopAction parses it like any other action.
    assert.deepEqual(overlaySent(CHANNELS.overlayAction).at(-1), { action: { action: 'annotate', annotation: point } });
  } finally { desktopCapturer.getSources = getSources; }
});

test('a screenshot taken while the agent draws still has the overlay off the screen, and does not refuse the drawing', async () => {
  const socket = FakeSocket.all.at(-1);
  const getSources = desktopCapturer.getSources;
  let capture;
  const capturing = new Promise(resolve => { capture = resolve; });
  let opacityAtCapture;
  desktopCapturer.getSources = async () => {
    opacityAtCapture = overlayWindow().opacity;
    await capturing;
    return [{ display_id: '1', thumbnail: { isEmpty: () => false, getSize: () => ({ width: 1440, height: 810 }), toJPEG: () => Buffer.from('jpeg') } }];
  };
  try {
    await request(socket, 'before', { action: 'annotate', annotation: { kind: 'highlight', rect: { x: 0.1, y: 0.1, w: 0.3, h: 0.2 } } });
    const shot = request(socket, 'shot-while-drawn', { action: 'screenshot' });
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(opacityAtCapture, 0);
    // A drawing during the capture is not "another desktop operation": it is drawn off the screen, and shows after.
    const during = await request(socket, 'during', { action: 'annotate', annotation: point });
    assert.deepEqual(during.result, { shown: true });
    assert.equal(overlayWindow().opacity, 0);
    capture();
    assert.equal((await shot).error, undefined);
    assert.equal(overlayWindow().opacity, 1);
  } finally { capture(); desktopCapturer.getSources = getSources; }
});

test('a drawing that cannot show says why, and a malformed one is refused', async () => {
  const socket = FakeSocket.all.at(-1);
  const item = fake.menu[0].submenu.find(entry => entry.label === 'Show agent actions on screen');
  const drawn = overlaySent(CHANNELS.overlayAction).length;
  item.click({ checked: false });
  assert.deepEqual((await request(socket, 'switched-off', { action: 'annotate', annotation: point })).result, { shown: false, reason: 'overlay_off' });
  item.click({ checked: true });
  assert.equal((await request(socket, 'bad', { action: 'annotate', annotation: { kind: 'exec', command: 'ls' } })).error, 'Invalid annotation');
  fake.shortcuts.get('CommandOrControl+Shift+Escape')();
  assert.deepEqual((await request(socket, 'stopped', { action: 'annotate', annotation: point })).result, { shown: false, reason: 'computer_support_off' });
  assert.equal(overlaySent(CHANNELS.overlayAction).length, drawn);
});

const captureWindow = () => fake.windows.find(win => win.url === `${ORIGIN}/#capture`);
const captureSent = channel => asked(captureWindow(), channel);
const FRAME = { image: 'aGVsbG8=', width: 1280, height: 720, motion: 0.3, keyframe: false };

test('the screen stream lives in its own hidden window, with its own bridge, and only it may capture the screen', async () => {
  const win = captureWindow();
  assert.equal(win.visible, false);
  assert.match(win.options.webPreferences.preload, /capture-preload\.cjs$/);
  assert.equal(win.options.webPreferences.sandbox, true);
  const check = win.webContents.session.check;
  const details = { requestingUrl: `${ORIGIN}/#capture`, isMainFrame: true };
  assert.equal(check(win.webContents, 'display-capture', ORIGIN, details), true);
  assert.equal(check(workspace().webContents, 'display-capture', ORIGIN, { ...details, requestingUrl: ORIGIN }), false);
  assert.equal(check(audioWindow().webContents, 'display-capture', ORIGIN, { ...details, requestingUrl: `${ORIGIN}/#audio` }), false);
});

test('with computer support on, main starts the stream and forwards its frames; stopping stops both', async () => {
  const socket = await connect();
  fake.dialogResponse = 1;
  await call(workspace(), 'desktop:enable', true);
  const starts = captureSent(CHANNELS.captureStart);
  assert.deepEqual(starts.at(-1), { enabled: true, fps: 8, keyframeMs: 2000, maxWidth: 1280, quality: 0.6 });
  assert.equal(await call(captureWindow(), CHANNELS.captureFrame, FRAME), true);
  assert.deepEqual(socket.json().filter(event => event.type === 'desktop.frame').at(-1), { type: 'desktop.frame', ...FRAME });
  // No other window may send frames, and a bad frame is refused.
  await assert.rejects(async () => call(workspace(), CHANNELS.captureFrame, FRAME));
  await assert.rejects(async () => call(captureWindow(), CHANNELS.captureFrame, { ...FRAME, motion: 3 }));
  const stops = captureSent(CHANNELS.captureStop).length;
  fake.shortcuts.get('CommandOrControl+Shift+Escape')();
  assert.equal(captureSent(CHANNELS.captureStop).length, stops + 1);
  const sent = socket.json().filter(event => event.type === 'desktop.frame').length;
  assert.equal(await call(captureWindow(), CHANNELS.captureFrame, FRAME), false);
  assert.equal(socket.json().filter(event => event.type === 'desktop.frame').length, sent);
});

test('the capture window gets the primary display with no picker; no other window gets a screen', async () => {
  fake.dialogResponse = 1;
  await call(workspace(), 'desktop:enable', true);
  const handler = captureWindow().webContents.session.displayMedia;
  assert.deepEqual(captureWindow().webContents.session.displayMediaOptions, { useSystemPicker: false });
  const sources = fake.sources;
  fake.sources = [{ id: 'screen:0', display_id: '2' }, { id: 'screen:1', display_id: '1' }];
  try {
    const answer = request => new Promise(resolve => handler(request, resolve));
    assert.deepEqual(await answer({ frame: captureWindow().webContents.mainFrame }), { video: fake.sources[1] });
    assert.deepEqual(await answer({ frame: workspace().webContents.mainFrame }), {});
    assert.deepEqual(await answer({ frame: null }), {});
    fake.shortcuts.get('CommandOrControl+Shift+Escape')();
    assert.deepEqual(await answer({ frame: captureWindow().webContents.mainFrame }), {}, 'not once computer support is off');
  } finally { fake.sources = sources; }
});

test('when the user moves the mouse while computer support is on, Symphony hears that the screen is theirs', async () => {
  const socket = await connect();
  fake.dialogResponse = 1;
  await call(workspace(), 'desktop:enable', true);
  // Long enough for any agent input an earlier test left running to end, and its own pointer move to pass.
  await new Promise(resolve => setTimeout(resolve, 700));
  fake.cursor = { x: fake.cursor.x + 80, y: fake.cursor.y + 40 };
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.ok(socket.json().some(event => event.type === 'desktop.user' && event.kind === 'pointer'));
  fake.shortcuts.get('CommandOrControl+Shift+Escape')();
});
