import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as g from 'geos-typescript'

const dir = process.argv[2] ?? process.env.GEOS_TESTS
if (!dir) throw new Error('Pass the path to the GEOS tests/xmltester/tests directory')
const output = execFileSync(process.env.PYTHON ?? 'python3', ['scripts/xml-cases.py', dir], {
  encoding: 'utf8',
  maxBuffer: 32 * 1024 ** 2,
})
const predicates = [
  'contains',
  'coveredBy',
  'covers',
  'crosses',
  'disjoint',
  'equals',
  'intersects',
  'overlaps',
  'touches',
  'within',
]
const names = new Map(predicates.map((p) => [p.toLowerCase(), p]))
names.set('equalstopo', 'equals')
const unary = {
  isvalid: 'isValid',
  issimple: 'isSimple',
  getboundary: 'boundary',
  getcentroid: 'centroid',
  getinteriorpoint: 'pointOnSurface',
  convexhull: 'convexHull',
  makevalid: 'makeValid',
  minclearance: 'minimumClearance',
  minclearanceline: 'minimumClearanceLine',
}
const overlay = {
  intersection: 'intersection',
  union: 'union',
  difference: 'difference',
  symdifference: 'symmetricDifference',
}
const unsupported = /\b(?:LINEARRING|CURVEPOLYGON|CIRCULARSTRING|COMPOUNDCURVE|MULTICURVE|MULTISURFACE)\b/i
const skipped = new Map()
const errors = []
let passed = 0
function skip(key) {
  skipped.set(key, (skipped.get(key) ?? 0) + 1)
}
function parse(text) {
  return /^[0-9a-f]+$/i.test(text) ? g.fromWKB(text) : g.fromWKT(text)
}
function checkGeometry(actual, expected, bufferWidth, operation) {
  assert.ok(g.isValid(actual), g.isValidReason(actual))
  if (g.isEmpty(actual) || g.isEmpty(expected)) {
    assert.ok(g.isEmpty(actual) && g.isEmpty(expected))
    assert.equal(actual.type, expected.type)
    return
  }
  const normalized = g.normalize(actual),
    reference = g.normalize(expected)
  if (g.equalsExact(normalized, reference)) return
  if (operation === 'union' && g.equals(actual, expected)) return
  if (bufferWidth !== undefined) {
    assert.equal(actual.type, expected.type)
    assert.ok(g.area(g.symmetricDifference(actual, expected)) < 1e-3 * g.area(expected))
    assert.ok(
      g.hausdorffDistance(g.boundary(actual), g.boundary(expected), 0.25) <=
        Math.max(1e-8, Math.abs(bufferWidth) / 100),
    )
    return
  }
  // Upstream unions permit a small coordinate tolerance when the vertex sequence matches.
  const [x0, y0, x1, y1] = g.bounds(expected)
  if (operation === 'union' && g.equalsExact(normalized, reference, Math.min(x1 - x0, y1 - y0) * 1e-9)) return
  assert.fail('expected ' + g.toWKT(expected).slice(0, 130) + ', got ' + g.toWKT(actual).slice(0, 130))
}

// Check conservation across all five overlays, including both difference directions.
function areaDelta(a, b) {
  const left = g.area(a),
    right = g.area(b)
  const results = [
    g.intersection(a, b),
    g.union(a, b),
    g.difference(a, b),
    g.difference(b, a),
    g.symmetricDifference(a, b),
  ]
  for (const result of results) assert.ok(g.isValid(result), 'Invalid overlay output')
  const [common, combined, onlyLeft, onlyRight, xor] = results.map(g.area)
  const deviations = [
    left - common - onlyLeft,
    right - common - onlyRight,
    onlyLeft + onlyRight - xor,
    common + xor - combined,
    combined - common - onlyLeft - onlyRight,
  ]
  return Math.max(...deviations.map(Math.abs)) / (left + right || 1)
}

