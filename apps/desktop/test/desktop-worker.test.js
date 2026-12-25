import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopWorker } from '../src/desktop-worker.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '../python/desktop_worker.py');
const python = () => process.env.OSMO_TEST_PYTHON || 'python3';

function worker(options = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'osmo-worker-'));
  const log = path.join(dir, 'calls.jsonl');
  const env = { ...process.env, PYTHONPATH: path.join(here, 'support/fake-pyautogui'), FAKE_PYAUTOGUI_LOG: log };
  return { log, desk: createDesktopWorker({ python, script, env, ...options }) };
}

const calls = log => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);
const bounds = { x: 0, y: 0, width: 1001, height: 501 };

test('one worker process answers every action in turn', async () => {
  const { log, desk } = worker();
  try {
    assert.deepEqual(await desk.request('input', { action: 'click', x: 0.5, y: 0.5, bounds }), { ok: true });
    assert.deepEqual(await desk.request('input', { action: 'key', keys: ['command', 'l'], bounds }), { ok: true });
    assert.deepEqual(await desk.request('input', { action: 'type', text: 'hi', bounds }), { ok: true });
    assert.deepEqual(await desk.request('input', { action: 'scroll', amount: -3, bounds }), { ok: true });
    assert.equal(desk.running, true);
    const done = calls(log);
    assert.deepEqual(done.map(call => call[0]), ['click', 'hotkey', 'keyUp', 'keyUp', 'write', 'write', 'scroll']);
    assert.deepEqual(done[0].slice(0, 4), ['click', 500, 250, 'left']);
    // The key chord turned the failsafe off to release its keys; the next operation has it on again.
    assert.equal(done.at(-1).at(-1), true);
  } finally {
    desk.stop();
  }
});

test('a failed action is an error for that request only; the worker keeps serving', async () => {
  const { desk } = worker();
  try {
    await assert.rejects(desk.request('input', { action: 'click', x: 0, y: 0, bounds }), /Desktop input failed: FailSafeException/);
    await assert.rejects(desk.request('input', { action: 'jump', bounds }), /Desktop input failed: ValueError/);
    // Off macOS there is no AppKit: the look says it cannot read the screen, and the worker stays up.
    if (process.platform !== 'darwin') await assert.rejects(desk.request('screen', {}), /Could not read the screen|needs AppKit|ModuleNotFoundError/);
    assert.deepEqual(await desk.request('input', { action: 'scroll', amount: 2, bounds }), { ok: true });
  } finally {
    desk.stop();
  }
});

test('stop fails what is in flight, and the next request starts a new worker', async () => {
  const { desk } = worker();
  await desk.request('input', { action: 'scroll', amount: 1, bounds });
  desk.stop();
  assert.equal(desk.running, false);
  assert.deepEqual(await desk.request('input', { action: 'scroll', amount: 1, bounds }), { ok: true });
  assert.equal(desk.running, true);
  const pending = desk.request('input', { action: 'type', text: 'x'.repeat(200), bounds });
  desk.stop();
  await assert.rejects(pending, /Computer support stopped/);
});

test('a request with no answer in time stops the worker', async () => {
  const fake = { stdout: { setEncoding() {}, on() {} }, stderr: { on() {} }, stdin: { on() {}, write() {} }, once() {}, kill() { fake.killed = true; } };
  const desk = createDesktopWorker({ python, script, spawn: () => fake, timeoutMs: 20 });
  await assert.rejects(desk.request('screen', {}), /did not answer in time/);
  assert.equal(fake.killed, true);
  assert.equal(desk.running, false);
});

/** A worker over a fake Mac (support/fake-macos): one app in front whose window holds `tree`. */
function macWorker(tree) {
  const dir = mkdtempSync(path.join(tmpdir(), 'osmo-ax-'));
  const treeFile = path.join(dir, 'tree.json');
  writeFileSync(treeFile, JSON.stringify(tree));
  const log = path.join(dir, 'gui.jsonl');
  const axLog = path.join(dir, 'ax.jsonl');
  const support = [path.join(here, 'support/fake-pyautogui'), path.join(here, 'support/fake-macos')].join(path.delimiter);
  const env = { ...process.env, PYTHONPATH: support, FAKE_PYAUTOGUI_LOG: log, FAKE_AX_LOG: axLog, FAKE_AX_TREE: treeFile };
  return { log, axLog, desk: createDesktopWorker({ python, script, env }) };
}

