# Writes src/text/tables.json: the tables of tiny-voca-de's German text stage (front end revision 3) and the
# Python character facts the TypeScript port needs, read from the upstream modules themselves.
#
#   TINY_VOCA_ESPEAK=wasm python3 -I tools/build_text_tables.py [--check | --check-all]
#
# The tables are data from tiny-voca-de v0.2.0 (Apache-2.0, see NOTICE); the Unicode facts are those of the Python
# that runs this script (CPython 3.14, Unicode 16.0, the same as Pyodide 314). --check compares the tables from the
# upstream modules with the file and that this Python has the file's Unicode version (seconds); --check-all also
# recomputes the Unicode facts (about a minute).
import json
import os
import re
import sys
import unicodedata

W = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [W + "/.work/upstream/src"]
os.environ.setdefault("TINY_VOCA_ESPEAK", "wasm")

from tiny_voca import text as T, spell_de as S, respell_de as R, expressive_de as E, textsplit as X, text_de as D  # noqa: E402

OUT = W + "/src/text/tables.json"


def fail(message):
    print("build_text_tables: " + message, file=sys.stderr)
    sys.exit(1)


def pairs(d):
    return [[k, list(v) if isinstance(v, tuple) else v] for k, v in d.items()]


def ranges(predicate):
    out, start = [], None
    for cp in range(0x110001):
        inside = cp < 0x110000 and predicate(cp)
        if inside and start is None:
            start = cp
        elif not inside and start is not None:
            out += [start, cp - 1]
            start = None
    return out


def delta(flat):
    """[lo0, hi0, lo1, hi1, ...] as differences to the previous bound (smaller JSON)."""
    out, last = [], 0
    for x in flat:
        out.append(x - last)
        last = x
    return out


def unicode_tables():
    space, word, digit = re.compile(r"\s"), re.compile(r"\w"), re.compile(r"\d")
    for cp in range(0x110000):
        ch = chr(cp)
        if bool(space.fullmatch(ch)) != ch.isspace():
            fail(f"re \\s and str.isspace differ at U+{cp:04X}")
        if bool(word.fullmatch(ch)) != (ch.isalnum() or ch == "_"):
            fail(f"re \\w and str.isalnum differ at U+{cp:04X}")
        if bool(digit.fullmatch(ch)) != ch.isdecimal():
            fail(f"re \\d and str.isdecimal differ at U+{cp:04X}")
    # \w \s \d and their negations do not change under re.IGNORECASE (pyre.ts relies on it)
    for escape in ("w", "W", "s", "S", "d", "D"):
        plain, folded = re.compile(f"[\\{escape}]"), re.compile(f"[\\{escape}]", re.IGNORECASE)
        bare, bare_folded = re.compile(f"\\{escape}"), re.compile(f"\\{escape}", re.IGNORECASE)
        for cp in range(0x110000):
            ch = chr(cp)
            want = bool(plain.fullmatch(ch))
            if bool(folded.fullmatch(ch)) != want or bool(bare.fullmatch(ch)) != want or bool(bare_folded.fullmatch(ch)) != want:
                fail(f"\\{escape} changes under IGNORECASE at U+{cp:04X}")
    decimal_starts = [cp for cp in range(0x110000) if unicodedata.decimal(chr(cp), -1) == 0]
    for start in decimal_starts:
        if any(unicodedata.decimal(chr(start + i), -1) != i for i in range(10)):
            fail(f"decimal digits from U+{start:04X} are not ten in a row")
    if len(decimal_starts) * 10 != sum(1 for cp in range(0x110000) if chr(cp).isdecimal()):
        fail("decimal digits outside the runs of ten")
    # re.IGNORECASE: every code point that matches a literal below U+0100 (the case-insensitive patterns of the front
    # end use ASCII and äöüß only; pyre.ts refuses other literals under IGNORECASE)
    domain = 0x100
    any_low = re.compile("[\\x00-\\xff]", re.IGNORECASE)
    candidates = [cp for cp in range(0x110000) if any_low.fullmatch(chr(cp))]
    ignore_case = {}
    for cp in range(domain):
        literal = re.compile(re.escape(chr(cp)), re.IGNORECASE)
        same = [x for x in candidates if literal.fullmatch(chr(x))]
        if same != [cp]:
            ignore_case[str(cp)] = same
    return {
        "python": sys.version.split()[0],
        "version": unicodedata.unidata_version,
        "space": delta(ranges(lambda cp: chr(cp).isspace())),
        "alpha": delta(ranges(lambda cp: chr(cp).isalpha())),
        "word": delta(ranges(lambda cp: chr(cp).isalnum() or cp == 0x5F)),
        "digit": delta(ranges(lambda cp: chr(cp).isdigit())),
        "upper": delta(ranges(lambda cp: chr(cp).isupper())),
        "printable": delta(ranges(lambda cp: chr(cp).isprintable())),
        "format": delta(ranges(lambda cp: unicodedata.category(chr(cp)) == "Cf")),
        "combining": delta(ranges(lambda cp: unicodedata.combining(chr(cp)) != 0)),
        "unassigned": delta(ranges(lambda cp: unicodedata.category(chr(cp)) == "Cn")),
        "decimalStarts": decimal_starts,
        "ignoreCaseDomain": domain,
        "ignoreCase": ignore_case,
    }


