import {
  checkOptions,
  GeometryError,
  canonicalRings,
  inspect,
  layouts,
  maxDepth,
  mergeSrid,
  option,
} from './model.js'
import type {
  Checked,
  Geometry,
  GeometryInput,
  Layout,
  LineString,
  Point,
  Polygon,
  Position,
} from './model.js'

const types = [
  'Point',
  'LineString',
  'Polygon',
  'MultiPoint',
  'MultiLineString',
  'MultiPolygon',
  'GeometryCollection',
] as const
const zFlag = 0x80000000,
  mFlag = 0x40000000,
  sridFlag = 0x20000000

export interface WKBOptions {
  byteOrder?: 'little' | 'big'
  /** Extended WKB includes a known SRID. ISO WKB encodes dimensions as type offsets. */
  flavor?: 'extended' | 'iso'
}

function sizeOf({ geometry: g, layout, children }: Checked): number {
  const width = 8 * layout.length
  const ringSize = (sum: number, ring: LineString['coordinates']) => sum + 4 + width * ring.length
  switch (g.type) {
    case 'Point':
      return 5 + width
    case 'LineString':
      return 9 + width * g.coordinates.length
    case 'Polygon':
      return g.coordinates.reduce(ringSize, 9)
    case 'MultiPoint':
      return 9 + (5 + width) * g.coordinates.length
    case 'MultiLineString':
      return g.coordinates.reduce((sum, line) => sum + 9 + width * line.length, 9)
    case 'MultiPolygon':
      return g.coordinates.reduce((sum, rings) => rings.reduce(ringSize, sum + 9), 9)
    case 'GeometryCollection':
      return children.reduce((sum, member) => sum + sizeOf(member), 9)
  }
}

export function encode(value: Checked, options: WKBOptions = {}): Uint8Array {
  checkOptions(options)
  const { byteOrder = 'little', flavor = 'extended' } = options
  option(byteOrder === 'little' || byteOrder === 'big', 'Expected little or big byte order')
  option(flavor === 'extended' || flavor === 'iso', 'Expected extended or iso WKB')
  const little = byteOrder === 'little'
  const srid = flavor === 'extended' ? value.srid : undefined
  const bytes = new Uint8Array(sizeOf(value) + (srid === undefined ? 0 : 4))
  const data = new DataView(bytes.buffer)
  let offset = 0
  function uint(n: number) {
    data.setUint32(offset, n, little)
    offset += 4
  }
  function header(id: number, layout: Layout, reference?: number) {
    bytes[offset++] = Number(little)
    const dimensions = layouts.indexOf(layout)
    if (flavor === 'iso') uint(id + dimensions * 1000)
    else
      uint(
        id |
          (dimensions & 1 ? zFlag : 0) |
          (dimensions & 2 ? mFlag : 0) |
          (reference === undefined ? 0 : sridFlag),
      )
    if (reference !== undefined) uint(reference)
  }
  function position(p: Position, layout: Layout) {
    for (let i = 0; i < layout.length; i++) {
      data.setFloat64(offset, p[i] ?? NaN, little)
      offset += 8
    }
  }
  function line(points: LineString['coordinates'], layout: Layout) {
    uint(points.length)
    for (const p of points) position(p, layout)
  }
  function rings(parts: Polygon['coordinates'], layout: Layout) {
    uint(parts.length)
    for (const ring of parts) line(ring, layout)
  }
  function write({ geometry: g, layout, children }: Checked, reference?: number) {
    header(types.indexOf(g.type) + 1, layout, reference)
    if (g.type === 'GeometryCollection') {
      uint(children.length)
      for (const child of children) write(child)
      return
    }
    switch (g.type) {
      case 'Point':
        position(g.coordinates, layout)
        break
      case 'LineString':
        line(g.coordinates, layout)
        break
      case 'Polygon':
        rings(g.coordinates, layout)
        break
      case 'MultiPoint':
        uint(g.coordinates.length)
        for (const p of g.coordinates) {
          header(1, layout)
          position(p, layout)
        }
        break
      case 'MultiLineString':
        uint(g.coordinates.length)
        for (const l of g.coordinates) {
          header(2, layout)
          line(l, layout)
        }
        break
      case 'MultiPolygon':
        uint(g.coordinates.length)
        for (const r of g.coordinates) {
          header(3, layout)
          rings(r, layout)
        }
        break
    }
  }
  write(value, srid)
  return bytes
}