const mailWindow = {
  name: 'window', role: 'AXWindow', title: 'New Message', rect: [0, 0, 1000, 500], children: [
    { name: 'send', role: 'AXButton', title: 'Send', rect: [900, 10, 80, 30], actions: ['AXPress', 'AXShowMenu'] },
    { name: 'to', role: 'AXTextField', title: 'To', value: '', rect: [100, 60, 600, 30] },
    { name: 'subject', role: 'AXTextField', title: 'Subject', value: '', rect: [100, 100, 600, 30], ignores_insert: true },
    { name: 'row', role: 'AXCell', title: 'Inbox', rect: [0, 200, 200, 30] },
    // The rest of a long list, wholly below the screen: never walked.
    { name: 'below', role: 'AXGroup', rect: [0, 900, 1000, 4000], children: [{ name: 'hidden', role: 'AXButton', title: 'Hidden', rect: [0, 950, 80, 30] }] },
  ],
};

test('a look names each control once (look), reads it in one Accessibility call, and skips what is off the screen', async () => {
  const { axLog, desk } = macWorker(mailWindow);
  try {
    const screen = await desk.request('screen', {});
    assert.match(screen.look, /^[0-9a-f]{16}$/);
    assert.deepEqual(screen.elements.map(element => [element.id, element.role, element.label]), [
      ['e1', 'Button', 'Send'], ['e2', 'TextField', 'To'], ['e3', 'TextField', 'Subject'], ['e4', 'Cell', 'Inbox'],
    ]);
    const done = calls(axLog);
    // Chromium and Electron apps are asked for their web content's tree, once per app.
    assert.deepEqual(done.filter(call => call[0] === 'set'), [['set', 'app', 'AXManualAccessibility', true]]);
    assert.equal(done.some(call => call[1] === 'hidden'), false);
    // One call for what every element is read for, one more for a control's details: no attribute-by-attribute reads.
    assert.equal(done.filter(call => call[0] === 'get_many' && call[1] === 'send').length, 2);
    assert.equal(done.filter(call => call[0] === 'get' && call[1] === 'send').length, 0);
    await desk.request('screen', {});
    assert.equal(calls(axLog).filter(call => call[0] === 'set' && call[2] === 'AXManualAccessibility').length, 1);
  } finally {
    desk.stop();
  }
});

test('a click or typing that names a control of the latest look goes through Accessibility, with no pointer or keys', async () => {
  const { log, axLog, desk } = macWorker(mailWindow);
  try {
    const { look } = await desk.request('screen', {});
    const expect = { pid: 501 };
    assert.deepEqual(await desk.request('input', { action: 'click', x: 0.94, y: 0.05, ref: 'e1', look, expect, bounds }), { ok: true, via: 'accessibility' });
    assert.deepEqual(await desk.request('input', { action: 'type', text: 'ana@example.com', ref: 'e2', look, expect, bounds }), { ok: true, via: 'accessibility' });
    assert.deepEqual(calls(log), []);
    const acted = calls(axLog).filter(call => ['action', 'set'].includes(call[0]) && call[1] !== 'app');
    assert.deepEqual(acted, [
      ['action', 'send', 'AXPress'], ['set', 'to', 'AXFocused', true], ['set', 'to', 'AXSelectedText', 'ana@example.com'],
    ]);
  } finally {
    desk.stop();
  }
});

test('what Accessibility cannot do, an old look, or another app in front goes to the pointer and the keyboard', async () => {
  const { log, desk } = macWorker(mailWindow);
  try {
    const { look } = await desk.request('screen', {});
    // A field that ignores the insert gets the text key by key; a cell is clicked with the pointer.
    assert.deepEqual(await desk.request('input', { action: 'type', text: 'hi', ref: 'e3', look, bounds }), { ok: true });
    assert.deepEqual(await desk.request('input', { action: 'click', x: 0.1, y: 0.43, ref: 'e4', look, bounds }), { ok: true });
    const { look: newer } = await desk.request('screen', {});
    assert.notEqual(newer, look);
    // A ref of the look before is not this screen's control any more.
    assert.deepEqual(await desk.request('input', { action: 'click', x: 0.94, y: 0.05, ref: 'e1', look, bounds }), { ok: true });
    // Aimed at an app that is no longer in front: input.py refuses it before anything happens.
    await assert.rejects(desk.request('input', { action: 'click', x: 0.94, y: 0.05, ref: 'e1', look: newer, expect: { pid: 7 }, bounds }), /The screen changed/);
    assert.deepEqual(calls(log).map(call => call[0]), ['write', 'write', 'click', 'click']);
  } finally {
    desk.stop();
  }
});
