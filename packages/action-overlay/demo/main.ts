// A fake desktop with the overlay on top, for looking at it by hand and for exact screenshot frames.
//   ?scene=click|right-click|type|key|scroll|look|sequence  which actions play (default: sequence)
//   ?at=ms          freeze on the frame at that time (manual clock, nothing animates); omit to loop live
//   ?theme=dark|light   ?reduced=1
import { CLICK_LEAD_MS, INPUT_LEAD_MS, createActionOverlay, type OverlayAction, type Point } from "../src/index";
// Only to pick frames worth a screenshot and keep the fake desktop in step with the overlay.
import { LOOK_MS, TRAVEL_MAX_MS, keyTiming, scrollDuration, typingTiming } from "../src/timeline";

const MESSAGE = "Book a table for two at 7pm";
const TYPING = typingTiming(Array.from(MESSAGE).length);
/** Typed text is fully showing this long after the type action plays. */
const TYPED_MS = INPUT_LEAD_MS + TYPING.revealMs;
/** A click's press has always landed by then (travel is capped), so the ripple is up. */
const PRESSED_MS = TRAVEL_MAX_MS + 70;
const KEYS = ["command", "enter"];
const KEY_TIMING = keyTiming(KEYS.length);
const SCROLL_AMOUNT = -5; // negative scrolls down, as the desktop app sends it

interface Step {
  /** When the action plays, ms from the start of the scene. */
  at: number;
  /** Built when it plays, so coordinates come from where the controls are on screen right then. */
  action: () => OverlayAction;
}

interface Scene {
  duration: number;
  steps: Step[];
  /** Named moments worth a screenshot, ms from the start of the scene. */
  frames: Record<string, number>;
  /** Puts the fake desktop in its state at time t (field text, focus, scroll), so it agrees with the overlay. */
  apply?: (t: number) => void;
}

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`demo is missing #${id}`);
  return element as T;
};

const field = $("field");
const typed = $("typed");
const sendButton = $("send");
const dinnerChat = $("chat-dinner");
const notesList = $("notes-list");
const bubbles = $("bubbles");

