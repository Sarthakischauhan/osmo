// A fake desktop with the overlay on top, for looking at it by hand and for exact screenshot frames.
//   ?scene=click|right-click|type|key|scroll|look|sequence   the agent's actions (default: sequence)
//   ?scene=point|buddy|highlight|window|arrow|sketch|diagram|chart-bar|chart-line|chart-pie|teach   annotations
//   ?scene=rocket|cat|plane|wifi|ramen|weather|octopus|celebration|magnifier   drawings written as SVG code
//   ?at=ms          freeze on the frame at that time (manual clock, nothing animates); omit to loop live
//   ?theme=dark|light   ?reduced=1   ?cursor=arrow|buddy
import { CLICK_LEAD_MS, INPUT_LEAD_MS, createActionOverlay, type OverlayAction, type Point, type Rect } from "../src/index";
import { CAT, CELEBRATION, MAGNIFIER, OCTOPUS, PAPER_PLANE, RAMEN, ROCKET, WEATHER, WIFI_HOUSE } from "./drawings";
// Only to pick frames worth a screenshot and keep the fake desktop in step with the overlay.
import { FLIGHT_MAX_MS, LOOK_MS, TRAVEL_MAX_MS, keyTiming, scrollDuration, typingTiming } from "../src/timeline";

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
  /** The cursor this scene shows (?cursor= overrides it). */
  cursor?: "arrow" | "buddy";
}

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`demo is missing #${id}`);
  return element as T;
};

const field = $("field");
const messagesWindow = $("window-messages");
const notesTitle = $("notes-title");
const dinnerItem = $("note-dinner");
const patioBubble = $("bubble-patio");
const threadHead = $("thread-head");
const threadPane = $("thread");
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

/** An element's box as a rect on the full-window overlay. */
function rectOf(element: HTMLElement): Rect {
  const r = element.getBoundingClientRect();
  return { x: r.left / window.innerWidth, y: r.top / window.innerHeight, w: r.width / window.innerWidth, h: r.height / window.innerHeight };
}
/** A point at fractions (fx, fy) across an element's box. */
function pointIn(element: HTMLElement, fx: number, fy: number): Point {
  const r = element.getBoundingClientRect();
  return { x: (r.left + r.width * fx) / window.innerWidth, y: (r.top + r.height * fy) / window.innerHeight };
}
/** Screen px to an overlay point. */
const at = (x: number, y: number): Point => ({ x: x / window.innerWidth, y: y / window.innerHeight });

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

// ---------------------------------------------------------------------------------------------- annotations
// Clicky-style teaching: the agent points, rings, draws and lays diagrams and charts over the page without touching it.

/** A point's flight is over by FLIGHT_MAX_MS; its bubble is fully in ~350 ms after that. */
const POINTED_MS = FLIGHT_MAX_MS + 450;
/** Mid-flight of a point (every flight takes at least 450 ms). */
const MID_FLIGHT_MS = 260;

const pointScene = (cursor?: "buddy"): Scene => ({
  duration: 1800 + POINTED_MS + 2400,
  cursor,
  steps: [
    { at: 0, action: () => ({ kind: "point", ...centerOf(notesTitle), label: "Your weekend list" }) },
    { at: 1800, action: () => ({ kind: "point", ...centerOf(sendButton), label: "Press Send when the message reads right" }) },
  ],
  frames: { flight: 1800 + MID_FLIGHT_MS, bubble: 1800 + POINTED_MS },
});

/** A check mark beside a point and a loose loop round it, as freehand strokes in screen px. */
function sketchStrokes(): Point[][] {
  const r = patioBubble.getBoundingClientRect();
  const x = r.right + 26;
  const y = r.top + r.height / 2;
  const check = [
    [x, y],
    [x + 6, y + 7],
    [x + 12, y + 13],
    [x + 20, y + 2],
    [x + 30, y - 10],
    [x + 38, y - 20],
  ].map(([px, py]) => at(px!, py!));
  // A wavy underline under the bubble, like a pen scribbling emphasis.
  const wave = Array.from({ length: 25 }, (_, i) => at(r.left + (r.width * i) / 24, r.bottom + 9 + Math.sin(i * 0.9) * 3.5));
  return [wave, check];
}

type Drawing = Extract<OverlayAction, { kind: "svg" }>;

const drawingScene = (draw: () => Omit<Drawing, "kind">, frames: Scene["frames"] = { moving: 3400 }): Scene => ({
  duration: 9000,
  steps: [{ at: 0, action: () => ({ kind: "svg", ...draw() }) }],
  frames,
});

const DIAGRAM: OverlayAction = {
  kind: "diagram",
  title: "How Osmo answers you",
  direction: "right",
  nodes: [
    { id: "voice", label: "You ask out loud", shape: "pill" },
    { id: "osmo", label: "Osmo understands" },
    { id: "quick", label: "Quick answer?", shape: "diamond", accent: "amber" },
    { id: "agent", label: "Background agent works on screen" },
    { id: "answer", label: "Answer in the orb", shape: "pill", accent: "green" },
  ],
  edges: [
    { from: "voice", to: "osmo" },
    { from: "osmo", to: "quick" },
    { from: "quick", to: "answer", label: "yes" },
    { from: "quick", to: "agent", label: "no" },
    { from: "agent", to: "answer" },
  ],
};

