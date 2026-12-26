// Where boxes (label pills, the typing card, keycaps) go so they sit beside the cursor and stay on screen.

export interface Size {
  width: number;
  height: number;
}

export interface Placement {
  x: number;
  y: number;
  flippedX: boolean;
  flippedY: boolean;
}

export interface PlaceOptions {
  offsetX?: number;
  offsetY?: number;
  centerX?: boolean;
  margin?: number;
}

export function placeBox(anchor: { x: number; y: number }, size: Size, viewport: Size, opts: PlaceOptions = {}): Placement {
  const { offsetX = 22, offsetY = 26, centerX = false, margin = 12 } = opts;
  let flippedX = false;
  let flippedY = false;

  let x = centerX ? anchor.x - size.width / 2 : anchor.x + offsetX;
  if (!centerX && x + size.width > viewport.width - margin) {
    x = anchor.x - offsetX - size.width;
    flippedX = true;
  }
  let y = anchor.y + offsetY;
  if (y + size.height > viewport.height - margin) {
    y = anchor.y - offsetY - size.height;
    flippedY = true;
  }

  const maxX = Math.max(margin, viewport.width - margin - size.width);
  const maxY = Math.max(margin, viewport.height - margin - size.height);
  x = Math.min(maxX, Math.max(margin, x));
  y = Math.min(maxY, Math.max(margin, y));
  return { x, y, flippedX, flippedY };
}

export interface BubblePlacement {
  x: number;
  y: number;
  tailSide: "left" | "right";
  tailY: number;
}

export const BUBBLE_TAIL_INSET = 12;

export function placeBubble(tip: { x: number; y: number }, size: Size, viewport: Size, margin = 12): BubblePlacement {
  const bodyCenterY = tip.y + 13;
  let x = tip.x + 34;
  let tailSide: "left" | "right" = "left";
  if (x + size.width > viewport.width - margin) {
    x = tip.x - 16 - size.width;
    tailSide = "right";
  }
  x = Math.min(Math.max(margin, viewport.width - margin - size.width), Math.max(margin, x));
  let y = bodyCenterY - size.height / 2;
  y = Math.min(Math.max(margin, viewport.height - margin - size.height), Math.max(margin, y));
  const tailY = Math.min(size.height - BUBBLE_TAIL_INSET, Math.max(BUBBLE_TAIL_INSET, bodyCenterY - y));
  return { x, y, tailSide, tailY };
}
