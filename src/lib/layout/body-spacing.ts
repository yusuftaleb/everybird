// A finishing pass on an already packed, unit-cell stage. Body pixels attract free
// space; every silhouette pixel still counts for clearance and neighbour distance.
import { Grid, type CellMask } from './grid'

export type SpacingBird = { x: number; y: number; core: CellMask; test: CellMask; stamp: CellMask; fixed?: boolean }

type Point = { x: number; y: number }
type Link = { other: number; dx: number; dy: number; squared: number }
const squared = (x: number, y: number) => x * x + y * y

function footprint(b: SpacingBird, owners: Int32Array, width: number, id: number, stride: number) {
  const { pw, ph, wpr, data } = b.core
  const depth = new Uint16Array(pw * ph)
  const edge: number[] = [], body: Point[] = []
  let peak = 0, deepest = 0
  for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) {
    if (!(data[y * wpr + (x >> 5)] & (1 << (x & 31)))) continue
    owners[(b.y + y) * width + b.x + x] = id
    const k = y * pw + x
    depth[k] = 1 + Math.min(x ? depth[k - 1] : 0, y ? depth[k - pw] : 0)
  }
  for (let y = ph - 1; y >= 0; y--) for (let x = pw - 1; x >= 0; x--) {
    const k = y * pw + x
    if (!depth[k]) continue
    depth[k] = Math.min(depth[k], 1 + Math.min(x + 1 < pw ? depth[k + 1] : 0, y + 1 < ph ? depth[k + pw] : 0))
    if (depth[k] === 1) edge.push((b.y + y) * width + b.x + x)
    if (depth[k] > peak) { peak = depth[k]; deepest = k }
  }
  for (let y = 0; y < ph; y += stride) for (let x = 0; x < pw; x += stride) {
    if (depth[y * pw + x] >= Math.max(1, peak * 0.24)) body.push({ x, y })
  }
  if (!body.length && peak) body.push({ x: deepest % pw, y: Math.floor(deepest / pw) })
  return { edge, body }
}

// Find each bird's closest pair of silhouette pixels in the input. Keep the link
// at BOTH ends: moving its neighbour must also respect this bird's original gap.
function neighbourLinks(edges: number[][], owners: Int32Array, width: number, radius: number) {
  const offsets = []
  for (let y = -radius; y <= radius; y++) for (let x = -radius; x <= radius; x++) {
    const d = squared(x, y)
    if (d && d <= radius * radius) offsets.push({ x, y, d })
  }
  offsets.sort((a, b) => a.d - b.d)
  const links = edges.map((): Link[] => [])
  for (let i = 0; i < edges.length; i++) {
    let found = false
    search: for (const { x, y, d } of offsets) for (const k of edges[i]) {
      const col = k % width + x
      if (col < 0 || col >= width) continue
      const j = owners[k + y * width + x]
      if (j === undefined || j < 0 || j === i) continue
      links[i].push({ other: j, dx: -x, dy: -y, squared: d })
      links[j].push({ other: i, dx: x, dy: y, squared: d })
      found = true
      break search
    }
    if (!found) return null
  }
  return links
}

// Raster Voronoi approximation. Propagate the nearest body sample's coordinates so
// each usable cell votes for a translation, including diagonal pockets.
function translations(birds: SpacingBird[], bodies: Point[][], walls: Grid, stride: number) {
  const w = Math.ceil(walls.gw / stride), h = Math.ceil(walls.gh / stride)
  const seed = new Int32Array(w * h).fill(-1), owner = new Int32Array(w * h)
  for (let i = 0; i < birds.length; i++) for (const p of bodies[i]) {
    const k = Math.floor((birds[i].y + p.y) / stride) * w + Math.floor((birds[i].x + p.x) / stride)
    seed[k] = k; owner[k] = i
  }
  const dist = new Float64Array(w * h).fill(Infinity)
  const visit = (k: number, x: number, y: number, j: number) => {
    const s = seed[j]
    if (s < 0) return
    const d = squared(x - s % w, y - Math.floor(s / w))
    if (d < dist[k]) { seed[k] = s; dist[k] = d }
  }
  for (let k = 0; k < seed.length; k++) if (seed[k] === k) dist[k] = 0
  for (const dir of [1, -1]) {
    for (let i = 0; i < seed.length; i++) {
      const k = dir === 1 ? i : seed.length - 1 - i
      if (!dist[k]) continue
      const x = k % w, y = Math.floor(k / w), prev = k - dir * w
      const left = x - dir >= 0 && x - dir < w, right = x + dir >= 0 && x + dir < w
      if (left) visit(k, x, y, k - dir)
      if (prev < 0 || prev >= seed.length) continue
      visit(k, x, y, prev)
      if (left) visit(k, x, y, prev - dir)
      if (right) visit(k, x, y, prev + dir)
    }
  }
  const votes = birds.map(() => ({ x: 0, y: 0, n: 0 }))
  for (let k = 0; k < seed.length; k++) {
    const x = k % w, y = Math.floor(k / w), s = seed[k]
    if (s < 0 || walls.get(x * stride, y * stride)) continue
    const v = votes[owner[s]]
    v.x += (x - s % w) * stride; v.y += (y - Math.floor(s / w)) * stride; v.n++
  }
  return votes
}

