// What every module of the text stage shares: Python's character semantics, the compiled patterns, the tables,
// and an optional trace of the stages (for the parity tests against Python).
// Derived from tiny-voca-de v0.2.0 (Apache-2.0), see NOTICE.
import { PyRe } from './pyre';
import { PythonError, PyUnicode, type UnicodeTables } from './unicode';

type Pairs<V = string> = [string, V][];

export interface Tables {
  unicode: UnicodeTables;
  text: {
    fingerprint3: string; specials: string[]; punctuation: string[]; consonants: string[]; vowels: string[];
    fallback: Pairs<string[]>; quotes: Pairs; abbreviations: string[]; stressMarks: Pairs<number>; separator: string;
    espeakBuild: string; espeakFlags: string[];
  };
  spell: {
    version: number; ones: string[]; tens: string[]; large: [number, string, string][]; months: string[];
    monthShort: Pairs<number>; abbreviations: [string, string][]; codes: Pairs; units: Pairs; singular: Pairs;
    symbols: Pairs; gender: Pairs; strong: Pairs; ordinalEn: string[]; ordinalE: string[]; starters: string[];
    prepositions: string[];
  };
  respell: {
    version: number; secondParts: string[]; notCompounds: string[]; notInside: string[]; denglisch: Pairs;
    phraseOnly: string[]; germanWords: string[]; endings: string[]; endingPhonemes: Pairs; participleOnly: string[];
    heads: string[]; interjections: [string, string | null][]; laugh: Pairs; devoiced: Pairs; voiceless: string[];
  };
  expressive: {
    version: number; styles: string[]; paralinguistics: string[]; enabled: string[];
    fixes: [string, boolean, string][]; styleAliases: Pairs; paralinguisticAliases: Pairs;
  };
  textsplit: { joining: string[]; closing: string };
}

export type Trace = (kind: string, value: unknown) => void;

export class Context {
  readonly uni: PyUnicode;
  readonly re: PyRe;
  trace: Trace | null = null;
  constructor(readonly t: Tables) {
    this.uni = new PyUnicode(t.unicode);
    this.re = new PyRe(this.uni);
  }
  /** A compiled pattern (cached): the Python source as it stands in the original. */
  p(pattern: string, ignoreCase = false) { return this.re.compile(pattern, ignoreCase); }
}

/** dict[key] that raises KeyError like Python. */
export function getOr<K, V>(map: Map<K, V>, key: K, repr: (k: K) => string): V {
  if (!map.has(key)) throw new PythonError('KeyError', repr(key));
  return map.get(key)!;
}
