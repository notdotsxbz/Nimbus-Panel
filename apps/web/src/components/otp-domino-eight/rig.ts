/**
 * The model of the whole picture: plain numbers that GSAP tweens, and one draw() that writes them to the SVG.
 *
 * The tiles are real slabs in a small 3D world (layout.ts): each has a place, a turn and a tip. draw() looks at
 * that world through a camera and gives every face its matrix, so the same numbers serve the three-quarter view
 * of the standing row and the straight-down view in which the fallen row is a flat button. While the row runs,
 * every tile's angle comes from one clock (`run`): nothing is keyframed tile by tile.
 */
import * as G from './layout'

const { LENGTH, TILE } = G
const RAD = Math.PI / 180

export interface TileState extends G.Pose {
  /** The figure: how much of it is there, its offset on the face and its size. */
  ink: number
  inkY: number
  inkS: number
  /** Lined up with its mark and carrying a figure. */
  set: number
  /** Right code, wrong code. */
  ok: number
  err: number
  /** A passing light. */
  lit: number
  /** Lying down for good: pressed flat on the floor, whatever it was resting on. */
  flat: number
  alpha: number
}

/** Where each tile stands before its figure is in: set down by hand, a little off its mark. */
export const ASKEW: { x: number; z: number; yaw: number }[] = [
  { x: 1.5, z: -3.5, yaw: 10 * RAD },
  { x: -2, z: 4, yaw: -12 * RAD },
  { x: 2.5, z: 2.5, yaw: 8 * RAD },
  { x: -1.5, z: -4.5, yaw: -10 * RAD },
  { x: 2, z: 3.5, yaw: 13 * RAD },
  { x: -2.5, z: -2.5, yaw: -9 * RAD },
  { x: 1.5, z: -3.5, yaw: 10 * RAD },
  { x: -2, z: 4, yaw: -12 * RAD },
]

/** Light comes from behind the row, so the glass throws its shadow and its colour toward the viewer. */
const LIGHT = { x: -0.2, z: 0.44 }

/** How high a tile lifts as a reading passes under it. */
const WAVE = 2.8

interface Slab {
  hulls: SVGPathElement[]
  face: SVGGElement
  far: SVGGElement | null
  deep: SVGGElement | null
  wallT: SVGGElement
  wallB: SVGGElement
  wallL: SVGGElement
  wallR: SVGGElement
}

interface TileEls extends Slab {
  group: SVGGElement
  ink: SVGTextElement
  inkDeep: SVGTextElement
  pop: SVGGElement
  shade: SVGPathElement
  glow: SVGPathElement
  mark: SVGPathElement
  ripple: SVGPathElement
  seen: string
}

const m6 = (ux: number, uy: number, vx: number, vy: number, e: number, f: number) =>
  `matrix(${ux.toFixed(4)} ${uy.toFixed(4)} ${vx.toFixed(4)} ${vy.toFixed(4)} ${e.toFixed(2)} ${f.toFixed(2)})`

const show = (el: SVGElement, on: boolean) => {
  const now = el.style.display !== 'none'
  if (now !== on) el.style.display = on ? '' : 'none'
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v)

export class Rig {
  tiles: TileState[] = []
  /** The camera: 0 looks down the standing row, 1 looks straight down on the fallen one. */
  lift = 0
  /** The striker's angle (0 hangs straight down, touching the first tile) and how solid it is. */
  beta = G.DOCK
  striker = 1
  /** The catch holding the ball. */
  hold = 0
  /** Marks and line in the channel. */
  marks = 1
  /** How far the line is lit, in tiles, and the colours that run along it. */
  track = 0
  trackOk = 0
  trackErr = 0
  /** A reading: a light that travels the line (in tiles; below −1 there is none). */
  pulse = -9
  /** Seconds since the ball met the first tile; below 0 the row is not running. */
  run = -1
  /** Tiles from this one on will not go over (a wrong code). */
  reach = LENGTH
  /** The slab the row becomes. */
  bar = { alpha: 0, grow: 0, sweep: -1 }
  /** The channel closing round the bar. */
  shut = 0
  /** The fallen tiles losing their own edges and reflections as they become one. */
  fuse = 0
  ripples: number[] = []
  shock = { p: -1, x: 0, reach: 84, tone: 'idle' }
  flash = { p: -1, x: 0, y: 0, z: 0, size: 1, tone: 'idle' }

