"""Reference run of the Python text stage (native CPython, eSpeak NG through tiny-voca-de's Node worker on npm
espeak-ng 1.0.2, the build the model was trained with) over a corpus, with the trace of test/text_trace.py.

    python3 -I test/text_ref.py CORPUS.jsonl OUT_DIR [SHARD COUNT] [--replan-every N]

Writes OUT_DIR/refs-SHARD.jsonl (one record per input of this shard) and OUT_DIR/answers-SHARD.jsonl (every eSpeak
request with its reply: [request, reply]), which the TypeScript and Pyodide runs answer from.
"""
import argparse
import json
import os
import sys
import time

W = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [W + "/test", W + "/py", W + "/.work/upstream/src"]
os.environ["TINY_VOCA_ESPEAK"] = "wasm"
os.environ["ESPEAK_NG_JS"] = W + "/node_modules/espeak-ng/dist/espeak-ng.js"

import voca_front as F                     # noqa: E402
from tiny_voca import text_de as D         # noqa: E402
import text_trace                          # noqa: E402

ORIGINAL_IPA, ORIGINAL_MANY = D.espeak_ipa, D.espeak_ipa_many


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus")
    parser.add_argument("out")
    parser.add_argument("shard", nargs="?", type=int, default=0)
    parser.add_argument("count", nargs="?", type=int, default=1)
    parser.add_argument("--replan-every", type=int, default=5)
    a = parser.parse_args()
    corpus, out, shard, count, every = a.corpus, a.out, a.shard, a.count, a.replan_every
    os.makedirs(out, mode=0o700, exist_ok=True)
    meta_json = open(W + "/.work/release/tiny-voca-de.json", encoding="utf-8").read()
    if F.setup(meta_json) != json.loads(meta_json)["frontend_fingerprint"]:
        raise SystemExit("fingerprint differs")
    answers = {}

    def ask(request):
        key = json.dumps(request, ensure_ascii=False, sort_keys=True)
        if key not in answers:
            if "text" in request:
                answers[key] = {"ipa": ORIGINAL_IPA(request["text"])}
            else:
                answers[key] = {"ipas": ORIGINAL_MANY(request["pieces"])}
        return answers[key]

    text_trace.install(ask)
    items = [json.loads(line) for line in open(corpus, encoding="utf-8")]
    started, done = time.time(), 0
    with open(f"{out}/refs-{shard}.jsonl", "w", encoding="utf-8") as refs:
        for n, item in enumerate(items):
            if n % count != shard:
                continue
            refs.write(json.dumps(text_trace.run(item, meta_json, replan=n % every == 0), ensure_ascii=False) + "\n")
            done += 1
            if done % 500 == 0:
                print(f"shard {shard}: {done} in {time.time() - started:.0f} s, {len(answers)} eSpeak answers", flush=True)
    with open(f"{out}/answers-{shard}.jsonl", "w", encoding="utf-8") as f:
        for key, reply in answers.items():
            f.write(json.dumps([json.loads(key), reply], ensure_ascii=False) + "\n")
    print(f"shard {shard}: {done} inputs in {time.time() - started:.1f} s, {len(answers)} eSpeak answers", flush=True)


if __name__ == "__main__":
    main()
