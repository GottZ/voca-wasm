"""What the text stage makes of eSpeak NG's output, for outputs real eSpeak rarely or never gives: every inventory phone
and FALLBACK entry with stress marks, combining marks, length marks, language tags, format characters and parentheses;
unknown symbols; several words. For test/text-synth.mjs (the same in TypeScript).

    python3 -I test/espeak_synth.py OUT.jsonl
"""
import json
import os
import random
import sys

W = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [W + "/.work/upstream/src"]
os.environ["TINY_VOCA_ESPEAK"] = "wasm"
from tiny_voca import text as T     # noqa: E402

T.set_de_revision(3)
rng = random.Random(1219)
base = list(T.PHONES) + list(T.FALLBACK) + ["ʔ", "χ", "ɬ", "ʀ", "ɐ̯", "ɪ̯", "ʏ", "ʏː", "ɑ̃ː", "ɔ̃ː", "œ̃", "ɛ̃ː", "n̩", "l̩", "m̩",
                                              "ɹ̩", "aː", "oːː", "i̯", "u̯", "t͡s", "p͡f", "ç", "x", "1", "ʊɐ", "??", "ɜː", "əʊ", "ʒ"]
marks = ["\u0303", "\u0329", "\u0325", "\u0361", "\u032f", "\u0308", "\u0301", "ː", "\u200d", "\u00ad", "\u200b", "\ufeff"]


def unit():
    u = rng.choice(base)
    r = rng.random()
    if r < 0.25:
        u = rng.choice(["ˈ", "ˌ"]) + u
    elif r < 0.3:
        u = u + rng.choice(["ˈ", "ˌ"])
    elif r < 0.35:
        u = "ˈˌ" + u
    if rng.random() < 0.2:
        u = u + rng.choice(marks)
    if rng.random() < 0.05:
        u = "(" + u + ")"
    return u


def word():
    w = "_".join(unit() for _ in range(rng.randrange(1, 7)))
    if rng.random() < 0.08:
        w = rng.choice(["(en)", "(de)", "(fr)", "(_en_)", "(en-us)"]) + w
    if rng.random() < 0.05:
        w = w + rng.choice(["(de)", "(en)"])
    if rng.random() < 0.05:
        w = "_" + w
    return w


cases = [p for p in base] + [m + p for p in base for m in ("ˈ", "ˌ")] + [p + m for p in base for m in marks]
cases += [" ".join(word() for _ in range(rng.randrange(1, 6))) for _ in range(6000)]
cases += ["", " ", "_", "__", "ˈ", "(en)", "(en)(de)", "\u200d", "a b\tc\nd", "a\u2028b", "ˈa_ˈb_ˈc ˌd_ˈe"]
with open(sys.argv[1], "w", encoding="utf-8") as f:
    for s in cases:
        words = T.one_main_stress(T.parse_espeak(s))
        try:
            p = T.tokenize([(False, words)])
            out = {"symbols": list(p.symbols), "ids": list(p.ids), "stress": list(p.stress), "unknown": list(p.unknown)}
        except T.NothingToPronounce:
            out = {"nothing": True}
        f.write(json.dumps({"ipa": s, "words": words, "out": out}, ensure_ascii=False) + "\n")
print(f"{len(cases)} outputs")
