"""Read local GEOS XML fixtures into a stream of cases for the JS test runner."""
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET


root = Path(sys.argv[1])
files = sorted((root / "general").glob("*.xml")) + sorted((root / "validate").glob("*.xml"))
files += sorted((root / "robust").rglob("*.xml"))
files += [root / "misc" / name for name in ("makevalid.xml", "TestIsValid.xml")]
for path in files:
    run = ET.parse(path).getroot()
    precision = run.find("precisionModel")
    scale = float(precision.get("scale", "0")) if precision is not None else 0
    for i, case in enumerate(run.findall("case"), 1):
        print(json.dumps({
            "file": f"{path.parent.name}/{path.name}#{i}",
            "prepared": "Prepared" in run.findtext("geometryOperation", ""),
            "scale": scale,
            "a": case.findtext("a", "").strip(),
            "b": case.findtext("b", "").strip(),
            "ops": [dict(op.attrib, expected=(op.text or "").strip()) for op in case.findall("test/op")],
        }))
