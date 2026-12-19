"""Does the parity corpus reach every rule of the text stage? Runs the native Python reference over corpus.jsonl.

    .work/venv/bin/python -I test/corpus/coverage.py [--jobs 3] [--only cat,cat] [--limit N]

Every input goes through ``voca_front.setup`` / ``voca_front.plan(text, style, meta_json)`` exactly as on the page
(front end revision 3), with the real eSpeak NG WebAssembly build behind it (``TINY_VOCA_ESPEAK=wasm``, Node).
An exception of one input is counted, not fatal. Measured:

1. Line and branch coverage (``coverage`` with ``branch=True``) of the five upstream modules text.py, spell_de.py,
   respell_de.py, expressive_de.py and textsplit.py. Lines that revision 3 in the browser can never reach (English
   front end, ``own``, revisions 1/2, the Node worker, native eSpeak, ``Chunker``, guards the caller rules out) are
   listed apart, each with its reason; everything else that is not hit counts as missed.
2. Hits per table entry: how often each entry of each rule table was really used (replaced, chosen, or, for the
   near-miss tables, really kept from applying). The upstream files are not touched: the modules are instrumented
   at run time (a stand-in for their ``re``, wrappers around compiled patterns, counting copies of the tables,
   wrappers around module functions; all of them give the same results as what they replace).
3. Every entry with 0 hits. Entries that cannot be hit in principle carry their reason in ``EXCEPTIONS`` (or a
   reason computed from the rule itself) and are listed apart.

Writes test/corpus/coverage.json; the run's files (coverage data, worker logs) go to .work/corpus/run/.
eSpeak's replies are kept in .work/corpus/espeak-cache.jsonl (request -> reply, the same build gives the same reply),
so a second run asks eSpeak only what is new; ``--fresh`` asks everything again. A run cut short (time limit) keeps
what it asked and the next run goes on from there.
"""
import argparse
import ast
import json
import os
import re as _re
import subprocess
import sys
import time
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SRC = ROOT / ".work" / "upstream" / "src"
PACKAGE = SRC / "tiny_voca"
META = ROOT / ".work" / "release" / "tiny-voca-de.json"
ESPEAK_JS = ROOT / "node_modules" / "espeak-ng" / "dist" / "espeak-ng.js"
RUN = ROOT / ".work" / "corpus" / "run"
CORPUS = HERE / "corpus.jsonl"
OUT = HERE / "coverage.json"
MODULES = ["text.py", "spell_de.py", "respell_de.py", "expressive_de.py", "textsplit.py"]
MODULE_FILES = [str(PACKAGE / name) for name in MODULES]

# This file is called coverage.py; with -I its directory is not on sys.path, so this is the coverage package.
sys.path[:] = [p for p in sys.path if Path(p or ".").resolve() != HERE]
import coverage  # noqa: E402


# ================================================================================================ instrumentation

class Hits:
    def __init__(self):
        self.tables = defaultdict(Counter)

    def __call__(self, table, key, n=1):
        if n:
            self.tables[table][str(key)] += n


H = Hits()


def _records(real_sub_target, repl, string, count, flags, call):
    """Run a substitution through the real ``re`` and return (result, [(match, replacement), ...])."""
    records = []
    if callable(repl):
        def wrapped(m, repl=repl):
            out = repl(m)
            records.append((m, out))
            return out
        result = call(wrapped)
    else:
        result = call(repl)
        matches = real_sub_target.finditer(string) if hasattr(real_sub_target, "finditer") and not flags else \
            _re.finditer(real_sub_target, string, flags)
        for i, m in enumerate(matches):
            if count and i >= count:
                break
            records.append((m, m.expand(repl)))
    return result, records


class ReProxy:
    """Stands in for the module attribute ``re`` of spell_de, respell_de and text: ``sub`` gives the same result
    as ``re.sub`` and reports every call site (function and line of the caller), its matches and replacements;
    ``named`` observes the matches of a replacement function by its name (spell_de's nested ``month_date`` ...)."""

    def __init__(self, module, observe):
        self._module, self._observe, self.named = module, observe, {}

    def __getattr__(self, name):
        return getattr(_re, name)

    def sub(self, pattern, repl, string, count=0, flags=0):
        frame = sys._getframe(1)
        if frame.f_code.co_name == "_sub":                   # spell_de._sub: the rule is where _sub is called
            frame = frame.f_back
        result, records = _records(pattern, repl, string, count, flags,
                                   lambda r: _re.sub(pattern, r, string, count=count, flags=flags))
        self._observe(self._module, frame, pattern, string, result, records)
        named = self.named.get(getattr(repl, "__name__", None))
        if named:
            for m, out in records:
                named(m, out, string)
        return result


class PatternProxy:
    """Stands in for a compiled pattern held in a module attribute; same results, with a hook per call."""

    def __init__(self, real, on_sub=None, on_match=None, on_split=None):
        self._real, self._on_sub, self._on_match, self._on_split = real, on_sub, on_match, on_split

    def __getattr__(self, name):
        return getattr(self._real, name)

    def sub(self, repl, string, count=0):
        result, records = _records(self._real, repl, string, count, 0,
                                   lambda r: self._real.sub(r, string, count=count))
        if self._on_sub:
            self._on_sub(string, result, records, repl)
        return result

    def match(self, string, *args):
        m = self._real.match(string, *args)
        if self._on_match:
            self._on_match(string, m)
        return m

    def search(self, string, *args):
        m = self._real.search(string, *args)
        if self._on_match:
            self._on_match(string, m)
        return m

    def split(self, string, maxsplit=0):
        parts = self._real.split(string, maxsplit=maxsplit)
        if self._on_split:
            self._on_split(string, parts)
        return parts


class CountingDict(dict):
    """A copy of a table dict that reports every successful lookup (``[]`` and ``get``) with the caller's frame."""

    def __init__(self, data, observe):
        super().__init__(data)
        self._observe = observe

    def __getitem__(self, key):
        value = super().__getitem__(key)
        self._observe(key, sys._getframe(1))
        return value

    def get(self, key, default=None):
        if super().__contains__(key):
            self._observe(key, sys._getframe(1))
        return super().get(key, default)


class CountingSet(set):
    """A copy of a table set that reports every membership test that finds its key, with the caller's frame."""

    def __init__(self, data, observe):
        super().__init__(data)
        self._observe = observe

    def __contains__(self, key):
        found = super().__contains__(key)
        if found:
            self._observe(key, sys._getframe(1))
        return found


SHARED_LINES = set()      # (function, line) with more than one re.sub call: their sites carry the pattern too


def site_key(function, line, pattern):
    key = f"{function}:{line}"
    return f"{key} {pattern}" if (function, line) in SHARED_LINES and isinstance(pattern, str) else key


