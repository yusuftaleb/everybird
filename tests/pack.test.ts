import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { EXP, EXP_TRUE, GAP, LAYOUTS, OUTLINE_SHAPE, SHAPE_REF } from '../src/lib/layout/constants'
import { NO_HOLE, collageHole, holeExtent, rectGap, scaleHole, columnBoxes, type Hole } from '../src/lib/layout/count-box'
import { MASK, decodeMask, maskCell, type Mask } from '../src/lib/layout/mask'
import { DETACH, MAX_BASE, boxGap, detached, maskShape, packBest, packFrame, relSizes, stretchAt, type Box, type PackBird, type PackResult } from '../src/lib/layout/pack'
import { FALLBACK_MASK, loadBirds } from '../src/lib/layout/layout.worker'
import { Grid, SPIRAL_T, spiral, toCellMask } from '../src/lib/layout/grid'
import { pockets } from './pockets'

// Realistic, deterministic test birds: real sticker masks + real masses from public/data, sampled at a
// fixed stride over the species sorted by code. Public reference data only, no personal list.
const DATA = resolve(__dirname, '../public/data')
let POOL: PackBird[] = []
let CODES: string[] = [] // POOL[i]'s species code
function loadPool(): PackBird[] {
  const masks = new Map<string, Mask>()
  for (const f of readdirSync(resolve(DATA, 'masks')).sort()) {
    const rec = JSON.parse(readFileSync(resolve(DATA, 'masks', f), 'utf8')) as Record<string, [number, number, string]>
    for (const [code, m] of Object.entries(rec)) masks.set(code, decodeMask(m))
  }
  const species = (JSON.parse(readFileSync(resolve(DATA, 'species.v1.json'), 'utf8')).species as { code: string; g: number }[])
    .filter((s) => masks.has(s.code))
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
  CODES = species.map((s) => s.code)
  return species.map((s, i) => ({ id: i, mass: s.g, mask: masks.get(s.code)! }))
}
function sample(n: number): PackBird[] {
  const step = POOL.length / n
  return Array.from({ length: n }, (_, i) => POOL[Math.floor(i * step)])
}

const byName = (n: string) => LAYOUTS.find((l) => l.name === n)!

/**
 * Silhouette units (layout-unit squares) of the placed stickers inside the count's hole, centred on the stage: `touch`
 * counts those that reach the text's own boxes, `near` those closer to them than the hole's pad less one unit (the
 * packer's grid rounds the hole out to whole cells, so a unit may sit just inside the padded edge).
 */
function holeHits(birds: PackBird[], r: PackResult, hole: Hole): { touch: number; near: number } {
  const cx = r.W / 2, cy = r.H / 2
  const rects = [hole.num, hole.label]
  let touch = 0, near = 0
  silhouettePixels(birds, r, (_id, px, py) => {
    const u: [number, number, number, number] = [px - cx, py - cy, px + 1 - cx, py + 1 - cy]
    const d = Math.min(...rects.map((q) => rectGap(u, q)))
    if (d <= 0) touch++
    if (d < hole.pad - 1) near++
  })
  return { touch, near }
}

// Rasterise each placed sticker's silhouette at layout-unit resolution (one sample per layout unit, nearest
// mask cell), independently of the packer's own grid. Returns the owner of each unit, or the first clash.
function silhouettePixels(birds: PackBird[], r: PackResult, visit: (id: number, px: number, py: number) => void) {
  const byId = new Map(birds.map((b) => [b.id, b]))
  for (const [id, [x, y, w, h]] of r.boxes) {
    const m = byId.get(id)!.mask
    for (let py = Math.floor(y); py < Math.ceil(y + h); py++) {
      for (let px = Math.floor(x); px < Math.ceil(x + w); px++) {
        const u = (px + 0.5 - x) / w, v = (py + 0.5 - y) / h
        if (u < 0 || v < 0 || u >= 1 || v >= 1) continue
        if (maskCell(m, Math.floor(u * m.w), Math.floor(v * m.h))) visit(id, px, py)
      }
    }
  }
}

