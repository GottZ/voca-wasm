"""Parity corpus for the text stage of voca.gottz.de (Python reference vs. the TypeScript port).

    python3 -I test/corpus/make_corpus.py

Writes test/corpus/corpus.jsonl, one input per line: {"id": "<category>-<n>", "text": ..., "style": null | "..."}.
The inputs go through ``voca_front.plan(text, style, meta_json)`` (front end revision 3) on both sides; the corpus
is the measure the two are compared on.

Every table of the upstream rules (spell_de, respell_de, expressive_de, textsplit, text) is read from the modules
themselves, so a new entry upstream lands in the corpus without an edit here. For each rule there are cases where it
applies and near misses where it must not. On top: sentences from public-domain German books (Project Gutenberg),
random combinations of all of it, Unicode corner cases, empty and very long inputs. ``coverage.py`` next to this
file measures whether the corpus really reaches every rule and table entry.

Deterministic: a fixed seed per category, sets are sorted before use, no dependence on hash order.
Standard library only (Python 3.14).
"""
import hashlib
import heapq
import json
import os
import random
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
UPSTREAM = ROOT / ".work" / "upstream"
# The public-domain books (Project Gutenberg plain texts pg2229, pg22367, pg2591, pg34811, pg5323, pg6079, pg6498
# from gutenberg.org): GUTENBERG_DIR, by default .work/gutenberg of the repository.
GUTENBERG = Path(os.environ.get("GUTENBERG_DIR", ROOT / ".work" / "gutenberg"))
OUT = HERE / "corpus.jsonl"
SEED = 20261219

sys.path.insert(0, str(UPSTREAM / "src"))
os.environ["TINY_VOCA_ESPEAK"] = "wasm"        # the import starts no eSpeak either way
from tiny_voca import expressive_de as E       # noqa: E402
from tiny_voca import respell_de as R          # noqa: E402
from tiny_voca import spell_de as S            # noqa: E402
from tiny_voca import text as X                # noqa: E402
from tiny_voca import textsplit as T           # noqa: E402


class Corpus:
    def __init__(self):
        self.rows, self.seen, self.count = [], set(), Counter()

    def add(self, category, text, style=None):
        """One input; an exact repeat of an earlier (text, style) is dropped."""
        assert isinstance(text, str) and (style is None or isinstance(style, str))
        text.encode("utf-8")                     # no lone surrogates
        key = (text, style)
        if key in self.seen:
            return False
        self.seen.add(key)
        self.count[category] += 1
        self.rows.append({"id": f"{category}-{self.count[category]}", "text": text, "style": style})
        return True

    def texts(self, *categories):
        prefixes = tuple(c + "-" for c in categories)
        return [r["text"] for r in self.rows if r["id"].startswith(prefixes)]


def stable_hash(text):
    return int.from_bytes(hashlib.blake2b(text.encode("utf-8"), digest_size=8).digest(), "big")


def rng_for(name):
    return random.Random(f"{SEED}-{name}")


FRAMES = ["Das {} war gut.", "Wir reden morgen über {}.", "Ist {} wirklich nötig?", "Heute gibt es {} für alle.",
          "Mit {} geht es schneller!", "{} ist das Thema.", "Sie sagte nur: {}.", "Ohne {} läuft nichts, oder?",
          "Gestern kam {} zur Sprache.", "Kurz gesagt: {} und fertig."]
SHORT = ["Hallo zusammen.", "Das klappt schon.", "Wir sehen uns morgen.", "Alles gut bei dir?", "Ich bin gleich da.",
         "Das Wetter ist schön.", "Bitte warte kurz.", "Wo ist der Bahnhof?", "Es regnet seit Stunden.",
         "Danke für deine Hilfe!"]
NOUNS = ["Haus", "Auto", "Wetter", "Konferenz", "Firma", "Zug", "Rechnung", "Paket", "Projekt", "Wohnung", "Brücke"]
FIRST_PARTS = ["Bahn", "Haupt", "Viertel", "Arbeits", "Land", "Neben", "Ober", "Kinder", "Wasser", "Bus", "Feuer",
               "Holz", "Licht", "Hand", "Sonnen", "Winter", "Sommer", "Mittag", "Abend", "Glas", "Eisen", "Berg",
               "Wald", "Garten", "Haus", "Brief", "Wort", "Lieblings", "Familien", "Kraft", "Wein", "Brot", "Leder"]
ST_SP_FIRST = ["Sport", "Stadt", "Spiel", "Stamm", "Speise", "Stern", "Stein", "Straßen", "Sprach", "Stuhl"]


def frame(rng, word):
    return rng.choice(FRAMES).format(word)


# ------------------------------------------------------------------------------------------------ spell_de

