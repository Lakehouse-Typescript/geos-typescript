import assert from 'node:assert/strict'
import test from 'node:test'
import * as g from 'geos-typescript/io'

const examples = [
  'POINT (1.5 -2.45)',
  'LINESTRING (0 0, 2 1, -4 0)',
  'POLYGON ((0 0, 4 0, 4 4, 0 4, 0 0), (1 1, 1 2, 2 2, 1 1))',
  'MULTIPOINT ((1 2), EMPTY, (2 3))',
  'MULTILINESTRING (EMPTY, (0 1, 2 3))',
  'MULTIPOLYGON (((0 0, 0 1, 1 0, 0 0)), EMPTY, ((2 2, 5 2, 2 3, 2 2)))',
  'GEOMETRYCOLLECTION (POINT EMPTY, LINESTRING (1 2, 3 4), GEOMETRYCOLLECTION (POINT (1 3)))',
  'POINT M (4 3 2)',
  'POINT Z (3 4 9)',
  'POINT ZM (1 2 3 4)',
  'MULTILINESTRING Z (EMPTY, (0 1 2, 2 3 4))',
  'MULTIPOINT M ((1 2 3), (3 4 5))',
  'MULTIPOLYGON ZM (((1 0 5 6, 3 0 4 3, 4 2 4 3, 1 0 5 6)))',
  'GEOMETRYCOLLECTION (POINT M (1 2 5), POINT Z (2 3 4), POINT (4 5))',
  'GEOMETRYCOLLECTION (POINT EMPTY, MULTIPOLYGON Z EMPTY)',
  'GEOMETRYCOLLECTION (GEOMETRYCOLLECTION (POINT (1 2), POINT Z (1 2 3)))',
]
for (const name of [
  'POINT',
  'LINESTRING',
  'POLYGON',
  'MULTIPOINT',
  'MULTILINESTRING',
  'MULTIPOLYGON',
  'GEOMETRYCOLLECTION',
])
  for (const suffix of ['', ' Z', ' M', ' ZM']) examples.push(name + suffix + ' EMPTY')

test('WKT, both WKB byte orders, ISO dimensions, EWKB and hex round-trip all seven families', () => {
  for (const wkt of examples) {
    const shape = g.fromWKT(wkt)
    assert.equal(g.toWKT(shape), wkt)
    for (const byteOrder of ['little', 'big'])
      for (const flavor of ['iso', 'extended']) {
        const encoded = g.toWKB(shape, { byteOrder, flavor })
        assert.deepEqual(g.fromWKB(encoded), shape, wkt)
        assert.deepEqual(g.fromWKB(g.toHex(encoded)), shape, wkt)
        assert.deepEqual(g.fromWKB(encoded.buffer), shape, wkt)
        const padded = Buffer.concat([Buffer.from([9, 7, 5]), encoded, Buffer.from([1, 2])])
        assert.deepEqual(g.fromWKB(padded.subarray(3, -2)), shape, wkt)
      }
  }
})

test('published WKB format examples and explicit SRID handling', () => {
  const p = g.point(1, 2)
  assert.equal(g.toHex(g.toWKB(p)), '0101000000000000000000f03f0000000000000040')
  assert.equal(g.toHex(g.toWKB(p, { byteOrder: 'big' })), '00000000013ff00000000000004000000000000000')
  assert.equal(g.toHex(g.toWKB(g.point([]))), '0101000000000000000000f87f000000000000f87f')
  const geo = g.fromWKT('srid = 4326; point (1 2)')
  assert.deepEqual(geo, { ...p, srid: 4326 })
  assert.equal(g.toHex(g.toWKB(geo)), '0101000020e6100000000000000000f03f0000000000000040')
  assert.equal(g.toWKT(g.fromWKB(g.toWKB(geo)), { includeSRID: true }), 'SRID=4326;POINT (1 2)')
  assert.deepEqual(g.fromWKB(g.toWKB(geo, { flavor: 'iso' })), p)
  assert.equal(g.toWKT(g.fromWKT('  multiPoint (1 2, 3 4)  ')), 'MULTIPOINT ((1 2), (3 4))')
  assert.equal(g.toWKT(g.fromWKT('POINTZ (+1. -2.5e-3 .21)'), { precision: 2 }), 'POINT Z (1 0 0.21)')
  assert.equal(
    g.toWKT(g.fromWKT('GEOMETRYCOLLECTION M (POINT (1 2 3))')),
    'GEOMETRYCOLLECTION M (POINT M (1 2 3))',
  )
  const precise = g.point(Number.MIN_VALUE, 1.0000000000000002)
  assert.deepEqual(g.fromWKT(g.toWKT(precise)), precise)
})

