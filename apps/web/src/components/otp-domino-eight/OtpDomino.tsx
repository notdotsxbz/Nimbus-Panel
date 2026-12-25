import './otp-domino.css'
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import gsap from 'gsap'
import { Scene } from './Scene'
import { Rig } from './rig'
import * as C from './choreography'
import { Swap } from './Swap'
import { BAR_W, BAR_X0, BAR_X1, CAM_FLAT, LENGTH } from './layout'
import { SPRINGS, springDuration, springEase } from './spring'
import { MAX_ATTEMPTS, resendCode, resetCodeService, verifyCode, type VerifyResult } from './service'
import { play, preload, type SoundName } from './sound'

export interface OtpDominoHandle {
  focus(): void
  typeDigit(digit: string): void
  backspace(): void
  /** Paste a code (separators are ignored): the figures go in one after another. */
  paste(text: string): void
  submit(): void
  reset(): void
}

export interface OtpDominoProps {
  ref?: Ref<OtpDominoHandle>
  theme?: 'light' | 'dark'
  /** The tint of the glass while a code is entered and checked. */
  accent?: string
  /** Where the code was sent, shown under the title. */
  destination?: string
  /** Seconds before a new code can be requested. */
  resendAfter?: number
  /** Tries a code gets. */
  attempts?: number
  autoFocus?: boolean
  sound?: boolean
  showResend?: boolean
  verify?: (code: string) => Promise<VerifyResult>
  resend?: () => Promise<void>
  /** Fires the moment the server answers. */
  onResult?: (result: VerifyResult) => void
  /** Fires as the last tile lands ('success') or the first tile is stopped ('error'): play a haptic here. */
  onFeedback?: (kind: 'success' | 'error') => void
  /** Fires once the row is a button: navigate from here, so the animation is never cut off. */
  onVerified?: (code: string) => void
  /** The button the row becomes. Without it, pressing it starts over. */
  onContinue?: () => void
}

type Stage = 'entry' | 'checking' | 'verified' | 'locked'
type Notice =
  | { kind: 'none' }
  | { kind: 'checking' }
  | { kind: 'wrong'; code: string; left: number }
  | { kind: 'locked' }
  | { kind: 'offline' }
  | { kind: 'sending' }
  | { kind: 'sent' }
  | { kind: 'resendFailed' }

/** Any CSS colour → #rrggbb. Falls back to the default blue. */
function toHex(color: string, fallback = '#4C7DFF') {
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return color
  if (typeof document === 'undefined') return fallback
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return fallback
  const probe = '#010203'
  ctx.fillStyle = probe
  ctx.fillStyle = color
  const v = String(ctx.fillStyle)
  if (v === probe) return fallback
  if (v.startsWith('#')) return v
  const n = v.match(/\d+(\.\d+)?/g)
  return n && n.length >= 3 ? '#' + n.slice(0, 3).map((c) => Math.round(Number(c)).toString(16).padStart(2, '0')).join('') : fallback
}

/** The code inside pasted text: "Your code is 482 916" → 482916; otherwise every digit, in order. */
function extractCode(text: string) {
  const grouped = text.match(/(?<!\d)(\d{3})[\s-]?(\d{3})(?!\d)/)
  return grouped ? grouped[1] + grouped[2] : text.replace(/\D/g, '')
}

function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)'
  const [reduce, setReduce] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches)
  useEffect(() => {
    const m = window.matchMedia?.(query)
    if (!m) return
    const on = () => setReduce(m.matches)
    m.addEventListener('change', on)
    return () => m.removeEventListener('change', on)
  }, [])
  return reduce
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
const NOTES = ['note-1', 'note-2', 'note-3', 'note-4', 'note-5', 'note-6', 'note-7', 'note-8'] as const
const DROPS = ['drop-1', 'drop-2', 'drop-3', 'drop-4', 'drop-5', 'drop-6', 'drop-7', 'drop-8'] as const
const CLACKS = ['clack-1', 'clack-2', 'clack-3', 'clack-4', 'clack-5', 'clack-6', 'clack-7', 'clack-8'] as const

