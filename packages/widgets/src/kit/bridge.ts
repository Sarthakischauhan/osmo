import { z } from "zod";

export type KitTheme = "light" | "dark";

export function bridgeScript(theme: KitTheme): string {
  return `(() => {
  document.documentElement.dataset.theme = "${theme}";
  const send = (id, value) => parent.postMessage({ osmo: "action", id: String(id), value: value === undefined ? undefined : String(value) }, "*");
  window.osmo = Object.freeze({ action: send });
  addEventListener("message", (event) => {
    if (event.source !== parent || !event.data || event.data.osmo !== "theme") return;
    document.documentElement.dataset.theme = event.data.theme === "light" ? "light" : "dark";
  });
  addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest("[data-osmo-action]") : null;
    if (!target || target instanceof HTMLFormElement) return;
    send(target.getAttribute("data-osmo-action"), target.getAttribute("data-osmo-value") ?? undefined);
  });
  addEventListener("submit", (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !form.hasAttribute("data-osmo-action")) return;
    event.preventDefault();
    send(form.getAttribute("data-osmo-action"), JSON.stringify(Object.fromEntries(new FormData(form))));
  });
})();`;
}

const VALUE_MAX = 2000;

export const bridgeMessageSchema = z
  .object({
    osmo: z.literal("action"),
    id: z.string().min(1).max(64),
    value: z.string().max(VALUE_MAX).optional(),
  })
  .strict();
