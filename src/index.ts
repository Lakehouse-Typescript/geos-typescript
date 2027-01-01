export * from './io.js'
export { geosVersion } from './runtime.js'
export * from './validation.js'
export * from './overlay.js'
export * from './buffer.js'
export {
  area,
  distance,
  distanceWithin,
  hausdorffDistance,
  length,
  minimumClearance,
  nearestPoints,
} from './distance.js'
export {
  contains,
  coveredBy,
  covers,
  crosses,
  disjoint,
  equals,
  equalsExact,
  intersects,
  overlaps,
  prepare,
  PreparedGeometry,
  relate,
  relatePattern,
  touches,
  within,
  type Predicate,
} from './predicates.js'
export * from './strtree.js'
export type { Line, Rings } from './model.js'
