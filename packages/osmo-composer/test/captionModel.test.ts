import { describe, expect, it } from "vitest";
import { type LiveCaption, answerTail, captionPhase, captionWords } from "../src/captionModel";

const caption = (patch: Partial<LiveCaption> = {}): LiveCaption => ({ key: "u1", question: "What's next?", pending: false, steps: [], answer: "", ...patch });

describe("the live caption's headline", () => {
  it("listens until the transcript lands", () => {
    expect(captionPhase(caption({ question: "", pending: true }), "thinking")).toBe("transcribing");
  });

  it("says working only while a step runs, and thinking before one does", () => {
    expect(captionPhase(caption(), "thinking")).toBe("thinking");
    expect(captionPhase(caption({ steps: [{ key: "s", label: "Searching", status: "active" }] }), "thinking")).toBe("working");
  });

  it("puts a waiting approval first, over speech", () => {
    expect(captionPhase(caption({ steps: [{ key: "s", label: "Send it", status: "waiting" }] }), "speaking")).toBe("waiting");
  });

  it("answers while speaking and is done after", () => {
    expect(captionPhase(caption(), "speaking")).toBe("answering");
    expect(captionPhase(caption(), "listening")).toBe("done");
  });
});

describe("caption text", () => {
  it("splits the question into words on any whitespace", () => {
    expect(captionWords("  find   my\nnotes ")).toEqual(["find", "my", "notes"]);
    expect(captionWords("")).toEqual([]);
  });

  it("keeps a short answer whole and the end of a long one, cut at a word", () => {
    expect(answerTail("Short and sweet.")).toBe("Short and sweet.");
    const tail = answerTail(`${"alpha ".repeat(40)}omega`, 30);
    expect(tail.startsWith("…alpha")).toBe(true);
    expect(tail.endsWith("omega")).toBe(true);
    expect(tail.length).toBeLessThanOrEqual(31);
  });
});