test('bounds use coordinates and ignore stale metadata, empty members and extra ordinates', () => {
  assert.deepEqual(g.bounds({ ...g.point([1, 2, 3]), bbox: [-1, -1, 8, 9] }), [1, 2, 1, 2])
  const values = g.geometryCollection([
    g.multiPoint([[], [2, 3], [-3, 6]]),
    g.multiLineString([
      [],
      [
        [0, -3],
        [1, 0],
      ],
    ]),
  ])
  assert.deepEqual(g.bounds(values), [-3, -3, 2, 6])
  assert.ok(g.isEmpty(g.geometryCollection([g.multiPoint([[], []]), g.polygon([])])))
  assert.equal(g.bounds(g.point([])), null)
})

test('WKT consumes one complete value and rejects ambiguous syntax and non-finite data', () => {
  for (const text of [
    null,
    '',
    'rubbish',
    'POINT()',
    'POINT (1)',
    'POINT (1-2)',
    'POINT(0 0 1 2 3)',
    'POINT (1 2))',
    'POINT (1 2) POINT (0 0)',
    'POINT(1e999 2)',
    'POINT(NaN NaN)',
    'POINT Z(1 2)',
    'POINT M(1 2 3 4)',
    'POINT(1 2)\0xx',
    'SRID=-1;POINT EMPTY',
    'POINT XX EMPTY',
    'GEOMETRYCOLLECTION Z (POINT M EMPTY)',
    'POLYGON ((1 1,2 2,3 3,4 4))',
    'LINESTRING(1 2,3 4 5)',
    'GEOMETRYCOLLECTION ('.repeat(70) + 'POINT (0 0)' + ')'.repeat(70),
  ])
    assert.throws(() => g.fromWKT(text), { code: 'INVALID_WKT' }, String(text))
  assert.throws(() => g.toWKT(g.point(0, 0), { precision: -1 }), { code: 'INVALID_OPTION' })
})

test('WKB checks excessive counts, type flags, member types, partial coordinates and trailing bytes', () => {
  const bytes = g.toWKB(g.fromWKT(examples[2]))
  for (let i = 0; i < bytes.length; i++)
    assert.throws(() => g.fromWKB(bytes.subarray(0, i)), { code: 'INVALID_WKB' })
  for (const data of [
    'bad',
    'gg',
    '',
    undefined,
    new Uint16Array(),
    '0201000000',
    '0100000000',
    '0102000000ffffffff',
    '010400000001000000010200000000000000',
    '010500000001000000010200008000000000',
    '0101000000000000000000f87f0000000000000040',
    '0101000000000000000000f03f000000000000004000',
    '010700000001000000'.repeat(70) + '010700000000000000',
  ])
    assert.throws(() => g.fromWKB(data), { code: 'INVALID_WKB' })
  assert.throws(() => g.toWKB(g.point(0, 0), { byteOrder: 1 }), { code: 'INVALID_OPTION' })
  assert.throws(() => g.toWKB(g.point(0, 0), { flavor: 'abc' }), { code: 'INVALID_OPTION' })
})

test('a structurally invalid binary geometry reports a WKB error with its coordinate path', () => {
  const invalid = '010200000001000000000000000000f03f0000000000000040'
  assert.throws(() => g.fromWKB(invalid), { code: 'INVALID_WKB', path: '$.coordinates' })
})

test('GeoArrow and GeoParquet dimensions distinguish measures from elevation', () => {
  const point = { type: 'Point', coordinates: [3, 4, 15], dimensions: 'XYM' }
  const line = {
    type: 'LineString',
    coordinates: [
      [0, 0, 5],
      [3, 4, 15],
    ],
    dimensions: 'XYM',
  }
  const empty = { type: 'Point', coordinates: [], dimensions: 'XYZM' }
  const collection = {
    type: 'GeometryCollection',
    dimensions: 'XYM',
    geometries: [
      { type: 'Point', coordinates: [1, 2, 9] },
      { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [] }] },
    ],
  }
  for (const [geometry, text] of [
    [point, 'POINT M (3 4 15)'],
    [line, 'LINESTRING M (0 0 5, 3 4 15)'],
    [empty, 'POINT ZM EMPTY'],
    [collection, 'GEOMETRYCOLLECTION M (POINT M (1 2 9), GEOMETRYCOLLECTION M (POINT M EMPTY))'],
  ]) {
    assert.equal(g.toWKT(geometry), text)
    for (const flavor of ['iso', 'extended']) {
      const bytes = g.toWKB(geometry, { flavor })
      assert.deepEqual(bytes, g.toWKB(g.fromWKT(text), { flavor }))
      assert.equal(g.toWKT(g.fromWKB(bytes)), text)
    }
  }
  assert.equal(g.toWKT({ ...point, layout: 'XYM' }), 'POINT M (3 4 15)')
  for (const bad of [
    { ...point, layout: 'XYZ' },
    { ...point, dimensions: 'XY' },
    { ...point, dimensions: null },
    { ...point, dimensions: 'XYY' },
    { ...collection, geometries: [{ ...point, dimensions: 'XYZ' }] },
    { ...collection, geometries: [{ type: 'Point', layout: 'XYZ', coordinates: [1, 2, 3] }] },
  ]) {
    assert.throws(() => g.toWKB(bad), { code: 'INVALID_GEOMETRY' })
  }
})
