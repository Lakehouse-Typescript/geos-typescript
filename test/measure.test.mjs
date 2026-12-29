import test from 'node:test'
import assert from 'node:assert/strict'
import * as g from 'geos-typescript'

const line = g.lineString([
  [0, 0],
  [10, 0],
])
const shell = g.box(0, 0, 10, 10)
const hole = g.box(2, 2, 8, 8)
const donut = g.polygon([...shell.coordinates, ...hole.coordinates])

test('point buffers follow the specified chord resolution, with an eight segment default', () => {
  for (const q of [1, 2, 8, 16, 64]) {
    const shape = g.buffer(g.point(0, 0), 2, q)
    assert.ok(g.isValid(shape))
    assert.equal(shape.coordinates[0].length, 4 * q + 1)
    assert.ok(Math.abs(g.area(shape) - 8 * q * Math.sin(Math.PI / (2 * q))) < 1e-12)
  }
  assert.equal(g.buffer(g.point(0, 0), 2).coordinates[0].length, 33)
  assert.equal(g.area(g.buffer(g.point(0, 0), 1, { capStyle: 'square' })), 4)
  assert.ok(g.isEmpty(g.buffer(g.point(0, 0), 1, { capStyle: 'flat' })))
})

test('caps, joins, mitre limits and signed single-sided offsets affect the output', () => {
  assert.ok(g.equals(g.buffer(line, 2, { capStyle: 'flat' }), g.box(0, -2, 10, 2)))
  assert.ok(g.equals(g.buffer(line, 2, { capStyle: 'square' }), g.box(-2, -2, 12, 2)))
  assert.ok(g.equals(g.buffer(line, 2, { singleSided: true }), g.box(0, 0, 10, 2)))
  assert.ok(g.equals(g.buffer(line, -2, { singleSided: true }), g.box(0, -2, 10, 0)))
  assert.equal(g.area(g.buffer(shell, 1, { joinStyle: 'mitre' })), 144)
  assert.equal(g.area(g.buffer(shell, 1, { joinStyle: 'bevel' })), 142)
  assert.ok(g.area(g.buffer(shell, 1, { joinStyle: 'mitre', mitreLimit: 1 })) < 144)
  assert.ok(
    g.equals(
      g.buffer(donut, 1, { joinStyle: 'mitre' }),
      g.difference(g.box(-1, -1, 11, 11), g.box(3, 3, 7, 7)),
    ),
  )
  assert.ok(g.equals(g.buffer(shell, -1), g.box(1, 1, 9, 9)))
  assert.ok(g.equals(g.buffer(shell, 0), shell))
  for (const [value, width] of [
    [shell, -5],
    [donut, -4],
    [line, 0],
    [line, -1],
    [g.point(0, 0), -2],
    [g.geometryCollection([]), 1],
  ])
    assert.deepEqual(g.buffer(value, width), g.polygon([]))
  assert.equal(
    g.buffer(
      g.multiPoint([
        [0, 0],
        [8, 0],
      ]),
      1,
    ).type,
    'MultiPolygon',
  )
})

test('closest points are ordered and use the polygon interior and hole boundary', () => {
  const center = g.point(5, 5)
  assert.equal(g.distance(donut, center), 3)
  assert.ok(g.distanceWithin(donut, center, 3))
  assert.equal(g.distanceWithin(donut, center, 2.999), false)
  assert.equal(g.distance(shell, center), 0)
  assert.deepEqual(g.nearestPoints(center, shell), [
    [5, 5],
    [5, 5],
  ])
  assert.deepEqual(g.nearestPoints(center, line), [
    [5, 5],
    [5, 0],
  ])
  assert.deepEqual(g.nearestPoints(line, center), [
    [5, 0],
    [5, 5],
  ])
  const crossing = g.lineString([
    [0, -1],
    [10, 1],
  ])
  assert.deepEqual(g.nearestPoints(line, crossing), [
    [5, 0],
    [5, 0],
  ])
  assert.equal(g.distance(g.point([1, 2, 30]), g.point([4, 6, 900])), 5)
  assert.equal(g.distance(g.geometryCollection([g.point(0, 20), line]), center), 5)
  assert.equal(
    g.distance(
      g.multiPoint([
        [0, 0],
        [1, 1],
      ]),
      g.point(4, 5),
    ),
    5,
  )
  assert.equal(g.minimumClearance(shell), 10)
  assert.equal(g.minimumClearance(center), Infinity)
  assert.equal(
    g.hausdorffDistance(
      line,
      g.lineString([
        [0, 3],
        [10, 3],
      ]),
    ),
    3,
  )
  assert.equal(
    g.hausdorffDistance(
      line,
      g.lineString([
        [0, 3],
        [10, 3],
      ]),
      0.25,
    ),
    3,
  )
})

