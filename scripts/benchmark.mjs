import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { STRtree, box, point, intersection, area, geosVersion } from 'geos-typescript'

function time(label, fn) {
  const start = performance.now()
  const result = fn()
  console.log(label, (performance.now() - start).toFixed(1), 'ms')
  return result
}
console.log('GEOS', geosVersion, 'Node', process.version)
const points = Array.from({ length: 100000 }, (_, i) => point(i % 1000, Math.floor(i / 1000)))
const tree = time('Build STRtree with 100,000 points', () => new STRtree(points))
assert.equal(tree.size, 100000)
time('1,000 window queries', () => {
  for (let i = 0; i < 1000; i++) {
    const x = (i * 17) % 990,
      y = (i * 11) % 90
    assert.equal(tree.search([x, y, x + 9, y + 9]).length, 100)
  }
})
time('1,000 nearest neighbor queries', () => {
  for (let i = 0; i < 1000; i++) {
    const x = (i * 17) % 1000,
      y = (i * 11) % 100
    assert.equal(tree.nearest(point(x + 0.1, y - 0.1)).index, x + y * 1000)
  }
})
const duplicates = new STRtree(Array(100000).fill(point(3, 4)))
const origin = point(0, 0)
time('100 nearest queries on 100,000 coincident points', () => {
  for (let i = 0; i < 100; i++) {
    assert.equal(duplicates.nearest(origin, 5).index, 0)
  }
})
const overlapping = new STRtree(
  Array.from({ length: 10000 }, (_, i) => box(-1 - (i % 15), -2, 4, 5 + (i % 13))),
)
time('100 nearestK queries (k=5) on 10,000 overlapping polygons', () => {
  for (let i = 0; i < 100; i++) {
    assert.equal(overlapping.nearestK(origin, 5)[4].index, 4)
  }
})
const a = box(0, 0, 10, 10),
  b = box(5, 5, 15, 15)
time('1,000 intersections and area measurements', () => {
  for (let i = 0; i < 1000; i++) assert.equal(area(intersection(a, b)), 25)
})
