"""Inputs at the limits of the text stage, run by Python with a stand-in eSpeak (deterministic, logs every request), for
test/text-limits.mjs: very long words and texts, Python's recursion limit, many distinct characters, the word cache
of the compound rule (lru_cache, 65536 words), and int() of odd strings.

    python3 -I test/text_limits.py OUT.jsonl [NAME ...]      (NAME: only these inputs, and no int() cases)
"""
import json
import os
import sys

W = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [W + "/py", W + "/.work/upstream/src"]
os.environ["TINY_VOCA_ESPEAK"] = "wasm"
import voca_front as F                    # noqa: E402
from tiny_voca import text_de as D        # noqa: E402

REQUESTS = []


class Fake:
    """eSpeak stand-in: one fixed word per piece, every request logged."""
    def ask(self, request):
        REQUESTS.append(request)
        if "text" in request:
            return {"ipa": "ʃ_t_ˈa_t" if request["text"].startswith("Zz") else "b_ˈa_l"}
        return {"ipas": ["h_ˈa_l_oː" for _ in request["pieces"]]}


def letters(n):
    s = ""
    while True:
        s = "abcdefghijklmnopqrstuvwxyz"[n % 26] + s
        n //= 26
        if not n:
            return s


def inputs():
    yield "int-message-1", "\ue000" + "a" * 300 + "[[b]]"
    yield "int-message-2", "\ue003" + "a" * 300 + "\ue004\ue0030\ue004 [lacht]"
    for n in range(978, 996):
        yield f"recursion-{n}", "Team" * n
    yield "recursion-replan-990", "Team" * 990 + " und " + "Team" * 985
    yield "distinct-140000", "Hallo " + "".join(chr(0x20000 + i) for i in range(140000)) + "."
    yield "hyphens-4000000", "a-" * 4000000 + "a"
    yield "pieces-200000", "[lacht] " + "a!" * 200000
    words = ["Ba" + letters(i) + "stadt" for i in range(70000)]       # more than the 65536 words the cache holds
    yield "lru-70000", ". ".join(words + [words[60000], words[100], words[69999], words[5000]]) + "."
    yield "laugh-4000000", "ha" * 4000000 + "."
    # Not here: millions of digits in one run ("1" + ".000" * 2000000): spell_de's r"\b(\d+)er" makes Python quadratic.


def main():
    meta_json = open(W + "/.work/release/tiny-voca-de.json", encoding="utf-8").read()
    F.setup(meta_json)
    D._worker = lambda fresh=False: Fake()
    with open(sys.argv[1], "w", encoding="utf-8") as f:
        only = set(sys.argv[2:])
        for name, text in inputs():
            if only and name not in only:
                continue
            REQUESTS.clear()
            try:
                out = json.loads(F.plan(text, None, meta_json))
            except Exception as error:        # noqa: BLE001 - the port must raise the same
                out = {"error": [type(error).__name__, str(error)]}
            f.write(json.dumps({"id": name, "text": text, "out": out, "requests": REQUESTS}, ensure_ascii=False) + "\n")
            print(name, "error" if isinstance(out, dict) else len(out), len(REQUESTS), flush=True)
        if only:
            return
        ints = ["5", " 5 ", "\x1c5", "5\x1f", "\x855", "\u30005\u3000", "\t\n5\v\f\r", "+5", "-5", "1_000", "_1", "1__0",
                "1_", "٣", "०१", "𝟑", "", " ", "a" * 300, "5" * 4300, "5" * 4301, "1" + "\u00a0", "0x10", "١_٢"]
        for s in ints:
            try:
                out = int(s)
                out = str(out) if abs(out) < 10 ** 30 else f"{len(str(out))} digits"
            except ValueError as error:
                out = {"error": ["ValueError", str(error)]}
            f.write(json.dumps({"id": "int", "text": s, "int": out}, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
