import init from 'geos-wasm'
import { GeometryError, inspect, mergeSrid } from './model.js'
import type { Checked, Geometry, GeometryInput, XY } from './model.js'
import { encode, fromWKB } from './wkb.js'

/** @internal */
export const geos = await init()
export const geosVersion = geos.GEOSversion()
const memory = geos.Module
// A context per module/worker keeps our error handler separate from other GEOS users.
export const ctx = geos.GEOS_init_r()
let diagnostic = ''
const errorHandler = memory.addFunction((message: number) => {
  // Throwing through the callback would interrupt GEOS cleanup.
  diagnostic = memory.UTF8ToString(message)
}, 'vpp')
geos.GEOSContext_setErrorMessageHandler_r(ctx, errorHandler, 0)

export function fail(operation: string): never {
  throw new GeometryError('GEOS_ERROR', operation + ' failed' + (diagnostic ? ': ' + diagnostic : ''))
}

function writer(dimensions: number) {
  const pointer = geos.GEOSWKBWriter_create_r(ctx)
  if (!pointer) fail('WKB writer initialization')
  geos.GEOSWKBWriter_setOutputDimension_r(ctx, pointer, dimensions)
  return pointer
}
const planar = writer(2)
const full = writer(4)

type Destructor = (context: number, pointer: number) => void
const release = (_: number, pointer: number) => memory._free(pointer)

/** Own allocations in creation order. Borrowed GEOS pointers never enter this list. */
export class Scope {
  private readonly owned: [Destructor, number][] = []
  srid: number | undefined
  constructor(readonly operation: string) {}

  dispose() {
    while (this.owned.length) {
      const [destroy, pointer] = this.owned.pop()!
      destroy(ctx, pointer)
    }
  }

  own(pointer: number, destroy: Destructor): number {
    if (!pointer) fail(this.operation)
    this.owned.push([destroy, pointer])
    return pointer
  }

  alloc(size: number): number {
    return this.own(memory._malloc(size), release)
  }

  string(text: string): number {
    const pointer = this.alloc(text.length + 1)
    memory.stringToUTF8(text, pointer, text.length + 1)
    return pointer
  }

  text(pointer: number): string {
    this.own(pointer, geos.GEOSFree_r)
    return memory.UTF8ToString(pointer)
  }

  geometry(pointer: number): number {
    return this.own(pointer, geos.GEOSGeom_destroy_r)
  }

  input(value: GeometryInput): number {
    return this.checked(inspect(value))
  }

  checked(value: Checked): number {
    this.srid = mergeSrid(this.srid, value.srid)
    if (value.geometry.type === 'Point' && value.layout === 'XY' && value.bounds) {
      const [x, y] = value.bounds
      return this.geometry(geos.GEOSGeom_createPointFromXY_r(ctx, x, y))
    }
    return this.binary(encode(value))
  }

  binary(bytes: Uint8Array): number {
    const p = memory._malloc(bytes.length)
    if (!p) fail(this.operation)
    try {
      memory.HEAPU8.set(bytes, p)
      return this.geometry(geos.GEOSGeomFromWKB_buf_r(ctx, p, bytes.length))
    } finally {
      memory._free(p)
    }
  }

  /** Take ownership of a newly constructed planar result. */
  result(pointer: number): Geometry {
    return this.read(this.geometry(pointer))
  }

  read(pointer: number, preserveDimensions = false): Geometry {
    const length = this.alloc(geos.pointerSize)
    const bytes = this.own(
      geos.GEOSWKBWriter_write_r(ctx, preserveDimensions ? full : planar, pointer, length),
      geos.GEOSFree_r,
    )
    // Memory growth can replace the Wasm heap. Obtain the view after the last allocation.
    const value = fromWKB(memory.HEAPU8.subarray(bytes, bytes + geos.readPointer(length)))
    return this.srid === undefined ? value : { ...value, srid: this.srid }
  }

  check(status: number): void {
    if (status !== 1) fail(this.operation)
  }

  predicate(status: number): boolean {
    if (status !== 0 && status !== 1) fail(this.operation)
    return status === 1
  }

  measure(calculate: (out: number) => number): number {
    const out = this.alloc(8)
    this.check(calculate(out))
    return memory.getValue(out, 'double')
  }

  nearest(sequence: number): [XY, XY] {
    this.own(sequence, geos.GEOSCoordSeq_destroy_r)
    const values = this.alloc(32)
    this.check(geos.GEOSCoordSeq_copyToBuffer_r(ctx, sequence, values, 0, 0))
    const index = values / 8
    const heap = memory.HEAPF64
    return [
      [heap[index]!, heap[index + 1]!],
      [heap[index + 2]!, heap[index + 3]!],
    ]
  }
}

export function run<T>(operation: string, body: (scope: Scope) => T): T {
  diagnostic = ''
  const scope = new Scope(operation)
  try {
    return body(scope)
  } finally {
    scope.dispose()
  }
}
