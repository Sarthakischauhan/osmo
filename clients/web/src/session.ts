import { useOsmoSession } from "@osmo/composer";
import "./desktop/desktopBridge";
import { createDesktopSession } from "./desktop/desktopSession";

const bridge = window.osmoDesktop;

export const useSession = bridge ? createDesktopSession(bridge.session) : useOsmoSession;
