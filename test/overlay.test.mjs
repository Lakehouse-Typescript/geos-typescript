import test from 'node:test'
import assert from 'node:assert/strict'
import * as g from 'geos-typescript'

const a = g.box(0, 0, 4, 3)
const b = g.box(2, 1, 6, 4)
const hole = g.box(2, 2, 6, 6)
const shell = g.box(0, 0, 10, 10)
const donut = g.polygon([...shell.coordinates, ...hole.coordinates])

test('overlap, subtraction and symmetric difference conserve area', () => {
  const originals = structuredClone([a, b])
  assert.deepEqual(g.intersection(a, b).type, 'Polygon')
  assert.ok(g.equals(g.intersection(a, b), g.box(2, 1, 4, 3)))
  assert.equal(g.area(g.union(a, b)), 20)
  assert.equal(g.area(g.difference(a, b)), 8)
  assert.equal(g.area(g.symmetricDifference(a, b)), 16)
  assert.ok(g.equals(g.union(a, b), g.union(b, a)))
  assert.deepEqual([a, b], originals)
})

test('shared edges, corners and disjoint inputs retain GEOS dimension and empties', () => {
  const adjacent = g.box(4, 0, 8, 3),
    corner = g.box(4, 3, 6, 6),
    far = g.box(7, 7, 9, 9)
  assert.ok(
    g.equals(
      g.intersection(a, adjacent),
      g.lineString([
        [4, 3],
        [4, 0],
      ]),
    ),
  )
  assert.deepEqual(g.intersection(a, corner), g.point(4, 3))
  assert.deepEqual(g.intersection(a, far), g.polygon([]))
  assert.deepEqual(g.difference(a, a), g.polygon([]))
  assert.equal(g.union(a, corner).type, 'MultiPolygon')
  assert.ok(g.equals(g.union(a, adjacent), g.box(0, 0, 8, 3)))
  assert.equal(g.union(a, far).type, 'MultiPolygon')
  assert.ok(g.equals(g.union(a, g.polygon([])), a))
  assert.equal(g.toWKT(g.intersection(g.point([]), a)), 'POINT EMPTY')
})

test('holes, islands, concave shells and mixed-dimension intersections', () => {
  assert.ok(g.equals(g.difference(shell, hole), donut))
  assert.equal(g.area(donut), 84)
  assert.equal(g.length(donut), 56)
  assert.equal(g.area(g.intersection(donut, g.box(0, 0, 4, 4))), 12)
  assert.ok(g.equals(g.union(donut, hole), shell))
  assert.equal(g.union(donut, g.box(3, 3, 5, 5)).type, 'MultiPolygon')
  const cut = g.lineString([
    [0, 3],
    [10, 3],
  ])
  assert.ok(g.equals(g.intersection(donut, cut), g.fromWKT('MULTILINESTRING ((0 3, 2 3), (6 3, 10 3))')))
  const concave = g.fromWKT('POLYGON ((0 0,6 0,6 5,4 5,4 2,2 2,2 5,0 5,0 0))')
  assert.equal(g.intersection(concave, g.box(-1, 3, 7, 4)).type, 'MultiPolygon')
  const multipart = g.multiPolygon([a.coordinates, g.box(6, 0, 8, 3).coordinates])
  const result = g.intersection(multipart, g.box(1, 1, 6, 2))
  assert.equal(result.type, 'GeometryCollection')
  assert.deepEqual(result.geometries.map((o) => o.type).sort(), ['LineString', 'Polygon'])
  assert.equal(g.area(result), 3)
})

