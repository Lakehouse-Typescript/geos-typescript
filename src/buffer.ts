import { checkOptions, option } from './model.js'
import type { GeometryInput, MultiPolygon, Polygon } from './model.js'
import { ctx, geos, run } from './runtime.js'

export interface BufferOptions {
  /** Number of chords per quarter circle. Defaults to 8. */
  quadrantSegments?: number
  capStyle?: 'round' | 'flat' | 'square'
  joinStyle?: 'round' | 'mitre' | 'bevel'
  mitreLimit?: number
  /** On a directed line, positive distances select the left side and negative the right. */
  singleSided?: boolean
}

export function buffer(
  input: GeometryInput,
  distance: number,
  options: BufferOptions | number = {},
): Polygon | MultiPolygon {
  if (typeof options !== 'number') checkOptions(options)
  const {
    quadrantSegments = 8,
    capStyle = 'round',
    joinStyle = 'round',
    mitreLimit = 5,
    singleSided = false,
  } = typeof options === 'number' ? { quadrantSegments: options } : options
  const cap = ['round', 'flat', 'square'].indexOf(capStyle) + 1
  const join = ['round', 'mitre', 'bevel'].indexOf(joinStyle) + 1
  option(Number.isFinite(distance), 'Buffer distance must be finite')
  option(
    Number.isInteger(quadrantSegments) && quadrantSegments >= 1 && quadrantSegments <= 4096,
    'Expected 1 to 4096 segments per quadrant',
  )
  option(cap > 0, 'Expected a round, flat or square cap')
  option(join > 0, 'Expected a round, mitre or bevel join')
  option(Number.isFinite(mitreLimit) && mitreLimit > 0, 'Expected a finite, positive mitre limit')
  option(typeof singleSided === 'boolean', 'Expected a boolean singleSided option')

  return run('buffer', (scope) => {
    const geom = scope.input(input)
    const p = scope.own(geos.GEOSBufferParams_create_r(ctx), geos.GEOSBufferParams_destroy_r)
    scope.check(geos.GEOSBufferParams_setQuadrantSegments_r(ctx, p, quadrantSegments))
    scope.check(geos.GEOSBufferParams_setEndCapStyle_r(ctx, p, cap))
    scope.check(geos.GEOSBufferParams_setJoinStyle_r(ctx, p, join))
    scope.check(geos.GEOSBufferParams_setMitreLimit_r(ctx, p, mitreLimit))
    scope.check(geos.GEOSBufferParams_setSingleSided_r(ctx, p, Number(singleSided)))
    return scope.result(geos.GEOSBufferWithParams_r(ctx, geom, p, distance)) as Polygon | MultiPolygon
  })
}
