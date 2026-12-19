# Gold der Referenz: Textstufe (voca_front, echtes eSpeak über Node) und Modell (ONNX Runtime) je Text.
import json, os, sys, time, wave
W = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [W + "/py", W + "/.work/upstream/src"]
os.environ["TINY_VOCA_ESPEAK"] = "wasm"
os.environ["ESPEAK_NG_JS"] = W + "/node_modules/espeak-ng/dist/espeak-ng.js"
import numpy as np, onnxruntime as ort
import voca_front as F
meta_json = open(W + "/.work/release/tiny-voca-de.json", encoding="utf-8").read()
meta = json.loads(meta_json)
print("fingerprint", F.setup(meta_json) == meta["frontend_fingerprint"])
sess = ort.InferenceSession(W + "/.work/release/tiny-voca-de.onnx", providers=["CPUExecutionProvider"])
print("eingänge", [(i.name, i.type, i.shape) for i in sess.get_inputs()])
texts = json.load(open(W + "/test/texts.json", encoding="utf-8"))
gold = []
one = lambda v: np.array([v], np.float32)
for n, text in enumerate(texts):
    pieces = json.loads(F.plan(text, None, meta_json))
    waves = []; t = time.time()
    for p in pieces:
        feed = {"tokens": np.array([p["ids"]], np.int64), "stress": np.array([p["stress"]], np.int64), "voice": np.array([0], np.int64),
                "speed": one(1.0), "pitch_shift": one(0.0), "pitch_range": one(1.0), "style": np.array([p["style_index"]], np.int64)}
        a = sess.run(["audio"], feed)[0][0].astype(np.float32)
        p["samples"] = int(len(a)); p["rms"] = float(np.sqrt(np.mean(a.astype(np.float64) ** 2))); waves.append(a)
    dt = time.time() - t
    wav = np.concatenate(waves) if waves else np.zeros(0, np.float32)
    with wave.open(f"{W}/.work/gold/{n:02d}.wav", "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(24000); w.writeframes((np.clip(wav, -1, 1) * 32767).round().astype("<i2").tobytes())
    gold.append({"text": text, "pieces": pieces})
    print(n, len(pieces), "Stücke", sum(len(p["ids"]) for p in pieces), "Token", f"{len(wav)/24000:.2f} s Ton in {dt:.2f} s", [p["style"] for p in pieces])
json.dump(gold, open(W + "/.work/gold/gold.json", "w", encoding="utf-8"), ensure_ascii=False, indent=1)
