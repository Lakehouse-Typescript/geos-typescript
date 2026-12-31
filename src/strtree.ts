import { lowerBound, pointDistance } from './distance.js'
import { checkOptions, checkBox, inspect, mergeSrid, nonNegative, option } from './model.js'
import type { BBox, Geometry, GeometryInput } from './model.js'
import { checkPredicate, Target } from './predicates.js'
import type { Predicate } from './predicates.js'
import { ctx, geos, run } from './runtime.js'
import type { Scope } from './runtime.js'
import { encode } from './wkb.js'

export interface Hit<T> {
  readonly index: number
  readonly item: T
}
export interface Neighbor<T> extends Hit<T> {
  readonly distance: number
}
/** Missing geometries keep their place in the source but have no spatial extent. */
export type IndexInput =
  GeometryInput | { readonly type: 'Feature'; readonly geometry: Geometry | null } | null

export interface STRtreeOptions<T> {
  nodeCapacity?: number
  getGeometry?: (item: T, index: number) => IndexInput
  /** Decoded geometry field on a GeoArrow or GeoParquet row. */
  geometryColumn?: keyof T & string
}

interface Entry {
  bounds: BBox
  index: number
  /** Points fit in their envelope. Other entries own a binary geometry snapshot. */
  bytes: Uint8Array | null
}
interface Branch {
  bounds: BBox
  /** Smallest source index among all descendants. */
  index: number
  coincidentPoints: boolean
  children: Node[]
}
type Node = Branch | Entry

function representsPoint(node: Node): boolean {
  return 'children' in node ? node.coincidentPoints : node.bytes === null
}

function branch(children: Node[]): Branch {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity,
    index = Infinity
  for (const child of children) {
    const b = child.bounds
    index = Math.min(index, child.index)
    x0 = Math.min(x0, b[0])
    y0 = Math.min(y0, b[1])
    x1 = Math.max(x1, b[2])
    y1 = Math.max(y1, b[3])
  }
  // A collapsed envelope can also contain non-points that require GEOS distance.
  const coincidentPoints = x0 === x1 && y0 === y1 && children.every(representsPoint)
  return { children, bounds: [x0, y0, x1, y1], index, coincidentPoints }
}

function center(axis: 0 | 1) {
  const midpoint = ({ bounds: b }: Node) => b[axis] / 2 + b[axis + 2]! / 2
  return (a: Node, b: Node) => midpoint(a) - midpoint(b)
}

// Sort each level into vertical tiles, then pack horizontal runs within each tile.
function pack(nodes: Node[], capacity: number): Branch | null {
  if (!nodes.length) return null
  while (nodes.length > capacity) {
    const parents: Node[] = []
    const leaves = Math.ceil(nodes.length / capacity)
    const width = Math.ceil(Math.sqrt(leaves)) * capacity
    nodes.sort(center(0))
    for (let i = 0; i < nodes.length; i += width) {
      const tile = nodes.slice(i, i + width).sort(center(1))
      for (let j = 0; j < tile.length; j += capacity) parents.push(branch(tile.slice(j, j + capacity)))
    }
    nodes = parents
  }
  return branch(nodes)
}

function overlaps(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3]
}

function read(scope: Scope, entry: Entry) {
  return entry.bytes
    ? scope.binary(entry.bytes)
    : scope.geometry(geos.GEOSGeom_createPointFromXY_r(ctx, entry.bounds[0], entry.bounds[1]))
}

interface Candidate {
  node: Node
  distance: number
  exact: boolean
}

function before(a: Candidate, b: Candidate): boolean {
  // A branch can only improve a tied result if it contains an earlier row.
  return a.distance === b.distance ? a.node.index < b.node.index : a.distance < b.distance
}

class Queue {
  readonly heap: Candidate[] = []

  push(value: Candidate) {
    let i = this.heap.length
    while (i > 0) {
      const parent = (i - 1) >>> 1
      if (!before(value, this.heap[parent]!)) break
      this.heap[i] = this.heap[parent]!
      i = parent
    }
    this.heap[i] = value
  }

  pop(): Candidate {
    const first = this.heap[0]!,
      last = this.heap.pop()!
    if (!this.heap.length) return first
    let i = 0
    while (2 * i + 1 < this.heap.length) {
      let child = 2 * i + 1
      if (child + 1 < this.heap.length && before(this.heap[child + 1]!, this.heap[child]!)) child++
      if (!before(this.heap[child]!, last)) break
      this.heap[i] = this.heap[child]!
      i = child
    }
    this.heap[i] = last
    return first
  }
}

/** An immutable packed index. Items keep their identity and geometries are snapshotted at construction. */
export class STRtree<T = GeometryInput> {
  readonly #items: readonly T[]
  readonly #root: Branch | null
  readonly #srid: number | undefined
  readonly size: number