for (const row of output.trim().split('\n')) {
  const fixture = JSON.parse(row)
  for (const op of fixture.ops) {
    const name = op.name.toLowerCase(),
      base = name.replace(/(sr|ng|sin)$/, '')
    if (unsupported.test(fixture.a + ' ' + fixture.b)) {
      skip('non-simple-feature type')
      continue
    }
    if (!(
      names.has(name) ||
      name in unary ||
      base in overlay ||
      [
        'distance',
        'iswithindistance',
        'overlayareatest',
        'unionarea',
        'unionlength',
        'relate',
        'buffer',
        'buffermitredjoin',
        'equalsexact',
        'equalsnorm',
        'densify',
        'simplifydp',
        'simplifytp',
      ].includes(name)
    )) {
      skip(name)
      continue
    }
    try {
      const reverse = op.arg1?.toLowerCase() === 'b'
      const left = reverse ? fixture.b : fixture.a,
        right = reverse ? fixture.a : fixture.b
      let actual, bufferWidth
      if (name === 'isvalid' && /\bNaN\b/i.test(left)) {
        assert.throws(() => parse(left), { code: 'INVALID_WKT' })
        actual = false
      } else {
        const a = parse(left),
          b = right ? parse(right) : undefined
        if (names.has(name)) {
          const predicate = names.get(name)
          if (fixture.prepared) {
            const p = g.prepare(a)
            try {
              actual = p.matches(b, predicate)
            } finally {
              p.dispose()
            }
          } else actual = g[predicate](a, b)
        } else if (name === 'makevalid')
          actual = g.makeValid(a, { gridSize: fixture.scale ? 1 / fixture.scale : 0 })
        else if (name === 'equalsexact') actual = g.equalsExact(a, b)
        else if (name === 'equalsnorm') actual = g.equalsExact(g.normalize(a), g.normalize(b))
        else if (name === 'densify' && op.expected === 'exception') {
          assert.throws(() => g.densify(a, Number(op.arg2)), g.GeometryError)
          passed++
          continue
        } else if (name === 'densify') actual = g.densify(a, Number(op.arg2))
        else if (name.startsWith('simplify')) actual = g.simplify(a, Number(op.arg2), name === 'simplifytp')
        else if (name in unary) actual = g[unary[name]](a)
        else if (name === 'relate') actual = g.relatePattern(a, b, op.arg3)
        else if (name === 'distance') actual = g.distance(a, b)
        else if (name === 'overlayareatest') actual = areaDelta(a, b) < 1e-6
        else if (name === 'unionarea') actual = g.area(g.unaryUnion(a))
        else if (name === 'unionlength') actual = g.length(g.unaryUnion(a))
        else if (name === 'iswithindistance') actual = g.distanceWithin(a, b, Number(op.arg3))
        else if (name.startsWith('buffer')) {
          bufferWidth = Number(op.arg2)
          actual = g.buffer(a, bufferWidth, {
            quadrantSegments: Number(op.arg3 ?? 8),
            joinStyle: name === 'buffer' ? 'round' : 'mitre',
          })
        } else {
          const scale = name.endsWith('sr') ? Number((b ? op.arg3 : op.arg2) ?? 1) : fixture.scale
          const options = { gridSize: scale ? 1 / scale : 0 }
          actual = base === 'union' && !b ? g.unaryUnion(a, options) : g[overlay[base]](a, b, options)
        }
      }
      if (typeof actual === 'boolean') assert.equal(String(actual), op.expected.toLowerCase())
      else if (typeof actual === 'number') {
        const expected = op.expected === 'inf' ? Infinity : Number(op.expected)
        if (name === 'minclearance') actual = Math.min(actual, Number.MAX_VALUE)
        assert.ok(
          actual === expected || Math.abs(actual - expected) < Math.abs(expected) * 1e-3,
          actual + ' vs ' + expected,
        )
      } else checkGeometry(actual, parse(op.expected), bufferWidth, base)
      passed++
    } catch (error) {
      errors.push(fixture.file + ' ' + op.name + ' ' + error.message)
    }
  }
}
console.log(g.geosVersion, passed, 'upstream checks passed,', errors.length, 'failed')
console.log('Outside this suite', Object.fromEntries(skipped))
if (errors.length) {
  console.error(errors.slice(0, 40).join('\n'))
  process.exitCode = 1
}
assert.ok(passed > 8000, 'Expected the full general and validate fixture sets')
