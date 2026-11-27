/**
 * Capo-first transposition: "capo at N, play these open shapes".
 *
 * Why: a tab in F#, Eb or Bb is all barré chords on an acoustic guitar. The
 * useful answer is not "shift one semitone" but "put the capo at 2 and play
 * E-shapes". This module scores every reachable capo position by how
 * playable the resulting shapes are and returns them best first.
 * The principle is logged in `brain/TODONT.md` ("No per-semitone
 * transposition as the primary UX").
 *
 * Pure logic: no DOM, no storage, no network. Runs under plain `node` too.
 *
 * Naming: output always uses the unambiguous Nordic spelling, `H` for
 * B-natural and `Bb` for B-flat, the same canonical names `chord-data.js`
 * keys its fingerings on. A bare `B` is never emitted.
 */

import { getChordFingering } from './chord-data.js';
import { cleanTabBody } from './util.js';

/**
 * Highest capo position ever suggested.
 * Why: the owner's call 2026-11-27: a capo much above the 5th fret is
 * tiresome to play (cramped frets, thin sound). Hard limit, not a weight.
 */
export const MAX_CAPO = 5;

/**
 * Smallest gain (average cost per played chord) worth showing the player.
 * Why: below this the shapes are about as easy as written and a suggestion
 * is noise. [GUESS] 0.5; on the catalog 2026-11-27 it gives 1820 of 7252
 * scored tabs a suggestion.
 */
export const WORTHWHILE_GAIN = 0.5;

/**
 * Tie-break added per capo fret, in cost units.
 * Why: when two positions give equally easy shapes the lower capo wins,
 * and "no capo" wins over any capo. Kept far below the gap between two
 * shape costs so it never overrules a real difference. [GUESS] on the size.
 */
const CAPO_FRET_PENALTY = 0.02;

// Shape costs. The ordering is the owner's (open < vise < barré < unknown,
// T-003); the numbers are [GUESS], tuned against the catalog 2026-11-27.
// Calibration case from the owner that day, "Graveyard Paradise" (E H7 A
// G#m F#m): capo 4 with C-shapes is clearly best, capo 2 with D-shapes is
// second, as written is worst. What separates the first two is that the
// F in C is a light two-string grip while the F#m in D is a barré in all
// but name. Hence a partial barré costs nearly as much as a full one.
const COST_OPEN = 0;
const COST_VISE = 1;
const COST_UP_THE_NECK = 2;
const COST_PARTIAL_BARRE = 3;
const COST_BARRE = 4;
const COST_NO_SHAPE = 5;
// An extended chord we have no diagram for costs its plain triad plus this:
// "C#add9" is at least as hard as "C#".
const COST_EXTENSION = 1;

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'G#', 'A', 'Bb', 'H'];
const LETTER_PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11, H: 11 };

