// The overlay's demo page (a fake desktop with the overlay on top), used by hand and for CI screenshots.
//   vite build --config packages/action-overlay/vite.demo.config.ts     -> packages/action-overlay/demo-dist
//   vite preview --config packages/action-overlay/vite.demo.config.ts   -> http://127.0.0.1:4174
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const packageDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: `${packageDir}demo`,
  base: "./",
  // The demo imports ../src directly; `three` then resolves from this package's node_modules.
  resolve: { dedupe: ["three"] },
  server: { host: "127.0.0.1", port: 4174, fs: { allow: [packageDir] } },
  preview: { host: "127.0.0.1", port: 4174 },
  build: { outDir: `${packageDir}demo-dist`, emptyOutDir: true, target: "es2022", chunkSizeWarningLimit: 1000 },
});