  private els: TileEls[] = []
  private barEls: Slab & { group: SVGGElement; plate: SVGRectElement; rim: SVGRectElement; sweep: SVGRectElement; clip: SVGRectElement; shade: SVGPathElement; glow: SVGPathElement }
  private tilesGroup: SVGGElement
  private strikerEls: Record<string, SVGElement>
  private floorEls: Record<string, SVGElement>
  private flashEl: SVGCircleElement
  private ring = G.outline(TILE.w, TILE.h, TILE.r)
  private angles: number[] = new Array(LENGTH).fill(0)
  private spacing: number[] = new Array(LENGTH).fill(G.PITCH)
  private stand: number[] = new Array(LENGTH).fill(0)
  private order = ''
  private tint = ''
  private fused = ''
  private fills: Record<string, string> = {}
  private dirty = true

  constructor(root: HTMLElement) {
    const one = <T extends Element>(sel: string, from: ParentNode = root) => from.querySelector(sel) as unknown as T
    const part = <T extends Element>(name: string, i?: number) => one<T>(`[data-part="${name}"]${i === undefined ? '' : `[data-i="${i}"]`}`)
    const slab = (g: SVGGElement): Slab => ({
      hulls: Array.from(g.querySelectorAll<SVGPathElement>('[data-k^="hull"]')),
      face: one<SVGGElement>('[data-k="face"]', g),
      far: one<SVGGElement>('[data-k="far"]', g),
      deep: one<SVGGElement>('[data-k="deep"]', g),
      wallT: one<SVGGElement>('[data-k="wall-t"]', g),
      wallB: one<SVGGElement>('[data-k="wall-b"]', g),
      wallL: one<SVGGElement>('[data-k="wall-l"]', g),
      wallR: one<SVGGElement>('[data-k="wall-r"]', g),
    })
    this.tilesGroup = part<SVGGElement>('tiles')
    for (let i = 0; i < LENGTH; i++) {
      const group = part<SVGGElement>('tile', i)
      this.els.push({
        ...slab(group),
        group,
        ink: one<SVGTextElement>('[data-k="ink"]', group),
        inkDeep: one<SVGTextElement>('[data-k="ink-deep"]', group),
        pop: one<SVGGElement>('[data-k="ink-pop"]', group),
        shade: part<SVGPathElement>('shade', i),
        glow: part<SVGPathElement>('glow', i),
        mark: part<SVGPathElement>('mark', i),
        ripple: part<SVGPathElement>('ripple', i),
        seen: '',
      })
      this.tiles.push(this.blank(i))
      this.ripples.push(-1)
    }
    const bar = part<SVGGElement>('bar')
    this.barEls = {
      ...slab(bar),
      group: bar,
      plate: one<SVGRectElement>('[data-k="plate"]', bar),
      rim: one<SVGRectElement>('[data-k="rim"]', bar),
      sweep: one<SVGRectElement>('[data-k="sweep"]', bar),
      clip: part<SVGRectElement>('bar-clip'),
      shade: part<SVGPathElement>('bar-shade'),
      glow: part<SVGPathElement>('bar-glow'),
    }
    const striker = part<SVGGElement>('striker')
    this.strikerEls = { group: striker, ballShade: part('ball-shade'), footShade: part('foot-shade') }
    for (const el of Array.from(striker.querySelectorAll<SVGElement>('[data-k]'))) this.strikerEls[el.dataset.k!] = el
    this.floorEls = {}
    for (const name of ['floor', 'well-lip', 'well-rim', 'well-floor', 'well-clip', 'marks', 'track', 'track-lit', 'track-ok', 'track-err', 'track-pulse', 'shock'])
      this.floorEls[name] = part<SVGElement>(name)
    this.flashEl = part<SVGCircleElement>('flash')
    for (const tone of ['idle', 'ok', 'err']) this.fills[tone] = `url(#${this.flashEl.dataset.base}-flash-${tone})`
  }

