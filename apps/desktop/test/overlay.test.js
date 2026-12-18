import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CLICK_LEAD_MS, HIDE_MS, INPUT_LEAD_MS, createActionOverlay, pointerOn } from '../src/overlay.js';
import { CHANNELS } from '../src/session-contract.js';

// The overlay controller against a fake window: what it sent, showed and waited for, in order.
function rig({ enabled = true, ready = () => true, pointer = () => ({ x: 0.25, y: 0.75 }), ...overrides } = {}) {
  const log = [];
  const overlay = createActionOverlay({
    enabled,
    ready,
    send: (channel, payload) => log.push(payload === undefined ? ['send', channel] : ['send', channel, payload]),
    setVisible: visible => log.push(['visible', visible]),
    setOpacity: opacity => log.push(['opacity', opacity]),
    sleep: async ms => { log.push(['sleep', ms]); },
    pointer,
    ...overrides,
  });
  return { overlay, log };
}

const click = { action: 'click', x: 0.5, y: 0.4, label: 'the Send button' };

test('the leads are the package\'s own', () => {
  const timeline = readFileSync(new URL('../../../packages/action-overlay/src/timeline.ts', import.meta.url), 'utf8');
  const value = name => Number(timeline.match(new RegExp(`export const ${name}\\s*=\\s*(\\d+)`))?.[1]);
  assert.equal(value('CLICK_LEAD_MS'), CLICK_LEAD_MS);
  assert.equal(value('INPUT_LEAD_MS'), INPUT_LEAD_MS);
  assert.equal(CLICK_LEAD_MS, 420);
  assert.equal(INPUT_LEAD_MS, 120);
});

test('the pointer is where the mouse is on the display, as 0..1, held to its edges', () => {
  const bounds = { x: 100, y: 50, width: 1000, height: 500 };
  assert.deepEqual(pointerOn({ x: 600, y: 300 }, bounds), { x: 0.5, y: 0.5 });
  assert.deepEqual(pointerOn({ x: 100, y: 50 }, bounds), { x: 0, y: 0 });
  assert.deepEqual(pointerOn({ x: -400, y: 9000 }, bounds), { x: 0, y: 1 });
  assert.equal(pointerOn(undefined, bounds), undefined);
  assert.equal(pointerOn({ x: 1, y: 1 }, { x: 0, y: 0, width: 0, height: 10 }), undefined);
  assert.equal(pointerOn({ x: NaN, y: 1 }, bounds), undefined);
});

test('a click is drawn with the pointer and its label, then waits the click lead before the real click', async () => {
  const { overlay, log } = rig();
  overlay.show();
  await overlay.before(click);
  overlay.after(click);
  assert.deepEqual(log, [
    ['visible', true],
    ['send', CHANNELS.overlayAction, { action: click, pointer: { x: 0.25, y: 0.75 } }],
    ['sleep', CLICK_LEAD_MS],
  ]);
});

test('typing, keys and scrolls wait the shorter input lead', async () => {
  const { overlay, log } = rig();
  overlay.show();
  for (const action of [{ action: 'type', text: 'hi' }, { action: 'key', keys: ['enter'] }, { action: 'scroll', amount: -3 }]) await overlay.before(action);
  assert.deepEqual(log.filter(([kind]) => kind === 'sleep'), [['sleep', INPUT_LEAD_MS], ['sleep', INPUT_LEAD_MS], ['sleep', INPUT_LEAD_MS]]);
});

test('a screenshot never shows the overlay: it goes invisible for a frame, comes back after, and shows as a look', async () => {
  const { overlay, log } = rig();
  overlay.show();
  const screenshot = { action: 'screenshot' };
  await overlay.before(screenshot);
  assert.deepEqual(log.slice(1), [['opacity', 0], ['sleep', HIDE_MS]]);
  overlay.after(screenshot);
  assert.deepEqual(log.slice(3), [['opacity', 1], ['send', CHANNELS.overlayAction, { action: screenshot, pointer: { x: 0.25, y: 0.75 } }]]);
});

test('off, or before computer support shows it, it neither draws nor waits', async () => {
  for (const { overlay, log, show } of [{ ...rig({ enabled: false }), show: true }, { ...rig(), show: false }]) {
    if (show) overlay.show();
    await overlay.before(click);
    await overlay.before({ action: 'screenshot' });
    overlay.after({ action: 'screenshot' });
    assert.deepEqual(log.filter(([kind]) => kind !== 'visible'), []);
  }
});

test('the switch: off hides and clears at once, on shows it again only while computer support is on', async () => {
  const { overlay, log } = rig();
  assert.equal(overlay.on, true);
  overlay.setOn(false);
  assert.equal(overlay.on, false);
  assert.deepEqual(log, [['send', CHANNELS.overlayClear], ['visible', false]]);
  overlay.setOn(true);
  assert.equal(log.length, 2);
  overlay.show();
  overlay.setOn(false);
  overlay.setOn(true);
  assert.deepEqual(log.slice(2), [['visible', true], ['send', CHANNELS.overlayClear], ['visible', false], ['visible', true]]);
  overlay.hide();
  overlay.clear();
  assert.deepEqual(log.slice(6), [['visible', false], ['send', CHANNELS.overlayClear]]);
});

