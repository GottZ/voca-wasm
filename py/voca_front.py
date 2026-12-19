"""Text stage of voca.gottz.de: tiny-voca-de's own German front end behind two functions.

It mirrors ``OnnxVoice.speak`` of tiny-voca-de (``src/tiny_voca/wyoming_server.py``, Apache-2.0): sentences, the
style of each piece, its phonemes, and the cut of a piece that is too long. The model runs elsewhere (ONNX Runtime).

eSpeak NG is asked through ``tiny_voca.text_de._worker().ask``. In the browser that call cannot wait for the
WebAssembly build, so ``install_cache()`` puts a cache in its place: a request that is not in it raises
``NeedEspeak`` with the request, the caller runs eSpeak, stores the reply with ``answer`` and calls again.
"""
import json
import os

os.environ.setdefault("TINY_VOCA_ESPEAK", "wasm")

from tiny_voca import text as _text          # noqa: E402
from tiny_voca import text_de as _de         # noqa: E402
from tiny_voca.expressive_de import extract_style, resolve_style   # noqa: E402
from tiny_voca.textsplit import finished, sentences, shorter       # noqa: E402

MARGIN = 12            # as OnnxVoice: max_tokens - 12
_CACHE = {}


class NeedEspeak(Exception):
    """``args[0]``: the request eSpeak has to answer, as JSON."""


class _Cached:
    def ask(self, request):
        key = json.dumps(request, ensure_ascii=False, sort_keys=True)
        if key not in _CACHE:
            raise NeedEspeak(key)
        return _CACHE[key]


def install_cache():
    _de._worker = lambda fresh=False: _Cached()


def answer(key, reply_json):
    _CACHE[key] = json.loads(reply_json)


def setup(meta_json):
    """Choose the front end revision the model was trained with; returns the fingerprint in use."""
    wanted = json.loads(meta_json).get("frontend_fingerprint")
    for revision in _text.DE_REVISIONS:
        if not wanted or wanted == _text.frontend_fingerprint():
            break
        _text.set_de_revision(revision)
    if wanted and wanted != _text.frontend_fingerprint():
        raise ValueError("the model was trained with another phoneme front end than this tiny-voca-de")
    return _text.frontend_fingerprint()


def _read(piece, piece_style, styles, limit, out):
    style_index = 0
    if styles:
        piece_style, piece = extract_style(piece, default=piece_style, available=styles)
        if not piece:
            return
        style_index = styles.index(resolve_style(piece_style, styles))
    try:
        phones = _text.phonemize(piece)
    except _text.NothingToPronounce:
        return
    if len(phones) <= limit:
        out.append({"piece": piece, "style": piece_style, "style_index": style_index,
                    "ids": list(phones.ids), "stress": list(phones.stress)})
        return
    parts = shorter(piece)
    if not parts:
        raise ValueError(f"one word is too long to speak: {piece[:40]!r}")
    for part in parts:
        _read(part, piece_style, styles, limit, out)


def plan(text, style, meta_json):
    """JSON list of the pieces to speak, in order: ``piece``, ``style``, ``style_index``, ``ids``, ``stress``."""
    meta = json.loads(meta_json)
    styles = list(meta.get("styles") or [])
    limit = int(meta["max_tokens"]) - MARGIN
    default_style = style or (styles[0] if styles else "neutral")
    out = []
    for sentence in sentences(finished(text)):
        _read(sentence, default_style, styles, limit, out)
    return json.dumps(out, ensure_ascii=False)


def replan(piece, style, meta_json):
    """The same for the smaller pieces of ``piece`` (after the model refused it as too long); ``[]`` if it has none."""
    meta = json.loads(meta_json)
    styles = list(meta.get("styles") or [])
    limit = int(meta["max_tokens"]) - MARGIN
    out = []
    for part in shorter(piece) or []:
        _read(part, style, styles, limit, out)
    return json.dumps(out, ensure_ascii=False)


def call(name, *args):
    """``plan``/``replan`` for a caller that cannot catch Python exceptions: JSON ``{"ok": [...]}``, or
    ``{"need": <request>}`` when eSpeak has to answer ``<request>`` first (then ``answer`` and call again)."""
    try:
        return json.dumps({"ok": json.loads({"plan": plan, "replan": replan}[name](*args))}, ensure_ascii=False)
    except NeedEspeak as need:
        return json.dumps({"need": need.args[0]}, ensure_ascii=False)
