/**
 * Every movement of the run, as GSAP timelines over the rig's numbers. Each one answers an event: a figure, a
 * reading, the server's answer. Until something is pressed, nothing moves.
 *
 * Seconds from the answer being shown (V, the end of a reading):
 *
 *   right   V      the catch lets go, the ball swings down
 *           +0.30  it meets the first tile; from here the whole row follows from one clock (layout.ts `chain`):
 *                  tiles are struck at +0.30 · +0.47 · +0.63 · +0.77 · +0.91 · +1.05, each turning green as it is hit
 *           +0.91  only the last tile still stands: the camera starts to rise, so its fall stays in the picture
 *           +1.27  the last tile lands flat: the code is verified, and the title says so
 *           +1.54  its landing presses the stack flat, tile by tile back toward the start; the figures go with it
 *           +1.84  the six are one slab, which spreads into the button; its label and tick come in with it
 *           +2.01  the camera looks straight down: the row is a flat button in its channel
 *
 *   wrong   V      the same release, the same swing: the first tile goes over
 *           +0.47  it meets the second and stops there, leaning on it: red, on that frame. The second only rocks
 *           +1.12  the first tile tips back up and stands at +1.40
 *           +1.42  the figures go, last one first, and the line draws back with them; each tile loses its red
 *           +1.94  ready for the next try
 */
import gsap from 'gsap'
import * as G from './layout'
import { ASKEW, type Rig } from './rig'
import { SPRINGS, springDuration, springEase } from './spring'

const { LENGTH, TILE } = G
const RAD = Math.PI / 180

/** Time between figures of a pasted code. */
export const PASTE_GAP = 0.09
/** A tile's hop when its figure goes in: touch-down. */
export const TOUCH = 0.27
/** From the last figure to the first reading: its tile is down. */
export const arrival = (run: boolean) => (run ? (LENGTH - 1) * PASTE_GAP : 0) + TOUCH + 0.05
/** One reading: a light runs the line under the six tiles and each lifts as it passes. */
export const TRY = 0.36
/** The ball's swing from the catch to the first tile. */
export const SWING = 0.3

const popEase = springEase(SPRINGS.pop)
const POP_T = springDuration(SPRINGS.pop)
const pressEase = springEase(SPRINGS.press)
const PRESS_T = springDuration(SPRINGS.press)

const line = (rig: Rig, vars: gsap.TimelineVars = {}) => gsap.timeline({ onUpdate: rig.mark, ...vars })

/** A flash where two things meet. */
function flash(t: gsap.core.Timeline, rig: Rig, at: number, where: () => [number, number, number], tone: string, size = 1, duration = 0.3) {
  t.call(
    () => {
      const [x, y, z] = where()
      Object.assign(rig.flash, { x, y, z, tone, size })
    },
    [],
    at,
  )
  t.fromTo(rig.flash, { p: 0 }, { p: 1, duration, ease: 'none', immediateRender: false }, at)
  t.set(rig.flash, { p: -1 }, at + duration + 0.001)
}

/** A ring that spreads over the card from a point of the row, `reach` units wide at its largest. */
function shock(t: gsap.core.Timeline, rig: Rig, at: number, x: number, tone: string, reach: number, duration = 0.7) {
  t.call(() => Object.assign(rig.shock, { x, tone, reach }), [], at)
  t.fromTo(rig.shock, { p: 0 }, { p: 1, duration, ease: 'power2.out', immediateRender: false }, at)
  t.set(rig.shock, { p: -1 }, at + duration + 0.001)
}

const ballAt = (): [number, number, number] => [G.PIVOT.x + G.BALL_R, G.HIT_Y, 0]
const catchAt = (): [number, number, number] => [G.POST_X + G.POST_R + 3, G.CATCH_Y, 0]

/** The catch taking the ball: it arrives, gives a little and sits. */
function dock(t: gsap.core.Timeline, rig: Rig, at: number, onDock: () => void) {
  t.call(onDock, [], at)
  t.to(rig, { hold: 1, duration: 0.12, ease: 'power1.out' }, at)
  t.to(rig, { beta: G.DOCK + 2.6 * RAD, duration: 0.07, ease: 'power2.out' }, at)
  t.to(rig, { beta: G.DOCK, duration: 0.08, ease: 'power2.in' }, at + 0.07)
}

