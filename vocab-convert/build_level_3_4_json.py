#!/usr/bin/env python3
"""Build Level 3 and Level 4 JSON files from the four vocabulary Markdown batches.

Place this script beside the four Markdown files and run:
    python3 build_level_3_4_json.py

The output uses the same seven-field schema as the existing Level 1, 2, 5, and 6 JSON files.
"""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

BATCHES = {
    3: [
        ("high-school-vocabulary-level-3-4-part-01.md", 1, 509),
        ("high-school-vocabulary-level-3-4-part-02.md", 510, 1017),
    ],
    4: [
        ("high-school-vocabulary-level-3-4-part-03.md", 1, 511),
        ("high-school-vocabulary-level-3-4-part-04.md", 512, 1022),
    ],
}
EXPECTED_COUNTS = {3: 1017, 4: 1022}
FIELDS = ("詞義", "搭配", "辨析", "語法", "例句")
JSON_KEYS = ("單字", "詞義", "讀音", "搭配", "辨析", "語法", "例句")
HEADING_RE = re.compile(
    r"^###\s+(\d+)\.\s+(.+?)\s+/(.+?)/\s+(.+?)\s+—\s+Level\s+(\d+)\s*$"
)
FIELD_RE = re.compile(r"^- \*\*(詞義|搭配|辨析|語法|例句)\*\*：\s*(.*)$")


def plain_text(value: str) -> str:
    """Remove presentation-only Markdown markers while retaining the content."""
    value = re.sub(r"\*\*(.*?)\*\*", r"\1", value)
    return value.replace("`", "").strip()


def parse_batch(path: Path, expected_level: int, first: int, last: int) -> list[dict[str, str]]:
    records: list[dict[str, str]] = []
    current: dict[str, object] | None = None

    def finish() -> None:
        nonlocal current
        if current is None:
            return
        missing = [field for field in FIELDS if not current["fields"].get(field)]
        if missing:
            raise ValueError(f"{path.name}: entry #{current['number']} is missing: {', '.join(missing)}")
        if current["level"] != expected_level:
            raise ValueError(
                f"{path.name}: entry #{current['number']} has Level {current['level']}, "
                f"expected Level {expected_level}"
            )
        record = {
            "單字": str(current["word"]),
            "詞義": str(current["fields"]["詞義"]),
            "讀音": str(current["ipa"]),
            "搭配": str(current["fields"]["搭配"]),
            "辨析": str(current["fields"]["辨析"]),
            "語法": str(current["fields"]["語法"]),
            "例句": str(current["fields"]["例句"]),
        }
        records.append(record)
        current = None

    for line_number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        heading = HEADING_RE.match(line)
        if heading:
            finish()
            number, word, ipa, _pos, level = heading.groups()
            current = {
                "number": int(number),
                "word": word.strip(),
                "ipa": f"/{ipa.strip()}/",
                "level": int(level),
                "fields": {},
            }
            continue

        field = FIELD_RE.match(line)
        if field and current is not None:
            name, value = field.groups()
            if name in current["fields"]:
                raise ValueError(f"{path.name}:{line_number}: duplicate {name} field")
            current["fields"][name] = plain_text(value)

    finish()
    numbers = [int(record_number) for record_number in _entry_numbers(path)]
    expected_numbers = list(range(first, last + 1))
    if numbers != expected_numbers:
        raise ValueError(
            f"{path.name}: headings must be numbered {first}–{last} in order; "
            f"found {len(numbers)} headings"
        )
    if len(records) != last - first + 1:
        raise ValueError(f"{path.name}: parsed {len(records)} entries, expected {last - first + 1}")
    return records


def _entry_numbers(path: Path) -> list[str]:
    numbers: list[str] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        match = HEADING_RE.match(line)
        if match:
            numbers.append(match.group(1))
    return numbers


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=Path(__file__).resolve().parent)
    parser.add_argument("--output-dir", type=Path, default=None)
    args = parser.parse_args()
    output_dir = args.output_dir or args.source_dir

    for level, batches in BATCHES.items():
        entries: list[dict[str, str]] = []
        for filename, first, last in batches:
            source = args.source_dir / filename
            if not source.is_file():
                raise FileNotFoundError(f"Missing source file: {source}")
            entries.extend(parse_batch(source, level, first, last))

        if len(entries) != EXPECTED_COUNTS[level]:
            raise ValueError(f"Level {level}: parsed {len(entries)} entries, expected {EXPECTED_COUNTS[level]}")
        if any(tuple(entry.keys()) != JSON_KEYS for entry in entries):
            raise ValueError(f"Level {level}: an entry does not match the expected seven-field schema")

        destination = output_dir / f"high-school-vocabulary-level-{level}.json"
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_text(
            json.dumps(entries, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        print(f"Wrote {destination} ({len(entries)} entries)")


if __name__ == "__main__":
    main()