export function toWKB(input: GeometryInput, options?: WKBOptions): Uint8Array {
  return encode(inspect(input), options)
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function hexBytes(text: string): Uint8Array {
  if (!text || text.length % 2 || /[^a-f0-9]/i.test(text))
    throw new GeometryError('INVALID_WKB', 'Expected pairs of hexadecimal digits')
  const bytes = new Uint8Array(text.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16)
  return bytes
}

/** Read exactly one geometry, with member counts bounded by the bytes remaining. */
export function fromWKB(input: Uint8Array | ArrayBuffer | string): Geometry {
  const bytes =
    typeof input === 'string' ? hexBytes(input) : input instanceof ArrayBuffer ? new Uint8Array(input) : input
  if (!(bytes instanceof Uint8Array))
    throw new GeometryError('INVALID_WKB', 'Expected bytes or hexadecimal WKB')
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 0
  function fail(message: string): never {
    throw new GeometryError('INVALID_WKB', message + ' at byte ' + offset)
  }
  function requireBytes(n: number) {
    if (n > data.byteLength - offset) fail('Truncated WKB')
  }
  type Member = { geometry: Geometry; layout: Layout; empty: boolean }
  function read(depth: number): Member {
    if (depth > maxDepth) fail('Collection nesting exceeds ' + maxDepth)
    requireBytes(5)
    const order = bytes[offset++]
    if (order !== 0 && order !== 1) fail('Invalid byte order')
    const uint = () => {
      requireBytes(4)
      const n = data.getUint32(offset, order === 1)
      offset += 4
      return n
    }
    const raw = uint()
    const code = raw & 0x1fffffff
    const dimensions = Math.trunc(code / 1000)
    const type = types[(code % 1000) - 1]
    if (!type || dimensions > 3 || (dimensions && raw & (zFlag | mFlag))) fail('Unsupported geometry type')
    const layout = layouts[dimensions || (raw & zFlag ? 1 : 0) | (raw & mFlag ? 2 : 0)]!
    let srid = raw & sridFlag ? uint() : undefined
    const width = 8 * layout.length
    let empty = true
    function position(point = false): number[] {
      requireBytes(width)
      const p: number[] = []
      for (let i = 0; i < layout.length; i++) {
        p.push(data.getFloat64(offset, order === 1))
        offset += 8
      }
      if (point && p.every(Number.isNaN)) return []
      if (!p.every(Number.isFinite)) fail('Invalid coordinate')
      empty = false
      return p
    }
    function line() {
      const n = uint()
      requireBytes(n * width)
      const points: Position[] = []
      for (let i = 0; i < n; i++) points.push(position())
      return points
    }
    let geometry: Geometry
    if (type === 'Point') geometry = { type, coordinates: position(true) }
    else if (type === 'LineString') geometry = { type, coordinates: line() }
    else if (type === 'Polygon') {
      const n = uint()
      requireBytes(n * 4)
      const coordinates: Position[][] = []
      for (let i = 0; i < n; i++) coordinates.push(line())
      geometry = { type, coordinates: canonicalRings(coordinates) }
    } else {
      const n = uint()
      requireBytes(n * 5)
      const members: Geometry[] = []
      for (let i = 0; i < n; i++) {
        const member = read(depth + 1)
        if (
          type !== 'GeometryCollection' &&
          (member.geometry.type !== type.slice(5) || member.layout !== layout)
        )
          fail('Unexpected member in ' + type)
        srid = mergeSrid(srid, member.geometry.srid)
        members.push(member.geometry)
        if (!member.empty) empty = false
      }
      switch (type) {
        case 'MultiPoint':
          geometry = { type, coordinates: (members as Point[]).map((p) => p.coordinates) }
          break
        case 'MultiLineString':
          geometry = { type, coordinates: (members as LineString[]).map((l) => l.coordinates) }
          break
        case 'MultiPolygon':
          geometry = { type, coordinates: (members as Polygon[]).map((p) => p.coordinates) }
          break
        case 'GeometryCollection':
          geometry = { type, geometries: members }
          break
      }
    }
    if (srid !== undefined) geometry = { ...geometry, srid }
    if (
      (geometry.type !== 'GeometryCollection' || !geometry.geometries.length) &&
      (layout === 'XYM' || (empty && layout !== 'XY'))
    )
      geometry = { ...geometry, layout }
    return { geometry, layout, empty }
  }
  try {
    const { geometry } = read(0)
    if (offset !== data.byteLength) fail('Trailing data')
    inspect(geometry)
    return geometry
  } catch (error) {
    if (error instanceof GeometryError && error.code !== 'INVALID_WKB')
      throw new GeometryError('INVALID_WKB', error.message, error.path, error.location)
    throw error
  }
}
