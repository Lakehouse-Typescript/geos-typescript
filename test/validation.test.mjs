import assert from 'node:assert/strict'
import test from 'node:test'
import * as g from 'geos-typescript'

const bow = g.fromWKT('POLYGON ((0 0, 2 2, 0 2, 2 0, 0 0))')

test('validation distinguishes malformed input from topological invalidity', () => {
  assert.deepEqual(g.validate(bow), {
    valid: false,
    reason: 'Self-intersection',
    location: [1, 1],
    path: null,
  })
  assert.equal(g.isValidReason(bow), 'Self-intersection[1 1]')
  assert.equal(g.isValidReason(g.point([])), 'Valid Geometry')
  assert.deepEqual(g.validate(g.geometryCollection([])), { valid: true })
  assert.doesNotThrow(() => g.assertGeometry(bow))
  const open = {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [4, 0],
        [4, 4],
        [0, 4],
      ],
    ],
  }
  assert.deepEqual(g.validate(open), {
    valid: false,
    reason: 'Ring is not closed',
    location: [0, 0],
    path: '$.coordinates[0]',
  })
  assert.throws(() => g.polygon(open.coordinates), { code: 'INVALID_GEOMETRY' })
  assert.throws(() => g.makeValid(open), { code: 'INVALID_GEOMETRY' })
  const nested = {
    type: 'Feature',
    geometry: {
      type: 'GeometryCollection',
      geometries: [g.point(0, 0), { type: 'Point', coordinates: [0, Infinity] }],
    },
  }
  assert.equal(g.validate(nested).path, '$.geometry.geometries[1].coordinates[1]')
  assert.throws(() => g.assertGeometry(nested), { code: 'INVALID_GEOMETRY' })
})

test('runtime checks reject malformed coordinates, sparse arrays and cyclic collections', () => {
  const cyclic = { type: 'GeometryCollection', geometries: [] }
  cyclic.geometries.push(cyclic)
  for (const invalid of [
    undefined,
    null,
    {},
    'Point',
    false,
    cyclic,
    { type: 'Feature', geometry: null },
    { type: 'Point', coordinates: [NaN, 0] },
    { type: 'Point', coordinates: [1] },
    { type: 'Point', coordinates: Array(2) },
    { type: 'LineString', coordinates: [[1, 2]] },
    {
      type: 'LineString',
      coordinates: [
        [1, 2],
        [0, 0, 0],
      ],
    },
    { type: 'Point', coordinates: [1, 2, 3, 4, 5] },
    { type: 'Polygon', coordinates: [[]] },
    { type: 'MultiPolygon', coordinates: [null] },
    { type: 'Point', coordinates: [0, 1], layout: 'XYZ' },
    { type: 'Point', coordinates: [1, 2], srid: -1 },
    { type: 'GeometryCollection', geometries: null },
    { type: 'MultiPoint', coordinates: [null] },
  ]) {
    assert.equal(g.isValid(invalid), false)
    assert.throws(() => g.bounds(invalid), { code: 'INVALID_GEOMETRY' })
  }
  assert.throws(() => g.box(3, 0, 1, 2), { code: 'INVALID_OPTION' })
  assert.throws(() => g.box(1, 0, 1, 2), { code: 'INVALID_OPTION' })
  assert.throws(() => g.validate(bow, { allowSelfTouchingRingFormingHole: 42 }), { code: 'INVALID_OPTION' })
})

test('GEOS checks holes, nested shells, disconnected interiors and collapsed components', () => {
  for (const [wkt, reason] of [
    ['POLYGON ((0 0,4 0,4 4,0 4,0 0),(3 5,4 5,4 6,3 5))', 'Hole lies outside shell'],
    ['POLYGON ((0 0,0 4,4 4,4 0,0 0),(2 0,3 2,2 4,1 2,2 0))', 'Interior is disconnected'],
    ['POLYGON ((0 0,0 6,6 6,6 0,0 0),(1 1,4 1,4 4,1 4,1 1),(2 2,3 2,3 3,2 3,2 2))', 'Holes are nested'],
    ['MULTIPOLYGON (((0 0,0 2,2 2,2 0,0 0)),((1 1,1 3,3 3,3 1,1 1)))', 'Self-intersection'],
    ['MULTIPOLYGON (((0 0,0 8,8 8,8 0,0 0)),((1 1,1 3,3 3,3 1,1 1)))', 'Nested shells'],
    ['LINESTRING (0 0,0 0)', 'Too few points in geometry component'],
  ]) {
    const geom = g.fromWKT(wkt),
      result = g.validate(geom)
    assert.equal(result.reason, reason, wkt)
    assert.ok(result.location.every(Number.isFinite))
    assert.ok(g.isValid(g.makeValid(geom)))
  }
  const crossing = g.lineString(bow.coordinates[0])
  assert.ok(g.isValid(crossing))
  assert.equal(g.isSimple(crossing), false)
  assert.ok(
    g.isValid(
      g.multiPoint([
        [1, 1],
        [1, 1],
      ]),
    ),
  )
})

