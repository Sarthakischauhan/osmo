import type { ServerEvent } from "@osmo/osmo-composer";
import { BrowserWidget } from "@osmo/osmo-widgets";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AgentPlan, AgentQuestion } from "../src/components/AgentPrompts";
import { emptyFeed, reduceFeed } from "../src/feed";
import { answerLoginOffer } from "../src/lib/logins";
import { type Runs, mergeListed, reduceRuns, replyToRun, runListSchema, sendNote } from "../src/lib/runs";

const started: ServerEvent = { type: "agent.update", runId: "r1", task: "book dinner", status: "running" };
const plan: ServerEvent = { type: "agent.plan", runId: "r1", steps: [{ text: "Find tables", status: "done" }, { text: "Book one", status: "active" }] };
const asked: ServerEvent = { type: "agent.question", runId: "r1", requestId: "q1", question: "Which night?", choices: ["Friday", "Saturday"], kind: "question" };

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
    expect(runs.r1?.question).toEqual({ requestId: "q1", question: "Which night?", choices: ["Friday", "Saturday"], kind: "question" });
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
      questions: [{ runId: "r1", requestId: "q9", question: "Which night?", choices: [], kind: "question" }],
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

  it("asks for a hand-off in the browser with Done and Skip, and no typed answer", () => {
    const html = renderToStaticMarkup(
      <AgentQuestion runId="r1" question="shop.example: Cloudflare wants to check that a person is using the browser." choices={["Done", "Skip it"]} kind="handoff" />,
    );
    expect(html).toContain("Needs you in the browser");
    expect(html).toContain(">Skip it</button>");
    expect(html).not.toContain("Or type an answer");
    expect(html).toContain("carries on by itself");
  });

  it("names a site's bot check on the browser and says Osmo waits for the user", () => {
    const block = { kind: "challenge" as const, by: "Cloudflare", reason: "Cloudflare wants to check that a person is using the browser", waiting: true };
    const html = renderToStaticMarkup(<BrowserWidget status="live" url="https://shop.example/" frame="data:image/jpeg;base64,AA==" block={block} />);
    expect(html).toContain("The site wants to check you&#x27;re human");
    expect(html).toContain("Take over, get past it, then hand back");
    expect(renderToStaticMarkup(<BrowserWidget status="live" frame="data:image/jpeg;base64,AA==" block={{ ...block, waiting: false }} />)).not.toContain("Take over, get past it");
  });

  it("offers to save the user's own sign-in with the site and user name, never a password", () => {
    const offer = { id: "o1", host: "shop.example", username: "sam@example.com", update: false };
    const html = renderToStaticMarkup(<BrowserWidget status="live" frame="data:image/jpeg;base64,AA==" save_login={offer} onSaveLogin={() => undefined} />);
    expect(html).toContain("Save this login to Osmo?");
    expect(html).toContain("sam@example.com on shop.example");
    expect(html).toContain(">Not now</button>");
    expect(renderToStaticMarkup(<BrowserWidget status="live" frame="data:image/jpeg;base64,AA==" save_login={{ ...offer, update: true }} onSaveLogin={() => undefined} />)).toContain(">Update</button>");
  });

  it("answers the offer on the server", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ result: "saved" }), { status: 200 }));
    await answerLoginOffer("o1", true, fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith("/api/logins/offers/o1", expect.objectContaining({ method: "POST", body: JSON.stringify({ save: true }) }));
  });

  it("carries a hand-off's kind from the event into the feed and the task list", () => {
    const handoff: ServerEvent = { type: "agent.question", runId: "r1", requestId: "q2", question: "Get past the check?", choices: ["Done", "Skip it"], kind: "handoff" };
    const runs = [started, handoff].reduce<Runs>((all, event) => reduceRuns(all, event, 0), {});
    expect(runs.r1?.question?.kind).toBe("handoff");
    const listed = runListSchema.parse({ runs: [], approvals: [], questions: [{ runId: "r1", requestId: "q2", question: "Get past the check?" }] });
    expect(listed.questions[0]?.kind).toBe("question");
  });
});
