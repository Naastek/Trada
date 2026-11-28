/* Zero-dependency Neutral-Gray Dynamic Alphanumeric Ocean Wave Engine (v9)
 * Built for Trada Login & All Apps portals:
 *   1. Irregular sweeping ocean wave trains + intermittent travelling gust wave packets.
 *   2. Pure light-silver/mist grayscale in light mode (198 -> 134, alpha <= 0.22) and
 *      quiet dark-slate micro-echo in dark mode (alpha <= 0.20), never competing with foreground.
 *   3. Anisotropic directional velocity wake on exposed background only; strict foreground isolation.
 */

export type CharWaveMode = 'flow' | 'strata'
export type CharWaveScheme = 'light' | 'dark'

export interface CharWaveOptions {
  mode?: CharWaveMode
  scheme?: CharWaveScheme
  paused?: boolean
  foregroundSelector?: string
}

export interface CharWaveTelemetry {
  mode: CharWaveMode
  frames: number
  width: number
  height: number
  glyphCount: number
  changedGlyphs: number
  totalGlyphChanges: number
  gustCount: number
  crestRatio: number
  pointerActive: boolean
  wakeSegmentCount: number
  exposedMoveCount: number
  isolatedBlockedCount: number
  lastInteractionTs: number
  sampleDisplacement: number
}

export interface CharWaveController {
  update: (patch: Partial<Pick<CharWaveOptions, 'mode' | 'scheme' | 'paused'>>) => void
  triggerDemoBrush: () => void
  getTelemetry: () => CharWaveTelemetry | null
  destroy: () => void
}

type RgbTriplet = readonly [number, number, number]

interface GrayPalette {
  deep: RgbTriplet
  slate: RgbTriplet
  silver: RgbTriplet
  mist: RgbTriplet
  sheen: RgbTriplet
}

const GRAY_PALETTES: Record<CharWaveScheme, GrayPalette> = {
  light: {
    deep: [134, 140, 138],
    slate: [154, 160, 158],
    silver: [176, 181, 179],
    mist: [198, 202, 200],
    sheen: [122, 128, 126],
  },
  dark: {
    deep: [82, 88, 94],
    slate: [110, 118, 126],
    silver: [138, 146, 154],
    mist: [164, 172, 180],
    sheen: [182, 190, 198],
  },
}

const QUIET_GLYPHS = '·.:-~_,'
const MID_GLYPHS = 'acdefhkmnrstvxz0123456789+-/:=*'
const CREST_GLYPHS = 'ABCDEFGHKMNPQRSTVWXYZ0123456789#%&$*+/<>[]'
const WAKE_GLYPHS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#%*/+-=<>[]'

const DEFAULT_FOREGROUND_SELECTOR = [
  '[data-bg-shield]',
  '.login-card',
  '.login-panel',
  '.apps-panel',
  '.apps-header',
  '.app-card-refined',
  '.trada-specular-card',
  '.specular-card',
  '.flow-node',
  '.portal-hud',
  'button',
  'input',
  'select',
  'textarea',
  'a',
  'label',
].join(',')

interface WaveNode {
  bx: number
  by: number
  nx: number
  ny: number
  seed: number
  rate: number
  sizeOffset: number
  dx: number
  dy: number
  energy: number
  rollPhase: number
  lastChar: string
}

interface GustPacket {
  born: number
  dx: number
  dy: number
  speed: number
  width: number
  strength: number
  wobbleFreq: number
  wobbleAmp: number
  seed: number
}

interface WakeSegment {
  x0: number
  y0: number
  x1: number
  y1: number
  vx: number
  vy: number
  dirX: number
  dirY: number
  born: number
  strength: number
}

function hash2(ix: number, iy: number): number {
  const s = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123
  return s - Math.floor(s)
}

function vnoise(x: number, y: number): number {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const ux = fx * fx * (3 - 2 * fx)
  const uy = fy * fy * (3 - 2 * fy)
  const a = hash2(ix, iy)
  const b = hash2(ix + 1, iy)
  const c = hash2(ix, iy + 1)
  const d = hash2(ix + 1, iy + 1)
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
}