test('grid noding, collapsed edges and precision modes', () => {
  const left = g.box(0, 0, 1, 1),
    right = g.box(0.96, 0, 2, 1)
  assert.equal(g.intersection(left, right).type, 'Polygon')
  assert.equal(g.intersection(left, right, { gridSize: 0.1 }).type, 'LineString')
  assert.equal(g.area(g.union(left, right, { gridSize: 0.1 })), 2)
  assert.equal(g.area(g.symmetricDifference(left, right, { gridSize: 0.1 })), 2)
  assert.equal(g.area(g.difference(left, right, { gridSize: 0.1 })), 1)
  const tiny = g.lineString([
    [0, 0],
    [0.1, 0.1],
  ])
  assert.deepEqual(g.setPrecision(tiny, 1), g.lineString([]))
  for (const mode of ['pointwise', 'keepCollapsed'])
    assert.deepEqual(
      g.setPrecision(tiny, 1, mode),
      g.lineString([
        [0, 0],
        [0, 0],
      ]),
    )
  for (const gridSize of [-1, Infinity, NaN])
    assert.throws(() => g.union(left, right, { gridSize }), { code: 'INVALID_OPTION' })
  assert.throws(() => g.setPrecision(left, 1, 'bad'), { code: 'INVALID_OPTION' })
})

test('dissolve arrays, features, repeated shapes and empty collections', () => {
  const values = [a, a, { type: 'Feature', geometry: b, properties: { tag: 'zone' } }]
  assert.ok(g.equals(g.unaryUnion(values), g.union(a, b)))
  assert.ok(g.equals(g.unaryUnion(g.geometryCollection([a, b]), { gridSize: 1 }), g.union(a, b)))
  assert.deepEqual(g.unaryUnion([]), g.geometryCollection([]))
  assert.ok(g.equals(g.unaryUnion([g.point(0, 0), g.point(0, 0)]), g.point(0, 0)))
})

test('normalized geometries and derived shapes are independent copies', () => {
  const reversed = g.polygon([a.coordinates[0].toReversed()])
  assert.deepEqual(g.normalize(a), g.normalize(reversed))
  assert.ok(g.equals(g.convexHull(donut), shell))
  assert.ok(g.equals(g.envelope(donut), shell))
  assert.equal(g.length(g.boundary(donut)), 56)
  assert.deepEqual(g.centroid(a), g.point(2, 1.5))
  assert.ok(g.contains(donut, g.pointOnSurface(donut)))
  assert.deepEqual(g.centroid(g.polygon([])), g.point([]))
  const copy = g.normalize(a)
  copy.coordinates[0][0][0] = 77
  assert.equal(a.coordinates[0][0][0], 0)
})

test('coordinate references propagate through constructive operations and conflicts fail early', () => {
  const geo = { ...a, srid: 4326 },
    projected = { ...b, srid: 3857 }
  assert.equal(g.union(a, projected).srid, 3857)
  assert.equal(g.buffer(geo, 1).srid, 4326)
  assert.equal(g.intersection(geo, g.point(1, 2)).srid, 4326)
  for (const operation of [g.distance, g.intersection, g.union, g.nearestPoints, g.intersects])
    assert.throws(() => operation(geo, projected), { code: 'SRID_MISMATCH' })
  assert.throws(() => g.unaryUnion([geo, projected]), { code: 'SRID_MISMATCH' })
})

test('unary union preserves empty input families and exact equality measures vertex order', () => {
  for (const kind of [
    'POINT',
    'LINESTRING',
    'POLYGON',
    'MULTIPOINT',
    'MULTILINESTRING',
    'MULTIPOLYGON',
    'GEOMETRYCOLLECTION',
  ]) {
    const value = g.fromWKT(kind + ' EMPTY')
    assert.deepEqual(g.unaryUnion(value), value)
  }
  const line = g.lineString([
    [0, 0],
    [4, 0],
  ])
  const dense = g.densify(line, 2)
  assert.deepEqual(
    dense,
    g.lineString([
      [0, 0],
      [2, 0],
      [4, 0],
    ]),
  )
  assert.ok(g.equals(line, dense))
  assert.equal(g.equalsExact(line, dense), false)
  assert.ok(g.equalsExact(g.point(1, 1), g.point(1.01, 1), 0.02))
  for (const preserve of [true, false]) assert.deepEqual(g.simplify(dense, 0.01, preserve), line)
  assert.equal(g.length(g.minimumClearanceLine(a)), 3)
  assert.throws(() => g.densify(line, 0), { code: 'INVALID_OPTION' })
})
