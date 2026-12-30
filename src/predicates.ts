/// <reference lib="esnext.disposable" preserve="true" />
import { GeometryError, inspect, mergeSrid, nonNegative, option } from './model.js'
import { lowerBound, pointDistance, pointPair } from './distance.js'
import type { BBox, Checked, GeometryInput, XY } from './model.js'
import { ctx, geos, run, Scope } from './runtime.js'

const tests = {
  intersects: [geos.GEOSIntersects_r, geos.GEOSPreparedIntersects_r],
  disjoint: [geos.GEOSDisjoint_r, geos.GEOSPreparedDisjoint_r],
  contains: [geos.GEOSContains_r, geos.GEOSPreparedContains_r],
  covers: [geos.GEOSCovers_r, geos.GEOSPreparedCovers_r],
  within: [geos.GEOSWithin_r, geos.GEOSPreparedWithin_r],
  coveredBy: [geos.GEOSCoveredBy_r, geos.GEOSPreparedCoveredBy_r],
  crosses: [geos.GEOSCrosses_r, geos.GEOSPreparedCrosses_r],
  overlaps: [geos.GEOSOverlaps_r, geos.GEOSPreparedOverlaps_r],
  touches: [geos.GEOSTouches_r, geos.GEOSPreparedTouches_r],
  equals: [geos.GEOSEquals_r, null],
} as const

export type Predicate =
  | 'intersects'
  | 'disjoint'
  | 'contains'
  | 'covers'
  | 'within'
  | 'coveredBy'
  | 'crosses'
  | 'overlaps'
  | 'touches'
  | 'equals'

export function checkPredicate(name: Predicate) {
  option(Object.hasOwn(tests, name), 'Unknown spatial predicate')
}

function predicate(name: Predicate) {
  const [test] = tests[name]
  return (left: GeometryInput, right: GeometryInput): boolean =>
    run(name, (scope) => scope.predicate(test(ctx, scope.input(left), scope.input(right))))
}

export const intersects = predicate('intersects')
export const disjoint = predicate('disjoint')
export const contains = predicate('contains')
export const covers = predicate('covers')
export const within = predicate('within')
export const coveredBy = predicate('coveredBy')
export const crosses = predicate('crosses')
export const overlaps = predicate('overlaps')
export const touches = predicate('touches')
export const equals = predicate('equals')

export function relate(a: GeometryInput, b: GeometryInput): string {
  return run('relate', (scope) => scope.text(geos.GEOSRelate_r(ctx, scope.input(a), scope.input(b))))
}

export function relatePattern(a: GeometryInput, b: GeometryInput, pattern: string): boolean {
  option(
    typeof pattern === 'string' && /^[TF*012]{9}$/.test(pattern),
    'Expected a nine-character DE-9IM pattern',
  )
  return run('relatePattern', (scope) =>
    scope.predicate(geos.GEOSRelatePattern_r(ctx, scope.input(a), scope.input(b), scope.string(pattern))),
  )
}

/** Borrowed by an index query or a long-lived prepared geometry. */
export class Target {
  readonly geometry: number
  readonly prepared: number
  readonly bounds: BBox | null
  readonly point: BBox | null
  readonly #punctual: boolean

  constructor(scope: Scope, left: Checked) {
    this.geometry = scope.checked(left)
    this.prepared = scope.own(geos.GEOSPrepare_r(ctx, this.geometry), geos.GEOSPreparedGeom_destroy_r)
    this.bounds = left.bounds
    this.point = left.geometry.type === 'Point' ? left.bounds : null
    this.#punctual = left.geometry.type === 'Point' || left.geometry.type === 'MultiPoint'
  }

  matches(scope: Scope, other: number, name: Predicate): boolean {
    const [simple, prepared] = tests[name]
    return scope.predicate(prepared ? prepared(ctx, this.prepared, other) : simple(ctx, this.geometry, other))
  }

  /** For a single nonempty point, coverage includes the boundary just like intersection. */
  matchPoint(scope: Scope, point: BBox, name: Predicate): boolean | undefined {
    if (name === 'contains') {
      return scope.predicate(geos.GEOSPreparedContainsXY_r(ctx, this.prepared, point[0], point[1]))
    }
    if (name === 'covers' || name === 'intersects' || name === 'disjoint') {
      const hit = scope.predicate(geos.GEOSPreparedIntersectsXY_r(ctx, this.prepared, point[0], point[1]))
      return name === 'disjoint' ? !hit : hit
    }
    return undefined
  }

