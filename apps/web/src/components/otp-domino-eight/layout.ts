/**
 * Geometry of the domino run, in world units (1 unit ≈ 1.3 px on the card at the opening view).
 *
 *   x  along the row, the way the tiles fall        y  up        z  across the row, toward the viewer
 *
 * Six glass tiles stand in a channel cut into the card. Each is a slab `t` thick, `w` wide and `h` tall whose large
 * faces look along the row; the figure is printed on the face that looks back at the striker. The striker is a steel
 * ball on a rod, hung from a bent post at the head of the row; drawn back it docks on a catch on the post.
 */
export const LENGTH = 8

export const TILE = { w: 34, h: 64, t: 11, r: 4.6 }
export const PITCH = 52
export const GAP = PITCH - TILE.t

/** Where tile `i` stands once it is lined up. */
export const homeX = (i: number) => (i - (LENGTH - 1) / 2) * PITCH

/** How far a tile has turned when its top edge meets the next standing tile. */
export const LEAN = Math.asin(GAP / TILE.h)

/* ---------------------------------------------------------------------------------------------- the striker */
export const BALL_R = 8
export const ROD = 44
/** Height at which the ball meets the first tile. */
export const HIT_Y = 46
export const PIVOT = { x: homeX(0) - TILE.t / 2 - BALL_R, y: HIT_Y + ROD }
/** The ball's angle when it is held on the catch (drawn back, away from the row). */
export const DOCK = (-58 * Math.PI) / 180
export const POST_R = 1.7
export const POST_X = PIVOT.x + ROD * Math.sin(DOCK) - BALL_R - POST_R
export const CATCH_Y = PIVOT.y - ROD * Math.cos(DOCK)

/* ------------------------------------------------------------------------------------- the row once it fell */
/** The fallen row runs from the first tile's hinge to the far end of the last tile. */
export const BAR_X0 = homeX(0) + TILE.t / 2
export const BAR_X1 = homeX(LENGTH - 1) + TILE.t / 2 + TILE.h
export const BAR_W = 61
export const BAR_T = 7

/** The channel in the card: long enough for the striker and the fallen row; it closes round the bar at the end. */
export const CHANNEL = {
  open: { x0: POST_X - 9, x1: homeX(LENGTH - 1) + 38, half: 21.5, depth: 2.6 },
  shut: { x0: BAR_X0 - 4, x1: BAR_X1 + 4, half: BAR_W / 2 + 4, depth: 2.2 },
}

/* --------------------------------------------------------------------------------------------- the camera */
export const VIEW = { w: 380, h: 300 }

export interface Camera {
  /** Turn about the vertical axis: the row runs away to the right. */
  yaw: number
  /** Tip toward the floor: 0 is level, 90° looks straight down. */
  pitch: number
  zoom: number
  /** The point of the world that sits at (cx, cy) of the view. */
  tx: number
  ty: number
  tz: number
  cx: number
  cy: number
  /** Strength of the perspective (1 / distance); 0 is a parallel view. */
  persp: number
}

const RAD = Math.PI / 180

/** The opening view: a three-quarter look down the row. */
export const CAM_ROW: Camera = { yaw: 50 * RAD, pitch: 24 * RAD, zoom: 1.02, tx: -14, ty: 30, tz: 0, cx: 201, cy: 152, persp: 1 / 1500 }
/** Straight down on the fallen row: the bar is a flat button. */
export const CAM_FLAT: Camera = { yaw: 0, pitch: 90 * RAD, zoom: 316 / (BAR_X1 - BAR_X0), tx: (BAR_X0 + BAR_X1) / 2, ty: 0, tz: 0, cx: 190, cy: 170, persp: 0 }

/**
 * The camera on its way from `a` to `b`. It turns at the pace of `k`, but pulls back and re-centres ahead of the
 * turn (done by `lead` of the way), so a row that is longer lying down than standing never leaves the picture.
 */
export function mixCamera(a: Camera, b: Camera, k: number, lead = 0.2): Camera {
  const u = Math.min(1, k / lead)
  const f = u * u * (3 - 2 * u)
  const m = (p: number, q: number, by: number) => p + (q - p) * by
  return {
    yaw: m(a.yaw, b.yaw, k),
    pitch: m(a.pitch, b.pitch, k),
    persp: m(a.persp, b.persp, k),
    zoom: m(a.zoom, b.zoom, f),
    tx: m(a.tx, b.tx, f),
    ty: m(a.ty, b.ty, f),
    tz: m(a.tz, b.tz, f),
    cx: m(a.cx, b.cx, f),
    cy: m(a.cy, b.cy, f),
  }
}

