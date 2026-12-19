"""Reference run of the Python text stage (native CPython; eSpeak NG through tiny-voca-de's Node worker on npm
espeak-ng 1.0.2, the build the model was trained with) over a corpus, with the trace of test/text_trace.py.

    python3 -I test/text_ref.py CORPUS.jsonl OUT_DIR [--replan-every N] [--answers DIR] [--verify N] [--workers N] [--exact]

Writes OUT_DIR/refs-0.jsonl (one record per input) and OUT_DIR/answers-0.jsonl (every eSpeak request of the records
with its reply: [request, reply]); the TypeScript and Pyodide runs answer from these.

eSpeak NG starts a fresh WebAssembly instance for every run, which costs far more than the text stage itself. So the
corpus runs in rounds: every input is run; a request eSpeak has not answered yet gets a stand-in reply and marks the
input; then all new requests of the round are answered together, their pieces in batches (one eSpeak run for many
pieces, separated by blank lines: the way tiny-voca-de's worker answers a request with several pieces, and the same
output per piece); the marked inputs run again. An input whose run asked only for answered requests is final.
--verify N then asks eSpeak again for N random requests exactly as the page's engine does (a word alone, a request's
own pieces as one batch) and counts differences to the batch answers. --answers DIR reuses an earlier run's answers.

--exact answers every request the way the page's engine asks it instead (a word alone, a request's own pieces as one
batch): one eSpeak run per request, worth it with many workers. A batch over the pieces of several requests can
assign lines to the wrong piece when one piece gives eSpeak two lines and another none (seen once in 1500).
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
import random
import re
import sys
import time

W = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [W + "/test", W + "/py", W + "/.work/upstream/src"]
os.environ["TINY_VOCA_ESPEAK"] = "wasm"
os.environ["ESPEAK_NG_JS"] = W + "/node_modules/espeak-ng/dist/espeak-ng.js"
os.environ.setdefault("TINY_VOCA_NODE_TIMEOUT", "900")     # a batch on a busy host takes longer than the default 30 s

import voca_front as F                     # noqa: E402
from tiny_voca import text_de as D         # noqa: E402
import text_trace                          # noqa: E402

ORIGINAL_IPA, ORIGINAL_MANY = D.espeak_ipa, D.espeak_ipa_many
BATCH = 60
WORDY = re.compile(r"\w")


def key_of(request):
    return json.dumps(request, ensure_ascii=False, sort_keys=True)


def piece_of(request_text):
    return request_text.rstrip("\n")


def answer_pieces(pieces, workers):
    """eSpeak's IPA for every piece: batches for pieces with a letter or digit, single runs for the rest."""
    out = {}
    single = [p for p in pieces if not p.strip() or not WORDY.search(p) or "\n" in p]
    alone = set(single)
    batched = [p for p in pieces if p not in alone]
    chunks = [batched[i:i + BATCH] for i in range(0, len(batched), BATCH)]

    def run_chunk(chunk):
        return list(zip(chunk, ORIGINAL_MANY(chunk)))

    def run_single(p):
        return [(p, ORIGINAL_IPA(p))]
    with ThreadPoolExecutor(workers) as pool:
        for result in pool.map(run_chunk, chunks):
            out.update(result)
        for result in pool.map(run_single, single):
            out.update(result)
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("corpus")
    parser.add_argument("out")
    parser.add_argument("--replan-every", type=int, default=5)
    parser.add_argument("--answers")
    parser.add_argument("--verify", type=int, default=0)
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument("--exact", action="store_true")
    a = parser.parse_args()
    os.makedirs(a.out, mode=0o700, exist_ok=True)
    meta_json = open(W + "/.work/release/tiny-voca-de.json", encoding="utf-8").read()
    if F.setup(meta_json) != json.loads(meta_json)["frontend_fingerprint"]:
        raise SystemExit("fingerprint differs")
    answers = {}
    if a.answers:
        for name in sorted(os.listdir(a.answers)):
            if name.startswith("answers-") and name.endswith(".jsonl"):
                for line in open(os.path.join(a.answers, name), encoding="utf-8"):
                    request, reply = json.loads(line)
                    answers[key_of(request)] = reply
    reused = len(answers)
    missing, used = {}, set()
    state = {"missed": False}

    def ask(request):
        key = key_of(request)
        if key in answers:
            used.add(key)
            return answers[key]
        missing[key] = request
        state["missed"] = True
        return {"ipa": ""} if "text" in request else {"ipas": [""] * len(request["pieces"])}

    text_trace.install(ask)
    items = [json.loads(line) for line in open(a.corpus, encoding="utf-8")]
    final = [None] * len(items)
    pending = list(range(len(items)))
    started, rounds, espeak_seconds = time.time(), 0, 0.0
    while pending:
        rounds += 1
        missing.clear()
        still = []
        for n in pending:
            state["missed"] = False
            record = text_trace.run(items[n], meta_json, replan=n % a.replan_every == 0)
            if state["missed"]:
                still.append(n)
            else:
                final[n] = record
        print(f"round {rounds}: {len(pending)} inputs run, {len(still)} wait for {len(missing)} new eSpeak requests "
              f"({time.time() - started:.0f} s)", flush=True)
        if not missing:
            break
        t = time.time()
        if a.exact:
            def exact_answer(item):
                key, request = item
                if "text" in request:
                    return key, {"ipa": ORIGINAL_IPA(request["text"])}
                return key, {"ipas": ORIGINAL_MANY(request["pieces"])}
            with ThreadPoolExecutor(a.workers) as pool:
                answers.update(pool.map(exact_answer, sorted(missing.items())))
        else:
            pieces = sorted({piece_of(r["text"]) for r in missing.values() if "text" in r} |
                            {p for r in missing.values() if "pieces" in r for p in r["pieces"]})
            said = answer_pieces(pieces, a.workers)
            for key, request in missing.items():
                answers[key] = {"ipa": said[piece_of(request["text"])]} if "text" in request else \
                    {"ipas": [said[p] for p in request["pieces"]]}
        espeak_seconds += time.time() - t
        pending = still
    with open(f"{a.out}/refs-0.jsonl", "w", encoding="utf-8") as f:
        for record in final:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
    with open(f"{a.out}/answers-0.jsonl", "w", encoding="utf-8") as f:
        for key in sorted(used):
            f.write(json.dumps([json.loads(key), answers[key]], ensure_ascii=False) + "\n")
    print(f"{len(items)} inputs in {time.time() - started:.0f} s, {rounds} rounds, eSpeak {espeak_seconds:.0f} s; "
          f"{len(used)} eSpeak requests in the records ({reused} answers reused)", flush=True)
    if a.verify:
        rng = random.Random(19)
        words = sorted(k for k in used if '"text"' in k)
        lists = sorted(k for k in used if '"text"' not in k)
        rng.shuffle(words)
        rng.shuffle(lists)
        half = min(len(words), a.verify // 2)
        sample = words[:half] + lists[:a.verify - half]     # words alone are rarer: half the sample where possible

        def exact(key):
            request = json.loads(key)
            if "text" in request:
                return key, {"ipa": ORIGINAL_IPA(request["text"])}
            return key, {"ipas": ORIGINAL_MANY(request["pieces"])}
        t = time.time()
        with ThreadPoolExecutor(a.workers) as pool:
            results = list(pool.map(exact, sample))
        differ = [(k, r, answers[k]) for k, r in results if r != answers[k]]
        with open(f"{a.out}/verify.jsonl", "w", encoding="utf-8") as f:
            for k, r, b in differ:
                f.write(json.dumps({"request": json.loads(k), "exact": r, "batch": b}, ensure_ascii=False) + "\n")
        print(f"verify: {len(sample)} requests ({half} words alone, {len(sample) - half} piece lists) asked again as "
              f"the engine asks: {len(differ)} differ from the batch answers ({time.time() - t:.0f} s)", flush=True)


if __name__ == "__main__":
    main()
