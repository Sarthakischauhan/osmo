/** Answers what Osmo is waiting for (`POST /api/inputs/{id}`): the one way every wait ends, whichever screen it is answered on. */
import type { InputOutcome, InputRequested } from "@osmo/composer";
import { z } from "zod";

export type InputReply = { approved: boolean } | { answer: string } | { secret: string; remember: boolean } | { declined: true };

export type AnswerInput = (requestId: string, reply: InputReply) => Promise<void>;

export async function answerInput(requestId: string, reply: InputReply, fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher(`/api/inputs/${encodeURIComponent(requestId)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(reply),
  });
  if (response.ok) return;
  if (response.status === 404) throw new Error("That was already answered.");
  const detail = z.object({ detail: z.string() }).safeParse(await response.json().catch(() => undefined));
  throw new Error(detail.success ? detail.data.detail : `Could not send it (${response.status}).`);
}

export const NEEDS: Record<InputRequested["kind"], string> = {
  approval: "Needs approval",
  question: "Needs your answer",
  handoff: "Needs you in the browser",
  secret: "Needs a secret from you",
};

export function outcomeLine(ask: InputRequested, outcome: InputOutcome, answer: string | undefined): string {
  switch (outcome) {
    case "approved":
      return `✓ Approved: ${ask.prompt}`;
    case "denied":
      return `✕ Denied: ${ask.prompt}`;
    case "answered":
      return `✓ ${ask.prompt} · ${answer ?? "Answered"}`;
    case "provided":
      return `✓ You gave ${secretName(ask)}`;
    case "declined":
      return `✕ You chose not to give ${secretName(ask)}`;
    case "expired":
      return `No answer in time: ${ask.prompt}`;
    case "cancelled":
      return `No longer needed: ${ask.prompt}`;
  }
}

export function secretName(ask: InputRequested): string {
  return ask.prompt.replace(/\.$/, "");
}
