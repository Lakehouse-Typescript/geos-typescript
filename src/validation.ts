import { checkOptions, GeometryError, inspect, nonNegative, option } from './model.js'
import type { Checked, Geometry, GeometryInput, XY } from './model.js'
import { ctx, geos, run } from './runtime.js'

export type ValidationResult =
  { valid: true } | { valid: false; reason: string; location: XY | null; path: string | null }
export interface ValidationOptions {
  allowSelfTouchingRingFormingHole?: boolean
}

/** Report the first structural or topological problem. Coordinates are in input units. */
export function validate(input: unknown, options: ValidationOptions = {}): ValidationResult {
  checkOptions(options)
  const { allowSelfTouchingRingFormingHole = false } = options
  option(typeof allowSelfTouchingRingFormingHole === 'boolean', 'Expected a boolean ring validity flag')
  let value
  try {
    value = inspect(input)
  } catch (error) {
    if (!(error instanceof GeometryError)) throw error
    return { valid: false, reason: error.message, location: error.location ?? null, path: error.path ?? null }
  }
  return run('validate', (scope) => {
    const geom = scope.checked(value)
    const reason = scope.alloc(2 * geos.pointerSize)
    const location = reason + geos.pointerSize
    geos.writePointers(reason, [0, 0])
    const status = geos.GEOSisValidDetail_r(
      ctx,
      geom,
      Number(allowSelfTouchingRingFormingHole),
      reason,
      location,
    )
    const message = geos.readPointer(reason)
    const point = geos.readPointer(location)
    if (point) scope.geometry(point)
    const details = message ? scope.text(message) : 'Invalid geometry'
    if (scope.predicate(status)) return { valid: true }
    const where = point ? scope.read(point) : null
    return {
      valid: false,
      reason: details,
      location:
        where?.type === 'Point' && where.coordinates.length
          ? [where.coordinates[0]!, where.coordinates[1]!]
          : null,
      path: null,
    }
  })
}

export function isValid(input: unknown, options?: ValidationOptions): input is GeometryInput {
  return validate(input, options).valid
}

export function isValidReason(input: unknown, options?: ValidationOptions): string {
  const result = validate(input, options)
  if (result.valid) return 'Valid Geometry'
  return result.reason + (result.location ? '[' + result.location.join(' ') + ']' : '')
}

export function isSimple(input: GeometryInput): boolean {
  return run('isSimple', (scope) => scope.predicate(geos.GEOSisSimple_r(ctx, scope.input(input))))
}

export type MakeValidOptions = { gridSize?: number } & (
  { method?: 'linework'; keepCollapsed?: true } | { method: 'structure'; keepCollapsed?: boolean }
)

/** Linework keeps all edges. Structure interprets the first ring as shell and the rest as holes. */
export function makeValid(input: GeometryInput, options: MakeValidOptions = {}): Geometry {
  checkOptions(options)
  const { method = 'linework', keepCollapsed = true, gridSize = 0 } = options
  nonNegative(gridSize, 'gridSize')
  option(method === 'structure' || method === 'linework', 'Expected linework or structure')
  option(
    typeof keepCollapsed === 'boolean' && (method === 'structure' || keepCollapsed),
    'Dropping collapsed components requires the structure method',
  )
  function repair(value: Checked): Geometry {
    // GEOS precision reduction drops empty collection members. Linework repair
    // handles each member independently, so apply the grid within each one.
    if (gridSize && method === 'linework' && value.geometry.type === 'GeometryCollection') {
      return {
        type: 'GeometryCollection',
        geometries: value.children.map(repair),
        ...(value.srid === undefined ? {} : { srid: value.srid }),
      }
    }
    return run('makeValid', (scope) => {
      const original = scope.checked(value)
      // Pointwise rounding sets the precision model without repairing the linework first.
      const geom = gridSize
        ? scope.geometry(geos.GEOSGeom_setPrecision_r(ctx, original, gridSize, 1))
        : original
      const p = scope.own(geos.GEOSMakeValidParams_create_r(ctx), geos.GEOSMakeValidParams_destroy_r)
      scope.check(geos.GEOSMakeValidParams_setMethod_r(ctx, p, method === 'structure' ? 1 : 0))
      scope.check(geos.GEOSMakeValidParams_setKeepCollapsed_r(ctx, p, Number(keepCollapsed)))
      return scope.result(geos.GEOSMakeValidWithParams_r(ctx, geom, p))
    })
  }
  return repair(inspect(input))
}