/** Mutates only the integer origins, in caller-supplied stable order. */
export function balanceBodies(birds: SpacingBird[], walls: Grid, includedClearance = 0) {
  if (birds.length < 2) return
  const area = walls.gw * walls.gh
  // Bound the additional working set (the owner raster uses four bytes per unit).
  if (area > 8_000_000) return
  const pitch = Math.sqrt(area / birds.length)
  const stride = Math.max(1, Math.round(pitch / 14), Math.ceil(Math.sqrt(area / 64_000)))
  const occupied = new Grid(walls.gw, walls.gh, 1)
  occupied.bits.set(walls.bits)
  for (const b of birds) {
    if (b.x < 0 || b.y < 0 || b.x + b.stamp.pw > walls.gw || b.y + b.stamp.ph > walls.gh ||
        occupied.collides(b.stamp, b.x, b.y)) return
    occupied.stamp(b.stamp, b.x, b.y)
  }
  const owners = new Int32Array(area).fill(-1)
  const shapes = birds.map((b, i) => footprint(b, owners, walls.gw, i, stride))
  // If a sparse layout has no neighbour within budget, preserve its existing pack.
  const links = neighbourLinks(shapes.map(s => s.edge), owners, walls.gw, Math.min(64, Math.ceil(pitch)))
  if (!links) return
  // The first link owned or received may belong to another bird. The smallest
  // incident distance is the bird's own original nearest distance.
  const initialGaps = links.map(ls => Math.sqrt(Math.min(...ls.map(l => l.squared)))).sort((a, b) => a - b)
  const extraGap = Math.max(0, Math.round(initialGaps[initialGaps.length >> 1]) - includedClearance)
  const origins = birds.map(({ x, y }) => ({ x, y }))
  const bodies = shapes.map(s => s.body)
  for (let round = 0; round < 6; round++) {
    const votes = translations(birds, bodies, walls, stride)
    let changed = false
    for (let k = 0; k < birds.length; k++) {
      const i = round % 2 ? birds.length - 1 - k : k
      const b = birds[i], v = votes[i], origin = origins[i]
      if (b.fixed || !v.n) continue
      occupied.clear(b.stamp, b.x, b.y)
      const dx = v.x / v.n, dy = v.y / v.n
      let best = squared(dx, dy), bx = b.x, by = b.y
      for (const f of [1, 0.5, 0.25]) {
        const sx = Math.round(f * dx), sy = Math.round(f * dy)
        for (const [mx, my] of [[sx, sy], [sx, 0], [0, sy]]) {
          const score = squared(mx - dx, my - dy)
          if (score >= best) continue
          const x = b.x + mx, y = b.y + my
          if (x < 0 || y < 0 || x + b.test.pw > walls.gw || y + b.test.ph > walls.gh) continue
          if (squared(x - origin.x, y - origin.y) > squared(0.45 * pitch, 0)) continue
          const keepsLinks = links[i].every(l => {
            const j = l.other
            return squared(l.dx + x - origin.x - (birds[j].x - origins[j].x),
              l.dy + y - origin.y - (birds[j].y - origins[j].y)) <= l.squared
          })
          if (!keepsLinks || occupied.collides(b.test, x, y)) continue
          // A spread export can have generous spacing. Keep a little more room
          // around new positions so many closer pairs do not bunch at the minimum.
          if (extraGap && (x < extraGap || y < extraGap || x + b.test.pw + extraGap > walls.gw ||
            y + b.test.ph + extraGap > walls.gh || occupied.collides(b.test, x - extraGap, y) ||
            occupied.collides(b.test, x + extraGap, y) || occupied.collides(b.test, x, y - extraGap) ||
            occupied.collides(b.test, x, y + extraGap))) continue
          best = score; bx = x; by = y
        }
      }
      changed ||= bx !== b.x || by !== b.y
      b.x = bx; b.y = by
      occupied.stamp(b.stamp, b.x, b.y)
    }
    if (!changed) break
  }
}
