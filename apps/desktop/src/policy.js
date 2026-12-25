// Only a locally running Osmo may access the native bridge.
export function localAppUrl(value = 'http://127.0.0.1:8787') {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('OSMO_DESKTOP_URL must be an HTTP loopback origin');
  }
  return url.origin;
}

export function trustedFrame(url, origin) {
  try { return new URL(url).origin === origin; } catch { return false; }
}

/** Microphone checks only, for the one window `contents` (the hidden audio renderer): no other window may capture.
 * Electron passes the page URL, not a bare origin, as `requestingOrigin`. */
export function allowMicrophone(webContents, contents, permission, requestingOrigin, details, origin) {
  if (webContents !== contents || !details?.isMainFrame || permission !== 'media') return false;
  if (details.mediaType !== undefined && details.mediaType !== 'audio') return false;
  if (details.mediaTypes && !(details.mediaTypes.length === 1 && details.mediaTypes[0] === 'audio')) return false;
  const page = details.securityOrigin || details.requestingUrl || requestingOrigin;
  return trustedFrame(page, origin);
}

/** Screen capture (`display-capture`, getDisplayMedia) for the one window `contents` (the hidden capture window), from
 * this app's page only. Main's display-media handler then hands it the primary display; no other window may capture. */
export function allowDisplayCapture(webContents, contents, permission, requestingOrigin, details, origin) {
  if (!contents || webContents !== contents || permission !== 'display-capture') return false;
  if (details?.isMainFrame === false) return false;
  const page = details?.requestingUrl || details?.securityOrigin || requestingOrigin;
  return trustedFrame(page, origin);
}

/** Whether two Electron frames (WebFrameMain) are the same frame. */
export function sameFrame(a, b) {
  return Boolean(a && b && a.processId === b.processId && a.routingId === b.routingId);
}

// The Spotify Web Playback SDK plays inside its own frame from this origin, within the workspace page.
export const SPOTIFY_PLAYER_ORIGIN = 'https://sdk.scdn.co';

/** Widevine (`mediaKeySystem`) for the workspace window only (`workspace`): the Osmo page and Spotify's player frame
 * inside it. Other windows, and any other site, get no DRM. */
export function allowMediaKeys(webContents, workspace, permission, requestingOrigin, details, origin) {
  if (!workspace || webContents !== workspace || permission !== 'mediaKeySystem') return false;
  const page = details?.requestingUrl || details?.securityOrigin || requestingOrigin;
  return trustedFrame(page, origin) || trustedFrame(page, SPOTIFY_PLAYER_ORIGIN);
}

