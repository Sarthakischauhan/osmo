/**
 * Exact frames of the action overlay (packages/action-overlay) over its fake desktop demo, plus a contact sheet.
 *
 *   cd packages/action-overlay && ./node_modules/.bin/vite build --config vite.demo.config.ts
 *   ./node_modules/.bin/vite preview --config vite.demo.config.ts --port 4174 --strictPort &
 *   node --experimental-strip-types apps/web/e2e/action-overlay-shots.ts <outDir>
 *
 * Each frame loads the demo with ?scene=…&at=…, which plays the scene's actions on a manual clock and draws the frame
 * at exactly that time, so the pictures are the same on every run.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright-core";

const BASE = (process.env.OVERLAY_URL ?? "http://127.0.0.1:4174").replace(/\/$/, "");
const OUT = process.argv[2] ?? "action-overlay-shots";
const CHROME = process.env.CHROME_PATH ?? "/usr/bin/google-chrome";

interface SceneInfo {
  duration: number;
  frames: Record<string, number>;
}
interface Shot {
  scene: string;
  frame: string;
  theme: "dark" | "light";
  reduced: boolean;
}

/** Every frame of every scene in dark (the agent's actions and its annotations); a few again in light and with
 * reduced motion. */
function plan(scenes: Record<string, SceneInfo>): Shot[] {
  const shots: Shot[] = [];
  for (const [scene, info] of Object.entries(scenes)) {
    for (const frame of Object.keys(info.frames)) shots.push({ scene, frame, theme: "dark", reduced: false });
  }
  const extra: [string, string, "dark" | "light", boolean][] = [
    ["click", "label", "light", false],
    ["type", "done", "light", false],
    ["sequence", "typing", "light", false],
    ["sequence", "send", "light", false],
    ["click", "label", "dark", true],
    ["type", "done", "dark", true],
    // Annotations: the light theme's ink and panels, and reduced motion's straight flight and fade-in strokes.
    ["point", "bubble", "light", false],
    ["highlight", "drawn", "light", false],
    ["window", "framed", "light", false],
    ["rocket", "moving", "light", false],
    ["wifi", "moving", "light", false],
    ["weather", "moving", "dark", true],
    ["diagram", "drawn", "light", false],
    ["chart-bar", "drawn", "light", false],
    ["teach", "arrow", "light", false],
    ["point", "bubble", "dark", true],
    ["arrow", "drawn", "dark", true],
    ["chart-line", "drawn", "dark", true],
  ];
  for (const [scene, frame, theme, reduced] of extra) {
    if (scenes[scene]?.frames[frame] !== undefined) shots.push({ scene, frame, theme, reduced });
  }
  return shots;
}

const fileName = (index: number, shot: Shot) =>
  `${String(index + 1).padStart(2, "0")}-${shot.scene}-${shot.frame}${shot.theme === "light" ? "-light" : ""}${shot.reduced ? "-reduced" : ""}.png`;

async function open(page: Page, query: Record<string, string>, errors: string[]): Promise<void> {
  await page.goto(`${BASE}/?${new URLSearchParams(query)}`);
  try {
    await page.waitForSelector("body[data-ready]", { timeout: 20_000 });
  } catch (error) {
    throw new Error(`the demo never got ready for ${JSON.stringify(query)}${errors.length ? `; it threw:\n${errors.join("\n")}` : ""}`, { cause: error });
  }
  const ready = await page.getAttribute("body", "data-ready");
  if (ready === "unsupported") throw new Error("the overlay reports no WebGL in this Chrome (check the swiftshader flags)");
}

async function contactSheet(page: Page, shots: { name: string; png: Buffer }[]): Promise<Buffer> {
  const tiles = shots
    .map(
      ({ name, png }) =>
        `<figure><img src="data:image/png;base64,${png.toString("base64")}"><figcaption>${name.replace(/\.png$/, "")}</figcaption></figure>`,
    )
    .join("");
  await page.setViewportSize({ width: 1800, height: 900 });
  await page.setContent(
    `<!doctype html><style>
      body { margin: 0; padding: 24px; background: #111318; font: 14px -apple-system, "Segoe UI", Roboto, sans-serif; color: #c9ccd6; }
      main { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
      figure { margin: 0; } img { width: 100%; display: block; border-radius: 8px; } figcaption { padding: 6px 2px 0; }
    </style><main>${tiles}</main>`,
  );
  await page.waitForFunction(() => Array.from(document.images).every((image) => image.complete && image.naturalWidth > 0));
  return page.screenshot({ fullPage: true });
}

async function main() {
  mkdirSync(`${OUT}/previews`, { recursive: true });
  const browser = await chromium.launch({
    executablePath: CHROME,
    // WebGL in software, since CI runners have no GPU.
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"],
  });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") console.warn(`console: ${message.text()}`);
  });

  await open(page, { scene: "look", at: "0" }, errors);
  const scenes = await page.evaluate(() => (window as unknown as { __scenes?: Record<string, SceneInfo> }).__scenes);
  if (!scenes || Object.keys(scenes).length === 0) throw new Error("the demo exposes no window.__scenes");

  const saved: { name: string; png: Buffer }[] = [];
  const blank: string[] = [];
  for (const [index, shot] of plan(scenes).entries()) {
    const at = scenes[shot.scene]?.frames[shot.frame];
    if (at === undefined) continue;
    const query: Record<string, string> = { scene: shot.scene, at: String(at), theme: shot.theme };
    if (shot.reduced) query.reduced = "1";
    await open(page, query, errors);
    const name = fileName(index, shot);
    writeFileSync(`${OUT}/${name}`, await page.screenshot());
    // A 1x copy for the contact sheet, and the same frame without the overlay canvas: if they match, it drew nothing.
    const small = await page.screenshot({ scale: "css" });
    saved.push({ name, png: small });
    // A small JPEG of the same frame, for places that can read the job's log but not its artifacts.
    writeFileSync(`${OUT}/previews/${name.replace(/\.png$/, ".jpg")}`, await page.screenshot({ scale: "css", type: "jpeg", quality: 70 }));
    await page.evaluate(() => {
      const canvas = document.getElementById("overlay");
      if (canvas) canvas.style.visibility = "hidden";
    });
    if ((await page.screenshot({ scale: "css" })).equals(small)) blank.push(name);
    console.log(`${name}  (${shot.scene} at ${at} ms)`);
  }

  writeFileSync(`${OUT}/contact-sheet.png`, await contactSheet(page, saved));
  console.log(`contact-sheet.png  (${saved.length} frames)`);
  await browser.close();

  if (errors.length > 0) throw new Error(`the demo threw:\n${errors.join("\n")}`);
  if (blank.length === saved.length) throw new Error("the overlay drew nothing in any frame");
  if (blank.length > 0) console.warn(`the overlay drew nothing in: ${blank.join(", ")} (frame times may need adjusting)`);
  console.log(`saved ${saved.length} overlay screenshots to ${OUT}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
