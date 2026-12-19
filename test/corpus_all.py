"""The whole parity corpus of the text stage, as one JSON-lines file ({"id", "text", "style"}):

1. test/corpus/corpus.jsonl: generated from the rules and tables themselves (test/corpus/make_corpus.py), with free
   German sentences from public-domain books and random combinations;
2. test/corpus/kartoffel.jsonl: the corpus kartoffel-wasm made for another German front end (dev and holdout of
   kartoffel-wasm/tools/make_corpus.py: Gutenberg sentences and normalizer cases), text this port was not built on;
3. the texts of test/texts.json (the gold of test/gold.py) and the inputs of upstream's shared cases
   (tests/fixtures/spell-de.json, respell-de.json);
4. a few inputs that imitate the front end's own placeholders (private use characters U+E000-U+E004), and a few
   with the code points whose NFKC or case mapping differs between a JavaScript engine with Unicode 17 and Python's
   Unicode 16.0 (found by test/text-unicode.mjs: U+A7F1 in NFKC, U+A7CE, U+A7D2, U+A7D4, U+16EA0-U+16EB8 in lower()).

    python3 -I test/corpus_all.py OUT.jsonl
"""
import json
import os
import sys

W = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def read(path):
    return [json.loads(line) for line in open(path, encoding="utf-8") if line.strip()]


def main():
    items = []
    for x in read(W + "/test/corpus/corpus.jsonl"):
        items.append({"id": x["id"], "text": x["text"], "style": x.get("style")})
    for x in read(W + "/test/corpus/kartoffel.jsonl"):
        items.append({"id": "kartoffel-" + x["id"], "text": x["text"], "style": None})
    for i, t in enumerate(json.load(open(W + "/test/texts.json", encoding="utf-8"))):
        items.append({"id": f"gold-{i}", "text": t, "style": None})
    up = W + "/.work/upstream/tests/fixtures/"
    for name in ("spell-de", "respell-de"):
        for i, (t, _) in enumerate(json.load(open(up + name + ".json", encoding="utf-8"))["cases"]):
            items.append({"id": f"fixture-{name}-{i}", "text": t, "style": None})
    placeholders = [
        "Vor \ue0000\ue001 nach.", "A \ue003" + "0\ue004 B [lacht] C.", "[lacht] \ue0031\ue004 und \ue0030\ue004.",
        "x\ue000-1x Wort.", "Meeting\ue002Update.", "\ue000\ue001", "[lacht] \ue003٣\ue004 Text.", "Teil \ue000 1_0\ue001 hier.",
        "[[s_t_ˈɑː_ɾ]] Start-[[x]]-Ende.", "Bahn-[[s_t]]-steig und [[k_l]]-Problem.", "\ue003\ue004 [puh] \ue003-1\ue004.",
    ]
    for i, t in enumerate(placeholders):
        items.append({"id": f"placeholder-{i}", "text": t, "style": None})
    engine = [
        "Das \ua7f1 ist neu.", "\ua7f1\ua7f1 Haus 5 km.", "Kosten: 5\ua7f1 Euro.", "Bahn\ua7f1steig und \ua7f1tation.",
        "\ua7ce 3. Stock und \ua7d2 im 2. Bezirk.", "Am \ua7d4 3. Mai.", "\U00016ea0\U00016ea1 der 3. Platz [lacht] gut.",
        "[\ua7ce] Hallo.", "Mach ich, \ua7d2 sofort.", "MEETİNG \ua7f1 und \ua7ce\ua7cf.",
    ]
    for i, t in enumerate(engine):
        items.append({"id": f"engine-{i}", "text": t, "style": None})
    # where a slice counts code points and not UTF-16 units: a placeholder lookalike and a word too long to speak,
    # each with characters outside the BMP
    sliced = [
        "x \ue000\U0001F600 y.", "Wort \ue003\U0001F600 [lacht] z.", "\ue000\U0001F600\U0001F600\ue001 Text.",
        "Bä\U0001F600" * 260 + ".", "Das ist " + "Hä\U0001F954lo" * 150 + " so.", "\U0001F600" * 30 + "Bahnhofstraße" * 60 + ".",
    ]
    for i, t in enumerate(sliced):
        items.append({"id": f"slice-{i}", "text": t, "style": None})
    # str.isupper() of a capital umlaut before a number's noun ("1 Übung" -> "ein")
    upper = ["Er macht 1 Übung.", "Nur 1 Ärztin kam.", "Es gab 1 Öl und 1 Äpfel.", "1 Ölwechsel kostet 1990 Euro.",
             "Seit 1 Übergang, 1 Ära und 1 Ödnis.", "Das Upgrade-Übungsmeeting war 1 Übel."]
    for i, t in enumerate(upper):
        items.append({"id": f"upper-{i}", "text": t, "style": None})
    ids = [x["id"] for x in items]
    if len(ids) != len(set(ids)):
        raise SystemExit("duplicate ids")
    with open(sys.argv[1], "w", encoding="utf-8") as f:
        for x in items:
            f.write(json.dumps(x, ensure_ascii=False) + "\n")
    print(f"{len(items)} inputs")


if __name__ == "__main__":
    main()
