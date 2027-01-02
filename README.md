# GEOS TypeScript - Validate polygons and compute spatial intersections

Intersect parcels, dissolve boundaries, repair polygons and find nearby features in Node.js and browsers. The package combines a TypeScript geometry model, WKT and WKB codecs, and a packed STRtree with [GEOS](https://libgeos.org/) through [geos-wasm](https://github.com/chrispahm/geos-wasm).

Node.js 22+ · [Quick start](#quick-start) · [Install from source](#install-from-source) · [Check the measurement units](#check-the-measurement-units) · [Geometry and units](#geometry-and-units) · [Ecosystem](https://github.com/Lakehouse-Typescript/lakehouse-ecosystem-docs) · [Apache 2.0](LICENSE) · [Notice](NOTICE)

## Quick start

Use Node.js 22 or newer. From the project directory, run the [parcel example](examples/parcels.mjs).

```sh
npm ci
npm run demo
```

A 2 metre wide corridor crosses 16 m² of parcel A and 12 m² of parcel B. Dissolving the pieces gives 28 m².

```ts
import { STRtree, area, box, buffer, intersection, lineString, point, union } from 'geos-typescript'

const a = box(0, 0, 8, 6)
const b = box(8, 0, 16, 6)
const route = lineString([
  [0, 3],
  [14, 3],
])
const corridor = buffer(route, 1, { capStyle: 'flat' })

area(intersection(corridor, union(a, b))) // 28
const tree = new STRtree([a, b])
tree.nearest(point(17, 3)) // { index: 1, item: b, distance: 1 }
```

[Install from source](#install-from-source) to use this checkout in another project. The [typed example](examples/typed.ts) uses application records and a prepared geometry.

The ESM entry point initializes WebAssembly once during import. Operations are synchronous after import. Use a bundler with top-level await support or a browser import map that resolves `geos-wasm` to its ESM entry. The separate `geos-typescript/io` entry loads just the TypeScript geometry model and codecs.

## Geometry and units

Pass GeoJSON geometries or Features with a geometry. The seven supported types are Point, LineString, Polygon, their three multi types, and GeometryCollection. A polygon lists its outer ring first and holes next. Close each ring by repeating its first XY pair. Use an empty coordinate array for a typed empty geometry and an empty member list for an empty collection.

Operations use a Cartesian XY plane. A projected coordinate system in metres gives distances in metres and areas in square metres. Constructive operations return new XY geometries. The codecs support XY, XYZ, XYM and XYZM. Three ordinates default to XYZ, and `layout: 'XYM'` marks a measure. GeoArrow and GeoParquet geometries can use `dimensions: 'XYM'` directly. A collection's `dimensions` applies to each member. When both fields are present, use matching values. Optional `srid` metadata propagates through operations. Use matching coordinate systems, since different positive SRIDs raise `SRID_MISMATCH`.

```ts
import { fromWKT, fromWKB, toWKB, toWKT } from 'geos-typescript/io'

const p = fromWKT('SRID=3857;POINT Z (12 3 9)')
const bytes = toWKB(p, { byteOrder: 'big' })
toWKT(fromWKB(bytes), { includeSRID: true }) // SRID=3857;POINT Z (12 3 9)
```

`fromWKB` accepts a byte array, ArrayBuffer or hex string. `toWKB` defaults to little-endian extended WKB with the available SRID. Use `{ flavor: 'iso' }` for ISO dimension offsets and `toHex` for hexadecimal output. WKT uses round-trip precision by default and accepts a maximum number of decimal places via `precision`.

## Overlay and validation

| Task      | Functions                                                                                                              |
| --------- | ---------------------------------------------------------------------------------------------------------------------- |
| Overlay   | `intersection`, `union`, `difference`, `symmetricDifference`, `unaryUnion`                                             |
| Topology  | `intersects`, `disjoint`, `contains`, `covers`, `within`, `coveredBy`, `crosses`, `overlaps`, `touches`, `equals`      |
| Compare   | `equalsExact`, `normalize`, `relate`, `relatePattern`                                                                  |
| Inspect   | `bounds`, `isEmpty`, `isSimple`, `isValid`, `isValidReason`, `validate`                                                |
| Construct | `boundary`, `envelope`, `centroid`, `pointOnSurface`, `convexHull`, `simplify`, `densify`, `setPrecision`, `makeValid` |

Intersection keeps shared edges as lines and corner contacts as points. A result can combine several dimensions in one GeometryCollection. `unaryUnion` accepts an array, a collection or one geometry. Pass `{ gridSize: 0.01 }` to an overlay for snap rounding on a hundredth-unit grid. Zero selects floating precision. `equals` compares topology and `equalsExact` compares ordered coordinates with an optional tolerance.

```ts
import { fromWKT, makeValid, validate } from 'geos-typescript'

const bow = fromWKT('POLYGON ((0 0, 2 2, 0 2, 2 0, 0 0))')
const report = validate(bow)
if (!report.valid) console.log(report.reason, report.location) // Self-intersection [1, 1]
const repaired = makeValid(bow) // MultiPolygon
```

`validate` reports structural problems with coordinate paths and topology problems with GEOS locations. The default linework repair keeps edges, including lower-dimensional remnants. Use `{ method: 'structure', keepCollapsed: false }` to repair by shell and hole roles and discard collapsed pieces. Both methods accept `gridSize`. Public operations signal errors with `GeometryError` and a stable `code`.

## Buffer and distance

`buffer(geometry, distance, options)` returns a Polygon or MultiPolygon. Positive widths expand polygons and negative widths erode them. For single-sided lines, a positive width selects the left side looking along the line, and a negative width selects the right.

| Option             | Values                      | Default |
| ------------------ | --------------------------- | ------- |
| `quadrantSegments` | Integer from 1 through 4096 | 8       |
| `capStyle`         | `round`, `flat`, `square`   | `round` |
| `joinStyle`        | `round`, `mitre`, `bevel`   | `round` |
| `mitreLimit`       | Positive number             | 5       |
| `singleSided`      | Boolean                     | `false` |

`distance` measures the closest pair. `nearestPoints` returns two XY positions in input order. `distanceWithin` includes the threshold. With an empty operand these return `Infinity`, `null`, and `false`, respectively. `hausdorffDistance` measures discrete shape deviation and returns `NaN` for empty operands. Use `minimumClearance` and `minimumClearanceLine` to inspect narrow separations. `length` includes polygon hole boundaries.

## Spatial index

`new STRtree(items, { getGeometry, nodeCapacity })` snapshots geometry at construction, keeps each original item and index, and skips null and empty geometries. Geometry arrays and GeoParquet Features with nullable geometry work directly. The tree's `size` counts indexed shapes, and hit indices retain the original row positions. Pass this tree to `joinStream` from `gis-typescript` to match a stream of features. For decoded GeoArrow or GeoParquet rows, select the geometry column with `new STRtree(rows, { geometryColumn: 'site' })`. For a computed geometry, supply `getGeometry: row => row.shape`. The default node capacity is 10.

| Method                             | Result                                                                         |
| ---------------------------------- | ------------------------------------------------------------------------------ |
| `search([minX, minY, maxX, maxY])` | Inclusive envelope candidates in input order                                   |
| `query(shape, predicate)`          | Exact matches for `predicate(shape, itemGeometry)`, defaulting to `intersects` |
| `nearest(shape, maxDistance?)`     | Closest hit with distance, or `null`                                           |
| `nearestK(shape, k, maxDistance?)` | Up to k hits ordered by distance and then original index                       |
| `withinDistance(shape, limit)`     | All hits through the inclusive limit, in distance order                        |

For repeated tests against one region, `prepare(region)` builds a GEOS snapshot. Call `matches(other, predicate)`, `contains`, `containsProperly`, `covers`, `intersects`, `distance`, `distanceWithin` or `nearestPoints`. Use `dispose()` in a `finally` block or a TypeScript `using` declaration to release it.

## Check the measurement units

Use the [parcel example](#quick-start) to check your units. With coordinates in metres, the two intersections cover 16 m² and 12 m². Their union covers 28 m².

Keep both parcels and the corridor in the same projected coordinate system before comparing areas. For points supplied as longitude and latitude, see [GIS TypeScript](https://github.com/Lakehouse-Typescript/gis-typescript) for coordinate conversion and distance calculations.

## Install from source

Run these commands from the repository root to test the package in a temporary project. The final command prints `STRtree`, confirming that the installed package exports it.

```sh
npm install
app=$(mktemp -d)
npm pack --silent --pack-destination "$app"
npm --prefix "$app" install "$app"/*.tgz
(cd "$app" && node --input-type=module -e "import { STRtree } from 'geos-typescript'; console.log(STRtree.name)")
```

## Local verification

```sh
npm test
npm run test:package
npm run test:browser
npm run bench
```

The browser check uses Chrome or the executable named by `CHROME_BIN`. The benchmark exercises a 100,000 point index and polygon overlays. These checks run locally.

For independent comparisons, use Python with Shapely 2.1 or newer and the [GEOS 3.15.1 source archive](https://download.osgeo.org/geos/geos-3.15.1.tar.bz2). Set `PYTHON` to select the interpreter.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install 'shapely>=2.1'
npm run test:reference
npm run test:upstream -- /path/to/geos-3.15.1/tests/xmltester/tests
```

The reference suite checks topology, distances, buffers, validation, spatial queries and binary encodings. The XML runner reads the upstream general, validate and robust directories plus the validity and repair fixtures in misc. It reports the checked subset and counts standalone linear rings and curved types separately. The exported `geosVersion` identifies the loaded kernel.

[Apache 2.0](LICENSE) · [Runtime notices](NOTICE)
