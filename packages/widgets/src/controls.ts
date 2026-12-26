import { createContext } from "react";

export type BrowserInput =
  | { type: "browser.click"; x: number; y: number }
  | { type: "browser.scroll"; x: number; y: number; deltaX: number; deltaY: number }
  | { type: "browser.key"; key: string; code: string; keyCode: number };

export interface BrowserControls {
  input: (widgetId: string, input: BrowserInput) => void;
  close: (widgetId: string) => void;
  takeOver: (widgetId: string, user: boolean) => void;
  saveLogin?: (offerId: string, save: boolean) => void;
}

export const BrowserControlsContext = createContext<BrowserControls | undefined>(undefined);
