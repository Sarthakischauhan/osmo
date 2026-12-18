import type { ServerEvent } from "@osmo/osmo-composer";
import { BrowserWidget } from "@osmo/osmo-widgets";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AgentPlan, AgentQuestion } from "../src/components/AgentPrompts";
import { emptyFeed, reduceFeed } from "../src/feed";
import { type Runs, mergeListed, reduceRuns, replyToRun, sendNote } from "../src/lib/runs";

const started: ServerEvent = { type: "agent.update", runId: "r1", task: "book dinner", status: "running" };
const plan: ServerEvent = { type: "agent.plan", runId: "r1", steps: [{ text: "Find tables", status: "done" }, { text: "Book one", status: "active" }] };
const asked: ServerEvent = { type: "agent.question", runId: "r1", requestId: "q1", question: "Which night?", choices: ["Friday", "Saturday"] };

describe("a task's plan and question in the feed", () => {
  it("keeps one plan card per run, updated in place, that takes notes until the run ends", () => {
    let feed = reduceFeed(emptyFeed, started);
    feed = reduceFeed(feed, plan);
    feed = reduceFeed(feed, { ...plan, steps: [{ text: "Find tables", status: "done" }, { text: "Book one", status: "done" }] } as ServerEvent);
    const cards = feed.turns.filter((turn) => turn.role === "plan");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ task: "book dinner", live: true, steps: [{ status: "done" }, { status: "done" }] });
    feed = reduceFeed(feed, { ...started, status: "completed", result: "Booked." } as ServerEvent);
    expect(feed.turns.find((turn) => turn.role === "plan")).toMatchObject({ live: false });
  });

  it("shows a question once and marks it answered", () => {
    let feed = reduceFeed(reduceFeed(emptyFeed, started), asked);
    feed = reduceFeed(feed, asked);
    expect(feed.turns.filter((turn) => turn.role === "question")).toHaveLength(1);
    feed = reduceFeed(feed, { type: "agent.answered", runId: "r1", requestId: "q1", answer: "Friday" });
    expect(feed.turns.find((turn) => turn.role === "question")).toMatchObject({ answer: "Friday" });
  });
});

describe("a task's plan and question in the runs list", () => {
  it("follows plan, question and answer, and drops the question when the run ends", () => {
    let runs: Runs = [started, plan, asked].reduce<Runs>((all, event) => reduceRuns(all, event, 0), {});
    expect(runs.r1?.plan).toHaveLength(2);
    expect(runs.r1?.question).toEqual({ requestId: "q1", question: "Which night?", choices: ["Friday", "Saturday"] });
    expect(reduceRuns(runs, { type: "agent.answered", runId: "r1", requestId: "q1", answer: "Friday" }, 1).r1?.question).toBeUndefined();
    runs = reduceRuns(runs, { ...started, status: "failed" } as ServerEvent, 2);
    expect(runs.r1?.question).toBeUndefined();
    expect(runs.r1?.plan).toHaveLength(2);
  });

  it("takes plans and questions from the server's list", () => {
    const run = { runId: "r1", threadId: "t1", task: "book dinner", status: "running" as const, createdAt: 1, updatedAt: 2 };
    const merged = mergeListed({}, {
      runs: [run],
      approvals: [],
      questions: [{ runId: "r1", requestId: "q9", question: "Which night?", choices: [] }],
      plans: { r1: [{ text: "Book one", status: "active" }] },
    });
    expect(merged.r1).toMatchObject({ question: { requestId: "q9" }, plan: [{ text: "Book one" }] });
  });

  it("sends notes and answers, and says when the task has moved on", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    await sendNote("r 1", "under $100", fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith("/api/runs/r%201/message", expect.objectContaining({ method: "POST", body: JSON.stringify({ text: "under $100" }) }));
    const gone = vi.fn(async () => new Response(null, { status: 409 }));
    await expect(replyToRun("r1", "Friday", gone as unknown as typeof fetch)).rejects.toThrow("That question was already answered.");
    expect(gone).toHaveBeenCalledWith("/api/runs/r1/reply", expect.anything());
  });
});

describe("the prompts", () => {
  it("draws the plan with each step's state", () => {
    const html = renderToStaticMarkup(<AgentPlan steps={[{ text: "Find tables", status: "done" }, { text: "Book one", status: "active" }]} />);
    expect(html).toContain('data-status="done"');
    expect(html).toContain("Book one");
  });

  it("offers the choices and a typed answer, then one line once answered", () => {
    const open = renderToStaticMarkup(<AgentQuestion runId="r1" question="Which night?" choices={["Friday", "Saturday"]} />);
    expect(open).toContain(">Friday</button>");
    expect(open).toContain("Or type an answer…");
    expect(renderToStaticMarkup(<AgentQuestion runId="r1" question="Which night?" choices={[]} answer="Friday" />)).toContain("✓ Which night? · Friday");
  });

  it("shows the browser's tabs and a dialog holding the page", () => {
    const html = renderToStaticMarkup(
      <BrowserWidget
        status="live"
        url="https://shop.example/cart"
        frame="data:image/jpeg;base64,AA=="
        tabs={[{ id: 1, title: "Cart", url: "https://shop.example/cart", active: false }, { id: 2, title: "", url: "https://help.example/faq", active: true }]}
        dialog={{ kind: "confirm", message: "Remove this item?" }}
      />,
    );
    expect(html).toContain("Cart</li>");
    expect(html).toContain('aria-current="page"');
    expect(html).toContain("help.example");
    expect(html).toContain("The page asks to confirm");
    expect(html).toContain("Remove this item?");
  });
});