describe('packing engine (300 birds)', () => {
  let birds: PackBird[]
  let wide: PackResult
  beforeAll(() => {
    POOL = loadPool()
    birds = sample(300)
    wide = packBest(birds, byName('wide'), 'even')
  })

  it('relSizes: (mass / lightest) ** exp, scaled by sqrt(SHAPE_REF / shape) so the painted area follows mass', () => {
    const rel = relSizes(birds, 0.2)
    const light = birds.reduce((a, b) => (b.mass < a.mass ? b : a))
    for (const b of birds) {
      expect(rel.get(b.id)).toBeCloseTo((b.mass / light.mass) ** 0.2 * Math.sqrt(SHAPE_REF / maskShape(b.mask)), 8)
    }
  })

  it('every bird is placed', () => {
    expect(wide.boxes.size).toBe(300)
    for (const b of birds) expect(wide.boxes.has(b.id)).toBe(true)
    for (const [x, y, w, h] of wide.boxes.values()) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(x + w).toBeLessThanOrEqual(wide.W + 1e-9)
      expect(y + h).toBeLessThanOrEqual(wide.H + 1e-9)
    }
    expect(wide.base).toBeGreaterThan(0)
  })

  it('boxes follow the mask aspect, long side = base · rel', () => {
    const rel = relSizes(birds, 0.2)
    for (const b of birds) {
      const [, , w, h] = wide.boxes.get(b.id)!
      const L = wide.base * rel.get(b.id)!
      expect(Math.max(w, h)).toBeCloseTo(Math.max(2, L), 6)
      expect(w / h).toBeCloseTo(b.mask.w / b.mask.h, 6)
    }
  })

  it('no two placed masks overlap', () => {
    for (const r of [wide, packBest(birds, byName('narrow'), 'even')]) {
      const owner = new Int32Array(Math.ceil(r.W) * Math.ceil(r.H)).fill(-1)
      let clashes = 0
      silhouettePixels(birds, r, (id, px, py) => {
        const i = py * Math.ceil(r.W) + px
        if (owner[i] !== -1 && owner[i] !== id) clashes++
        owner[i] = id
      })
      expect(clashes).toBe(0)
    }
  })

  it('silhouettes dilated by GAP units never clash (catches a one-cell placement error)', () => {
    for (const r of [wide, packBest(birds, byName('medium'), 'even')]) {
      // Set grid cells of two birds are ≥ 3 cells apart (both dilated by 1 cell), so their silhouettes are
      // ≥ 5 units apart; dilating each by GAP = 2 units still can't clash, but a one-cell slip would.
      const W = Math.ceil(r.W) + 4, H = Math.ceil(r.H) + 4
      const owner = new Int32Array(W * H).fill(-1)
      let clashes = 0
      silhouettePixels(birds, r, (id, px, py) => {
        for (let y = py - GAP; y <= py + GAP; y++) for (let x = px - GAP; x <= px + GAP; x++) {
          const i = (y + GAP) * W + (x + GAP)
          if (owner[i] !== -1 && owner[i] !== id) clashes++
          owner[i] = id
        }
      })
      expect(clashes).toBe(0)
    }
  })

  it('the count hole stays empty', () => {
    for (const r of [wide, packBest(birds, byName('medium'), 'even')]) {
      const L = r === wide ? byName('wide') : byName('medium')
      expect(holeHits(birds, r, collageHole(300, L))).toEqual({ touch: 0, near: 0 })
    }
  })

  it('same input gives identical boxes', () => {
    const again = packBest([...birds].reverse(), byName('wide'), 'even')
    expect(again.base).toBe(wide.base)
    expect([again.W, again.H]).toEqual([wide.W, wide.H])
    const sorted = (m: Map<number, Box>) => [...m.entries()].sort((a, b) => a[0] - b[0])
    expect(sorted(again.boxes)).toEqual(sorted(wide.boxes))
  })

  it('true-size morph: median centre displacement ≤ 30% of stage width on narrow', () => {
    const narrow = byName('narrow')
    const even = packBest(birds, narrow, 'even')
    const centres = new Map<number, [number, number]>()
    for (const [id, [x, y, w, h]] of even.boxes) centres.set(id, [x + w / 2, y + h / 2])
    const tr = packBest(birds, narrow, 'true', { targets: centres, fixedStage: [even.W, even.H] })
    expect(tr.boxes.size).toBe(300)
    expect([tr.W, tr.H]).toEqual([even.W, even.H])
    const d = birds.map((b) => {
      const [x, y, w, h] = tr.boxes.get(b.id)!
      const [cx, cy] = centres.get(b.id)!
      return Math.hypot(x + w / 2 - cx, y + h / 2 - cy)
    }).sort((a, b) => a - b)
    expect(d[150] / even.W).toBeLessThanOrEqual(0.3)
  })

  it('filtered state: base clamped to [0.7, MAXUP] × refBase inside the fixed stage', () => {
    const few = birds.slice(0, 20)
    const r = packBest(few, byName('wide'), 'even', { refBase: wide.base, fixedStage: [wide.W, wide.H] })
    expect(r.boxes.size).toBe(20)
    expect([r.W, r.H]).toEqual([wide.W, wide.H])
    expect(r.base).toBeGreaterThanOrEqual(0.7 * wide.base - 1e-9)
    expect(r.base).toBeLessThanOrEqual(1.5 * wide.base + 1e-9)
    expect(r.base).toBeCloseTo(1.5 * wide.base, 6) // 20 birds have room to grow to the cap
  })

  it('filtered single heavy bird keeps its full-collage size (rel over the full list)', () => {
    const rel = relSizes(birds, EXP)
    const heavy = birds.reduce((a, b) => (b.mass > a.mass ? b : a))
    const r = packBest([heavy], byName('wide'), 'even', { refBase: wide.base, fixedStage: [wide.W, wide.H], rel })
    const long = (b: Box) => Math.max(b[2], b[3])
    const k = long(r.boxes.get(heavy.id)!) / long(wide.boxes.get(heavy.id)!)
    expect(k).toBeGreaterThanOrEqual(0.7 - 1e-9)
    expect(k).toBeLessThanOrEqual(1.5 + 1e-9)
  })

  it('fit: a filtered stage is trimmed symmetric about the count, width and x unchanged', () => {
    const rel = relSizes(birds, EXP)
    const few = birds.filter((_, i) => i % 50 === 0) // 6 birds spread over the mass range
    const opts = { refBase: wide.base, fixedStage: [wide.W, wide.H] as [number, number], rel }
    const r0 = packBest(few, byName('wide'), 'even', opts)
    const r1 = packBest(few, byName('wide'), 'even', { ...opts, fit: true })
    expect([r0.W, r0.H]).toEqual([wide.W, wide.H]) // without fit: the full stage, as before
    expect(r1.W).toBe(wide.W)
    expect(r1.H).toBeLessThan(wide.H)
    expect(r1.base).toBe(r0.base)
    const off = (r0.H - r1.H) / 2
    expect(Number.isInteger(off)).toBe(true)
    let ext = holeExtent(collageHole(few.length, byName('wide')))[1] + 24
    for (const [id, [x, y, w, h]] of r1.boxes) {
      const [x0, y0, w0, h0] = r0.boxes.get(id)!
      expect([x, y + off, w, h]).toEqual([x0, y0, w0, h0])
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y + h).toBeLessThanOrEqual(r1.H + 1e-9)
      ext = Math.max(ext, r1.H / 2 - y, y + h - r1.H / 2)
    }
    // tight: half height = extent about the centre + 10 (rounded out to whole units)
    expect(r1.H / 2 - (ext + 10)).toBeGreaterThanOrEqual(-1e-9)
    expect(r1.H / 2 - (ext + 10)).toBeLessThan(1)
    // the count hole (at the new centre) stays empty
    expect(holeHits(few, r1, collageHole(few.length, byName('wide')))).toEqual({ touch: 0, near: 0 })
  })

  it('fit never makes a stage taller than the one packed in', () => {
    const r = packBest(birds, byName('narrow'), 'even')
    const f = packBest(birds, byName('narrow'), 'even', { refBase: r.base, fixedStage: [r.W, r.H], fit: true })
    expect(f.H).toBeLessThanOrEqual(r.H)
    expect(f.W).toBe(r.W)
  })

  it('20 birds (the smallest list) pack and trim symmetrically about the count', () => {
    const r = packBest(sample(20), byName('narrow'), 'even')
    expect(r.boxes.size).toBe(20)
    expect(r.W).toBeLessThanOrEqual(350)
    expect(r.H).toBeLessThanOrEqual(900)
    expect(MASK).toBe(24)
    // the full collage never goes past the reference's ceiling, even when the estimate would
    for (const l of LAYOUTS) expect(packBest(sample(20), l, 'even').base).toBeLessThanOrEqual(MAX_BASE)
  })
})

// Deterministic LCG for the grid tests.
function lcg(seed: number) {
  let x = seed >>> 0
  return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32)
}

