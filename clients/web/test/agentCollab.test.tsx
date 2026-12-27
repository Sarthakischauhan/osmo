import type { AgentSteer, StreamEvent } from "@osmo/composer";
import { BrowserWidget } from "@osmo/widgets";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AgentPlan } from "../src/components/AgentPrompts";
import { InputPrompt } from "../src/components/InputPrompt";
import { FeedTurn, steerState } from "../src/feed/FeedTurn";
import { reduceFeed } from "../src/feed/feed";
import { answerInput, outcomeLine } from "../src/lib/inputs";
import { answerLoginOffer } from "../src/lib/logins";
import { reduceRuns } from "../src/lib/runs";
import { ask, feedOf, item, runsOf, turnsOf } from "./support/stream";

const started: Extract<StreamEvent, { type: "agent.update" }> = { type: "agent.update", runId: "r1", task: "book dinner", status: "running" };
const plan: Extract<StreamEvent, { type: "agent.plan" }> = { type: "agent.plan", runId: "r1", steps: [{ text: "Find tables", status: "done" }, { text: "Book one", status: "active" }] };
const question = ask("question", { requestId: "q1", prompt: "Which night?", choices: ["Friday", "Saturday"] });

describe("a task's plan and question in the feed", () => {
  it("keeps one plan card per run, updated in place", () => {
    const feed = feedOf([started, plan, { ...plan, steps: [{ text: "Find tables", status: "done" }, { text: "Book one", status: "done" }] }]);
    const cards = feed.turns.filter((turn) => turn.role === "plan");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ task: "book dinner", live: true, steps: [{ status: "done" }, { status: "done" }] });
    expect(reduceFeed(feed, { ...started, status: "completed", result: "Booked." }).turns.find((turn) => turn.role === "plan")).toMatchObject({ live: false });
  });
});

describe("a task's plan and question in the runs list", () => {
  it("follows plan, question and answer, and drops the question when the run ends", () => {
    const runs = runsOf([started, plan, question]);
    expect(runs.r1?.plan).toHaveLength(2);
    expect(runs.r1?.waits).toEqual([question]);
    const failed = reduceRuns(runs, item({ ...started, status: "failed" }));
    expect(failed.r1?.waits).toEqual([]);
    expect(failed.r1?.plan).toHaveLength(2);
  });
});

describe("answering", () => {
  it("sends one kind of answer to the one place, and says what went wrong", async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }));
    await answerInput("in 1", { answer: "Friday" }, fetcher as unknown as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith("/api/inputs/in%201", expect.objectContaining({ method: "POST", body: JSON.stringify({ answer: "Friday" }) }));
    const gone = async () => new Response(null, { status: 404 });
    await expect(answerInput("in-1", { approved: true }, gone as unknown as typeof fetch)).rejects.toThrow("That was already answered.");
    const refused = async () => Response.json({ detail: "That does not look like a token" }, { status: 400 });
    await expect(answerInput("in-1", { secret: "x", remember: false }, refused as unknown as typeof fetch)).rejects.toThrow("That does not look like a token");
  });

  it("leaves one line that never holds a secret", () => {
    expect(outcomeLine(ask("secret", { prompt: "a GitHub access token." }), "provided", undefined)).toBe("✓ You gave a GitHub access token");
    expect(outcomeLine(question, "answered", "Friday")).toBe("✓ Which night? · Friday");
    expect(outcomeLine(question, "expired", undefined)).toBe("No answer in time: Which night?");
  });
});

describe("notes in the chat", () => {
  const steer = { type: "agent.steer" as const, steerId: "s1", runId: "r1", text: "with a pool", via: "typed" as const, delivery: "steer" as const, state: "queued" as const };
  const shown = (event: AgentSteer) => turnsOf([event]).map((turn) => renderToStaticMarkup(<FeedTurn turn={turn} step={undefined} />)).join("");

  it("look like something the user said, with where it stands under it", () => {
    expect(shown(steer)).toContain("with a pool");
    expect(shown(steer)).toContain("Sending to the task…");
    expect(shown({ ...steer, state: "delivered" })).toContain("The task has it");
    expect(shown({ ...steer, delivery: "queue" })).toContain("Up next, after the current task");
    expect(steerState({ ...steer, state: "dropped" })).toContain("Not done");
  });

  it("said out loud leave one line, since the words are already above", () => {
    expect(shown({ ...steer, via: "voice" })).toContain("↳ Passed on: with a pool");
  });
});

describe("the prompts", () => {
  it("draws the plan with each step's state", () => {
    const html = renderToStaticMarkup(<AgentPlan steps={[{ text: "Find tables", status: "done" }, { text: "Book one", status: "active" }]} />);
    expect(html).toContain('data-status="done"');
    expect(html).toContain("Book one");
  });

  it("offers the choices and a typed answer, then one line once answered", () => {
    const open = renderToStaticMarkup(<InputPrompt ask={question} />);
    expect(open).toContain(">Friday</button>");
    expect(open).toContain("Or type an answer…");
    const [turn] = turnsOf([question, { type: "input.resolved", requestId: "q1", runId: "r1", kind: "question", outcome: "answered", answer: "Friday" }]);
    expect(turn && renderToStaticMarkup(<FeedTurn turn={turn} step={undefined} />)).toContain("✓ Which night? · Friday");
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
      <InputPrompt ask={ask("handoff", { prompt: "shop.example: Cloudflare wants to check that a person is using the browser.", choices: ["Done", "Skip it"] })} />,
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

  it("asks for a secret in a box that hides it, says where it goes, and offers to remember only a GitHub token", () => {
    const token = renderToStaticMarkup(<InputPrompt ask={ask("secret", { prompt: "a GitHub access token.", reason: "To open the pull request.", destination: "GitHub" })} />);
    expect(token).toContain('type="password"');
    expect(token).toContain("Osmo needs a GitHub access token");
    expect(token).toContain("To open the pull request.");
    expect(token).toContain("Used only for GitHub");
    expect(token).toContain("Remember it");
    const code = renderToStaticMarkup(<InputPrompt ask={ask("secret", { prompt: "the code Acme texted you.", destination: "acme.com" })} />);
    expect(code).toContain("Used only for acme.com");
    expect(code).not.toContain("Remember it");
  });
});
