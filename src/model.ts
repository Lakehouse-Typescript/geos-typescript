/** XY, XYZ, XYM or XYZM ordinates. An empty array represents POINT EMPTY. */
export type Position = readonly number[]
export type XY = readonly [number, number]
export type BBox = readonly [minX: number, minY: number, maxX: number, maxY: number]
export type Layout = 'XY' | 'XYZ' | 'XYM' | 'XYZM'
export type Line = readonly Position[]
export type Rings = readonly Line[]

interface Metadata {
  readonly srid?: number
  /** Three ordinates default to XYZ. Use XYM for a measure. */
  readonly layout?: Layout
  /** GeoArrow and GeoParquet use this name for the coordinate layout. */
  readonly dimensions?: Layout
}

interface Coordinates<K extends string, C> extends Metadata {
  readonly type: K
  readonly coordinates: C
}

export type Point = Coordinates<'Point', Position>
export type LineString = Coordinates<'LineString', Line>
export type Polygon = Coordinates<'Polygon', Rings>
export type MultiPoint = Coordinates<'MultiPoint', Line>
export type MultiLineString = Coordinates<'MultiLineString', Rings>
export type MultiPolygon = Coordinates<'MultiPolygon', readonly Rings[]>
export interface GeometryCollection extends Metadata {
  readonly type: 'GeometryCollection'
  readonly geometries: readonly Geometry[]
}

export type Geometry =
  Point | LineString | Polygon | MultiPoint | MultiLineString | MultiPolygon | GeometryCollection
export type GeometryInput =
  | Geometry
  | {
      readonly type: 'Feature'
      readonly geometry: Geometry
      readonly properties?: unknown
      readonly id?: string | number
    }

export type ErrorCode =
  | 'INVALID_GEOMETRY'
  | 'INVALID_OPTION'
  | 'INVALID_WKB'
  | 'INVALID_WKT'
  | 'SRID_MISMATCH'
  | 'GEOS_ERROR'
  | 'DISPOSED'

export class GeometryError extends Error {
  override name = 'GeometryError'
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly path?: string,
    readonly location?: XY,
  ) {
    super(message)
  }
}

export function option(ok: unknown, message: string): asserts ok {
  if (!ok) throw new GeometryError('INVALID_OPTION', message)
}

export function checkOptions(value: unknown): void {
  option(typeof value === 'object' && value !== null && !Array.isArray(value), 'Expected an options object')
}

export function nonNegative(value: number, name: string): number {
  option(Number.isFinite(value) && value >= 0, name + ' must be a finite, non-negative number')
  return value
}

export function checkBox(bounds: BBox): void {
  option(
    Array.isArray(bounds) &&
      bounds.length === 4 &&
      bounds.every(Number.isFinite) &&
      bounds[0] <= bounds[2] &&
      bounds[1] <= bounds[3],
    'Expected ordered, finite [minX, minY, maxX, maxY] bounds',
  )
}

export function mergeSrid(a: number | undefined, b: number | undefined): number | undefined {
  if (a && b && a !== b) throw new GeometryError('SRID_MISMATCH', 'Conflicting SRIDs ' + a + ' and ' + b)
  return a || b || (a ?? b)
}

export const layouts: readonly Layout[] = ['XY', 'XYZ', 'XYM', 'XYZM']
export const maxDepth = 64
export interface Checked {
  geometry: Geometry
  bounds: BBox | null
  layout: Layout
  srid: number | undefined
  children: Checked[]
}

function invalid(message: string, path: string, location?: XY): never {
  throw new GeometryError('INVALID_GEOMETRY', message, path, location)
}

function array(value: unknown, path: string): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) invalid('Expected an array', path)
}

// GeoArrow dimensions apply to the whole value. GEOS also permits mixed-layout collections.
function declaredAxes(g: Geometry, path: string, inherited?: Layout): Layout | undefined {
  if (!g || typeof g !== 'object') {
    invalid('Expected a geometry', path)
  }
  const { layout, dimensions, srid } = g
  if (layout !== undefined && !layouts.includes(layout)) {
    invalid('Unknown coordinate layout', path + '.layout')
  }
  if (dimensions !== undefined && !layouts.includes(dimensions)) {
    invalid('Unknown coordinate dimensions', path + '.dimensions')
  }
  const axes = dimensions ?? inherited
  if (inherited && inherited !== axes) {
    invalid('Conflicting collection dimensions', path + '.dimensions')
  }
  if (axes && layout && layout !== axes) {
    invalid('Conflicting coordinate layouts', path + '.layout')
  }
  if (srid !== undefined && (!Number.isSafeInteger(srid) || srid < 0 || srid > 0x7fffffff)) {
    invalid('Expected an SRID from 0 to 2147483647', path + '.srid')
  }
  return axes
}

