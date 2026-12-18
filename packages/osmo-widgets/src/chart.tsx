import { type CSSProperties, type KeyboardEvent, type PointerEvent, useId, useMemo, useRef, useState } from "react";
import type { ChartProps } from "./schema";

/**
 * Line, area, bar and donut charts. chat-sdk has no chart widget, so this stays local to Osmo.
 *
 * The motion is SVG and CSS only (the `.osmo-chart*` rules in the web app's stylesheet), no animation loop: lines
 * draw on (`pathLength="1"` and a dash offset), areas rise in after them, bars grow from the zero line, donut
 * slices sweep round and the dots pop in. Each element's own style is its last frame and the keyframes only say
 * where it starts, so with reduced motion (no animation) the chart is simply there. New data mounts a new SVG
 * (keyed on a hash of the props), which plays it all again.
 *
 * The pointer or the arrow keys move a crosshair over the points (or the slices), and a tip reads out x and each
 * series' value. To assistive tech the chart is one image with a summary, and a hidden table holds the data.
 */

/** Fallbacks for the `--osmo-chart-N` colours the stylesheet sets per theme. */
const PALETTE = ["#a5b4fc", "#6ee7b7", "#fca5a5", "#fcd34d", "#c4b5fd", "#7dd3fc", "#f9a8d4", "#bef264"];
const W = 480;
const H = 200;
const PLOT = { left: 44, right: 12, top: 10, bottom: 24 };
const PIE = 200;
const RADIUS = 72;
const RING = 26;
/** The most x labels under the plot; the rest are thinned out. */
const X_LABELS = 6;
/** Past this many points only the last point of a series gets a dot. */
const DOTS_MAX = 40;
/** How long the bars and slices take, all told, to start one after another. */
const STAGGER_MS = 480;

type Kind = ChartProps["kind"];
type Series = ChartProps["series"][number];

const colour = (i: number) => `var(--osmo-chart-${(i % PALETTE.length) + 1}, ${PALETTE[i % PALETTE.length]})`;

/** The `--delay` of the `i`th of `n` staggered marks, after `start` ms. */
const delay = (i: number, n: number, start = 0): CSSProperties =>
  ({ "--delay": `${Math.round(start + (n > 1 ? (i * STAGGER_MS) / (n - 1) : 0))}ms` }) as CSSProperties;

/** Round ticks (steps of 1, 2 or 5 × 10^n) from at or below `min` to at or above `max`, about `count` steps. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) {
    const pad = min === 0 ? 1 : Math.abs(min) * 0.1;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / power;
  const step = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * power;
  const low = Math.floor(min / step + 1e-9) * step;
  const high = Math.ceil(max / step - 1e-9) * step;
  // Rounded to the step's own precision, so 0.1 + 0.2 reads 0.3.
  const digits = Math.max(0, -Math.floor(Math.log10(step)) + 1);
  const ticks: number[] = [];
  for (let tick = low; tick <= high + step / 2; tick += step) ticks.push(Number(tick.toFixed(digits)));
  return ticks;
}

/** A value with its unit: a currency sign goes before the number, % right after it, any other unit after a space. */
export function formatValue(value: number, unit?: string, compact = true): string {
  const magnitude = Math.abs(value);
  const number =
    compact && magnitude >= 10_000
      ? new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(value)
      : magnitude !== 0 && magnitude < 1
        ? new Intl.NumberFormat("en", { maximumSignificantDigits: 3 }).format(value)
        : new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(value);
  if (!unit) return number;
  if (/^[$€£¥₹₩₽¢]$/.test(unit)) return number.startsWith("-") ? `-${unit}${number.slice(1)}` : `${unit}${number}`;
  return unit === "%" ? `${number}%` : `${number} ${unit}`;
}

/** The change from `first` to `last` in percent; undefined when it means nothing (from zero). */
export function changeOf(first: number, last: number): number | undefined {
  if (first === 0 || !Number.isFinite(first) || !Number.isFinite(last)) return undefined;
  return ((last - first) / Math.abs(first)) * 100;
}

/** The indices of at most `most` of `n` x labels, spread evenly, the first and the last always among them. */
export function thinLabels(n: number, most = X_LABELS): number[] {
  if (n <= most) return Array.from({ length: n }, (_, i) => i);
  return Array.from({ length: most }, (_, k) => Math.round((k * (n - 1)) / (most - 1)));
}