  /** A tile standing off its mark, with no figure. */
  blank(i: number): TileState {
    const a = ASKEW[i]
    return { x: a.x, y: 0, z: a.z, yaw: a.yaw, fall: 0, roll: 0, ink: 0, inkY: 0, inkS: 1, set: 0, ok: 0, err: 0, lit: 0, flat: 0, alpha: 1 }
  }

  /** Everything back to the opening picture: six tiles off their marks, the ball on the catch. */
  rest() {
    for (let i = 0; i < LENGTH; i++) {
      Object.assign(this.tiles[i], this.blank(i))
      this.ripples[i] = -1
      this.setFigure(i, '')
    }
    this.lift = 0
    this.beta = G.DOCK
    this.striker = 1
    this.hold = 1
    this.marks = 1
    this.track = 0
    this.trackOk = 0
    this.trackErr = 0
    this.pulse = -9
    this.run = -1
    this.reach = LENGTH
    this.bar.alpha = 0
    this.bar.grow = 0
    this.bar.sweep = -1
    this.shut = 0
    this.fuse = 0
    this.shock.p = -1
    this.flash.p = -1
    this.draw()
  }

  setFigure(i: number, figure: string) {
    const e = this.els[i]
    if (e.ink.textContent !== figure) {
      e.ink.textContent = figure
      e.inkDeep.textContent = figure
    }
  }

  /** Ask for a redraw on the next tick. */
  mark = () => {
    this.dirty = true
  }

  /** Redraw if anything changed since the last frame. */
  tick = () => {
    if (this.dirty) this.draw()
  }

  /** A tile's angle right now, the run included (for timing a contact from outside). */
  angle(i: number) {
    return this.angles[i]
  }

  /** Where the top edge of tile `i` is in the world: the point that meets the next tile. */
  tip(i: number): [number, number, number] {
    return G.place(this.pose(i), TILE, TILE.t / 2, TILE.h, 0)
  }

  /** How much of a passing reading tile `i` feels right now (0 to 1). */
  private pass(i: number) {
    return clamp01(1 - Math.abs(this.pulse - (i + 1)) / 0.85)
  }

  private pose(i: number): G.Pose {
    const s = this.tiles[i]
    const ran = this.run >= 0 && i < this.reach ? this.angles[i] : 0
    const fall = ran + s.fall
    // a reading lifts each tile a little as it passes under it
    const pass = this.pass(i)
    return {
      x: G.homeX(i) + s.x,
      y: s.y + pass * pass * (3 - 2 * pass) * WAVE,
      z: s.z,
      yaw: s.yaw,
      fall: fall + (Math.PI / 2 - fall) * s.flat,
      roll: s.roll,
    }
  }

  /** The row's angles for this frame: one clock, the spacing between the tiles and which of them will not go over. */
  solve() {
    if (this.run < 0) {
      this.angles.fill(0)
      return
    }
    for (let i = 0; i < LENGTH; i++) {
      this.spacing[i] = i < LENGTH - 1 ? G.PITCH + this.tiles[i + 1].x - this.tiles[i].x : G.PITCH
      this.stand[i] = this.tiles[i].fall
    }
    G.chain(this.run, this.angles, this.spacing, this.reach, this.stand)
  }

  draw() {
    this.dirty = false
    const l = G.lens(G.mixCamera(G.CAM_ROW, G.CAM_FLAT, this.lift))
    this.solve()
    this.drawFloor(l)
    this.drawTiles(l)
    this.drawBar(l)
    this.drawStriker(l)
    this.drawFlash(l)
  }