/** Where the fallen row lies once the camera looks straight down: the button's place in the picture. */
const BUTTON = {
  left: CAM_FLAT.cx - ((BAR_X1 - BAR_X0) * CAM_FLAT.zoom) / 2,
  top: CAM_FLAT.cy - (BAR_W * CAM_FLAT.zoom) / 2,
  width: (BAR_X1 - BAR_X0) * CAM_FLAT.zoom,
  height: BAR_W * CAM_FLAT.zoom,
}

export function OtpDomino({
  ref,
  theme = 'light',
  accent = '#4C7DFF',
  destination = '+91 98••• ••821',
  resendAfter = 30,
  attempts = MAX_ATTEMPTS,
  autoFocus = false,
  sound = false,
  showResend = true,
  verify = verifyCode,
  resend = resendCode,
  onResult,
  onFeedback,
  onVerified,
  onContinue,
}: OtpDominoProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '')
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const rig = useRef<Rig | null>(null)
  const reduce = useReducedMotion()

  const [code, setCode] = useState('')
  const [stage, setStage] = useState<Stage>('entry')
  const [notice, setNotice] = useState<Notice>({ kind: 'none' })
  const [left, setLeft] = useState(attempts)
  const [verified, setVerified] = useState(false)
  const [denied, setDenied] = useState(false)
  const [done, setDone] = useState(false)
  const [focused, setFocused] = useState(false)
  const [announce, setAnnounce] = useState('')
  const [secondsLeft, setSecondsLeft] = useState(resendAfter)

  const codeRef = useRef('')
  const stageRef = useRef<Stage>('entry')
  const leftRef = useRef(attempts)
  const focusedRef = useRef(false)
  /** Typed on a real keyboard: then focus follows the flow to the button; taps and paste keep it calm. */
  const keyboardRef = useRef(false)
  const runRef = useRef(0)
  const busyUntil = useRef(0)
  const live = useRef<gsap.core.Animation[]>([])
  const deadline = useRef(0)
  const sendingRef = useRef(false)
  const [sending, setSending] = useState(false)
  /** Focus the input once React has re-enabled it (a disabled input cannot take focus). */
  const focusAfterCommit = useRef(false)
  const soundRef = useRef(sound)
  soundRef.current = sound

  const tint = useMemo(() => toHex(accent), [accent])

  const now = () => gsap.globalTimeline.time()
  const track = <T extends gsap.core.Animation>(a: T) => {
    live.current.push(a)
    if (live.current.length > 120) live.current = live.current.filter((x) => x.isActive() || x.progress() < 1)
    return a
  }
  const at = (time: number, fn: () => void) => track(gsap.timeline().call(fn, [], Math.max(0, time - now())))
  const sfx = (name: SoundName, volume = 1) => {
    if (soundRef.current) play(name, volume)
  }
  const setStageNow = (s: Stage) => {
    stageRef.current = s
    setStage(s)
  }
  const setLeftNow = (n: number) => {
    leftRef.current = n
    setLeft(n)
  }
  const parts = (name: string) => Array.from(rootRef.current?.querySelectorAll<HTMLElement>(`[data-part="${name}"]`) ?? [])

  /** Everything outside the picture back to its resting look. */
  function restHtml() {
    const html = ['actions', 'pool', 'cta-label', 'cta-go', 'cta-tick', 'stage'].flatMap(parts)
    gsap.killTweensOf(html)
    gsap.set(html, { clearProps: 'all' })
    gsap.set(parts('tick'), { attr: { 'stroke-dashoffset': 1 } })
    const card = rootRef.current
    if (card) {
      gsap.killTweensOf(card)
      gsap.set(card, { clearProps: 'height,transform' })
    }
  }

  /**
   * The card closes round its button: top and bottom edges come in by the same amount while the picture is moved
   * the other way, so the button itself stays exactly where the row left it.
   */
  function closeCard() {
    const by = (CARD_H - CLOSED_H) / 2
    const vars = { duration: reduce ? 0.01 : 0.7, ease: 'power3.inOut' }
    gsap.to(rootRef.current, { height: CLOSED_H, y: by, ...vars })
    gsap.to(parts('stage'), { y: -by, ...vars })
  }

  /* ------------------------------------------------------------------ mount */
  useLayoutEffect(() => {
    const r = new Rig(rootRef.current!)
    rig.current = r
    r.rest()
    restHtml()
    gsap.ticker.add(r.tick)
    // the mock keeps its attempts in module state: every fresh mount starts with all of them
    if (verify === verifyCode) resetCodeService()
    return () => {
      // a request still in flight must not call back into an unmounted card
      runRef.current++
      gsap.ticker.remove(r.tick)
      live.current.forEach((a) => a.kill())
      live.current = []
      gsap.killTweensOf([r, r.bar, r.flash, r.shock, r.ripples, ...r.tiles])
      rig.current = null
    }
  }, [])

  useLayoutEffect(() => {
    if (focusAfterCommit.current && stage === 'entry') {
      focusAfterCommit.current = false
      focusInput()
    }
  }, [stage])

  useEffect(() => {
    if (sound) preload()
  }, [sound])

  useEffect(() => {
    if (autoFocus) focusInput()
  }, [])

  /* -------------------------------------------------------------- countdown */
  const restartCountdown = () => {
    deadline.current = Date.now() + resendAfter * 1000
    setSecondsLeft(resendAfter)
  }
  useEffect(() => {
    restartCountdown()
    const id = window.setInterval(() => {
      const s = Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000))
      setSecondsLeft((prev) => (prev === s ? prev : s))
    }, 200)
    return () => window.clearInterval(id)
  }, [resendAfter])

  /* ----------------------------------------------------------------- focus */
  function setFocus(on: boolean) {
    focusedRef.current = on
    setFocused(on)
  }

  function focusInput() {
    if (stageRef.current !== 'entry') return
    setFocus(true)
    inputRef.current?.focus({ preventScroll: true })
  }

  /** Paste and Resend belong to typing: they step back while the row runs. */
  function showActions(on: boolean) {
    gsap.to(parts('actions'), { opacity: on ? 1 : 0, duration: on ? 0.25 : 0.16, ease: 'power1.out', overwrite: 'auto' })
  }

  /* --------------------------------------------------------------- the code */
  function apply(raw: string, opts: { run?: boolean } = {}) {
    if (stageRef.current !== 'entry') return
    const r = rig.current
    if (!r) return
    const next = raw.replace(/\D/g, '').slice(0, LENGTH)
    const prev = codeRef.current
    if (next === prev) return

    let same = 0
    while (same < prev.length && same < next.length && prev[same] === next[same]) same++
    const run = opts.run ?? next.length - prev.length > 1

    // figures that are gone: their tiles let go of the line, last one first
    for (let i = prev.length - 1; i >= same; i--) track(C.unsetTile(r, i, reduce))
    if (prev.length > same) sfx(DROPS[Math.min(same, LENGTH - 1)], 0.8)
    // new figures: at once for a key, one after another for a pasted code
    const wait = prev.length > same ? 0.12 : 0
    for (let i = same; i < next.length; i++) {
      const delay = wait + (run ? (i - same) * C.PASTE_GAP : 0)
      const figure = next[i]
      at(now() + delay, () => {
        r.setFigure(i, figure)
        sfx(NOTES[i])
      })
      track(C.setTile(r, i, delay, reduce))
      if (!reduce) at(now() + delay + C.TOUCH, () => sfx('tick', 0.55))
    }
    busyUntil.current = now() + wait + C.arrival(run && next.length - same > 1)

    codeRef.current = next
    setCode(next)
    setNotice((n) => (n.kind === 'wrong' || n.kind === 'offline' || n.kind === 'sent' || n.kind === 'resendFailed' ? { kind: 'none' } : n))
    if (next.length === LENGTH) void submit()
  }

  async function submit() {
    const r = rig.current
    const current = codeRef.current
    if (!r || current.length < LENGTH || stageRef.current !== 'entry') return
    const run = ++runRef.current
    const hadFocus = focusedRef.current
    setStageNow('checking')
    showActions(false)
    // the field lets go while the row runs: on a phone the keyboard leaves
    at(now() + 0.12, () => run === runRef.current && inputRef.current?.blur())

    let answered = false
    let result: VerifyResult | null = null
    let tries = 0

    /** The answer is shown at the end of a reading, so every reading plays out whole. */
    const present = () => {
      if (!result) {
        // no answer (network): the code stays where it is, offer a retry
        setStageNow('entry')
        setNotice({ kind: 'offline' })
        setAnnounce('Couldn’t check the code. Try again.')
        showActions(true)
        if (hadFocus) focusInput()
        return
      }

      if (result.ok) {
        setStageNow('verified')
        track(
          C.success(
            r,
            {
              onRelease: () => {
                sfx('tick')
                sfx('whoosh', 0.7)
              },
              onStrike: () => sfx('strike'),
              onClack: (i) => {
                if (i > 0) sfx(CLACKS[i])
                sfx(NOTES[i], 0.55)
              },
              onLand: () => {
                sfx('thud')
                feedback('success')
                setVerified(true)
                setNotice({ kind: 'none' })
                setAnnounce('Code verified.')
              },
              onFuse: () => {
                sfx('bloom', 0.8)
                sfx('land', 0.7)
                gsap.to(parts('pool'), { opacity: 1, duration: 0.6, ease: 'power1.out' })
                closeCard()
              },
              onButton: () => {
                sfx('note-home')
                setDone(true)
                const rise = springEase(SPRINGS.rise)
                const riseT = springDuration(SPRINGS.rise)
                gsap.fromTo(parts('cta-label'), { opacity: 0 }, { opacity: 1, duration: 0.2, ease: 'power1.out' })
                gsap.fromTo(parts('cta-tick'), { opacity: 0 }, { opacity: 1, duration: 0.12, ease: 'power1.out' })
                gsap.fromTo(parts('cta-go'), { opacity: 0 }, { opacity: 1, duration: 0.25, ease: 'power1.out', delay: 0.3 })
                if (!reduce) {
                  gsap.fromTo(parts('cta-label'), { y: 9 }, { y: 0, duration: riseT, ease: rise })
                  gsap.fromTo(parts('cta-go'), { x: -10 }, { x: 0, duration: riseT, ease: rise, delay: 0.3 })
                }
                gsap.fromTo(parts('tick'), { attr: { 'stroke-dashoffset': 1 } }, { attr: { 'stroke-dashoffset': 0 }, duration: reduce ? 0.01 : 0.42, ease: 'power2.inOut', delay: 0.06 })
              },
              onDone: () => {
                if (keyboardRef.current) buttonRef.current?.focus({ preventScroll: true })
                onVerified?.(current)
              },
            },
            reduce,
          ),
        )
        return
      }

      // wrong code: the value is gone and the try is spent now; the row shows it when the first tile stops
      const remaining = Math.max(0, result.attemptsLeft)
      codeRef.current = ''
      setCode('')
      track(
        C.failure(
          r,
          {
            onRelease: () => {
              sfx('tick')
              sfx('whoosh', 0.7)
            },
            onStrike: () => sfx('strike'),
            onStop: () => {
              sfx('clunk')
              sfx('no')
              feedback('error')
              setDenied(true)
              setNotice(remaining > 0 ? { kind: 'wrong', code: current, left: remaining } : { kind: 'locked' })
              setAnnounce(remaining > 0 ? `Incorrect code. ${remaining} ${remaining === 1 ? 'try' : 'tries'} left.` : 'Too many tries. Get a new code.')
            },
            onDock: () => sfx('tick', 0.8),
            onReturn: () => sfx('whoosh', 0.4),
            onStand: () => sfx('clack-1', 0.45),
            onDrop: (i) => sfx(DROPS[i], 0.7),
            onCleared: () => {
              for (let i = 0; i < LENGTH; i++) r.setFigure(i, '')
              setLeftNow(remaining)
            },
            onReady: () => {
              setDenied(false)
              setStageNow(remaining > 0 ? 'entry' : 'locked')
              showActions(true)
              if (remaining > 0 && hadFocus) focusAfterCommit.current = true
            },
          },
          reduce,
        ),
      )
    }

    // waiting: once the last tile is set down, a reading on every beat until the answer is there
    const beat = () => {
      if (run !== runRef.current) return
      if (answered && tries > 0) {
        present()
        return
      }
      if (tries === 0) {
        // the status changes with the first reading, once the last tile is down
        setNotice({ kind: 'checking' })
        setAnnounce('Checking the code')
      }
      tries++
      track(C.reading(r, reduce))
      if (!reduce) sfx('tick', 0.3)
      at(now() + C.TRY, beat)
    }
    at(Math.max(now(), busyUntil.current), beat)

    try {
      result = await verify(current)
    } catch {
      result = null
    }
    if (run !== runRef.current) return
    answered = true
    if (result) {
      try {
        onResult?.(result)
      } catch (err) {
        console.error(err)
      }
    }
  }

  function feedback(kind: 'success' | 'error') {
    try {
      onFeedback?.(kind)
    } catch (err) {
      console.error(err)
    }
  }

  /* ---------------------------------------------------------------- actions */
  async function pasteFromClipboard() {
    try {
      const text = await navigator.clipboard.readText()
      pasteText(text)
    } catch {
      focusInput()
    }
  }

  function pasteText(text: string) {
    const digits = extractCode(text)
    if (!focusedRef.current) focusInput()
    apply(digits.length >= LENGTH ? digits : codeRef.current + digits, { run: true })
  }

  async function doResend() {
    if (sendingRef.current || secondsLeft > 0 || stageRef.current === 'verified' || stageRef.current === 'checking') return
    sendingRef.current = true
    setSending(true)
    const run = runRef.current
    setNotice({ kind: 'sending' })
    let sent = true
    try {
      await resend()
    } catch {
      sent = false
    } finally {
      sendingRef.current = false
      setSending(false)
    }
    // a code submitted (or a reset) meanwhile owns the status line now
    if (run !== runRef.current) {
      if (sent) restartCountdown()
      return
    }
    if (!sent) {
      setNotice({ kind: 'resendFailed' })
      setAnnounce('Couldn’t send a new code. Try again.')
      return
    }
    restartCountdown()
    setNotice({ kind: 'sent' })
    setAnnounce('New code sent')
    // a new code comes with all its tries
    if (leftRef.current !== attempts) setLeftNow(attempts)
    if (stageRef.current === 'locked') {
      focusAfterCommit.current = true
      setStageNow('entry')
    }
  }

  function reset(opts: { refocus?: boolean } = {}) {
    runRef.current++
    live.current.forEach((a) => a.kill())
    live.current = []
    const r = rig.current
    if (r) {
      gsap.killTweensOf([r, r.bar, r.flash, r.shock, r.ripples, ...r.tiles])
      r.rest()
    }
    restHtml()
    busyUntil.current = 0
    codeRef.current = ''
    setCode('')
    setStageNow('entry')
    setNotice({ kind: 'none' })
    setLeftNow(attempts)
    setVerified(false)
    setDenied(false)
    setDone(false)
    setAnnounce('')
    if (verify === verifyCode) resetCodeService()
    restartCountdown()
    // the active tile only shows for an input that really has focus (or gets it back once React re-enables it)
    setFocus(document.activeElement === inputRef.current)
    if (opts.refocus) focusAfterCommit.current = true
  }

  useImperativeHandle(ref, () => ({
    focus: focusInput,
    typeDigit: (d) => {
      if (!focusedRef.current) focusInput()
      apply(codeRef.current + d)
    },
    backspace: () => apply(codeRef.current.slice(0, -1)),
    paste: pasteText,
    submit: () => void submit(),
    reset: () => reset(),
  }))

  /* ------------------------------------------------------------------- copy */
  const tries = (n: number) => `${n} ${n === 1 ? 'try' : 'tries'} left`
  let noticeKey: string = notice.kind
  let noticeNode: ReactNode = (
    <>
      Sent to <span className="dmn__dest">{destination}</span>
    </>
  )
  switch (notice.kind) {
    case 'checking':
      noticeNode = 'Checking the code…'
      break
    case 'wrong':
      noticeKey = `wrong-${notice.left}`
      noticeNode = (
        <>
          <span className="dmn__struck">
            {notice.code.slice(0, 3)} {notice.code.slice(3)}
          </span>{' '}
          <span className="dmn__err">didn’t match · {tries(notice.left)}</span>
        </>
      )
      break
    case 'locked':
      noticeNode = <span className="dmn__err">Too many tries · Get a new code</span>
      break
    case 'offline':
      noticeNode = (
        <>
          Couldn’t check the code ·{' '}
          <button type="button" className="dmn__inline" onClick={() => void submit()}>
            Try again
          </button>
        </>
      )
      break
    case 'sending':
      noticeNode = 'Sending a new code…'
      break
    case 'sent':
      noticeNode = 'New code sent'
      break
    case 'resendFailed':
      noticeNode = (
        <>
          Couldn’t send a new code ·{' '}
          <button type="button" className="dmn__inline" onClick={() => void doResend()}>
            Try again
          </button>
        </>
      )
      break
  }
  if (verified) {
    noticeKey = 'verified'
    noticeNode = 'This device is now trusted.'
  }

  const titleKey = verified ? 'verified' : denied ? 'denied' : 'enter'
  const title = verified ? 'You’re in' : denied ? 'Wrong code' : 'Enter the 8-digit code'
  const countdown = clock(secondsLeft)
  const active = focused && stage === 'entry' ? code.length : -1

  return (
    <FitWidth>
      <div
        ref={rootRef}
        className="dmn"
        data-theme={theme}
        data-stage={stage}
        data-active={active}
        style={{ '--dmn-tint': tint } as CSSProperties}
        role="group"
        aria-labelledby={`${uid}-title`}
      >
        <div className="dmn__head">
          <div className="dmn__brand">
            <span className="dmn__brand-wordmark">NIMBUS SECURITY</span>
          </div>
          <h2 className="dmn__title" id={`${uid}-title`}>
            <Swap id={titleKey} delay={verified || denied ? 0 : 0.04} reduce={reduce}>
              {denied ? <span className="dmn__err">{title}</span> : title}
            </Swap>
          </h2>
          <p className="dmn__sub" id={`${uid}-status`}>
            <Swap id={noticeKey} delay={verified || denied ? 0 : 0.04} reduce={reduce}>
              {noticeNode}
            </Swap>
          </p>
        </div>

        {/* ---------- the row: six glass tiles over one real input ---------- */}
        <div className="dmn__stage" data-part="stage">
          <div className="dmn__pool-at" style={{ left: BUTTON.left + BUTTON.width / 2, top: BUTTON.top + BUTTON.height / 2 }}>
            <div className="dmn__pool" data-part="pool" />
          </div>
          <Scene id={uid} />
          <input
            ref={inputRef}
            className="dmn__input"
            value={code}
            inputMode="numeric"
            autoComplete="one-time-code"
            name="one-time-code"
            pattern="[0-9]*"
            enterKeyHint="done"
            spellCheck={false}
            aria-label="Verification code"
            aria-describedby={`${uid}-status`}
            aria-invalid={notice.kind === 'wrong'}
            aria-busy={stage === 'checking'}
            readOnly={stage !== 'entry'}
            disabled={stage === 'verified' || stage === 'locked'}
            onFocus={() => setFocus(true)}
            onBlur={() => setFocus(false)}
            onChange={(e) => apply(e.target.value)}
            onPaste={(e) => {
              e.preventDefault()
              pasteText(e.clipboardData.getData('text'))
            }}
            onKeyDown={(e) => {
              keyboardRef.current = true
              if (e.key === 'Enter') void submit()
            }}
            onSelect={(e) => {
              const el = e.currentTarget
              const end = el.value.length
              if (el.selectionStart !== end || el.selectionEnd !== end) el.setSelectionRange(end, end)
            }}
          />
          <button
            ref={buttonRef}
            type="button"
            className="dmn__cta"
            style={BUTTON}
            tabIndex={done ? 0 : -1}
            disabled={!done}
            aria-hidden={!done}
            onClick={() => (onContinue ? onContinue() : reset({ refocus: keyboardRef.current }))}
          >
            <span className="dmn__cta-tick" data-part="cta-tick">
              <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden>
                <path data-part="tick" d="M5.2 12.6 L10.1 17.4 L19 7.2" pathLength={1} strokeDasharray="1 1" strokeDashoffset="1" />
              </svg>
            </span>
            <span className="dmn__cta-label" data-part="cta-label">
              Verified
            </span>
            <span className="dmn__cta-go" data-part="cta-go">
              <ArrowIcon />
            </span>
          </button>
        </div>

        <div className="dmn__actions" data-part="actions">
          <button type="button" className="dmn__link" disabled={stage !== 'entry'} onClick={() => void pasteFromClipboard()}>
            <PasteIcon />
            Paste code
          </button>
          {showResend && <><span className="dmn__dot" aria-hidden />
          <button type="button" className="dmn__link" disabled={sending || secondsLeft > 0 || stage === 'checking' || stage === 'verified'} onClick={() => void doResend()}>
            {secondsLeft > 0 ? (
              <>
                {'Resend in '}
                <span className="dmn__count">
                  {countdown.split('').map((ch, i) => (
                    <Swap key={i} id={`${i}-${ch}`} reduce={reduce}>
                      {ch}
                    </Swap>
                  ))}
                </span>
              </>
            ) : (
              'Resend code'
            )}
          </button></>}
        </div>

        <span className="dmn__sr" role="status" aria-live="polite">
          {announce}
        </span>
        {left < attempts && stage !== 'verified' && <span className="dmn__sr">{tries(left)}</span>}
      </div>
    </FitWidth>
  )
}

