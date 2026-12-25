// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ChartWidget, changeOf, formatValue, niceTicks, thinLabels } from "../src/chart";
import type { ChartProps } from "../src/schema";

afterEach(cleanup);

const week = (values: number[]) => values.map((y, i) => ({ x: `d${i + 1}`, y }));
const TSLA: ChartProps = { kind: "line", title: "TSLA this week", unit: "$", series: [{ name: "TSLA", points: week([240, 244, 238, 251]) }] };

const svg = () => document.querySelector(".osmo-chart-svg");
const plot = () => screen.getByRole("img");

describe("ChartWidget", () => {
  it("draws a line that draws itself on, with dots, gridlines, the title and the last value's change", () => {
    render(<ChartWidget {...TSLA} />);
    const line = document.querySelector(".osmo-chart-line");
    expect(line?.getAttribute("pathLength")).toBe("1");
    expect(line?.getAttribute("d")?.match(/[ML]/g)).toHaveLength(4);
    expect(document.querySelectorAll(".osmo-chart-dot")).toHaveLength(4);
    expect(document.querySelectorAll(".osmo-chart-grid line").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByRole("heading", { name: "TSLA this week" })).toBeTruthy();
    expect(document.querySelector(".osmo-chart-last")?.textContent).toBe("$251+4.6%");
    expect(document.querySelector(".osmo-chart-last em")?.className).toBe("up");
    expect(document.querySelector(".osmo-chart")?.getAttribute("data-kind")).toBe("line");
  });

  it("is one image to assistive tech, with a summary and the data in a table", () => {
    render(<ChartWidget {...TSLA} />);
    expect(plot().getAttribute("aria-label")).toBe('Line chart "TSLA this week": TSLA from $240 at d1 to $251 at d4 (+4.6%), 4 points');
    expect(svg()?.getAttribute("aria-hidden")).toBe("true");
    const rows = [...document.querySelectorAll("table.osmo-sr-only tbody tr")].map((row) => row.textContent);
    expect(rows).toEqual(["d1$240", "d2$244", "d3$238", "d4$251"]);
  });

  it("fills an area under each series, on a zero baseline", () => {
    render(<ChartWidget kind="area" series={[{ name: "Solar", points: week([3, 5, 4]) }, { name: "Grid", points: week([1, 2, 6]) }]} />);
    const areas = document.querySelectorAll(".osmo-chart-area");
    expect(areas).toHaveLength(2);
    expect(areas[0]?.getAttribute("fill")).toMatch(/^url\(#osmo-chart-fill[^:]*-0\)$/);
    expect(document.querySelectorAll("linearGradient")).toHaveLength(2);
    expect(document.querySelectorAll(".osmo-chart-line")).toHaveLength(2);
    expect(document.querySelector(".osmo-chart-zero")).not.toBeNull();
    expect(document.querySelectorAll(".osmo-legend")).toHaveLength(2);
  });

  it("grows bars from zero, staggered, and hangs negative ones below it", () => {
    render(<ChartWidget kind="bar" unit="%" series={[{ name: "Margin", points: week([12, -4, 0, 7]) }]} />);
    const bars = [...document.querySelectorAll<SVGRectElement>(".osmo-chart-bar")];
    expect(bars).toHaveLength(4);
    expect(bars.map((bar) => bar.classList.contains("is-negative"))).toEqual([false, true, false, false]);
    const zero = Number(document.querySelector(".osmo-chart-zero")?.getAttribute("y1"));
    // The positive bar ends on zero, the negative one starts there.
    expect(Number(bars[0]?.getAttribute("y")) + Number(bars[0]?.getAttribute("height"))).toBeCloseTo(zero);
    expect(Number(bars[1]?.getAttribute("y"))).toBeCloseTo(zero);
    expect(bars.map((bar) => bar.style.getPropertyValue("--delay"))).toEqual(["0ms", "160ms", "320ms", "480ms"]);
    const ticks = [...document.querySelectorAll(".osmo-chart-grid text")].map((text) => text.textContent);
    expect(ticks).toContain("0%");
    expect(ticks.some((tick) => tick?.startsWith("-"))).toBe(true);
  });

  it("sweeps a donut of the first series' points above zero, with their shares", () => {
    const spend = [
      { x: "Rent", y: 1500 },
      { x: "Food", y: 500 },
      { x: "Refund", y: -50 },
      { x: "Travel", y: 0 },
    ];
    render(<ChartWidget kind="pie" title="May" unit="$" series={[{ name: "Spend", points: spend }]} />);
    const slices = [...document.querySelectorAll<SVGCircleElement>(".osmo-chart-slice")];
    expect(slices).toHaveLength(2);
    expect(slices.map((slice) => slice.getAttribute("pathLength"))).toEqual(["100", "100"]);
    expect(slices[1]?.style.strokeDashoffset).toBe("-75");
    expect(document.querySelector(".osmo-chart-last")?.textContent).toBe("$2,000");
    expect(plot().getAttribute("aria-label")).toBe('Pie chart "May": Rent $1,500 (75%), Food $500 (25%)');
    expect([...document.querySelectorAll(".osmo-chart-slices li")].map((li) => li.textContent)).toEqual(["Rent$1,500 · 75%", "Food$500 · 25%"]);
    fireEvent.keyDown(plot(), { key: "ArrowRight" });
    expect(document.querySelector(".osmo-chart-center-label")?.textContent).toBe("Rent · 75%");
  });

  it("says so when a donut has nothing above zero", () => {
    render(<ChartWidget kind="pie" series={[{ name: "Spend", points: week([0, -1]) }]} />);
    expect(document.querySelectorAll(".osmo-chart-slice")).toHaveLength(0);
    expect(document.querySelector(".osmo-chart-center-label")?.textContent).toBe("Nothing above zero");
    expect(document.querySelector(".osmo-chart-last")).toBeNull();
  });

  it("shows a single point as a dot in the middle, with no change to report", () => {
    render(<ChartWidget kind="line" series={[{ name: "Now", points: [{ x: "today", y: 42 }] }]} />);
    expect(document.querySelector(".osmo-chart-line")).toBeNull();
    const dot = document.querySelector(".osmo-chart-dot");
    expect(Number(dot?.getAttribute("cx"))).toBeCloseTo(44 + (480 - 44 - 12) / 2);
    expect(document.querySelector(".osmo-chart-last")?.textContent).toBe("42");
  });

  it("reports no change from a first value of zero", () => {
    render(<ChartWidget kind="line" series={[{ name: "Signups", points: week([0, 5, 9]) }]} />);
    expect(document.querySelector(".osmo-chart-last")?.textContent).toBe("9");
    expect(document.querySelector(".osmo-chart-last em")).toBeNull();
    expect(plot().getAttribute("aria-label")).not.toContain("%");
  });

  it("thins the x labels and the dots of a long series", () => {
    render(<ChartWidget kind="line" series={[{ name: "CPU", points: week(Array.from({ length: 200 }, (_, i) => Math.sin(i / 10))) }]} />);
    const labels = [...document.querySelectorAll(".osmo-chart-xlabels text")].map((text) => text.textContent);
    expect(labels).toHaveLength(6);
    expect(labels[0]).toBe("d1");
    expect(labels[5]).toBe("d200");
    expect(document.querySelectorAll(".osmo-chart-dot")).toHaveLength(1);
  });

  it("moves a crosshair over the points with the keys and reads out every series there", () => {
    render(<ChartWidget kind="line" unit="ms" series={[{ name: "p50", points: week([10, 12, 11]) }, { name: "p99", points: week([40, 55, 48]) }]} />);
    expect(plot().getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(plot(), { key: "ArrowRight" });
    expect(document.querySelector(".osmo-chart-cross")).not.toBeNull();
    expect(document.querySelector(".osmo-chart-tip")?.textContent).toBe("d1p5010 msp9940 ms");
    fireEvent.keyDown(plot(), { key: "End" });
    expect(document.querySelector(".osmo-chart-tip b")?.textContent).toBe("d3");
    expect(document.querySelector("[aria-live]")?.textContent).toBe("d3: p50 11 ms, p99 48 ms");
    fireEvent.keyDown(plot(), { key: "ArrowRight" });
    expect(document.querySelector(".osmo-chart-tip b")?.textContent).toBe("d3");
    fireEvent.keyDown(plot(), { key: "Escape" });
    expect(document.querySelector(".osmo-chart-tip")).toBeNull();
  });

  it("plays the drawing again when the data changes, and not when it does not", () => {
    const { rerender } = render(<ChartWidget {...TSLA} />);
    const first = svg();
    rerender(<ChartWidget {...TSLA} series={[{ name: "TSLA", points: week([240, 244, 238, 251]) }]} />);
    expect(svg()).toBe(first);
    rerender(<ChartWidget {...TSLA} series={[{ name: "TSLA", points: week([240, 244, 238, 260]) }]} />);
    expect(svg()).not.toBe(first);
  });
});

describe("chart helpers", () => {
  it("picks round ticks that cover the data", () => {
    expect(niceTicks(0, 100)).toEqual([0, 50, 100]);
    expect(niceTicks(238, 251)).toEqual([235, 240, 245, 250, 255]);
    expect(niceTicks(-4, 12)).toEqual([-5, 0, 5, 10, 15]);
    expect(niceTicks(0.1, 0.3)).toEqual([0.1, 0.15, 0.2, 0.25, 0.3]);
    expect(niceTicks(7, 7)).toEqual([6, 6.5, 7, 7.5, 8]);
    expect(niceTicks(0, 0)).toEqual([-1, -0.5, 0, 0.5, 1]);
  });

  it("formats values compactly, with the unit where it belongs", () => {
    expect(formatValue(1234)).toBe("1,234");
    expect(formatValue(1_250_000, "$")).toBe("$1.3M");
    expect(formatValue(-42.5, "$")).toBe("-$42.5");
    expect(formatValue(12.346, "%")).toBe("12.35%");
    expect(formatValue(0.004567, "kWh")).toBe("0.00457 kWh");
    expect(formatValue(25_000, "kWh", false)).toBe("25,000 kWh");
  });

  it("knows no change from zero, and measures a change from a negative value by its size", () => {
    expect(changeOf(0, 5)).toBeUndefined();
    expect(changeOf(200, 250)).toBe(25);
    expect(changeOf(-10, -5)).toBe(50);
  });

  it("keeps the first and last x label when it thins them", () => {
    expect(thinLabels(4)).toEqual([0, 1, 2, 3]);
    expect(thinLabels(11)).toEqual([0, 2, 4, 6, 8, 10]);
  });
});