// What may follow the root in a chord name. Rejects section labels that
// uploaders leave in `chordnames` ("Chorus", "Bridge": 59 tabs 2026-11-27).
const SUFFIX_RE = /^([Mm]aj|[Mm]in|[Dd]im|[Aa]ug|[Ss]us|[Aa]dd|m|M|[0-9]|[#b+\-()*])*$/;

// Root letter plus how the uploader raised or lowered it. "iss" and
// "ess"/"ss" are the Norwegian note names: Fiss = F#, Ess = Eb, Ass = Ab.
const ROOT_RE = /^[A-H](#|b|iss|ess|ss)?/;

const ORDINALS = {
  første: 1, andre: 2, tredje: 3, fjerde: 4, femte: 5, sjette: 6, sjuende: 7, syvende: 7,
};

/**
 * Pitch class (0-11, C = 0) of a note name like "F#", "Bb", "H", "Fiss".
 * In: `bIsFlat` says how to read a bare "B", see `usesNordicB`. A
 * lower-case letter is accepted, for bass notes written "Hm7/a".
 * Out: null when the text is not a note name, the empty string included
 * (the bass of "A/", which uploaders write for a strum mark).
 */
function notePitch(note, bIsFlat) {
  if (note === '') return null;
  const letter = note[0].toUpperCase();
  const base = LETTER_PITCH[letter];
  if (base === undefined) return null;
  const accidental = note.slice(1);
  if (accidental === '') {
    if (letter === 'B' && bIsFlat) return 10;
    return base;
  }
  if (accidental === '#' || accidental === 'iss') return (base + 1) % 12;
  if (accidental === 'b' || accidental === 'ess' || accidental === 'ss') return (base + 11) % 12;
  return null;
}

/**
 * Does this tab write B-natural as "H", so that a bare "B" means B-flat?
 * Why: Norwegian tabs mix both conventions. nortabs.net's own transposer
 * reads "B" as B-natural in 575 tabs and as B-flat in 56, and the 56 are the
 * tabs that also use an H chord [OBSERVED 2026-11-27, catalog.json
 * `transposing` field]. Same rule here, so we agree with upstream.
 * In: the tab's chord names. Out: true when any chord has root H.
 */
export function usesNordicB(chordnames) {
  return chordnames.some(name => name[0] === 'H');
}

/**
 * Split a chord name into root pitch, suffix and optional bass pitch.
 * In: "F#m7", "D/F#", "Bb", "Fissm"; `bIsFlat` as for `notePitch`.
 * Out: `{ pitch, suffix, bassPitch }`, `bassPitch` null without a slash;
 * null for anything that is not a chord ("Chorus", "N.C.", "").
 */
export function parseChord(name, bIsFlat = false) {
  if (!name) return null;
  const slashAt = name.indexOf('/');
  const head = slashAt === -1 ? name : name.slice(0, slashAt);
  const bass = slashAt === -1 ? null : name.slice(slashAt + 1);

  const rootMatch = ROOT_RE.exec(head);
  if (rootMatch === null) return null;
  const root = rootMatch[0];
  const pitch = notePitch(root, bIsFlat);
  if (pitch === null) return null;
  const suffix = head.slice(root.length);
  if (!SUFFIX_RE.test(suffix)) return null;

  if (bass === null) return { pitch, suffix, bassPitch: null };
  const bassPitch = notePitch(bass, bIsFlat);
  if (bassPitch === null) return null;
  return { pitch, suffix, bassPitch };
}

/**
 * Move a chord name `steps` semitones (negative = down).
 * In: any chord name; `bIsFlat` as for `notePitch`.
 * Out: the moved chord in Nordic spelling. A name that does not parse comes
 * back unchanged, so section labels survive a rewrite of the body.
 */
export function transposeChord(name, steps, bIsFlat = false) {
  const chord = parseChord(name, bIsFlat);
  if (chord === null) return name;
  const root = NOTE_NAMES[(chord.pitch + steps + 120) % 12];
  if (chord.bassPitch === null) return root + chord.suffix;
  const bass = NOTE_NAMES[(chord.bassPitch + steps + 120) % 12];
  return `${root}${chord.suffix}/${bass}`;
}

/**
 * Cost of one concrete fingering from `chord-data.js`.
 * Why: derived from the fingering's geometry instead of a hand-kept table,
 * so a new chord in `chord-data.js` is scored without touching this file.
 * Out: full barré (5+ strings) is the most expensive; one finger across
 * three or four strings (F#m, Fm, Bb as "vise") is nearly as bad; a
 * two-string mini-barre (F) or a stretch to fret 4+ is a "vise" grip; a
 * grip that starts at fret 3+ is one notch worse than that.
 */
function fingeringCost(fingering) {
  const barreWidth = fingering.barre ? fingering.barre.to - fingering.barre.from + 1 : 0;
  if (barreWidth >= 5) return COST_BARRE;
  if (barreWidth >= 3) return COST_PARTIAL_BARRE;
  const lowestFret = fingering.lowestFret ?? 1;
  if (lowestFret >= 3) return COST_UP_THE_NECK;
  const highestFret = Math.max(...fingering.positions);
  if (barreWidth > 0 || highestFret >= 4) return COST_VISE;
  return COST_OPEN;
}

/**
 * How hard is this chord to play in open position on a guitar?
 * In: a chord name in any spelling `getChordFingering` accepts.
 * Out: the cheapest of the chord's default and alternative fingering. A
 * chord with no diagram falls back to its triad ("C#add9" -> "C#") plus
 * `COST_EXTENSION`; `COST_NO_SHAPE` when even the triad is unknown.
 */
export function chordCost(name) {
  const fingering = getChordFingering(name);
  if (fingering) {
    const own = fingeringCost(fingering);
    if (!fingering.alt) return own;
    return Math.min(own, fingeringCost(fingering.alt));
  }
  const chord = parseChord(name);
  if (chord === null) return COST_NO_SHAPE;
  const isMinor = /^m(?!aj)/.test(chord.suffix);
  const triadName = NOTE_NAMES[chord.pitch] + (isMinor ? 'm' : '');
  const triad = getChordFingering(triadName);
  if (!triad) return COST_NO_SHAPE;
  const triadCost = triad.alt
    ? Math.min(fingeringCost(triad), fingeringCost(triad.alt))
    : fingeringCost(triad);
  return Math.min(COST_NO_SHAPE, triadCost + COST_EXTENSION);
}

/**
 * Which capo position does the tab itself prescribe?
 * Why: the written chords are then already shapes relative to that capo,
 * and our suggestion must be an absolute position: "capo 3" on a tab
 * written for capo 2 moves the shapes one step, not three.
 * In: the raw tab body. Handles "Capo 2", "Capo: 4. bånd", "capo på
 * første bånd" (915 catalog tabs mention a capo, 2026-11-27).
 * Out: 1-11, or 0 when no capo is mentioned or the number is nonsense
 * ("Capo MMXI"). [INFERRED] the first mention is the one that counts.
 */
export function parseCapo(body) {
  if (!body) return 0;
  const mention = /capo([^\n]{0,24})/i.exec(body);
  if (!mention) return 0;
  const tail = mention[1].toLowerCase();
  const digits = /\d{1,2}/.exec(tail);
  if (digits) {
    const fret = Number(digits[0]);
    return fret >= 1 && fret <= 11 ? fret : 0;
  }
  for (const word of Object.keys(ORDINALS)) {
    if (tail.includes(word)) return ORDINALS[word];
  }
  return 0;
}

/**
 * How many times is each chord actually played in the body?
 * Why: one passing F#7 must not outweigh forty bars of H; the score is
 * weighted by use.
 * In: raw body and the tab's `chordnames`. Counts chord-over-lyric lines
 * (a line where at least 70 % of the tokens are this tab's chords) and
 * ChordPro inline `[Am]`.
 * Out: Map name -> count. A chord never found in the body gets 1, so it
 * still counts a little (the body may spell it differently).
 */
export function countChordUses(body, chordnames) {
  const known = new Set(chordnames);
  const uses = new Map(chordnames.map(name => [name, 0]));
  const lines = cleanTabBody(body || '').split('\n');
  for (const line of lines) {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    const chordTokens = tokens.filter(token => known.has(token));
    const isChordLine = tokens.length > 0 && chordTokens.length >= tokens.length * 0.7;
    if (isChordLine) {
      for (const token of chordTokens) uses.set(token, uses.get(token) + 1);
      continue;
    }
    for (const match of line.matchAll(/\[([^\]\s]{1,10})\]/g)) {
      if (known.has(match[1])) uses.set(match[1], uses.get(match[1]) + 1);
    }
  }
  for (const [name, count] of uses) {
    if (count === 0) uses.set(name, 1);
  }
  return uses;
}

/**
 * Score every capo position from 0 to MAX_CAPO for one tab.
 *
 * Why: this is the whole feature. The sounding key never changes; only the
 * capo position and therefore the shapes do. Shapes for capo N are the
 * sounding chords moved N semitones down.
 *
 * In: a catalog or UG tab (`body`, `chordnames`).
 * Out: `{ writtenCapo, current, candidates }`.
 *   - `writtenCapo`: what the tab prescribes (0 = none).
 *   - `current`: the tab as written, scored the same way. Present even
 *     when `writtenCapo` is above MAX_CAPO, so the caller can show the gain.
 *   - `candidates`: capo 0..MAX_CAPO, best first. Each is
 *     `{ capo, steps, chordnames, cost, gain }`: `steps` is what to add to
 *     the written chords, `chordnames` is parallel to the tab's own list,
 *     `cost` is the average cost per played chord (0 = all open shapes),
 *     `gain` is how much cheaper than `current` (positive = easier).
 *   Null when the tab has no chord that parses.
 */
export function suggestCapo(tab) {
  const chordnames = Array.isArray(tab.chordnames) ? tab.chordnames : [];
  const bIsFlat = usesNordicB(chordnames);
  const playable = chordnames.filter(name => parseChord(name, bIsFlat) !== null);
  if (playable.length === 0) return null;

  const uses = countChordUses(tab.body, chordnames);
  let totalUses = 0;
  for (const name of playable) totalUses += uses.get(name);

  const writtenCapo = parseCapo(tab.body);
  const song = { chordnames, bIsFlat, uses, totalUses, writtenCapo };

  const current = scoreCapo(song, writtenCapo);
  const candidates = [];
  for (let capo = 0; capo <= MAX_CAPO; capo++) {
    const candidate = scoreCapo(song, capo);
    candidate.gain = current.cost - candidate.cost;
    candidates.push(candidate);
  }
  candidates.sort((a, b) =>
    (a.cost + a.capo * CAPO_FRET_PENALTY) - (b.cost + b.capo * CAPO_FRET_PENALTY));
  return { writtenCapo, current, candidates };
}

/**
 * Score one absolute capo position for a song prepared by `suggestCapo`.
 * In: `song` = `{ chordnames, bIsFlat, uses, totalUses, writtenCapo }`;
 * `capo` may exceed MAX_CAPO (used for the tab as written).
 * Out: `{ capo, steps, chordnames, cost }`. Names that are not chords pass
 * through in `chordnames` and are left out of `cost`.
 */
function scoreCapo(song, capo) {
  const steps = song.writtenCapo - capo;
  const shapes = song.chordnames.map(name => transposeChord(name, steps, song.bIsFlat));
  let weighted = 0;
  for (let i = 0; i < song.chordnames.length; i++) {
    const written = song.chordnames[i];
    if (parseChord(written, song.bIsFlat) === null) continue;
    weighted += chordCost(shapes[i]) * song.uses.get(written);
  }
  const cost = weighted / song.totalUses;
  return { capo, steps, chordnames: shapes, cost };
}
