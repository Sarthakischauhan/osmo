import { spawn as spawnProcess } from 'node:child_process';

/** How long one look or input may take before the worker is stopped (a look is bounded at 1.5 s, typing is not). */
export const WORKER_TIMEOUT_MS = 15000;
/** The most one answer may weigh: a look is at most a few hundred elements. */
const LINE_MAX = 2_000_000;

/**
 * The desktop's Python kept running (desktop_worker.py): every look and input goes to one process, so pyautogui and
 * pyobjc are imported once instead of once per action. Requests go one at a time (the app runs one desktop operation at
 * a time). `stop()` kills the process, failing what is in flight; the next request starts a new one.
 * @param {{ python: () => string, script: string, spawn?: typeof spawnProcess | ((...args: any[]) => any), timeoutMs?: number, env?: Record<string, string | undefined> }} options
 */
export function createDesktopWorker({ python, script, spawn = spawnProcess, timeoutMs = WORKER_TIMEOUT_MS, env }) {
  let child;
  let buffer = '';
  let stderr = '';
  let nextId = 1;
  /** @type {Map<number, { resolve: (value: unknown) => void, reject: (error: Error) => void, timer: ReturnType<typeof setTimeout> }>} */
  const pending = new Map();

  function failAll(error) {
    for (const [id, waiting] of pending) {
      clearTimeout(waiting.timer);
      waiting.reject(error);
      pending.delete(id);
    }
  }

  function start() {
    const proc = spawn(python(), [script], { stdio: ['pipe', 'pipe', 'pipe'], env });
    child = proc;
    buffer = '';
    stderr = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > LINE_MAX) {
        buffer = '';
        stop(new Error('The desktop answered too much'));
        return;
      }
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        settle(line);
      }
    });
    proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    proc.stdin.on('error', () => {});
    // Only the current process fails what waits: one that `stop` already let go of has failed its own.
    proc.once('error', error => {
      if (child !== proc) return;
      child = undefined;
      failAll(error);
    });
    proc.once('close', () => {
      if (child !== proc) return;
      child = undefined;
      const reason = stderr.trim().split('\n').pop();
      failAll(new Error(reason || 'Desktop input stopped; install pyautogui and check OS permissions'));
    });
    return proc;
  }

  function settle(line) {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const waiting = pending.get(message?.id);
    if (!waiting) return;
    pending.delete(message.id);
    clearTimeout(waiting.timer);
    if (typeof message.error === 'string') waiting.reject(new Error(message.error));
    else waiting.resolve(message.result ?? { ok: true });
  }

  /** Runs `name` ('input' or 'screen') on `payload` in the worker; its result. */
  function request(name, payload) {
    const proc = child ?? start();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('The desktop did not answer in time'));
        // A stuck operation (a hung Accessibility read) must not hold every later one: start over.
        stop();
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${JSON.stringify({ id, script: name, payload })}\n`);
    });
  }

  /** Kills the worker (computer support stopped): what is in flight fails; the next request starts a new one. */
  function stop(error = new Error('Computer support stopped')) {
    const proc = child;
    child = undefined;
    failAll(error);
    proc?.kill();
  }

  /** Starts the worker ahead of the first action, so that one does not pay for the imports. */
  function warm() {
    if (!child) start();
  }

  return { request, stop, warm, get running() { return child !== undefined; } };
}