def spell_cases(c):
    rng = rng_for("abbr")
    for short, _long in S.ABBREVIATIONS:
        c.add("abbr", f"Das ist {short} wichtig.")
        c.add("abbr", f"Wir brauchen Brot {short}")              # at the end of the text: the full stop stays
        c.add("abbr", f"{short} steht am Anfang.")
        c.add("abbr", f"Es sind 5 {short} gewesen.")            # after a digit and a space: not replaced
        c.add("abbr", f"Es sind 5{short} gewesen.")             # glued to a digit: not replaced
        c.add("abbr", f"Ein Wort{short} mittendrin.")           # inside a word: not replaced
        c.add("abbr", f"Vorher {short}Danach kommt mehr.")      # a word right after: not replaced
        if short.upper() != short:
            c.add("abbr", f"Groß {short.upper()} geschrieben.")
    for text in ["Hauptstr. 5", "Wir wohnen in der Lindenstr. 12a.", "Ringstr.", "Bahnhofstr. und Gartenstr.",
                 "Die Str. 7 ist gesperrt.", "str. 9", "Die STR. 3", "Mozartstr.5", "Hauptstraße 5"]:
        c.add("abbr", text)

    for code in S.CODES:
        c.add("code", f"Der {code} kommt gleich.")
        c.add("code", code)
        c.add("code", f"{code}-Ticket gekauft.")
        c.add("code", f"Die {code}s sind da.")                  # inside a word: not replaced
        c.add("code", f"x{code} und {code}2")                    # glued: not replaced
        c.add("code", f"Klein: {code.lower()}.")                 # case-sensitive: not replaced
        c.add("code", f"({code}) und am Ende {code}")

    # Dates with month names: every key, the asked days, different words in front.
    rng = rng_for("month")
    days = [0, 1, 3, 7, 8, 13, 19, 20, 31, 32]
    before = ["", "am", "bis", "seit", "vom", "ab", "zum", "der", "den", "dem", "die", "des", "Wien,", "Montag,", "Am",
              "Seit", "Bis", "ein", "Heute", "gestern", "(am", "jeden", "im"]
    for i, key in enumerate(S.MONTH_SHORT):
        for j, day in enumerate(days):
            word = before[(i * 3 + j) % len(before)]
            sep = rng.choice([" ", " ", ""])
            tail = rng.choice(["", " 2026", " 1999", " 26", ".", " wieder", ", danach", "!"])
            text = f"{word} {day:0{rng.choice([1, 2])}d}.{sep}{key}{tail}".strip()
            c.add("month", text if text[-1] in ".!" else text + ".")
        c.add("month", f"Am 3. {key}en ist es vorbei.")         # no word boundary after the month: no date
        c.add("month", f"am 3. {key.upper()}")                    # case-sensitive
        c.add("month", f"am 3 {key} kommt er")                    # no full stop: no date
        c.add("month", f"Seit 123. {key} ist alles anders.")      # three digits: the last two make the date
    for prep in sorted(S.PREPOSITIONS):
        key = rng.choice(list(S.MONTH_SHORT))
        c.add("month", f"Das gilt {prep} {rng.choice(days)}. {key}.")
        c.add("month", f"{prep.capitalize()} {rng.choice(days)}. {key} geht es los.")
    for text in ["Der 3. Mai war schön.", "Wien, 3. Mai 2026", "3. Mai", "Mai", "am 3.Mai", "Am 03. März 2026.",
                 "Vom 1. Jänner bis 31. Dez.", "Am 3. Mai. Dann am 4. Juni.", "1. 2. 3. Mai", "am 1.  Mai"]:
        c.add("month", text)

    # Numeric dates: valid and invalid, two- and four-digit years.
    rng = rng_for("numdate")
    years = ["", "26", "2026", "1999", "1100", "1099", "0", "123", "12345", "99", "00"]
    for day in [0, 1, 7, 13, 29, 31, 32]:
        for month in [0, 1, 2, 9, 12, 13]:
            word = rng.choice(before)
            date = f"{day:0{rng.choice([1, 2])}d}.{month:0{rng.choice([1, 2])}d}.{rng.choice(years)}"
            c.add("numdate", f"{word} {date} {rng.choice(['war es', 'kommt er', ''])}".strip())
    for month in range(1, 13):
        c.add("numdate", f"Am {rng.randrange(1, 32)}.{month}.{rng.choice(years)} kommt er.")
    for text in ["24.12.2026", "1.1.99", "01.01.2000", "31.12.1999", "29.02.2024", "1.2.3", "1.2.345", "12.30.",
                 "24.12.", "Am 24.12. kommt er.", "vom 1.1. bis 31.12.2026", "3.4.2026 um 14:30 Uhr",
                 "Wien, 3.4.2026", "Der 3.4. war gut.", "32.13.2000", "0.0.0000", "1.13.2026", "31.12.20266",
                 "5.5.55", "Termin: 07.07.07", "11.11.11 um 11:11", "1.1.", "99.99.99"]:
        c.add("numdate", text)

    rng = rng_for("clock")
    for hours in [0, 1, 7, 9, 12, 13, 19, 23, 24, 25, 99]:
        for minutes in ["00", "05", "30", "59", "60"]:
            uhr = rng.choice(["", " Uhr", "Uhr", " Uhrzeit", " Uhr.", " Uhr!"])
            c.add("clock", f"{rng.choice(['Um', 'Ab', 'Bis', 'Es ist'])} {hours}:{minutes}{uhr}")
    for text in ["24:00", "25:00", "12:60", "1:5", "14:30:15", "123:45", "07:07", "0:00", "8:05 Uhr", "14.30 Uhr",
                 "12:00Uhr", "Um 9 Uhr", "9:00 und 10:30", "Von 8:00-17:00 Uhr", "um 18:30 Uhr am Bahnhof",
                 "Ergebnis 2:1", "Es steht 3:0.", "Um 24:00 Uhr ist Schluss.", "um 12:60 Uhr", "um 25:00 Uhr"]:
        c.add("clock", text)

    rng = rng_for("group")
    for text in ["1.000", "10.000", "100.000", "1.000.000", "1.234.567.890", "1.0000", "1.000,50", "12.345.678",
                 "1.000.000.000.000", "Es kamen 10.000 Leute.", "1.00", "1.000.00", "1.000,- €", "999.999",
                 "0.000", "1.000.000 €", "3.000.000.000", "1.000er"]:
        c.add("group", text)
    for _ in range(12):
        n = rng.randrange(1000, 10 ** rng.randrange(4, 14))
        c.add("group", f"Insgesamt {n:,}".replace(",", ".") + rng.choice([" Stück.", ".", " Euro.", ""]))

    rng = rng_for("money")
    for unit in ["€", "$", "£"]:
        for amount in ["12,50", "12,00", "12,-", "1,01", "1,50", "0,99", "1,-", "100,05", "1.250,90", "12,5",
                       "1999,99", "1,00", "0,00", "1,10"]:
            c.add("money", f"Das kostet {amount}{rng.choice([' ', ''])}{unit}.")
    for text in ["€ 12,50", "12,50 EUR", "12,50 € und 3,99 $", "12,505 €", "Preis: 49,90€!", "1 €", "1,- € pro Stück",
                 "-5,50 €", "12,50 €uro"]:
        c.add("money", text)

    rng = rng_for("unit")
    for unit in S.UNITS:
        c.add("unit", f"Es sind 1 {unit}.")
        c.add("unit", f"Es sind 1{unit} mehr.")
        c.add("unit", f"Noch 1,5 {unit}.")
        c.add("unit", f"Etwa 3,25{unit} und mehr.")
        c.add("unit", f"{rng.randrange(2, 5000)} {unit}")
        c.add("unit", f"Das sind 5 {unit}x und 7{unit}abc.")       # a letter right after: no unit
        c.add("unit", f"Mit 12\u00a0{unit} und 13\u202f{unit}.")    # no-break spaces before the unit
    for key in S.SINGULAR:
        c.add("unit", f"Noch 1 {key}.")
        c.add("unit", f"Noch 2 {key}, dann 1 {key}.")
    for text in ["5km/h", "20 °C", "-20 °C", "20°", "100 %", "100%", "1 Min.", "1 kWh", "100 m²", "100 m2",
                 "5 KM", "5 Kg", "1 m/s", "3 MB/s", "50 km/h-Zone", "2 h 30 min", "1h", "1 h.", "0,5 l Milch"]:
        c.add("unit", text)

    for text in ["1,5", "3,14159", "0,5", "-0,5", "1,0", "12,05", "1,50", "1.5", "1,5,6", "Pi ist 3,14.",
                 "Die Quote: 12,5 %", "0,000001", ",5", "5,", "1, 5", "100,000", "1,234,567"]:
        c.add("decimal", text)

    rng = rng_for("decade")
    for text in ["80er", "80er-Jahre", "80er Jahre", "1980er", "1980er-Jahren", "1980erJahre", "20er", "2000er",
                 "100er", "5er", "1er", "80ern", "80er-Jahre-Party", "die 70er und 80er", "In den 1920er-Jahren.",
                 "Die 90er-Jahrgänge", "0er", "1100er", "10000er", "Ein 50er bitte."]:
        c.add("decade", text)
    for _ in range(8):
        c.add("decade", f"In den {rng.randrange(1, 2100)}er{rng.choice(['', '-Jahre', ' Jahren', '-Jahrzehnten'])}.")

    for text in ["U6", "S45", "U1", "A1", "B27", "AB123", "ABC12", "U1234", "Ö3", "13A", "1A", "123B", "1234A",
                 "13a", "U6-Station", "Mit der U6 zum 13A.", "Linie S1, S2 und S45", "Bus 13A fährt.", "ÄÖ12",
                 "u6", "U 6", "Gleis 3B", "Raum 101C"]:
        c.add("line", text)

    # Ordinals: before a capitalised word or a hyphen.
    rng = rng_for("ordinal")
    nums = [0, 1, 2, 3, 7, 8, 11, 13, 17, 19, 20, 21, 100, 101, 999]
    nouns = list(S.GENDER)
    for word in sorted(S.ORDINAL_EN):
        c.add("ordinal", f"Wir treffen uns {word} {rng.choice(nums)}. {rng.choice(nouns)}.")
    for word in sorted(S.ORDINAL_E):
        c.add("ordinal", f"Sieh dir {word} {rng.choice(nums)}. {rng.choice(nouns)} an.")
    for prep in sorted(S.PREPOSITIONS):
        c.add("ordinal", f"Es liegt {prep} der {rng.choice(nums)}. {rng.choice(nouns)}.")
    for text in ["Das ist der 3. Versuch.", "Der 3. Versuch klappt.", "Ich bin der 1. Mann.", "der 2. Platz",
                 "In der 3. Gasse links.", "Wir sind in der 3. Etage."]:
        c.add("ordinal", text)
    ein_words = ["ein", "kein", "mein", "dein", "sein", "ihr", "unser", "euer"]
    for i, noun in enumerate(nouns):
        c.add("ordinal", f"Das ist {ein_words[i % len(ein_words)]} {rng.choice(nums)}. {noun}.")
        c.add("ordinal", f"Nehmen Sie {rng.choice(nums)}. {noun}.")      # no article: the noun's gender
        c.add("number", f"Es gibt 1 {noun} mehr.")                        # "1" before a noun: ein/eine
    for word in ein_words:
        for noun in ("Platz", "Ausfahrt", "Haus", "Hund"):
            c.add("ordinal", f"{word.capitalize()} {rng.choice(nums)}. {noun} reicht.")
    for starter in sorted(S.STARTERS):
        c.add("ordinal", f"Ausfahrt {rng.choice(nums[1:])}. {starter} weiter.")   # a new sentence, not an ordinal
        c.add("ordinal", f"Die {rng.choice(nums[1:])}.-{starter}-Regel gilt.")     # a hyphen: an ordinal anyway
    for text in ["10.-Oktober-Straße", "3.-Klasse-Abteil", "Am 1. - Mai", "Die 2.-Liga-Saison", "1.-Mai-Feier",
                 "Der 1000. Besucher", "Der 3. mai", "Im 3.Stock", "(3. Stock)", "Seite 12. Abschnitt",
                 "im 12. Bezirk", "die 3. Ausfahrt", "am 21. Tag", "zum 100. Mal", "beim 3. Versuch",
                 "3. Ausfahrt. Dann rechts.", "Am 3.- 4. Tag", "1. 2. 3. Platz", "jeder 3. Mensch"]:
        c.add("ordinal", text)

    for text in ["3-4", "3 - 4", "3–4", "10-20 Uhr", "0-5", "1999-2000", "3-4-5", "-3-4", "Seiten 12–15.",
                 "Von 8-12 Uhr", "20 - 30 km", "1-2 Tage", "3—4", "07-08", "5 -6"]:
        c.add("range", text)
    for text in ["-5", "−5", "Es sind -5 Grad.", "(-5)", "a-5", "-0,5", "−3 °C", "5 -3", "x−1", "Minus: -12",
                 "-1", "−1 Tag", "--5", "- 5", "\u22125,5 %"]:
        c.add("negative", text)
    for symbol in S.SYMBOLS:
        for text in [f"A {symbol} B", f"A{symbol}B", symbol, f"5{symbol}3", f"{symbol}{symbol} doppelt",
                     f"Das {symbol} ist gut."]:
            c.add("symbol", text)

    rng = rng_for("number")
    for text in ["0", "00", "007", "0815", "01", "1099", "1100", "1999", "2000", "1500 Meter", "1500 Kilometer",
                 "1500 Jahr", "1500 Jahre", "1 Hund", "1 hund", "1 Million", "1 Milliarde", "1 Stunden", "1",
                 "Im Jahr 1099.", "Im Jahr 1100.", "Seit 1999.", "Ab 2000.", "1 Euro", "1 Tag", "1 Ausfahrt",
                 "Es ist 1 Uhr.", "1 Person", "1 Mal", "Nummer 1.", "1, 2, 3", "007 James", "0,07"]:
        c.add("number", text)
    for power in [6, 9, 12, 15, 18, 21, 24, 27, 30]:
        c.add("number", str(10 ** power))
        c.add("number", f"Es sind {10 ** power + rng.randrange(1, 10 ** power)} Sterne.")
    c.add("number", "".join(rng.choice("0123456789") for _ in range(29)).lstrip("0") + "1")    # 30 digits
    for _ in range(25):
        c.add("number", f"Zahl {rng.randrange(0, 10 ** rng.randrange(1, 13))}.")
    big = "".join(rng.choice("123456789") for _ in range(5000))
    c.add("number", big[:4300])                                  # the most digits int() takes
    c.add("number", big[:4301])                                  # one more: ValueError in Python (wanted)
    c.add("number", "Die Zahl " + big + " ist groß.")
    c.add("number", "0" + big)                                   # a leading zero: read digit by digit
    c.add("number", big[:4400] + "er")
    c.add("number", big[:4400] + ",5")
    c.add("number", big[:4400] + ",50 €")