describe('occupancy grid', () => {
  it('collides/stamp match a brute-force boolean grid at word boundaries and wide masks', () => {
    const rnd = lcg(7)
    const GW = 230, GH = 40 // grid of 230 x 40 cells (cell = 1, so layout units = cells)
    for (const pw of [1, 5, 31, 32, 33, 40, 64, 70, 97]) {
      const ph = 1 + Math.floor(rnd() * 9)
      const cells = new Uint8Array(pw * ph).map(() => (rnd() < 0.35 ? 1 : 0))
      cells[0] = 1; cells[pw * ph - 1] = 1 // touch both edges
      const m = toCellMask(cells, pw, ph)
      const g = new Grid(GW, GH, 1)
      const ref = new Uint8Array(GW * GH)
      // scatter some occupied cells, written through stamp of 1x1 masks so both stay in sync
      const dot = toCellMask(new Uint8Array([1]), 1, 1)
      for (let k = 0; k < 600; k++) {
        const x = Math.floor(rnd() * GW), y = Math.floor(rnd() * GH)
        g.stamp(dot, x, y); ref[y * GW + x] = 1
      }
      const brute = (gx: number, gy: number) => {
        for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) if (cells[y * pw + x] && ref[(gy + y) * GW + gx + x]) return true
        return false
      }
      const xs = [0, 1, 30, 31, 32, 33, 63, 64, 65, 95, 96, 127, 128, GW - pw].filter((x) => x >= 0 && x + pw <= GW)
      for (const gx of xs) {
        for (const gy of [0, 3, GH - ph]) {
          expect(g.collides(m, gx, gy), `pw ${pw} at ${gx},${gy}`).toBe(brute(gx, gy))
        }
      }
      // stamp at a word-straddling offset, then the grid equals the brute-force union cell for cell
      const gx = Math.min(GW - pw, 31), gy = 2
      g.stamp(m, gx, gy)
      for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) if (cells[y * pw + x]) ref[(gy + y) * GW + gx + x] = 1
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) expect(g.get(x, y)).toBe(ref[y * GW + x] === 1)
    }
  })

  it('clear undoes stamp exactly at word-straddling offsets, leaving neighbours alone', () => {
    const rnd = lcg(11)
    for (const pw of [3, 31, 33, 64, 70]) {
      const ph = 5
      const m = toCellMask(new Uint8Array(pw * ph).map(() => (rnd() < 0.5 ? 1 : 0)), pw, ph)
      const g = new Grid(200, 20, 1)
      const other = toCellMask(new Uint8Array([1, 1]), 2, 1)
      g.stamp(other, 0, 0)
      const before = g.bits.slice()
      for (const gx of [0, 1, 31, 32, 33, 63, 100]) {
        if (gx + pw > 200) continue
        g.stamp(m, gx, 6)
        g.clear(m, gx, 6)
        expect(g.bits).toEqual(before)
      }
    }
  })

  it('spiral: the reference table (t < 1400) is a prefix of any extended one', () => {
    const base = spiral(SPIRAL_T)
    const n0 = base.n, d0 = base.dx.slice(0, n0)
    const big = spiral(3 * SPIRAL_T)
    expect(big.n).toBeGreaterThan(n0)
    expect(spiral(SPIRAL_T).n).toBe(n0)
    expect(big.dx.slice(0, n0)).toEqual(d0)
    expect(big.rad[big.n - 1]).toBeLessThan(2.2 * 3 * SPIRAL_T)
  })
})

// On-screen size of the median sticker's long side, in CSS px at the layout's reference container width
// (layout.W: layout units are CSS px there). The renderer maps the stage's W onto the container's width.
function medianPx(r: PackResult, layoutW: number): number {
  const longs = [...r.boxes.values()].map(([, , w, h]) => Math.max(w, h)).sort((a, b) => a - b)
  return (longs[longs.length >> 1] * layoutW) / r.W
}
const centres = (r: PackResult) => {
  const c = new Map<number, [number, number]>()
  for (const [id, [x, y, w, h]] of r.boxes) c.set(id, [x + w / 2, y + h / 2])
  return c
}

// Big lists: computed once per (layout, n) and timed; the floor and cap checks always run, only the timing
// bounds sit in the skippable perf block below.
const BIG = new Map<string, { r: PackResult; ms: number }>()
function big(name: string, n = 5000) {
  if (!POOL.length) POOL = loadPool()
  const key = `${name}|${n}`
  if (!BIG.has(key)) {
    const birds = sample(n)
    const t0 = performance.now()
    const r = packBest(birds, byName(name), 'even')
    BIG.set(key, { r, ms: performance.now() - t0 })
    console.log(`[perf] ${n.toLocaleString('en-US')} birds ${name}: ${BIG.get(key)!.ms.toFixed(0)} ms, base ${r.base.toFixed(2)}, median ${medianPx(r, byName(name).W).toFixed(1)} px, ${r.W}x${r.H}`)
  }
  return BIG.get(key)!
}

// Small lists keep today's layouts exactly: base, stage and every box, in both modes. Fingerprints recorded on
// public/data with 11,027 masked species in the pool (re-recorded 2026-11-06 when the 30 split-sibling stand-ins
// were removed, again the same day when sizes began to follow the painted area, relSizes, again when the 22
// species huashu lumps lost their borrowed stickers, and again when those 22 got their own drawings from huashu's
// forms, again when the count's hole began to follow the count's text, count-box.ts, and again 2026-11-09 for
// huashu 442341a: 6,992 redrawn and 38 new stickers, 11,027 masks, SHAPE_REF 215, and again 2026-11-15 when the
// count's label box grew to 8 characters for every language, COUNT_LABEL_CHARS), and 2026-11-16 for
// huashu 3b42ef8's 544 replacements (all 18 old values reproduced exactly using the previous masks), and 2026-11-20
// (round 6) when each bird began to slide in from its spiral point until it touches (slideIn): the same stage, bases up
// to 7% larger, a 20-bird collage's trimmed stage a little smaller, and again later in round 6 (items 8 and 9) when Fit's
// full collage began to line its outer birds up along the stage's edges (lineEdges: the same bases and stages, the boxes
// moved; true size follows the moved centres), and for the guarded body-spacing pass on lists from 40 birds. A change here means
// small lists moved, or the pool did (new masks shift the stride).
const fingerprint = (r: PackResult) => {
  let s = 0
  for (const [id, [x, y, w, h]] of [...r.boxes.entries()].sort((a, b) => a[0] - b[0])) s += ((id % 97) + 1) * (x + 3 * y + 7 * w + 11 * h)
  return `${r.base.toFixed(6)}|${r.W}x${r.H}|${s.toFixed(3)}`
}
const SMALL: [string, number, string, string][] = [
  ['wide', 20, '80.000000|724x454|2359373.494', '57.868352|724x454|2161427.017'],
  ['wide', 100, '60.129341|1120x700|13770910.913', '42.191607|1120x700|13206479.045'],
  ['wide', 200, '37.248748|1120x700|24603919.171', '23.560325|1120x700|23719965.765'],
  ['medium', 20, '79.922674|620x598|2632571.976', '57.978071|620x598|2443098.005'],
  ['medium', 100, '50.444588|700x800|12416212.165', '34.576770|700x800|11896262.820'],
  ['medium', 200, '30.704395|700x800|21998629.771', '19.160801|700x800|21875194.799'],
  ['narrow', 20, '79.785415|350x862|2849456.006', '60.245525|350x862|2729855.728'],
  ['narrow', 100, '36.642466|350x900|11285050.108', '25.533181|350x900|11615190.104'],
  ['narrow', 200, '21.752080|350x900|20212128.489', '13.609463|350x900|19960889.940'],
]

