"""The Python text stage of voca.gottz.de (py/voca_front.py on tiny-voca-de's modules) with a trace of its stages, for
the parity tests of the TypeScript port. Runs natively (test/text_ref.py) and in Pyodide (test/text-pyodide.mjs).

One record per input:
    {"id", "trace": [[kind, value], ...], "out": [pieces] | {"error": [type, message]}, "replan": [...]}
The trace holds, in order: "spell" (text after spell_de), "word" (every word the compound rule asks eSpeak about),
"respell" (text after respell), "fix" (after fix_german_pronunciation), "many" (the pieces given to eSpeak in one
run), once per text span. eSpeak itself is asked through `ask(request)`, which the caller supplies.

No wrapper sits on the call chain from plan to respell_de._denglisch_part (the respell output is taken where
fix_german_pronunciation receives it), so Python's recursion limit falls where it falls without the trace: CPython
counts the frames below plan of the caller (test/text_ref.py: 3, test/text-pyodide.mjs: 2).
"""
import json

import voca_front as F
from tiny_voca import expressive_de as _ex
from tiny_voca import respell_de as _re
from tiny_voca import spell_de as _sp
from tiny_voca import text as _text
from tiny_voca import text_de as _de

TRACE = []
_ASK = None


def _word_ipa(word):
    TRACE.append(["word", word])
    return _ASK({"text": word.rstrip("\n") + "\n"})["ipa"]


def _ipa_many(pieces):
    TRACE.append(["many", list(pieces)])
    pieces = [piece.strip("\n") for piece in pieces]
    if not pieces:
        return []
    return _ASK({"pieces": pieces})["ipas"]


def _traced(kind, function, before=None):
    def wrapper(*args, **kwargs):
        if before:
            TRACE.append([before, args[0]])
        out = function(*args, **kwargs)
        TRACE.append([kind, out])
        return out
    return wrapper


def install(ask):
    """Route eSpeak through ``ask(request) -> reply`` and trace the stages."""
    global _ASK
    _ASK = ask
    _text._word_ipa = _word_ipa
    _de.espeak_ipa_many = _ipa_many
    _sp.spell_de = _traced("spell", _sp.spell_de)
    _ex.fix_german_pronunciation = _traced("fix", _ex.fix_german_pronunciation, before="respell")


def _error(error):
    return {"error": [type(error).__name__, str(error)]}


def run(item, meta_json, replan=False):
    TRACE.clear()
    record = {"id": item["id"]}
    try:
        record["out"] = json.loads(F.plan(item["text"], item.get("style"), meta_json))
    except Exception as error:      # noqa: BLE001 - the port must raise the same
        record["out"] = _error(error)
    record["trace"] = list(TRACE)
    if replan and isinstance(record["out"], list):
        record["replan"] = []
        for piece in record["out"]:
            try:
                record["replan"].append(json.loads(F.replan(piece["piece"], piece["style"], meta_json)))
            except Exception as error:      # noqa: BLE001
                record["replan"].append(_error(error))
    return record