/* ------------------------------------------------------------------------------------------- figures */
/**
 * A figure goes in: its tile hops, squares up over its mark and comes down with the figure on its face; the line
 * in the channel lights up to it.
 */
export function setTile(rig: Rig, i: number, delay: number, reduce: boolean) {
  const s = rig.tiles[i]
  gsap.killTweensOf(s)
  const t = line(rig, { delay })
  if (reduce) {
    t.set(s, { x: 0, y: 0, z: 0, yaw: 0, fall: 0, ink: 1, inkY: 0, inkS: 1, set: 1 }, 0)
    t.set(rig, { track: i + 1 }, 0)
    return t
  }
  t.to(s, { fall: 0, roll: 0, duration: 0.08, ease: 'power1.out' }, 0)
  t.to(s, { y: 8.5, duration: 0.15, ease: 'power2.out' }, 0)
  t.to(s, { y: 0, duration: 0.12, ease: 'power2.in' }, 0.15)
  t.to(s, { y: 1.5, duration: 0.07, ease: 'power2.out' }, TOUCH)
  t.to(s, { y: 0, duration: 0.07, ease: 'power2.in' }, TOUCH + 0.07)
  t.to(s, { x: 0, z: 0, yaw: 0, duration: 0.24, ease: 'power2.inOut' }, 0.01)
  t.to(s, { ink: 1, duration: 0.12, ease: 'power1.out' }, 0.03)
  t.fromTo(s, { inkS: 0.45, inkY: 7 }, { inkS: 1, inkY: 0, duration: POP_T, ease: popEase, immediateRender: false }, 0.03)
  t.to(s, { set: 1, duration: 0.2, ease: 'power1.out' }, 0.05)
  t.fromTo(s, { lit: 0.6 }, { lit: 0, duration: 0.45, ease: 'power2.out', immediateRender: false }, TOUCH)
  t.fromTo(rig.ripples, { [i]: 0 }, { [i]: 1, duration: 0.55, ease: 'power2.out', immediateRender: false }, TOUCH)
  t.set(rig.ripples, { [i]: -1 }, TOUCH + 0.56)
  t.to(rig, { track: i + 1, duration: 0.22, ease: 'power2.out', overwrite: 'auto' }, TOUCH)
  return t
}

/** A figure is taken back: its tile lets go of the line and settles off its mark again. */
export function unsetTile(rig: Rig, i: number, reduce: boolean) {
  const s = rig.tiles[i]
  const a = ASKEW[i]
  gsap.killTweensOf(s)
  const t = line(rig)
  if (reduce) {
    t.set(s, { x: a.x, y: 0, z: a.z, yaw: a.yaw, ink: 0, set: 0, lit: 0 }, 0)
    t.set(rig, { track: i }, 0)
    t.call(() => rig.setFigure(i, ''), [], 0)
    return t
  }
  t.to(s, { ink: 0, inkY: 6, duration: 0.1, ease: 'power1.in' }, 0)
  t.to(s, { fall: 0, roll: 0, duration: 0.08, ease: 'power1.out' }, 0)
  t.to(s, { y: 5, duration: 0.1, ease: 'power2.out' }, 0)
  t.to(s, { y: 0, duration: 0.1, ease: 'power2.in' }, 0.1)
  t.to(s, { x: a.x, z: a.z, yaw: a.yaw, duration: 0.2, ease: 'power2.inOut' }, 0)
  t.to(s, { set: 0, lit: 0, duration: 0.18, ease: 'power1.out' }, 0)
  t.to(rig, { track: i, duration: 0.18, ease: 'power2.out', overwrite: 'auto' }, 0)
  t.call(() => rig.setFigure(i, ''), [], 0.11)
  return t
}

/* -------------------------------------------------------------------------------------------- waiting */
/**
 * A reading: a light runs the line under the row; each tile lifts off its mark and catches the light as it
 * passes (the rig derives both from where the light is), and the ball tugs at its catch.
 */
