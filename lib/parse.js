// Reads which bands were used from an exercise note. One line covers every set, or there is one line per set.
// The bands come first, and anything else goes after a comma: "red + yellow, felt easy".
// Rules only, no AI. When a line is unclear it says so instead of guessing.

const WORDS = { two: 2, double: 2, three: 3, four: 4 };
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = s => s.toLowerCase().replace(/[’']/g, '').replace(/×/g, 'x').replace(/[«»]|\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}\uFE0F\u200D]/gu, ' ').trim();

/** Words that mean a band: its name, its shorthand, or one word of the name that no other band shares. */
function vocabulary(owned) {
  const names = owned.map(b => clean(b.name));
  const words = names.map(n => n.split(/\s+/).filter(w => /^[a-z]{3,}$/.test(w) && w !== 'band'));
  const out = names.map((n, i) => [n, owned[i]]);
  const add = (w, b) => { if (!out.some(([x]) => x === w)) out.push([w, b]); };
  for (const b of owned) if (b.short) add(b.short, b);
  words.forEach((list, i) => list.forEach(w => { if (words.every((other, j) => j === i || !other.includes(w))) add(w, owned[i]); }));
  return out.sort((a, b) => b[0].length - a[0].length);
}

// What may sit beside bands without counting as "other words".
const FILLER = /«\d+»|\bx\s*\d{1,3}\b|\b\d{1,3}x?\b|\b(?:and|for|used|with|plus|just|only|bands?|double|two|three|four)\b|[+,&/.;*#>!()\s]/g;
const BAND = String.raw`(?:(?:\d{1,2}|two|three|four|double)\s*x?\s*)?«\d+»(?:\s*bands?\b)?(?:\s*x\s*\d{1,3}\b)?`;
// Bands one after another, with nothing between them but "+", commas, spaces or "and".
const BAND_RUN = new RegExp(String.raw`^\s*${BAND}(?:(?:[\s+,&/.]|\b(?:and|plus|with)\b)*${BAND})*`);
// Words about sets or swaps. They make a line unclear rather than a comment.
const STRUCTURE = /\b(?:sets?|then|the|rest|first|last|second|third|after|that|same|not|no|without|instead|of|minus|except|didnt|dropp?ed|removed|on)\b|->|→|[-:]/g;
const SETS = /\bsets?\b|\bthen\b|->|→|\bthe\s+rest\b|\bafter\s+that\b/;
const SWAPS = /\b(?:not|no|without|instead|minus|except|didnt|dropp?ed|removed)\b/;
const WEIGHT = /\d\s*(?:kgs?|lbs?|pounds?)\b|\b(?:dbs?|dumb+ells?|bar+bells?|kettle\s*bells?|kbs?|plates?|vest)\b/;

/**
 * Reads one line. Returns { bands, at, problem }, where `at` is a set number it starts with, { comment } for a
 * comment that names a band, or null for any other comment.
 */
function readLine(line, owned, vocab) {
  let text = clean(line), at = null;
  if (/^[-–—]$/.test(text)) return { bands: [] };
  const trimBullet = () => { text = text.replace(/^[+*#>]\s*/, ''); };
  trimBullet();
  text = text.replace(/^(?:set\s*#?\s*(\d{1,2})\b\s*[:.)-]?|(\d{1,2})\s*[:.)](?!\d))\s*/, (_, a, b) => { at = Number(a ?? b); return ''; });
  trimBullet();
  if (/^(?:the\s+)?same(?:\s+again)?\W*$/.test(text)) return { same: true, at };

  text = text.replace(/(?:\bx\s*|\b)\d{1,3}(?:\s*(?:-|to)\s*\d{1,3})?\s*reps?\b|\breps?\b/g, ' ').trim(); // "red x 12 reps"

  // Swap every band for a placeholder like «0».
  const found = [], said = [];
  const pattern = new RegExp(`(?<![a-z])(${vocab.map(([w]) => esc(w)).join('|')})(s?)(?=$|[^a-z0-9]|x\\s*\\d)`, 'g');
  text = text.replace(pattern, (m, w, s) => {
    const b = vocab.find(v => v[0] === w)[1];
    if (s && w === b.short) return m; // "reds" is plural, "bs" is not
    said.push(w);
    return ` «${found.push(b) - 1}» `;
  });
  const clear = i => said[i].length > 2; // one or two letters could be anything in a comment

  const rest = text.replace(/\b(?:all|every|each)(?:\s+(?:the|my))?(?:\s+\w+)?\s+sets?\b/g, ' ');
  const other = rest.replace(FILLER, ' ').replace(STRUCTURE, '').trim();
  const words = other.match(/[a-z]+/g) ?? [], odd = words.filter(w => looksLikeBand(w, owned));
  const typo = () => ({ at, problem: `“${odd[0]}” isn't one of your bands.` });

  const bandsFirst = text.match(BAND_RUN)?.[0] ?? '', after = text.slice(bandsFirst.length);
  // "yellow," probably lost its ending, and counting only what's left would set the wrong weight.
  if (bandsFirst && /^[\s()!]*(?:[,+&/]|\b(?:and|plus|with)\b)[\s,+&/]*$/.test(after)) return { at, problem: `“${line.trim()}” looks cut off. Finish the line, or remove the end.` };
  const weighted = WEIGHT.test(after); // "red, 10kg db": the band isn't the whole weight
  if (bandsFirst && /^[\s()!]*,/.test(after) && !weighted) {
    const later = [...after.matchAll(/«(\d+)»/g)].map(m => m[1]).find(clear);
    if (later && SETS.test(after)) return { at, problem: 'Put each set on its own line.' };
    if (later) return { at, problem: `“${said[later]}” comes after other words. Put all the bands first.` };
    if (odd.length) return typo();
    text = bandsFirst;
  } else {
    if (odd.length && odd.length === words.length) return typo();
    if (!found.length) return null;
    if (other) {
      const named = [...new Set(found.filter((_, i) => clear(i)))];
      return named.length ? { comment: true, named, weighted } : null;
    }
    if (SETS.test(rest)) return { at, problem: 'Put each set on its own line.' };
    if (SWAPS.test(rest)) return { at, problem: `Can't tell which bands “${line.trim()}” means.` };
  }

  const combo = new Map();
  for (const m of text.matchAll(/(?:\b(\d{1,2}|two|double|three|four)\s*x?\s*)?«(\d+)»(?:\s*x\s*(\d{1,3})\b)?/g)) {
    const b = found[m[2]], before = WORDS[m[1]] ?? Number(m[1] ?? 1), after = Number(m[3] ?? 1);
    // "red x2" is two bands, "red x12" is twelve reps.
    const n = before > 1 && before <= 4 ? before : after > 1 && after <= 4 ? after : 1;
    combo.set(b.id, (combo.get(b.id) ?? 0) + n);
  }
  const bands = [...combo].map(([id, count]) => ({ id, count }));
  const over = bands.map(p => [p, owned.find(b => b.id === p.id)]).find(([p, b]) => p.count > b.qty);
  return { bands, at, problem: over ? `The note uses ${over[0].count} ${over[1].name}, but you own ${over[1].qty}.` : null };
}

const COLORS = new Set('red orange yellow green blue purple violet black white grey gray pink brown gold silver teal turquoise'.split(' '));
// Everyday words one letter away from a color.
const NOT_TYPOS = new Set('back block lack slack glue clue blew true while write whole greet grew fellow mellow bellow think pint sink link wink blank people yelled cold range change pick ping pine pure purge purpose puzzle pimple grab gram grown grow crown drown frown blown brow preen greed greedy slider slower slimmer sister singer server seller severe shiver sever sitter simmer solve solved fold golf yell yells whine whites selves told hold bold sold good gone'.split(' '));

/** How many letters are added, missing, changed or swapped with their neighbor. */
function typos(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

/** True for a word that looks like a misspelled band, or a color that isn't owned. */
function looksLikeBand(word, owned) {
  if (NOT_TYPOS.has(word)) return false;
  if (COLORS.has(word)) return true;
  return owned.flatMap(b => clean(b.name).split(/\s+/)).filter(n => /^[a-z]{3,}$/.test(n) && n !== 'band').some(n => {
    if (word === n.replace(/[aeiou]/g, '')) return true; // "grn"
    // Short names, and everyday words in names like "Light Purple", only match swapped letters.
    if (n.length === 3 || !COLORS.has(n)) return word.length === n.length && word !== n && [...word].sort().join('') === [...n].sort().join('') && typos(word, n) === 1;
    return word.length > 3 && typos(word, n) <= (n.length > 5 && word[0] === n[0] ? 2 : 1);
  });
}

const START = String.raw`^(\s*(?:bands[ \t]*:)?\s*)`;
/** Marks a line that needs fixing: "red yelow" becomes "! red yelow". */
export function flag(line) {
  const [start] = line.match(new RegExp(START, 'i'));
  return `${start}! ${line.slice(start.length)}`;
}
/** Also takes off "+!", which earlier versions wrote. */
export const unflag = line => line.replace(new RegExp(`${START}(?:([+*#>])!|! ?)`, 'i'), (_, start, bullet) => start + (bullet ?? ''));

/**
 * `types` lists the exercise's set types. Returns null when no bands are mentioned, else { sets, problem, flagged }:
 * each set is [{ id, count }] or null when the note doesn't cover it, and `flagged` lists the line numbers to fix.
 * `maybe` is set when a band is only mentioned in a comment: the person is asked if they meant it.
 */
export function parseNote(note, owned, types) {
  const sets = Array(types.length).fill(null), vocab = vocabulary(owned);
  if (!vocab.length) return null;
  const all = note.replace(/^[ \t]*bands[ \t]*:/gim, '').split('\n')
    .map((l, row) => { const r = readLine(unflag(l), owned, vocab); return r && { ...r, row }; }).filter(Boolean);
  const lines = all.filter(l => !l.comment);
  const stop = (problem, rows) => ({ sets, problem, flagged: rows.map(l => l.row) });
  // A comment that names a band when nothing clearer does was probably meant to count, so ask.
  const ask = comments => {
    const named = [...new Set(comments.flatMap(l => l.named))].map(b => b.name);
    const problem = comments.some(l => l.weighted)
      ? `There's another weight beside ${named.join(' + ')}. Pick the bands below to count only those.`
      : `Did you mean ${named.join(' + ')}? Put it first, like “${named.join(' ').toLowerCase()}, felt easy”.`;
    return { sets, maybe: true, flagged: comments.map(l => l.row), problem };
  };
  if (!lines.some(l => l.bands?.length || l.problem)) {
    const comments = all.filter(l => l.comment);
    return comments.length ? ask(comments) : null;
  }

  const bad = lines.filter(l => l.problem);
  if (bad.length) return stop(bad[0].problem, bad);
  lines.forEach((l, i) => { if (l.same) l.bands = lines[i - 1]?.bands ?? []; });

  const working = types.flatMap((t, i) => (t === 'warmup' ? [] : [i]));
  // One line normally covers every set, unless an ignored line looks like it was meant for one of them.
  if (lines.length === 1 && working.length > 1 && all.length === working.length) return ask(all.filter(l => l.comment));
  if (lines.length === 1 && lines[0].at == null) {
    for (const i of working) sets[i] = lines[0].bands;
    return { sets, problem: null, flagged: [] };
  }
  // Warm-ups are optional: a line for each working set, or a line for every set.
  const where = lines.length === working.length ? working : lines.length === types.length ? types.map((_, i) => i) : null;
  if (!where) return stop(`The note has ${lines.length} line${lines.length === 1 ? '' : 's'} with bands for ${working.length} set${working.length === 1 ? '' : 's'}.`, [lines.at(-1)]);
  const misnumbered = lines.filter((l, i) => l.at != null && l.at !== i + 1);
  if (misnumbered.length) return stop("The set numbers in the note don't match its lines.", misnumbered);
  lines.forEach((l, i) => { sets[where[i]] = l.bands.length ? l.bands : null; });
  return { sets, problem: null, flagged: [] };
}