/** A short hash of the props: the key that mounts the drawing again (and so replays it) when the data changes. */
function hashOf(value: unknown): string {
  const text = JSON.stringify(value);
  let hash = 5381;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  return (hash >>> 0).toString(36);
}

interface Slice {
  label: string;
  value: number;
  /** Its share of the whole, in percent. */
  share: number;
  /** Where it starts round the ring, 0 to 100. */
  start: number;
  /** Its point's index in the series. */
  index: number;
}

/** A donut's slices: the points of `series` above zero, in order. */
function slicesOf(series: Series | undefined): Slice[] {
  const kept = (series?.points ?? []).map((p, index) => ({ label: p.x, value: p.y, index })).filter((p) => p.value > 0);
  const total = kept.reduce((sum, p) => sum + p.value, 0);
  let start = 0;
  return kept.map((p) => {
    const share = (p.value / total) * 100;
    const slice = { ...p, share, start };
    start += share;
    return slice;
  });
}

/** What the chart shows, in a sentence: the image's accessible name. */
function summaryOf({ kind, title, unit, series }: ChartProps, slices: Slice[]): string {
  const named = `${kind[0]?.toUpperCase()}${kind.slice(1)} chart${title ? ` "${title}"` : ""}`;
  const value = (y: number) => formatValue(y, unit, false);
  if (kind === "pie") {
    if (slices.length === 0) return `${named}: nothing above zero to show`;
    return `${named}: ${slices.map((s) => `${s.label} ${value(s.value)} (${s.share.toFixed(0)}%)`).join(", ")}`;
  }
  const parts = series.map((s) => {
    const first = s.points[0];
    const last = s.points[s.points.length - 1];
    if (!first || !last) return s.name;
    if (s.points.length === 1) return `${s.name} ${value(first.y)} at ${first.x}`;
    const change = changeOf(first.y, last.y);
    const percent = change === undefined ? "" : ` (${change >= 0 ? "+" : ""}${change.toFixed(1)}%)`;
    return `${s.name} from ${value(first.y)} at ${first.x} to ${value(last.y)} at ${last.x}${percent}, ${s.points.length} points`;
  });
  return `${named}: ${parts.join("; ")}`;
}

export function ChartWidget(props: ChartProps) {
  const { kind, title, unit, series } = props;
  const id = useId();
  const plot = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | undefined>(undefined);
  const key = useMemo(() => hashOf(props), [props]);
  const slices = useMemo(() => (kind === "pie" ? slicesOf(series[0]) : []), [kind, series]);
  const summary = summaryOf(props, slices);

  const longest = series.reduce<Series | undefined>((best, s) => (best === undefined || s.points.length > best.points.length ? s : best), undefined);
  const count = kind === "pie" ? slices.length : (longest?.points.length ?? 0);
  const move = (delta: number) =>
    setActive((current) => (count === 0 ? undefined : Math.min(count - 1, Math.max(0, (current ?? (delta > 0 ? -1 : count)) + delta))));
  const onKey = (event: KeyboardEvent) => {
    const moves: Record<string, () => void> = {
      ArrowRight: () => move(1),
      ArrowDown: () => move(1),
      ArrowLeft: () => move(-1),
      ArrowUp: () => move(-1),
      Home: () => setActive(count > 0 ? 0 : undefined),
      End: () => setActive(count > 0 ? count - 1 : undefined),
      Escape: () => setActive(undefined),
    };
    const moved = moves[event.key];
    if (!moved) return;
    event.preventDefault();
    moved();
  };

  const first = series[0];
  const firstPoint = first?.points[0];
  const lastPoint = first?.points[first.points.length - 1];
  const change = firstPoint && lastPoint && first.points.length > 1 ? changeOf(firstPoint.y, lastPoint.y) : undefined;
  const total = slices.reduce((sum, s) => sum + s.value, 0);
  const slice = active === undefined ? undefined : slices[active];
  const readout = active === undefined ? undefined : kind !== "pie" ? pointReadout(series, active, unit) : slice && `${slice.label}: ${formatValue(slice.value, unit, false)}`;

  return (
    <section className="osmo-chart" data-kind={kind} aria-labelledby={title ? `${id}-title` : undefined}>
      <header className="osmo-chart-head">
        {title && (
          <h3 id={`${id}-title`} className="osmo-chart-title">
            {title}
          </h3>
        )}
        {kind !== "pie" && (
          <span className="osmo-chart-legend">
            {series.map((s, i) => (
              <span key={`${s.name}-${i}`} className="osmo-legend">
                <i style={{ background: colour(i) }} />
                {s.name}
              </span>
            ))}
          </span>
        )}
        {kind === "pie"
          ? slices.length > 0 && <span className="osmo-chart-last">{formatValue(total, unit)}</span>
          : lastPoint && (
              <span className="osmo-chart-last">
                {formatValue(lastPoint.y, unit)}
                {change !== undefined && (
                  <em className={change >= 0 ? "up" : "down"}>
                    {change >= 0 ? "+" : ""}
                    {change.toFixed(1)}%
                  </em>
                )}
              </span>
            )}
      </header>
      {kind === "pie" ? (
        <Donut slices={slices} unit={unit} label={summary} total={total} active={active} setActive={setActive} onKey={onKey} drawKey={key} />
      ) : (
        <div
          ref={plot}
          className="osmo-chart-plot"
          role="img"
          aria-label={summary}
          tabIndex={0}
          onKeyDown={onKey}
          onBlur={() => setActive(undefined)}
          onPointerLeave={() => setActive(undefined)}
          onPointerMove={(event: PointerEvent) => {
            const box = plot.current?.getBoundingClientRect();
            if (!box || box.width === 0 || !longest) return;
            setActive(indexAt(kind, ((event.clientX - box.left) / box.width) * W, longest.points.length));
          }}
        >
          <Cartesian key={key} kind={kind} unit={unit} series={series} longest={longest} active={active} />
          {active !== undefined && longest && <Tip kind={kind} unit={unit} series={series} index={active} longest={longest} />}
        </div>
      )}
      <p className="osmo-sr-only" aria-live="polite">
        {readout ?? ""}
      </p>
      <DataTable kind={kind} title={title} unit={unit} series={series} longest={longest} slices={slices} />
    </section>
  );
}

