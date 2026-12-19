"""Python's answers for every code point, for test/text-unicode.mjs (adapted from kartoffel-wasm's
tools/unicode_expect.py, same author, MIT).

    python3 -I test/unicode_expect.py OUT_DIR

OUT_DIR/flags.bin: three bytes per code point 0..0x10FFFF: flags (1 isspace, 2 isalpha, 4 isalnum() or "_",
8 isdecimal, 16 category Cn, 32 isdigit, 64 isupper, 128 isprintable), the decimal value or 255, flags (1 category
Cf, 2 combining class not 0). OUT_DIR/strings.json: NFKC and NFD of every single code point they change, of random
sequences (combining marks, compatibility characters, characters Unicode 16.0 does not have yet), str.lower() and
str.upper() of every code point they change, and re.IGNORECASE matches of the literals below U+0100.
"""
import json
import random
import re
import sys
import unicodedata
from pathlib import Path


def main():
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True, mode=0o700)
    flags = bytearray(3 * 0x110000)
    single = {"NFKC": [], "NFD": []}
    cases = []
    for cp in range(0x110000):
        ch = chr(cp)
        f = 0
        f |= 1 if ch.isspace() else 0
        f |= 2 if ch.isalpha() else 0
        f |= 4 if (ch.isalnum() or ch == "_") else 0
        f |= 8 if ch.isdecimal() else 0
        f |= 16 if unicodedata.category(ch) == "Cn" else 0
        f |= 32 if ch.isdigit() else 0
        f |= 64 if ch.isupper() else 0
        f |= 128 if ch.isprintable() else 0
        flags[3 * cp] = f
        flags[3 * cp + 1] = unicodedata.decimal(ch, 255)
        flags[3 * cp + 2] = (1 if unicodedata.category(ch) == "Cf" else 0) | (2 if unicodedata.combining(ch) else 0)
        if 0xD800 <= cp <= 0xDFFF:
            continue
        for form in single:
            n = unicodedata.normalize(form, ch)
            if n != ch:
                single[form].append([cp, n])
        if ch.lower() != ch or ch.upper() != ch:
            cases.append([cp, ch.lower(), ch.upper()])
    (out / "flags.bin").write_bytes(bytes(flags))

    rng = random.Random(16)
    assigned = [cp for cp in range(0x110000) if unicodedata.category(chr(cp)) not in ("Cn", "Cs")]
    marks = [cp for cp in assigned if unicodedata.combining(chr(cp))]
    compat = [cp for cp in assigned if unicodedata.decomposition(chr(cp))]
    bases = [ord(c) for c in "aeiouAEIOUnNcCsSzZgGkKyYwW0123456789 .-"] + [0x1100, 0x1161, 0x11A8, 0xAC00, 0x0915, 0x0B47, 0x0DD9, 0x1025, 0x1B05, 0x11131, 0x3B9, 0x3A3]
    newer = [cp for cp in range(0x110000) if unicodedata.category(chr(cp)) == "Cn" and not (0xE000 <= cp <= 0xF8FF)
             and 0x0300 <= cp < 0x30000][::97]
    sequences = []
    for _ in range(30000):
        parts = []
        for _ in range(rng.randrange(1, 9)):
            pool = rng.choice([bases, marks, compat, newer, marks, assigned])
            parts.append(chr(rng.choice(pool)))
        s = "".join(parts)
        sequences.append([s, unicodedata.normalize("NFKC", s), unicodedata.normalize("NFD", s), s.lower(), s.upper()])
    ignore_case = []
    for cp in range(0x100):
        literal = re.compile(re.escape(chr(cp)), re.IGNORECASE)
        ignore_case.append([cp, [x for x in range(0x110000) if literal.fullmatch(chr(x))]])
    (out / "strings.json").write_text(json.dumps({"python": sys.version.split()[0], "unicode": unicodedata.unidata_version,
                                                  "single": single, "sequences": sequences, "cases": cases,
                                                  "ignoreCase": ignore_case}, ensure_ascii=True), encoding="utf-8")
    print(f"NFKC {len(single['NFKC'])}, NFD {len(single['NFD'])} single changes, {len(sequences)} sequences, "
          f"{len(cases)} case mappings", file=sys.stderr)


if __name__ == "__main__":
    main()
