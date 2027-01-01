import csv
from pathlib import Path
import re
root = Path(__file__).resolve().parents[1]
brief = (root / "BRIEF.txt").read_text().splitlines()
with (root / "TRACEABILITY.tsv").open() as f:
    rows = list(csv.reader(f, delimiter="\t"))
assert len(rows[0]) == 12
ids, checks, sections, refs = set(), set(), set(), set()
matrix = (root / "TRACEABILITY.md").read_text()
for row in rows[1:]:
    assert len(row) == 12 and all(row[i] for i in [0,1,3,4,5,6,7,8,9,10,11]), row
    ident, number, _, requirement, _, phase, _, _, _, check, _, doc = row
    assert ident not in ids and check not in checks
    ids.add(ident); checks.add(check)
    sections.add(int(ident.split("-")[1])); refs.add(int(number))
    assert 1 <= int(number) <= len(brief)
    assert re.sub(r"^(?:[-*]\s+|\d+[.)]\s+)", "", brief[int(number)-1].strip()) == requirement
    assert re.fullmatch(r"P(?:10|[0-9])", phase)
    assert (root / doc).is_file()
    assert f"| {ident} |" in matrix
assert sections == set(range(1,33))
skip = re.compile(r"^(Support|Implement|Include|Required capabilities|Potential future modules|Consider|Avoid|Do not|Required documents|Display|Provide|Suggested modules|Additional requirements|Required test areas|Requirements|Technical tasks| clearly distinguish):$", re.I)
in_section = False
for i, line in enumerate(brief, 1):
    line = line.strip()
    if re.match(r"^## \d+\.",line):
        in_section = True
    if not in_section or not line or line == "---" or line.startswith("#") or re.match(r"^\*\*[^*]+\*\*$",line):
        continue
    line = re.sub(r"^(?:[-*]\s+|\d+[.)]\s+)", "", line)
    if line and not skip.match(line):
        assert i in refs, f"unmapped brief line {i}"
# Only project documentation; installed packages and disposable test directories are not project sources.
for path in sorted([*root.glob("*.md"), *(root / "docs").rglob("*.md")]):
    data = path.read_text()
    assert sum(line.startswith("~~~") for line in data.splitlines()) % 2 == 0, path
    for target in re.findall(r"\]\(([^ )]+)\)", data):
        if not target.startswith(("https://","http://","#")):
            assert (path.parent / target.split("#")[0]).is_file(), (path,target)
assert sum(1 for line in (root/"docs"/"ROADMAP.md").read_text().splitlines() if re.match(r"^\| (?:10|[0-9]) ",line)) == 11
print(f"OK: {len(ids)} unique requirements, {len(sections)} sections, complete source coverage, 11 phases, linked documents and traceability.")