# ------------------------------------------------------------------------------------------------ respell_de

def respell_cases(c):
    rng = rng_for("dengl")
    keys = list(R.DENGLISCH)
    for key in keys:
        c.add("dengl", key)
        c.add("dengl", "-".join(p[:1].upper() + p[1:] for p in key.split("-")))
        word = key if rng.random() < 0.4 else key[:1].upper() + key[1:]
        c.add("dengl", frame(rng, word))
    for key in rng.sample(keys, 30):
        c.add("dengl", frame(rng, key.upper()))

    rng = rng_for("denglform")
    stems = [s for s in R._STEMS if "-" not in s]
    endings = [e for e in R._ENDINGS if e]
    extra = ["ge-t", "past", "hyphen-first", "hyphen-second"]
    for i, stem in enumerate(stems):
        ending = rng.choice(endings)
        word = stem + ending
        c.add("denglform", word if rng.random() < 0.5 else word[:1].upper() + word[1:])
        if i % 2:
            continue
        kind = extra[i % len(extra)]
        if kind == "ge-t":
            c.add("denglform", f"Ich habe das ge{stem}t.")
        elif kind == "past":
            c.add("denglform", f"Er hat es {stem}{'d' if stem.endswith('e') else 'ed'}.")
        elif kind == "hyphen-first":
            c.add("denglform", f"Das {stem[:1].upper() + stem[1:]}-Problem ist gelöst.")
        else:
            c.add("denglform", f"Ein Online-{stem[:1].upper() + stem[1:]} heute.")
    spelled = [s for s in stems if not R.DENGLISCH[s].startswith("[[")]
    phonemic = [s for s in stems if R.DENGLISCH[s].startswith("[[")]
    for ending in R._ENDINGS:
        for stem in rng.sample(spelled, 4) + rng.sample(phonemic, 4):
            c.add("denglform", stem + ending)
            c.add("denglform", "ge" + stem + ending)
    for ending in R._PARTICIPLE_ONLY:
        for stem in rng.sample(spelled, 3) + rng.sample(phonemic, 3):
            c.add("denglform", f"Das ge{stem}{ending} Ding.")
            c.add("denglform", f"Das {stem}{ending} Ding.")          # without ge-: not a participle
    for stem in rng.sample(stems, 20):
        c.add("denglform", f"Das ist ge{stem}.")                     # ge- without an ending: not a participle
        c.add("denglform", f"{stem}d und {stem}ed")
    for key in [k for k in keys if "-" in k]:
        c.add("denglform", key + "s")                                # plural of a hyphenated word: "Follow-ups"
        c.add("denglform", key[:1].upper() + key[1:] + "s")
        c.add("denglform", f"Die {key}s kommen.")
    for _ in range(20):                                          # phonemes beside phonemes: "Stream-Story"
        a, b = rng.sample(phonemic, 2)
        c.add("denglform", f"{a.capitalize()}-{b.capitalize()} heute")
    for stem in [s for s in phonemic if s.endswith("e") and R.DENGLISCH[s][2:-2].split("_")[-1].lstrip("ˈˌ") in "td"]:
        c.add("denglform", stem + "te")                          # upstream raises KeyError 'ete' here (wanted)
        c.add("denglform", f"Wir {stem}ten gestern.")
    for text in ["Follow-ups", "Check-ins", "E-Mails", "Kick-offs", "Make-ups", "Go-Lives", "Team-Chats",
                 "Online-Meeting", "Meeting-Raum", "Update-Meeting-Termin", "das Meeting-Meeting", "chatte",
                 "Wir chatten.", "Stream-Story", "Smartphone-Screen", "Startup-Style"]:
        c.add("denglform", text)

    rng = rng_for("phrase")
    partners = [k for k in keys if k not in R._PHRASE_ONLY and k not in R._GERMAN_WORDS and "-" not in k]
    for word in sorted(R._PHRASE_ONLY):
        c.add("phrase", word)                                         # alone: stays
        c.add("phrase", f"Das ist {word} hier.")                      # among German words: stays
        partner = rng.choice(partners)
        c.add("phrase", f"{word} {partner}")                          # next to an English word: respelled
        c.add("phrase", f"Das {rng.choice(partners).capitalize()} {word} heute.")
        c.add("phrase", f"{word.capitalize()}s und ge{word}t")        # with an ending or ge-: stays
    for text in ["Thank you", "Thanks for the feedback", "Let's go", "on my way", "Use Case", "Open Source",
                 "No way", "Yes please", "of course", "the best", "Best Case", "fair enough", "Deal of the Day",
                 "Show Case", "on the go", "Fan Shop", "Link in the Bio", "Date Night", "Spa Day", "Stars and Fans",
                 "Note to you", "Prompt for the Tool", "Font of the Shop", "down to the Star", "my Tool", "Way to go"]:
        c.add("phrase", text)

    rng = rng_for("german")
    for word in sorted(R._GERMAN_WORDS):
        c.add("german", word)
        c.add("german", word[:1].upper() + word[1:])
        c.add("german", frame(rng, word))
        c.add("german", f"{word} {rng.choice(partners)}")              # next to an English word: still German

    rng = rng_for("head")
    rests = ["kalender", "verlauf", "speicher", "gäste", "filter", "dienst", "studio", "hotel", "raum", "titel",
             "zimmer", "leiter", "stunde", "bereich", "programm", "musik", "fenster"]
    for head in R._HEADS:
        cap = head[:1].upper() + head[1:]
        for rest in rng.sample(rests, 4):
            c.add("head", cap + rest)
        c.add("head", f"Der {cap}bus kommt.")                          # a rest of three letters: no compound
        c.add("head", (head + rng.choice(rests)).upper())
        c.add("head", f"Mein {head}{rng.choice(rests)} ist voll.")
    for text in ["Teamkalender", "Fitnessstudio", "Spamfilter", "Cocktailbar", "Streamingdienst", "Cloudspeicher",
                 "Partygäste", "Babyphone", "Onlineshop", "Wellnesshotel", "Serverraum", "Chatverlauf"]:
        c.add("head", text)

    rng = rng_for("particle")
    for particle in ["up", "down", "ein", "aus", "an", "ab"]:
        for stem in rng.sample(spelled, 4) + rng.sample(phonemic, 4):
            for ending in rng.sample(["t", "et", "d"], 2):
                word = f"{particle}ge{stem}{ending}"
                c.add("particle", word if rng.random() < 0.6 else word[:1].upper() + word[1:])
    for text in ["upgedatet", "downgeloadet", "eingecheckt", "ausgeloggt", "Upgedatet", "eingeloggt", "abgecancelt",
                 "ausgestreamt", "angechattet", "ausgecheckt", "upgeloadet", "downgegradet", "eingeloggd"]:
        c.add("particle", text)
    for key in sorted((set(R._GERMAN_WORDS) & set(R.DENGLISCH)) | set(R._PHRASE_ONLY)):
        c.add("particle", f"ausge{key}t")

    rng = rng_for("silente")
    for i, stem in enumerate(sorted(R._SILENT_E)):
        for ending in dict.fromkeys(["t", ["st", "te", "ten"][i % 3]]):
            word = f"ge{stem}{ending}"
            c.add("silente", word if i % 2 else word[:1].upper() + word[1:])
    for text in ["gestylt", "gefakt", "Fakt", "gestylte Haare", "Die gefakten Daten."]:
        c.add("silente", text)

    rng = rng_for("doubled")
    doubled_endings = ["en", "et", "est", "t", "st", "te", "ten", "er", "ern", "e"]
    for i, stem in enumerate(s for s in stems if s[-1:] in "bdgkmnpt"):
        word = stem + stem[-1] + doubled_endings[i % len(doubled_endings)]
        c.add("doubled", word)
        if i % 4 == 0:
            c.add("doubled", "ge" + stem + stem[-1] + "t")
    for text in ["bloggen", "committet", "shoppst", "gejobbt", "chatten", "joggen", "geshoppt", "Blogger", "jobben"]:
        c.add("doubled", text)

    rng = rng_for("compound")
    seconds = list(dict.fromkeys(R.SECOND_PARTS))
    for second in seconds:
        firsts = rng.sample(FIRST_PARTS, 3)
        # eSpeak finds the boundary after most first parts by itself; after "Milch" (st) and "Arbeits" (sp) it does
        # not (found once by asking eSpeak about ~120 first parts), so the rule really splits there
        firsts[0] = "Milch" if second.startswith("st") else "Arbeits"
        for first in firsts:
            c.add("compound", first + second)
        c.add("compound", frame(rng, rng.choice(FIRST_PARTS) + second))
    for first in ST_SP_FIRST:
        for second in rng.sample(seconds, 4):
            c.add("compound", first + second)
    for word in sorted(R.NOT_COMPOUNDS):
        c.add("compound", word)
        c.add("compound", word[:1].upper() + word[1:])
        c.add("compound", frame(rng, word[:1].upper() + word[1:]))
    for piece in R.NOT_INSIDE:
        cap = piece[:1].upper() + piece[1:]
        for second in rng.sample(seconds, 2):
            c.add("compound", cap + second)
        c.add("compound", rng.choice(FIRST_PARTS) + piece + rng.choice(seconds))
    for text in ["Fensterstock", "Geisterstunde", "Meisterstück", "Polsterstuhl", "Musterstück", "Klosterstube",
                 "Bewertungsportal", "Preistabelle", "Neuinstallierung", "Westernstiefel", "Registerstelle",
                 "Pflasterstein", "Transportstrecke", "Kristallstein", "Flüsterstimme", "Ministerstuhl",
                 "Sportstunde", "Stadtstraße", "Spielstand", "Stammspieler", "Speisestärke", "Bahnsteig",
                 "Hauptstadt", "Viertelstunde", "Haltestelle", "Arbeitsspeicher", "verstanden", "Beispiel",
                 "Ostseestrand", "Lieblingsstück", "Feuerstelle", "Fahrradständer", "Bahnhofsstraße"]:
        c.add("compound", text)

    for pattern, _said in R.INTERJECTIONS:
        sample = {"h+m+": "hmm", "m+h+m+": "mhm", "p+f+": "pff", "p+s+t+": "psst", "p+s+": "pss",
                  "(?:ha){2,}h?": "haha", "(?:hi){2,}h?": "hihi", "(?:he){2,}h?": "hehe",
                  "(?:ho){2,}h?": "hoho"}.get(pattern, pattern)
        long = re.sub(r"(.)", lambda m: m[1] * 2, sample) if pattern.endswith("+") else sample + sample[-2:] + "h"
        for text in [sample, sample.capitalize(), sample.upper(), long, f"Na, {sample}, das ist es.",
                     f"Ein{sample}wort", f"{sample}-artig", f"{sample.capitalize()}!", f"x{sample}"]:
            c.add("interj", text)
    for text in ["Hmmm, hahaha und Pffff.", "Ohm und Humm", "hihihih", "HaHaHa", "hahaha!", "Hehehe", "hm",
                 "Aha-Erlebnis", "Ups, sorry.", "Hey du!", "Juhu, endlich!", "Oha.", "Hmm?", "mmh", "ha", "hi",
                 "Haha-Moment", "aha.", "Psst!", "pst", "Pfffffft"]:
        c.add("interj", text)