/** A camera ready to project with: its rotation as nine numbers (row-major). */
export interface Lens extends Camera {
  m: number[]
}

export function lens(cam: Camera): Lens {
  const cy = Math.cos(cam.yaw)
  const sy = Math.sin(cam.yaw)
  const cp = Math.cos(cam.pitch)
  const sp = Math.sin(cam.pitch)
  // pitch · yaw
  return { ...cam, m: [cy, 0, sy, sp * sy, cp, -sp * cy, -cp * sy, sp, cp * cy] }
}

/** A world direction in camera space (x right, y up, z toward the viewer). */
export function turn(l: Lens, x: number, y: number, z: number): [number, number, number] {
  const m = l.m
  return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z]
}

/** A world point on the view, with its own perspective: [x, y, px per world unit there]. */
export function project(l: Lens, x: number, y: number, z: number): [number, number, number] {
  const [px, py, pz] = turn(l, x - l.tx, y - l.ty, z - l.tz)
  const s = l.zoom / (1 - l.persp * pz)
  return [l.cx + px * s, l.cy - py * s, s]
}

/* ----------------------------------------------------------------------------------------------- a tile */
export interface Pose {
  /** Base centre, in world units. */
  x: number
  y: number
  z: number
  /** Turn about the vertical axis (a tile set down by hand is a little askew). */
  yaw: number
  /** Tipping along the row, about the bottom edge it tips over: + toward the next tile. */
  fall: number
  /** Tipping sideways, about the base. */
  roll: number
}

/**
 * A tile on the view as one affine map: a point (a, b, c) of the tile (a through its thickness, b up from the base,
 * c across) lands at o + a·A + b·B + c·C. `n` are the depths of the three axes: their sign says which faces look at
 * the viewer. One scale for the whole tile (taken at its middle) keeps every face a clean parallelogram.
 */
export interface Frame {
  o: [number, number]
  A: [number, number]
  B: [number, number]
  C: [number, number]
  n: [number, number, number]
  depth: number
  scale: number
}

export function frame(l: Lens, p: Pose, size: { h: number; t: number }): Frame {
  const cf = Math.cos(p.fall)
  const sf = Math.sin(p.fall)
  const cr = Math.cos(p.roll)
  const sr = Math.sin(p.roll)
  const cw = Math.cos(p.yaw)
  const sw = Math.sin(p.yaw)
  // fall (about the edge it tips over), then roll, then yaw: columns are the tile's axes in the world
  const ax: [number, number, number] = [cf, -sf * cr, -sf * sr]
  const bx: [number, number, number] = [sf, cf * cr, cf * sr]
  const cx: [number, number, number] = [0, -sr, cr]
  const spin = (v: [number, number, number]): [number, number, number] => [v[0] * cw + v[2] * sw, v[1], -v[0] * sw + v[2] * cw]
  const a = spin(ax)
  const b = spin(bx)
  const c = spin(cx)
  // the hinge: the bottom edge on the side it leans to stays where it was
  const hinge = (p.fall >= 0 ? 1 : -1) * (size.t / 2)
  const ox = p.x + (hinge * cw - hinge * a[0])
  const oy = p.y - hinge * a[1]
  const oz = p.z + (-hinge * sw - hinge * a[2])

  const A3 = turn(l, a[0], a[1], a[2])
  const B3 = turn(l, b[0], b[1], b[2])
  const C3 = turn(l, c[0], c[1], c[2])
  const O3 = turn(l, ox - l.tx, oy - l.ty, oz - l.tz)
  const depth = O3[2] + (B3[2] * size.h) / 2
  const s = l.zoom / (1 - l.persp * depth)
  return {
    o: [l.cx + O3[0] * s, l.cy - O3[1] * s],
    A: [A3[0] * s, -A3[1] * s],
    B: [B3[0] * s, -B3[1] * s],
    C: [C3[0] * s, -C3[1] * s],
    n: [A3[2], B3[2], C3[2]],
    depth,
    scale: s,
  }
}

/** The world position of a point of a posed tile (for shadows and contact points). */
export function place(p: Pose, size: { t: number }, a: number, b: number, c: number): [number, number, number] {
  const cf = Math.cos(p.fall)
  const sf = Math.sin(p.fall)
  const cr = Math.cos(p.roll)
  const sr = Math.sin(p.roll)
  const cw = Math.cos(p.yaw)
  const sw = Math.sin(p.yaw)
  const hinge = (p.fall >= 0 ? 1 : -1) * (size.t / 2)
  const a1 = (a - hinge) * cf + b * sf + hinge
  const b1 = -(a - hinge) * sf + b * cf
  const b2 = b1 * cr - c * sr
  const c2 = b1 * sr + c * cr
  return [p.x + a1 * cw + c2 * sw, p.y + b2, p.z - a1 * sw + c2 * cw]
}