test('repair preserves lower dimensions or drops collapsed pieces by request', () => {
  const repaired = g.makeValid(bow)
  assert.equal(repaired.type, 'MultiPolygon')
  assert.equal(g.area(repaired), 2)
  assert.ok(g.isValid(repaired))
  const collapsed = g.fromWKT('POLYGON ((0 0,2 0,1 0,0 0))')
  assert.equal(g.makeValid(collapsed).type, 'LineString')
  assert.deepEqual(g.makeValid(collapsed, { method: 'structure', keepCollapsed: false }), g.polygon([]))
  assert.throws(() => g.makeValid(bow, { keepCollapsed: false }), { code: 'INVALID_OPTION' })
  assert.throws(() => g.makeValid(bow, { method: 'other' }), { code: 'INVALID_OPTION' })
})

test('a GEOS exception releases inputs and preserves later operations', () => {
  for (let i = 0; i < 100; i++) {
    assert.throws(() => g.intersection(bow, g.box(0, 0, 2, 2)), {
      code: 'GEOS_ERROR',
      message: /TopologyException/,
    })
    assert.ok(g.isValid(g.makeValid(bow)))
    assert.equal(g.area(g.box(0, 0, 2, 2)), 4)
  }
})

test('empty interior rings and collapsed shells follow GEOS validity rules', () => {
  const tri = g.fromWKT('POLYGON ((0 0, 1 0, 0 1, 0 0), EMPTY)')
  assert.equal(g.area(tri), 0.5)
  assert.ok(g.isValid(tri))
  assert.deepEqual(g.fromWKT('POLYGON (EMPTY, EMPTY)'), g.polygon([]))
  assert.throws(() => g.fromWKT('POLYGON (EMPTY, (1 1, 2 1, 1 2, 1 1))'), { code: 'INVALID_WKT' })
  const collapsed = g.fromWKT('POLYGON ((0 0, 10 10, 0 0))')
  assert.equal(g.isSimple(collapsed), false)
  assert.equal(g.validate(collapsed).reason, 'Too few points in geometry component')
  assert.equal(g.makeValid(collapsed).type, 'LineString')
  const source = g.geometryCollection([g.point([]), g.lineString([]), bow])
  const repaired = g.makeValid(source, { gridSize: 0.1 })
  assert.deepEqual(repaired.geometries.slice(0, 2), source.geometries.slice(0, 2))
  assert.equal(repaired.geometries[2].type, 'MultiPolygon')
  assert.throws(() => g.prepare({ type: 'Point', coordinates: [NaN, 1] }), { code: 'INVALID_GEOMETRY' })
})

test('self-touching shell validity follows the requested GEOS flag', () => {
  const value = g.fromWKT('POLYGON ((0 0,4 0,4 4,0 4,0 2,1 3,2 2,1 1,0 2,0 0))')
  assert.equal(g.validate(value).reason, 'Ring Self-intersection')
  assert.equal(g.isValid(value, { allowSelfTouchingRingFormingHole: true }), true)
})

test('malformed options are rejected consistently by JavaScript entry points', () => {
  const p = g.point(0, 0)
  for (const options of [null, 'bad', true, []]) {
    for (const call of [
      () => g.validate(p, options),
      () => g.makeValid(p, options),
      () => g.buffer(p, 1, options),
      () => g.union(p, p, options),
      () => g.unaryUnion(p, options),
      () => g.toWKT(p, options),
      () => g.toWKB(p, options),
      () => new g.STRtree([p], options),
    ])
      assert.throws(call, { code: 'INVALID_OPTION' })
  }
  assert.throws(() => g.toWKT(p, { includeSRID: 1 }), { code: 'INVALID_OPTION' })
  assert.throws(() => g.union(p, p, { gridSize: null }), { code: 'INVALID_OPTION' })
})

test('prepared calls guard their snapshot during input processing', () => {
  const snapshot = g.prepare(g.box(0, 0, 5, 5))
  const input = {
    type: 'Point',
    get coordinates() {
      snapshot.dispose()
      return [1, 1]
    },
  }
  assert.throws(() => snapshot.contains(input), { code: 'DISPOSED' })
})