# ------------------------------------------------------------------------------------------------ expressive_de

def expressive_cases(c):
    rng = rng_for("fix")
    for pattern, _said in E._PRONUNCIATION_FIXES:
        source = pattern.pattern
        word = re.sub(r"\\b|\(\?=.*\)$", "", source)
        if "damit" in source:
            continue
        if pattern.flags & re.IGNORECASE:
            forms = [word, word.capitalize(), word.upper()]
        else:
            forms = [word, word.lower(), word + "x"]                 # case-sensitive: the other forms stay
        for form in forms:
            c.add("fix", frame(rng, form))
        c.add("fix", word)
    for text in ["Was machst du damit?", "damit.", "Damit!", "damit , sagte er", "Er spielt damit",
                 "damit du kommst", "Damit wir es schaffen, laufen wir.", "Was soll ich DAMIT;", "damit:",
                 "Und damit basta.", "Gib mir das damit ich lese.", "damitx", "Nicht damit…"]:
        c.add("fix", text)
    for text in ["5 KB", "12 GB", "1 TB Speicher", "3 MB/s", "Das Byte und die Bytes.", "offline und online",
                 "Offline-Modus", "onlain", "ONNX-Modell", "Die APIs und die CPUs.", "LLMs und URLs",
                 "KI-gestützt", "Die AI kann das.", "JSON und json", "HTTPS statt HTTP"]:
        c.add("fix", text)

    rng = rng_for("tag")
    bodies = ["Das ist schön.", "Wir schaffen das!", "Hallo, wie geht's?", "Das hat nicht geklappt.",
              "Schau dir das an.", "Ich weiß es nicht."]

    def place(tag, i):
        body = rng.choice(bodies)
        words = body.split(" ")
        return [f"{tag} {body}", f"{words[0]} {tag} {' '.join(words[1:])}", f"{body} {tag}"][i % 3]

    i = 0
    for table in (E.STYLE_ALIASES, E.PARALINGUISTIC_ALIASES):
        for key in table:
            for tag in (f"[{key}]", f"({key})", f"<{key}>"):
                c.add("tag", place(tag, i))
                i += 1
            c.add("tag", place(f"[{key.upper()}]", i))
            if rng.random() < 0.3:
                c.add("tag", f"[ {key.capitalize()} ]")
    for text in ["[lacht]", "[seufzt]", "[warm]", "[warm] [lacht]", "<laugh><laugh>", "[warm][begeistert] Hallo",
                 "[warm] Hallo. [traurig] Tschüss. [lacht]", "[lacht] [puh] [ähm]", "Hallo [foo] Welt",
                 "(bar) Hallo", "<baz> Hallo", "[lacht laut] Hallo", "[" + "a" * 33 + "] Hallo",
                 "(" + "x" * 40 + ") Hallo", "[" + "b" * 32 + "] Hallo", "[[lacht]] Hallo", "[(lacht)] Hallo",
                 "[] Hallo", "() Hallo", "<> Hallo", "[lacht Hallo", "lacht] Hallo", "<clear_throat> Also.",
                 "<clear throat> Also.", "[clear throat] Also.", "(räuspert sich) Also.", "Hallo. [lacht] Wie geht's?",
                 "[ähm]", "[ähm] [ähm] [ähm]", "<uhm> ja <relief>", "[seufzt] [gähnt] [hm]", "[gut gelaunt] Juhu",
                 "[GUT GELAUNT] Juhu", "[gut  gelaunt] Juhu", "<LAUGH> Ha", "<Laugh_> Ha", "<lacht>", "(lacht)",
                 "[lacht].", "[lacht], dann [lacht]!", "Text [lacht]text", "[warm]Hallo", "Hallo[lacht]",
                 "[begeistert] [lacht] Oh wow, schau dir das an! [traurig] Schade.", "[whisper] (flüstert) <whisper>",
                 "[lachen] [lachend] [laughs]", "[[s_t_ɾ_ˈiː_m]] und [lacht]"]:
        c.add("tag", text)

    rng = rng_for("style")
    for name in E.STYLES:
        c.add("style", rng.choice(SHORT), name)
        c.add("style", f"[lacht] {rng.choice(SHORT)}", name)
    for alias in E.STYLE_ALIASES:
        c.add("style", rng.choice(SHORT), alias)
    for style in ["Warm", " flüstert ", "WHISPER", "robot", "<laugh>", "lacht", "", "neutral ", "Gut Gelaunt"]:
        c.add("style", rng.choice(SHORT), style)
    c.add("style", "[happy] Ich bin froh. Und jetzt traurig.", "sad")
    c.add("style", "[foo] Ein Stil, den es nicht gibt.", "warm")