def call_sites(path, functions, names=("sub",), plain=("_sub",)):
    """(function, line) of every ``re.sub(...)``/``_sub(...)`` call inside the named top-level functions, with the
    source of its pattern: the rules a module applies with regular expressions."""
    source = Path(path).read_text(encoding="utf-8")
    found = []
    for node in ast.parse(source).body:
        if isinstance(node, ast.FunctionDef) and node.name in functions:
            for call in ast.walk(node):
                if not isinstance(call, ast.Call):
                    continue
                f = call.func
                if (isinstance(f, ast.Attribute) and f.attr in names and isinstance(f.value, ast.Name)
                        and f.value.id == "re") or (isinstance(f, ast.Name) and f.id in plain):
                    # nested functions report their own name as the caller
                    owner = node.name
                    for inner in ast.walk(node):
                        if (isinstance(inner, ast.FunctionDef) and inner is not node
                                and inner.lineno <= call.lineno <= inner.end_lineno):
                            owner = inner.name
                    found.append((owner, call.lineno, call.args[0]))
    lines = Counter((owner, line) for owner, line, _ in found)
    SHARED_LINES.update(k for k, n in lines.items() if n > 1)
    sites = {}
    for owner, line, arg in found:
        constant = arg.value if isinstance(arg, ast.Constant) else None
        sites[site_key(owner, line, constant)] = (ast.get_source_segment(source, arg) or "?")[:60]
    return sites