/** Walk the coordinates once for shape checks, layout inference and the true envelope. */
function inspectGeometry(g: Geometry, path: string, depth: number, inherited?: Layout): Checked {
  if (depth > maxDepth) {
    invalid('Collection nesting exceeds ' + maxDepth, path)
  }
  const axes = declaredAxes(g, path, inherited)
  let layout = g.layout ?? axes
  let srid = g.srid

  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity
  const children: Checked[] = []

  function position(p: Position, where: string, allowEmpty = false) {
    array(p, where)
    if (allowEmpty && !p.length) return
    if (p.length < 2 || p.length > 4) invalid('Expected two to four ordinates', where)
    layout ??= p.length === 2 ? 'XY' : p.length === 3 ? 'XYZ' : 'XYZM'
    if (p.length !== layout.length) invalid('Expected ' + layout + ' coordinates', where)
    for (let i = 0; i < p.length; i++)
      if (!Number.isFinite(p[i])) invalid('Invalid Coordinate', where + '[' + i + ']')
    const x = p[0]!,
      y = p[1]!
    minX = Math.min(minX, x)
    minY = Math.min(minY, y)
    maxX = Math.max(maxX, x)
    maxY = Math.max(maxY, y)
  }

  function line(points: Line, where: string, ring = false) {
    array(points, where)
    if (!ring && points.length === 0) return
    for (let i = 0; i < points.length; i++) position(points[i]!, where + '[' + i + ']')
    const start = points[0],
      end = points.at(-1)
    const location: XY | undefined = start && [start[0]!, start[1]!]
    if (!start || !end || points.length < (ring ? 3 : 2))
      invalid('Too few points in geometry component', where, location)
    if (ring && (start[0] !== end[0] || start[1] !== end[1])) invalid('Ring is not closed', where, location)
  }

  function rings(parts: Rings, where: string) {
    array(parts, where)
    for (let i = 0; i < parts.length; i++) line(parts[i]!, where + '[' + i + ']', true)
  }

  const c = path + '.coordinates'
  switch (g.type) {
    case 'Point':
      position(g.coordinates, c, true)
      break
    case 'LineString':
      line(g.coordinates, c)
      break
    case 'Polygon':
      rings(g.coordinates, c)
      break
    case 'MultiPoint':
    case 'MultiLineString':
    case 'MultiPolygon':
      array(g.coordinates, c)
      for (let i = 0; i < g.coordinates.length; i++) {
        const where = c + '[' + i + ']'
        if (g.type === 'MultiPoint') position(g.coordinates[i]!, where, true)
        else if (g.type === 'MultiLineString') line(g.coordinates[i]!, where)
        else rings(g.coordinates[i]!, where)
      }
      break
    case 'GeometryCollection': {
      array(g.geometries, path + '.geometries')
      let dimensions = 0
      for (let i = 0; i < g.geometries.length; i++) {
        const member = inspectGeometry(g.geometries[i]!, path + '.geometries[' + i + ']', depth + 1, axes)
        srid = mergeSrid(srid, member.srid)
        children.push(member)
        dimensions |= layouts.indexOf(member.layout)
        if (member.bounds) {
          const [x0, y0, x1, y1] = member.bounds
          minX = Math.min(minX, x0)
          minY = Math.min(minY, y0)
          maxX = Math.max(maxX, x1)
          maxY = Math.max(maxY, y1)
        }
      }
      if (children.length && layout && layout !== layouts[dimensions])
        invalid('Collection layout must match its members', path + '.layout')
      layout ??= layouts[dimensions]!
      break
    }
    default:
      invalid('Unknown geometry type', path + '.type')
  }
  return {
    geometry: g,
    bounds: minX === Infinity ? null : [minX, minY, maxX, maxY],
    layout: layout ?? 'XY',
    srid,
    children,
  }
}

// Empty WKT/WKB rings contribute no boundary. A nonempty hole still needs a shell.
export function canonicalRings(rings: Rings): Rings {
  if (rings[0]?.length === 0 && rings.some((ring) => ring.length))
    throw new GeometryError('INVALID_GEOMETRY', 'An empty shell cannot contain a nonempty hole')
  return rings.filter((ring) => ring.length)
}

export function inspect(input: unknown): Checked {
  const value = input as GeometryInput
  return value?.type === 'Feature'
    ? inspectGeometry(value.geometry, '$.geometry', 0)
    : inspectGeometry(value, '$', 0)
}

/** Structural checks permit topologically invalid input so that makeValid can repair it. */
export function assertGeometry(value: unknown): asserts value is Geometry {
  if ((value as GeometryInput)?.type === 'Feature') invalid('Expected a geometry', '$')
  inspect(value)
}

export function bounds(input: GeometryInput): BBox | null {
  return inspect(input).bounds
}

export function isEmpty(input: GeometryInput): boolean {
  return bounds(input) === null
}

function checked<T extends Geometry>(g: T): T {
  assertGeometry(g)
  return g
}

export function point(coordinates: Position): Point
export function point(x: number, y: number): Point
export function point(x: number | Position, y?: number): Point {
  return checked({ type: 'Point', coordinates: typeof x === 'number' ? [x, y!] : x })
}
export function lineString(coordinates: Line): LineString {
  return checked({ type: 'LineString', coordinates })
}
export function polygon(coordinates: Rings): Polygon {
  return checked({ type: 'Polygon', coordinates })
}
export function multiPoint(coordinates: Line): MultiPoint {
  return checked({ type: 'MultiPoint', coordinates })
}
export function multiLineString(coordinates: Rings): MultiLineString {
  return checked({ type: 'MultiLineString', coordinates })
}
export function multiPolygon(coordinates: readonly Rings[]): MultiPolygon {
  return checked({ type: 'MultiPolygon', coordinates })
}
export function geometryCollection(geometries: readonly Geometry[]): GeometryCollection {
  return checked({ type: 'GeometryCollection', geometries })
}

export function box(minX: number, minY: number, maxX: number, maxY: number): Polygon {
  checkBox([minX, minY, maxX, maxY])
  option(minX < maxX && minY < maxY, 'A polygon box needs positive width and height')
  return polygon([
    [
      [minX, minY],
      [maxX, minY],
      [maxX, maxY],
      [minX, maxY],
      [minX, minY],
    ],
  ])
}

export function isGeometryError<Value extends GeometryError['code']>(
  error: unknown, code: Value, ...others: Value[]
): error is GeometryError & { readonly code: Value }
export function isGeometryError(error: unknown, ...codes: GeometryError['code'][]): error is GeometryError
export function isGeometryError(error: unknown, ...codes: GeometryError['code'][]): error is GeometryError {
  return error instanceof GeometryError &&
    (codes.length === 0 || codes.includes(error.code))
}
