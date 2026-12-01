import { expect, it } from 'vitest'
import { balanceBodies, type SpacingBird } from '../src/lib/layout/body-spacing'
import { Grid, toCellMask } from '../src/lib/layout/grid'

const points = [[0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [1, 2], [1, 3]]
const mask = toCellMask(Uint8Array.from({ length: 12 }, (_, k) =>
  Number(points.some(([x, y]) => k === y * 3 + x))), 3, 4)

// Brute force over every painted pixel, independently of the packer's neighbour links.
function gaps(birds: SpacingBird[]) {
  return birds.map((a, i) => {
    let min = Infinity
    for (const [j, b] of birds.entries()) if (i !== j) {
      for (const [ax, ay] of points) for (const [bx, by] of points) {
        min = Math.min(min, Math.hypot(a.x + ax - b.x - bx, a.y + ay - b.y - by))
      }
    }
    return min
  })
}

for (const oval of [false, true]) for (const count of [false, true]) {
  it(`protects the moving bird and all birds depending on it (oval=${oval}, count=${count})`, () => {
    const walls = new Grid(96, 76, 1)
    if (oval) walls.markOutsideOval(96, 76)
    if (count) walls.markHole(48, 38, { num: [-4, -2, 4, 2], label: [-2, 2, 2, 4], pad: 2 })
    const birds = [[23, 18], [31, 19], [43, 17], [52, 16], [66, 21], [70, 30],
      [23, 43], [34, 46], [45, 52], [54, 54], [64, 42]].map(([x, y]) => ({ x, y, core: mask, test: mask, stamp: mask }))
    const before = gaps(birds), origins = birds.map(b => [b.x, b.y])
    balanceBodies(birds, walls)
    expect(birds.some((b, i) => b.x !== origins[i][0] || b.y !== origins[i][1])).toBe(true)
    gaps(birds).forEach((gap, i) => expect(gap).toBeLessThanOrEqual(before[i]))
    for (const b of birds) {
      expect(walls.collides(b.core, b.x, b.y)).toBe(false)
      walls.stamp(b.core, b.x, b.y)
    }
  })
}
