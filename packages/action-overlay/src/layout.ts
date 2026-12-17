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
