import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ORIGIN, READY, REPORT, WINDOWS, findWindows } from '../scripts/smoke-packaged.js';

const page = url => ({ type: 'page', url, webSocketDebuggerUrl: `ws://debug/${url}` });

test('the smoke test looks for the four windows runApp opens, on the bundled server', () => {
  assert.equal(ORIGIN, 'http://127.0.0.1:8787');
  assert.deepEqual(Object.keys(WINDOWS), ['workspace', 'orb', 'audio', 'overlay']);
  assert.equal(WINDOWS.overlay, `${ORIGIN}/#overlay`);
});

test('each window is matched by the URL it loads, and missing ones are named', () => {
  const { found, missing } = findWindows([page(`${ORIGIN}/#orb`), { type: 'service_worker', url: `${ORIGIN}/` }]);
  assert.deepEqual(Object.keys(found), ['orb']);
  assert.deepEqual(missing, ['workspace', 'audio', 'overlay']);
});

test('the audio window with audio debugging on still counts', () => {
  const { found, missing } = findWindows([page(`${ORIGIN}/`), page(`${ORIGIN}/#orb`), page(`${ORIGIN}/?debugAudio=1#audio`), page(`${ORIGIN}/#overlay`)]);
  assert.deepEqual(missing, []);
  assert.equal(found.audio.url, `${ORIGIN}/?debugAudio=1#audio`);
});

test('a page from another origin is never taken for an Osmo window', () => {
  assert.deepEqual(findWindows([page('http://127.0.0.1:9999/#orb'), page('https://example.com/#overlay')]).missing, ['workspace', 'orb', 'audio', 'overlay']);
});

test('every window has a readiness check, and each needs its preload bridge', () => {
  assert.deepEqual(Object.keys(READY), Object.keys(WINDOWS));
  assert.match(READY.workspace, /window\.osmoDesktop !== undefined/);
  assert.match(READY.orb, /osmo-orb-window/);
  // The audio window renders nothing into #root: it only runs the microphone and speakers over window.osmoAudio.
  assert.match(READY.audio, /window\.osmoAudio !== undefined/);
  assert.doesNotMatch(READY.audio, /childElementCount/);
});

test('the overlay window is up once its renderer booted, with or without WebGL, and the smoke test logs which', () => {
  assert.match(READY.overlay, /window\.osmoOverlay !== undefined/);
  assert.match(READY.overlay, /osmo-overlay-window/);
  assert.match(READY.overlay, /\['webgl', 'unsupported'\]\.includes\(document\.documentElement\.dataset\.overlay\)/);
  assert.equal(REPORT.overlay, 'document.documentElement.dataset.overlay');
  // The readiness checks are plain page expressions: they hold on a page that booted either way, and not before.
  const check = (dataset, win = { osmoOverlay: {} }) => new Function('document', 'window', `return ${READY.overlay}`)(
    { readyState: 'complete', documentElement: { classList: { contains: name => name === 'osmo-overlay-window' }, dataset } }, win);
  assert.equal(check({ overlay: 'webgl' }), true);
  assert.equal(check({ overlay: 'unsupported' }), true);
  assert.equal(check({}), false);
  assert.equal(check({ overlay: 'webgl' }, {}), false);
});
