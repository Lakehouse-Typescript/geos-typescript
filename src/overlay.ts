import { checkOptions, inspect, nonNegative, option } from './model.js'
import type { Geometry, GeometryInput, Point } from './model.js'
import { ctx, fail, geos, run } from './runtime.js'

export interface OverlayOptions {
  /** Positive values request GEOS snap rounding during noding. Zero uses floating precision. */
  gridSize?: number
}

function precision(options: OverlayOptions): number {
  checkOptions(options)
  const { gridSize = 0 } = options
  return nonNegative(gridSize, 'gridSize')
}

const overlays = {
  intersection: [geos.GEOSIntersection_r, geos.GEOSIntersectionPrec_r],
  union: [geos.GEOSUnion_r, geos.GEOSUnionPrec_r],
  difference: [geos.GEOSDifference_r, geos.GEOSDifferencePrec_r],
  symmetricDifference: [geos.GEOSSymDifference_r, geos.GEOSSymDifferencePrec_r],
} as const

function overlay(name: keyof typeof overlays) {
  const [floating, fixed] = overlays[name]
  return (a: GeometryInput, b: GeometryInput, options: OverlayOptions = {}): Geometry => {
    const grid = precision(options)
    return run(name, (scope) => {
      const left = scope.input(a),
        right = scope.input(b)
      return scope.result(grid ? fixed(ctx, left, right, grid) : floating(ctx, left, right))
    })
  }
}

/** Shared edges and isolated contacts can yield lines, points, or a collection. */
export const intersection = overlay('intersection')
export const union = overlay('union')
export const difference = overlay('difference')
export const symmetricDifference = overlay('symmetricDifference')

/** Dissolve a multi-geometry, collection, or batch in a single GEOS operation. */
export function unaryUnion(
  input: GeometryInput | readonly GeometryInput[],
  options: OverlayOptions = {},
): Geometry {
  const grid = precision(options)
  const value: GeometryInput = Array.isArray(input)
    ? { type: 'GeometryCollection', geometries: input.map((g) => inspect(g).geometry) }
    : (input as GeometryInput)
  return run('unaryUnion', (scope) => {
    const checked = inspect(value)
    const source = checked.geometry
    // GEOS can return an untyped empty collection when there are no parts to dissolve.
    if (source.type !== 'GeometryCollection' && !source.coordinates.length)
      return {
        type: source.type,
        coordinates: [],
        ...(checked.srid === undefined ? {} : { srid: checked.srid }),
      }
    const geom = scope.checked(checked)
    return scope.result(grid ? geos.GEOSUnaryUnionPrec_r(ctx, geom, grid) : geos.GEOSUnaryUnion_r(ctx, geom))
  })
}

export function setPrecision(
  input: GeometryInput,
  gridSize: number,
  mode: 'valid' | 'pointwise' | 'keepCollapsed' = 'valid',
): Geometry {
  nonNegative(gridSize, 'gridSize')
  const flags = ['valid', 'pointwise', 'keepCollapsed'].indexOf(mode)
  option(flags >= 0, 'Expected valid, pointwise or keepCollapsed precision mode')
  return run('setPrecision', (scope) =>
    scope.result(geos.GEOSGeom_setPrecision_r(ctx, scope.input(input), gridSize, flags)),
  )
}

/** Canonicalize component order and ring starts on a private copy. */
export function normalize(input: GeometryInput): Geometry {
  return run('normalize', (scope) => {
    const geom = scope.input(input)
    if (geos.GEOSNormalize_r(ctx, geom) !== 0) fail('normalize')
    return scope.read(geom, true)
  })
}

function construct(name: string, call: (context: number, geometry: number) => number) {
  return (input: GeometryInput): Geometry => run(name, (scope) => scope.result(call(ctx, scope.input(input))))
}

export const boundary = construct('boundary', geos.GEOSBoundary_r)
export const convexHull = construct('convexHull', geos.GEOSConvexHull_r)
export const envelope = construct('envelope', geos.GEOSEnvelope_r)
export const centroid = construct('centroid', geos.GEOSGetCentroid_r) as (input: GeometryInput) => Point
export const pointOnSurface = construct('pointOnSurface', geos.GEOSPointOnSurface_r) as (
  input: GeometryInput,
) => Point

export const minimumClearanceLine = construct('minimumClearanceLine', geos.GEOSMinimumClearanceLine_r)

export function simplify(input: GeometryInput, tolerance: number, preserveTopology = true): Geometry {
  nonNegative(tolerance, 'tolerance')
  option(typeof preserveTopology === 'boolean', 'Expected a boolean preserveTopology option')
  const simplifyGeometry = preserveTopology ? geos.GEOSTopologyPreserveSimplify_r : geos.GEOSSimplify_r
  return run('simplify', (scope) => scope.result(simplifyGeometry(ctx, scope.input(input), tolerance)))
}

export function densify(input: GeometryInput, maxSegmentLength: number): Geometry {
  option(
    Number.isFinite(maxSegmentLength) && maxSegmentLength > 0,
    'Expected a finite, positive maximum segment length',
  )
  return run('densify', (scope) =>
    scope.result(geos.GEOSDensify_r(ctx, scope.input(input), maxSegmentLength)),
  )
}