describe('small lists keep their layouts (identical boxes)', () => {
  beforeAll(() => { if (!POOL.length) POOL = loadPool() })
  for (const [name, n, even, tru] of SMALL) {
    it(`${n} birds on ${name}, even and true`, () => {
      const birds = sample(n)
      const r = packBest(birds, byName(name), 'even')
      const t = packBest(birds, byName(name), 'true', { targets: centres(r), fixedStage: [r.W, r.H] })
      expect(fingerprint(r)).toBe(even)
      expect(fingerprint(t)).toBe(tru)
    })
  }
})

// [layout, a list size whose floor is reachable under the cap]
// (the floors rose 2026-11-06: wide 36 -> 48, medium 30 -> 40, narrow 26 -> 30, so these are smaller than before)
const MID: [string, number][] = [['wide', 450], ['medium', 260], ['narrow', 450]]

describe('big lists: the stage grows taller until the median sticker reaches the floor, up to the cap', () => {
  for (const [name, n] of MID) {
    it(`${n} birds on ${name}: taller than the start, under the cap, median sticker at least the floor`, () => {
      const L = byName(name)
      const { r } = big(name, n)
      expect(r.boxes.size).toBe(n)
      expect(r.W).toBeLessThanOrEqual(L.W)
      expect(r.H).toBeGreaterThan(L.H)
      expect(r.H).toBeLessThanOrEqual(L.maxH)
      expect(medianPx(r, L.W)).toBeGreaterThanOrEqual(L.floor)
    }, 60000)
  }

  // [layout, a list size that cannot meet the floor under the cap, but stays above minBase there]
  const AT_CAP: [string, number][] = [['wide', 1500], ['medium', 1000], ['narrow', 1000]]
  for (const [name, n] of AT_CAP) {
    it(`${n} birds on ${name}: the stage stops at the cap and accepts smaller birds (down to minBase)`, () => {
      const L = byName(name)
      const { r } = big(name, n)
      expect(r.boxes.size).toBe(n)
      expect(r.H).toBeLessThanOrEqual(L.maxH)
      expect(r.H).toBeGreaterThanOrEqual(0.9 * L.maxH) // it grew all the way (less the trim)
      expect(medianPx(r, L.W)).toBeLessThan(L.floor)
      expect(r.base).toBeGreaterThanOrEqual(L.minBase)
    }, 60000)
  }

  for (const name of ['wide', 'medium', 'narrow']) {
    it(`5,000 birds on ${name}: past the cap only to keep base at least minBase, as before`, () => {
      const L = byName(name)
      const { r } = big(name)
      expect(r.boxes.size).toBe(5000)
      expect(r.H).toBeGreaterThan(L.maxH)
      expect(r.base).toBeGreaterThanOrEqual(L.minBase)
    }, 60000)
  }

  it('the count stays centred: the hole is empty on a grown stage', () => {
    const { r } = big('wide', 723)
    const birds = sample(723)
    expect(holeHits(birds, r, collageHole(723, byName('wide')))).toEqual({ touch: 0, near: 0 })
  }, 60000)

  it('true mode packs in the even stage of a grown collage: same W x H, every bird placed', () => {
    const { r } = big('wide', 723)
    const birds = sample(723)
    const t = packBest(birds, byName('wide'), 'true', { targets: centres(r), fixedStage: [r.W, r.H] })
    expect([t.W, t.H]).toEqual([r.W, r.H])
    expect(t.boxes.size).toBe(723)
    expect(t.base).toBeLessThan(r.base) // true size spreads sizes further, so the base drops
  }, 60000)

  it('filtered states of a grown collage are never taller than the full stage, in both modes', () => {
    const L = byName('wide')
    const birds = sample(723)
    const { r } = big('wide', 723)
    const relE = relSizes(birds, EXP)
    const relT = relSizes(birds, EXP_TRUE)
    const fullTrue = packBest(birds, L, 'true', { targets: centres(r), fixedStage: [r.W, r.H], rel: relT })
    const heavy = birds.reduce((a, b) => (b.mass > a.mass ? b : a))
    for (const sub of [birds.filter((_, i) => i % 2 === 0), birds.filter((_, i) => i % 10 === 0), [heavy]]) {
      const e = packBest(sub, L, 'even', { refBase: r.base, fixedStage: [r.W, r.H], rel: relE, fit: true })
      expect(e.W).toBe(r.W)
      expect(e.H).toBeLessThanOrEqual(r.H)
      // true mode packs in the full (untrimmed) stage, from the even centres moved back into it
      const dy = (r.H - e.H) / 2
      const tg = new Map([...centres(e)].map(([id, [x, y]]) => [id, [x, y + dy] as [number, number]]))
      const t = packBest(sub, L, 'true', { targets: tg, refBase: fullTrue.base, fixedStage: [r.W, r.H], rel: relT, fit: true })
      expect(t.W).toBe(r.W)
      expect(t.H).toBeLessThanOrEqual(r.H)
    }
  }, 60000)
})

// Silhouette ownership raster (one cell per layout unit), for the density checks below.
function owners(birds: PackBird[], r: PackResult) {
  const W = Math.ceil(r.W), H = Math.ceil(r.H)
  const own = new Int32Array(W * H).fill(-1)
  silhouettePixels(birds, r, (id, px, py) => { if (px >= 0 && py >= 0 && px < W && py < H) own[py * W + px] = id })
  return { W, H, own }
}