  distance(scope: Scope, other: number): number {
    // GEOS prepared points use a different segment calculation. Keep exact
    // cutoff comparisons consistent with distance(point, lineOrPolygon).
    if (this.#punctual) return scope.measure((out) => geos.GEOSDistance_r(ctx, this.geometry, other, out))
    return scope.measure((out) => geos.GEOSPreparedDistance_r(ctx, this.prepared, other, out))
  }
}

// Explicit release is deterministic. The registry covers abandoned snapshots.
const cleanup = new FinalizationRegistry<Scope>((scope) => scope.dispose())

export class PreparedGeometry {
  readonly #scope = new Scope('prepare')
  readonly #target: Target
  #disposed = false

  constructor(input: GeometryInput) {
    try {
      this.#target = new Target(this.#scope, inspect(input))
      cleanup.register(this, this.#scope, this)
    } catch (error) {
      this.#scope.dispose()
      throw error
    }
  }

  #assertOpen() {
    if (this.#disposed) throw new GeometryError('DISPOSED', 'Prepared geometry has been disposed')
  }

  #use<T>(
    other: GeometryInput,
    body: (scope: Scope, right: number, empty: boolean) => T,
    point?: (target: Target, xy: BBox) => T | undefined,
  ): T {
    this.#assertOpen()
    const value = inspect(other)
    mergeSrid(this.#scope.srid, value.srid)
    if (point && value.geometry.type === 'Point' && value.bounds) {
      this.#assertOpen()
      const result = point(this.#target, value.bounds)
      if (result !== undefined) return result
    }
    return run('prepared query', (scope) => {
      const pointer = scope.checked(value)
      // Accessors on the input can run application code while we read its coordinates.
      this.#assertOpen()
      return body(scope, pointer, !this.#target.bounds || !value.bounds)
    })
  }

  matches(other: GeometryInput, predicate: Predicate): boolean {
    checkPredicate(predicate)
    return this.#use(
      other,
      (scope, right) => this.#target.matches(scope, right, predicate),
      (target, xy) => target.matchPoint(this.#scope, xy, predicate),
    )
  }
  intersects(other: GeometryInput): boolean {
    return this.matches(other, 'intersects')
  }
  contains(other: GeometryInput): boolean {
    return this.matches(other, 'contains')
  }
  covers(other: GeometryInput): boolean {
    return this.matches(other, 'covers')
  }
  containsProperly(other: GeometryInput): boolean {
    return this.#use(other, (scope, right) =>
      scope.predicate(geos.GEOSPreparedContainsProperly_r(ctx, this.#target.prepared, right)),
    )
  }
  distance(other: GeometryInput): number {
    return this.#use(
      other,
      (scope, right, empty) => (empty ? Infinity : this.#target.distance(scope, right)),
      (target, xy) => (target.point ? pointDistance(target.point, xy) : undefined),
    )
  }
  distanceWithin(other: GeometryInput, limit: number): boolean {
    nonNegative(limit, 'limit')
    return this.#use(
      other,
      (scope, right, empty) => !empty && this.#target.distance(scope, right) <= limit,
      (target, xy) => {
        if (target.point) return pointDistance(target.point, xy) <= limit
        if (!target.bounds || lowerBound(target.bounds, xy) > limit) return false
        return undefined
      },
    )
  }
  nearestPoints(other: GeometryInput): [XY, XY] | null {
    return this.#use(
      other,
      (scope, right, empty) =>
        empty ? null : scope.nearest(geos.GEOSPreparedNearestPoints_r(ctx, this.#target.prepared, right)),
      (target, xy) => (target.point ? pointPair(target.point, xy) : undefined),
    )
  }

  dispose(): void {
    if (!this.#disposed) {
      this.#disposed = true
      cleanup.unregister(this)
      this.#scope.dispose()
    }
  }
  [Symbol.dispose](): void {
    this.dispose()
  }
}

export function prepare(input: GeometryInput): PreparedGeometry {
  return new PreparedGeometry(input)
}

/** Compare ordered component and vertex sequences in XY. */
export function equalsExact(a: GeometryInput, b: GeometryInput, tolerance = 0): boolean {
  nonNegative(tolerance, 'tolerance')
  return run('equalsExact', (scope) =>
    scope.predicate(geos.GEOSEqualsExact_r(ctx, scope.input(a), scope.input(b), tolerance)),
  )
}
