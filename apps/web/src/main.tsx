import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { runAudioRenderer, browserRuntime } from "./desktop/audioRenderer";
import { browserCaptureRuntime, runCaptureRenderer } from "./desktop/captureRenderer";
import { OrbApp } from "./orb/OrbApp";
import "./desktop/desktopBridge";
import "./desktop/overlayBridge";
import "./tailwind.css";
import "./styles.css";

const bridge = window.osmoDesktop;
const audio = window.osmoAudio;
const overlay = window.osmoOverlay;
const capture = window.osmoCapture;
const orb = window.location.hash === "#orb" && bridge !== undefined;
if (orb) document.documentElement.classList.add("osmo-orb-window");

const root = document.getElementById("root");
if (window.location.hash === "#audio" && audio !== undefined) {
  runAudioRenderer(audio, browserRuntime);
} else if (window.location.hash === "#capture" && capture !== undefined) {
  runCaptureRenderer(capture, browserCaptureRuntime());
} else if (root && window.location.hash === "#overlay" && overlay !== undefined) {
  document.documentElement.classList.add("osmo-overlay-window");
  void import("./desktop/OverlayApp").then(({ OverlayApp }) =>
    createRoot(root).render(
      <StrictMode>
        <OverlayApp bridge={overlay} />
      </StrictMode>,
    ),
  );
} else if (root) {
  createRoot(root).render(
    <StrictMode>
      {orb ? <OrbApp bridge={bridge} /> : <App />}
    </StrictMode>,
  );
}