def instrument(F):
    """Install the instruments on the upstream modules as voca_front uses them. Returns the expected keys of every
    table (the denominator of the hit report)."""
    from tiny_voca import expressive_de as E, respell_de as R, spell_de as S, text as X, textsplit as T

    expected = {}

    # ---- generic rule counters: every re.sub call site, counted when its replacement changed the text
    def observe_rule(module, frame, pattern, string, result, records):
        site = site_key(frame.f_code.co_name, frame.f_lineno, pattern)
        changed = sum(1 for m, out in records if out != m[0])
        H(f"{module}.rule", site, changed)
        hook = RULE_HOOKS.get((module, frame.f_code.co_name))
        if hook:
            hook(frame, pattern, string, result, records)

    RULE_HOOKS = {}
    for module, mod, functions in (("spell", S, ("spell_de",)), ("respell", R, ("respell", "_denglisch_part")),
                                   ("text", X, ("normalize_text", "_phonemize_de_v2_pieces"))):
        mod.re = ReProxy(module, observe_rule)
        expected[f"{module}.rule"] = call_sites(mod.__file__, functions)

    # ---- spell_de
    abbreviations = [short for short, _ in S.ABBREVIATIONS]
    expected["spell.ABBREVIATIONS"] = expected["spell.ABBREVIATIONS.end"] = abbreviations
    expected["spell.ABBREVIATIONS.blocked"] = abbreviations
    expected["spell.CODES"] = expected["spell.CODES.blocked"] = list(S.CODES)

    def spell_hook(frame, pattern, string, result, records):
        local = frame.f_locals
        line_source = LINES["spell_de.py"][frame.f_lineno - 1]
        if "short" in local and "re.escape(short)" in line_source:
            short = local["short"]
            done = [(m, out) for m, out in records if out != m[0]]
            H("spell.ABBREVIATIONS", short, len(done))
            H("spell.ABBREVIATIONS.end", short, sum(1 for m, out in done if out.endswith(".")))
            H("spell.ABBREVIATIONS.blocked", short, max(0, string.count(short) - len(done)))
        elif "code" in local and "re.escape(code)" in line_source:
            code = local["code"]
            H("spell.CODES", code, len(records))
            H("spell.CODES.blocked", code, max(0, string.count(code) - len(records)))
        elif "[-−]" in line_source:                        # negative numbers; SYMBOLS are replaced right after
            for m, _ in records:
                H("spell.negative", m[0][len(m[1])])
            for symbol in S.SYMBOLS:
                H("spell.SYMBOLS", symbol, result.count(symbol))
        elif "unit" in line_source and "units" in line_source:
            # near misses: a unit glued to a letter after it is no unit
            units = "|".join(sorted(map(_re.escape, S.UNITS), key=len, reverse=True))
            for m in _re.finditer(rf"((?:\d+,)?\d+)\s?({units})(?=[\wÄÖÜäöüß])", string):
                H("spell.UNITS.blocked", m[2])
    RULE_HOOKS[("spell", "spell_de")] = spell_hook

    months_before = {"am", "bis", "seit", "vom", "ab", "zum", "im"} | set(S.PREPOSITIONS)
    articles = {"der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "jeden"}

    def month_date(m, out, string):
        H("spell.MONTH_SHORT", m[3])
        H("spell.month_date.day", int(m[2]))
        before = (m[1] or "").split()
        last = before[-1].lower() if before else ""
        if not before:
            kind = "Satzanfang" if m.start() == 0 or not string[:m.start()].strip() else "anderes Wort"
        elif last.endswith(","):
            kind = "Komma"
        elif last in months_before:
            kind = "Präposition"
        elif last in articles:
            kind = "Artikel"
        else:
            kind = "anderes Wort"
        H("spell.month_date.before", kind)

    def numeric_date(m, out, string):
        if out == m[0]:
            H("spell.numeric_date", "ungültig")
            return
        H("spell.numeric_date", "gültig")
        H("spell.numeric_date.month", int(m[3]))
        H("spell.numeric_date", {None: "ohne Jahr", 2: "Jahr zweistellig", 4: "Jahr vierstellig"}[
            len(m[4]) if m[4] else None])

    def clock(m, out, string):
        hours, minutes = int(m[1]), int(m[2])
        if out == m[0]:
            H("spell.clock", "Stunde > 24" if hours > 24 else "Minute > 59")
            return
        H("spell.clock", "gültig")
        H("spell.clock", "24 Uhr" if hours == 24 else "volle Stunde" if minutes == 0 else "mit Minuten")
        tail = m[0][len(m[1]) + 1 + len(m[2]):]
        H("spell.clock", "mit Uhr" if tail.startswith(" ") else "Uhr ohne Leerzeichen" if tail else "ohne Uhr")

    def money(m, out, string):
        H("spell.money", m[3])
        H("spell.money", ",-" if m[2] == "-" else "Cent 00" if not m[2].strip("0") else "Cent")

    def unit(m, out, string):
        H("spell.UNITS", m[2])
        if m[1] == "1":
            H("spell.UNITS.one", m[2])
            if S.UNITS[m[2]] in S.SINGULAR:
                H("spell.SINGULAR.unit", S.UNITS[m[2]])
        if "," in m[1]:
            H("spell.UNITS.decimal", m[2])
        if m[0] == m[1] + m[2]:
            H("spell.UNITS.attached", m[2])

    def decade(m, out, string):
        H("spell.decade", "mit Jahre" if m[2] else "Jahrhundert (ab 100)" if int(m[1]) >= 100 else "unter 100")

    def ordinal_word(m, out, string):
        noun, joint = m[4], m[3]
        if out == m[0]:
            if noun in S.STARTERS and "-" not in joint:
                H("spell.STARTERS", noun)
            return
        if joint.strip(" ").startswith("-"):
            H("spell.ordinal_word", "Bindestrich")
            if noun in S.STARTERS:
                H("spell.STARTERS.hyphen", noun)
        else:
            H("spell.ordinal_word", "Endung " + _re.search(r"(e[nrs]?) \S+$", out)[1])

    # spell_de's nested replacement functions, observed by name through the ReProxy
    S.re.named.update({"month_date": month_date, "numeric_date": numeric_date, "clock": clock, "money": money,
                       "unit": unit, "decade": decade, "ordinal_word": ordinal_word})

    expected["spell.MONTH_SHORT"] = list(S.MONTH_SHORT)
    expected["spell.month_date.day"] = [0, 1, 3, 7, 8, 13, 19, 20, 31, 32]
    expected["spell.month_date.before"] = ["Satzanfang", "Präposition", "Artikel", "Komma", "anderes Wort"]
    expected["spell.numeric_date"] = ["gültig", "ungültig", "ohne Jahr", "Jahr zweistellig", "Jahr vierstellig"]
    expected["spell.numeric_date.month"] = list(range(1, 13))
    expected["spell.clock"] = ["gültig", "Stunde > 24", "Minute > 59", "24 Uhr", "volle Stunde", "mit Minuten",
                               "mit Uhr", "Uhr ohne Leerzeichen", "ohne Uhr"]
    expected["spell.money"] = ["€", "$", "£", "Cent", "Cent 00", ",-"]
    for table in ("spell.UNITS", "spell.UNITS.one", "spell.UNITS.decimal", "spell.UNITS.attached",
                  "spell.UNITS.blocked"):
        expected[table] = list(S.UNITS)
    expected["spell.SINGULAR.unit"] = expected["spell.SINGULAR.number"] = list(S.SINGULAR)
    expected["spell.SYMBOLS"] = list(S.SYMBOLS)
    expected["spell.negative"] = ["-", "−"]
    expected["spell.decade"] = ["mit Jahre", "Jahrhundert (ab 100)", "unter 100"]
    expected["spell.STARTERS"] = sorted(S.STARTERS)
    expected["spell.ordinal_word"] = ["Endung en", "Endung e", "Endung er", "Endung es", "Bindestrich"]

    # _ending: which table decided the ending of an ordinal
    ein_words = ["ein", "kein", "mein", "dein", "sein", "ihr", "unser", "euer"]
    real_ending = S._ending

    def ending(before, noun):
        result = real_ending(before, noun)
        words = before.split()
        last = words[-1].lower() if words else ""
        caller = sys._getframe(1).f_code.co_name
        if last in S.ORDINAL_EN:
            H("spell.ORDINAL_EN", last)
        elif last == "der":
            prep = len(words) > 1 and words[-2].lower() in S.PREPOSITIONS
            H("spell.der", "mit Präposition" if prep else "ohne Präposition")
            if prep:
                H("spell.PREPOSITIONS.der", words[-2].lower())
        elif last in S.ORDINAL_E:
            H("spell.ORDINAL_E", last)
        elif last in ein_words:
            H("spell.EIN_WORDS", last)
            if noun in S.GENDER and caller != "_date_ending":
                H("spell.GENDER.ein", noun)
            if S.GENDER.get(noun) != "f":
                H("spell.STRONG", S.GENDER.get(noun, "m"))
        else:
            if noun in S.GENDER and caller != "_date_ending":
                H("spell.GENDER.bare", noun)
            if S.GENDER.get(noun):
                H("spell.STRONG", S.GENDER[noun])
        return result
    S._ending = ending

    real_date_ending = S._date_ending

    def date_ending(before):
        words = before.split()
        last = words[-1].lower().rstrip(",") if words else ""
        if last in S.PREPOSITIONS:
            H("spell.PREPOSITIONS.date", last)
        return real_date_ending(before)
    S._date_ending = date_ending

    real_number = S._number

    def number(text, following=""):
        try:
            result = real_number(text, following)
        except ValueError:
            H("spell.number", "ValueError (mehr als 4300 Ziffern)")
            raise
        noun = following.strip().split(" ")[0].rstrip(".,;:!?") if following.strip() else ""
        if len(text) > 1 and text.startswith("0"):
            H("spell.number", "führende Null")
        elif result in ("ein", "eine"):
            H("spell.number", result)
            single = S.SINGULAR.get(noun, noun)
            if single in S.GENDER:
                H("spell.GENDER.one", single)
            if noun in S.SINGULAR:
                H("spell.SINGULAR.number", noun)
        elif 1100 <= int(text) <= 1999 and result == S.year(int(text)) and result != S.cardinal(int(text)):
            H("spell.number", "Jahr")
        else:
            H("spell.number", "Kardinalzahl")
        return result
    S._number = number
    expected["spell.ORDINAL_EN"] = sorted(S.ORDINAL_EN)
    expected["spell.ORDINAL_E"] = sorted(S.ORDINAL_E)
    expected["spell.der"] = ["mit Präposition", "ohne Präposition"]
    expected["spell.PREPOSITIONS.der"] = expected["spell.PREPOSITIONS.date"] = sorted(S.PREPOSITIONS)
    expected["spell.EIN_WORDS"] = ein_words
    expected["spell.GENDER.ein"] = expected["spell.GENDER.bare"] = expected["spell.GENDER.one"] = list(S.GENDER)
    expected["spell.STRONG"] = list(S.STRONG)
    expected["spell.number"] = ["führende Null", "ein", "eine", "Jahr", "Kardinalzahl",
                                "ValueError (mehr als 4300 Ziffern)"]

    real_spell = S.spell_de

    def spell_de(text):
        H("spell.nbsp", "U+00A0", text.count("\u00a0"))
        H("spell.nbsp", "U+202F", text.count("\u202f"))
        return real_spell(text)
    S.spell_de = spell_de
    expected["spell.nbsp"] = ["U+00A0", "U+202F"]

    # ---- respell_de
    stem_re, particle_re, doubled_re = R._STEM_RE, R._PARTICLE_RE, R._DOUBLED_RE
    german_words, phrase_only = frozenset(R._GERMAN_WORDS), frozenset(R._PHRASE_ONLY)
    calls = []                                       # one record per running _denglisch_part call

    def dengl_lookup(key, frame):
        H("respell.DENGLISCH", key)
        code, local = frame.f_code.co_name, frame.f_locals
        if code == "denglisch":
            H("respell.DENGLISCH.path", "hyphen_plural" if local.get("plural") else "hyphen_whole")
            return
        if code != "_denglisch_part":
            return
        m = local.get("m", None) if "m" in local else "unbound"
        if m == "unbound":
            H("respell.DENGLISCH.path", "compound")
            H("respell._HEADS", key)
        elif m is None:
            H("respell.DENGLISCH.path", "silent_e")
            e = local["e"]
            H("respell._SILENT_E", e[1].lower())
        elif m.re is particle_re:
            H("respell.DENGLISCH.path", "particle")
            H("respell.particle", m[1].lower())
            H("respell.particle.ending", m[3].lower())
        elif m.re is stem_re:
            H("respell.DENGLISCH.path", "stem")
            ending = (m[3] or "").lower()
            H("respell._ENDINGS", ending or "(keine)")
            if key in phrase_only:
                H("respell._PHRASE_ONLY.respelled", key)
            if ending in R._PARTICIPLE_ONLY:
                H("respell._PARTICIPLE_ONLY.ge", ending)
            if calls:
                calls[-1]["respelled"] = True
    R.DENGLISCH = CountingDict(R.DENGLISCH, dengl_lookup)
    R._ENDING_PHONEMES = CountingDict(R._ENDING_PHONEMES, lambda key, frame: H("respell._ENDING_PHONEMES",
                                                                              key or "(keine)"))
    R._GERMAN_WORDS = CountingSet(R._GERMAN_WORDS, lambda key, frame: H("respell._GERMAN_WORDS", key))
    R._LAUGH = CountingDict(R._LAUGH, lambda key, frame: H("respell._LAUGH", key))

    real_part = R._denglisch_part

    def denglisch_part(part, english_context):
        calls.append({})
        try:
            result = real_part(part, english_context)
        finally:
            record = calls.pop()
        lower = part.lower()
        d = doubled_re.match(part)
        if d and d[3].lower() == d[2][-1:].lower() and not stem_re.match(part) and lower not in german_words:
            H("respell.doubled", d[3].lower())
            H("respell.doubled.ending", d[4].lower())
            part = part[:d.start(3)] + part[d.end(3):]
        m = stem_re.match(part)
        if m and not record.get("respelled") and part.lower() not in german_words:
            stem, ending = m[2].lower(), (m[3] or "").lower()
            if stem in phrase_only and (m[1] or ending or not english_context):
                H("respell._PHRASE_ONLY.kept", stem)
            elif ending in R._PARTICIPLE_ONLY and not m[1]:
                H("respell._PARTICIPLE_ONLY.blocked", ending)
        return result
    R._denglisch_part = denglisch_part

    def compound_sub(string, result, records, repl):
        for m, out in records:
            word, second = m[0], m[2]
            lower = word.lower()
            H("respell.SECOND_PARTS.matched", second)
            if out != word:
                H("respell.SECOND_PARTS.split", second)
            elif lower in R.NOT_COMPOUNDS:
                H("respell.NOT_COMPOUNDS", lower)
            elif any(piece in lower for piece in R.NOT_INSIDE):
                H("respell.NOT_INSIDE", next(piece for piece in R.NOT_INSIDE if piece in lower))
            else:
                H("respell.SECOND_PARTS.espeak_ok", second)
            if lower[:2] in ("st", "sp") and lower not in R.NOT_COMPOUNDS \
                    and not any(piece in lower for piece in R.NOT_INSIDE):
                H("respell.compound.st_sp", lower[:2])
    R._COMPOUND = PatternProxy(R._COMPOUND, on_sub=compound_sub)

    def interjection(source):
        return lambda string, result, records, repl: H("respell.INTERJECTIONS", source, len(records))
    R._INTERJECTION_RE = [(PatternProxy(p, on_sub=interjection(src)), said)
                          for (p, said), (src, _) in zip(R._INTERJECTION_RE, R.INTERJECTIONS)]

    expected["respell.DENGLISCH"] = list(R.DENGLISCH)
    expected["respell.DENGLISCH.path"] = ["stem", "particle", "silent_e", "compound", "hyphen_whole", "hyphen_plural"]
    expected["respell._ENDINGS"] = [e or "(keine)" for e in R._ENDINGS]
    expected["respell._ENDING_PHONEMES"] = [e or "(keine)" for e in R._ENDING_PHONEMES]
    expected["respell._PHRASE_ONLY.respelled"] = expected["respell._PHRASE_ONLY.kept"] = sorted(R._PHRASE_ONLY)
    expected["respell._GERMAN_WORDS"] = sorted(german_words)
    expected["respell._PARTICIPLE_ONLY.ge"] = expected["respell._PARTICIPLE_ONLY.blocked"] = list(R._PARTICIPLE_ONLY)
    expected["respell._HEADS"] = list(R._HEADS)
    expected["respell.particle"] = ["up", "down", "ein", "aus", "an", "ab"]
    expected["respell.particle.ending"] = ["t", "et", "d"]
    expected["respell._SILENT_E"] = sorted(R._SILENT_E)
    expected["respell.doubled"] = list("bdgkmnpt")
    expected["respell.doubled.ending"] = ["en", "et", "est", "t", "st", "te", "ten", "er", "ern", "e"]
    expected["respell.SECOND_PARTS.split"] = list(dict.fromkeys(R.SECOND_PARTS))
    expected["respell.NOT_COMPOUNDS"] = sorted(R.NOT_COMPOUNDS)
    expected["respell.NOT_INSIDE"] = list(R.NOT_INSIDE)
    expected["respell.compound.st_sp"] = ["st", "sp"]
    expected["respell.INTERJECTIONS"] = [p for p, _ in R.INTERJECTIONS]
    expected["respell._LAUGH"] = list(R._LAUGH)

    # ---- expressive_de
    def fix(label):
        return lambda string, result, records, repl: H("expressive._PRONUNCIATION_FIXES", label, len(records))

    def fix_label(p):
        return p.pattern + (" (i)" if p.flags & _re.IGNORECASE else "")
    expected["expressive._PRONUNCIATION_FIXES"] = [fix_label(p) for p, _ in E._PRONUNCIATION_FIXES]
    E._PRONUNCIATION_FIXES = tuple((PatternProxy(p, on_sub=fix(fix_label(p))), said)
                                   for p, said in E._PRONUNCIATION_FIXES)

    def tag_sub(string, result, records, repl):
        where = getattr(repl, "__qualname__", "")
        for m, out in records:
            raw = (m.group(2) or m.group(3) or m.group(4) or "").strip().lower()
            form = "<>" if m.group(2) else "[]" if m.group(3) else "()"
            if where.startswith("extract_style"):
                if out == " ":
                    H("expressive.STYLE_ALIASES" + form, raw)
            elif where.startswith("extract_paralinguistic_placeholders"):
                token = E.PARALINGUISTIC_ALIASES.get(raw)
                if token is None:
                    H("expressive.tag", "unbekannt, bleibt Text")
                    continue
                H("expressive.PARALINGUISTIC_ALIASES" + form, raw)
                H("expressive.PARALINGUISTICS." + ("enabled" if "\ue003" in out else "disabled"), token)
    E._TAG_RE = PatternProxy(E._TAG_RE, on_sub=tag_sub)
    for table in (E.STYLE_ALIASES, E.PARALINGUISTIC_ALIASES):
        name = "expressive.STYLE_ALIASES" if table is E.STYLE_ALIASES else "expressive.PARALINGUISTIC_ALIASES"
        for form in ("[]", "()", "<>"):
            expected[name + form] = list(table)
    expected["expressive.PARALINGUISTICS.enabled"] = list(E.ENABLED_PARALINGUISTICS)
    expected["expressive.PARALINGUISTICS.disabled"] = [p for p in E.PARALINGUISTICS
                                                       if p not in E.ENABLED_PARALINGUISTIC_SET]
    expected["voca_front.style"] = list(E.STYLES) + [a for a in E.STYLE_ALIASES if a not in E.STYLES] + ["ungültig"]

    # ---- textsplit
    alternatives = _re.search(r"\(\?:((?:[a-zäöü]+\|)+)\[a-zäöü\]\)", T._NOT_AN_END_DE.pattern)[1].rstrip("|")
    expected["textsplit._NOT_AN_END_DE"] = alternatives.split("|") + ["[a-zäöü]", r"\d"]

    def not_an_end(string, m):
        if m:
            word = m[0][:-1].lower()
            H("textsplit._NOT_AN_END_DE", r"\d" if word.isdigit() else "[a-zäöü]" if len(word) == 1 else word)
    T._NOT_AN_END_DE = PatternProxy(T._NOT_AN_END_DE, on_match=not_an_end)

    def sentence_end(string, parts):
        for m in T._SENTENCE_END._real.finditer(string):
            before, after = string[:m.start()], string[m.end():]
            if before[-1] in ".!?…":
                H("textsplit._SENTENCE_END", "Zeichen " + before[-1])
            else:
                H("textsplit._SENTENCE_END", "Zeichen " + before[-2])
                H("textsplit._SENTENCE_END", "schließend " + before[-1])
            first = after[0]
            if first in "\"'(\\[„»":
                H("textsplit._SENTENCE_END", "öffnend " + first)
                first = after[1]
            H("textsplit._SENTENCE_END", "dann Ziffer" if first.isdigit() else
              "dann Umlaut" if first in "ÄÖÜ" else "dann Großbuchstabe")
    T._SENTENCE_END = PatternProxy(T._SENTENCE_END, on_split=sentence_end)
    expected["textsplit._SENTENCE_END"] = (["Zeichen " + c for c in ".!?…"] + ["schließend " + c for c in "\"')]“»"]
                                           + ["öffnend " + c for c in "\"'([„»"]
                                           + ["dann Großbuchstabe", "dann Umlaut", "dann Ziffer"])

    answers = []
    body = _re.fullmatch(r"\(\?i\)\^\(\(\?:(.*)\)\),", T._ANSWERS_DE)[1]
    for alternative in body.split("|"):
        forms = [""]
        for piece in _re.findall(r"\(\?:[^)]*\)\?|.\?|.", alternative):
            if piece.endswith("?"):
                optional = piece[3:-2] if piece.startswith("(?:") else piece[:-1]
                forms = [f + extra for f in forms for extra in ("", optional)]
            else:
                forms = [f + piece for f in forms]
        answers += forms

    def reply(string, found):
        if found is None:
            return
        answer, word = found[1].lower(), found[2].lower()
        if word in T._JOINING_DE:
            H("textsplit._ANSWERS_DE.joined", answer)
            H("textsplit._JOINING_DE", word)
        else:
            H("textsplit._ANSWERS_DE.split", answer)
    T._REPLY_DE = PatternProxy(T._REPLY_DE, on_match=reply)
    T._REPLY_OPEN_DE = PatternProxy(T._REPLY_OPEN_DE, on_match=lambda s, m: m and H("textsplit.reply", "wait"))
    expected["textsplit._ANSWERS_DE.split"] = expected["textsplit._ANSWERS_DE.joined"] = answers
    expected["textsplit._JOINING_DE"] = sorted(T._JOINING_DE)
    expected["textsplit.reply"] = ["wait"]

    def space_sub(string, result, records, repl):
        for m, _ in records:
            for char in m[0]:
                H("textsplit._SPACE", f"U+{ord(char):04X}")
    T._SPACE = PatternProxy(T._SPACE, on_sub=space_sub)
    expected["textsplit._SPACE"] = [f"U+{i:04X}" for i in range(0x110000) if chr(i).isspace()] + ["U+FEFF"]

    real_finished, real_shorter = F.finished, F.shorter

    def finished(text):
        out = real_finished(text)
        H("textsplit.finished", "leer" if not T._TEXT_END.sub("", text) else
          "unverändert" if out == text else "Punkt ergänzt")
        return out

    def shorter(text):
        out = real_shorter(text)
        H("textsplit.shorter", "ein Wort" if not out else
          "Teilsätze" if len(T._CLAUSE_END.split(text)) > 1 else "Hälften")
        return out
    F.finished, F.shorter = finished, shorter
    expected["textsplit.finished"] = ["Punkt ergänzt", "unverändert", "leer"]
    expected["textsplit.shorter"] = ["Teilsätze", "Hälften", "ein Wort"]

    # ---- text.py
    quotes = {chr(k) for k in X._QUOTES}
    real_normalize = X.normalize_text

    def normalize_text(text):
        nfkc = unicodedata.normalize("NFKC", text)
        if nfkc != text:
            H("text.normalize", "NFKC ändert den Text")
        for char in nfkc:
            if char in quotes:
                H("text._QUOTES", char)
        return real_normalize(text)
    X.normalize_text = normalize_text
    expected["text._QUOTES"] = sorted(quotes)

    X.ABBREVIATIONS = CountingSet(X.ABBREVIATIONS, lambda key, frame: H("text.ABBREVIATIONS", key))
    expected["text.ABBREVIATIONS"] = sorted(X.ABBREVIATIONS)
    real_chunks = X.chunks

    def chunks(text):
        out = list(real_chunks(text))
        for i, char in enumerate(text):
            if char not in X._PUNCTUATION_CHARS:
                continue
            previous, following = text[i - 1] if i else "", text[i + 1] if i + 1 < len(text) else ""
            if char == "'" and previous.isalnum() and following.isalnum():
                H("text.chunks", "Apostroph im Wort")
            elif char in ".,:" and previous.isdigit() and following.isdigit():
                H("text.chunks", f"Ziffer{char}Ziffer")
            elif char == "." and previous.isalpha() and following.isalpha():
                H("text.chunks", "Buchstabe.Buchstabe")
        return iter(out)
    X.chunks = chunks
    expected["text.chunks"] = ["Apostroph im Wort", "Ziffer.Ziffer", "Ziffer,Ziffer", "Ziffer:Ziffer",
                               "Buchstabe.Buchstabe"]
    X.FALLBACK = CountingDict(X.FALLBACK, lambda key, frame: H("text.FALLBACK (info)", key))
    real_canonical = X.canonical

    def canonical(phone):
        out = real_canonical(phone)
        if out is None:
            H("text.UNK (info)", phone)
        return out
    X.canonical = canonical
    return expected


# ================================================================================================ exceptions

# Entries that cannot be hit, with the reason. Reasons computed from the rules themselves are added in ``excepted``.
EXCEPTIONS = {
    "spell.nbsp": {
        "U+00A0": "textsplit.sentences ersetzt alle Leerzeichen (_SPACE) und normalize_text wendet NFKC an, beides "
                  "vor spell_de: das Zeichen kommt dort nie an",
        "U+202F": "wie U+00A0 (NFKC macht daraus ein Leerzeichen, _SPACE vorher schon)",
    },
}


def excepted(table, key, expected_keys):
    """The reason why ``key`` of ``table`` can never be hit, or None."""
    from tiny_voca import respell_de as R
    reason = EXCEPTIONS.get(table, {}).get(str(key))
    if reason:
        return reason
    if table == "respell.NOT_COMPOUNDS":
        word = str(key)
        if not R._COMPOUND.fullmatch(word) and not R._COMPOUND.fullmatch(word[:1].upper() + word[1:]):
            return ("passt nicht auf das Kompositum-Muster _COMPOUND (kein Zweitglied aus SECOND_PARTS nach "
                    "mindestens drei Buchstaben): split() wird für dieses Wort nie aufgerufen")
    if table == "text._QUOTES" and unicodedata.normalize("NFKC", str(key)) != str(key):
        return (f"normalize_text wendet NFKC vor der Übersetzungstabelle an; NFKC macht aus U+{ord(str(key)):04X} "
                f"{unicodedata.normalize('NFKC', str(key))!r}, das Zeichen erreicht _QUOTES nie")
    if table.endswith("<>") and not _re.fullmatch(r"[A-Za-z_]+", str(key)):
        return "die Form <x> nimmt nur [A-Za-z_]+ (_TAG_RE); Leerzeichen oder Umlaute passen nicht"
    if table == "respell._GERMAN_WORDS":
        word = str(key)
        reached = word in R.DENGLISCH            # _english_neighbour asks only about words in DENGLISCH
        for form in (word, word[:1].upper() + word[1:]):
            d = R._DOUBLED_RE.match(form)
            reached = reached or bool(R._STEM_RE.match(form) or R._COMPOUND_RE.match(form)
                                      or R._SILENT_E_RE.match(form) or d and d[3].lower() == d[2][-1:].lower())
        if not reached:
            return ("keine Umschreibregel (_STEM_RE, _DOUBLED_RE, _COMPOUND_RE, _SILENT_E_RE) passt auf das Wort und "
                    "es ist kein DENGLISCH-Schlüssel: die Prüfung auf _GERMAN_WORDS wird für es nie erreicht")
    if table == "respell._SILENT_E" and "-" in str(key):
        return ("Stamm mit Bindestrich: denglisch() teilt Wörter am Bindestrich, _SILENT_E_RE sieht nie ein Stück "
                "mit '-'")
    if table == "respell._PHRASE_ONLY.respelled" and str(key) in R._GERMAN_WORDS:
        return "steht auch in _GERMAN_WORDS; diese Prüfung kommt in _denglisch_part vorher und lässt das Wort stehen"
    return None


# ================================================================================================ unreachable code

# Code that revision 3 in the browser (voca_front) can never reach. Selectors: ("def", name) a whole function or
# class; ("if", function, test, "body") the body of an if whose test starts with ``test``; ("if", ..., "else") its
# False arc; function "" is module level.
UNREACHABLE = {
    "text.py": [
        (("if", "", "_frontend not in FRONTENDS", "body"), "Umgebungsvariable TINY_VOCA_FRONTEND ungültig"),
        (("if", "", "_de_revision not in DE_REVISIONS", "body"), "Umgebungsvariable TINY_VOCA_DE_REVISION ungültig"),
        (("if", "", '_frontend == "de"', "else"), "englisches Frontend"),
        (("def", "set_frontend"), "englisches Frontend / own (voca_front wählt kein Frontend)"),
        (("def", "_dizione"), "Frontend own (dizione)"),
        (("def", "de_revision"), "Werkzeug-API, von voca_front nicht aufgerufen"),
        (("if", "frontend_identity", '_frontend == "own"', "body"), "Frontend own"),
        (("if", "frontend_identity", '_frontend == "de"', "else"), "englisches Frontend / own"),
        (("tail", "frontend_identity", 'if _frontend == "own"'), "englisches Frontend / own"),
        (("if", "set_de_revision", "revision not in DE_REVISIONS", "body"),
         "voca_front.setup setzt nur Revisionen aus DE_REVISIONS"),
        (("def", "frontend_runtime"), "Annotation (eSpeak-Version), nicht im Browser"),
        (("def", "espeak_executable"), "natives eSpeak (Kommandozeile)"),
        (("def", "espeak_version"), "natives eSpeak (Kommandozeile)"),
        (("def", "espeak_words"), "englisches Frontend / natives eSpeak"),
        (("if", "phonemize", "not isinstance(text, str) or not text.strip()", "body"),
         "voca_front übergibt nur nicht-leeren Text (extract_style streift, leere Stücke kehren vorher zurück)"),
        (("if", "phonemize", '_frontend == "own"', "body"), "Frontend own"),
        (("if", "phonemize", '_frontend == "de" and _de_revision == 3', "else"), "Revision 1/2, englisches Frontend"),
        (("if", "phonemize", '_frontend == "de" and _de_revision == 2', "body"), "Revision 2"),
        (("if", "phonemize", '_frontend == "de"', "body"), "Revision 1"),
        (("tail", "phonemize", 'for punctuation, piece in chunks'), "englisches Frontend"),
        (("tail", "phonemize", 'if _frontend == "de" and _de_revision == 2'),
         "nach dem Zweig für Revision 3: Revision 1/2, englisches Frontend"),
        (("if", "_phonemize_de_v2_pieces", "_de_revision == 3", "else"), "Revision 2"),
        (("def", "is_phone"), "Training, nicht im Browser"),
    ],
    "textsplit.py": [
        (("def", "Chunker"), "Chunker (Text, der Stück für Stück ankommt); voca_front nutzt ihn nicht"),
        (("if", "_reply", 'frontend() != "de"', "body"), "englisches Frontend"),
    ],
    "expressive_de.py": [
        (("if", "resolve_style", "not name", "body"), "voca_front übergibt immer einen Stilnamen (style or styles[0])"),
        (("if", "extract_style", "not available", "body"), "voca_front und phonemize übergeben immer Stile"),
    ],
    "spell_de.py": [
        (("if", "cardinal", "n < 0", "body"), "kein Aufrufer übergibt eine negative Zahl (alle aus \\d+)"),
        (("if", "ordinal", 'words.startswith("eine ") and words.endswith(("Million", "Milliarde"))', "body"),
         "Ordinalzahlen kommen nur aus \\d{1,3} (bis 999) und Tagen \\d{1,2}: nie eine Million"),
    ],
    "respell_de.py": [],
}


def unreachable_map(path, selectors):
    """line -> reason, and a list of (from_line, body_lines, reason) for False arcs that cannot be taken."""
    source = Path(path).read_text(encoding="utf-8")
    tree = ast.parse(source)
    lines, false_arcs = {}, []

    def scope(name):
        if not name:
            return tree
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name == name:
                return node
        raise LookupError(name)

    def span(nodes):
        return set(range(nodes[0].lineno, max(n.end_lineno for n in nodes) + 1)) if nodes else set()

    for selector, reason in selectors:
        kind = selector[0]
        if kind == "def":
            node = scope(selector[1])
            for line in range(node.lineno, node.end_lineno + 1):
                lines.setdefault(line, reason)
            continue
        root = scope(selector[1])
        if kind == "tail":
            body = root.body
            start = next(i for i, n in enumerate(body) if (ast.get_source_segment(source, n) or "")
                         .startswith(selector[2]))
            for line in span(body[start:]):
                lines.setdefault(line, reason)
            continue
        _, _, test, part = selector
        found = None
        for node in ast.walk(root):
            if isinstance(node, ast.If) and ast.get_source_segment(source, node.test) == test:
                if selector[1] == "" and node not in tree.body:
                    continue
                found = node
                break
        if found is None:
            raise LookupError(f"{path}: if {test!r} in {selector[1]!r}")
        if part == "body":
            for line in span(found.body):
                lines.setdefault(line, reason)
        else:
            false_arcs.append((found.lineno, span(found.body), reason))
            for line in span(found.orelse):
                lines.setdefault(line, reason)
    return lines, false_arcs


# ================================================================================================ worker

ESPEAK_CACHE = RUN.parent / "espeak-cache.jsonl"


def read_espeak_cache():
    cache = {}
    if ESPEAK_CACHE.exists():
        for line in ESPEAK_CACHE.read_text(encoding="utf-8").splitlines():
            if line:
                key, reply = json.loads(line)
                cache[key] = reply
    return cache


def merge_espeak_replies():
    with open(ESPEAK_CACHE, "a", encoding="utf-8") as kept:
        for part in sorted(RUN.glob("espeak-new-*.jsonl")):
            text = part.read_text(encoding="utf-8")
            kept.write(text[:text.rfind("\n") + 1])         # whole lines only
            part.unlink()


def worker(index, jobs, fresh=False):
    RUN.mkdir(parents=True, exist_ok=True)
    os.environ["TINY_VOCA_ESPEAK"] = "wasm"
    os.environ["ESPEAK_NG_JS"] = str(ESPEAK_JS)
    sys.path[:0] = [str(ROOT / "py"), str(SRC)]
    cov = coverage.Coverage(data_file=str(RUN / ".coverage"), data_suffix=f"w{index}", branch=True,
                            include=MODULE_FILES, config_file=False)
    cov.start()
    import voca_front as F
    meta_json = META.read_text(encoding="utf-8")
    expected = instrument(F)

    # eSpeak's replies, kept across runs: the same request gets the same reply from the same build, so only new
    # requests go to the Node worker (``--fresh`` asks it everything again). Only text_de (not measured) sees this.
    from tiny_voca import text_de as D
    cache = {} if fresh else read_espeak_cache()
    new = open(RUN / f"espeak-new-{index}.jsonl", "w", encoding="utf-8", buffering=1)   # kept if the run is cut
    real_worker = D._worker

    class Answers:
        def __init__(self, renew):
            self.renew = renew

        def ask(self, request):
            key = json.dumps(request, ensure_ascii=False, sort_keys=True)
            if not self.renew and key in cache:
                return cache[key]
            reply = real_worker(self.renew).ask(request)
            cache[key] = reply
            new.write(json.dumps([key, reply], ensure_ascii=False) + "\n")
            return reply
    D._worker = lambda fresh=False: Answers(fresh)
    F.setup(meta_json)
    from tiny_voca import expressive_de as E
    shard = json.loads((RUN / f"shard-{index}.json").read_text(encoding="utf-8"))
    rows = [json.loads(line) for line in CORPUS.read_text(encoding="utf-8").splitlines() if line]
    errors, times = defaultdict(list), []
    log = open(RUN / f"worker-{index}.log", "w", encoding="utf-8")
    start = time.time()
    for n, i in enumerate(shard):
        row = rows[i]
        style = row["style"]
        if style is not None and style.strip():
            key = style.strip().lower()
            H("voca_front.style", key if key in E.STYLES or key in E.STYLE_ALIASES else "ungültig")
        t = time.time()
        try:
            F.plan(row["text"], style, meta_json)
        except Exception as error:          # one input's failure is a finding, not the end of the run
            kind = f"{type(error).__name__}: {str(error).split(':')[0][:70]}"
            errors[kind].append(row["id"])
        times.append((time.time() - t, row["id"]))
        if n % 250 == 0:
            print(f"{n}/{len(shard)} {time.time() - start:.0f}s", file=log, flush=True)
    cov.stop()
    cov.save()
    new.close()
    times.sort(reverse=True)
    (RUN / f"hits-{index}.json").write_text(json.dumps({
        "tables": H.tables, "expected": {k: [str(x) for x in v] for k, v in expected.items()},
        "rule_sources": {k: v for k, v in expected.items() if k.endswith(".rule")},
        "errors": errors, "slowest": times[:10], "seconds": time.time() - start, "entries": len(shard),
    }, ensure_ascii=False), encoding="utf-8")
    print(f"done {len(shard)} in {time.time() - start:.0f}s", file=log, flush=True)


# ================================================================================================ main

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--jobs", type=int, default=3)
    parser.add_argument("--only", default="", help="comma-separated categories")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--fresh", action="store_true", help="ask eSpeak again instead of its kept replies")
    parser.add_argument("--worker", type=int, default=-1)
    args = parser.parse_args()
    if args.worker >= 0:
        worker(args.worker, args.jobs, args.fresh)
        return

    RUN.mkdir(parents=True, exist_ok=True)
    os.chmod(RUN.parent, 0o700)
    merge_espeak_replies()                  # what an earlier, cut run already asked
    for old in (list(RUN.glob(".coverage*")) + list(RUN.glob("hits-*.json")) + list(RUN.glob("shard-*.json"))
                + list(RUN.glob("espeak-new-*.jsonl"))):
        old.unlink()
    rows = [json.loads(line) for line in CORPUS.read_text(encoding="utf-8").splitlines() if line]
    chosen = [i for i, row in enumerate(rows)
              if not args.only or row["id"].rsplit("-", 1)[0] in args.only.split(",")]
    if args.limit:
        chosen = chosen[:args.limit]
    loads, shards = [0] * args.jobs, [[] for _ in range(args.jobs)]
    for i in sorted(chosen, key=lambda i: -len(rows[i]["text"])):     # longest first to the lightest shard
        k = loads.index(min(loads))
        shards[k].append(i)
        loads[k] += 60 + len(rows[i]["text"])
    for k, shard in enumerate(shards):
        (RUN / f"shard-{k}.json").write_text(json.dumps(sorted(shard)), encoding="utf-8")
    start = time.time()
    procs = [subprocess.Popen([sys.executable, "-I", str(Path(__file__).resolve()), "--worker", str(k),
                               "--jobs", str(args.jobs)] + (["--fresh"] if args.fresh else []))
             for k in range(args.jobs)]
    codes = [p.wait() for p in procs]
    seconds = time.time() - start
    merge_espeak_replies()
    if any(codes):
        sys.exit(f"worker failed: {codes} (logs in {RUN})")

    cov = coverage.Coverage(data_file=str(RUN / ".coverage"), branch=True, include=MODULE_FILES, config_file=False)
    cov.combine([str(RUN)])
    cov.save()
    cov.json_report(morfs=MODULE_FILES, outfile=str(RUN / "coverage-report.json"))
    report = json.loads((RUN / "coverage-report.json").read_text(encoding="utf-8"))["files"]

    tables, expected, errors, slowest, entries = defaultdict(Counter), {}, defaultdict(list), [], 0
    for k in range(args.jobs):
        part = json.loads((RUN / f"hits-{k}.json").read_text(encoding="utf-8"))
        for table, counts in part["tables"].items():
            tables[table].update(counts)
        expected.update(part["expected"])
        for kind, ids in part["errors"].items():
            errors[kind] += ids
        slowest += part["slowest"]
        entries += part["entries"]
        rule_sources = part["rule_sources"]
    slowest.sort(reverse=True)

    sys.path[:0] = [str(ROOT / "py"), str(SRC)]
    os.environ["TINY_VOCA_ESPEAK"] = "wasm"
    modules = {}
    for name in MODULES:
        path = str(PACKAGE / name)
        data = next(v for k, v in report.items() if Path(k).resolve() == Path(path))
        unreachable, false_arcs = unreachable_map(path, UNREACHABLE[name])
        lines_missed, lines_unreachable = [], defaultdict(list)
        for line in data["missing_lines"]:
            reason = unreachable.get(line)
            (lines_unreachable[reason].append(line) if reason else lines_missed.append(line))
        branches_missed, branches_unreachable = [], defaultdict(list)
        for a, b in data["missing_branches"]:
            reason = unreachable.get(a) or (unreachable.get(b) if b > 0 else None)
            for line, body, why in false_arcs:
                if a == line and b not in body:
                    reason = reason or why
            (branches_unreachable[reason].append([a, b]) if reason else branches_missed.append([a, b]))
        s = data["summary"]
        n_unreachable_lines = sum(len(v) for v in lines_unreachable.values())
        n_unreachable_branches = sum(len(v) for v in branches_unreachable.values())
        modules[name] = {
            "lines": {"covered": s["covered_lines"], "total": s["num_statements"],
                      "percent": round(100 * s["covered_lines"] / max(1, s["num_statements"]), 1),
                      "reachable_percent": round(100 * s["covered_lines"] / max(1, s["num_statements"]
                                                                                 - n_unreachable_lines), 1)},
            "branches": {"covered": s["covered_branches"], "total": s["num_branches"],
                         "percent": round(100 * s["covered_branches"] / max(1, s["num_branches"]), 1),
                         "reachable_percent": round(100 * s["covered_branches"] / max(1, s["num_branches"]
                                                                                       - n_unreachable_branches), 1)},
            "missed_lines": lines_missed,
            "missed_branches": branches_missed,
            "unreachable_lines": [{"reason": r, "lines": v} for r, v in lines_unreachable.items()],
            "unreachable_branches": [{"reason": r, "arcs": v} for r, v in branches_unreachable.items()],
        }

    zero, justified, table_report = [], [], {}
    for table in sorted(expected):
        keys = [str(k) for k in expected[table]]
        counts = tables.get(table, Counter())
        row = {"expected": len(keys), "hit": sum(1 for k in keys if counts.get(k)), "hits": {k: counts.get(k, 0)
                                                                                           for k in keys}}
        if table.endswith(".rule"):
            row["sources"] = rule_sources.get(table, {})
        missing = []
        for key in keys:
            if counts.get(key):
                continue
            reason = excepted(table, key, keys)
            if reason:
                justified.append({"table": table, "key": key, "reason": reason})
            else:
                missing.append(key)
                zero.append({"table": table, "key": key})
        row["zero"] = missing
        table_report[table] = row
    info = {t: dict(c.most_common()) for t, c in tables.items() if t not in expected}

    categories = Counter(row["id"].rsplit("-", 1)[0] for row in rows)
    out = {
        "corpus": {"path": str(CORPUS.relative_to(ROOT)), "entries": len(rows), "measured": entries, "categories": dict(categories)},
        "run": {"seconds": round(seconds, 1), "jobs": args.jobs,
                "slowest": [{"seconds": round(t, 2), "id": i} for t, i in slowest[:10]]},
        "exceptions": {kind: {"count": len(ids), "ids": ids[:20]} for kind, ids in sorted(errors.items())},
        "modules": modules,
        "zero": zero,
        "excepted": justified,
        "tables": table_report,
        "info": info,
    }
    OUT.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    print(f"{entries} Eingaben in {seconds:.0f} s ({args.jobs} Prozesse); Ausnahmen:",
          ", ".join(f"{k} ×{len(v)}" for k, v in sorted(errors.items())) or "keine")
    for name, m in modules.items():
        print(f"  {name:17} Zeilen {m['lines']['covered']}/{m['lines']['total']} ({m['lines']['percent']} %, "
              f"erreichbar {m['lines']['reachable_percent']} %)  Zweige {m['branches']['covered']}/"
              f"{m['branches']['total']} ({m['branches']['percent']} %, erreichbar {m['branches']['reachable_percent']} %)"
              f"  verfehlt: {len(m['missed_lines'])} Zeilen {m['missed_lines'][:12]}, "
              f"{len(m['missed_branches'])} Zweige {m['missed_branches'][:8]}")
    full = sum(1 for t in table_report.values() if not t["zero"])
    print(f"Tabellen: {full}/{len(table_report)} ohne Lücke, {len(zero)} Einträge mit 0 Treffern, "
          f"{len(justified)} begründet ausgenommen")
    by_table = defaultdict(list)
    for z in zero:
        by_table[z["table"]].append(z["key"])
    for table, keys in by_table.items():
        print(f"  0 Treffer {table}: {', '.join(keys[:25])}{' …' if len(keys) > 25 else ''} ({len(keys)})")
    print(f"-> {OUT}")


LINES = {name: (PACKAGE / name).read_text(encoding="utf-8").splitlines() for name in MODULES}

if __name__ == "__main__":
    main()