# ------------------------------------------------------------------------------------------------ textsplit

def answer_alternatives():
    """The answers of textsplit._ANSWERS_DE, spelled out: "mach(?:e)? ich" -> "mach ich", "mache ich"."""
    body = re.fullmatch(r"\(\?i\)\^\(\(\?:(.*)\)\),", T._ANSWERS_DE)[1]
    out = []
    for alternative in body.split("|"):
        forms = [""]
        for piece in re.findall(r"\(\?:[^)]*\)\?|.\?|.", alternative):
            if piece.endswith("?"):
                optional = piece[3:-2] if piece.startswith("(?:") else piece[:-1]
                forms = [f + extra for f in forms for extra in ("", optional)]
            else:
                forms = [f + piece for f in forms]
        out += forms
    for answer in out:
        assert re.match(T._ANSWERS_DE, answer + ","), answer
    return out


def not_an_end_alternatives():
    """The abbreviations of textsplit._NOT_AN_END_DE ("ca", "bzw", ...), read from the pattern."""
    group = re.search(r"\(\?:((?:[a-zäöü]+\|)+)\[a-zäöü\]\)", T._NOT_AN_END_DE.pattern)[1]
    return group.rstrip("|").split("|")


def textsplit_cases(c):
    rng = rng_for("split")
    for abbreviation in not_an_end_alternatives():
        c.add("split", f"Das kostet {abbreviation}. Fünf Euro.")
        c.add("split", f"Siehe {abbreviation.capitalize()}. Drei steht dort.")
        c.add("split", f"Text ({abbreviation}. Zwei) und mehr.")
        c.add("split", f"X{abbreviation}. Neuer Satz.")                    # inside a word: a sentence end
    for letter in "abcdefghijklmnopqrstuvwxyzäöü":
        c.add("split", f"Herr {letter.upper()}. Meier kommt. Danach {letter}. Punkt.")
    for text in ["Am 3. Mai war es. Der 2. Tag kam.", "Es waren 3. Dann ging es.", "Das war 2025. 2026 wird besser.",
                 "Das war gut. Übermorgen auch.", "Das war gut. danach nicht.", "Gut.Neu", "Gut!Neu", "Ende… Neu",
                 "Wirklich?! Ja.", "Nein!!! Doch.", "U.S.A. Und dann.", "Das kostet ca. 5 Euro. Danach mehr.",
                 "Es ist 12 Uhr. Wir gehen.", "Er kam (endlich.) Dann ging er.", "Er rief: „Hallo.“ Dann ging er.",
                 "Er sagte »Nein.« Dann ging er.", "Er sagte 'Nein.' Dann ging er.", "Ok. [lacht] Gut.",
                 "Mr. Smith kam. Mrs. Smith nicht.", "z. B. Äpfel. Und Birnen.", "Ja. Nein. Vielleicht. 3. 4.",
                 "Satz eins.\n\nSatz zwei.", "Satz eins.\tSatz zwei.", "Satz eins.\u00a0Satz zwei.",
                 "Satz eins.\ufeffSatz zwei.", "Satz eins.\u2028Satz zwei.", "Satz eins.\x85Satz zwei.",
                 "Satz eins.\x1cSatz zwei.", "Satz eins. \u3000Satz zwei."]:
        c.add("split", text)
    for close in "\"')]“»":
        c.add("split", f"Er sagte Nein.{close} Dann ging er.")
        c.add("split", f"Er sagte Nein!{close} 2 Tage später.")
    for opening in "\"'([„»":
        c.add("split", f"Das war gut. {opening}Neu ist das.")
        c.add("split", f"Das war gut? {opening}3 Leute kamen.")
    for mark in ".!?…":
        c.add("split", f"Das war gut{mark} Neu ist das.")
        c.add("split", f"Das war gut{mark}{mark} Ärger gab es.")

    for answer in answer_alternatives():
        cap = answer[:1].upper() + answer[1:]
        for word in sorted(T._JOINING_DE):
            c.add("answer", f"{cap}, {word} du willst.")
        for word in ["ich", "das", "wir", "morgen", "Danke"]:
            c.add("answer", f"{cap}, {word} mache das gleich.")
        c.add("answer", f"{answer.upper()}, ich bin dran.")
        c.add("answer", f"{cap},")                               # nothing after the comma yet
        c.add("answer", f"{cap}, ok")
        c.add("answer", f"{cap} , ich auch.")                     # a space before the comma: no answer
        c.add("answer", f"Ja {answer}, ich auch.")                # not at the start
        c.add("answer", f"{cap}, ")
        c.add("answer", f"{cap},ich gleich.")
    for text in ["Mach ich, ich vergrößere die Überschrift.", "Mach ich, sobald du willst.", "Gerne, gern.",
                 "Passt, passt, passt.", "Erledigt, und zwar sofort!", "Stimmt, 3 Leute kamen.", "Fertig, ...",
                 "Alles klar, [lacht] das wird gut.", "Kein Problem, — wirklich nicht."]:
        c.add("answer", text)

    for text in ["Hallo", "Hallo :)", "Hallo :-)", "Hallo,", "Hallo:", "Hallo;", "Hallo …", "Hallo…", "Hallo!",
                 'Er sagte "Hallo"', 'Er sagte "Hallo."', "Er sagte (Hallo)", "Hallo 😀", "Hallo 😀.", "Hallo .",
                 "Hallo   ", "Hallo\n", "Hallo\ufeff", "Hallo ,", "Hallo :", "Hallo !?", "Hallo ...", "3", "3.",
                 "Hallo »Welt«", "Hallo ’Welt’", "Hallo ]", "Hallo -", "Hallo —", "Ende ;)", ":)", "😀"]:
        c.add("finished", text)

    rng = rng_for("shorter")
    words = ("Haus Garten Straße Wagen Fenster Kaffee Brot Wasser Stunde Freund Arbeit Zeitung Himmel Abend "
             "Morgen Nachbar Fahrrad Brücke Kirche Schule Bahnhof Wohnung Küche Treppe Sommer Winter").split()

    def long_sentence(n, comma_every=0, mark=","):
        out = []
        for i in range(n):
            word = rng.choice(words)
            out.append(word + (mark if comma_every and i % comma_every == comma_every - 1 and i < n - 1 else ""))
        return "Der " + " ".join(out) + "."

    for comma_every in (0, 6, 12, 40):
        c.add("shorter", long_sentence(140, comma_every))
    c.add("shorter", long_sentence(140, 8, ";"))
    c.add("shorter", long_sentence(140, 8, ":"))
    c.add("shorter", long_sentence(300, 0))
    c.add("shorter", "Donaudampfschifffahrtsgesellschaftskapitänsmützen" * 14 + ".")        # one word: too long
    c.add("shorter", "Kurz " + "Rindfleischetikettierungsüberwachungsaufgabenübertragung" * 12 + ".")
    c.add("shorter", "-".join(["Fahrradständer"] * 60) + ".")
    c.add("shorter", " — ".join(long_sentence(20)[:-1] for _ in range(8)) + ".")
    # too long, cut in halves; the first half is only tags that are taken out (disabled sounds): nothing to say
    c.add("shorter", "[seufzt] " * 130 + long_sentence(110)[4:])
    c.add("shorter", "[lacht] " * 130 + long_sentence(110)[4:])


