/**
 * Tab body -> line model -> ChordPro (or back to chord-over-lyric).
 *
 * Why: a tab body is monospace text where a chord's position is only
 * implied by the column it sits in above the lyric. That makes every later
 * step fragile: rewriting "F#m" to "Em" shifts the columns, and wrapping a
 * line needs both rows split at the same place. In the model each chord is
 * tied to a position in its lyric line, so transposing is a rename and the
 * text can be emitted as ChordPro (`Hel[Am]lo`) or laid out again.
 *
 * The raw body is never changed or replaced (owner's rule 2026-11-27: raw
 * data is always kept, every conversion can be run again). The model is
 * derived from it on demand and loses nothing but exotic whitespace:
 * `toChordOverLyric(parseTabBody(body))` gives the cleaned body back, see
 * the note on `toChordOverLyric`.
 *
 * Pure logic: no DOM, no storage. Runs under plain `node`.
 */

import { isChordLine, CHORD_TOKEN_RE } from './chord-wrap.js';
import { cleanTabBody } from './util.js';
import { transposeChord } from './transpose.js';

const TAB_STOP = 8;

// ASCII tablature ("e|--3--2--|", "---0---2---"). Chords above such a line
// belong over the staff, not inside it.
const TABLATURE_RE = /[-–]{4,}|\|[-\d]{2,}/;