/** The x and each series' value at `index`, for the live readout of the crosshair. */
function pointReadout(series: Series[], index: number, unit?: string): string {
  const at = series.find((s) => s.points[index])?.points[index]?.x ?? "";
  const values = series.flatMap((s) => {
    const point = s.points[index];
    return point ? [`${s.name} ${formatValue(point.y, unit, false)}`] : [];
  });
  return `${at}: ${values.join(", ")}`;
}

/** The point (or bar) under `x` (in viewBox units) of a chart of `n` points. */
function indexAt(kind: Kind, x: number, n: number): number | undefined {
  if (n === 0) return undefined;
  const at = (x - PLOT.left) / (W - PLOT.left - PLOT.right);
  const index = kind === "bar" ? Math.floor(at * n) : n <= 1 ? 0 : Math.round(at * (n - 1));
  return Math.min(n - 1, Math.max(0, index));
}

interface Scale {
  x: (i: number) => number;
  y: (v: number) => number;
  band: number;
  ticks: number[];
  /** Where zero is (or the nearest edge of the plot to it). */
  zero: number;
}

function scaleOf(kind: Kind, series: Series[], n: number): Scale {
  const values = series.flatMap((s) => s.points.map((p) => p.y));
  let min = Math.min(...values);
  let max = Math.max(...values);
  // Bars and areas stand on zero; a line keeps to its data.
  if (kind !== "line") {
    min = Math.min(0, min);
    max = Math.max(0, max);
  }
  const ticks = niceTicks(min, max);
  const low = ticks[0] ?? 0;
  const high = ticks[ticks.length - 1] ?? 1;
  const span = high - low || 1;
  const width = W - PLOT.left - PLOT.right;
  const band = width / Math.max(1, n);
  const x = kind === "bar" ? (i: number) => PLOT.left + band * (i + 0.5) : (i: number) => PLOT.left + (n <= 1 ? width / 2 : (i / (n - 1)) * width);
  const y = (v: number) => PLOT.top + (1 - (v - low) / span) * (H - PLOT.top - PLOT.bottom);
  return { x, y, band, ticks, zero: y(Math.min(high, Math.max(low, 0))) };
}