# ------------------------------------------------------------------------------------------------ text.py, Unicode

PYTHON_SPACE = [chr(i) for i in range(0x110000) if chr(i).isspace()]
# Assigned in Unicode 17 (Node 26: /\p{Assigned}/u), unassigned in Python 3.14's Unicode 16 (category "Cn"); found
# once with `node -e` against unicodedata.category: a currency sign, a Latin case pair, digits, a combining mark,
# emoji, letters of new scripts, CJK extension J.
UNICODE_17 = {"\u20c1": "Sc", "\ua7ce": "Lu", "\ua7cf": "Ll", "\ua7d2": "Lu", "\U00011de0": "Nd", "\U00011de9": "Nd",
              "\u1acf": "Mn", "\U0001f6d8": "So", "\U0001faea": "So", "\U00010940": "Lo", "\U00016ea0": "Lu",
              "\U00016ebb": "Ll", "\U000323b0": "Lo", "\u0c5c": "Lo", "\U0001e6c0": "Lo", "\u2b96": "So"}


def text_cases(c):
    for char in [chr(k) for k in X._QUOTES]:
        c.add("norm", f"Er sagte {char}Hallo{char} und ging.")
        c.add("norm", f"Das{char}s gut{char}")
    for text in ["Und dann... nichts.", "Und dann.... nichts", "Und dann.. nichts", "Und dann. . . nichts.",
                 "a--b", "a---b", "a - b", "a-b", "a -b", "a- b", "Ende --", "-- Anfang", "1 - 2", "x — y",
                 "x – y", "x ― y", "„Zitat“", "‚Zitat‘", "«Zitat»", "»Zitat«", "{Klammer}", "[Klammer]",
                 "‹Zitat›", "‟Zitat”", "`Zitat´", "‛Zitat’", "Wort…Wort", "......"]:
        c.add("norm", text)
    for char in PYTHON_SPACE + ["\ufeff", "\u200b", "\u180e"]:
        name = f"U+{ord(char):04X}"
        c.add("norm", f"Das{char}ist{char}gut.")
        c.add("norm", f"{char}Start und Ende{char}")
        c.add("norm", f"Es sind 5{char}km und 10{char}000 Euro, {name}.")

    for text in ["Die ﬁrma", "ﬂach", "Schiﬀ", "ﬃzient", "ﬄ", "ﬅ", "Gaﬆhaus", "ＡＢＣ", "Ｈａｌｌｏ", "１２３", "１２：３０ Uhr",
                 "５％", "x²", "10³ Meter", "²", "½", "¼ Stunde", "¾", "⅓", "1½ Liter", "20℃", "5㎞", "3㎏", "2㎖",
                 "100㎒", "Ⅻ", "Ⅳ", "ⅻ", "Kapitel Ⅲ.", "①②③", "⑳", "⓪", "e\u0301", "Mu\u0308ller",
                 "Flu\u0308gel", "a\u0308", "A\u030a", "№ 5", "™", "℡", "‥", "︰", "﹐", "x\u2010y", "x\u2011y",
                 "⁻¹", "H₂O", "CO₂", "km²", "m³", "ℌ𝔞𝔩𝔩𝔬", "𝐇𝐚𝐥𝐥𝐨", "𝟏𝟐𝟑", "𝟙𝟚", "ｶﾀｶﾅ", "㍿", "㌔", "ǅemal",
                 "Ǆ", "ĳ", "ŉ", "ſ", "ẞ", "Ω", "K", "Å", "µ", "ﾟ", "\u2126hm", "\u00b5m", "1\u20442",
                 "x\u0338", "Cafe\u0301", "Rei\u00dfverschlu\u00df", "IJssel"]:
        c.add("nfkc", text)

    for text in ["geht's", "Hans' Hut", "Rock'n'Roll", "o'clock", "'s ist gut", "gibt's?", "3.5", "3,5", "3:5",
                 "U.S.A.", "z.B", "a.b.c", "Hallo.Welt", "Hallo,Welt", "Hallo!Welt", "!!", "?!", "!?", "?!?",
                 "Wow!!", "Was?!", "Echt?!?", ",,", ";;", "::", "Ja;;nein", "(Klammer)", "Er (sagt) es.",
                 "\"Zitat\"", "'Zitat'", "Wort'", "'Wort", "Mr. Smith", "mrs. Smith", "ms. Smith", "dr. Who",
                 "prof. X", "st. Pauli", "jr. und sr.", "Team A vs. Team B", "5 etc. mehr", "ST. Pauli",
                 "MR. X", "Etc. pp.", "፩.፪", "፩,፪", "፩:፪", "𐩀.𐩁", "٣.٤", "३.४", "Ⅻ.Ⅳ", "x.y", "ä.ö", "1.a",
                 "a.1", "J.R.R. Tolkien", "A. B. C.", "e.V.", "Dipl.-Ing.", "Abs. 3", "Jh. 19"]:
        c.add("chunks", text)

    for text in ["MEETİNG", "lıke", "HİHİ", "hıhı", "İstanbul", "ıch", "LİKE", "Lİke", "HAHAHİ", "hiHİ", "STRİNG",
                 "TİCKET", "uPDATE", "UPDATE", "Meſſe", "ſtreamen", "ſtadt", "\u212aick-off", "\u212aICK",
                 "STRAẞE", "Straẞe", "ΣΟΦΙΑ", "σοφία", "ΟΔΟΣ", "Mee\u00adting", "Bahn\u200bsteig", "Up\u200ddate",
                 "Hal\u200clo", "\ufeffHallo", "Hal\ufefflo", "\u200eHallo\u200f", "\u202aHallo\u202c",
                 "\u2066Hallo\u2069", "\u202eolleH", "😀", "👍🏽", "👨‍👩‍👧", "🇩🇪", "❤️", "🏳️‍🌈", "1️⃣ Punkt",
                 "#️⃣", "Ich 😀 dich", "🥔🥔🥔", "東京", "東京タワー", "مرحبا", "שלום", "नमस्ते", "१२३", "١٢٣",
                 "۱۲۳", "𝟏𝟐𝟑", "５ km", "10\u00a0000", "1\u202f000", "10\u2009000", "5\u00a0km", "5\u202f%",
                 "12\u00a0€", "\x00", "Hallo\x00Welt", "\x07Hallo\x07", "Hallo\x1bWelt", "Hallo\x7fWelt",
                 "Hallo\x80Welt", "Hallo\x9fWelt", "\ue000", "\ue0000\ue001", "\ue002", "\ue003", "\ue0030\ue004",
                 "Hallo\ue001Welt", "Text\ue000x\ue001", "\U000f0000", "\U0010fffd", "\ufffd", "\ufffe",
                 "Москва", "Αθήνα", "ᚠᚢᚦ", "Ǆemal", "Smørrebrød", "Ångström", "façade", "Œuvre", "naïve",
                 "Ⅷ. Kapitel", "MEETİNGS", "Teamİ", "gestylt\u0307", "Café\u0301"]:
        c.add("unicode", text)
    for text in ["Hallo, < >, Welt.", "Text (《 》) mehr.", "Na < > ja", "Ja: < > < >; gut."]:
        c.add("unicode", text)                   # a piece of only "< >": eSpeak answers "_", a word without phonemes
    for char, category in UNICODE_17.items():
        c.add("unicode", f"Neu{char}Zeichen")
        c.add("unicode", f"Das {char} ist neu ({category}).")
        c.add("unicode", char)

    for text in ["", " ", "\n", "\t\t", "\u3000", "\ufeff", ".", "...", "!?", "—", ",", ":", ";", "?", "-", "_",
                 "😀", "🥔🥔🥔", "👍🏽👍🏽", "[]", "()", "<>", "[[", "]]", "[[s_t]]", "[[s_t_ɾ_ˈiː_m]] los",
                 "a", "A", "ß", "ẞ", "x", "q.", "'", "''", '"', "\\", "/", "|", "*", "~", "^", "`", "§", "%", "&",
                 "@", "#", "=", "+", "€", "°", "...!!!???", " . , ; : ", "😀 😀. 😀!", "\u200b", "\u00ad"]:
        c.add("edge", text)