  /* ------------------------------------------------------------------------------------------ slabs */
  private slab(e: Slab, f: G.Frame, size: { w: number; h: number; t: number }, ring: [number, number][]) {
    const { o, A, B, C } = f
    const ht = size.t / 2
    const pts: [number, number][] = []
    for (const [c, b] of ring) {
      const x = o[0] + c * C[0] + b * B[0]
      const y = o[1] + c * C[1] + b * B[1]
      pts.push([x - ht * A[0], y - ht * A[1]], [x + ht * A[0], y + ht * A[1]])
    }
    const d = G.pathOf(G.hull(pts))
    for (const h of e.hulls) h.setAttribute('d', d)
    e.face.setAttribute('transform', m6(C[0], C[1], -B[0], -B[1], o[0] - ht * A[0], o[1] - ht * A[1]))
    e.far?.setAttribute('transform', m6(C[0], C[1], -B[0], -B[1], o[0] + ht * A[0], o[1] + ht * A[1]))
    e.deep?.setAttribute('transform', m6(C[0], C[1], -B[0], -B[1], o[0] + ht * 0.5 * A[0], o[1] + ht * 0.5 * A[1]))
    const top = f.n[1] > 0.015
    const under = f.n[1] < -0.015
    const right = f.n[2] > 0.015
    const left = f.n[2] < -0.015
    show(e.wallT, top)
    show(e.wallB, under)
    show(e.wallR, right)
    show(e.wallL, left)
    if (top) e.wallT.setAttribute('transform', m6(C[0], C[1], A[0], A[1], o[0] + size.h * B[0], o[1] + size.h * B[1]))
    if (under) e.wallB.setAttribute('transform', m6(C[0], C[1], A[0], A[1], o[0], o[1]))
    if (right) e.wallR.setAttribute('transform', m6(A[0], A[1], -B[0], -B[1], o[0] + (size.w / 2) * C[0], o[1] + (size.w / 2) * C[1]))
    if (left) e.wallL.setAttribute('transform', m6(A[0], A[1], -B[0], -B[1], o[0] - (size.w / 2) * C[0], o[1] - (size.w / 2) * C[1]))
  }

  /** What a slab throws on the floor: its corners carried along the light. */
  private shadow(l: G.Lens, p: G.Pose, size: { w: number; h: number; t: number }, ring?: [number, number][]) {
    const pts: [number, number][] = []
    const cast = (a: number, b: number, c: number) => {
      const [x, y, z] = G.place(p, size, a, b, c)
      const q = G.project(l, x + LIGHT.x * y, 0, z + LIGHT.z * y)
      pts.push([q[0], q[1]])
    }
    for (const a of [-size.t / 2, size.t / 2]) {
      if (ring) for (const [c, b] of ring) cast(a, b, c)
      else for (const b of [0, size.h]) for (const c of [-size.w / 2, size.w / 2]) cast(a, b, c)
    }
    return G.pathOf(G.hull(pts))
  }

