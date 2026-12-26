import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPointerWatch, streamOptions } from '../src/stream.js';
import { FRAME_MAX_CHARS, validateCaptureFailure, validateCaptureFrame } from '../src/session-contract.js';
import { allowDisplayCapture, sameFrame } from '../src/policy.js';

function watch({ busy = () => false } = {}) {
  let point = { x: 100, y: 100 };
  let time = 0;
  const told = [];
  const pointer = createPointerWatch({
    read: () => point, busy, onUser: () => told.push(time), now: () => time,
    every: () => 'handle', cancel: () => {},
  });
  return { pointer, told, move: (x, y) => { point = { x, y }; }, at: ms => { time = ms; } };
}

test('stream options come from the environment, bounded, and OSMO_SCREEN_STREAM=0 turns the stream off', () => {
  assert.deepEqual(streamOptions({}), { enabled: true, fps: 8, keyframeMs: 2000, maxWidth: 1280, quality: 0.6 });
  const set = streamOptions({ OSMO_SCREEN_STREAM: '0', OSMO_SCREEN_STREAM_FPS: '120', OSMO_SCREEN_STREAM_MAX_WIDTH: 'wide', OSMO_SCREEN_STREAM_QUALITY: '0.1' });
  assert.deepEqual(set, { enabled: false, fps: 30, keyframeMs: 2000, maxWidth: 1280, quality: 0.3 });
});

test('the user moving the pointer is reported, once per quiet spell', () => {
  const { pointer, told, move, at } = watch();
  pointer.start();
  pointer.tick();
  at(100); move(101, 100); pointer.tick();
  assert.deepEqual(told, [], 'a pixel of jitter is not the user');
  at(200); move(160, 140); pointer.tick();
  at(300); move(200, 180); pointer.tick();
  assert.deepEqual(told, [200], 'told once, then quiet for a moment');
  at(800); move(260, 180); pointer.tick();
  assert.deepEqual(told, [200, 800]);
});

test('the agent moving the pointer is never the user: while its input runs, and just after', () => {
  let busy = true;
  const { pointer, told, move, at } = watch({ busy: () => busy });
  pointer.start();
  pointer.tick();
  at(100); move(500, 500); pointer.tick();
  busy = false;
  pointer.agentMoved();
  at(200); move(520, 520); pointer.tick();
  at(450); pointer.tick();
  assert.deepEqual(told, []);
  at(600); move(700, 700); pointer.tick();
  assert.deepEqual(told, [600]);
});

test('stopping the watch forgets where the pointer was', () => {
  const { pointer, told, move, at } = watch();
  pointer.start();
  assert.equal(pointer.running, true);
  pointer.tick();
  pointer.stop();
  assert.equal(pointer.running, false);
  move(900, 900);
  pointer.start();
  at(1000); pointer.tick();
  assert.deepEqual(told, [], 'the first look after a start only sets where the pointer is');
});

test('a capture frame is checked before it is forwarded', () => {
  const frame = { image: 'aGVsbG8=', width: 1280, height: 800, motion: 0.25 };
  assert.deepEqual(validateCaptureFrame(frame), { ...frame, keyframe: false });
  assert.equal(validateCaptureFrame({ ...frame, keyframe: true }).keyframe, true);
  for (const bad of [
    { ...frame, image: '' }, { ...frame, image: 'not base64!' }, { ...frame, image: 'a'.repeat(FRAME_MAX_CHARS + 4) },
    { ...frame, width: 0 }, { ...frame, height: 1.5 }, { ...frame, motion: 2 }, { ...frame, keyframe: 'yes' }, { ...frame, extra: 1 }, null,
  ]) assert.throws(() => validateCaptureFrame(bad));
  assert.equal(validateCaptureFailure('x'.repeat(400)).length, 300);
  assert.throws(() => validateCaptureFailure(5));
});

test('only the capture window, on this app page, may capture the screen', () => {
  const capture = {};
  const other = {};
  const origin = 'http://127.0.0.1:8787';
  const details = { requestingUrl: `${origin}/#capture`, isMainFrame: true };
  assert.equal(allowDisplayCapture(capture, capture, 'display-capture', '', details, origin), true);
  assert.equal(allowDisplayCapture(other, capture, 'display-capture', '', details, origin), false);
  assert.equal(allowDisplayCapture(capture, capture, 'media', '', details, origin), false);
  assert.equal(allowDisplayCapture(capture, capture, 'display-capture', '', { ...details, requestingUrl: 'https://evil.test/' }, origin), false);
  assert.equal(allowDisplayCapture(capture, capture, 'display-capture', '', { ...details, isMainFrame: false }, origin), false);
  assert.equal(allowDisplayCapture(capture, undefined, 'display-capture', '', details, origin), false);
  assert.equal(sameFrame({ processId: 1, routingId: 2 }, { processId: 1, routingId: 2 }), true);
  assert.equal(sameFrame({ processId: 1, routingId: 2 }, { processId: 1, routingId: 3 }), false);
  assert.equal(sameFrame(null, { processId: 1, routingId: 2 }), false);
});