export function reading(rig: Rig, reduce: boolean) {
  const t = line(rig)
  if (reduce) return t
  t.fromTo(rig, { pulse: -0.8 }, { pulse: LENGTH + 0.8, duration: TRY - 0.03, ease: 'none' }, 0)
  t.set(rig, { pulse: -9 }, TRY - 0.02)
  t.to(rig, { hold: 0.4, beta: G.DOCK + 2.4 * RAD, duration: 0.1, ease: 'power1.out' }, 0.04)
  t.to(rig, { hold: 1, beta: G.DOCK, duration: 0.16, ease: 'power1.in' }, 0.14)
  return t
}

/** The swing that both answers start with: the catch lets go with a kick and the ball comes down on the first tile. */
function release(t: gsap.core.Timeline, rig: Rig, onRelease: () => void) {
  t.call(onRelease, [], 0)
  flash(t, rig, 0, catchAt, 'idle', 0.5, 0.22)
  t.to(rig, { hold: 0, duration: 0.08, ease: 'power1.out' }, 0)
  t.to(rig, { beta: 0, duration: SWING, ease: (p: number) => 0.3 * p + 0.7 * p * p }, 0)
}

/* ---------------------------------------------------------------------------------------------- right */
export interface SuccessHooks {
  onRelease(): void
  /** The ball meets the first tile. */
  onStrike(): void
  /** Tile `i` is struck (0 is the ball's own tile). */
  onClack(i: number): void
  /** The last tile lands flat. */
  onLand(): void
  /** The six become one slab. */
  onFuse(): void
  /** The slab is a button: its label and tick come in. */
  onButton(): void
  onDone(): void
}

export function success(rig: Rig, hooks: SuccessHooks, reduce: boolean) {
  const t = line(rig)
  if (reduce) {
    t.call(hooks.onRelease, [], 0)
    t.call(hooks.onStrike, [], 0)
    for (const s of rig.tiles) t.to(s, { ok: 1, duration: 0.2 }, 0)
    t.to(rig, { trackOk: 1, duration: 0.2 }, 0)
    t.set(rig, { lift: 1, shut: 1, fuse: 1, run: G.RESTED, striker: 0, marks: 0 }, 0.35)
    t.set(rig.bar, { alpha: 1, grow: 1 }, 0.35)
    for (const s of rig.tiles) t.set(s, { alpha: 0, ink: 0, flat: 1 }, 0.35)
    t.call(hooks.onLand, [], 0.35)
    t.call(hooks.onFuse, [], 0.35)
    t.call(hooks.onButton, [], 0.4)
    t.call(hooks.onDone, [], 0.8)
    return t
  }
  const hit = SWING
  release(t, rig, hooks.onRelease)

  // the ball meets the first tile: from here one clock runs the row
  t.call(hooks.onStrike, [], hit)
  flash(t, rig, hit, ballAt, 'ok', 0.8, 0.3)
  t.set(rig, { run: 0, reach: LENGTH }, hit)
  t.to(rig, { run: G.RESTED + 0.02, duration: G.RESTED + 0.02, ease: 'none' }, hit)
  // the ball gives up its swing to the tile, comes off it and settles
  t.to(rig, { beta: 4 * RAD, duration: 0.1, ease: 'power2.out' }, hit)
  t.to(rig, { beta: -8 * RAD, duration: 0.3, ease: 'sine.inOut' }, hit + 0.1)
  t.to(rig, { beta: 3.5 * RAD, duration: 0.28, ease: 'sine.inOut' }, hit + 0.4)
  t.to(rig, { beta: 0, duration: 0.24, ease: 'sine.inOut' }, hit + 0.68)

  // green runs down the row with the fall: a tile turns as it is struck
  rig.tiles.forEach((s, i) => {
    const at = hit + G.STRUCK[i]
    t.to(s, { ok: 1, duration: 0.1, ease: 'power1.out' }, at)
    t.fromTo(s, { lit: 0.35 }, { lit: 0, duration: 0.42, ease: 'power2.out', immediateRender: false }, at)
    t.call(hooks.onClack, [i], at)
  })
  t.to(rig, { trackOk: 1, duration: G.STRUCK[LENGTH - 1] + 0.12, ease: 'none' }, hit)

  const land = hit + G.LANDED
  t.call(hooks.onLand, [], land)
  shock(t, rig, land - 0.02, G.BAR_X1 - TILE.h / 2, 'ok', 44, 0.55)

  // the view holds still while the tiles go over one after another; it rises once only the last one stands,
  // in time to keep that one's fall in the picture
  const rise = hit + G.STRUCK[LENGTH - 2]
  t.to(rig, { lift: 1, duration: 1.1, ease: 'power2.inOut' }, rise)
  t.to(rig, { striker: 0, duration: 0.26, ease: 'power1.in' }, rise + 0.1)
  t.to(rig, { marks: 0, duration: 0.35, ease: 'power1.in' }, rise + 0.15)
  t.to(rig, { shut: 1, duration: 0.65, ease: 'power2.inOut' }, rise + 0.45)

  // the last tile's landing presses the stack flat, tile by tile back toward the start: each takes its figure
  // with it in a wash of light
  const press = hit + G.RESTED - 0.04
  rig.tiles.forEach((s, i) => {
    const at = press + (LENGTH - 1 - i) * 0.035
    t.to(s, { flat: 1, duration: 0.2, ease: 'power2.in' }, at)
    t.to(s, { ink: 0, duration: 0.16, ease: 'power1.in' }, at + 0.04)
    t.fromTo(s, { lit: 0 }, { lit: 0.38, duration: 0.14, ease: 'power1.in', immediateRender: false }, at + 0.06)
    t.to(s, { lit: 0, duration: 0.24, ease: 'power1.out' }, at + 0.2)
  })
  t.to(rig, { fuse: 1, duration: 0.34, ease: 'power1.inOut' }, press + 0.06)
  // the slab is there underneath before the tiles let go of their own shapes
  const fuse = press + 0.3
  t.to(rig.bar, { alpha: 1, duration: 0.1, ease: 'power1.out' }, fuse)
  for (const s of rig.tiles) t.to(s, { alpha: 0, duration: 0.26, ease: 'power1.inOut' }, fuse + 0.08)
  t.call(hooks.onFuse, [], fuse + 0.1)
  t.to(rig.bar, { grow: 1, duration: PRESS_T, ease: pressEase }, fuse + 0.12)
  t.fromTo(rig.bar, { sweep: 0 }, { sweep: 1, duration: 0.75, ease: 'power1.inOut', immediateRender: false }, fuse + 0.3)
  t.set(rig.bar, { sweep: -1 }, fuse + 1.06)
  t.call(hooks.onButton, [], fuse + 0.2)
  t.call(hooks.onDone, [], fuse + 1.1)
  return t
}