const CARD_W = 380
const CARD_H = 492
/** The card's height once it has closed round the button. */
const CLOSED_H = 292

/** Keeps the card whole on narrow screens: scales it down to the width it is given, never up. */
function FitWidth({ children }: { children: ReactNode }) {
  const boxRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    const parent = boxRef.current?.parentElement
    if (!parent || typeof ResizeObserver === 'undefined') return
    const measure = () => {
      const cs = getComputedStyle(parent)
      const room = parent.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
      setScale(room > 0 ? Math.min(1, room / CARD_W) : 1)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(parent)
    return () => ro.disconnect()
  }, [])
  return (
    <div ref={boxRef} className="dmn-fit" style={{ width: CARD_W * scale, height: CARD_H * scale }}>
      <div className="dmn-fit__inner" style={scale < 1 ? { transform: `scale(${scale})` } : undefined}>
        {children}
      </div>
    </div>
  )
}

function PasteIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="8" y="2" width="8" height="4" rx="1.2" />
      <path d="M16 4h1.5A2.5 2.5 0 0 1 20 6.5v13a2.5 2.5 0 0 1-2.5 2.5h-11A2.5 2.5 0 0 1 4 19.5v-13A2.5 2.5 0 0 1 6.5 4H8" />
    </svg>
  )
}

function ArrowIcon() {
  return (
    <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12h14" />
      <path d="m13 6 6 6-6 6" />
    </svg>
  )
}
