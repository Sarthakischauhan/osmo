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
  const allowed = {
    screenshot: ['action'], click: ['action', 'x', 'y', 'button', 'label'],
    type: ['action', 'text', 'label'], key: ['action', 'keys', 'label'], scroll: ['action', 'amount', 'label'],
  }[action];
  if (!allowed || Object.keys(value).some(key => !allowed.includes(key))) throw new Error('Unsupported desktop action');
  if (value.label !== undefined && (typeof value.label !== 'string' || !value.label.length || value.label.length > 200
      || /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(value.label))) throw new Error('A label is 1..200 characters without control characters');
  if (action === 'click' && (![value.x, value.y].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
      || (value.button !== undefined && !['left', 'right'].includes(value.button)))) throw new Error('Click coordinates must be in 0..1');
  if (action === 'type' && (typeof value.text !== 'string' || !value.text.length || value.text.length > 2000 || /[^\x20-\x7e\n\t]/.test(value.text))) {
    throw new Error('Typing supports 1..2000 ASCII characters');
  }
  const keys = new Set(['ctrl', 'alt', 'shift', 'command', 'enter', 'tab', 'escape', 'backspace', 'delete', 'space', 'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown', ...'abcdefghijklmnopqrstuvwxyz0123456789']);
  if (action === 'key' && (!Array.isArray(value.keys) || value.keys.length < 1 || value.keys.length > 4 || value.keys.some(k => !keys.has(k)))) throw new Error('Invalid key combination');
  if (action === 'scroll' && (!Number.isInteger(value.amount) || Math.abs(value.amount) > 10 || value.amount === 0)) throw new Error('Scroll must be a nonzero integer in -10..10');
  return value;
}

/** What input.py gets of a validated action: everything but the label, which is only for the overlay. */
export function inputCommand(action) {
  const { label: _label, ...command } = action;
  return command;
}
