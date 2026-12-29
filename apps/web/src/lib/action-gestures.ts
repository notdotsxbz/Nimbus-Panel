/** Shared, deterministic timing/geometry for deliberate UI gestures. */
export const HOLD_MS = 3000;
export const SLIDE_THRESHOLD = 0.94;
export function holdProgress(start: number, now: number): number {
  return Math.max(0, Math.min(1, (now - start) / HOLD_MS));
}
export function slideProgress(startX: number, x: number, travel: number): number {
  return Math.max(0, Math.min(1, (x - startX) / Math.max(1, travel)));
}
export function slideComplete(startX: number, x: number, travel: number): boolean {
  return slideProgress(startX, x, travel) >= SLIDE_THRESHOLD;
}

/** Clockwise, rounded border path in physical pixels, starting at top centre.
 *  SVG pathLength normalizes the actual perimeter to 100 for both trail and dot. */
export function holdBorderPath(width: number, height: number, cornerRadius: number): string {
  const inset = 2.5;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= inset * 2 || height <= inset * 2) return "";
  const left = inset, top = inset, right = width - inset, bottom = height - inset;
  const radius = Math.max(0, Math.min((Number.isFinite(cornerRadius) ? cornerRadius : 12) - inset, (right - left) / 2, (bottom - top) / 2));
  const centre = width / 2;
  return [
    `M ${centre} ${top}`,
    `H ${right - radius}`, `A ${radius} ${radius} 0 0 1 ${right} ${top + radius}`,
    `V ${bottom - radius}`, `A ${radius} ${radius} 0 0 1 ${right - radius} ${bottom}`,
    `H ${left + radius}`, `A ${radius} ${radius} 0 0 1 ${left} ${bottom - radius}`,
    `V ${top + radius}`, `A ${radius} ${radius} 0 0 1 ${left + radius} ${top}`,
    `H ${centre}`, "Z",
  ].join(" ");
}