describe('big lists: even density from the centre to the edge, no lattice', () => {
  for (const [name, free] of [['wide', false], ['narrow', false], ['wide', true], ['narrow', true]] as const) {
    it(`723 birds on ${name}, ${free ? 'Free' : 'Fit'}: small birds keep GAP, the outer birds sit as close as the inner ones`, () => {
      const birds = sample(723)
      const r = free ? packBest(birds, byName(name), 'even', { free: true }) : big(name, 723).r
      // 1. No overlaps, and every silhouette keeps at least GAP units (one GAP between small birds, as the
      //    packer promises): grow each by GAP / 2 and nothing clashes.
      const W = Math.ceil(r.W) + 2, H = Math.ceil(r.H) + 2, k = GAP / 2
      const grown = new Int32Array(W * H).fill(-1)
      let clashes = 0
      silhouettePixels(birds, r, (id, px, py) => {
        for (let y = py - k; y <= py + k; y++) for (let x = px - k; x <= px + k; x++) {
          const i = (y + 1) * W + (x + 1)
          if (grown[i] !== -1 && grown[i] !== id) clashes++
          grown[i] = id
        }
      })
      expect(clashes).toBe(0)
      // 2. Coverage in rings of the stage (L-infinity distance from the count, 5 rings; ring 4 is the ragged
      //    edge and the trim margin): the middle-to-outer rings stay full. On the spiral lattice ring 3 held
      //    0.39 of its area on wide and 0.29 on narrow; settled, 0.44 and 0.40.
      const { own } = owners(birds, r)
      const cx = r.W / 2, cy = r.H / 2, cov = [0, 0, 0, 0, 0], tot = [0, 0, 0, 0, 0]
      for (let y = 0; y < Math.ceil(r.H); y++) for (let x = 0; x < Math.ceil(r.W); x++) {
        const d = Math.max(Math.abs(x + 0.5 - cx) / cx, Math.abs(y + 0.5 - cy) / cy)
        const b = Math.min(4, Math.floor(d * 5))
        tot[b]++; if (own[y * Math.ceil(r.W) + x] !== -1) cov[b]++
      }
      const ring = cov.map((c, i) => c / tot[i])
      console.log(`[density] ${name} 723 rings: ${ring.map((v) => v.toFixed(3)).join(' ')}`)
      for (const i of [1, 2, 3]) expect(ring[i]).toBeGreaterThan(0.39)
      // 3. No lattice: almost every bird in the outer half rests against a neighbour (another silhouette within
      //    4 units). On the spiral's coarse steps they floated apart (narrow: 0 of 612 did).
      const Wc = Math.ceil(r.W), Hc = Math.ceil(r.H)
      const near = new Set<number>()
      for (let y = 0; y < Hc; y++) for (let x = 0; x < Wc; x++) {
        const id = own[y * Wc + x]
        if (id === -1 || near.has(id)) continue
        search: for (let yy = Math.max(0, y - 4); yy <= Math.min(Hc - 1, y + 4); yy++) {
          for (let xx = Math.max(0, x - 4); xx <= Math.min(Wc - 1, x + 4); xx++) {
            const o = own[yy * Wc + xx]
            if (o !== -1 && o !== id) { near.add(id); break search }
          }
        }
      }
      let outer = 0, resting = 0
      for (const [id, [x, y, w, h]] of r.boxes) {
        const d = Math.max(Math.abs(x + w / 2 - cx) / cx, Math.abs(y + h / 2 - cy) / cy)
        if (d < 0.5) continue
        outer++
        if (near.has(id)) resting++
      }
      console.log(`[density] ${name} 723: ${resting} of ${outer} outer birds rest against a neighbour`)
      // Fit lines its edges up (lineEdges: the outer layers share the room the last, part-filled row left), so some outer
      // birds sit a few units from their neighbours: 0.68 on wide and 0.77 on narrow, still no lattice (narrow had 0).
      expect(resting / outer).toBeGreaterThan(free ? 0.9 : 0.65)
    }, 60000)
  }

  it('a filtered state of a dense list is settled too, inside the full stage', () => {
    const L = byName('wide')
    const { r } = big('wide', 723)
    const birds = sample(723)
    const sub = birds.filter((_, i) => i % 3 === 0)
    const e = packBest(sub, L, 'even', { refBase: r.base, fixedStage: [r.W, r.H], rel: relSizes(birds, EXP), fit: true })
    expect(e.boxes.size).toBe(sub.length)
    for (const [x, y, w, h] of e.boxes.values()) {
      expect(x).toBeGreaterThanOrEqual(0); expect(y).toBeGreaterThanOrEqual(0)
      expect(x + w).toBeLessThanOrEqual(e.W + 1e-9); expect(y + h).toBeLessThanOrEqual(e.H + 1e-9)
    }
  }, 60000)
})

describe('packFrame (share images)', () => {
  beforeAll(() => {
    if (!POOL.length) POOL = loadPool()
  })

  for (const [n, aspect] of [[1, 0.7], [12, 1.2], [197, 0.7], [197, 1.19]] as const) {
    it(`${n} birds at aspect ${aspect}: every bird placed, inside the stage, no overlapping silhouettes`, () => {
      const birds = sample(n)
      const r = packFrame(birds, aspect)
      expect(r.boxes.size).toBe(n)
      expect(r.W / r.H).toBeCloseTo(aspect, 1)
      for (const [x, y, w, h] of r.boxes.values()) {
        expect(x).toBeGreaterThanOrEqual(0)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(x + w).toBeLessThanOrEqual(r.W + 1e-6)
        expect(y + h).toBeLessThanOrEqual(r.H + 1e-6)
      }
      const owner = new Map<string, number>()
      let clash = false
      silhouettePixels(birds, r, (id, px, py) => {
        const k = `${px},${py}`
        if (owner.has(k) && owner.get(k) !== id) clash = true
        owner.set(k, id)
      })
      expect(clash).toBe(false)
    })
  }

  it('leaves no hole at the centre: the biggest bird sits there', () => {
    const birds = sample(60)
    const r = packFrame(birds, 0.8)
    const rel = relSizes(birds, EXP)
    const big = birds.reduce((a, b) => (rel.get(b.id)! > rel.get(a.id)! ? b : a))
    const [x, y, w, h] = r.boxes.get(big.id)!
    expect(Math.abs(x + w / 2 - r.W / 2)).toBeLessThan(w)
    expect(Math.abs(y + h / 2 - r.H / 2)).toBeLessThan(h)
  })

  it('fills the frame: the packed birds span most of its width or height', () => {
    const r = packFrame(sample(197), 0.7)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const [x, y, w, h] of r.boxes.values()) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h) }
    expect(Math.max((x1 - x0) / r.W, (y1 - y0) / r.H)).toBeGreaterThan(0.85)
  })
})

