import { readFileSync } from "node:fs";
import type { AgentRunStatus, ServerEvent } from "@osmo/osmo-composer";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApprovalPrompt } from "../src/components/ApprovalPrompt";
import { activeBar, activeMark, computeScrollMetrics, SCROLL_BARS } from "../src/components/ScrollDirectionBar";
import { FloatingOrb } from "../src/FloatingOrb";
import { agentActivity } from "../src/compact";
import { emptyFeed, reduceFeed } from "../src/feed";
import { type Runs, reduceRuns, mergeListed } from "../src/lib/runs";

const update = (runId: string, status: AgentRunStatus, phase?: string, result?: string): ServerEvent => ({ type: "agent.update", runId, task: `task ${runId}`, status, phase, result });
const events: ServerEvent[] = [
  { type: "transcript.delta", role: "user", text: "Find trail shoes", itemId: "u1", final: true },
  { type: "transcript.delta", role: "assistant", text: "Looking at three shops now", itemId: "a1", final: true },
  { type: "state", state: "working", detail: "Searching the web" },
  { type: "widget.render", widget: { id: "w1", type: "browser", props: { url: "http://shop" } } },
  update("r1", "running", "Reading the shop"),
  update("r2", "waiting_approval", "Clicking Buy"),
  { type: "approval.request", approvalId: "p2", runId: "r2", tool: "browser_click", summary: "Clicking Buy", arguments: "{}" },
  update("r3", "failed", undefined, "The shop did not load"),
];
const turns = events.reduce(reduceFeed, emptyFeed).turns;
const runs = events.reduce<Runs>((all, event, i) => reduceRuns(all, event, i), {});
const activity = agentActivity(runs, turns, undefined, 10);
const decide = async () => undefined;

describe("scroll direction bar metrics", () => {
  it("lights the question being read: the last one above the reading line, or the last once at the bottom", () => {
    const tops = [0, 400, 900, 1500];
    // A 600px view over 2000px of conversation: the reading line is 210px down the view.
    expect(activeMark(tops, 0, 600, 2000)).toBe(0);
    expect(activeMark(tops, 250, 600, 2000)).toBe(1);
    expect(activeMark(tops, 800, 600, 2000)).toBe(2);
    expect(activeMark(tops, 1400, 600, 2000)).toBe(3);
    expect(activeMark([], 0, 600, 2000)).toBe(-1);
  });

  it("lights the bar at the scroll position, top to bottom", () => {
    expect(activeBar(0)).toBe(0);
    expect(activeBar(0.5)).toBe((SCROLL_BARS - 1) / 2);
    expect(activeBar(1)).toBe(SCROLL_BARS - 1);
    expect(activeBar(2)).toBe(SCROLL_BARS - 1);
  });

  it("reports direction availability and centered ratio for scrollable containers", () => {
    expect(computeScrollMetrics(0, 200, 200).scrollable).toBe(false);
    expect(computeScrollMetrics(0, 600, 200)).toEqual({ scrollable: true, canUp: false, canDown: true, ratio: 0 });
    expect(computeScrollMetrics(200, 600, 200)).toEqual({ scrollable: true, canUp: true, canDown: true, ratio: 0.5 });
    expect(computeScrollMetrics(400, 600, 200)).toEqual({ scrollable: true, canUp: true, canDown: false, ratio: 1 });
  });
});

describe("the approval prompt's title", () => {
  const turn = turns.find((item) => item.role === "approval");
  const title = (step: number | undefined) => (turn?.role === "approval" ? renderToStaticMarkup(<ApprovalPrompt turn={turn} step={step} onDecide={() => undefined} />) : "");

  it("names the step when the run's steps are known", () => {
    expect(title(2)).toContain("Approve step 2?");
  });

  it("names the action when the steps are not known, instead of a step 0", () => {
    for (const step of [undefined, 0]) {
      expect(title(step)).toContain("Approve clicking buy?");
      expect(title(step)).not.toContain("step 0");
    }
  });
});

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");