def tables(with_unicode=True):
    if T.frontend() != "de":
        fail("the upstream front end is not the German one")
    T.set_de_revision(3)
    return {
        "_about": "Tables of tiny-voca-de v0.2.0's German text stage (Apache-2.0, see NOTICE), made by "
                  "tools/build_text_tables.py from the upstream modules; unicode: Python's character facts.",
        "unicode": unicode_tables() if with_unicode else None,
        "text": {
            "fingerprint3": T.frontend_fingerprint(),
            "specials": list(T.SPECIALS),
            "punctuation": list(T.PUNCTUATION),
            "consonants": list(T.CONSONANTS),
            "vowels": list(T.VOWELS),
            "fallback": pairs(T.FALLBACK),
            "quotes": [[chr(k), v] for k, v in T._QUOTES.items()],
            "abbreviations": sorted(T.ABBREVIATIONS),
            "stressMarks": pairs(T.STRESS_MARKS),
            "separator": T.SEPARATOR,
            "espeakBuild": D.ESPEAK_BUILD,
            "espeakFlags": D.ESPEAK_FLAGS,
        },
        "spell": {
            "version": S.VERSION,
            "ones": S.ONES, "tens": S.TENS, "large": [list(x) for x in S.LARGE],
            "months": S.MONTHS, "monthShort": pairs(S.MONTH_SHORT),
            "abbreviations": [list(x) for x in S.ABBREVIATIONS],
            "codes": pairs(S.CODES), "units": pairs(S.UNITS), "singular": pairs(S.SINGULAR), "symbols": pairs(S.SYMBOLS),
            "gender": pairs(S.GENDER), "strong": pairs(S.STRONG),
            "ordinalEn": sorted(S.ORDINAL_EN), "ordinalE": sorted(S.ORDINAL_E), "starters": sorted(S.STARTERS),
            "prepositions": sorted(S.PREPOSITIONS),
        },
        "respell": {
            "version": R.VERSION,
            "secondParts": R.SECOND_PARTS, "notCompounds": sorted(R.NOT_COMPOUNDS), "notInside": list(R.NOT_INSIDE),
            "denglisch": pairs(R.DENGLISCH), "phraseOnly": sorted(R._PHRASE_ONLY), "germanWords": sorted(R._GERMAN_WORDS),
            "endings": list(R._ENDINGS), "endingPhonemes": pairs(R._ENDING_PHONEMES),
            "participleOnly": list(R._PARTICIPLE_ONLY), "heads": list(R._HEADS),
            "interjections": [list(x) for x in R.INTERJECTIONS], "laugh": pairs(R._LAUGH),
            "devoiced": pairs(R._DEVOICED), "voiceless": sorted(R._VOICELESS),
        },
        "expressive": {
            "version": E.VERSION, "styles": list(E.STYLES), "paralinguistics": list(E.PARALINGUISTICS),
            "enabled": list(E.ENABLED_PARALINGUISTICS),
            "fixes": [[p.pattern, bool(p.flags & re.IGNORECASE), repl] for p, repl in E._PRONUNCIATION_FIXES],
            "styleAliases": pairs(E.STYLE_ALIASES), "paralinguisticAliases": pairs(E.PARALINGUISTIC_ALIASES),
        },
        "textsplit": {"joining": sorted(X._JOINING_DE), "closing": X._CLOSING},
    }


def main():
    if "--check" in sys.argv:
        stored = json.load(open(OUT, encoding="utf-8"))
        fresh = tables(with_unicode=False)
        if {k: v for k, v in stored.items() if k != "unicode"} != {k: v for k, v in fresh.items() if k != "unicode"}:
            fail(f"{OUT} differs from the upstream modules; run tools/build_text_tables.py")
        if (stored["unicode"]["python"].rsplit(".", 1)[0], stored["unicode"]["version"]) != \
                (sys.version.split()[0].rsplit(".", 1)[0], unicodedata.unidata_version):
            fail(f"{OUT} has the character facts of Python {stored['unicode']['python']} (Unicode {stored['unicode']['version']})")
        print("tables.json matches the upstream modules")
        return
    data = json.dumps(tables(), ensure_ascii=False, separators=(",", ":")) + "\n"
    if "--check-all" in sys.argv:
        if open(OUT, encoding="utf-8").read() != data:
            fail(f"{OUT} differs from the upstream modules; run tools/build_text_tables.py")
        print("tables.json matches the upstream modules")
        return
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(data)
    print(f"wrote {OUT} ({len(data.encode())} bytes; Python {sys.version.split()[0]}, Unicode {unicodedata.unidata_version})")


if __name__ == "__main__":
    main()