describe('packFrame with the count in the middle (share images)', () => {
  beforeAll(() => {
    if (!POOL.length) POOL = loadPool()
  })
  // The hole and the largest tile as fractions of the frame width, as the share image asks for them (about a 1,089's).
  const spec = { hole: { ...columnBoxes(0.3, 0.1, 0.02, 0.1, 0.02), pad: 0.02 } as Hole, maxTile: 0.24 }

  for (const [n, aspect] of [[1, 0.84], [12, 0.84], [197, 0.84], [197, 0.93], [1500, 0.84]] as const) {
    it(`${n} birds at aspect ${aspect}: no silhouette inside the hole, none overlapping, no tile past maxTile`, () => {
      const birds = sample(n)
      const r = packFrame(birds, aspect, spec)
      expect(r.boxes.size).toBe(n)
      expect(r.W / r.H).toBeCloseTo(aspect, 1)
      expect(holeHits(birds, r, scaleHole(spec.hole, r.W))).toEqual({ touch: 0, near: 0 })
      let clash = false
      const owner = new Map<string, number>()
      silhouettePixels(birds, r, (id, px, py) => {
        const k = `${px},${py}`
        if (owner.has(k) && owner.get(k) !== id) clash = true
        owner.set(k, id)
      })
      expect(clash).toBe(false)
      for (const [x, y, w, h] of r.boxes.values()) {
        expect(Math.max(w, h)).toBeLessThanOrEqual(spec.maxTile * r.W + 1e-6)
        expect(x).toBeGreaterThanOrEqual(0)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(x + w).toBeLessThanOrEqual(r.W + 1e-6)
        expect(y + h).toBeLessThanOrEqual(r.H + 1e-6)
      }
    }, 30000)
  }

  it('a big list still fills the frame around the hole', () => {
    const r = packFrame(sample(197), 0.84, spec)
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    for (const [x, y, w, h] of r.boxes.values()) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h) }
    expect(Math.max((x1 - x0) / r.W, (y1 - y0) / r.H)).toBeGreaterThan(0.85)
  })

  it('packBest never goes past maxBase', () => {
    const birds = sample(5)
    const r = packBest(birds, { W: 400, H: 400, stretch: 1, F: 0 }, 'even', { fixedStage: [400, 400], hole: NO_HOLE, maxBase: 20 })
    expect(r.base).toBeLessThanOrEqual(20)
  })
})

// No stragglers (Yusuf, 2026-11-06: small birds sat alone past the cluster's edge). Precisely: with d = DETACH (0.5) x
// the median sticker long side, (1) every box is within d of another box (rectangle to rectangle), and (2) linking
// boxes within d of each other makes one group, so no little cluster sits apart either. Both modes, all layouts.
describe('compact outline: no box detached from the collage', () => {
  beforeAll(() => { if (!POOL.length) POOL = loadPool() })
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]
  for (const n of [50, 200, 723, 1500, 3000]) {
    for (const L of LAYOUTS) {
      it(`${n} birds on ${L.name}, even and true size`, () => {
        const birds = sample(n)
        const even = packBest(birds, L, 'even')
        const centres = new Map([...even.boxes].map(([id, [x, y, w, h]]) => [id, [x + w / 2, y + h / 2] as [number, number]]))
        const tr = packBest(birds, L, 'true', { targets: centres, fixedStage: [even.W, even.H] })
        for (const r of [even, tr]) {
          const bs = [...r.boxes.values()]
          const d = DETACH * median(bs.map((b) => Math.max(b[2], b[3])))
          let far = 0
          bs.forEach((a, i) => { if (!bs.some((b, j) => j !== i && boxGap(a, b) <= d)) far++ })
          expect(far, 'boxes with no neighbour within half a median sticker').toBe(0)
          expect(detached(r.boxes), 'boxes outside the main group').toEqual([])
        }
      }, 60000)
    }
  }
})

// No pockets (Yusuf, 2026-11-20, round 6: "why are there gaps?", on a 1,092-species collage: empty pockets among the big
// birds in the middle, a ragged edge of loose small birds). Each bird stopped at the first point of the spiral where it
// fit, and the spiral's points lie 13 to 20 units apart, so neighbours rarely touched (now each slides in until it does:
// slideIn), and settling left holes behind birds that walked inwards (now the outermost birds fill them: fillPockets).
// Measured on 1,100 birds (tests/pockets.ts), before -> after: room for another smallest sticker inside the outline's
// inner part 69 / 83 / 56 times -> 3 / 6 / 5 (wide / medium / narrow), the share of the outline a small bird would fit
// in 7.9% / 8.8% / 9.3% -> 3.7% / 4.6% / 4.4%, the edge's variation 0.031 / 0.042 / 0.049 -> 0.011 / 0.011 / 0.012.
// That outline was a rounded rectangle with empty corners (Yusuf, round 6: Fit no longer looked like a rectangle): it is
// Free now, and Fit settles into the rectangle (pack.ts settle). Fit on 1,100 birds, Free -> Fit: the corners 1.7 to 2.4
// median stickers from the nearest silhouette -> 0.2 to 1.1, the edge's variation about the rectangle 0.020 / 0.020 / 0.020
// -> 0.012 / 0.014 / 0.012, the inner slots 3 / 6 / 5 -> 4 / 7 / 4, the room 3.7% / 4.6% / 4.4% -> 4.7% / 5.7% / 4.5% (the
// rectangle's hull takes in its corners, where the edge's last birds leave room the rounded outline's hull left out).
describe('big lists: no pockets inside the outline, an even edge', () => {
  beforeAll(() => { if (!POOL.length) POOL = loadPool() })
  for (const L of LAYOUTS) {
    it(`1,100 birds on ${L.name}, Fit: the rectangle, corners filled`, () => {
      const birds = sample(1100)
      const r = packBest(birds, L, 'even')
      const p = pockets(birds, r, collageHole(1100, L))
      console.log(`[pockets] Fit ${L.name} 1,100: ${p.slots.inner} inner slots, ${p.slots.edge} at the edge, room ${(100 * p.pocket).toFixed(1)}%, rectangle edge cv ${p.rectCv.toFixed(3)}, corners ${p.corners.map((c) => c.toFixed(2)).join(' ')}`)
      expect(r.boxes.size).toBe(1100)
      expect(p.slots.inner).toBeLessThanOrEqual(12)
      expect(p.pocket).toBeLessThan(0.06)
      expect(p.rectCv).toBeLessThan(0.008) // lined up along the edges (lineEdges); 0.012 to 0.014 settled alone
      for (const c of p.corners) expect(c).toBeLessThan(0.8)
    }, 60000)

    it(`1,100 birds on ${L.name}, Free: the rounded rectangle`, () => {
      const birds = sample(1100)
      const r = packBest(birds, L, 'even', { free: true })
      const p = pockets(birds, r, collageHole(1100, L))
      console.log(`[pockets] Free ${L.name} 1,100: ${p.slots.inner} inner slots, ${p.slots.edge} at the edge, room ${(100 * p.pocket).toFixed(1)}%, edge cv ${p.edgeCv.toFixed(3)}, corners ${p.corners.map((c) => c.toFixed(2)).join(' ')}`)
      expect(r.boxes.size).toBe(1100)
      expect(p.slots.inner).toBeLessThanOrEqual(12)
      expect(p.pocket).toBeLessThan(0.06)
      expect(p.edgeCv).toBeLessThan(0.02)
      expect(Math.min(...p.corners)).toBeGreaterThan(1.25) // its corners stay open
    }, 60000)
  }
})