function fbm2(x: number, y: number): number {
  let v = 0
  let amp = 0.56
  let freq = 1
  for (let i = 0; i < 3; i += 1) {
    v += amp * vnoise(x * freq, y * freq)
    const nx = x * 0.8 - y * 0.6
    const ny = x * 0.6 + y * 0.8
    x = nx + 3.1
    y = ny + 1.7
    freq *= 1.91
    amp *= 0.48
  }
  return v
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function mixRgb(c1: RgbTriplet, c2: RgbTriplet, t: number): [number, number, number] {
  const k = Math.max(0, Math.min(1, t))
  return [
    Math.round(lerp(c1[0], c2[0], k)),
    Math.round(lerp(c1[1], c2[1], k)),
    Math.round(lerp(c1[2], c2[2], k)),
  ]
}

export function createCharWave(canvas: HTMLCanvasElement, initialOpts: CharWaveOptions = {}): CharWaveController {
  const opts: Required<Pick<CharWaveOptions, 'mode' | 'scheme' | 'paused' | 'foregroundSelector'>> = {
    mode: initialOpts.mode ?? 'flow',
    scheme: initialOpts.scheme ?? 'light',
    paused: initialOpts.paused ?? false,
    foregroundSelector: initialOpts.foregroundSelector ?? DEFAULT_FOREGROUND_SELECTOR,
  }

  const ctx = canvas.getContext('2d')
  if (!ctx || typeof window === 'undefined') {
    return {
      update() {},
      destroy() {},
      triggerDemoBrush() {},
      getTelemetry() { return null },
    }
  }

  let width = 0
  let height = 0
  let dpr = 1
  let rafId = 0
  let visible = true
  let destroyed = false
  let frameCount = 0
  let lastFrameTs = performance.now()
  let lastInteractionTs = 0
  let isolatedBlockedCount = 0
  let exposedMoveCount = 0
  let lastSampleDisplacement = 0
  let lastGlyphCount = 0
  let lastChangedGlyphs = 0
  let totalGlyphChanges = 0
  let lastCrestRatio = 0
  const startTs = performance.now()
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)') ?? { matches: false }

  const gusts: GustPacket[] = []
  let nextGustAt = 0.2

  function isPointerOnForeground(e: PointerEvent): boolean {
    const target = e.target as Element | null
    if (target?.closest?.(opts.foregroundSelector)) return true
    if (typeof document !== 'undefined' && typeof document.elementFromPoint === 'function') {
      const topEl = document.elementFromPoint(e.clientX, e.clientY)
      if (topEl && topEl !== canvas && topEl.closest?.(opts.foregroundSelector)) return true
    }
    return false
  }

  function spawnGust(t: number) {
    const baseAngle = opts.mode === 'strata'
      ? (Math.random() < 0.5 ? 0.14 : -0.16) + (Math.random() - 0.5) * 0.22
      : 0.42 + (Math.random() - 0.5) * 0.95
    const flip = Math.random() < 0.3 ? Math.PI : 0
    const angle = baseAngle + flip
    gusts.push({
      born: t,
      dx: Math.cos(angle),
      dy: Math.sin(angle),
      speed: 0.36 + Math.random() * 0.24,
      width: 0.13 + Math.random() * 0.11,
      strength: 0.52 + Math.random() * 0.36,
      wobbleFreq: 2.2 + Math.random() * 2.4,
      wobbleAmp: 0.06 + Math.random() * 0.07,
      seed: Math.random() * 40,
    })
    if (gusts.length > 4) gusts.shift()
    nextGustAt = t + 1.45 + Math.random() * 1.95
  }

  let nodes: WaveNode[] = []

  function seedNodes(w: number, h: number) {
    nodes = []
    const spacingX = w < 520 ? 20 : 22
    const spacingY = w < 520 ? 20 : 22
    const cols = Math.ceil(w / spacingX) + 2
    const rows = Math.ceil(h / spacingY) + 2

    for (let r = -1; r < rows; r += 1) {
      const rowShift = (r % 2) * (spacingX * 0.44)
      for (let c = -1; c < cols; c += 1) {
        const h1 = hash2(c * 1.73 + 11.3, r * 2.41 + 5.7)
        const h2 = hash2(c * 3.19 + 2.1, r * 1.37 + 17.9)
        const h3 = hash2(c * 4.61 + 8.4, r * 3.83 + 1.2)
        const h4 = hash2(c * 6.07 + 3.5, r * 5.29 + 9.8)

        const jx = (h1 - 0.5) * spacingX * 0.34
        const jy = (h2 - 0.5) * spacingY * 0.32
        const bx = c * spacingX + rowShift + jx
        const by = r * spacingY + jy

        if (bx < -22 || bx > w + 22 || by < -22 || by > h + 22) continue

        nodes.push({
          bx,
          by,
          nx: bx / Math.max(w, 1),
          ny: by / Math.max(h, 1),
          seed: h3,
          rate: 0.65 + h4 * 0.85,
          sizeOffset: (h2 - 0.5) * 2.0,
          dx: 0,
          dy: 0,
          energy: 0,
          rollPhase: h1 * 48.0,
          lastChar: '',
        })
      }
    }
  }

  const pointer = { active: false, x: -999, y: -999, vx: 0, vy: 0 }
  const wakeSegments: WakeSegment[] = []
  const WAKE_TTL = 720

  function pushWakeSegment(x0: number, y0: number, x1: number, y1: number, vx: number, vy: number, strength = 1.0) {
    const now = performance.now()
    const speed = Math.hypot(vx, vy)
    const dirX = speed > 0.001 ? vx / speed : 1
    const dirY = speed > 0.001 ? vy / speed : 0
    wakeSegments.push({
      x0,
      y0,
      x1,
      y1,
      vx: Math.max(-26, Math.min(26, vx)),
      vy: Math.max(-26, Math.min(26, vy)),
      dirX,
      dirY,
      born: now,
      strength,
    })
    if (wakeSegments.length > 24) wakeSegments.shift()
    lastInteractionTs = now
  }

  function sampleVelocityField(px: number, py: number, now: number) {
    let fx = 0
    let fy = 0
    let energy = 0

    for (let i = wakeSegments.length - 1; i >= 0; i -= 1) {
      const seg = wakeSegments[i]
      const age = now - seg.born
      if (age > WAKE_TTL) {
        wakeSegments.splice(i, 1)
        continue
      }

      const sx = seg.x1 - seg.x0
      const sy = seg.y1 - seg.y0
      const segLenSq = sx * sx + sy * sy
      let u = 0
      if (segLenSq > 0.001) {
        u = Math.max(0, Math.min(1, ((px - seg.x0) * sx + (py - seg.y0) * sy) / segLenSq))
      }
      const cx = seg.x0 + sx * u
      const cy = seg.y0 + sy * u
      const rx = px - cx
      const ry = py - cy

      const along = rx * seg.dirX + ry * seg.dirY
      const perp = -rx * seg.dirY + ry * seg.dirX
      const anisoDistSq = (along * along) / (94 * 94) + (perp * perp) / (48 * 48)
      if (anisoDistSq > 5.0) continue

      const ageRatio = 1 - age / WAKE_TTL
      const fade = ageRatio * ageRatio * seg.strength
      const weight = Math.exp(-anisoDistSq) * fade

      fx += seg.vx * 0.48 * weight
      fy += seg.vy * 0.48 * weight
      energy += weight * (0.52 + Math.min(Math.hypot(seg.vx, seg.vy) * 0.045, 0.55))
    }

    return {
      fx: Math.max(-11, Math.min(11, fx)),
      fy: Math.max(-11, Math.min(11, fy)),
      energy: Math.min(1.0, energy),
    }
  }

  function resize() {
    const rect = canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    const nw = Math.max(1, Math.round(rect.width))
    const nh = Math.max(1, Math.round(rect.height))
    if (width !== nw || height !== nh || canvas.width !== Math.round(nw * dpr)) {
      width = nw
      height = nh
      canvas.width = Math.round(nw * dpr)
      canvas.height = Math.round(nh * dpr)
      seedNodes(width, height)
    }
  }

  function sampleOceanWave(u: number, v: number, t: number, isStrata: boolean) {
    const px = u - 0.5
    const py = v - 0.5
    const warp1 = fbm2(u * 2.1 + t * 0.14, v * 2.1 - t * 0.11) - 0.5
    const warp2 = fbm2(u * 3.4 - t * 0.09 + 4.3, v * 2.8 + t * 0.13 + 1.9) - 0.5

    const dir1 = isStrata ? (u * 0.22 + v * 0.97) : (u * 0.78 + v * 0.62)
    const phase1 = dir1 * (isStrata ? 11.5 : 9.4) - t * (isStrata ? 1.55 : 1.85) + warp1 * 3.2
    const crest1 = Math.pow(0.5 + 0.5 * Math.sin(phase1), 2.35)

    const dir2 = isStrata ? (u * -0.35 + v * 0.94) : (u * -0.48 + v * 0.88)
    const phase2 = dir2 * 7.6 - t * 1.28 + warp2 * 2.7
    const env2 = 0.45 + 0.55 * Math.sin(t * 0.41 + u * 2.3 - v * 1.7)
    const crest2 = Math.pow(0.5 + 0.5 * Math.sin(phase2), 2.5) * env2

    let gustCrest = 0
    let gustPushX = 0
    let gustPushY = 0
    for (let i = gusts.length - 1; i >= 0; i -= 1) {
      const g = gusts[i]
      const age = t - g.born
      const frontPos = -0.82 + age * g.speed
      if (frontPos > 1.15) {
        gusts.splice(i, 1)
        continue
      }
      const along = px * g.dx + py * g.dy
      const across = -px * g.dy + py * g.dx
      const bend = Math.sin(across * g.wobbleFreq + g.seed + t * 0.6) * g.wobbleAmp + warp1 * 0.09
      const dist = along - (frontPos + bend)
      const band = Math.exp(-(dist * dist) / (2 * g.width * g.width))
      const envelope = Math.sin(Math.min(1, Math.max(0, (frontPos + 0.82) / 1.97)) * Math.PI)
      const val = band * g.strength * (0.4 + 0.6 * envelope)
      if (val > gustCrest) gustCrest = val
      gustPushX += g.dx * val * 7.5
      gustPushY += g.dy * val * 7.5
    }

    const combined = Math.min(1.0, crest1 * 0.66 + crest2 * 0.42 + gustCrest * 0.78)
    const wavePushX = (isStrata ? 2.5 : 6.2) * crest1 + gustPushX + warp1 * 6.5
    const wavePushY = (isStrata ? 5.5 : 4.2) * (crest1 * 0.6 + crest2 * 0.4) + gustPushY + warp2 * 5.2

    return { crest: combined, pushX: wavePushX, pushY: wavePushY, warp: warp1 }
  }

  function pickGlyph(crest: number, rollPhase: number, seed: number, wakeEnergy: number): string {
    const idxBase = Math.floor(Math.abs(rollPhase + seed * 53.0))
    if (wakeEnergy > 0.14) return WAKE_GLYPHS[idxBase % WAKE_GLYPHS.length]
    if (crest > 0.56) return CREST_GLYPHS[idxBase % CREST_GLYPHS.length]
    if (crest > 0.26) return MID_GLYPHS[idxBase % MID_GLYPHS.length]
    return QUIET_GLYPHS[idxBase % QUIET_GLYPHS.length]
  }

  function drawCharacterField(t: number, dt: number, now: number, pal: GrayPalette, isDark: boolean) {
    if (!ctx) return
    const isStrata = opts.mode === 'strata'
    const smoothFactor = 1 - Math.exp(-dt * 12.5)
    const decayFactor = 1 - Math.exp(-dt * 4.5)

    if (!reducedMotion.matches && !opts.paused && t >= nextGustAt) {
      spawnGust(t)
    }
    if (gusts.length === 0 && (reducedMotion.matches || opts.paused)) {
      gusts.push({
        born: t - 1.5,
        dx: 0.82,
        dy: 0.57,
        speed: 0.42,
        width: 0.17,
        strength: 0.78,
        wobbleFreq: 3.1,
        wobbleAmp: 0.08,
        seed: 4.2,
      })
    }

    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    let drawn = 0
    let changed = 0
    let crestActive = 0
    let peakDisp = 0

    for (let i = 0; i < nodes.length; i += 1) {
      const n = nodes[i]
      const wave = sampleOceanWave(n.nx, n.ny, t, isStrata)
      const crest = wave.crest
      const wake = sampleVelocityField(n.bx + wave.pushX, n.by + wave.pushY, now)

      n.dx += (wake.fx - n.dx) * smoothFactor
      n.dy += (wake.fy - n.dy) * smoothFactor
      if (wake.energy > n.energy) {
        n.energy += (wake.energy - n.energy) * Math.min(1, dt * 15.0)
      } else {
        n.energy += (wake.energy - n.energy) * decayFactor
      }

      const disp = Math.hypot(n.dx, n.dy)
      if (disp > peakDisp) peakDisp = disp

      const visibility = crest + n.energy * 0.55 + (wave.warp + 0.5) * 0.16
      if (visibility < 0.15) continue
      if (crest > 0.52) crestActive += 1

      const ambientStep = dt * (1.25 + Math.pow(crest, 1.35) * 8.4) * n.rate
      const wakeStep = dt * n.energy * 14.5
      if (!reducedMotion.matches && !opts.paused) {
        n.rollPhase += ambientStep + wakeStep
      }

      const ch = pickGlyph(crest, n.rollPhase, n.seed, n.energy)
      if (n.lastChar && n.lastChar !== ch) {
        changed += 1
        totalGlyphChanges += 1
      }
      n.lastChar = ch

      const x = n.bx + wave.pushX + n.dx
      const y = n.by + wave.pushY + n.dy
      const ridge = Math.max(0, Math.min(1, (crest - 0.16) / 0.78))
      const boost = Math.min(1, n.energy * 0.95)

      let rgb: [number, number, number]
      let alpha: number
      if (isDark) {
        if (boost > 0.08) {
          rgb = mixRgb(pal.silver, pal.sheen, Math.min(1, ridge * 0.42 + boost * 0.70))
        } else if (ridge > 0.55) {
          rgb = mixRgb(pal.silver, pal.mist, (ridge - 0.55) / 0.45)
        } else {
          rgb = mixRgb(pal.deep, pal.slate, ridge / 0.55)
        }
        alpha = Math.min(0.20, 0.04 + ridge * 0.10 + boost * 0.06)
      } else {
        if (boost > 0.08) {
          rgb = mixRgb(pal.slate, pal.sheen, Math.min(1, ridge * 0.40 + boost * 0.72))
        } else if (ridge > 0.52) {
          rgb = mixRgb(pal.silver, pal.deep, (ridge - 0.52) / 0.48)
        } else {
          rgb = mixRgb(pal.mist, pal.silver, ridge / 0.52)
        }
        alpha = Math.min(0.22, 0.042 + ridge * 0.118 + boost * 0.065)
      }

      const fontSize = Math.round((10.4 + ridge * 1.6 + n.sizeOffset * 0.3 + boost * 0.8) * 10) / 10
      const fontWeight = ridge > 0.65 || boost > 0.35 ? 500 : 400
      ctx.font = `${fontWeight} ${fontSize}px ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace`
      ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`
      ctx.fillText(ch, x, y)
      drawn += 1
    }

    lastGlyphCount = drawn
    lastChangedGlyphs = changed
    lastCrestRatio = drawn > 0 ? crestActive / drawn : 0
    lastSampleDisplacement = peakDisp
  }

  function drawFrame(now: number) {
    if (destroyed || !ctx) return
    resize()
    if (!width || !height) return

    const dt = Math.min(0.05, Math.max(0.004, (now - lastFrameTs) * 0.001))
    lastFrameTs = now

    if (!pointer.active) {
      pointer.vx *= 0.84
      pointer.vy *= 0.84
    }

    ctx.save()
    ctx.scale(dpr, dpr)
    ctx.clearRect(0, 0, width, height)

    const isDark = opts.scheme === 'dark'
    const pal = GRAY_PALETTES[opts.scheme] ?? GRAY_PALETTES.light
    const t = reducedMotion.matches || opts.paused ? 2.8 : (now - startTs) * 0.001

    drawCharacterField(t, dt, now, pal, isDark)

    ctx.restore()
    frameCount += 1
  }

  function tick(now: number) {
    rafId = 0
    if (!visible || destroyed) return
    drawFrame(now)
    if (!reducedMotion.matches && !opts.paused) {
      rafId = window.requestAnimationFrame(tick)
    }
  }

  function schedule() {
    if (!rafId && visible && !destroyed) {
      rafId = window.requestAnimationFrame(tick)
    }
  }

  const host = canvas.parentElement?.parentElement ?? canvas.parentElement ?? canvas

  const onPointerMove = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return
    if (isPointerOnForeground(e)) {
      if (pointer.active) pointer.active = false
      isolatedBlockedCount += 1
      return
    }
    const r = canvas.getBoundingClientRect()
    if (!r.width || !r.height) return
    const nx = e.clientX - r.left
    const ny = e.clientY - r.top

    if (!pointer.active) {
      pointer.x = nx
      pointer.y = ny
      pointer.vx = 0
      pointer.vy = 0
      pointer.active = true
    } else {
      const prevX = pointer.x
      const prevY = pointer.y
      const dvx = nx - prevX
      const dvy = ny - prevY
      pointer.vx = pointer.vx * 0.52 + dvx * 0.48
      pointer.vy = pointer.vy * 0.52 + dvy * 0.48
      pointer.x = nx
      pointer.y = ny
      if (Math.hypot(dvx, dvy) > 1.5) {
        pushWakeSegment(prevX, prevY, nx, ny, pointer.vx, pointer.vy, 1.0)
        exposedMoveCount += 1
      }
    }
    if (reducedMotion.matches || opts.paused) drawFrame(performance.now())
  }

  const onPointerLeave = () => {
    pointer.active = false
  }

  const onResize = () => drawFrame(performance.now())

  host.addEventListener('pointermove', onPointerMove as EventListener)
  host.addEventListener('pointerleave', onPointerLeave)
  window.addEventListener('resize', onResize)

  const io = typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver((entries) => {
        for (const entry of entries) {
          visible = entry.isIntersecting
          if (visible) schedule()
        }
      })
    : null
  io?.observe(canvas)

  drawFrame(performance.now())
  schedule()

  return {
    update(patch) {
      Object.assign(opts, patch)
      drawFrame(performance.now())
      schedule()
    },
    triggerDemoBrush() {
      const steps = 10
      let prevX = width * 0.08
      let prevY = height * 0.30
      for (let i = 1; i < steps; i += 1) {
        const p = i / (steps - 1)
        const bx = width * (0.08 + p * 0.26)
        const by = height * (0.30 + Math.sin(p * Math.PI) * 0.14)
        pushWakeSegment(prevX, prevY, bx, by, (bx - prevX) * 0.9, (by - prevY) * 0.9, 1.0)
        prevX = bx
        prevY = by
      }
      spawnGust((performance.now() - startTs) * 0.001)
      drawFrame(performance.now())
    },
    getTelemetry() {
      return {
        mode: opts.mode,
        frames: frameCount,
        width,
        height,
        glyphCount: lastGlyphCount,
        changedGlyphs: lastChangedGlyphs,
        totalGlyphChanges,
        gustCount: gusts.length,
        crestRatio: Number(lastCrestRatio.toFixed(3)),
        pointerActive: pointer.active,
        wakeSegmentCount: wakeSegments.length,
        exposedMoveCount,
        isolatedBlockedCount,
        lastInteractionTs,
        sampleDisplacement: Number(lastSampleDisplacement.toFixed(3)),
      }
    },
    destroy() {
      destroyed = true
      if (rafId) window.cancelAnimationFrame(rafId)
      io?.disconnect()
      host.removeEventListener('pointermove', onPointerMove as EventListener)
      host.removeEventListener('pointerleave', onPointerLeave)
      window.removeEventListener('resize', onResize)
    },
  }
}
