import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ANNOTATION_KINDS, ANNOTATION_MAX_BYTES, SPOTIFY_PLAYER_ORIGIN, allowMediaKeys, allowMicrophone, inputCommand, localAppUrl, trustedFrame, validateAction } from '../src/policy.js';
test('native bridge accepts only loopback HTTP origins', () => {
  assert.equal(localAppUrl(), 'http://127.0.0.1:8787');
  for (const url of ['https://example.com', 'file:///tmp/app.html', 'http://localhost.evil', 'http://user:pass@localhost', 'http://localhost/path']) assert.throws(() => localAppUrl(url));
  assert.equal(trustedFrame('http://127.0.0.1:8787/', localAppUrl()), true);
  assert.equal(trustedFrame('http://127.0.0.1:8788/', localAppUrl()), false);
  assert.equal(trustedFrame('about:blank', localAppUrl()), false);
});
test('microphone is allowed only for the local main frame, including Electron securityOrigin checks', () => {
  const contents = {};
  const origin = localAppUrl();
  assert.equal(allowMicrophone(contents, contents, 'media', '', { isMainFrame: true, mediaType: 'audio', securityOrigin: origin }, origin), true);
  assert.equal(allowMicrophone(contents, contents, 'media', `${origin}/`, { isMainFrame: true, requestingUrl: `${origin}/` }, origin), true);
  assert.equal(allowMicrophone(contents, contents, 'media', 'null', { isMainFrame: true, securityOrigin: origin, requestingUrl: `${origin}/` }, origin), true);
  assert.equal(allowMicrophone(contents, contents, 'media', origin, { isMainFrame: true, mediaTypes: ['audio', 'video'], securityOrigin: origin }, origin), false);
  assert.equal(allowMicrophone(contents, contents, 'media', origin, { isMainFrame: true, mediaType: 'video', securityOrigin: origin }, origin), false);
  assert.equal(allowMicrophone(contents, contents, 'geolocation', origin, { isMainFrame: true }, origin), false);
  assert.equal(allowMicrophone(contents, contents, 'media', 'https://evil.example', { isMainFrame: true, mediaType: 'audio', securityOrigin: 'https://evil.example' }, origin), false);
  assert.equal(allowMicrophone({}, contents, 'media', '', { isMainFrame: true, mediaType: 'audio', securityOrigin: origin }, origin), false);
  assert.equal(allowMicrophone(contents, contents, 'media', origin, { isMainFrame: false, mediaType: 'audio', securityOrigin: origin }, origin), false);
});
test('Widevine is allowed only for the workspace window: the Osmo page and the Spotify player frame', () => {
  const workspace = {};
  const origin = localAppUrl();
  assert.equal(allowMediaKeys(workspace, workspace, 'mediaKeySystem', origin, { requestingUrl: `${origin}/` }, origin), true);
  assert.equal(allowMediaKeys(workspace, workspace, 'mediaKeySystem', '', { requestingUrl: `${SPOTIFY_PLAYER_ORIGIN}/embedded/index.html` }, origin), true);
  assert.equal(allowMediaKeys(workspace, workspace, 'mediaKeySystem', 'https://evil.example', { requestingUrl: 'https://evil.example/' }, origin), false);
  assert.equal(allowMediaKeys({}, workspace, 'mediaKeySystem', origin, { requestingUrl: `${origin}/` }, origin), false);
  assert.equal(allowMediaKeys(workspace, undefined, 'mediaKeySystem', origin, { requestingUrl: `${origin}/` }, origin), false);
  assert.equal(allowMediaKeys(workspace, workspace, 'media', origin, { requestingUrl: `${origin}/` }, origin), false);
});
test('input validates bounds and rejects unknown commands, text and key injection', () => {
  assert.deepEqual(validateAction({ action: 'click', x: 0.5, y: 0.2 }), { action: 'click', x: 0.5, y: 0.2 });
  for (const action of [{action:'exec',command:'ls'}, {action:'click',x:NaN,y:0}, {action:'click',x:1.1,y:0}, {action:'type',text:'x'.repeat(2001)}, {action:'type',text:'\u0001'}, {action:'key',keys:['enter;rm']}, {action:'scroll',amount:100}, {action:'screenshot',command:'ls'}]) assert.throws(() => validateAction(action));
});
test('click, type, key and scroll may name their target with a short label; a screenshot may not', () => {
  assert.deepEqual(validateAction({ action: 'click', x: 0.5, y: 0.2, label: 'the Send button' }), { action: 'click', x: 0.5, y: 0.2, label: 'the Send button' });
  for (const action of [
    { action: 'type', text: 'hi', label: 'the search field' }, { action: 'key', keys: ['enter'], label: 'Submit' },
    { action: 'scroll', amount: -3, label: 'the results list' }, { action: 'click', x: 0, y: 1, label: 'x'.repeat(200) },
    { action: 'click', x: 0, y: 0, label: 'Réglages — « Envoyer »' },
  ]) assert.deepEqual(validateAction(action), action);
  // A label is only shown: one the overlay can't show is cleaned or dropped, and never fails the click.
  const cleaned = [['two\nlines', 'two lines'], ['tab\there', 'tab here'], ['bell\u0007', 'bell'], ['del\u007f', 'del'], ['c1\u0085', 'c1'], ['line\u2028sep', 'line sep'],
    ['x'.repeat(201), 'x'.repeat(200)], ['🙂'.repeat(201), '🙂'.repeat(200)], ['x'.repeat(199) + '🙂', 'x'.repeat(199) + '🙂']];
  for (const [label, shown] of cleaned) {
    assert.equal(validateAction({ action: 'click', x: 0.5, y: 0.5, label }).label, shown, JSON.stringify(label));
  }
  for (const label of ['', '  ', '\n\t', 42, null, ['Send']]) {
    assert.deepEqual(validateAction({ action: 'click', x: 0.5, y: 0.5, label }), { action: 'click', x: 0.5, y: 0.5 }, JSON.stringify(label));
  }
  assert.throws(() => validateAction({ action: 'screenshot', label: 'the screen' }), /Unsupported/);
});
test('the label never reaches input', () => {
  const action = validateAction({ action: 'click', x: 0.5, y: 0.2, button: 'right', label: 'the Send button' });
  assert.deepEqual(inputCommand(action), { action: 'click', x: 0.5, y: 0.2, button: 'right' });
  assert.deepEqual(inputCommand({ action: 'type', text: 'hi' }), { action: 'type', text: 'hi' });
  assert.equal(action.label, 'the Send button');
});
test('computer use may read the controls (observe) and open an app by name, never by path', () => {
  assert.deepEqual(validateAction({ action: 'observe' }), { action: 'observe' });
  assert.throws(() => validateAction({ action: 'observe', x: 1 }), /Unsupported/);
  assert.deepEqual(validateAction({ action: 'open', app: 'Notes' }), { action: 'open', app: 'Notes' });
  for (const app of ['Visual Studio Code', 'Microsoft Word', 'Final Cut Pro', 'Zoom.us', "Rock & Roll's 2"]) assert.equal(validateAction({ action: 'open', app }).app, app);
  for (const app of ['', '/Applications/Calculator.app', '../Notes', 'Notes;rm', '-a Notes', 'x'.repeat(81), 3]) assert.throws(() => validateAction({ action: 'open', app }), /Invalid app name|Unsupported/);
});
test('input may name the app it was aimed at (expect): a positive pid and nothing else', () => {
  const click = { action: 'click', x: 0.5, y: 0.5, expect: { pid: 501 } };
  assert.deepEqual(inputCommand(validateAction({ ...click, label: 'Send' })), click);
  for (const action of [{ action: 'type', text: 'hi' }, { action: 'key', keys: ['enter'] }, { action: 'scroll', amount: 2 }]) {
    assert.deepEqual(validateAction({ ...action, expect: { pid: 7 } }).expect, { pid: 7 });
  }
  for (const expect of [null, {}, { pid: 0 }, { pid: -1 }, { pid: 1.5 }, { pid: '7' }, { pid: 7, name: 'x' }, [7]]) {
    assert.throws(() => validateAction({ ...click, expect }), /Invalid expected app/);
  }
  assert.throws(() => validateAction({ action: 'screenshot', expect: { pid: 1 } }), /Unsupported/);
  assert.throws(() => validateAction({ action: 'open', app: 'Notes', expect: { pid: 1 } }), /Unsupported/);
});
test('the agent may draw on the screen (annotate): a plain object of a known kind, of a bounded size, and nothing else', () => {
  for (const annotation of [
    { kind: 'point', x: 0.5, y: 0.5, label: 'Wi-Fi' }, { kind: 'highlight', rect: { x: 0.1, y: 0.1, w: 0.2, h: 0.1 } },
    { kind: 'arrow', from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }, { kind: 'sketch', strokes: [] }, { kind: 'svg', paths: [] },
    { kind: 'diagram', nodes: [] }, { kind: 'chart', chart: 'bar', series: [] },
  ]) assert.deepEqual(validateAction({ action: 'annotate', annotation }), { action: 'annotate', annotation });
  // The overlay package's own kinds (main cannot import its TypeScript).
  const source = readFileSync(new URL('../../../packages/action-overlay/src/desktop.ts', import.meta.url), 'utf8');
  assert.deepEqual(ANNOTATION_KINDS, [...source.match(/ANNOTATION_KINDS = \[([^\]]*)\]/)[1].matchAll(/"(\w+)"/g)].map(match => match[1]));
  // The rest is the overlay's to parse: here only the shape, since nothing it holds reaches input.
  for (const annotation of [undefined, null, 'point', [{ kind: 'point' }], {}, { kind: 'exec' }, { kind: 'Point' }, new Date(), Object.create({ kind: 'point' })]) {
    assert.throws(() => validateAction({ action: 'annotate', annotation }), /Invalid annotation/, String(annotation));
  }
  const cyclic = { kind: 'sketch' };
  cyclic.self = cyclic;
  assert.throws(() => validateAction({ action: 'annotate', annotation: cyclic }), /Invalid annotation/);
  const big = { kind: 'svg', paths: [{ d: 'M0 0'.repeat(ANNOTATION_MAX_BYTES / 4) }] };
  assert.throws(() => validateAction({ action: 'annotate', annotation: big }), /too large/);
  assert.doesNotThrow(() => validateAction({ action: 'annotate', annotation: { kind: 'svg', paths: [{ d: 'M0 0'.repeat(12_000 / 4) }] } }));
  for (const extra of [{ label: 'x' }, { x: 0.5 }, { expect: { pid: 1 } }]) {
    assert.throws(() => validateAction({ action: 'annotate', annotation: { kind: 'point', x: 0, y: 0 }, ...extra }), /Unsupported/);
  }
});
test('open_url opens only plain http and https addresses', () => {
  assert.deepEqual(validateAction({ action: 'open_url', url: 'https://www.youtube.com/results?search_query=doomsday+trailer' }), { action: 'open_url', url: 'https://www.youtube.com/results?search_query=doomsday+trailer' });
  assert.deepEqual(validateAction({ action: 'open_url', url: 'http://example.com/', label: 'Example' }), { action: 'open_url', url: 'http://example.com/', label: 'Example' });
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'smb://share', 'https://user:pw@example.com', 'x', `https://example.com/${'a'.repeat(2100)}`, 42]) {
    assert.throws(() => validateAction({ action: 'open_url', url }), /http and https/);
  }
  assert.throws(() => validateAction({ action: 'open_url', url: 'https://example.com', app: 'Safari' }), /Unsupported/);
});
test('a click or typing may name a control of the last look (ref, look), only as that look\'s id', () => {
  const click = { action: 'click', x: 0.5, y: 0.5, ref: 'e12', look: '0123456789abcdef', expect: { pid: 501 } };
  assert.deepEqual(inputCommand(validateAction({ ...click, label: 'Send' })), click);
  assert.deepEqual(validateAction({ action: 'type', text: 'hi', ref: 'e3', look: 'abcdef12' }), { action: 'type', text: 'hi', ref: 'e3', look: 'abcdef12' });
  for (const ref of [{ ref: 'e12' }, { look: 'abcdef12' }, { ref: '../x', look: 'abcdef12' }, { ref: 'e12345', look: 'abcdef12' }, { ref: 'e1', look: 'XYZ' }, { ref: 3, look: 'abcdef12' }]) {
    assert.throws(() => validateAction({ action: 'click', x: 0.5, y: 0.5, ...ref }), /Invalid control reference/);
  }
  assert.throws(() => validateAction({ action: 'key', keys: ['enter'], ref: 'e1', look: 'abcdef12' }), /Unsupported/);
});
