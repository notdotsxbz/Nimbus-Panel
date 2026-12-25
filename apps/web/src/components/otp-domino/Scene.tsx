import { LENGTH, TILE, VIEW } from './layout'

const { w, h, t, r } = TILE
/** Size of a figure on its tile and where its baseline sits (face units: 0 is the base, −h the top). */
const INK = 33
const INK_Y = -h / 2 + INK * 0.355

const tiles = Array.from({ length: LENGTH }, (_, k) => LENGTH - 1 - k)

/**
 * The picture, as one SVG. Everything here is a fixed set of shapes in their own flat coordinates; the rig places
 * each one on the view every frame (a matrix per face, a path per outline). Nothing in this file moves by itself.
 */
export function Scene({ id }: { id: string }) {
  return (
    <svg className="dmn-scene" viewBox={`0 0 ${VIEW.w} ${VIEW.h}`} width={VIEW.w} height={VIEW.h} aria-hidden focusable="false">
      <defs>
        <linearGradient id={`${id}-glass`} gradientUnits="userSpaceOnUse" x1="0" y1={-h} x2="0" y2="0">
          <stop offset="0" className="dmn-glass-a" />
          <stop offset="0.5" className="dmn-glass-b" />
          <stop offset="1" className="dmn-glass-c" />
        </linearGradient>
        <linearGradient id={`${id}-ok`} gradientUnits="userSpaceOnUse" x1="0" y1={-h} x2="0" y2="0">
          <stop offset="0" className="dmn-ok-a" />
          <stop offset="1" className="dmn-ok-b" />
        </linearGradient>
        <linearGradient id={`${id}-err`} gradientUnits="userSpaceOnUse" x1="0" y1={-h} x2="0" y2="0">
          <stop offset="0" className="dmn-err-a" />
          <stop offset="1" className="dmn-err-b" />
        </linearGradient>
        <linearGradient id={`${id}-sheen`} gradientUnits="userSpaceOnUse" x1={-w / 2} y1={-h} x2={w / 2} y2={-h * 0.3}>
          <stop offset="0.3" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.47" stopColor="#fff" stopOpacity="0.62" />
          <stop offset="0.58" stopColor="#fff" stopOpacity="0.14" />
          <stop offset="0.7" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={`${id}-bar`} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" className="dmn-bar-a" />
          <stop offset="0.55" className="dmn-bar-b" />
          <stop offset="1" className="dmn-bar-c" />
        </linearGradient>
        <linearGradient id={`${id}-sweep`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <radialGradient id={`${id}-ball`} cx="0.36" cy="0.3" r="0.78">
          <stop offset="0" className="dmn-ball-a" />
          <stop offset="0.3" className="dmn-ball-b" />
          <stop offset="0.58" className="dmn-ball-c" />
          <stop offset="0.82" className="dmn-ball-d" />
          <stop offset="1" className="dmn-ball-e" />
        </radialGradient>
        <radialGradient id={`${id}-bounce`} cx="0.58" cy="0.9" r="0.5">
          <stop offset="0" className="dmn-bounce-a" />
          <stop offset="1" className="dmn-bounce-b" />
        </radialGradient>
        <radialGradient id={`${id}-flash-idle`}>
          <stop offset="0" stopColor="#fff" stopOpacity="1" />
          <stop offset="0.3" className="dmn-flash-idle" stopOpacity="0.6" />
          <stop offset="1" className="dmn-flash-idle" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-flash-ok`}>
          <stop offset="0" stopColor="#fff" stopOpacity="1" />
          <stop offset="0.3" className="dmn-flash-ok" stopOpacity="0.6" />
          <stop offset="1" className="dmn-flash-ok" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-flash-err`}>
          <stop offset="0" stopColor="#fff" stopOpacity="1" />
          <stop offset="0.3" className="dmn-flash-err" stopOpacity="0.6" />
          <stop offset="1" className="dmn-flash-err" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${id}-halo`}>
          <stop offset="0" className="dmn-halo" stopOpacity="0.9" />
          <stop offset="1" className="dmn-halo" stopOpacity="0" />
        </radialGradient>
        <filter id={`${id}-soft`} filterUnits="userSpaceOnUse" x="-60" y="-60" width={VIEW.w + 120} height={VIEW.h + 120}>
          <feGaussianBlur stdDeviation="2.6" />
        </filter>
        <filter id={`${id}-wide`} filterUnits="userSpaceOnUse" x="-80" y="-80" width={VIEW.w + 160} height={VIEW.h + 160}>
          <feGaussianBlur stdDeviation="7.5" />
        </filter>
        <clipPath id={`${id}-well`}>
          <path data-part="well-clip" />
        </clipPath>
        <clipPath id={`${id}-plate`}>
          <rect data-part="bar-clip" />
        </clipPath>
      </defs>

      {/* the channel in the card, its marks and the line the run follows */}
      <g data-part="floor">
        <path data-part="well-lip" className="dmn-well-lip" />
        <path data-part="well-rim" className="dmn-well-rim" />
        <g clipPath={`url(#${id}-well)`}>
          <path data-part="well-floor" className="dmn-well-floor" />
          <g data-part="marks">
            {tiles.map((i) => (
              <path key={i} data-part="mark" data-i={i} className="dmn-mark" />
            ))}
            <path data-part="track" className="dmn-track" />
            <path data-part="track-lit" className="dmn-track-lit" />
            <path data-part="track-ok" className="dmn-track-ok" />
            <path data-part="track-err" className="dmn-track-err" />
            <path data-part="track-pulse" className="dmn-track-pulse" />
          </g>
        </g>
        {tiles.map((i) => (
          <path key={i} data-part="ripple" data-i={i} className="dmn-ripple" />
        ))}
        <path data-part="shock" className="dmn-shock" />
      </g>

      {/* what the glass throws on the card: a soft shadow and a pool of its own colour */}
      <g filter={`url(#${id}-wide)`}>
        {tiles.map((i) => (
          <path key={i} data-part="glow" data-i={i} className="dmn-glow" />
        ))}
        <path data-part="bar-glow" className="dmn-bar-glow" />
      </g>
      <g filter={`url(#${id}-soft)`}>
        {tiles.map((i) => (
          <path key={i} data-part="shade" data-i={i} className="dmn-shade" />
        ))}
        <path data-part="bar-shade" className="dmn-shade" />
        <path data-part="ball-shade" className="dmn-shade" />
        <path data-part="foot-shade" className="dmn-shade" />
      </g>

      {/* the row once it has fallen: one slab */}
      <g data-part="bar" className="dmn-bar">
        <path data-k="hull" className="dmn-bar-body" />
        <g data-k="wall-b">
          <rect className="dmn-bar-side" />
        </g>
        <g data-k="wall-t">
          <rect className="dmn-bar-side" />
        </g>
        <g data-k="wall-l">
          <rect className="dmn-bar-edge" />
        </g>
        <g data-k="wall-r">
          <rect className="dmn-bar-edge" />
        </g>
        <g data-k="face">
          <rect data-k="plate" className="dmn-bar-face" fill={`url(#${id}-bar)`} />
          <rect data-k="sweep" className="dmn-bar-sweep" fill={`url(#${id}-sweep)`} clipPath={`url(#${id}-plate)`} />
          <rect data-k="rim" className="dmn-bar-rim" />
        </g>
      </g>

      {/* the six tiles, far one first */}
      <g data-part="tiles">
        {tiles.map((i) => (
          <g key={i} data-part="tile" data-i={i} className="dmn-tile">
            <path data-k="hull" className="dmn-body" />
            <path data-k="hull-ok" className="dmn-body-ok" />
            <path data-k="hull-err" className="dmn-body-err" />
            <g data-k="far">
              <rect className="dmn-far" x={-w / 2} y={-h} width={w} height={h} rx={r} />
            </g>
            <g data-k="wall-b">
              <rect className="dmn-wall-under" x={-(w / 2 - r)} y={-t / 2} width={w - 2 * r} height={t} />
            </g>
            <g data-k="wall-t">
              <rect className="dmn-wall-top" x={-(w / 2 - r)} y={-t / 2} width={w - 2 * r} height={t} />
            </g>
            <g data-k="wall-l">
              <rect className="dmn-wall-side" x={-t / 2} y={-(h - r)} width={t} height={h - 2 * r} />
            </g>
            <g data-k="wall-r">
              <rect className="dmn-wall-side" x={-t / 2} y={-(h - r)} width={t} height={h - 2 * r} />
            </g>
            <g data-k="deep">
              <text data-k="ink-deep" className="dmn-ink-deep" x="0" y={INK_Y} fontSize={INK} textAnchor="middle" />
            </g>
            <g data-k="face">
              <rect className="dmn-glass" x={-w / 2} y={-h} width={w} height={h} rx={r} fill={`url(#${id}-glass)`} />
              <rect className="dmn-tone-ok" x={-w / 2} y={-h} width={w} height={h} rx={r} fill={`url(#${id}-ok)`} />
              <rect className="dmn-tone-err" x={-w / 2} y={-h} width={w} height={h} rx={r} fill={`url(#${id}-err)`} />
              <rect className="dmn-lit" x={-w / 2} y={-h} width={w} height={h} rx={r} />
              <rect className="dmn-sheen" x={-w / 2} y={-h} width={w} height={h} rx={r} fill={`url(#${id}-sheen)`} />
              <rect className="dmn-rim" x={-w / 2 + 0.7} y={-h + 0.7} width={w - 1.4} height={h - 1.4} rx={r - 0.7} />
              <rect className="dmn-edge" x={-w / 2} y={-h} width={w} height={h} rx={r} />
              <g data-k="ink-pop">
                <text data-k="ink" className="dmn-ink" x="0" y={INK_Y} fontSize={INK} textAnchor="middle" />
              </g>
            </g>
          </g>
        ))}
      </g>

      {/* the striker: a bent post, a rod and a steel ball */}
      <g data-part="striker" className="dmn-striker">
        <path data-k="foot" className="dmn-foot" />
        <path data-k="stand" className="dmn-steel-dark" />
        <path data-k="stand-mid" className="dmn-steel-mid" />
        <path data-k="stand-hi" className="dmn-steel-hi" />
        <circle data-k="catch-glow" className="dmn-catch-glow" fill={`url(#${id}-halo)`} />
        <circle data-k="catch" className="dmn-catch" />
        <line data-k="rod" className="dmn-rod" />
        <line data-k="rod-hi" className="dmn-rod-hi" />
        <circle data-k="pin" className="dmn-pin" />
        <circle data-k="ball" className="dmn-ball" fill={`url(#${id}-ball)`} />
        <circle data-k="ball-bounce" className="dmn-ball-bounce" fill={`url(#${id}-bounce)`} />
        <ellipse data-k="ball-hi" className="dmn-ball-hi" />
      </g>

      {/* contact: a flash where things meet */}
      <g data-part="fx">
        <circle data-part="flash" data-base={id} className="dmn-flash" fill={`url(#${id}-flash-idle)`} />
      </g>
    </svg>
  )
}
