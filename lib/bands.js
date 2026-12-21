// Pure band logic shared by the server and tests.
export const LB = 0.45359237;

const WEIGHT_TYPES = new Set(['weight_reps', 'bodyweight_weighted', 'bodyweight_assisted_reps', 'weight_duration', 'short_distance_weight']);
export const usesWeight = t => WEIGHT_TYPES.has(t);
/** On assisted exercises the bands help you, so progress means less band. */
export const isAssisted = t => t === 'bodyweight_assisted_reps';

const round = n => Math.round(n * 1000) / 1000;
const SAME = 0.02; // kg; hides rounding between lb and kg
export const comboKg = bands => round(bands.reduce((sum, b) => sum + b.weightKg * b.count, 0));
export const sameWeight = (a, b) => Math.abs(a - b) < SAME;
export const comboLabel = bands => bands.map(b => (b.count > 1 ? `${b.count}× ${b.name}` : b.name)).join(' + ');

/** Hevy has no field for bands, so write them in a note: one line for all sets, or one line per set. */
export function bandNote(sets) {
  const lines = sets.map(bands => (bands.length ? comboLabel(bands) : '-'));
  if (lines.every(l => l === '-')) return '';
  return lines.every(l => l === lines[0]) ? `Bands: ${lines[0]}` : `Bands:\n${lines.join('\n')}`;
}
export const isBandNote = text => /^Bands:/.test(text);

/**
 * A routine exercise from Hevy, in the shape Hevy wants back. With `bands` (one list per set) the
 * weights and the band note change; everything else is sent back as it was.
 */
export function toHevyExercise(e, type, bands) {
  let notes = e.pinned_notes?.map(n => n.content) ?? (e.notes ? [e.notes] : []);
  if (bands) {
    const note = bandNote(bands);
    notes = [...notes.filter(n => !isBandNote(n)), ...(note ? [note] : [])];
  }
  return {
    exercise_template_id: e.exercise_template_id,
    superset_id: e.superset_id ?? null,
    rest_seconds: e.rest_seconds ?? null,
    pinned_notes: notes.map(content => ({ content })),
    sets: e.sets.map((s, i) => ({
      type: s.type,
      weight_kg: bands?.[i].length && usesWeight(type) ? comboKg(bands[i]) : s.weight_kg ?? null,
      reps: s.reps ?? null,
      distance_meters: s.distance_meters ?? null,
      duration_seconds: s.duration_seconds ?? null,
      custom_metric: s.custom_metric ?? null,
      // Hevy rejects an empty rep range, so leave it out.
      ...((s.rep_range?.start ?? s.rep_range?.end) != null && { rep_range: s.rep_range }),
    })),
  };
}

/** A finished workout's exercise with new weights. Notes, reps and everything else go back unchanged. */
export function toHevyWorkoutExercise(e, type, bands) {
  const { rest_seconds, ...out } = toHevyExercise(e, type, null);
  out.sets = e.sets.map((s, i) => {
    const { rep_range, ...set } = out.sets[i];
    return { ...set, rpe: s.rpe ?? null, weight_kg: bands?.[i].length && usesWeight(type) ? comboKg(bands[i]) : set.weight_kg };
  });
  return out;
}

/** The closest heavier (or lighter) combo that can be made from the bands owned, or null. */
export function nextCombo(owned, current, { lighter = false, maxBands = 4 } = {}) {
  const now = comboKg(current);
  let best = null;
  (function pick(from, chosen, kg, count) {
    const better = lighter ? kg < now - SAME && kg > 0 : kg > now + SAME;
    if (better) {
      const gap = Math.abs(kg - now), bestGap = best && Math.abs(best.kg - now);
      if (!best || gap < bestGap - SAME || (gap < bestGap + SAME && count < best.count)) best = { bands: chosen, kg, count };
    }
    if (count === maxBands) return;
    for (let i = from; i < owned.length; i++) {
      const { id, name, color, weightKg, qty } = owned[i];
      for (let n = 1; n <= Math.min(qty, maxBands - count); n++) {
        pick(i + 1, [...chosen, { id, name, color, weightKg, count: n }], kg + weightKg * n, count + n);
      }
    }
  })(0, [], 0, 0);
  return best?.bands ?? null;
}

const target = s => s.rep_range?.end ?? s.reps ?? s.duration_seconds ?? null;
const done = s => s.reps ?? s.duration_seconds ?? 0;