describe("the floating orb", () => {
  const orb = (props: { answer?: string; status?: string; activity?: typeof activity; placement?: { side: "below" | "above"; orbLeft: number; placed: number } } = {}) =>
    renderToStaticMarkup(
      <FloatingOrb mode="idle" outputLevel={() => 0} runs={runs} activity={props.activity ?? agentActivity({}, [], undefined, 0)} answer={props.answer} status={props.status} theme="dark" onDecide={decide} onTalk={() => undefined} onExpand={() => undefined} placement={props.placement ?? { side: "below", orbLeft: 0, placed: 0 }} onBoxHeight={() => undefined} />,
    );

  it("wears its mood and says it in the tooltip", () => {
    const html = renderToStaticMarkup(
      <FloatingOrb mode="listening" mood="working" outputLevel={() => 0} runs={runs} activity={{ ...agentActivity({}, [], undefined, 0), running: 2 }} theme="dark" onDecide={decide} onTalk={() => undefined} onExpand={() => undefined} placement={{ side: "below", orbLeft: 0, placed: 0 }} onBoxHeight={() => undefined} />,
    );
    expect(html).toContain('data-mood="working"');
    expect(html).toContain('title="Working on 2 tasks in the background"');
    expect(html).toContain('aria-label="Talk to Osmo. Working on 2 tasks in the background"');
  });

  it("is the orb alone at rest: no header, Expand, End, transcript or log", () => {
    const html = orb();
    expect(html).toContain("osmo-floating-orb");
    for (const text of ["Expand", "End", "<header", "osmo-floating-box", "Find trail shoes"]) expect(html).not.toContain(text);
  });

  it("shows what Osmo says in one bar, and nothing else", () => {
    const html = orb({ answer: "Opening Notes now." });
    expect(html).toContain('class="osmo-answer-bar"');
    expect(html).toContain("Opening Notes now.");
    for (const text of ["Find trail shoes", "Searching the web", "task r1", "Thinking"]) expect(html).not.toContain(text);
    expect(orb({ answer: "  " })).not.toContain("osmo-floating-box");
  });

  it("gives the bar to a run waiting for approval, yellow and labelled Needs you, so it never waits unseen", () => {
    const html = orb({ answer: "Working on it", status: "Searching the web", activity });
    expect(html).toContain('data-variant="approval"');
    expect(html).toContain("Needs you");
    expect(html).toContain("Approve");
    expect(html).toContain("Deny");
    for (const text of ["osmo-answer-bar", "Searching the web"]) expect(html).not.toContain(text);
    // One radius for the bar, its label and its buttons: never the pill the answer gets.
    expect(html).toContain('data-shape="block"');
    expect(css).toMatch(/\.osmo-floating-box\[data-variant="approval"\] \{[^}]*--radius-button: var\(--radius, 3px\);[^}]*border-color: #f5a524;[^}]*background: var\(--background\);/);
  });

  it("shows the tool being called in place of the answer while it runs", () => {
    const html = orb({ answer: "Let me look", status: "Searching the web" });
    expect(html).toContain('data-variant="status"');
    expect(html).toContain("Searching the web");
    expect(html).not.toContain("Let me look");
    expect(orb({ answer: "Found three", status: " " })).toContain('data-variant="answer"');
  });

  it("starts as a pill, which squares off to the app's corners once it wraps", () => {
    expect(orb({ answer: "Hi" })).toContain('data-shape="pill"');
    expect(css).toMatch(/\.osmo-floating-box\[data-variant\]\[data-shape="pill"\] \{ border-radius: 999px; \}/);
    expect(css).toMatch(/\.osmo-floating-box\[data-variant\] \{[^}]*border-radius: var\(--radius, 3px\);/);
  });

  it("tells the layout which side the bar is on and where the orb sits in the window", () => {
    const above = orb({ answer: "Hi", placement: { side: "above", orbLeft: 124, placed: 200 } });
    expect(above).toContain('data-side="above"');
    expect(above).toContain("--orb-left:124px");
    expect(orb({ placement: { side: "below", orbLeft: 0, placed: 0 } })).toContain('data-side="below"');
  });
});
