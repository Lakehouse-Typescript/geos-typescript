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
const a = box(0, 0, 10, 10),
  b = box(5, 5, 15, 15)
time('1,000 intersections and area measurements', () => {
  for (let i = 0; i < 1000; i++) assert.equal(area(intersection(a, b)), 25)
})
