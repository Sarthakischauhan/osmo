// Where boxes (label pills, the typing card, keycaps) go so they sit beside the cursor and stay on screen.

export interface Size {
  width: number;
  height: number;
}

export interface Placement {
  /** Top-left corner, CSS px. */
  x: number;
  y: number;
  /** Moved to the left of the anchor because the right had no room. */
  flippedX: boolean;
  /** Moved above the anchor because below had no room. */
  flippedY: boolean;
}

export interface PlaceOptions {
  /** Gap from the anchor to the box, px: to the right and below by default. */
  offsetX?: number;
  offsetY?: number;
  /** Center horizontally on the anchor instead of putting the box to its right. */
  centerX?: boolean;
  /** Keep at least this far from the screen edges. */
  margin?: number;
}

/** Places a `size` box to the bottom right of `anchor` (or centered under it), flipping to the other side of the anchor
 * when it would leave the `viewport`, and finally clamping it inside. */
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
  /** Top-left corner of the bubble's body, CSS px. */
  x: number;
  y: number;
  /** Which side of the body the tail comes out of, toward the cursor. */
  tailSide: "left" | "right";
  /** Where the tail meets the body, px down from its top. */
  tailY: number;
}

/** The tail is this far from the body's corners at least. */
export const BUBBLE_TAIL_INSET = 12;

/** Places a point's speech bubble beside the cursor resting at `tip` (its body hangs down and right of the tip): to the
 * right of the cursor, vertically centered on its body, or to the left of the tip when the right has no room. It is
 * clamped on screen, and its tail points back at the cursor's body. */
export function placeBubble(tip: { x: number; y: number }, size: Size, viewport: Size, margin = 12): BubblePlacement {
  // The cursor's body is about 19 x 30 px down and right of its tip; the bubble keeps a short gap for its tail.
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
