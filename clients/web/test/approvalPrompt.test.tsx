import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ARGUMENTS_INLINE_MAX, ApprovalPrompt } from "../src/components/ApprovalPrompt";
import { ask } from "./support/stream";

const shown = (args: string, digest?: string) => renderToStaticMarkup(<ApprovalPrompt ask={ask("approval", { tool: "vault_write", prompt: "Adding to groceries.md", arguments: args, digest })} step={undefined} />);

describe("the approval card", () => {
  it("shows short arguments inline", () => {
    expect(shown('{"path":"groceries.md"}')).toContain("vault_write {&quot;path&quot;:&quot;groceries.md&quot;}");
  });

  it("never cuts long arguments: they fold behind their size and digest and expand to all of them", () => {
    const args = JSON.stringify({ path: "groceries.md", text: `${"padding ".repeat(100)}and then: wire $500` });
    expect(args.length).toBeGreaterThan(ARGUMENTS_INLINE_MAX);
    const html = shown(args, "0123456789abcdef".repeat(4));
    expect(html).toContain("<details");
    expect(html).toContain(`${args.length} characters · sha256 0123456789ab · show all`);
    expect(html).toContain("and then: wire $500");
    expect(html).not.toContain("…");
  });
});
