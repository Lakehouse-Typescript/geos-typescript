// Run `npm run demo` from the repository root.

import {
  STRtree,
  area,
  box,
  buffer,
  intersection,
  lineString,
  point,
  unaryUnion,
  validate,
} from 'geos-typescript'

const parcels = [
  { id: 'A', shape: box(0, 0, 8, 6) },
  { id: 'B', shape: box(8, 0, 16, 6) },
  { id: 'C', shape: box(20, 0, 25, 6) },
]
const index = new STRtree(parcels, { getGeometry: (parcel) => parcel.shape })
const route = lineString([
  [0, 3],
  [14, 3],
])
const corridor = buffer(route, 1, { capStyle: 'flat' })
const pieces = index.query(corridor).map(({ item }) => {
  const piece = intersection(corridor, item.shape)
  console.log('Parcel', item.id, area(piece), 'm²')
  return piece
})
const combined = unaryUnion(pieces)
const result = validate(combined)
if (!result.valid) throw new Error(result.reason)
console.log('Total', area(combined), 'm²')
const hit = index.nearest(point(17, 3))
if (hit) console.log('Nearest parcel', hit.item.id, hit.distance, 'm')
