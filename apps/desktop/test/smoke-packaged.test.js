import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, READY, WINDOWS, findWindows } from '../scripts/smoke-packaged.js';

const page = url => ({ type: 'page', url, webSocketDebuggerUrl: `ws://debug/${url}` });

test('the smoke test looks for the three windows runApp opens, on the bundled server', () => {
  assert.equal(ORIGIN, 'http://127.0.0.1:8787');
  assert.deepEqual(Object.keys(WINDOWS), ['workspace', 'orb', 'audio']);
});

test('each window is matched by the URL it loads, and missing ones are named', () => {
  const { found, missing } = findWindows([page(`${ORIGIN}/#orb`), { type: 'service_worker', url: `${ORIGIN}/` }]);
  assert.deepEqual(Object.keys(found), ['orb']);
  assert.deepEqual(missing, ['workspace', 'audio']);
});

test('the audio window with audio debugging on still counts', () => {
  const { found, missing } = findWindows([page(`${ORIGIN}/`), page(`${ORIGIN}/#orb`), page(`${ORIGIN}/?debugAudio=1#audio`)]);
  assert.deepEqual(missing, []);
  assert.equal(found.audio.url, `${ORIGIN}/?debugAudio=1#audio`);
});

test('a page from another origin is never taken for an Osmo window', () => {
  assert.deepEqual(findWindows([page('http://127.0.0.1:9999/#orb'), page('https://example.com/')]).missing, ['workspace', 'orb', 'audio']);
});

test('every window has a readiness check, and each needs its preload bridge', () => {
  assert.deepEqual(Object.keys(READY), Object.keys(WINDOWS));
  assert.match(READY.workspace, /window\.osmoDesktop !== undefined/);
  assert.match(READY.orb, /osmo-orb-window/);
  // The audio window renders nothing into #root: it only runs the microphone and speakers over window.osmoAudio.
  assert.match(READY.audio, /window\.osmoAudio !== undefined/);
  assert.doesNotMatch(READY.audio, /childElementCount/);
});
