import assert from 'node:assert/strict'
import test from 'node:test'
import * as g from 'geos-typescript'

const shell = g.box(-10, -10, 10, 10)
const hole = g.box(-4, -4, 4, 4)
const ring = g.polygon([...shell.coordinates, ...hole.coordinates])
const origin = g.point(0, 0)
const indices = (hits) => hits.map((h) => h.index)

test('envelope candidates are refined by predicate and exact distance', () => {
  const items = [
    ring,
    g.point(1, 1),
    g.point([]),
    g.lineString([
      [-8, 2],
      [8, 2],
    ]),
  ]
  const tree = new g.STRtree(items, { nodeCapacity: 2 })
  assert.equal(tree.size, 3)
  assert.deepEqual(indices(tree.search([0, 0, 0, 0])), [0])
  assert.deepEqual(tree.query(origin), [])
  assert.deepEqual(indices(tree.query(origin, 'disjoint')), [0, 1, 3])
  assert.deepEqual(indices(tree.query(hole, 'contains')), [1])
  assert.deepEqual(indices(tree.query(hole, 'touches')), [0])
  assert.deepEqual(indices(tree.query(g.point(4, 4), 'coveredBy')), [0])
  assert.deepEqual(indices(tree.withinDistance(origin, 2)), [1, 3])
  assert.deepEqual(indices(tree.nearestK(origin, 10)), [1, 3, 0])
  assert.equal(tree.nearest(origin).distance, Math.SQRT2)
  assert.equal(tree.nearest(origin, 1), null)
  assert.equal(tree.nearest(origin, Math.SQRT2).index, 1)
  assert.equal(tree.nearest(g.point(10, 10), 0).index, 0)
})

test('snapshot geometry stays stable while results keep payload identity and original indices', () => {
  const rows = [
    { id: 'empty', shape: g.polygon([]) },
    { id: 'ring', shape: structuredClone(ring) },
    { id: 'point', shape: g.point(0, 0) },
  ]
  const tree = new g.STRtree(rows, { getGeometry: (row) => row.shape })
  const saved = rows[1]
  saved.shape.coordinates[0][0][0] = -500
  rows[2].shape.coordinates[0] = 100
  rows.reverse()
  assert.equal(tree.nearest(origin).index, 2)
  assert.equal(tree.nearest(origin).item.id, 'point')
  assert.equal(tree.query(g.point(8, 0))[0].item, saved)
  assert.deepEqual(tree.search([-500, -50, -300, 0]), [])
  assert.equal(tree.nearest(g.point(-100, 0)).distance, 90)
})

test('stable duplicate and equal-distance results across multiple tree levels', () => {
  const neighbors = [g.point(1, 0), g.point(-1, 0), g.point(0, 1), g.point(0, -1)]
  const items = Array.from({ length: 120 }, (_, i) => neighbors[i % 4])
  for (const nodeCapacity of [2, 3, 7, 10, 20, 120]) {
    const tree = new g.STRtree(items, { nodeCapacity })
    assert.deepEqual(indices(tree.nearestK(origin, 5)), [0, 1, 2, 3, 4])
    assert.deepEqual(
      indices(tree.withinDistance(origin, 1)),
      items.map((_, i) => i),
    )
    assert.deepEqual(
      indices(tree.search([1, 0, 1, 0])),
      items.flatMap((_, i) => (i % 4 ? [] : [i])),
    )
  }
})

test('zero-distance ties use source order across branches and skip false envelope hits', () => {
  const left = g.box(-8, -8, 0, 0)
  const right = g.box(0, 0, 8, 8)
  // Packing separates the boxes by center. The ring surrounds the query but has a hole.
  const items = [
    ring,
    null,
    right,
    origin,
    left,
    g.point([]),
    ...Array(32).fill(left),
    ...Array(32).fill(right),
  ]
  for (const nodeCapacity of [2, 3, 10]) {
    const tree = new g.STRtree(items, { nodeCapacity })
    for (const query of [origin, g.box(-1, -1, 1, 1)]) {
      assert.equal(tree.nearest(query, 0).index, 2)
      assert.deepEqual(indices(tree.nearestK(query, 5, 0)), [2, 3, 4, 6, 7])
      assert.deepEqual(
        indices(tree.withinDistance(query, 0)),
        items.flatMap((item, index) => (item && g.distance(query, item) === 0 ? [index] : [])),
      )
    }
  }
})