/** The center of an element as a point on the full-window overlay. */
function centerOf(element: HTMLElement): Point {
  const rect = element.getBoundingClientRect();
  return { x: (rect.left + rect.width / 2) / window.innerWidth, y: (rect.top + rect.height / 2) / window.innerHeight };
}
/** A point near the left of the field, where the caret would be. */
function caretOf(element: HTMLElement): Point {
  const rect = element.getBoundingClientRect();
  return { x: (rect.left + 40) / window.innerWidth, y: (rect.top + rect.height / 2) / window.innerHeight };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

function setField(text: string, focused: boolean) {
  typed.textContent = text;
  field.classList.toggle("has-text", text.length > 0);
  field.classList.toggle("focused", focused);
}
function typedAt(t: number, start: number, text: string): string {
  const elapsed = t - start - INPUT_LEAD_MS;
  const shown = elapsed <= 0 ? 0 : Math.floor(elapsed / TYPING.msPerChar) + 1;
  return Array.from(text).slice(0, shown).join("");
}
function setSentBubble(sent: boolean) {
  const existing = bubbles.querySelector(".bubble.sent");
  if (sent && !existing) {
    const bubble = document.createElement("div");
    bubble.className = "bubble me sent";
    bubble.textContent = MESSAGE;
    bubbles.append(bubble);
  } else if (!sent && existing) {
    existing.remove();
  }
}
function resetDesktop() {
  setField("", false);
  setSentBubble(false);
  dinnerChat.classList.remove("context");
  notesList.scrollTop = 0;
}

const clickFrames = { travel: 120, press: PRESSED_MS, label: TRAVEL_MAX_MS + 650 };

// The sequence: click the field, type the message, click Send.
const SEQ_TYPE_AT = CLICK_LEAD_MS + 700;
const SEQ_SEND_AT = SEQ_TYPE_AT + TYPED_MS + 500;

const scenes: Record<string, Scene> = {
  click: {
    duration: 2600,
    steps: [{ at: 0, action: () => ({ kind: "click", ...centerOf(sendButton), label: "the Send button" }) }],
    frames: clickFrames,
  },
  "right-click": {
    duration: 2600,
    steps: [
      { at: 0, action: () => ({ kind: "click", ...centerOf(dinnerChat), button: "right", label: "the Dinner plans chat" }) },
    ],
    frames: clickFrames,
    apply: (t) => dinnerChat.classList.toggle("context", t >= CLICK_LEAD_MS),
  },
  type: {
    duration: INPUT_LEAD_MS + TYPING.endMs + 300,
    steps: [{ at: 0, action: () => ({ kind: "type", text: MESSAGE, label: "the message field", pointer: caretOf(field) }) }],
    frames: { reveal: INPUT_LEAD_MS + Math.round(TYPING.revealMs / 2), done: TYPED_MS + 300 },
    apply: (t) => setField(typedAt(t, 0, MESSAGE), true),
  },
  key: {
    duration: INPUT_LEAD_MS + KEY_TIMING.endMs + 300,
    steps: [{ at: 0, action: () => ({ kind: "key", keys: KEYS, label: "send the message", pointer: centerOf(field) }) }],
    frames: { down: INPUT_LEAD_MS + KEY_TIMING.releaseAt - 60, released: INPUT_LEAD_MS + KEY_TIMING.releaseAt + 300 },
    apply: () => setField(MESSAGE, true),
  },
  scroll: {
    duration: INPUT_LEAD_MS + scrollDuration(SCROLL_AMOUNT) + 600,
    steps: [
      { at: 0, action: () => ({ kind: "scroll", amount: SCROLL_AMOUNT, label: "the Weekend note", pointer: centerOf(notesList) }) },
    ],
    frames: { start: INPUT_LEAD_MS + 250, moving: INPUT_LEAD_MS + 700 },
    apply: (t) => {
      const k = clamp01((t - INPUT_LEAD_MS) / scrollDuration(SCROLL_AMOUNT));
      notesList.scrollTop = k * (notesList.scrollHeight - notesList.clientHeight);
    },
  },
  look: {
    duration: LOOK_MS + 1200,
    steps: [{ at: 0, action: () => ({ kind: "look" }) }],
    frames: { glow: 130, sweep: Math.round(LOOK_MS * 0.55) },
  },
  sequence: {
    duration: SEQ_SEND_AT + 2400,
    steps: [
      { at: 0, action: () => ({ kind: "click", ...centerOf(field), label: "the message field" }) },
      { at: SEQ_TYPE_AT, action: () => ({ kind: "type", text: MESSAGE, label: "the message field", pointer: caretOf(field) }) },
      { at: SEQ_SEND_AT, action: () => ({ kind: "click", ...centerOf(sendButton), label: "the Send button" }) },
    ],
    frames: {
      field: PRESSED_MS,
      typing: SEQ_TYPE_AT + INPUT_LEAD_MS + Math.round(TYPING.revealMs / 2),
      typed: SEQ_TYPE_AT + TYPED_MS + 300,
      send: SEQ_SEND_AT + PRESSED_MS,
      sent: SEQ_SEND_AT + CLICK_LEAD_MS + 700,
    },
    apply: (t) => {
      const sent = t >= SEQ_SEND_AT + CLICK_LEAD_MS;
      setSentBubble(sent);
      setField(sent ? "" : typedAt(t, SEQ_TYPE_AT, MESSAGE), t >= CLICK_LEAD_MS && !sent);
    },
  },
};

export interface SceneInfo {
  duration: number;
  frames: Record<string, number>;
}
declare global {
  interface Window {
    __scenes: Record<string, SceneInfo>;
  }
}
window.__scenes = Object.fromEntries(Object.entries(scenes).map(([name, s]) => [name, { duration: s.duration, frames: s.frames }]));

const params = new URLSearchParams(window.location.search);
const sceneName = params.get("scene") ?? "sequence";
const scene = scenes[sceneName];
if (!scene) throw new Error(`unknown scene "${sceneName}"; one of ${Object.keys(scenes).join(", ")}`);
const atParam = params.get("at");
const frozenAt = atParam === null ? null : Number(atParam);
const theme = params.get("theme") === "light" ? "light" : "dark";
const reducedMotion = params.get("reduced") === "1";
document.body.dataset.theme = theme;
document.body.dataset.scene = sceneName;

const canvas = $<HTMLCanvasElement>("overlay");
let clock = 0;
const overlay = createActionOverlay(canvas, {
  theme,
  reducedMotion,
  autoRender: frozenAt === null,
  now: frozenAt === null ? undefined : () => clock,
});
const fit = () => overlay.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio);
fit();

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

function start() {
  if (!scene) return;
  fit();
  if (!overlay.supported) {
    $("unsupported").hidden = false;
    document.body.dataset.ready = "unsupported";
  } else if (frozenAt !== null) {
    if (!Number.isFinite(frozenAt) || frozenAt < 0) throw new Error(`bad ?at=${atParam}`);
    resetDesktop();
    for (const step of [...scene.steps].sort((a, b) => a.at - b.at)) {
      if (step.at > frozenAt) break;
      clock = step.at;
      scene.apply?.(step.at);
      overlay.play(step.action());
    }
    clock = frozenAt;
    scene.apply?.(frozenAt);
    overlay.renderAt(frozenAt);
    // Two frames later the drawn frame is on screen.
    void nextFrame()
      .then(nextFrame)
      .then(() => {
        document.body.dataset.ready = "1";
      });
  } else {
    window.addEventListener("resize", fit);
    const loop = () => {
      resetDesktop();
      const began = performance.now();
      const timers = scene.steps.map((step) => window.setTimeout(() => overlay.play(step.action()), step.at));
      const tick = () => {
        const t = performance.now() - began;
        if (t < scene.duration) {
          scene.apply?.(t);
          requestAnimationFrame(tick);
          return;
        }
        timers.forEach((timer) => window.clearTimeout(timer));
        overlay.clear();
        window.setTimeout(loop, 900);
      };
      requestAnimationFrame(tick);
    };
    loop();
    document.body.dataset.ready = "1";
  }
}

// Controls are measured when actions play, so wait for the stylesheet and layout.
if (document.readyState === "complete") start();
else window.addEventListener("load", start, { once: true });