# ------------------------------------------------------------------------------------------------ books

def book_language(path):
    head = path.read_text(encoding="utf-8", errors="replace")[:4000]
    found = re.search(r"^Language:\s*(\w+)", head, re.MULTILINE)
    return found[1] if found else ""


def book_text(path):
    """Paragraphs of a Project Gutenberg plain text without its header and licence trailer
    (as kartoffel-wasm's tools/make_corpus.py does it)."""
    raw = path.read_text(encoding="utf-8", errors="replace")
    start = re.search(r"\*\*\* ?START OF (THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\n", raw)
    end = re.search(r"\*\*\* ?END OF (THE|THIS) PROJECT GUTENBERG EBOOK", raw)
    body = raw[start.end() if start else 0:end.start() if end else len(raw)].replace("\r\n", "\n")
    paragraphs = [re.sub(r"\s+", " ", p).strip() for p in re.split(r"\n\s*\n", body)]
    return [p for p in paragraphs if p and "gutenberg" not in p.lower()]


def book_sentences(paragraphs):
    out = []
    for paragraph in paragraphs:
        for sentence in re.split(r"(?<=[.!?…])\s+(?=[A-ZÄÖÜ\"»„(])", paragraph):
            sentence = sentence.strip()
            if 12 <= len(sentence) <= 400:
                out.append(sentence)
    return out