/* ---------------------------------------------------------------------------------------------- wrong */
export interface FailureHooks {
  onRelease(): void
  onStrike(): void
  /** The first tile meets the second and goes no further: this is the moment the answer shows. */
  onStop(): void
  onDock(): void
  /** The first tile starts to tip back. */
  onReturn(): void
  /** It is back on its base. */
  onStand(): void
  /** The figure on tile `i` goes (the last one first). */
  onDrop(i: number): void
  /** The figures are gone. */
  onCleared(): void
  onReady(): void
}

/** How long the first tile stays leaning on the second, red, before it tips back. */
const HOLD = 0.65
/** Time between figures going. */
const DROP_GAP = 0.05

export function failure(rig: Rig, hooks: FailureHooks, reduce: boolean) {
  const t = line(rig)
  if (reduce) {
    t.call(hooks.onRelease, [], 0)
    t.call(hooks.onStrike, [], 0)
    t.call(hooks.onStop, [], 0)
    for (const s of rig.tiles) t.to(s, { err: 1, duration: 0.15 }, 0)
    t.to(rig, { trackErr: 1, duration: 0.15 }, 0)
    rig.tiles.forEach((s, i) => {
      const a = ASKEW[i]
      t.to(s, { ink: 0, duration: 0.2 }, 0.9)
      t.set(s, { x: a.x, z: a.z, yaw: a.yaw }, 1.1)
      t.to(s, { err: 0, set: 0, duration: 0.25 }, 1.1)
    })
    t.call(hooks.onCleared, [], 1.1)
    t.set(rig, { track: 0, trackErr: 0 }, 1.1)
    t.call(hooks.onReady, [], 1.4)
    return t
  }
  const [first, second] = rig.tiles
  const hit = SWING
  const stop = hit + G.STEP[0]
  const back = stop + HOLD
  release(t, rig, hooks.onRelease)

  // the first tile goes over like any other…
  t.call(hooks.onStrike, [], hit)
  flash(t, rig, hit, ballAt, 'idle', 0.7, 0.26)
  t.set(rig, { run: 0, reach: 1 }, hit)
  t.to(rig, { run: back - hit, duration: back - hit, ease: 'none' }, hit)
  // …and the ball, thrown back by a tile that will not go far, returns to the catch
  t.to(rig, { beta: 3 * RAD, duration: 0.05, ease: 'power2.out' }, hit)
  t.to(rig, { beta: G.DOCK, duration: 0.42, ease: 'power2.out' }, hit + 0.05)
  dock(t, rig, hit + 0.47, hooks.onDock)

  // it meets the second and stops there. Red starts at the contact and is down the row in a tenth of a second
  t.call(hooks.onStop, [], stop)
  flash(t, rig, stop, () => rig.tip(0), 'err', 1.1, 0.34)
  rig.tiles.forEach((s, i) => t.to(s, { err: 1, duration: 0.08, ease: 'power1.out' }, stop + Math.max(0, i - 1) * 0.02))
  t.to(rig, { trackErr: 1, duration: 0.12, ease: 'power1.out' }, stop)
  // the second takes the knock: it rocks, less each time, and stays up; the first rides on it (layout.ts `chain`)
  t.to(second, { fall: 6 * RAD, duration: 0.09, ease: 'power2.out' }, stop)
  t.to(second, { fall: 0, duration: 0.12, ease: 'power2.in' }, stop + 0.09)
  t.to(second, { fall: 1.8 * RAD, duration: 0.06, ease: 'power2.out' }, stop + 0.21)
  t.to(second, { fall: 0, duration: 0.07, ease: 'power2.in' }, stop + 0.27)

  // the first tile tips back up and settles on its base
  t.call(
    () => {
      // hand its angle over from the run to the tile itself
      rig.solve()
      first.fall = rig.angle(0)
      rig.run = -1
      rig.reach = LENGTH
      hooks.onReturn()
    },
    [],
    back,
  )
  const UP = 0.28
  const stand = back + UP
  t.fromTo(first, { fall: G.LEAN }, { fall: 0, duration: UP, ease: 'power2.inOut', immediateRender: false }, back + 0.001)
  t.call(hooks.onStand, [], stand)
  t.to(first, { fall: -2 * RAD, duration: 0.06, ease: 'power2.out' }, stand + 0.002)
  t.to(first, { fall: 0, duration: 0.06, ease: 'power2.in' }, stand + 0.062)

  // the figures go as if deleted, last one first: each tile lets go of the line and of its red as its figure leaves
  const clear = stand + 0.02
  for (let i = LENGTH - 1; i >= 0; i--) {
    const s = rig.tiles[i]
    const a = ASKEW[i]
    const at = clear + (LENGTH - 1 - i) * DROP_GAP
    t.call(hooks.onDrop, [i], at)
    t.to(s, { ink: 0, inkY: 6, duration: 0.1, ease: 'power1.in' }, at)
    t.to(s, { y: 5, duration: 0.1, ease: 'power2.out' }, at)
    t.to(s, { y: 0, duration: 0.1, ease: 'power2.in' }, at + 0.1)
    t.to(s, { x: a.x, z: a.z, yaw: a.yaw, duration: 0.2, ease: 'power2.inOut' }, at)
    t.to(s, { err: 0, set: 0, duration: 0.2, ease: 'power1.out' }, at)
    t.set(s, { inkY: 0, inkS: 1 }, at + 0.21)
  }
  t.to(rig, { track: 0, duration: LENGTH * DROP_GAP, ease: 'none' }, clear)
  const gone = clear + (LENGTH - 1) * DROP_GAP + 0.21
  t.set(rig, { trackErr: 0 }, gone)
  t.call(hooks.onCleared, [], gone)
  t.call(hooks.onReady, [], gone + 0.04)
  return t
}
