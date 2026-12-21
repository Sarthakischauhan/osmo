// The one IPC contract between Electron main (which owns the voice session) and its renderers: the workspace and the
// orb window, which ask for the session, the hidden audio renderer, which is main's microphone and speakers, and the
// click-through overlay window, which draws what the agent does on the screen and only listens. Channel
// names, and what main accepts from a renderer: nothing else crosses, and main validates every payload, so a window can
// ask for a session but never reach the socket, the mic or the computer-support bridge.
// The preloads are sandboxed and cannot import this file, so they repeat the names; test/preload.test.js keeps them equal.

import { BOX_MAX_HEIGHT } from './window-state.js';

export const CHANNELS = Object.freeze({
  // renderer -> main (invoke)
  snapshot: 'session:snapshot',
  start: 'session:start',
  end: 'session:end',
  interrupt: 'session:interrupt',
  send: 'session:send',
  showFull: 'window:show-full',
  box: 'orb:box',
  move: 'orb:move',
  openThread: 'workspace:thread',
  // main -> windows (send)
  event: 'session:event',
  status: 'session:status',
  // audio renderer -> main (send)
  audioReady: 'audio:ready',
  audioStarted: 'audio:started',
  audioFrame: 'audio:frame',
  audioBargeIn: 'audio:barge-in',
  // main -> audio renderer (send)
  audioStart: 'audio:start',
  audioStop: 'audio:stop',
  audioPlay: 'audio:play',
  audioFlush: 'audio:flush',
  // Whether the workspace's music player is playing (its echo guard keeps music from opening turns).
  audioMusic: 'audio:music',
  // main -> overlay window (send): an action the agent is about to take on the screen, and "the agent stopped".
  // The overlay only listens; it sends nothing back.
  overlayAction: 'overlay:action',
  overlayClear: 'overlay:clear',
  // main -> capture window (send): start streaming the primary display (with how), and stop.
  captureStart: 'capture:start',
  captureStop: 'capture:stop',
  // capture window -> main (invoke): a frame of the screen that changed (or a keyframe), and why capture failed.
  captureFrame: 'capture:frame',
  captureFailed: 'capture:failed',
});

/** The most a stream frame may weigh (base64 JPEG), as the server accepts it (protocol.DesktopFrame). */
export const FRAME_MAX_CHARS = 3_000_000;

/**
 * What a renderer sees of the session.
 * @typedef {object} SessionSnapshot
 * @property {'disconnected' | 'connecting' | 'connected'} connection
 * @property {string} state the server's `state` event: idle, listening, thinking, speaking or working
 * @property {string | undefined} detail
 * @property {string | undefined} error why the last start failed
 * @property {number | undefined} startedAt ms
 * @property {{ id: string }| undefined} thread the stored thread the session reads and writes
 * @property {unknown} selection the model, voice and effort the server last confirmed
 * @property {unknown[]} models the server's voice model registry
 */

/**
 * @typedef {object} StartOptions
 * @property {string} [voice]
 * @property {string} [model]
 * @property {string} [effort]
 * @property {string} [threadId]
 */

const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
const isText = value => typeof value === 'string' && value.length > 0;
const isFraction = value => typeof value === 'number' && value >= 0 && value <= 1;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const TRACK_KEYS = ['id', 'source', 'title', 'artist', 'album', 'durationMs', 'art', 'url', 'uri'];

/** A track the music player reports (server protocol.Track); the server validates it again. */
function validTrack(track) {
  if (!plain(track) || Object.keys(track).some(key => !TRACK_KEYS.includes(key))) return false;
  if (!isText(track.id) || !['local', 'spotify'].includes(track.source) || typeof track.title !== 'string' || typeof track.artist !== 'string') return false;
  return ['album', 'art', 'url', 'uri'].every(key => track[key] == null || typeof track[key] === 'string')
    && (track.durationMs == null || (Number.isInteger(track.durationMs) && track.durationMs >= 0));
}

function onlyKeys(value, keys, what) {
  if (!plain(value)) throw new Error(`Invalid ${what}`);
  if (Object.keys(value).some(key => !keys.includes(key))) throw new Error(`Unexpected field in ${what}`);
}

/** @returns {StartOptions} */
export function validateStart(value) {
  if (value === undefined) return {};
  onlyKeys(value, ['voice', 'model', 'effort', 'threadId'], 'session start');
  for (const key of ['voice', 'model', 'threadId']) if (value[key] !== undefined && !isText(value[key])) throw new Error(`Invalid ${key}`);
  if (value.effort !== undefined && !EFFORTS.includes(value.effort)) throw new Error('Invalid effort');
  return value;
}

/**
 * The events a renderer may send on to Symphony. Session start, end, interrupt and the computer-support messages are
 * main's own and have channels or none; voice previews need the speakers, which main does not have.
 * @returns {Record<string, unknown> & { type: string }}
 */