// Item 11: Free is a cloud from FREE_CLOUD_FROM (100) birds on every layout, not only once dense (denseFrom): its pack stays
// inside the rounded rectangle |u|^3 + |v|^3 <= 1 and settles into it, so its corners stay open where Fit's are filled.
// The corners (tests/pockets.ts: median stickers from the nearest silhouette), Free before item 11 -> after, wide / medium
// / narrow, the smallest: 100 birds 0.77 / 0.63 / 0.63 -> 0.89 / 0.87 / 0.78, 200 birds 0.44 / 0.86 / 0.93 -> 1.33 / 1.33
// / 1.20, 300 birds 0.69 / 0.87 / 0.83 (narrow already dense, unchanged) -> 1.69 / 1.49 / 0.83. Fit's: 0.00 to 0.64.
describe('Free from 100 birds: a cloud on every layout, Fit the rectangle', () => {
  beforeAll(() => { if (!POOL.length) POOL = loadPool() })
  for (const L of LAYOUTS) {
    for (const n of [100, 200, 300]) {
      it(`${n} birds on ${L.name}`, () => {
        const birds = sample(n)
        const corners = (r: PackResult) => pockets(birds, r, collageHole(n, L)).corners
        const fit = corners(packBest(birds, L, 'even'))
        const free = corners(packBest(birds, L, 'even', { free: true }))
        const mean = (c: number[]) => c.reduce((a, b) => a + b, 0) / c.length
        console.log(`[cloud] ${L.name} ${n}: Fit ${fit.map((c) => c.toFixed(2)).join(' ')}, Free ${free.map((c) => c.toFixed(2)).join(' ')}`)
        expect(Math.min(...free)).toBeGreaterThan(0.7)
        expect(mean(free)).toBeGreaterThan(mean(fit) + 0.5)
      }, 60000)
    }
  }
})

// Free on the page is Fit as it was before Fit filled the rectangle (round 6), box for box: an exact hash of every box (and
// the base and stage) of the page's even and true-size collages on every layout, for a list under denseFrom and a big one.
// The big lists' recorded from the code before the change; the 200 birds' re-recorded for item 11 (Free's cloud from 100).
// (Its share images draw the same cloud since item 8: tests/even-spacing.test.ts.)
const exact = (r: PackResult) => {
  const f = new Float64Array([r.base, r.W, r.H, ...[...r.boxes.entries()].sort((a, b) => a[0] - b[0]).flatMap(([id, b]) => [id, ...b])])
  let h = 0x811c9dc5
  for (const byte of new Uint8Array(f.buffer)) h = Math.imul(h ^ byte, 0x01000193) >>> 0
  return `${r.boxes.size}:${h.toString(16)}`
}
const FREE: [string, number, string, string][] = [
  ['wide', 200, '200:cd40546b', '200:6babe418'], ['wide', 1100, '1100:f5ba7c1', '1100:66ba7d8e'],
  ['medium', 200, '200:5cab8a11', '200:ad0db7a9'], ['medium', 1100, '1100:e37b5574', '1100:60720ab9'],
  ['narrow', 200, '200:c6b831de', '200:949d6338'], ['narrow', 1100, '1100:cbafa15d', '1100:28d00a57'],
]
describe('Free on the page: the cloud, box for box', () => {
  beforeAll(() => { if (!POOL.length) POOL = loadPool() })
  for (const [name, n, even, tru] of FREE) {
    it(`${n} birds on ${name}, even and true size`, () => {
      const birds = sample(n)
      const r = packBest(birds, byName(name), 'even', { free: true })
      expect(exact(r)).toBe(even)
      expect(exact(packBest(birds, byName(name), 'true', { targets: centres(r), fixedStage: [r.W, r.H], free: true }))).toBe(tru)
    }, 60000)
  }
})

// Oval on the page (arrangement.ts): the collage packed inside the ellipse inscribed in its stage, the count in the middle.
describe('Oval on the page: inside the stage ellipse, the hole clear', () => {
  beforeAll(() => { if (!POOL.length) POOL = loadPool() })
  // Silhouette units outside the ellipse inscribed in the result's stage, grown by `slack` (u² + v² > 1 + slack). A full
  // collage's stage is trimmed to its content as Fit's (equal margins, the count kept in the middle), which can crop the
  // ellipse's tips, so it gets 5%: its corners stay empty. True size packs in that trimmed stage: exactly inside.
  const outside = (birds: PackBird[], r: PackResult, slack = 0) => {
    let n = 0
    silhouettePixels(birds, r, (_id, px, py) => {
      const u = (px + 0.5 - r.W / 2) / (r.W / 2), v = (py + 0.5 - r.H / 2) / (r.H / 2)
      if (u * u + v * v > 1 + slack) n++
    })
    return n
  }
  for (const [name, n] of [['wide', 300], ['wide', 1100], ['narrow', 1100]] as const) {
    it(`${n} birds on ${name}, even and true size`, () => {
      const L = byName(name)
      const birds = sample(n)
      const even = packBest(birds, L, 'even', { oval: true })
      const tr = packBest(birds, L, 'true', { targets: centres(even), fixedStage: [even.W, even.H], oval: true })
      expect(outside(birds, even, 0.05)).toBe(0)
      expect(outside(birds, tr)).toBe(0)
      for (const r of [even, tr]) {
        expect(r.boxes.size).toBe(n)
        expect(holeHits(birds, r, collageHole(n, L))).toEqual({ touch: 0, near: 0 })
      }
      // The same rule as Fit otherwise: no overlaps, the same result for the same list.
      const own = new Map<number, number>()
      let clash = 0
      silhouettePixels(birds, even, (id, px, py) => { const k = py * 1e5 + px; if (own.has(k) && own.get(k) !== id) clash++; own.set(k, id) })
      expect(clash).toBe(0)
      expect(fingerprint(packBest([...birds].reverse(), L, 'even', { oval: true }))).toBe(fingerprint(even))
    }, 60000)
  }
})

// A grown stage's spiral follows its aspect (stretchAt), so a mid-size list is a round or tall cluster, not a wide oval.
describe('the spiral follows a grown stage', () => {
  it('keeps the layout stretch on the starting stage and on shorter ones (trimmed collages, link previews, share frames)', () => {
    for (const L of LAYOUTS) {
      expect(stretchAt(L, L.H)).toEqual([L.stretch, 1])
      expect(stretchAt(L, 0.7 * L.H)).toEqual([L.stretch, 1])
    }
    expect(stretchAt({ H: 500, stretch: 0.6 }, 500)).toEqual([0.6, 1]) // packFrame's frame: no maxH
  })

  it('scales x : y by start / grown height, split evenly between the axes, up to maxH', () => {
    for (const L of LAYOUTS) {
      const H = Math.min(L.maxH, 1.5 * L.H)
      const [sx, sy] = stretchAt(L, H)
      expect(sx / sy).toBeCloseTo((L.stretch * L.H) / H, 9)
      expect(sx * sy).toBeCloseTo(L.stretch, 9) // the spiral's steps per unit area unchanged
      expect(stretchAt(L, 3 * L.maxH)).toEqual(stretchAt(L, L.maxH))
    }
  })

  it('548 birds on wide: a stage taller than wide, the median sticker at the floor', () => {
    const L = byName('wide')
    const { r } = big('wide', 548)
    expect(r.H).toBeGreaterThan(r.W)
    expect(medianPx(r, L.W)).toBeGreaterThanOrEqual(L.floor)
  }, 60000)
})