export function validateAction(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid desktop action');
  const action = value.action;
  // `label` is the agent's own name for what it acts on ("the Send button"): the overlay shows it, input never sees it.
  // `observe` reads the front app's controls (screen.py); `open` launches an app by name. `expect` names the app the
  // server last saw in front: input aimed at it is refused once another app is in front (input.py).
  const allowed = {
    screenshot: ['action'], observe: ['action'], open: ['action', 'app', 'label'], open_url: ['action', 'url', 'label'],
    click: ['action', 'x', 'y', 'button', 'label', 'expect', 'ref', 'look'],
    type: ['action', 'text', 'label', 'expect', 'ref', 'look'], key: ['action', 'keys', 'label', 'expect'], scroll: ['action', 'amount', 'label', 'expect'],
    annotate: ['action', 'annotation'],
  }[action];
  if (!allowed || Object.keys(value).some(key => !allowed.includes(key))) throw new Error('Unsupported desktop action');
  if (action === 'annotate') return validateAnnotate(value);
  if (action === 'click' && (![value.x, value.y].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
      || (value.button !== undefined && !['left', 'right'].includes(value.button)))) throw new Error('Click coordinates must be in 0..1');
  if (action === 'type' && (typeof value.text !== 'string' || !value.text.length || value.text.length > 2000 || /[^\x20-\x7e\n\t]/.test(value.text))) {
    throw new Error('Typing supports 1..2000 ASCII characters');
  }
  const keys = new Set(['ctrl', 'alt', 'shift', 'command', 'enter', 'tab', 'escape', 'backspace', 'delete', 'space', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', ...'abcdefghijklmnopqrstuvwxyz0123456789']);
  if (action === 'key' && (!Array.isArray(value.keys) || value.keys.length < 1 || value.keys.length > 4 || value.keys.some(k => !keys.has(k)))) throw new Error('Invalid key combination');
  if (action === 'scroll' && (!Number.isInteger(value.amount) || Math.abs(value.amount) > 10 || value.amount === 0)) throw new Error('Scroll must be a nonzero integer in -10..10');
  // An app name as Launch Services takes it: letters, digits, spaces and a few marks, never a path.
  if (action === 'open' && (typeof value.app !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} .&'+()-]{0,79}$/u.test(value.app))) throw new Error('Invalid app name');
  if (action === 'open_url' && !webAddress(value.url)) throw new Error('Only http and https addresses can be opened');
  // `ref` and `look` name a control of the last observe (screen.py): input.py presses or fills it through Accessibility
  // when it can (ax.py), else clicks or types at x, y as before. A ref is only an id of that look, never a path or code.
  if ((value.ref !== undefined || value.look !== undefined) && !(typeof value.ref === 'string' && /^e\d{1,4}$/.test(value.ref)
    && typeof value.look === 'string' && /^[0-9a-f]{8,32}$/.test(value.look))) throw new Error('Invalid control reference');
  if (value.expect !== undefined && (!value.expect || typeof value.expect !== 'object' || Array.isArray(value.expect)
    || Object.keys(value.expect).some(key => key !== 'pid') || !Number.isInteger(value.expect.pid) || value.expect.pid <= 0)) throw new Error('Invalid expected app');
  // The label is only shown, never acted on: one the overlay can't show is dropped, and never fails the action.
  if (value.label !== undefined) {
    const { label, ...rest } = value;
    return typeof label === 'string' && cleanLabel(label) ? { ...rest, label: cleanLabel(label) } : rest;
  }
  return value;
}

/** What the agent may draw on the screen (packages/action-overlay/src/types.ts, `Annotation`). */
export const ANNOTATION_KINDS = ['point', 'highlight', 'arrow', 'sketch', 'svg', 'diagram', 'chart'];
/** The most one annotation may weigh, as JSON: well over the largest the server sends, far under what could stall a frame. */
export const ANNOTATION_MAX_BYTES = 64 * 1024;

/** `annotate` draws on the overlay and never reaches input or the screen, so only its shape is checked here: a plain
 * object of a known kind, of a bounded size. The overlay page parses the rest (`parseAnnotation`) and drops what it
 * cannot draw. */
function validateAnnotate(value) {
  const { annotation } = value;
  if (!annotation || typeof annotation !== 'object' || Array.isArray(annotation) || Object.getPrototypeOf(annotation) !== Object.prototype
      || !ANNOTATION_KINDS.includes(annotation.kind)) throw new Error('Invalid annotation');
  let size;
  try { size = new TextEncoder().encode(JSON.stringify(annotation)).length; } catch { throw new Error('Invalid annotation'); }
  if (size > ANNOTATION_MAX_BYTES) throw new Error('Annotation is too large');
  return { action: 'annotate', annotation };
}

/** A label as the overlay shows it: control characters as spaces, whitespace collapsed, at most 200 characters
 * (code points, as the server counts them). Empty when nothing is left. */
export function cleanLabel(label) {
  return [...label.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 200).join('').trim();
}

/** A web page address the system may open in the default browser: http or https, no credentials, of a sane length. */
export function webAddress(url) {
  if (typeof url !== 'string' || url.length > 2048) return false;
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !parsed.username && !parsed.password && parsed.hostname.length > 0;
}

/** What input.py gets of a validated action: everything but the label, which is only for the overlay. */
export function inputCommand(action) {
  const { label: _label, ...command } = action;
  return command;
}
