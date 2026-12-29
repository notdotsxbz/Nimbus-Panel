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