// A lyric line that already carries ChordPro chords: "[G]Hello [Am]world".
const INLINE_CHORD_RE = /\[([A-H][A-Za-z0-9#b\/]{0,6})\]/g;

/**
 * Replace tab characters with spaces up to the next 8-column stop.
 * Why: columns are the only link between a chord and its syllable, and a
 * `<pre>` renders a tab to the next multiple of 8. Without this a chord
 * after a tab character lands on the wrong syllable.
 */
function expandTabs(line) {
  if (!line.includes('\t')) return line;
  let out = '';
  for (const ch of line) {
    if (ch !== '\t') { out += ch; continue; }
    const pad = TAB_STOP - (out.length % TAB_STOP);
    out += ' '.repeat(pad);
  }
  return out;
}

/**
 * The tokens of a chord line with the column each starts in.
 * Out: `[{ col, text, isChord }]` in column order. `isChord` is false for
 * what uploaders put between the chords ("(x2)", "|", "Intro:").
 */
function marksOf(chordLine) {
  const marks = [];
  for (const match of chordLine.matchAll(/\S+/g)) {
    marks.push({ col: match.index, text: match[0], isChord: CHORD_TOKEN_RE.test(match[0]) });
  }
  return marks;
}

/**
 * Does this line contain a ChordPro inline chord that is a real chord?
 * In: one line. Out: false for section labels like "[Intro]" or "[Ref]".
 */
function hasInlineChords(line) {
  for (const match of line.matchAll(INLINE_CHORD_RE)) {
    if (CHORD_TOKEN_RE.test(match[1])) return true;
  }
  return false;
}

/**
 * Turn a tab body into the line model.
 *
 * In: the raw `body` of a catalog or UG tab. nortabs.net's HTML wrappers
 * are stripped first (`cleanTabBody`), tabs are expanded.
 * Out: `{ lines: [...] }`, one entry per kind:
 *   - `{ type: 'pair', marks, lyric }`: a chord line and the lyric line
 *     under it. `marks` as from `marksOf`; a mark's `col` indexes `lyric`.
 *   - `{ type: 'chords', marks }`: a chord line with no lyric under it
 *     (intro, solo, or chords over tablature).
 *   - `{ type: 'inline', text }`: already ChordPro, kept as written.
 *   - `{ type: 'text', text }`: everything else, blank lines included.
 * A lyric line is consumed by the chord line above it, so a pair is one
 * entry for two input lines. An empty or missing body gives no lines.
 */
export function parseTabBody(body) {
  const cleaned = cleanTabBody(body || '');
  if (cleaned === '') return { lines: [] };
  const input = cleaned.split('\n').map(line => expandTabs(line.replace(/\r$/, '')));
  const lines = [];
  let i = 0;
  while (i < input.length) {
    const cur = input[i];
    if (!isChordLine(cur)) {
      const type = hasInlineChords(cur) ? 'inline' : 'text';
      lines.push({ type, text: cur });
      i += 1;
      continue;
    }
    const next = i + 1 < input.length ? input[i + 1] : '';
    const nextIsLyric = next.trim() !== ''
      && !isChordLine(next)
      && !TABLATURE_RE.test(next)
      && !hasInlineChords(next);
    if (nextIsLyric) {
      lines.push({ type: 'pair', marks: marksOf(cur), lyric: next });
      i += 2;
      continue;
    }
    lines.push({ type: 'chords', marks: marksOf(cur) });
    i += 1;
  }
  return { lines };
}

/**
 * Lay a list of marks out on one line, each at its own column.
 * In: marks in column order. Out: the chord row, no trailing spaces. A
 * mark that would run into the previous one (a longer name after
 * transposing) is pushed right, one space after it.
 */
function layoutMarks(marks) {
  let row = '';
  for (const mark of marks) {
    const mustStartAt = row === '' ? 0 : row.length + 1;
    const startAt = Math.max(mark.col, mustStartAt);
    row += ' '.repeat(startAt - row.length) + mark.text;
  }
  return row;
}

/**
 * Model -> chord-over-lyric text, the form the body came in.
 * Why: the round trip is the proof that the model loses nothing, and it is
 * the monospace rendering of a transposed tab until a segment renderer
 * exists.
 * Out: for an untransposed model, the cleaned and tab-expanded body with
 * trailing spaces on chord rows removed. [OBSERVED 2026-11-27, node over
 * catalog.json] identical for 7696 of 7743 tabs; the other 47 differ only
 * in which whitespace character sits on a chord row (U+00A0, U+2028 and
 * similar come back as plain spaces).
 */
export function toChordOverLyric(model) {
  const out = [];
  for (const line of model.lines) {
    if (line.type === 'pair') {
      out.push(layoutMarks(line.marks));
      out.push(line.lyric);
      continue;
    }
    if (line.type === 'chords') {
      out.push(layoutMarks(line.marks));
      continue;
    }
    out.push(line.text);
  }
  return out.join('\n');
}

/**
 * ChordPro spelling of one mark: `[Am]` for a chord, `[*x2]` for the rest.
 * Why: `[*text]` is ChordPro's annotation form, shown above the lyrics
 * like a chord but never transposed. [GUESS] on reader support, from
 * memory of the ChordPro 6 reference; not looked up this session.
 */
function bracket(mark) {
  return mark.isChord ? `[${mark.text}]` : `[*${mark.text}]`;
}

/**
 * Model -> ChordPro text.
 * In: a model from `parseTabBody`, transposed or not.
 * Out: one output line per model line. In a pair each chord is inserted
 * into the lyric at its column, inside a word when that is where it sits
 * ("Hel[Am]lo"); a chord beyond the end of the lyric is appended after
 * padding. A chords-only line becomes its bracketed marks with the
 * original spacing. Text and inline lines pass through unchanged. No
 * directives (`{title}`, `{sot}`) are written: that is the exporter's job.
 */
export function toChordPro(model) {
  const out = [];
  for (const line of model.lines) {
    if (line.type === 'pair') {
      let text = '';
      let consumed = 0;
      for (const mark of line.marks) {
        const upTo = Math.max(mark.col, consumed);
        const piece = line.lyric.slice(consumed, upTo);
        const missing = upTo - consumed - piece.length;
        text += piece + ' '.repeat(missing) + bracket(mark);
        consumed = upTo;
      }
      text += line.lyric.slice(consumed);
      out.push(text.replace(/\s+$/, ''));
      continue;
    }
    if (line.type === 'chords') {
      let row = '';
      let width = 0;
      for (const mark of line.marks) {
        const gap = Math.max(mark.col - width, row === '' ? 0 : 1);
        row += ' '.repeat(gap) + bracket(mark);
        width = mark.col + mark.text.length;
      }
      out.push(row);
      continue;
    }
    out.push(line.text);
  }
  return out.join('\n');
}

/**
 * A copy of the model with every chord moved `steps` semitones.
 * In: `bIsFlat` as in `transpose.js` (`usesNordicB` of the tab's chords).
 * Out: a new model; the input is untouched. Annotations and lyrics are
 * not changed. `steps` 0 still respells into Nordic names (B -> H or Bb),
 * so pass the original model when nothing is to change.
 */
export function transposeModel(model, steps, bIsFlat = false) {
  const moveMark = mark => (mark.isChord
    ? { ...mark, text: transposeChord(mark.text, steps, bIsFlat) }
    : mark);
  const lines = [];
  for (const line of model.lines) {
    if (line.type === 'pair' || line.type === 'chords') {
      lines.push({ ...line, marks: line.marks.map(moveMark) });
      continue;
    }
    if (line.type === 'inline') {
      const text = line.text.replace(INLINE_CHORD_RE, (whole, chord) => (
        CHORD_TOKEN_RE.test(chord) ? `[${transposeChord(chord, steps, bIsFlat)}]` : whole
      ));
      lines.push({ ...line, text });
      continue;
    }
    lines.push(line);
  }
  return { lines };
}
