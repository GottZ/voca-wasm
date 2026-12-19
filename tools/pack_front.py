# The files of tiny-voca-de's Python text stage, with voca_front.py, as one JSON bundle (build/front.json).
import json, os
W = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
U = W + "/.work/upstream/src/tiny_voca/"
NAMES = ["__init__.py", "text.py", "text_de.py", "spell_de.py", "respell_de.py", "expressive_de.py", "textsplit.py",
         "de_symbols.json", "denglisch_de.json"]
files = {"tiny_voca/" + n: open(U + n, encoding="utf-8").read() for n in NAMES}
files["voca_front.py"] = open(W + "/py/voca_front.py", encoding="utf-8").read()
os.makedirs(W + "/build", exist_ok=True)
json.dump(files, open(W + "/build/front.json", "w", encoding="utf-8"), ensure_ascii=False)
