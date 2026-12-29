"""Check the public JS API against native GEOS through Shapely."""
import json
import math
import sys

import shapely as s


data = json.load(sys.stdin)
checks = 0
line_grouping_changes = 0


def check(condition, context):
    global checks
    if not condition:
        raise AssertionError(context)
    checks += 1


def near(a, b, context):
    check(math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-10), (context, a, b))


def on_shape(point, shape, context):
    # A projected coordinate rounded at the scale of the source can lie a few ulps off a segment.
    tolerance = max(1e-12, 4 * math.ulp(max(map(abs, shape.bounds))))
    check(point.distance(shape) <= tolerance, (context, point.wkt, tolerance))


def geometry(hex_wkb, expected, context):
    global line_grouping_changes
    actual = s.from_wkb(bytes.fromhex(hex_wkb))
    same_type = actual.geom_type == expected.geom_type
    # GEOS 3.15 merges contiguous linework in overlays. Require exact type on matched versions.
    if (not same_type and s.geos_version[:2] == (3, 14) and data["engine"].startswith("3.15.")
            and {actual.geom_type, expected.geom_type} == {"LineString", "MultiLineString"}
            and actual.equals(expected)):
        line_grouping_changes += 1
    else:
        check(same_type, (context, actual.geom_type, expected.geom_type))
    check(actual.is_valid, (context, s.is_valid_reason(actual)))
    check(actual.equals(expected) or s.equals_exact(actual, expected, tolerance=1e-8, normalize=True),
          (context, actual.wkt[:200], expected.wkt[:200]))


for i, case in enumerate(data["pairs"]):
    a, b = s.from_wkt(case["a"]), s.from_wkt(case["b"])
    for op, actual in zip((s.intersection, s.union, s.difference, s.symmetric_difference), case["overlay"], strict=True):
        geometry(actual, op(a, b, grid_size=case["gridSize"]), (op.__name__, i))
    near(a.distance(b), case["distance"], ("distance", i))
    p, q = map(s.Point, case["nearest"])
    near(p.distance(q), a.distance(b), ("nearest distance", i))
    on_shape(p, a, ("nearest left", i))
    on_shape(q, b, ("nearest right", i))
    check(a.relate(b) == case["relation"], ("DE-9IM", i))
    for op, value in zip((s.intersects, s.contains, s.covers, s.covered_by, s.within, s.disjoint,
                          s.overlaps, s.touches, s.crosses, s.equals), case["predicates"], strict=True):
        check(op(a, b) == value, (op.__name__, i))

for i, case in enumerate(data["buffers"]):
    o = case["options"]
    result = s.buffer(s.from_wkt(case["a"]), case["width"], quad_segs=o.get("quadrantSegments", 8),
                      join_style=o.get("joinStyle", "round"), cap_style=o.get("capStyle", "round"),
                      mitre_limit=o.get("mitreLimit", 5), single_sided=o.get("singleSided", False))
    geometry(case["output"], result, ("buffer", i))

for case in data["validation"]:
    a = s.from_wkt(case["wkt"])
    result = case["result"]
    check(a.is_valid == result["valid"], case["wkt"])
    if not a.is_valid:
        check(result["reason"] == s.is_valid_reason(a).split("[")[0], case["wkt"])
    geometry(case["linework"], s.make_valid(a), ("linework", case["wkt"]))
    geometry(case["structure"], s.make_valid(a, method="structure", keep_collapsed=False), ("structure", case["wkt"]))

indexed = s.from_wkt(data["indexed"])
tree = s.STRtree(indexed)
for case in data["searches"]:
    query = s.from_wkt(case["wkt"])
    check(case["query"] == sorted(tree.query(query, predicate="intersects")), case["wkt"])
    check(sorted(case["near"]) == sorted(tree.query(query, predicate="dwithin", distance=2)), case["wkt"])
    near(case["first"], query.distance(indexed[tree.nearest(query)]), ("nearest", case["wkt"]))

for case in data["encodings"]:
    a = s.from_wkt(case["wkt"])
    extended = case["flavor"] == "extended"
    actual = s.to_wkb(s.set_srid(a, 3857), byte_order=int(case["byteOrder"] == "little"),
                      include_srid=extended, flavor=case["flavor"], output_dimension=4)
    check(actual.hex() == case["hex"], ("WKB", case["wkt"], case["flavor"], case["byteOrder"]))

print(f"{checks:,} comparisons passed with native GEOS {s.geos_version_string} and {data['engine']}")
if line_grouping_changes:
    print(f"{line_grouping_changes} topologically equal line results have different grouping across GEOS versions")
