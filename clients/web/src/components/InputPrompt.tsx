/** The box for whatever Osmo is waiting for, wherever it is shown. */
import type { InputRequested } from "@osmo/composer";
import { AgentQuestion } from "./AgentPrompts";
import { ApprovalPrompt } from "./ApprovalPrompt";
import { SecretPrompt } from "./SecretPrompt";

export function InputPrompt({ ask, step }: { ask: InputRequested; step?: number | undefined }) {
  switch (ask.kind) {
    case "approval":
      return <ApprovalPrompt ask={ask} step={step} />;
    case "secret":
      return <SecretPrompt ask={ask} />;
    case "question":
    case "handoff":
      return <AgentQuestion ask={ask} />;
  }
}