// Timing bounds. Generous but meaningful; set SKIP_PERF=1 to skip them (e.g. on slow CI).
describe.skipIf(!!process.env.SKIP_PERF)('packing performance', () => {
  beforeAll(() => {
    if (!POOL.length) POOL = loadPool()
  })

  for (const name of ['wide', 'medium', 'narrow']) {
    it(`1,000 birds pack in under 1,500 ms in Node on ${name}`, () => {
      const birds = sample(1000)
      const t0 = performance.now()
      const r = packBest(birds, byName(name), 'even')
      const ms = performance.now() - t0
      console.log(`[perf] 1,000 birds ${name}: ${ms.toFixed(0)} ms, base ${r.base.toFixed(2)}, median ${medianPx(r, byName(name).W).toFixed(1)} px, ${r.W}x${r.H}`)
      expect(r.boxes.size).toBe(1000)
      expect(ms).toBeLessThan(1500)
    })
  }

  for (const name of ['wide', 'medium', 'narrow']) {
    it(`5,000 birds pack in under 12 s on ${name}`, () => {
      expect(big(name).ms).toBeLessThan(12000)
    }, 60000)
  }
})

// Sizes follow the painted area (2026-11-06; Yusuf: a Double-crested Cormorant, 1,807 g, read bigger than an Indian
// Peafowl, 4,155 g, because the tile's long side followed mass and the peafowl's train left little of its box painted).
// Painted area of a tile = L² · maskShape (L its long side), measured on the packed boxes.
describe('sizes follow the painted area', () => {
  beforeAll(() => { if (!POOL.length) POOL = loadPool() })
  const painted = (b: PackBird, box: Box) => Math.max(box[2], box[3]) ** 2 * maskShape(b.mask)
  const byCode = (c: string) => POOL[CODES.indexOf(c)]

  it('an Indian Peafowl paints more than a Double-crested Cormorant, in both modes, by mass ** (2 · exp)', () => {
    const pea = byCode('compea'), cor = byCode('doccor')
    expect(pea && cor).toBeTruthy()
    expect(Math.max(pea.mask.w, pea.mask.h) / Math.min(pea.mask.w, pea.mask.h)).toBeGreaterThan(1.3) // the long train
    const birds = [...sample(197).filter((b) => b !== pea && b !== cor), pea, cor]
    const even = packBest(birds, byName('wide'), 'even')
    const tr = packBest(birds, byName('wide'), 'true', { targets: centres(even), fixedStage: [even.W, even.H] })
    for (const [r, exp] of [[even, EXP], [tr, EXP_TRUE]] as const) {
      const k = painted(pea, r.boxes.get(pea.id)!) / painted(cor, r.boxes.get(cor.id)!)
      expect(k).toBeCloseTo((pea.mass / cor.mass) ** (2 * exp), 6) // even 1.40, true 1.74 (before: 1.02 and 1.28)
    }
  }, 30000)

  it('painted area ranks with mass over 50 species of extreme shapes (ties only for equal masses)', () => {
    // Deterministic picks: the 12 widest and 12 tallest stickers (long tails, long legs and necks, upright birds),
    // the 12 least and 12 most filled (thin, spread shapes; round, compact ones), and the peafowl and the cormorant.
    const ar = (b: PackBird) => b.mask.w / b.mask.h
    const fill = (b: PackBird) => maskShape(b.mask) / ((b.mask.w * b.mask.h) / (MASK * MASK))
    const by = (f: (b: PackBird) => number) => [...POOL].sort((a, b) => f(a) - f(b) || a.id - b.id)
    const pick = new Set<PackBird>([byCode('compea'), byCode('doccor')])
    for (const sorted of [by(ar), by(fill)]) for (const b of [...sorted.slice(0, 12), ...sorted.slice(-12)]) pick.add(b)
    const birds = [...pick]
    expect(birds.length).toBeGreaterThanOrEqual(48)
    for (const [mode, exp] of [['even', EXP], ['true', EXP_TRUE]] as const) {
      const r = packBest(birds, byName('wide'), mode)
      const rows = birds.map((b) => ({ m: b.mass, a: painted(b, r.boxes.get(b.id)!) })).sort((x, y) => x.m - y.m)
      for (let i = 1; i < rows.length; i++) {
        if (rows[i].m === rows[i - 1].m) expect(rows[i].a).toBeCloseTo(rows[i - 1].a, 6)
        else expect(rows[i].a, `${mode}: ${rows[i - 1].m} g then ${rows[i].m} g`).toBeGreaterThan(rows[i - 1].a)
      }
      // and exactly as mass ** (2 · exp) (no tile at the 2-unit minimum here)
      const k0 = rows[0].a / rows[0].m ** (2 * exp)
      for (const x of rows) expect(x.a / x.m ** (2 * exp) / k0).toBeCloseTo(1, 6)
    }
  }, 30000)

  it('the median sticker keeps its size: median rel within 1% of the long-side rule (SHAPE_REF calibrated)', () => {
    // Small lists move a few % either way (whichever birds land at the median); the packer sizes them to fit anyway.
    for (const exp of [EXP, EXP_TRUE]) {
      for (const [n, tol] of [[1000, 0.01], [3000, 0.01], [5000, 0.01], [POOL.length, 0.005]] as const) {
        const birds = sample(n)
        const light = Math.min(...birds.map((b) => b.mass))
        const old = birds.map((b) => (b.mass / light) ** exp).sort((a, b) => a - b)
        const now = [...relSizes(birds, exp).values()].sort((a, b) => a - b)
        expect(Math.abs(now[n >> 1] / old[n >> 1] - 1), `${n} birds, exp ${exp}`).toBeLessThan(tol)
      }
    }
  })

  it('species without a sticker are sized by the outline they draw, packed as the ellipse', async () => {
    const birds = await loadBirds([{ code: 'nosticker1', mass: 100, ord: 'Passeriformes' }], async () => ({}))
    const b = birds.get('nosticker1')!
    expect(b.mask).toBe(FALLBACK_MASK)
    expect(b.shape).toBe(OUTLINE_SHAPE)
    const two = [{ ...b, id: 0 }, { ...b, id: 1, shape: undefined }]
    const rel = relSizes(two, EXP)
    expect(rel.get(0)! / rel.get(1)!).toBeCloseTo(Math.sqrt(maskShape(FALLBACK_MASK) / OUTLINE_SHAPE), 9)
  })
})
