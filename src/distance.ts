import { inspect, mergeSrid, nonNegative, option } from './model.js'
import type { BBox, GeometryInput, XY } from './model.js'
import { ctx, geos, run } from './runtime.js'

export function area(input: GeometryInput): number {
  return run('area', (scope) => {
    const g = scope.input(input)
    return scope.measure((out) => geos.GEOSArea_r(ctx, g, out))
  })
}

/** Sum of line lengths and polygon boundaries, including interior rings. */
export function length(input: GeometryInput): number {
  return run('length', (scope) => {
    const g = scope.input(input)
    return scope.measure((out) => geos.GEOSLength_r(ctx, g, out))
  })
}

function pair(a: GeometryInput, b: GeometryInput) {
  const left = inspect(a),
    right = inspect(b)
  mergeSrid(left.srid, right.srid)
  return { left, right, empty: !left.bounds || !right.bounds }
}

// Use the same square root as GEOS to keep inclusive thresholds and tie ordering
// consistent. Scale extreme magnitudes when a sum of squares loses its range.
export function pointDistance(a: BBox, b: BBox): number {
  const dx = a[0] - b[0],
    dy = a[1] - b[1]
  const squared = dx * dx + dy * dy
  return squared >= 2 ** -1022 && Number.isFinite(squared) ? Math.sqrt(squared) : Math.hypot(dx, dy)
}

export function lowerBound(a: BBox, b: BBox): number {
  const dx = Math.max(0, a[0] - b[2], b[0] - a[2])
  const dy = Math.max(0, a[1] - b[3], b[1] - a[3])
  // GEOS can underflow when squaring tiny gaps. Let exact checks resolve those
  // candidates and round ordinary lower bounds down to preserve inclusive radii.
  const squared = dx * dx + dy * dy
  if (squared < 2 ** -1022) return 0
  return (Number.isFinite(squared) ? Math.sqrt(squared) : Math.hypot(dx, dy)) * (1 - 4 * Number.EPSILON)
}

export function pointPair(a: BBox, b: BBox): [XY, XY] {
  return [
    [a[0], a[1]],
    [b[0], b[1]],
  ]
}

function measureDistance(a: GeometryInput, b: GeometryInput, limit?: number): number {
  const { left, right, empty } = pair(a, b)
  if (empty) return Infinity
  if (left.geometry.type === 'Point' && right.geometry.type === 'Point')
    return pointDistance(left.bounds!, right.bounds!)
  if (limit !== undefined && lowerBound(left.bounds!, right.bounds!) > limit) return Infinity
  return run('distance', (scope) => {
    const l = scope.checked(left),
      r = scope.checked(right)
    return scope.measure((out) => geos.GEOSDistance_r(ctx, l, r, out))
  })
}

/** Minimum planar distance. An empty operand has no finite nearest point. */
export function distance(a: GeometryInput, b: GeometryInput): number {
  return measureDistance(a, b)
}

export function distanceWithin(a: GeometryInput, b: GeometryInput, limit: number): boolean {
  nonNegative(limit, 'limit')
  // The native threshold test can reject a radius returned by GEOSDistance
  // when its envelope check rounds up. Compare the measured distance itself.
  return measureDistance(a, b, limit) <= limit
}

/** The first coordinate lies on a and the second on b. */
export function nearestPoints(a: GeometryInput, b: GeometryInput): [XY, XY] | null {
  const { left, right, empty } = pair(a, b)
  if (empty) return null
  if (left.geometry.type === 'Point' && right.geometry.type === 'Point')
    return pointPair(left.bounds!, right.bounds!)
  return run('nearestPoints', (scope) =>
    scope.nearest(geos.GEOSNearestPoints_r(ctx, scope.checked(left), scope.checked(right))),
  )
}

/** Discrete Hausdorff distance, optionally sampling subdivisions of each segment. */
export function hausdorffDistance(a: GeometryInput, b: GeometryInput, densifyFraction?: number): number {
  option(
    densifyFraction === undefined ||
      (Number.isFinite(densifyFraction) && densifyFraction >= 1 / 65536 && densifyFraction <= 1),
    'Densification fraction must be between 1/65536 and 1',
  )
  const { left, right, empty } = pair(a, b)
  if (empty) return NaN
  return run('hausdorffDistance', (scope) => {
    const l = scope.checked(left),
      r = scope.checked(right)
    return scope.measure((out) =>
      densifyFraction === undefined
        ? geos.GEOSHausdorffDistance_r(ctx, l, r, out)
        : geos.GEOSHausdorffDistanceDensify_r(ctx, l, r, densifyFraction, out),
    )
  })
}

export function minimumClearance(input: GeometryInput): number {
  return run('minimumClearance', (scope) => {
    const g = scope.input(input)
    // GEOSMinimumClearance uses zero for success, unlike GEOSDistance.
    return scope.measure((out) => Number(geos.GEOSMinimumClearance_r(ctx, g, out) === 0))
  })
}