  constructor(
    items: readonly T[],
    ...args: [T] extends [IndexInput]
      ? [options?: STRtreeOptions<T>]
      : [
          options: STRtreeOptions<T> &
            (
              | Required<Pick<STRtreeOptions<T>, 'getGeometry'>>
              | Required<Pick<STRtreeOptions<T>, 'geometryColumn'>>
            ),
        ]
  ) {
    option(Array.isArray(items), 'Expected an array of items')
    if (args[0] !== undefined) checkOptions(args[0])
    const { nodeCapacity = 10, getGeometry, geometryColumn } = args[0] ?? {}
    option(
      Number.isSafeInteger(nodeCapacity) && nodeCapacity >= 2,
      'Node capacity must be an integer of at least 2',
    )
    option(getGeometry === undefined || typeof getGeometry === 'function', 'Expected a geometry accessor')
    option(geometryColumn === undefined || typeof geometryColumn === 'string', 'Expected a geometry column')
    option(geometryColumn === undefined || !getGeometry, 'Choose a geometry column or an accessor')
    this.#items = Array.from(items)
    const entries: Entry[] = []
    let srid: number | undefined
    this.#items.forEach((item, index) => {
      let input: unknown = item
      if (getGeometry) {
        input = getGeometry(item, index)
      }
      if (geometryColumn !== undefined) {
        option(
          item != null && Object.hasOwn(item, geometryColumn),
          'Missing ' + geometryColumn + ' at row ' + index,
        )
        input = item[geometryColumn]
      }
      const shape = input as IndexInput
      if (shape === null || (shape?.type === 'Feature' && shape.geometry === null)) {
        return
      }
      const value = inspect(shape)
      if (!value.bounds) return
      srid = mergeSrid(srid, value.srid)
      entries.push({
        bounds: value.bounds,
        index,
        bytes: value.geometry.type === 'Point' ? null : encode(value),
      })
    })
    this.size = entries.length
    this.#srid = srid
    this.#root = pack(entries, nodeCapacity)
  }

  #hit(index: number): Hit<T> {
    return { index, item: this.#items[index]! }
  }

  #visit(bounds: BBox | null, includeDisjoint: boolean, match?: (entry: Entry) => boolean): Hit<T>[] {
    const hits: Hit<T>[] = []
    const stack: Node[] = this.#root ? [this.#root] : []
    while (stack.length) {
      const node = stack.pop()!
      const intersects = bounds && overlaps(node.bounds, bounds)
      if (!intersects && !includeDisjoint) continue
      if ('children' in node) {
        for (const child of node.children) stack.push(child)
      } else if (!intersects || !match || match(node)) hits.push(this.#hit(node.index))
    }
    return hits.sort((a, b) => a.index - b.index)
  }

  /** Inclusive envelope candidates, ordered by source index. */
  search(bounds: BBox): Hit<T>[] {
    checkBox(bounds)
    return this.#visit(bounds, false)
  }

  /** Evaluate predicate(query, indexedGeometry), in that order. */
  query(input: GeometryInput, predicate: Predicate = 'intersects'): Hit<T>[] {
    checkPredicate(predicate)
    const value = inspect(input)
    mergeSrid(this.#srid, value.srid)
    if (!value.bounds || !this.#root) return this.#visit(null, predicate === 'disjoint')
    return run('query', (scope) => {
      const target = new Target(scope, value)
      return this.#visit(value.bounds, predicate === 'disjoint', (entry) => {
        if (!entry.bytes) {
          const hit = target.matchPoint(scope, entry.bounds, predicate)
          if (hit !== undefined) return hit
        }
        return run('query', (candidate) => target.matches(candidate, read(candidate, entry), predicate))
      })
    })
  }

  nearest(input: GeometryInput, maxDistance?: number): Neighbor<T> | null {
    return this.nearestK(input, 1, maxDistance)[0] ?? null
  }

  nearestK(input: GeometryInput, k: number, maxDistance?: number): Neighbor<T>[] {
    option(Number.isSafeInteger(k) && k >= 1, 'k must be a positive integer')
    const limit = maxDistance === undefined ? Infinity : nonNegative(maxDistance, 'maxDistance')
    const value = inspect(input)
    mergeSrid(this.#srid, value.srid)
    const root = this.#root,
      bounds = value.bounds
    if (!root || !bounds) return []
    return run('nearest', (scope) => {
      const queue = new Queue()
      const results: Neighbor<T>[] = []
      const pointQuery = value.geometry.type === 'Point'
      let target: Target | undefined
      function enqueue(node: Node) {
        const exact = pointQuery && representsPoint(node)
        const distance = exact ? pointDistance(bounds!, node.bounds) : lowerBound(bounds!, node.bounds)
        if (distance <= limit) {
          queue.push({ node, distance, exact })
        }
      }
      enqueue(root)
      while (queue.heap.length && results.length < k) {
        const { node, distance, exact } = queue.pop()
        if ('children' in node) {
          for (const child of node.children) {
            enqueue(child)
          }
        } else if (exact) {
          results.push({ ...this.#hit(node.index), distance })
        } else {
          const measured = run('nearest', (candidate) =>
            (target ??= new Target(scope, value)).distance(candidate, read(candidate, node)),
          )
          if (measured <= limit) {
            queue.push({ node, distance: measured, exact: true })
          }
        }
      }
      return results
    })
  }

  /** Inclusive radius, ordered by distance then source index. */
  withinDistance(input: GeometryInput, limit: number): Neighbor<T>[] {
    return this.nearestK(input, Math.max(1, this.size), nonNegative(limit, 'limit'))
  }
}
