import { z } from "zod";

/**
 * Prop schemas for the five widget types. Symphony validates every
 * render_widget call against these before anything reaches the canvas,
 * and the registry re-checks them on the client.
 */

export const widgetActionSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(80),
});

/** A card image: an http(s) link, or a picture inlined as a data: URL (same rule as Symphony). */
export const cardImageSchema = z.union([
  z.string().url().regex(/^https?:\/\//),
  z.string().regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/),
]);

export const cardPropsSchema = z
  .object({
    title: z.string().min(1).max(120),
    body: z.string().max(4000),
    image: cardImageSchema.optional(),
    art: z.enum(["sun", "moon", "cloud", "rain", "snow", "storm", "wind", "stars"]).optional(),
    actions: z.array(widgetActionSchema).max(4).optional(),
  })
  .strict();

export const optionsPropsSchema = z
  .object({
    prompt: z.string().min(1).max(200),
    choices: z
      .array(
        z
          .object({
            id: z.string().min(1).max(64),
            label: z.string().min(1).max(120),
            detail: z.string().max(60).optional(),
          })
          .strict(),
      )
      .min(1)
      .max(8),
  })
  .strict();

/**
 * A chart: `line`, `bar` and `area` draw every series against the x labels of the longest one; `pie` is a donut
 * with one slice per point of the first series (its y the slice's size; zero and below are left out).
 * `title` heads it and `unit` goes with every value ("$" and other currency signs before it, the rest after).
 */
export const chartPropsSchema = z
  .object({
    kind: z.enum(["line", "bar", "area", "pie"]),
    title: z.string().min(1).max(80).optional(),
    unit: z.string().min(1).max(12).optional(),
    series: z
      .array(
        z
          .object({
            name: z.string().min(1).max(60),
            points: z
              .array(z.object({ x: z.string().max(40), y: z.number().finite() }).strict())
              .min(1)
              .max(400),
          })
          .strict(),
      )
      .min(1)
      .max(5),
  })
  .strict();

export const htmlPropsSchema = z
  .object({
    html: z.string().min(1).max(100_000),
    title: z.string().min(1).max(80).optional(),
    /** The ids the frame may send through `osmo.action` / `data-osmo-action`; anything else is dropped. */
    actions: z.array(widgetActionSchema).max(8).optional(),
  })
  .strict();

const fraction = z.number().min(0).max(1);

/**
 * What the agent just did in its browser, for the widget to draw over the page: where (`x`, `y`, or the `box` of
 * the element typed into, as fractions of the page's viewport), what it was (`label`) and what was typed (`text`;
 * never into a secret field, which the agent cannot type into). `seq` counts the actions of the browser, so the
 * same action shown twice is drawn once and a new one replays its click ripple.
 */
export const browserAgentSchema = z
  .object({
    kind: z.enum(["click", "type", "scroll", "key", "open", "hover"]),
    seq: z.number().int().min(0),
    x: fraction.optional(),
    y: fraction.optional(),
    box: z.object({ x: fraction, y: fraction, w: fraction, h: fraction }).strict().optional(),
    label: z.string().max(120).optional(),
    text: z.string().max(200).optional(),
  })
  .strict();

/**
 * The agent browser: the newest screencast frame (a data: URL, as card images) and the page it shows, the user's
 * site rule for that page (OSMO_BROWSER_RULES), who drives it (`user` after Take over) and the agent's last action.
 */
export const browserPropsSchema = z
  .object({
    status: z.enum(["live", "ended"]),
    url: z.string().optional(),
    frame: z.string().regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/).optional(),
    rule: z.enum(["allow", "ask", "deny"]).optional(),
    control: z.enum(["agent", "user"]).optional(),
    agent: browserAgentSchema.optional(),
    // More than one tab: the strip above the page (the server sends null when it is back to one).
    tabs: z
      .array(z.object({ id: z.number().int().min(1), title: z.string().max(80), url: z.string(), active: z.boolean() }).strict())
      .nullish(),
    // A confirm or prompt the page waits on (null once it is answered).
    dialog: z.object({ kind: z.enum(["confirm", "prompt"]), message: z.string().max(300) }).strict().nullish(),
    // A site's bot check, CAPTCHA or block page in the agent's way (null once it is gone); `waiting` while the agent
    // waits for the user to get past it.
    block: z
      .object({ kind: z.enum(["challenge", "captcha", "blocked"]), by: z.string().max(60), reason: z.string().max(200), waiting: z.boolean() })
      .strict()
      .nullish(),
    // An offer to save the login the user just signed in with themselves (site and user name only; null once answered).
    save_login: z
      .object({ id: z.string().max(40), host: z.string().max(253), username: z.string().max(200), update: z.boolean() })
      .strict()
      .nullish(),
  })
  .strict();