test('coincident points and multipoints keep their own distance semantics near underflow', () => {
  const xy = [1e-180, 1e-180]
  const p = g.point(xy)
  const multi = g.multiPoint([xy])
  const items = [...Array(8).fill(p), multi, p]
  const tree = new g.STRtree(items, { nodeCapacity: 2 })
  // GEOS can round the MultiPoint distance to zero even when pointDistance is positive.
  const expected = items
    .map((item, index) => ({ index, item, distance: g.distance(origin, item) }))
    .sort((a, b) => a.distance - b.distance || a.index - b.index)
  const radius = g.distance(origin, multi)
  assert.deepEqual(
    tree.withinDistance(origin, radius),
    expected.filter((hit) => hit.distance <= radius),
  )
  assert.deepEqual(tree.nearestK(origin, 3), expected.slice(0, 3))
})

test('empty inputs, mismatched reference systems and invalid queries are explicit', () => {
  const tree = new g.STRtree([g.point([]), g.lineString([])])
  assert.equal(tree.size, 0)
  assert.deepEqual(tree.search([0, 0, 1, 1]), [])
  assert.equal(tree.nearest(origin), null)
  const projected = { ...origin, srid: 3857 },
    degrees = { ...origin, srid: 4326 }
  const one = new g.STRtree([projected])
  assert.deepEqual(one.query(g.point([])), [])
  assert.deepEqual(indices(one.query(g.point([]), 'disjoint')), [0])
  assert.equal(one.nearest(g.point([])), null)
  assert.throws(() => one.query(degrees), { code: 'SRID_MISMATCH' })
  assert.throws(() => one.nearest(degrees), { code: 'SRID_MISMATCH' })
  assert.throws(() => new g.STRtree([degrees, projected]), { code: 'SRID_MISMATCH' })
  assert.throws(() => new g.STRtree([origin], { nodeCapacity: 1 }), { code: 'INVALID_OPTION' })
  assert.throws(() => tree.search([1, 2, 0, 0]), { code: 'INVALID_OPTION' })
  assert.throws(() => tree.query(origin, 'unknown'), { code: 'INVALID_OPTION' })
  assert.throws(() => tree.nearestK(origin, 0), { code: 'INVALID_OPTION' })
  assert.throws(() => tree.nearest(origin, NaN), { code: 'INVALID_OPTION' })
  assert.throws(() => tree.withinDistance(origin, -1), { code: 'INVALID_OPTION' })
})

test('seeded mixed geometry queries agree with exhaustive scans', () => {
  let seed = 1781
  const int = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 33) - 16
  const item = (i) => {
    const x = int(),
      y = int()
    switch (i % 4) {
      case 0:
        return g.point(x, y)
      case 1:
        return g.box(x, y, x + 4, y + 7)
      case 2:
        return g.lineString([
          [x, y],
          [x + 4, y - 3],
          [x + 6, y + 2],
        ])
      default:
        return g.multiPoint([
          [x, y],
          [x - 8, y + 5],
        ])
    }
  }
  const values = [ring, origin, ...Array.from({ length: 78 }, (_, i) => item(i))]
  const tree = new g.STRtree(values, { nodeCapacity: 4 })
  for (const query of [ring, origin, ...Array.from({ length: 18 }, (_, i) => item(i))]) {
    const exhaustive = values
      .map((v, index) => ({ index, distance: g.distance(query, v) }))
      .sort((a, b) => a.distance - b.distance || a.index - b.index)
    const expected = exhaustive.slice(0, 9)
    const actual = tree.nearestK(query, 9)
    assert.deepEqual(indices(actual), indices(expected))
    for (const [i, hit] of actual.entries()) assert.ok(Math.abs(hit.distance - expected[i].distance) < 1e-12)
    assert.deepEqual(
      indices(tree.withinDistance(query, 3)),
      indices(exhaustive.filter((row) => row.distance <= 3)),
    )
    for (const name of [
      'intersects',
      'contains',
      'within',
      'covers',
      'touches',
      'overlaps',
      'crosses',
      'equals',
      'coveredBy',
      'disjoint',
    ]) {
      const matches = values.flatMap((v, index) => (g[name](query, v) ? [index] : []))
      assert.deepEqual(indices(tree.query(query, name)), matches, g.toWKT(query) + ' ' + name)
    }
  }
})