export function validateClientEvent(value) {
  if (!plain(value)) throw new Error('Invalid session event');
  switch (value.type) {
    case 'widget.action':
      onlyKeys(value, ['type', 'id', 'action', 'value'], 'widget action');
      if (!isText(value.id) || !isText(value.action) || (value.value !== undefined && typeof value.value !== 'string')) throw new Error('Invalid widget action');
      break;
    case 'session.configure':
      onlyKeys(value, ['type', 'model', 'voice', 'effort'], 'session configure');
      if (!isText(value.model) || !isText(value.voice) || (value.effort !== undefined && !EFFORTS.includes(value.effort))) throw new Error('Invalid session configure');
      break;
    case 'browser.click':
      onlyKeys(value, ['type', 'id', 'x', 'y'], 'browser click');
      if (!isText(value.id) || !isFraction(value.x) || !isFraction(value.y)) throw new Error('Invalid browser click');
      break;
    case 'browser.scroll':
      onlyKeys(value, ['type', 'id', 'x', 'y', 'deltaX', 'deltaY'], 'browser scroll');
      if (!isText(value.id) || !isFraction(value.x) || !isFraction(value.y) || !Number.isFinite(value.deltaX) || !Number.isFinite(value.deltaY)) throw new Error('Invalid browser scroll');
      break;
    case 'browser.key':
      onlyKeys(value, ['type', 'id', 'key', 'code', 'keyCode'], 'browser key');
      if (!isText(value.id) || !isText(value.key) || typeof value.code !== 'string' || !Number.isInteger(value.keyCode) || value.keyCode < 0) throw new Error('Invalid browser key');
      break;
    case 'browser.close':
      onlyKeys(value, ['type', 'id'], 'browser close');
      if (!isText(value.id)) throw new Error('Invalid browser close');
      break;
    case 'browser.takeover':
      onlyKeys(value, ['type', 'id', 'user'], 'browser takeover');
      if (!isText(value.id) || typeof value.user !== 'boolean') throw new Error('Invalid browser takeover');
      break;
    case 'music.state':
      onlyKeys(value, ['type', 'playing', 'track', 'positionMs', 'volume', 'error'], 'music state');
      if (typeof value.playing !== 'boolean' || !Number.isInteger(value.positionMs) || value.positionMs < 0
          || !Number.isInteger(value.volume) || value.volume < 0 || value.volume > 100
          || (value.error != null && (typeof value.error !== 'string' || value.error.length > 500))
          || (value.track != null && !validTrack(value.track))) throw new Error('Invalid music state');
      break;
    default:
      throw new Error('Unsupported session event');
  }
  return value;
}

/** A drag of the orb: how far the pointer moved on screen since the last step, px. */
export function validateOrbMove(value) {
  onlyKeys(value, ['dx', 'dy'], 'orb move');
  for (const key of ['dx', 'dy']) {
    if (typeof value[key] !== 'number' || !Number.isFinite(value[key]) || Math.abs(value[key]) > 10000) throw new Error(`Invalid ${key}`);
  }
  return { dx: value.dx, dy: value.dy };
}

/** The orb window's hover box: how tall its content is (0 = closed), at most `BOX_MAX_HEIGHT`. */
export function validateBoxHeight(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > BOX_MAX_HEIGHT) throw new Error('Invalid box height');
  return Math.ceil(value);
}

/** The thread the workspace has open (a session started without one continues it); undefined for a new chat. */
export function validateOpenThread(value) {
  if (value !== undefined && !isText(value)) throw new Error('Invalid thread');
  return value;
}

/**
 * One frame of microphone audio from the audio renderer: 24 kHz mono PCM16, so whole 16-bit samples.
 * @returns {ArrayBuffer | Uint8Array}
 */
export function validateAudioFrame(value) {
  const bytes = value instanceof ArrayBuffer || ArrayBuffer.isView(value) ? value.byteLength : 0;
  if (bytes === 0 || bytes % 2 !== 0) throw new Error('Invalid audio frame');
  return value;
}

/**
 * The audio renderer's answer to `audioStart`: capture is running, or why it could not start.
 * @returns {{ error?: string }}
 */
export function validateCaptureResult(value) {
  onlyKeys(value, ['error'], 'capture result');
  if (value.error !== undefined && !isText(value.error)) throw new Error('Invalid capture result');
  return value;
}

/** A frame the capture window sends: the primary display as base64 JPEG, its size, how much of the screen changed since
 * the last frame (0..1), and whether it is a keyframe of a still screen. Main forwards it as `desktop.frame`. */
export function validateCaptureFrame(value) {
  onlyKeys(value, ['image', 'width', 'height', 'motion', 'keyframe'], 'screen frame');
  const { image, width, height, motion, keyframe } = value;
  if (typeof image !== 'string' || !image.length || image.length > FRAME_MAX_CHARS || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) throw new Error('Invalid screen frame image');
  if (![width, height].every(n => Number.isInteger(n) && n > 0 && n <= 8192)) throw new Error('Invalid screen frame size');
  if (!isFraction(motion)) throw new Error('Invalid screen frame motion');
  if (keyframe !== undefined && typeof keyframe !== 'boolean') throw new Error('Invalid screen frame keyframe');
  return { image, width, height, motion, keyframe: keyframe === true };
}

/** Why the capture window could not stream (shown in the log; computer support goes on without the stream). */
export function validateCaptureFailure(value) {
  if (typeof value !== 'string') throw new Error('Invalid capture failure');
  return value.slice(0, 300);
}