function Cartesian({ kind, unit, series, longest, active }: { kind: Kind; unit?: string; series: Series[]; longest?: Series; active?: number }) {
  const n = longest?.points.length ?? 0;
  const { x, y, band, ticks, zero } = scaleOf(kind, series, n);
  // useId's colons do not belong in a url(#...) reference.
  const gradient = `osmo-chart-fill${useId().replace(/:/g, "")}`;
  const right = W - PLOT.right;
  const anchor = (i: number) => (kind === "bar" || n === 1 ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle");

  return (
    <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true" focusable="false" className="osmo-chart-svg">
      {kind === "area" && (
        <defs>
          {series.map((_, si) => (
            <linearGradient key={si} id={`${gradient}-${si}`} x1="0" x2="0" y1="0" y2="1" style={{ color: colour(si) }}>
              <stop offset="0%" stopColor="currentColor" stopOpacity={0.32} />
              <stop offset="100%" stopColor="currentColor" stopOpacity={0.02} />
            </linearGradient>
          ))}
        </defs>
      )}
      <g className="osmo-chart-grid">
        {ticks.map((tick) => (
          <g key={tick}>
            <line x1={PLOT.left} x2={right} y1={y(tick)} y2={y(tick)} className={tick === 0 ? "osmo-chart-zero" : undefined} />
            <text x={PLOT.left - 6} y={y(tick)} dy="0.32em" textAnchor="end">
              {formatValue(tick, unit)}
            </text>
          </g>
        ))}
      </g>
      <g className="osmo-chart-xlabels">
        {thinLabels(n).map((i) => (
          <text key={i} x={x(i)} y={H - 6} textAnchor={anchor(i)}>
            {longest?.points[i]?.x}
          </text>
        ))}
      </g>
      {active !== undefined &&
        (kind === "bar" ? (
          <rect className="osmo-chart-cross" x={PLOT.left + band * active} y={PLOT.top} width={band} height={H - PLOT.top - PLOT.bottom} />
        ) : (
          <line className="osmo-chart-cross" x1={x(active)} x2={x(active)} y1={PLOT.top} y2={H - PLOT.bottom} />
        ))}
      {series.map((s, si) => {
        const style = { color: colour(si) };
        if (kind === "bar") {
          const width = (band * 0.72) / series.length;
          const gap = (band - width * series.length) / 2;
          return (
            <g key={si} style={style} className="osmo-chart-series">
              {s.points.map((p, i) => (
                <rect
                  key={i}
                  className={p.y < 0 ? "osmo-chart-bar is-negative" : "osmo-chart-bar"}
                  data-active={active === i || undefined}
                  x={PLOT.left + band * i + gap + si * width}
                  y={p.y < 0 ? zero : y(p.y)}
                  width={Math.max(1, width - 1)}
                  // A zero is a line on the baseline, not nothing.
                  height={Math.max(1, Math.abs(y(p.y) - zero))}
                  rx={Math.min(2, width / 4)}
                  style={delay(i, s.points.length, si * 60)}
                />
              ))}
            </g>
          );
        }
        const line = s.points.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(" ");
        const last = s.points.length - 1;
        const dots = s.points.length <= DOTS_MAX ? s.points.map((_, i) => i) : [last];
        return (
          <g key={si} style={style} className="osmo-chart-series">
            {kind === "area" && s.points.length > 1 && (
              <path
                className="osmo-chart-area"
                d={`${line} L${x(last).toFixed(1)},${zero.toFixed(1)} L${x(0).toFixed(1)},${zero.toFixed(1)} Z`}
                fill={`url(#${gradient}-${si})`}
                style={delay(0, 1, 420 + si * 80)}
              />
            )}
            {s.points.length > 1 && <path className="osmo-chart-line" d={line} pathLength={1} style={delay(0, 1, si * 80)} />}
            {dots.map((i) => {
              const p = s.points[i];
              if (!p) return null;
              return (
                <circle
                  key={i}
                  className="osmo-chart-dot"
                  data-active={active === i || undefined}
                  cx={x(i)}
                  cy={y(p.y)}
                  r={active === i ? 4 : 2.5}
                  style={delay(i, s.points.length, 520 + si * 80)}
                />
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

/** The crosshair's tip: the x label and each series' value there. It flips to the left past 60% across. */
function Tip({ kind, unit, series, index, longest }: { kind: Kind; unit?: string; series: Series[]; index: number; longest: Series }) {
  const { x } = scaleOf(kind, series, longest.points.length);
  const at = (x(index) / W) * 100;
  return (
    <div className="osmo-chart-tip" style={{ left: `${at}%` }} data-flip={at > 60 || undefined} aria-hidden="true">
      <b>{longest.points[index]?.x}</b>
      {series.map((s, si) => {
        const point = s.points[index];
        if (!point) return null;
        return (
          <span key={si}>
            <i style={{ background: colour(si) }} />
            {s.name}
            <em>{formatValue(point.y, unit, false)}</em>
          </span>
        );
      })}
    </div>
  );
}

function Donut({
  slices,
  unit,
  label,
  total,
  active,
  setActive,
  onKey,
  drawKey,
}: {
  slices: Slice[];
  unit?: string;
  label: string;
  total: number;
  active?: number;
  setActive: (index: number | undefined) => void;
  onKey: (event: KeyboardEvent) => void;
  drawKey: string;
}) {
  const shown = active === undefined ? undefined : slices[active];
  // A hairline between slices, unless one slice is the whole ring.
  const gap = slices.length > 1 ? 0.6 : 0;
  const centre = PIE / 2;
  return (
    <div className="osmo-chart-pie">
      <div className="osmo-chart-plot" role="img" aria-label={label} tabIndex={0} onKeyDown={onKey} onBlur={() => setActive(undefined)} onPointerLeave={() => setActive(undefined)}>
        <svg key={drawKey} viewBox={`0 0 ${PIE} ${PIE}`} aria-hidden="true" focusable="false" className="osmo-chart-svg">
          <circle className="osmo-chart-track" cx={centre} cy={centre} r={RADIUS} strokeWidth={RING} />
          <g transform={`rotate(-90 ${centre} ${centre})`}>
            {slices.map((s, i) => {
              const length = Math.max(0.01, s.share - gap);
              return (
                <circle
                  key={s.index}
                  className="osmo-chart-slice"
                  data-active={active === i || undefined}
                  cx={centre}
                  cy={centre}
                  r={RADIUS}
                  pathLength={100}
                  strokeWidth={active === i ? RING + 6 : RING}
                  onPointerEnter={() => setActive(i)}
                  style={{ color: colour(i), strokeDasharray: `${length} ${100 - length}`, strokeDashoffset: -s.start, ...delay(i, slices.length) }}
                />
              );
            })}
          </g>
          <text className="osmo-chart-center" x={centre} y={centre - 2} textAnchor="middle">
            {shown ? formatValue(shown.value, unit) : slices.length > 0 ? formatValue(total, unit) : "—"}
          </text>
          <text className="osmo-chart-center-label" x={centre} y={centre + 16} textAnchor="middle">
            {shown ? `${shown.label} · ${shown.share.toFixed(0)}%` : slices.length > 0 ? "Total" : "Nothing above zero"}
          </text>
        </svg>
      </div>
      <ul className="osmo-chart-slices" aria-hidden="true">
        {slices.map((s, i) => (
          <li key={s.index} data-active={active === i || undefined} onPointerEnter={() => setActive(i)} onPointerLeave={() => setActive(undefined)}>
            <i style={{ background: colour(i) }} />
            <span>{s.label}</span>
            <em>
              {formatValue(s.value, unit)} · {s.share.toFixed(0)}%
            </em>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The data as a table, for assistive tech (the drawing itself is hidden from it). */
function DataTable({ kind, title, unit, series, longest, slices }: { kind: Kind; title?: string; unit?: string; series: Series[]; longest?: Series; slices: Slice[] }) {
  const value = (y: number) => formatValue(y, unit, false);
  return (
    <table className="osmo-sr-only">
      <caption>{title ?? `${kind} chart`}</caption>
      {kind === "pie" ? (
        <>
          <thead>
            <tr>
              <th scope="col">{series[0]?.name}</th>
              <th scope="col">Value</th>
              <th scope="col">Share</th>
            </tr>
          </thead>
          <tbody>
            {slices.map((s) => (
              <tr key={s.index}>
                <th scope="row">{s.label}</th>
                <td>{value(s.value)}</td>
                <td>{s.share.toFixed(1)}%</td>
              </tr>
            ))}
          </tbody>
        </>
      ) : (
        <>
          <thead>
            <tr>
              <th scope="col">x</th>
              {series.map((s, i) => (
                <th key={i} scope="col">
                  {s.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {longest?.points.map((p, i) => (
              <tr key={i}>
                <th scope="row">{p.x}</th>
                {series.map((s, si) => {
                  const point = s.points[i];
                  return <td key={si}>{point ? value(point.y) : ""}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </>
      )}
    </table>
  );
}