test('indexed and prepared XY probes match full predicates on interiors, boundaries and holes', () => {
  const locations = [origin, g.point(4, 0), g.point(-10, 0), g.point([5, 1, 72]), g.point(20, 6)]
  const tree = new g.STRtree(locations, { nodeCapacity: 2 })
  for (const shape of [
    origin,
    ring,
    g.lineString([
      [-10, 0],
      [4, 0],
    ]),
    g.point([]),
    g.polygon([]),
  ]) {
    const prepared = g.prepare(shape)
    try {
      for (const name of ['contains', 'covers', 'intersects', 'disjoint', 'touches']) {
        const expected = locations.map((p) => g[name](shape, p))
        assert.deepEqual(
          locations.map((p) => prepared.matches(p, name)),
          expected,
        )
        assert.deepEqual(
          indices(tree.query(shape, name)),
          expected.flatMap((included, i) => (included ? [i] : [])),
        )
      }
    } finally {
      prepared.dispose()
    }
  }
})

test('an underflowed geometry distance remains eligible for an inclusive index query', () => {
  const shape = g.box(1e-180, 1e-180, 1, 1)
  const measured = g.distance(origin, shape)
  const tree = new g.STRtree([shape, g.point(1e-180, 1e-180)])
  assert.equal(tree.nearest(origin, measured).distance, measured)
  assert.deepEqual(indices(tree.withinDistance(origin, measured)), [0])
})

test('one inclusive cutoff agrees across direct, prepared and indexed distances', () => {
  const shapes = [
    g.box(0.1, -0.3, 1.1, 0.3),
    g.lineString([
      [0.1, -0.3],
      [1.1, 0.3],
    ]),
  ]
  const queries = [
    origin,
    g.multiPoint([
      [0, 0],
      [-1, -1],
    ]),
  ]
  for (const query of queries) {
    for (const shape of shapes) {
      for (const [left, right] of [
        [query, shape],
        [shape, query],
      ]) {
        const radius = g.distance(left, right)
        const below = radius * (1 - Number.EPSILON)
        const prepared = g.prepare(left)
        const tree = new g.STRtree([right])
        try {
          assert.equal(prepared.distance(right), radius)
          assert.equal(tree.nearest(left, radius).distance, radius)
          for (const limit of [below, radius]) {
            const included = limit === radius
            assert.equal(g.distanceWithin(left, right, limit), included)
            assert.equal(prepared.distanceWithin(right, limit), included)
            assert.equal(tree.withinDistance(left, limit).length, Number(included))
          }
        } finally {
          prepared.dispose()
        }
      }
    }
  }
})

test('null geometries and typed empties leave source indices intact', () => {
  const data = [null, g.point([]), g.point(2, 1), null, g.point(1, 1)]
  const features = data.map((geometry, id) => ({ type: 'Feature', geometry, id, properties: null }))
  for (const tree of [
    new g.STRtree(features),
    new g.STRtree(features, { getGeometry: (feature) => feature.geometry }),
    new g.STRtree(data),
  ]) {
    assert.equal(tree.size, 2)
    assert.deepEqual(indices(tree.query(g.box(-2, -2, 2, 2))), [2, 4])
    assert.deepEqual(indices(tree.nearestK(origin, 10)), [4, 2])
    assert.deepEqual(indices(tree.withinDistance(g.point(1, 1), 0)), [4])
    assert.deepEqual(indices(tree.query(origin, 'disjoint')), [2, 4])
  }
  const index = new g.STRtree(features)
  assert.equal(index.nearest(origin).item, features[4])
  assert.equal(new g.STRtree([null, features[0]]).size, 0)
  for (const invalid of [undefined, { type: 'Feature' }, { type: 'Feature', geometry: undefined }]) {
    assert.throws(() => new g.STRtree([invalid]), { code: 'INVALID_GEOMETRY' })
  }
})

test('a decoded geometry column keeps complete rows and validates the selected field', () => {
  const rows = [{ site: null }, { site: g.point([]) }, { site: g.point(1, 1), id: 9007199254740995n }]
  const tree = new g.STRtree(rows, { geometryColumn: 'site' })
  assert.equal(tree.size, 1)
  const hit = tree.nearest(origin)
  assert.equal(hit.index, 2)
  assert.equal(hit.item, rows[2])
  assert.equal(hit.item.id, 9007199254740995n)
  assert.throws(() => new g.STRtree(rows, { geometryColumn: 'missing' }), /missing at row 0/)
  assert.throws(() => new g.STRtree(rows, { geometryColumn: 'site', getGeometry: (row) => row.site }), {
    code: 'INVALID_OPTION',
  })
  assert.throws(() => new g.STRtree([{ site: 'POINT (1 1)' }], { geometryColumn: 'site' }), {
    code: 'INVALID_GEOMETRY',
  })
})