test('empty operands have consistent distance semantics', () => {
  const empty = g.point([])
  assert.equal(g.distance(empty, shell), Infinity)
  assert.equal(g.nearestPoints(shell, empty), null)
  assert.equal(g.distanceWithin(empty, empty, 0), false)
  assert.ok(Number.isNaN(g.hausdorffDistance(empty, line)))
  assert.equal(g.area(empty), 0)
  assert.equal(g.length(empty), 0)
})

test('prepared predicates, distances and DE-9IM preserve boundary distinctions', () => {
  const edge = g.point(2, 5),
    inside = g.point(1, 1),
    outside = g.point(3, 3)
  assert.equal(g.relate(donut, inside), '0F2FF1FF2')
  assert.ok(g.relatePattern(donut, edge, '***T*****'))
  const source = structuredClone(donut),
    prepared = g.prepare(source)
  source.coordinates.length = 0
  try {
    assert.ok(prepared.contains(inside))
    assert.ok(prepared.containsProperly(inside))
    assert.equal(prepared.contains(edge), false)
    assert.equal(prepared.containsProperly(donut), false)
    assert.ok(prepared.covers(edge))
    assert.ok(prepared.intersects(edge))
    assert.equal(prepared.distance(outside), 1)
    assert.ok(prepared.distanceWithin(outside, 1))
    assert.equal(prepared.distance(g.point([])), Infinity)
    assert.equal(prepared.nearestPoints(g.point([])), null)
    assert.equal(prepared.distanceWithin(g.point([]), 100), false)
    assert.deepEqual(prepared.nearestPoints(g.point(-3, 4)), [
      [0, 4],
      [-3, 4],
    ])
    for (const p of [inside, edge, outside, line, shell, hole, donut, g.point([])])
      for (const name of [
        'intersects',
        'disjoint',
        'contains',
        'covers',
        'within',
        'coveredBy',
        'crosses',
        'overlaps',
        'touches',
        'equals',
      ])
        assert.equal(prepared.matches(p, name), g[name](donut, p), name)
  } finally {
    prepared.dispose()
  }
  prepared.dispose()
  assert.throws(() => prepared.covers(inside), { code: 'DISPOSED' })
})

test('invalid options produce stable errors before any GEOS work', () => {
  for (const opts of [
    -1,
    1.1,
    0,
    4097,
    { capStyle: 'bad' },
    { joinStyle: 'bad' },
    { mitreLimit: 0 },
    { singleSided: 0 },
  ])
    assert.throws(() => g.buffer(line, 1, opts), { code: 'INVALID_OPTION' })
  for (const value of [NaN, Infinity, -Infinity])
    assert.throws(() => g.buffer(line, value), { code: 'INVALID_OPTION' })
  assert.throws(() => g.distanceWithin(line, shell, -1), { code: 'INVALID_OPTION' })
  assert.throws(() => g.hausdorffDistance(shell, line, 0), { code: 'INVALID_OPTION' })
  assert.throws(() => g.relatePattern(shell, line, '*'), { code: 'INVALID_OPTION' })
})

test('a measured point distance is inclusive for raw, prepared, and indexed queries', () => {
  const start = g.point(0, 0)
  const prepared = g.prepare(start)
  try {
    for (const end of [g.point(1, 6), g.point(1, 12), g.point(1, 21), g.point(2, 7), g.point(5, 31)]) {
      const d = g.distance(start, end)
      assert.equal(prepared.distance(end), d)
      assert.equal(g.distanceWithin(start, end, d), true)
      assert.ok(prepared.distanceWithin(end, d))
      assert.equal(new g.STRtree([end]).nearest(start, d).distance, d)
      assert.equal(g.distanceWithin(start, end, d - 1e-10), false)
    }
  } finally {
    prepared[Symbol.dispose]()
  }
  for (const x of [1e-200, 1e200]) {
    const end = g.point(x, 0)
    const snapshot = g.prepare(start)
    try {
      assert.equal(snapshot.distance(end), x)
      assert.ok(snapshot.distanceWithin(end, x))
      assert.deepEqual(snapshot.nearestPoints(end), [
        [0, 0],
        [x, 0],
      ])
      assert.deepEqual(g.nearestPoints(start, end), snapshot.nearestPoints(end))
    } finally {
      snapshot.dispose()
    }
    assert.equal(g.distance(start, end), x)
    assert.equal(g.distanceWithin(start, end, x), true)
    assert.equal(new g.STRtree([end]).nearest(start, x).distance, x)
  }
})