test('a missing or crashed overlay window makes it a no-op: no sends, no waits', async () => {
  const { overlay, log } = rig({ ready: () => false });
  overlay.show();
  await overlay.before(click);
  await overlay.before({ action: 'screenshot' });
  overlay.after({ action: 'screenshot' });
  overlay.clear();
  overlay.hide();
  assert.deepEqual(log, []);
});

test('a failing overlay never breaks input: every error is swallowed and the lead still ends', async () => {
  const boom = () => { throw new Error('gone'); };
  const { overlay } = rig({ send: boom, setVisible: boom, setOpacity: boom, pointer: boom, sleep: async () => { throw new Error('timer'); } });
  overlay.show();
  await overlay.before(click);
  await overlay.before({ action: 'screenshot' });
  overlay.after({ action: 'screenshot' });
  overlay.clear();
  overlay.hide();
  overlay.setOn(false);
  const { overlay: throwing } = rig({ ready: boom });
  throwing.show();
  await throwing.before(click);
  throwing.after(click);
});

test('without a pointer the action still plays, with no pointer field', async () => {
  const { overlay, log } = rig({ pointer: () => undefined });
  overlay.show();
  await overlay.before({ action: 'type', text: 'hi', label: 'the search field' });
  assert.deepEqual(log[1], ['send', CHANNELS.overlayAction, { action: { action: 'type', text: 'hi', label: 'the search field' } }]);
});

test('the overlay comes back after a screenshot even if it was switched off or its page crashed meanwhile', async () => {
  let alive = true;
  const { overlay, log } = rig({ ready: () => alive });
  overlay.show();
  await overlay.before({ action: 'screenshot' });
  alive = false;
  overlay.after({ action: 'screenshot' });
  assert.deepEqual(log.at(-1), ['opacity', 1]);
  assert.equal(log.filter(([kind, channel]) => kind === 'send' && channel === CHANNELS.overlayAction).length, 0);
});

test('reading the controls and opening an app draw nothing and wait for nothing', async () => {
  const { overlay, log } = rig();
  overlay.show();
  log.length = 0;
  for (const action of [{ action: 'observe' }, { action: 'open', app: 'Notes' }]) {
    await overlay.before(action);
    overlay.after(action);
  }
  assert.deepEqual(log, []);
});

const diagram = { kind: 'diagram', nodes: [{ id: 'a', label: 'Sign in' }, { id: 'b', label: 'Pay' }], edges: [{ from: 'a', to: 'b' }] };

test('an annotation is drawn at once, with no pointer and no lead, and says it was shown', () => {
  const { overlay, log } = rig();
  overlay.show();
  assert.deepEqual(overlay.annotate(diagram), { shown: true });
  assert.deepEqual(log.slice(1), [['send', CHANNELS.overlayAction, { action: { action: 'annotate', annotation: diagram } }]]);
});

test('an annotation that cannot show says why: the user\'s switch, computer support, or no overlay window', () => {
  const off = rig({ enabled: false });
  off.overlay.show();
  assert.deepEqual(off.overlay.annotate(diagram), { shown: false, reason: 'overlay_off' });
  const hidden = rig();
  assert.deepEqual(hidden.overlay.annotate(diagram), { shown: false, reason: 'computer_support_off' });
  let alive = false;
  const gone = rig({ ready: () => alive });
  gone.overlay.show();
  assert.deepEqual(gone.overlay.annotate(diagram), { shown: false, reason: 'overlay_unavailable' });
  const crashed = rig({ ready: () => { throw new Error('destroyed'); } });
  crashed.overlay.show();
  assert.deepEqual(crashed.overlay.annotate(diagram), { shown: false, reason: 'overlay_unavailable' });
  const failing = rig({ send: () => { throw new Error('Object has been destroyed'); } });
  failing.overlay.show();
  assert.deepEqual(failing.overlay.annotate(diagram), { shown: false, reason: 'overlay_unavailable' });
  for (const { log } of [off, hidden, gone, crashed]) assert.deepEqual(log.filter(([kind]) => kind === 'send'), []);
  alive = true;
  assert.deepEqual(gone.overlay.annotate(diagram), { shown: true });
});

test('a screenshot taken while annotations are up still takes the overlay off the screen', async () => {
  const { overlay, log } = rig();
  overlay.show();
  overlay.annotate(diagram);
  const screenshot = { action: 'screenshot' };
  await overlay.before(screenshot);
  // An annotation that comes while the screenshot is taken is drawn off the screen, and shows only after it.
  assert.deepEqual(overlay.annotate({ kind: 'point', x: 0.5, y: 0.5 }), { shown: true });
  assert.deepEqual(log.slice(2), [
    ['opacity', 0], ['sleep', HIDE_MS],
    ['send', CHANNELS.overlayAction, { action: { action: 'annotate', annotation: { kind: 'point', x: 0.5, y: 0.5 } } }],
  ]);
  overlay.after(screenshot);
  assert.deepEqual(log.at(-2), ['opacity', 1]);
});