def book_cases(c):
    rng = rng_for("gutenberg")
    books = sorted(GUTENBERG.glob("pg*.txt"))
    german = [b for b in books if book_language(b) == "German"]
    english = [b for b in books if book_language(b) == "English"]
    pool = [s for b in german for s in book_sentences(book_text(b))]
    rng.shuffle(pool)
    for sentence in pool[:2050]:
        c.add("gutenberg", sentence)
    for _ in range(80):                          # two or three sentences in a row
        i = rng.randrange(len(pool) - 3)
        c.add("gutenberg", " ".join(pool[i:i + rng.choice([2, 3])]))
    english_pool = [s for b in english for s in book_sentences(book_text(b))]
    rng.shuffle(english_pool)
    for sentence in english_pool[:50]:            # English text: Denglisch everywhere
        c.add("english", sentence)
    return pool


def long_cases(c, pool):
    rng = rng_for("long")

    def text_of(length, sources):
        parts = []
        while sum(len(p) + 1 for p in parts) < length:
            parts.append(rng.choice(sources))
        return " ".join(parts)

    c.add("long", text_of(10_000, pool))
    c.add("long", text_of(50_000, pool))
    mixed = sorted((t for t in c.texts("abbr", "month", "numdate", "clock", "money", "unit", "ordinal", "dengl",
                                       "tag", "answer") if t.strip()), key=stable_hash)
    parts = []
    while sum(len(p) + 1 for p in parts) < 10_000:
        parts.append(mixed[len(parts)])
    c.add("long", " ".join(parts))
    c.add("long", unicodedata.normalize("NFD", text_of(3_000, pool)))
    c.add("long", "\n\n".join(text_of(800, pool) for _ in range(6)))


# ------------------------------------------------------------------------------------------------ fixtures

def fixture_cases(c):
    import ast
    fixtures = UPSTREAM / "tests" / "fixtures"
    for name in ("spell-de.json", "respell-de.json"):
        for case in json.loads((fixtures / name).read_text(encoding="utf-8"))["cases"]:
            c.add("fixture", case[0])
    for line in (fixtures / "mark-phrases-de.txt").read_text(encoding="utf-8").splitlines():
        if line.strip():
            c.add("fixture", line)
    for text in json.loads((ROOT / "test" / "texts.json").read_text(encoding="utf-8")):
        c.add("fixture", text)
    for name in ("test_expressive_de.py", "test_respell_de.py", "test_spell_de.py", "test_german.py",
                 "test_frontend.py"):
        tree = ast.parse((UPSTREAM / "tests" / name).read_text(encoding="utf-8"))
        docstrings = {id(node.body[0].value) for node in ast.walk(tree)
                      if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef)) and node.body
                      and isinstance(node.body[0], ast.Expr) and isinstance(node.body[0].value, ast.Constant)}
        for node in ast.walk(tree):
            if (isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in docstrings
                    and 1 < len(node.value) <= 400 and "import " not in node.value and "\n" not in node.value
                    and not re.fullmatch(r"[A-Za-z_.]+", node.value)):
                c.add("fixture", node.value)


# ------------------------------------------------------------------------------------------------ mixtures

def mix_cases(c):
    rng = rng_for("mix")
    pool = [t for t in c.texts("abbr", "code", "month", "numdate", "clock", "group", "money", "unit", "decimal",
                               "decade", "line", "ordinal", "range", "negative", "symbol", "number", "dengl",
                               "denglform", "phrase", "german", "head", "particle", "silente", "doubled",
                               "compound", "interj", "fix", "tag", "split", "answer", "finished", "norm", "nfkc",
                               "chunks", "unicode", "edge", "gutenberg")
            if len(t) <= 160]
    separators = [" ", " ", ", ", ",", ". ", ".", "\n", ": ", ":", "\n\n"]
    styles = list(E.STYLES) + ["flüstert", "begeistert"]
    # Each mixture picks its parts by a hash rank of its own, so a new entry elsewhere in the corpus changes only
    # the few mixtures it ranks into (the kept eSpeak replies of coverage.py stay useful).
    keyed = [(stable_hash(t), t) for t in pool]
    made, j = 0, 0
    while made < 2100:
        r = random.Random(f"{SEED}-mix-{j}")
        j += 1
        salt = r.getrandbits(64)
        parts = [t for _, t in heapq.nsmallest(r.randint(2, 6), keyed,
                                               key=lambda ht: ((ht[0] ^ salt) * 0x9E3779B97F4A7C15) % 2 ** 64)]
        r.shuffle(parts)
        text = parts[0]
        for part in parts[1:]:
            text += r.choice(separators) + part
        style = r.choice(styles) if r.random() < 0.08 else None
        made += c.add("mix", text, style)


def write(c):
    with open(OUT, "w", encoding="utf-8", newline="\n") as f:
        for row in c.rows:
            line = json.dumps(row, ensure_ascii=False)
            # Characters some line readers take as a line break (str.splitlines) stay escaped.
            line = line.replace("\x85", "\\u0085").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
            f.write(line + "\n")


def main():
    c = Corpus()
    spell_cases(c)
    respell_cases(c)
    expressive_cases(c)
    textsplit_cases(c)
    text_cases(c)
    pool = book_cases(c)
    fixture_cases(c)
    mix_cases(c)
    long_cases(c, pool)
    write(c)
    for category, n in c.count.items():
        print(f"{category:10} {n:6}")
    print(f"{'total':10} {len(c.rows):6}  -> {OUT}")


if __name__ == "__main__":
    main()