  private drawTiles(l: G.Lens) {
    const depths: [number, number][] = []
    for (let i = 0; i < LENGTH; i++) {
      const s = this.tiles[i]
      const e = this.els[i]
      const visible = s.alpha > 0.004
      show(e.group, visible)
      show(e.shade, visible)
      show(e.glow, visible)
      if (!visible) continue
      const p = this.pose(i)
      const f = G.frame(l, p, TILE)
      depths.push([f.depth, i])
      this.slab(e, f, TILE, this.ring)

      // a light travelling the line touches each tile as it passes
      const lit = Math.max(s.lit, this.pass(i) * 0.7)
      const seen = `${s.ok.toFixed(3)}|${s.err.toFixed(3)}|${s.set.toFixed(3)}|${lit.toFixed(3)}`
      if (seen !== e.seen) {
        e.seen = seen
        for (const el of [e.group, e.glow, e.mark] as SVGElement[]) {
          el.style.setProperty('--ok', s.ok.toFixed(3))
          el.style.setProperty('--err', s.err.toFixed(3))
          el.style.setProperty('--set', s.set.toFixed(3))
          el.style.setProperty('--lit', lit.toFixed(3))
        }
      }
      e.group.style.opacity = s.alpha.toFixed(3)
      e.ink.style.opacity = s.ink.toFixed(3)
      e.inkDeep.style.opacity = s.ink.toFixed(3)
      const cy = -TILE.h / 2
      e.pop.setAttribute('transform', `translate(0 ${(cy + s.inkY).toFixed(2)}) scale(${s.inkS.toFixed(4)}) translate(0 ${(-cy).toFixed(2)})`)

      const d = this.shadow(l, p, TILE)
      const near = 1 / (1 + p.y / 16)
      e.shade.setAttribute('d', d)
      e.shade.style.opacity = (s.alpha * near).toFixed(3)
      e.glow.setAttribute('d', d)
      e.glow.style.opacity = (s.alpha * near).toFixed(3)
    }
    const fuse = this.fuse.toFixed(3)
    if (fuse !== this.fused) {
      this.fused = fuse
      this.tilesGroup.style.setProperty('--fuse', fuse)
    }
    // far tiles first; a fallen tile lies on the next one, so the nearer one is always drawn later
    depths.sort((u, v) => u[0] - v[0])
    const order = depths.map((d) => d[1]).join('')
    if (order !== this.order) {
      this.order = order
      for (const [, i] of depths) this.tilesGroup.appendChild(this.els[i].group)
    }
  }

  private drawBar(l: G.Lens) {
    const b = this.barEls
    const on = this.bar.alpha > 0.004
    show(b.group, on)
    show(b.shade, on)
    show(b.glow, on)
    if (!on) return
    const g = this.bar.grow
    const size = { w: TILE.w + (G.BAR_W - TILE.w) * g, h: G.BAR_X1 - G.BAR_X0, t: TILE.t + (G.BAR_T - TILE.t) * g }
    const r = TILE.r + (size.w / 2 - TILE.r) * g
    const pose: G.Pose = { x: G.BAR_X0 - size.t / 2, y: 0, z: 0, yaw: 0, fall: Math.PI / 2, roll: 0 }
    const f = G.frame(l, pose, size)
    const ring = G.outline(size.w, size.h, r)
    this.slab(b, f, size, ring)
    for (const rect of [b.plate, b.clip]) {
      rect.setAttribute('x', (-size.w / 2).toFixed(2))
      rect.setAttribute('y', (-size.h).toFixed(2))
      rect.setAttribute('width', size.w.toFixed(2))
      rect.setAttribute('height', size.h.toFixed(2))
      rect.setAttribute('rx', r.toFixed(2))
    }
    b.rim.setAttribute('x', (-size.w / 2 + 0.8).toFixed(2))
    b.rim.setAttribute('y', (-size.h + 0.8).toFixed(2))
    b.rim.setAttribute('width', (size.w - 1.6).toFixed(2))
    b.rim.setAttribute('height', (size.h - 1.6).toFixed(2))
    b.rim.setAttribute('rx', Math.max(0, r - 0.8).toFixed(2))
    const ends = b.wallT.firstElementChild as SVGRectElement
    const base = b.wallB.firstElementChild as SVGRectElement
    for (const rect of [ends, base]) {
      rect.setAttribute('x', (-(size.w / 2 - r)).toFixed(2))
      rect.setAttribute('y', (-size.t / 2).toFixed(2))
      rect.setAttribute('width', Math.max(0, size.w - 2 * r).toFixed(2))
      rect.setAttribute('height', size.t.toFixed(2))
    }
    for (const wall of [b.wallL, b.wallR]) {
      const rect = wall.firstElementChild as SVGRectElement
      rect.setAttribute('x', (-size.t / 2).toFixed(2))
      rect.setAttribute('y', (-(size.h - r)).toFixed(2))
      rect.setAttribute('width', size.t.toFixed(2))
      rect.setAttribute('height', Math.max(0, size.h - 2 * r).toFixed(2))
    }
    // a band of light that runs the length of the bar once
    const band = 96
    const sweeping = this.bar.sweep >= 0 && this.bar.sweep <= 1
    show(b.sweep, sweeping)
    if (sweeping) {
      b.sweep.setAttribute('x', (-size.w / 2).toFixed(2))
      b.sweep.setAttribute('width', size.w.toFixed(2))
      b.sweep.setAttribute('y', (-this.bar.sweep * (size.h + band)).toFixed(2))
      b.sweep.setAttribute('height', String(band))
    }
    b.group.style.opacity = this.bar.alpha.toFixed(3)
    const d = this.shadow(l, pose, size, ring)
    b.shade.setAttribute('d', d)
    b.shade.style.opacity = (this.bar.alpha * 0.9).toFixed(3)
    b.glow.setAttribute('d', d)
    b.glow.style.opacity = this.bar.alpha.toFixed(3)
  }

