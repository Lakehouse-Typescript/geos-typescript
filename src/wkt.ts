import { checkOptions, GeometryError, canonicalRings, inspect, maxDepth, option } from './model.js'
import type { Checked, Geometry, GeometryInput, Layout, LineString, Polygon, Position } from './model.js'

const names = [
  'Point',
  'LineString',
  'Polygon',
  'MultiPoint',
  'MultiLineString',
  'MultiPolygon',
  'GeometryCollection',
] as const

/** Read one WKT or EWKT value. Preserve declared dimensions even for empty collections. */
export function fromWKT(text: string): Geometry {
  if (typeof text !== 'string') throw new GeometryError('INVALID_WKT', 'Expected WKT text')
  const prefix = /^\s*SRID\s*=\s*(\d+)\s*;\s*/i.exec(text)
  let cursor = prefix?.[0].length ?? 0
  const word = /[a-z]+/iy
  const numeric = /[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/iy

  function fail(message: string): never {
    throw new GeometryError('INVALID_WKT', message + ' at character ' + cursor)
  }
  function space() {
    while (cursor < text.length && /\s/.test(text[cursor]!)) cursor++
  }
  function accept(token: string) {
    space()
    if (text.slice(cursor, cursor + token.length).toUpperCase() !== token) return false
    cursor += token.length
    return true
  }
  function expect(token: string) {
    if (!accept(token)) fail('Expected ' + token)
  }
  function list<T>(item: () => T): T[] {
    expect('(')
    const values = [item()]
    while (accept(',')) values.push(item())
    expect(')')
    return values
  }
  function position(): number[] {
    space()
    const numbers: number[] = []
    while (numbers.length < 4) {
      numeric.lastIndex = cursor
      const token = numeric.exec(text)
      if (!token) break
      cursor = numeric.lastIndex
      const n = Number(token[0])
      if (!Number.isFinite(n)) fail('Expected a finite ordinate')
      numbers.push(n)
      const before = cursor
      space()
      if (before === cursor) break
    }
    if (numbers.length < 2) fail('Expected a coordinate pair')
    return numbers
  }
  function singlePoint() {
    expect('(')
    const value = position()
    expect(')')
    return value
  }
  function read(depth: number, inherited?: Layout): Geometry {
    if (depth > maxDepth) fail('Collection nesting exceeds ' + maxDepth)
    space()
    word.lastIndex = cursor
    const tag = word.exec(text)?.[0].toUpperCase()
    if (!tag) fail('Expected a geometry type')
    cursor = word.lastIndex
    const type = names.find((name) => tag.startsWith(name.toUpperCase()))
    if (!type) fail('Unknown geometry type')
    const mode = tag.slice(type.length) || (accept('ZM') ? 'ZM' : accept('Z') ? 'Z' : accept('M') ? 'M' : '')
    if (mode && !['Z', 'M', 'ZM'].includes(mode)) fail('Unknown coordinate dimension')
    const layout = mode ? (('XY' + mode) as Layout) : inherited
    if (inherited && layout !== inherited) fail('Conflicting collection dimensions')
    const empty = accept('EMPTY')
    const line = () => list(position)
    const polygon = () => canonicalRings(list(() => (accept('EMPTY') ? [] : line())))
    let geometry: Geometry
    switch (type) {
      case 'Point':
        geometry = { type, coordinates: empty ? [] : singlePoint() }
        break
      case 'LineString':
        geometry = { type, coordinates: empty ? [] : line() }
        break
      case 'Polygon':
        geometry = { type, coordinates: empty ? [] : polygon() }
        break
      case 'MultiPoint':
        geometry = {
          type,
          coordinates: empty
            ? []
            : list(() => {
                if (accept('EMPTY')) return []
                return text[cursor] === '(' ? singlePoint() : position()
              }),
        }
        break
      case 'MultiLineString':
        geometry = { type, coordinates: empty ? [] : list(() => (accept('EMPTY') ? [] : line())) }
        break
      case 'MultiPolygon':
        geometry = { type, coordinates: empty ? [] : list(() => (accept('EMPTY') ? [] : polygon())) }
        break
      case 'GeometryCollection':
        geometry = { type, geometries: empty ? [] : list(() => read(depth + 1, layout)) }
        break
    }
    // Only ambiguous layouts need an extra member on ordinary GeoJSON values.
    if (layout && (geometry.type !== 'GeometryCollection' || !geometry.geometries.length)) {
      const declared = { ...geometry, layout }
      if (layout === 'XYM' || !inspect(declared).bounds) return declared
    }
    return geometry
  }
  try {
    const value = read(0)
    space()
    if (cursor !== text.length) fail('Unexpected trailing input')
    const result = prefix ? { ...value, srid: Number(prefix[1]) } : value
    inspect(result)
    return result
  } catch (error) {
    if (error instanceof GeometryError && error.code !== 'INVALID_WKT')
      throw new GeometryError('INVALID_WKT', error.message, error.path, error.location)
    throw error
  }
}

export interface WKTOptions {
  /** Prefix a known SRID using EWKT syntax. */
  includeSRID?: boolean
  /** Maximum decimal places. Full round-trip precision is the default. */
  precision?: number
}

const suffix: Record<Layout, string> = { XY: '', XYZ: ' Z', XYM: ' M', XYZM: ' ZM' }

export function toWKT(input: GeometryInput, options: WKTOptions = {}): string {
  const value = inspect(input)
  checkOptions(options)
  const { precision, includeSRID = false } = options
  option(typeof includeSRID === 'boolean', 'Expected a boolean includeSRID option')
  option(
    precision === undefined || (Number.isInteger(precision) && precision >= 0 && precision <= 100),
    'Precision must be an integer from 0 to 100',
  )
  const number = (n: number) => String(precision === undefined ? n : Number(n.toFixed(precision)))
  const position = (p: Position) => p.map(number).join(' ')
  const list = (parts: string[]) => (parts.length ? '(' + parts.join(', ') + ')' : 'EMPTY')
  const point = (p: Position) => (p.length ? '(' + position(p) + ')' : 'EMPTY')
  const line = (l: LineString['coordinates']) => list(l.map(position))
  const polygon = (rings: Polygon['coordinates']) => list(rings.map(line))

  function homogeneous(child: Checked, layout: Layout): boolean {
    return child.layout === layout && child.children.every((member) => homogeneous(member, layout))
  }
  function write({ geometry: g, layout, children }: Checked): string {
    const mixed = children.some((child) => !homogeneous(child, layout))
    const prefix = g.type.toUpperCase() + (mixed ? '' : suffix[layout]) + ' '
    switch (g.type) {
      case 'Point':
        return prefix + point(g.coordinates)
      case 'LineString':
        return prefix + line(g.coordinates)
      case 'Polygon':
        return prefix + polygon(g.coordinates)
      case 'MultiPoint':
        return prefix + list(g.coordinates.map(point))
      case 'MultiLineString':
        return prefix + list(g.coordinates.map(line))
      case 'MultiPolygon':
        return prefix + list(g.coordinates.map(polygon))
      case 'GeometryCollection':
        return prefix + list(children.map(write))
    }
  }
  return (includeSRID && value.srid !== undefined ? 'SRID=' + value.srid + ';' : '') + write(value)
}
