import { STRtree, area, buffer, intersection, prepare, type GeometryInput } from 'geos-typescript'
import { box, fromWKB, toWKB } from 'geos-typescript/io'

interface Parcel {
  id: string
  shape: GeometryInput
}

const parcels: Parcel[] = [{ id: 'A', shape: box(0, 0, 10, 10) }]
const index = new STRtree(parcels, { getGeometry: (row) => row.shape })
const zone = fromWKB(toWKB(buffer(box(3, 3, 7, 7), 1, { joinStyle: 'mitre' })))
const prepared = prepare(zone)
try {
  for (const { item } of index.search([0, 0, 10, 10])) {
    if (prepared.intersects(item.shape)) console.log(item.id, area(intersection(zone, item.shape)))
  }
} finally {
  prepared.dispose()
}