  /* ------------------------------------------------------------------------------------------ floor */
  private ringOnFloor(l: G.Lens, x: number, z: number, radius: number, y = 0, steps = 30) {
    const pts: [number, number][] = []
    for (let k = 0; k < steps; k++) {
      const q = (k / steps) * Math.PI * 2
      const p = G.project(l, x + Math.cos(q) * radius, y, z + Math.sin(q) * radius)
      pts.push([p[0], p[1]])
    }
    return G.pathOf(pts)
  }

  private drawFloor(l: G.Lens) {
    const e = this.floorEls
    const a = G.CHANNEL.open
    const b = G.CHANNEL.shut
    const k = this.shut
    const x0 = a.x0 + (b.x0 - a.x0) * k
    const x1 = a.x1 + (b.x1 - a.x1) * k
    const half = a.half + (b.half - a.half) * k
    const depth = a.depth + (b.depth - a.depth) * k
    const ring = G.outline(x1 - x0, half * 2, half)
    const mid = (x0 + x1) / 2
    const at = (y: number) =>
      G.pathOf(
        ring.map(([c, v]) => {
          const p = G.project(l, mid + c, y, v - half)
          return [p[0], p[1]] as [number, number]
        }),
      )
    const rim = at(depth)
    e['well-rim'].setAttribute('d', rim)
    e['well-lip'].setAttribute('d', rim)
    e['well-clip'].setAttribute('d', rim)
    e['well-floor'].setAttribute('d', at(0))

    const marks = this.marks
    ;(e.marks as SVGElement).style.opacity = marks.toFixed(3)
    show(e.marks, marks > 0.004)
    if (marks > 0.004) {
      const foot = G.outline(TILE.t + 3, TILE.w + 3, 3.2)
      for (let i = 0; i < LENGTH; i++) {
        this.els[i].mark.setAttribute(
          'd',
          G.pathOf(
            foot.map(([c, v]) => {
              const p = G.project(l, G.homeX(i) + c, 0, v - (TILE.w + 3) / 2)
              return [p[0], p[1]] as [number, number]
            }),
          ),
        )
      }
      const start = G.homeX(0) - 15
      const along = (v: number) => (v < 1 ? start + Math.max(0, v) * (G.homeX(0) - start) : G.homeX(0) + (Math.min(v, LENGTH) - 1) * G.PITCH)
      const line = (from: number, to: number) => {
        const p = G.project(l, along(from), 0, 0)
        const q = G.project(l, along(to), 0, 0)
        return `M${p[0].toFixed(2)} ${p[1].toFixed(2)}L${q[0].toFixed(2)} ${q[1].toFixed(2)}`
      }
      const width = (l.zoom * 1.5).toFixed(2)
      e.track.setAttribute('d', line(0, LENGTH))
      e.track.style.strokeWidth = width
      const lines: [string, number, number][] = [
        ['track-lit', this.track, 1],
        ['track-ok', this.track * this.trackOk, this.trackOk > 0 ? 1 : 0],
        ['track-err', this.track, this.trackErr],
      ]
      for (const [name, upTo, alpha] of lines) {
        const on = upTo > 0.01 && alpha > 0.004
        show(e[name], on)
        if (!on) continue
        e[name].setAttribute('d', line(0, upTo))
        e[name].style.strokeWidth = width
        e[name].style.opacity = alpha.toFixed(3)
      }
      const pulsing = this.pulse > -1 && this.pulse < LENGTH + 0.6
      show(e['track-pulse'], pulsing)
      if (pulsing) {
        e['track-pulse'].setAttribute('d', line(Math.max(0, this.pulse - 0.55), Math.min(LENGTH, this.pulse + 0.1)))
        e['track-pulse'].style.strokeWidth = (l.zoom * 2.4).toFixed(2)
      }
    }

    for (let i = 0; i < LENGTH; i++) {
      const p = this.ripples[i]
      const el = this.els[i].ripple
      const on = p >= 0 && p < 1
      show(el, on)
      if (!on) continue
      el.setAttribute('d', this.ringOnFloor(l, G.homeX(i), 0, 10 + 26 * p))
      el.style.opacity = (Math.pow(1 - p, 1.6) * 0.9).toFixed(3)
      el.style.strokeWidth = (l.zoom * (1.6 - p)).toFixed(2)
    }
    const shock = e.shock
    const live = this.shock.p >= 0 && this.shock.p < 1
    show(shock, live)
    if (live) {
      const p = this.shock.p
      shock.setAttribute('d', this.ringOnFloor(l, this.shock.x, 0, 14 + this.shock.reach * p, 0, 44))
      shock.style.opacity = (Math.pow(1 - p, 1.8) * 0.7).toFixed(3)
      shock.style.strokeWidth = (l.zoom * (3.2 - 2.4 * p)).toFixed(2)
      if (shock.dataset.tone !== this.shock.tone) shock.dataset.tone = this.shock.tone
    }
  }

