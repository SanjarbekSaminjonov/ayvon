#!/usr/bin/env python3
"""Compiles the translations and packs the extension into dist/<uuid>.zip."""
import ast
import json
import re
import struct
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FILES = ["metadata.json", "extension.js", "prefs.js", "stylesheet.css", "LICENSE"]


def compile_po(path):
    """Returns the contents of a .mo file."""
    messages, entry, field = {}, {}, None

    def flush():
        if "msgid" in entry:
            key = entry["msgid"] + ("\0" + entry["msgid_plural"] if "msgid_plural" in entry else "")
            value = "\0".join(v for k, v in entry.items() if k.startswith("msgstr"))
            if value:
                messages[key] = value
        entry.clear()

    for line in path.read_text().splitlines():
        match = re.match(r'(msg\w+(?:\[\d+\])?)?\s*(".*")$', line)
        if not match:
            continue
        if match[1] == "msgid":
            flush()
        field = match[1] or field
        entry[field] = entry.get(field, "") + ast.literal_eval(match[2])
    flush()

    pairs = [(k.encode(), v.encode()) for k, v in sorted(messages.items(), key=lambda m: m[0].encode())]
    start = 28 + 16 * len(pairs)
    tables, data = [b"", b""], b""
    for column in (0, 1):
        for pair in pairs:
            tables[column] += struct.pack("<II", len(pair[column]), start + len(data))
            data += pair[column] + b"\0"
    header = struct.pack("<7I", 0x950412DE, 0, len(pairs), 28, 28 + 8 * len(pairs), 0, 0)
    return header + tables[0] + tables[1] + data


metadata = json.loads((ROOT / "metadata.json").read_text())
# extension.js explains why the code is in a folder named after the version
folders = {"src": metadata["version-name"], "helpers": "helpers", "schemas": "schemas"}
target = ROOT / "dist" / f"{metadata['uuid']}.shell-extension.zip"
target.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as archive:
    for name in FILES:
        archive.write(ROOT / name, name)
    for folder, packed in folders.items():
        for path in sorted((ROOT / folder).iterdir()):
            if path.suffix in (".js", ".xml"):
                archive.write(path, f"{packed}/{path.name}")
    for po in sorted((ROOT / "po").glob("*.po")):
        # The settings window reads the first one, the shell the second
        for locale in ("locale", f"{metadata['version-name']}/locale"):
            archive.writestr(f"{locale}/{po.stem}/LC_MESSAGES/{metadata['gettext-domain']}.mo", compile_po(po))
print(target)
