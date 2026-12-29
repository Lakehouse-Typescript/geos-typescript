import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import * as g from 'geos-typescript'

const local = process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python'
const python = process.env.PYTHON ?? (existsSync(local) ? local : 'python3')
const binary = (shape) => g.toHex(g.toWKB(shape))
const data = {
  pairs: [],
  buffers: [],
  validation: [],
  encodings: [],
  searches: [],
  engine: g.geosVersion,
}
const shapes = [
  g.point(0, 0),
  g.point(5, 5),
  g.point(2, 4),
  g.box(0, 0, 10, 10),
  g.box(10, 0, 14, 12),
  g.box(10, 10, 11, 11),
  g.polygon([g.box(0, 0, 10, 10).coordinates[0], g.box(2, 2, 8, 8).coordinates[0]]),
  g.fromWKT('POLYGON ((0 0,8 0,8 8,5 8,5 4,3 4,3 8,0 8,0 0))'),
  g.lineString([
    [-1, 4],
    [12, 4],
  ]),
  g.lineString([
    [0, 0],
    [4, 4],
    [9, 1],
  ]),
  g.multiPoint([
    [0, 0],
    [3, 7],
    [30, 30],
  ]),
  g.multiLineString([
    [
      [1, 0],
      [5, 0],
    ],
    [
      [2, 3],
      [7, 3],
    ],
  ]),
  g.multiPolygon([g.box(-5, -4, -1, 1).coordinates, g.box(1, -1, 3, 2).coordinates]),
]
const predicates = [
  'intersects',
  'contains',
  'covers',
  'coveredBy',
  'within',
  'disjoint',
  'overlaps',
  'touches',
  'crosses',
  'equals',
]
function pair(a, b, gridSize = 0) {
  data.pairs.push({
    a: g.toWKT(a),
    b: g.toWKT(b),
    gridSize,
    overlay: ['intersection', 'union', 'difference', 'symmetricDifference'].map((op) =>
      binary(g[op](a, b, { gridSize })),
    ),
    distance: g.distance(a, b),
    nearest: g.nearestPoints(a, b),
    relation: g.relate(a, b),
    predicates: predicates.map((op) => g[op](a, b)),
  })
}
for (const a of shapes) for (const b of shapes) pair(a, b)
let seed = 1379
const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
function radial(cx, cy) {
  const points = Array.from({ length: 9 }, (_, i) => {
    const a = (i * Math.PI * 2) / 9,
      r = 1 + rand() * 3
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)]
  })
  return g.polygon([[...points, points[0]]])
}
for (let i = 0; i < 100; i++) {
  const x = i % 3 === 0 ? 1e8 : 0,
    y = i % 4 === 0 ? -1e6 : 0
  const a = radial(x, y),
    b = radial(x + 1, y + 1)
  pair(a, b, i % 2 === 0 ? 0 : 0.125)
  if (i < 25) shapes.push(a)
}
for (const a of shapes) {
  for (const [width, options] of [
    [-0.2, {}],
    [0, {}],
    [1, {}],
    [2, { joinStyle: 'mitre', mitreLimit: 2, capStyle: 'square' }],
    [0.5, { quadrantSegments: 2, joinStyle: 'bevel', capStyle: 'flat' }],
  ])
    data.buffers.push({ a: g.toWKT(a), width, options, output: binary(g.buffer(a, width, options)) })
}
for (const width of [-2, 2]) {
  const a = g.lineString([
      [0, 0],
      [5, 0],
      [6, 4],
    ]),
    options = { singleSided: true }
  data.buffers.push({ a: g.toWKT(a), width, options, output: binary(g.buffer(a, width, options)) })
}

for (const wkt of [
  'POLYGON ((0 0,5 5,0 5,5 0,0 0))',
  'POLYGON ((0 0,2 0,1 0,0 0))',
  'LINESTRING (1 1,1 1)',
  'POLYGON ((0 0,4 0,4 4,0 4,0 0),(3 5,4 5,4 6,3 5))',
  'MULTIPOLYGON (((0 0,0 2,2 2,2 0,0 0)),((1 1,1 3,3 3,3 1,1 1)))',
  ...shapes.slice(0, 13).map((s) => g.toWKT(s)),
]) {
  const value = g.fromWKT(wkt)
  data.validation.push({
    wkt,
    result: g.validate(value),
    linework: binary(g.makeValid(value)),
    structure: binary(g.makeValid(value, { method: 'structure', keepCollapsed: false })),
  })
}
const tree = new g.STRtree(shapes, { nodeCapacity: 4 })
data.indexed = shapes.map((v) => g.toWKT(v))
for (const value of [
  ...shapes.slice(0, 13),
  ...Array.from({ length: 30 }, () => g.point(rand() * 20 - 5, rand() * 20 - 5)),
]) {
  const index = (hit) => hit.index
  data.searches.push({
    wkt: g.toWKT(value),
    query: tree.query(value).map(index),
    near: tree.withinDistance(value, 2).map(index),
    first: tree.nearest(value).distance,
  })
}
for (const shape of [
  ...shapes,
  g.point([]),
  g.lineString([]),
  g.polygon([]),
  g.point([1, 2, 5]),
  g.fromWKT('POINT M (1 2 3)'),
  g.fromWKT('LINESTRING ZM (1 2 3 4, 5 6 7 8)'),
]) {
  for (const flavor of ['iso', 'extended'])
    for (const byteOrder of ['little', 'big']) {
      const srid = flavor === 'iso' ? undefined : 3857
      data.encodings.push({
        wkt: g.toWKT(shape),
        flavor,
        byteOrder,
        hex: g.toHex(g.toWKB({ ...shape, srid }, { flavor, byteOrder })),
      })
    }
}
execFileSync(python, ['scripts/reference.py'], {
  input: JSON.stringify(data),
  stdio: ['pipe', 'inherit', 'inherit'],
})