/** A day of the local calendar (calendar_events with show=true): time, title and state per row, and the next automation. */
export const agendaPropsSchema = z
  .object({
    title: z.string().min(1).max(80),
    subtitle: z.string().max(80).optional(),
    items: z
      .array(
        z
          .object({
            time: z.string().min(1).max(20),
            title: z.string().min(1).max(200),
            state: z.enum(["past", "now", "upcoming"]).default("upcoming"),
            tag: z.string().max(24).optional(),
          })
          .strict(),
      )
      .max(40),
    footer: z.object({ label: z.string().min(1).max(40), value: z.string().min(1).max(120), detail: z.string().max(60).optional() }).strict().optional(),
  })
  .strict();

export const widgetSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("card"), props: cardPropsSchema }),
  z.object({ type: z.literal("options"), props: optionsPropsSchema }),
  z.object({ type: z.literal("chart"), props: chartPropsSchema }),
  z.object({ type: z.literal("html"), props: htmlPropsSchema }),
  z.object({ type: z.literal("browser"), props: browserPropsSchema }),
  z.object({ type: z.literal("agenda"), props: agendaPropsSchema }),
]);

export type Widget = z.infer<typeof widgetSchema>;
export type WidgetType = Widget["type"];
export type CardProps = z.infer<typeof cardPropsSchema>;
export type OptionsProps = z.infer<typeof optionsPropsSchema>;
export type ChartProps = z.infer<typeof chartPropsSchema>;
export type HtmlProps = z.infer<typeof htmlPropsSchema>;
export type BrowserProps = z.infer<typeof browserPropsSchema>;
export type BrowserAgentAction = z.infer<typeof browserAgentSchema>;
export type BrowserTab = NonNullable<BrowserProps["tabs"]>[number];
export type AgendaProps = z.infer<typeof agendaPropsSchema>;
export type WidgetAction = z.infer<typeof widgetActionSchema>;

export const WIDGET_TYPES: readonly WidgetType[] = ["card", "options", "chart", "html", "browser", "agenda"];

/** One-line description of a validated widget, returned to the model as `shown`. */
export function describeWidget(widget: Widget): string {
  switch (widget.type) {
    case "card":
      return `card "${widget.props.title}"${widget.props.actions ? ` with ${widget.props.actions.length} buttons` : ""}`;
    case "options":
      return `options "${widget.props.prompt}", ${widget.props.choices.length} choices: ${widget.props.choices
        .map((c, i) => `${i + 1}. ${c.label}`)
        .join("; ")}`;
    case "chart": {
      const { kind, title, series } = widget.props;
      const first = series[0];
      const named = title ? `${kind} chart "${title}"` : `${kind} chart`;
      if (kind === "pie") return `${named}, ${first?.name ?? ""}, ${first?.points.length ?? 0} slices`;
      return `${named}, ${series.map((s) => s.name).join(", ")}${first ? `, ${first.points.length} points` : ""}`;
    }
    case "browser":
      return "agent browser";
    case "agenda":
      return `agenda "${widget.props.title}" with ${widget.props.items.length} items`;
    case "html": {
      const named = widget.props.title ? `interactive html widget "${widget.props.title}"` : "interactive html widget";
      return widget.props.actions?.length ? `${named} with ${widget.props.actions.length} actions` : named;
    }
  }
}

/** True when a widget is waiting on the user to choose: any options list, or a card or html widget with actions. */
export function isActionableWidget(type: string, props: unknown): boolean {
  const parsed = widgetSchema.safeParse({ type, props });
  if (!parsed.success) return false;
  if (parsed.data.type === "options") return true;
  if (parsed.data.type === "card" || parsed.data.type === "html") return (parsed.data.props.actions?.length ?? 0) > 0;
  return false;
}