  /* ---------------------------------------------------------------------------------------- striker */
  private drawStriker(l: G.Lens) {
    const e = this.strikerEls
    const on = this.striker > 0.004
    show(e.group, on)
    show(e.ballShade, on)
    show(e.footShade, on)
    if (!on) return
    ;(e.group as SVGElement).style.opacity = this.striker.toFixed(3)
    const bx = G.PIVOT.x + G.ROD * Math.sin(this.beta)
    const by = G.PIVOT.y - G.ROD * Math.cos(this.beta)
    const foot = G.project(l, G.POST_X, 0, 0)
    const knee = G.project(l, G.POST_X, G.PIVOT.y - 7, 0)
    const top = G.project(l, G.POST_X, G.PIVOT.y, 0)
    const arm = G.project(l, G.POST_X + 7, G.PIVOT.y, 0)
    const pin = G.project(l, G.PIVOT.x, G.PIVOT.y, 0)
    const ball = G.project(l, bx, by, 0)
    const s = foot[2]
    const n = (v: number) => v.toFixed(2)
    const stand = `M${n(foot[0])} ${n(foot[1])}L${n(knee[0])} ${n(knee[1])}Q${n(top[0])} ${n(top[1])} ${n(arm[0])} ${n(arm[1])}L${n(pin[0])} ${n(pin[1])}`
    e.stand.setAttribute('d', stand)
    e.stand.style.strokeWidth = n(3.6 * s)
    e['stand-mid'].setAttribute('d', stand)
    e['stand-mid'].style.strokeWidth = n(2.1 * s)
    // the highlight sits a little toward the light
    e['stand-hi'].setAttribute('d', stand)
    e['stand-hi'].setAttribute('transform', `translate(${n(-0.55 * s)} ${n(-0.35 * s)})`)
    e['stand-hi'].style.strokeWidth = n(0.7 * s)
    e.foot.setAttribute('d', this.ringOnFloor(l, G.POST_X, 0, 6.4, 0.2, 22))

    const grab = G.project(l, G.POST_X + G.POST_R, G.CATCH_Y, 0)
    for (const name of ['catch', 'catch-glow']) {
      e[name].setAttribute('cx', n(grab[0]))
      e[name].setAttribute('cy', n(grab[1]))
    }
    e.catch.setAttribute('r', n(2.5 * s))
    e['catch-glow'].setAttribute('r', n(7 * s))
    e.catch.style.setProperty('--hold', this.hold.toFixed(3))
    e['catch-glow'].style.opacity = (this.hold * 0.55).toFixed(3)

    for (const name of ['rod', 'rod-hi']) {
      e[name].setAttribute('x1', n(pin[0]))
      e[name].setAttribute('y1', n(pin[1]))
      e[name].setAttribute('x2', n(ball[0]))
      e[name].setAttribute('y2', n(ball[1]))
    }
    e.rod.style.strokeWidth = n(1.25 * s)
    e['rod-hi'].style.strokeWidth = n(0.45 * s)
    e['rod-hi'].setAttribute('transform', `translate(${n(-0.3 * s)} ${n(-0.2 * s)})`)
    e.pin.setAttribute('cx', n(pin[0]))
    e.pin.setAttribute('cy', n(pin[1]))
    e.pin.setAttribute('r', n(2.3 * s))

    const r = G.BALL_R * ball[2]
    for (const name of ['ball', 'ball-bounce']) {
      e[name].setAttribute('cx', n(ball[0]))
      e[name].setAttribute('cy', n(ball[1]))
      e[name].setAttribute('r', n(r))
    }
    e['ball-hi'].setAttribute('cx', n(ball[0] - r * 0.3))
    e['ball-hi'].setAttribute('cy', n(ball[1] - r * 0.42))
    e['ball-hi'].setAttribute('rx', n(r * 0.3))
    e['ball-hi'].setAttribute('ry', n(r * 0.17))
    e['ball-hi'].setAttribute('transform', `rotate(-28 ${n(ball[0] - r * 0.3)} ${n(ball[1] - r * 0.42)})`)
    // the first tile's colour shows in the steel
    const first = this.tiles[0]
    const tint = `${first.ok.toFixed(2)}|${first.err.toFixed(2)}`
    if (tint !== this.tint) {
      this.tint = tint
      const svg = (e.group as SVGGElement).ownerSVGElement!
      svg.style.setProperty('--near-ok', first.ok.toFixed(2))
      svg.style.setProperty('--near-err', first.err.toFixed(2))
    }

    e.ballShade.setAttribute('d', this.ringOnFloor(l, bx + LIGHT.x * by, LIGHT.z * by, G.BALL_R * 1.05, 0, 20))
    ;(e.ballShade as SVGElement).style.opacity = ((this.striker * 0.75) / (1 + by / 26)).toFixed(3)
    e.footShade.setAttribute('d', this.ringOnFloor(l, G.POST_X + 1.5, 3, 7.5, 0, 20))
    ;(e.footShade as SVGElement).style.opacity = (this.striker * 0.7).toFixed(3)
  }

  /* ------------------------------------------------------------------------------------------- fx */
  private drawFlash(l: G.Lens) {
    const fl = this.flashEl
    const lit = this.flash.p >= 0 && this.flash.p < 1
    show(fl, lit)
    if (lit) {
      const p = this.flash.p
      const at = G.project(l, this.flash.x, this.flash.y, this.flash.z)
      fl.setAttribute('cx', at[0].toFixed(2))
      fl.setAttribute('cy', at[1].toFixed(2))
      fl.setAttribute('r', ((5 + 26 * Math.sqrt(p)) * this.flash.size * at[2]).toFixed(2))
      fl.style.opacity = Math.pow(1 - p, 1.5).toFixed(3)
      if (fl.dataset.tone !== this.flash.tone) {
        fl.dataset.tone = this.flash.tone
        fl.setAttribute('fill', this.fills[this.flash.tone])
      }
    }
  }
}