/** The result of each working set when every one hit its target at the planned weight, else null. */
export function hitTarget(planned, performed, bands, type) {
  const work = planned.map((s, i) => ({ s, bands: bands[i] })).filter(x => x.s.type !== 'warmup');
  const sets = performed.filter(s => s.type !== 'warmup');
  if (!work.length || sets.length < work.length) return null;
  for (let i = 0; i < work.length; i++) {
    const goal = target(work[i].s);
    if (!goal || !work[i].bands.length || done(sets[i]) < goal) return null;
    if (usesWeight(type) && !sameWeight(sets[i].weight_kg ?? 0, comboKg(work[i].bands))) return null;
  }
  return sets.slice(0, work.length).map(done);
}

const posInt = n => Number.isInteger(n) && n > 0;
const weightOk = n => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 1000;

const USUAL = { black: 'blk', blue: 'b', brown: 'brn', gold: 'gld', gray: 'gry', grey: 'gry', green: 'g', orange: 'o', pink: 'pk', purple: 'p', red: 'r', silver: 'slv', white: 'w', yellow: 'y' };
// Words that already mean something in a note.
const RESERVED = new Set('x a all and band bands double every four for just no not only plus same set sets the then three two with without'.split(' '));

/** Gives every band without a shorthand a free one: the usual one for its color, or its first letters. */
export function withShort(bands) {
  const names = bands.map(b => b.name.toLowerCase());
  const taken = new Set(bands.map(b => b.short).filter(Boolean));
  return bands.map((b, i) => {
    if (b.short) return b;
    const letters = names[i].replace(/[^a-z]/g, '');
    const short = [USUAL[names[i]], ...[1, 2, 3, 4].map(n => letters.slice(0, n))]
      .find(s => s && !taken.has(s) && !RESERVED.has(s) && !names.some((n, j) => j !== i && n === s)) ?? '';
    if (short) taken.add(short);
    return { ...b, short };
  });
}

/**
 * Returns a cleaned list, or throws with a readable message. With `weigh(minKg, maxKg)` every band
 * needs a range, and its weight comes from that.
 */
export function cleanBands(list, weigh = null) {
  if (!Array.isArray(list) || list.length > 20) throw new Error('You can have up to 20 bands.');
  const ids = new Set(), shorts = new Set();
  const names = list.map(b => String(b?.name ?? '').trim().toLowerCase());
  return withShort(list.map((b, i) => {
    const name = String(b?.name ?? '').trim().slice(0, 40);
    if (!name) throw new Error('Every band needs a name.');
    const range = { minKg: b.minKg, maxKg: b.maxKg };
    const hasRange = typeof b.minKg === 'number' && b.minKg >= 0 && weightOk(b.maxKg) && b.minKg <= b.maxKg;
    let weightKg = b.weightKg;
    if (weigh) {
      if (!hasRange) throw new Error(`Enter a range for ${name}, lowest first.`);
      weightKg = round(weigh(b.minKg, b.maxKg));
      if (!weightOk(weightKg)) throw new Error(`The formula gives ${name} no usable weight.`);
    }
    if (!weightOk(weightKg)) throw new Error(`Enter a weight for ${name}.`);
    if (!posInt(b.qty) || b.qty > 20) throw new Error(`Enter how many ${name} bands you own.`);
    if (!/^#[0-9a-f]{6}$/i.test(b.color)) throw new Error(`Pick a color for ${name}.`);
    if (typeof b.id !== 'string' || !b.id || ids.has(b.id)) throw new Error('Invalid band id.');
    ids.add(b.id);
    const short = String(b.short ?? '').trim().toLowerCase();
    if (short && !/^[a-z]{1,6}$/.test(short)) throw new Error(`The shorthand for ${name} can be up to 6 letters.`);
    if (RESERVED.has(short)) throw new Error(`“${short}” already means something in notes. Pick another shorthand for ${name}.`);
    if (short && (shorts.has(short) || names.some((n, j) => j !== i && n === short))) throw new Error(`Two bands can't both use “${short}”.`);
    shorts.add(short);
    return { id: b.id, name, short, color: b.color, weightKg, ...(hasRange && range), qty: b.qty };
  }));
}

/** Turns [{ id, count }] into a combo at the weights the bands have now. */
export function makeCombo(owned, picks) {
  if (!Array.isArray(picks)) throw new Error('Invalid bands.');
  return picks.map(p => {
    const b = owned.find(x => x.id === p?.id);
    if (!b) throw new Error('One of those bands was removed. Pick again.');
    if (!posInt(p.count) || p.count > b.qty) throw new Error(`You only have ${b.qty} ${b.name}.`);
    return { id: b.id, name: b.name, color: b.color, weightKg: b.weightKg, count: p.count };
  });
}
