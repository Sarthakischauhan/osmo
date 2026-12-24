import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopWorker } from '../src/desktop-worker.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, '../src/desktop_worker.py');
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