/** Outline of a rounded rectangle (c across, b up from 0), as points. */
export function outline(w: number, h: number, r: number): [number, number][] {
  const rr = Math.min(r, w / 2, h / 2)
  const steps = Math.max(5, Math.ceil(rr * 0.7) + 3)
  const pts: [number, number][] = []
  const corners: [number, number, number][] = [
    [w / 2 - rr, h - rr, 0],
    [-w / 2 + rr, h - rr, 90],
    [-w / 2 + rr, rr, 180],
    [w / 2 - rr, rr, 270],
  ]
  for (const [cx, cy, from] of corners) {
    for (let k = 0; k <= steps; k++) {
      const q = ((from + (90 * k) / steps) * Math.PI) / 180
      pts.push([cx + Math.cos(q) * rr, cy + Math.sin(q) * rr])
    }
  }
  return pts
}

/** Convex hull (monotone chain) of points on the view. */
export function hull(points: [number, number][]): [number, number][] {
  const p = points.slice().sort((u, v) => u[0] - v[0] || u[1] - v[1])
  if (p.length < 3) return p
  const cross = (o: [number, number], u: [number, number], v: [number, number]) => (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0])
  const lower: [number, number][] = []
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop()
    lower.push(q)
  }
  const upper: [number, number][] = []
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i]
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop()
    upper.push(q)
  }
  lower.pop()
  upper.pop()
  return lower.concat(upper)
}

export function pathOf(points: [number, number][]) {
  if (!points.length) return ''
  let d = ''
  for (let i = 0; i < points.length; i++) d += (i ? 'L' : 'M') + points[i][0].toFixed(2) + ' ' + points[i][1].toFixed(2)
  return d + 'Z'
}

/* ------------------------------------------------------------------------------------------ the chain */
/** Seconds from a tile being struck to it reaching the next one. */
export const STEP = [0.17, 0.155, 0.145, 0.14, 0.135, 0.135, 0.135, 0.135]
/** Share of a tile's turning speed that it starts with (the rest it gains while falling). */
const KICK = 0.42
/** When each tile is struck, counted from the ball meeting the first. */
export const STRUCK = STEP.reduce<number[]>((list, _, i) => (i === 0 ? [0] : [...list, list[i - 1] + STEP[i - 1]]), [])

const fallCurve = (s: number) => LEAN * (KICK * s + (1 - KICK) * s * s)
/** The last tile has nothing to lean on: it goes all the way down and bounces twice. */
const LAST = LENGTH - 1
const LAND = (-KICK + Math.sqrt(KICK * KICK + (4 * (1 - KICK) * (Math.PI / 2)) / LEAN)) / (2 * (1 - KICK))
export const LANDED = STRUCK[LAST] + LAND * STEP[LAST]
const BOUNCE: [number, number][] = [
  [0.2, 6 * RAD],
  [0.11, 1.7 * RAD],
]
/** The whole run has come to rest. */
export const RESTED = LANDED + BOUNCE[0][0] + BOUNCE[1][0]

/**
 * Every tile's angle `time` seconds after the ball met the first one. A struck tile turns freely until its top edge
 * reaches the next; from then on it rides on that tile's face (h·sin(θ − θ′) = pitch·cos θ′ − t), so the whole run
 * follows from the time alone. `spacing[i]` is the distance from tile i to tile i + 1; `reach` stops the run at a
 * tile that will not go over (a wrong code): tiles from `reach` on stand, leaning only by `stand[i]`.
 */
export function chain(time: number, out: number[], spacing?: number[], reach = LENGTH, stand?: number[]) {
  const { h, t } = TILE
  for (let i = LAST; i >= 0; i--) {
    if (i >= reach) {
      out[i] = stand ? stand[i] : 0
      continue
    }
    const since = time - STRUCK[i]
    if (since <= 0) {
      out[i] = 0
      continue
    }
    const free = fallCurve(since / STEP[i])
    if (i === LAST) {
      if (free < Math.PI / 2) out[i] = free
      else {
        let u = time - LANDED
        let lift = 0
        for (const [d, amp] of BOUNCE) {
          if (u < d) {
            lift = amp * 4 * (u / d) * (1 - u / d)
            break
          }
          u -= d
        }
        out[i] = Math.PI / 2 - lift
      }
      continue
    }
    const next = out[i + 1]
    const pitch = spacing ? spacing[i] : PITCH
    const rest = next + Math.asin(Math.max(-1, Math.min(1, (pitch * Math.cos(next) - t) / h)))
    out[i] = Math.min(free, rest)
  }
  return out
}