const MONTHS = ["Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const chartScene = (chart: "bar" | "line" | "pie"): Scene => ({
  duration: 4200,
  steps: [
    {
      at: 0,
      action: () =>
        chart === "pie"
          ? {
              kind: "chart",
              chart: "pie",
              title: "Where the week went",
              unit: "h",
              series: [{ name: "Hours", points: [{ x: "Meetings", y: 14 }, { x: "Focus", y: 18 }, { x: "Email", y: 6 }, { x: "Breaks", y: 4 }] }],
            }
          : {
              kind: "chart",
              chart,
              title: chart === "bar" ? "Dinners out per month" : "Weekly runs (km)",
              unit: chart === "bar" ? undefined : "km",
              series:
                chart === "bar"
                  ? [{ name: "Dinners", points: MONTHS.map((x, i) => ({ x, y: [3, 5, 4, 6, 8, 7][i]! })) }]
                  : [
                      { name: "You", points: MONTHS.map((x, i) => ({ x, y: [12, 15, 14, 19, 22, 26][i]! })) },
                      { name: "Running club", points: MONTHS.map((x, i) => ({ x, y: [18, 17, 20, 21, 20, 24][i]! })) },
                    ],
            },
    },
  ],
  frames: { building: 600, drawn: 2600 },
});

// The teaching sequence: point at the chat, ring what was asked, arrow it to the reply field, then explain the flow.
const TEACH_RING_AT = 1700;
const TEACH_ARROW_AT = 2900;
const TEACH_DIAGRAM_AT = 4200;

Object.assign(scenes, {
  point: pointScene(),
  buddy: pointScene("buddy"),
  highlight: {
    duration: 5600,
    steps: [
      { at: 0, action: () => ({ kind: "highlight", rect: rectOf(dinnerChat), shape: "box", label: "Your dinner chat" }) },
      { at: 500, action: () => ({ kind: "highlight", rect: rectOf(sendButton), shape: "circle", accent: "amber" }) },
      { at: 1000, action: () => ({ kind: "highlight", rect: rectOf(threadHead.querySelector("b")!), shape: "underline", accent: "green", label: "who's in it" }) },
    ],
    frames: { tracing: 650, drawn: 2400 },
  },
  window: {
    duration: 5200,
    steps: [{ at: 0, action: () => ({ kind: "highlight", rect: rectOf(messagesWindow), shape: "window", label: "Messages" }) }],
    frames: { tracing: 380, framed: 1300 },
  },
  arrow: {
    duration: 5200,
    steps: [{ at: 0, action: () => ({ kind: "arrow", from: pointIn(dinnerItem, 1.02, 0.5), to: caretOf(field), label: "Copy this into the chat" }) }],
    frames: { shaft: 380, drawn: 1300 },
  },
  sketch: {
    duration: 6000,
    steps: [{ at: 0, action: () => ({ kind: "sketch", strokes: sketchStrokes(), accent: "green", label: "This is the one" }) }],
    frames: { drawing: 700, drawn: 2200 },
  },
  rocket: drawingScene(() => ({ code: ROCKET, at: centerOf(sendButton), anchor: [120, 414], height: 0.42 }), { outline: 500, inking: 1300, moving: 3400 }),
  cat: drawingScene(() => ({ code: CAT, at: pointIn(messagesWindow, 0.82, 0), anchor: [124, 214], height: 0.19 })),
  plane: drawingScene(() => ({ code: PAPER_PLANE, at: pointIn(field, 0.12, 0), anchor: [560, 214], height: 0.42, label: "Send your list here" }), { route: 1300, moving: 4700 }),
  wifi: drawingScene(() => ({ code: WIFI_HOUSE, height: 0.56, label: "How Wi-Fi reaches your laptop" }), { inking: 1400, moving: 3400 }),
  ramen: drawingScene(() => ({ code: RAMEN, at: centerOf(messagesWindow), height: 0.58 })),
  weather: drawingScene(() => ({ code: WEATHER, at: pointIn(threadPane, 0.5, 0.36), height: 0.34, label: "Friday: bring an umbrella" })),
  octopus: drawingScene(() => ({ code: OCTOPUS, at: pointIn(threadPane, 0.5, 0.37), height: 0.42 }), { inking: 1300, moving: 3400, later: 4000 }),
  celebration: drawingScene(() => ({ code: CELEBRATION, at: centerOf(messagesWindow), height: 0.5 })),
  magnifier: drawingScene(() => ({ code: MAGNIFIER, at: pointIn(dinnerItem, 0.32, 0.5), anchor: [120, 120], height: 0.3 })),
  diagram: {
    duration: 10_500,
    steps: [{ at: 0, action: () => DIAGRAM }],
    frames: { building: 900, drawn: 3400 },
  },
  "chart-bar": chartScene("bar"),
  "chart-line": chartScene("line"),
  "chart-pie": chartScene("pie"),
  teach: {
    duration: TEACH_DIAGRAM_AT + 9000,
    steps: [
      { at: 0, action: () => ({ kind: "point", ...centerOf(dinnerChat), label: "Alex and Sam are asking where to eat" }) },
      { at: TEACH_RING_AT, action: () => ({ kind: "highlight", rect: rectOf(patioBubble), shape: "circle", label: "They want a patio" }) },
      { at: TEACH_ARROW_AT, action: () => ({ kind: "arrow", from: pointIn(threadPane, 0.74, 0.5), to: pointIn(field, 0.5, 0.5), accent: "green", label: "Reply here" }) },
      { at: TEACH_DIAGRAM_AT, action: () => DIAGRAM },
    ],
    frames: {
      point: POINTED_MS,
      ring: TEACH_RING_AT + 1300,
      arrow: TEACH_ARROW_AT + 1100,
      diagram: TEACH_DIAGRAM_AT + 3000,
    },
  },
} satisfies Record<string, Scene>);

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
const cursorParam = params.get("cursor");
const overlay = createActionOverlay(canvas, {
  theme,
  reducedMotion,
  cursorStyle: cursorParam === "buddy" || cursorParam === "arrow" ? cursorParam : (scene.cursor ?? "arrow"),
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
